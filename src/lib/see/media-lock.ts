import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

type Db = Prisma.TransactionClient;

const MEDIA_LOCK_MESSAGE = 'Media is locked by a release order';

/**
 * Same condition as the see_order_media_lock trigger: a pilot purchase on the drop
 * that is in flight, paid, under review or refunded (failed and expired hold nothing).
 */
export async function findReleaseOrderLock(db: Db, contentId: string) {
  return db.purchases.findFirst({
    where: {
      seeReleaseId: { not: null },
      status: { notIn: ['FAILED', 'EXPIRED'] },
      seeRelease: { drop: { drop_content: { some: { contentId } } } },
    },
    select: { id: true },
  });
}

export function isReleaseMediaLockError(error: unknown): boolean {
  return error instanceof Error && error.message.includes(MEDIA_LOCK_MESSAGE);
}

/**
 * Delete the content row only when no pilot order holds it. Locks the drop first so a checkout
 * that is inserting its purchase cannot land between the check and the delete. The caller removes
 * the stored object only after this commits.
 *
 * With `keepSold`, content in a drop someone bought or is paying for also stays ('sold'):
 * they were promised it for good. Erasing an account leaves it out.
 */
export async function deleteUnlockedContent(
  contentId: string,
  { keepSold = false }: { keepSold?: boolean } = {}
): Promise<'locked' | 'sold' | 'deleted'> {
  try {
    return await prisma.$transaction(async tx => {
      const drops = await tx.drops.findMany({
        where: { drop_content: { some: { contentId } } },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      let claimed = 0;
      for (const drop of drops) {
        const rows = await tx.$queryRaw<{ claimed: number }[]>`
          SELECT "soldCount" + "reservedCount" AS claimed
          FROM "drops" WHERE id = ${drop.id} FOR UPDATE`;
        claimed += Number(rows[0]?.claimed ?? 0);
      }
      if (await findReleaseOrderLock(tx, contentId)) return 'locked';
      if (keepSold && claimed > 0) return 'sold';
      await tx.content.delete({ where: { id: contentId } });
      return 'deleted';
    });
  } catch (error) {
    if (isReleaseMediaLockError(error)) return 'locked';
    throw error;
  }
}

/**
 * Content ids among `contentIds` that a release order holds. Erasure keeps these
 * under a legal hold (order records must be retained) instead of failing.
 */
export async function lockedContentIds(contentIds: string[]): Promise<Set<string>> {
  if (!contentIds.length) return new Set();
  const rows = await prisma.drop_content.findMany({
    where: {
      contentId: { in: contentIds },
      drops: {
        seeRelease: {
          purchases: { some: { status: { notIn: ['FAILED', 'EXPIRED'] } } },
        },
      },
    },
    select: { contentId: true },
  });
  return new Set(rows.map(row => row.contentId));
}
