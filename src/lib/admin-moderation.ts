import { prisma } from '@/lib/prisma';
import { logger } from '@/lib/logger';

/**
 * Helpers shared by the /api/admin/content routes.
 *
 * The admin UI speaks PENDING | APPROVED | REJECTED; the database stores
 * PUBLISHED (the default) | PENDING_REVIEW | UNDER_REVIEW | REJECTED, so the
 * routes translate in both directions. Fan-facing queries filter on
 * `visibility`, not `status`, so a rejection also flips the item to PRIVATE and
 * stashes the previous value in the content's metadata JSON for approval to
 * restore.
 */

export type AdminContentStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

const PENDING_DB_STATUSES = ['PENDING_REVIEW', 'UNDER_REVIEW'];

export function dbStatusesForUiStatus(status: AdminContentStatus): string[] {
  switch (status) {
    case 'PENDING':
      return PENDING_DB_STATUSES;
    case 'APPROVED':
      return ['PUBLISHED'];
    case 'REJECTED':
      return ['REJECTED'];
  }
}

export function toUiContentStatus(dbStatus: string): AdminContentStatus {
  if (dbStatus === 'PUBLISHED') return 'APPROVED';
  if (PENDING_DB_STATUSES.includes(dbStatus)) return 'PENDING';
  return 'REJECTED';
}

/** Key under which a rejection stashes the content's previous visibility. */
export const PREVIOUS_VISIBILITY_KEY = 'adminPreviousVisibility';

export function parseContentMetadata(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** The columns the admin content pages need; both routes select exactly these. */
export const adminContentSelect = {
  id: true,
  title: true,
  type: true,
  status: true,
  createdAt: true,
  thumbnailUrl: true,
  reviewReason: true,
  users: { select: { displayName: true, email: true } },
} as const;

export interface AdminContentRow {
  id: string;
  title: string;
  type: string;
  status: string;
  createdAt: Date | string;
  thumbnailUrl: string | null;
  reviewReason: string | null;
  users: { displayName: string; email: string };
}

export function formatAdminContentItem(row: AdminContentRow) {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    artistName: row.users.displayName,
    artistEmail: row.users.email,
    status: toUiContentStatus(row.status),
    createdAt: new Date(row.createdAt).toISOString(),
    previewUrl: row.thumbnailUrl ?? undefined,
    reason: row.reviewReason ?? undefined,
  };
}

/**
 * The session role comes from a JWT that can be up to two hours stale, so
 * moderation writes re-check the database before acting.
 */
export async function isAdminInDatabase(userId: string): Promise<boolean> {
  const actor = await prisma.users.findUnique({ where: { id: userId }, select: { role: true } });
  return actor?.role === 'ADMIN';
}

export type ContentDecision = 'APPROVED' | 'REJECTED';

/**
 * Approves or rejects one item and records who did it. Returns null when the
 * item does not exist. Callers check that the admin is one in the database.
 */
export async function reviewContent(input: {
  contentId: string;
  adminId: string;
  decision: ContentDecision;
  reason?: string;
}): Promise<AdminContentRow | null> {
  const { contentId, adminId, decision, reason } = input;
  const existing = await prisma.content.findUnique({
    where: { id: contentId },
    select: { id: true, status: true, visibility: true, metadata: true },
  });
  if (!existing) return null;

  const now = new Date();
  const newStatus = decision === 'APPROVED' ? 'PUBLISHED' : 'REJECTED';
  const metadata = parseContentMetadata(existing.metadata);
  let metadataChanged = false;

  const data: Record<string, unknown> = {
    status: newStatus,
    reviewedAt: now,
    reviewedBy: adminId,
    reviewReason:
      reason || (decision === 'APPROVED' ? 'Approved by admin review' : 'Rejected by admin review'),
    updatedAt: now,
  };

  if (decision === 'REJECTED') {
    // Fan queries filter on visibility rather than status, so a rejection
    // has to hide the item for real. Remember what it was for approval.
    if (existing.visibility !== 'PRIVATE') {
      metadata[PREVIOUS_VISIBILITY_KEY] = existing.visibility;
      metadataChanged = true;
      data.visibility = 'PRIVATE';
    }
  } else if (typeof metadata[PREVIOUS_VISIBILITY_KEY] === 'string') {
    data.visibility = metadata[PREVIOUS_VISIBILITY_KEY];
    delete metadata[PREVIOUS_VISIBILITY_KEY];
    metadataChanged = true;
  }
  if (metadataChanged) {
    data.metadata = JSON.stringify(metadata);
  }

  const updated = await prisma.content.update({
    where: { id: contentId },
    data,
    select: adminContentSelect,
  });

  // Best-effort audit row: the table's column casing has drifted in some
  // environments, so a failure here must never undo the review itself.
  try {
    await prisma.moderation_logs.create({
      data: {
        contentId,
        userId: adminId,
        status: newStatus,
        result: JSON.stringify({
          action: decision,
          previousStatus: existing.status,
          newStatus,
          reason: data.reviewReason,
          source: 'admin',
        }),
      },
    });
  } catch (auditError) {
    logger.warn('Moderation log write failed', {
      contentId,
      error: (auditError as Error)?.message,
    });
  }

  logger.securityEvent('admin_content_reviewed', 'medium', {
    adminUserId: adminId,
    contentId,
    action: decision,
    previousStatus: existing.status,
    newStatus,
  });

  return updated;
}

/** An admin action that cannot be done, with words and a status for the admin. */
export class ModerationError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'ModerationError';
  }
}

export const adminUserSelect = {
  id: true,
  email: true,
  displayName: true,
  role: true,
  status: true,
} as const;

/** Bans or unbans an account. Admins, the caller included, cannot be banned. */
export async function setUserBanned(input: { userId: string; adminId: string; isBanned: boolean }) {
  const { userId, adminId, isBanned } = input;
  if (userId === adminId) throw new ModerationError('You cannot ban your own account', 400);

  const target = await prisma.users.findUnique({ where: { id: userId }, select: adminUserSelect });
  if (!target) throw new ModerationError('User not found', 404);
  if (target.role === 'ADMIN') throw new ModerationError('Admin accounts cannot be banned', 403);

  const now = new Date();
  const status = isBanned ? 'BANNED' : 'ACTIVE';
  const updated = await prisma.$transaction(async tx => {
    // In the update itself, so it can't undo a deletion that closes the account right now.
    const changed = await tx.users.updateMany({
      where: { id: userId, status: { not: 'DELETED' } },
      data: { status, updatedAt: now },
    });
    if (changed.count === 0) throw new ModerationError('That account is deleted', 409);
    if (isBanned) {
      // Sessions are stateless JWTs and can't be revoked here, but refresh
      // tokens can, so a banned account can't silently mint new sessions.
      await tx.refresh_tokens.updateMany({
        where: { userId, isRevoked: false },
        data: { isRevoked: true, updatedAt: now },
      });
    }
    return { ...target, status };
  });

  logger.securityEvent(isBanned ? 'admin_user_banned' : 'admin_user_unbanned', 'high', {
    adminUserId: adminId,
    targetUserId: userId,
  });
  return updated;
}
