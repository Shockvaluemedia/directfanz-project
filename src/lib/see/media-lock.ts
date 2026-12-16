import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

type Db = Prisma.TransactionClient;

const MEDIA_LOCK_MESSAGE = 'Media is locked by a release order';

/** Same condition as the see_order_media_lock trigger: any pilot purchase on the drop. */
export async function findReleaseOrderLock(db: Db, contentId: string) {
  return db.purchases.findFirst({
    where: {
      seeReleaseId: { not: null },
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
 */
export async function deleteUnlockedContent(contentId: string): Promise<'locked' | 'deleted'> {
  try {
    return await prisma.$transaction(async tx => {
      const drops = await tx.drops.findMany({
        where: { drop_content: { some: { contentId } } },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      for (const drop of drops) {
        await tx.$queryRaw`SELECT id FROM "drops" WHERE id = ${drop.id} FOR UPDATE`;
      }
      if (await findReleaseOrderLock(tx, contentId)) return 'locked';
      await tx.content.delete({ where: { id: contentId } });
      return 'deleted';
    });
  } catch (error) {
    if (isReleaseMediaLockError(error)) return 'locked';
    throw error;
  }
}
