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
 * the stored object only after this commits, or passes `removeFiles`: that runs once the delete is
 * allowed, and if it fails the row stays, so a later try still knows which files to remove.
 *
 * With `keepSold`, content in a drop someone bought or is paying for also stays ('sold'):
 * they were promised it for good.
 */
export async function deleteUnlockedContent(
  contentId: string,
  { keepSold = false, removeFiles }: { keepSold?: boolean; removeFiles?: () => Promise<void> } = {}
): Promise<'locked' | 'sold' | 'deleted'> {
  try {
    return await prisma.$transaction(
      async tx => {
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
        await removeFiles?.();
        return 'deleted';
      },
      removeFiles ? { timeout: 30_000 } : undefined
    );
  } catch (error) {
    if (isReleaseMediaLockError(error)) return 'locked';
    throw error;
  }
}
