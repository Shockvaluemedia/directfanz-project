import { prisma } from '@/lib/prisma';
import { ModerationError, reviewContent, setUserBanned } from '@/lib/admin-moderation';
import { escapeHtml } from '@/lib/email';
import { sendEmail } from '@/lib/notifications';

/**
 * Reports people make about content, comments and accounts, and what an admin
 * does about them. The database stores the words in capitals; the API and the
 * pages use lower case.
 */

export const REPORT_STATUSES = ['pending', 'reviewing', 'resolved', 'dismissed'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** Everything here is really carried out; anything else must not be offered. */
export const REPORT_ACTIONS = ['none', 'warning', 'content_removal', 'permanent_ban'] as const;
export type ReportAction = (typeof REPORT_ACTIONS)[number];

export const REPORTS_PAGE_SIZE = 20;

const OPEN = ['PENDING', 'REVIEWING'];

const person = { select: { id: true, displayName: true } } as const;

export interface ReportTarget {
  /** What was reported, in words: a title, a comment or a name. */
  label: string;
  /** Page where an admin can see it, when there is one. */
  href: string | null;
  /** The account behind it. */
  owner: { id: string; displayName: string } | null;
}

export interface ReportItem {
  id: string;
  targetType: string;
  targetId: string;
  reason: string;
  description: string;
  evidence: string[];
  status: string;
  priority: string;
  resolution: string | null;
  action: string | null;
  createdAt: string;
  reviewedAt: string | null;
  reporter: { id: string; displayName: string };
  reviewer: { id: string; displayName: string } | null;
  /** Null once the reported thing is gone. */
  target: ReportTarget | null;
}

/** Evidence is a JSON list of links; older rows can hold an empty string. */
export function parseEvidence(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

type TargetRef = { targetType: string; targetId: string };

const targetKey = ({ targetType, targetId }: TargetRef) => `${targetType}:${targetId}`;

/** Looks up what each report is about, keyed by targetKey. */
async function loadTargets(refs: TargetRef[]): Promise<Map<string, ReportTarget>> {
  const ids = (type: string) => refs.filter(r => r.targetType === type).map(r => r.targetId);
  const [content, comments, users] = await Promise.all([
    prisma.content.findMany({
      where: { id: { in: ids('CONTENT') } },
      select: { id: true, title: true, users: person },
    }),
    prisma.comments.findMany({
      where: { id: { in: ids('COMMENT') } },
      select: { id: true, text: true, contentId: true, users: person },
    }),
    prisma.users.findMany({ where: { id: { in: ids('USER') } }, ...person }),
  ]);
  return new Map<string, ReportTarget>([
    ...content.map(
      row =>
        [
          `CONTENT:${row.id}`,
          { label: row.title, href: `/content/${row.id}`, owner: row.users },
        ] as const
    ),
    ...comments.map(
      row =>
        [
          `COMMENT:${row.id}`,
          { label: row.text, href: `/content/${row.contentId}`, owner: row.users },
        ] as const
    ),
    ...users.map(
      row => [`USER:${row.id}`, { label: row.displayName, href: null, owner: row }] as const
    ),
  ]);
}

export async function listReports(filter: {
  status: ReportStatus | 'all';
  priority?: 'low' | 'medium' | 'high' | 'all';
  targetType?: 'user' | 'content' | 'comment';
  limit?: number;
  offset?: number;
}) {
  const { status, priority = 'all', targetType, limit = REPORTS_PAGE_SIZE, offset = 0 } = filter;
  const where = {
    ...(status === 'all' ? {} : { status: status.toUpperCase() }),
    ...(priority === 'all' ? {} : { priority: priority.toUpperCase() }),
    ...(targetType ? { targetType: targetType.toUpperCase() } : {}),
  };
  const [rows, total, byStatus, highPriority] = await Promise.all([
    prisma.reports.findMany({
      where,
      include: {
        users_reports_reporterIdTousers: person,
        users_reports_reviewedByTousers: person,
      },
      // Whoever has waited longest comes first while reports are open.
      orderBy: [
        { createdAt: status === 'resolved' || status === 'dismissed' ? 'desc' : 'asc' },
        { id: 'asc' },
      ],
      take: limit,
      skip: offset,
    }),
    prisma.reports.count({ where }),
    prisma.reports.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.reports.count({ where: { priority: 'HIGH', status: { in: OPEN } } }),
  ]);
  const targets = await loadTargets(rows);
  const count = (name: string) => byStatus.find(row => row.status === name)?._count._all ?? 0;

  const reports: ReportItem[] = rows.map(row => ({
    id: row.id,
    targetType: row.targetType.toLowerCase(),
    targetId: row.targetId,
    reason: row.reason.toLowerCase(),
    description: row.description,
    evidence: parseEvidence(row.evidence),
    status: row.status.toLowerCase(),
    priority: row.priority.toLowerCase(),
    resolution: row.resolution,
    action: row.action?.toLowerCase() ?? null,
    createdAt: row.createdAt.toISOString(),
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    reporter: row.users_reports_reporterIdTousers,
    reviewer: row.users_reports_reviewedByTousers,
    target: targets.get(targetKey(row)) ?? null,
  }));

  return {
    reports,
    total,
    stats: {
      total: byStatus.reduce((sum, row) => sum + row._count._all, 0),
      pending: count('PENDING'),
      reviewing: count('REVIEWING'),
      resolved: count('RESOLVED'),
      dismissed: count('DISMISSED'),
      /** Open reports only, so the number falls as they are handled. */
      highPriority,
    },
  };
}

async function sendWarning(userId: string, label: string, note?: string) {
  const user = await prisma.users.findUnique({
    where: { id: userId },
    select: { email: true, displayName: true },
  });
  if (!user) throw new ModerationError('That account no longer exists', 404);
  const words = note ? `\n\nFrom our team: ${note}` : '';
  const sent = await sendEmail({
    to: user.email,
    subject: 'A warning about your DirectFanz account',
    text: `Hi ${user.displayName},\n\nSomeone reported "${label}" and our team agreed it breaks the rules. Please don't post anything like it again. Another report could close your account.${words}`,
    html: `
      <p>Hi ${escapeHtml(user.displayName)},</p>
      <p>Someone reported "${escapeHtml(label)}" and our team agreed it breaks the rules. Please don't post anything like it again. Another report could close your account.</p>
      ${note ? `<p>From our team: ${escapeHtml(note)}</p>` : ''}
    `,
  });
  if (!sent) {
    throw new ModerationError('The warning email could not be sent, so nothing was changed', 503);
  }
}

async function carryOut(ref: TargetRef, action: ReportAction, adminId: string, note?: string) {
  if (action === 'none') return;

  const target = (await loadTargets([ref])).get(targetKey(ref));
  if (!target) throw new ModerationError('What was reported no longer exists', 404);

  if (action === 'content_removal') {
    if (ref.targetType === 'CONTENT') {
      const reason = note || 'Removed after a report';
      if (await reviewContent({ contentId: ref.targetId, adminId, decision: 'REJECTED', reason })) {
        return;
      }
      throw new ModerationError('What was reported no longer exists', 404);
    }
    if (ref.targetType === 'COMMENT') {
      await prisma.comments.deleteMany({ where: { id: ref.targetId } });
      return;
    }
    throw new ModerationError('An account cannot be removed like content. Ban it instead.', 400);
  }

  if (!target.owner) throw new ModerationError('That account no longer exists', 404);
  if (action === 'permanent_ban') {
    await setUserBanned({ userId: target.owner.id, adminId, isBanned: true });
    return;
  }
  await sendWarning(target.owner.id, target.label, note);
}

/**
 * Closes a report (or marks it as being looked at) and carries out the action.
 * The report is claimed first, so two admins cannot both act on it, and is
 * reopened when the action fails.
 */
export async function decideReport(input: {
  reportId: string;
  adminId: string;
  status: ReportStatus;
  action?: ReportAction;
  resolution?: string;
}) {
  const { reportId, adminId, status, resolution } = input;
  const action = input.action ?? 'none';
  if (action !== 'none' && status !== 'resolved') {
    throw new ModerationError('An action closes the report as resolved', 400);
  }

  const report = await prisma.reports.findUnique({ where: { id: reportId } });
  if (!report) throw new ModerationError('Report not found', 404);

  const now = new Date();
  const closing = status === 'resolved' || status === 'dismissed';
  const claimed = await prisma.reports.updateMany({
    where: { id: reportId, status: { in: OPEN } },
    data: {
      status: status.toUpperCase(),
      resolution: resolution ?? null,
      action: closing ? action.toUpperCase() : null,
      reviewedBy: adminId,
      reviewedAt: closing ? now : null,
      updatedAt: now,
    },
  });
  if (claimed.count === 0) {
    throw new ModerationError('Someone has already handled this report', 409);
  }

  try {
    await carryOut(report, action, adminId, resolution);
  } catch (error) {
    await prisma.reports.update({
      where: { id: reportId },
      data: {
        status: report.status,
        resolution: report.resolution,
        action: report.action,
        reviewedBy: report.reviewedBy,
        reviewedAt: report.reviewedAt,
        updatedAt: new Date(),
      },
    });
    throw error;
  }
}
