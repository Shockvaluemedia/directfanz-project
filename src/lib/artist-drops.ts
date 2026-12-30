import { claimedUnits, getDropAvailability, type DropAvailability } from '@/lib/drops';
import { prisma } from '@/lib/prisma';

/** An artist's own drops and the content they can put in one, for the page that manages them. */

export interface SellableItem {
  id: string;
  title: string;
  type: string;
}

export interface ManagedDrop {
  id: string;
  title: string;
  description: string | null;
  status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED';
  availability: DropAvailability;
  priceType: 'FIXED' | 'PAY_WHAT_YOU_WANT';
  price: number;
  startsAt: string;
  presaleStartsAt: string | null;
  endsAt: string | null;
  quantityLimit: number | null;
  memberDiscountPercent: number | null;
  soldCount: number;
  /** Someone has bought it or is paying now, so its price and content can't change. */
  locked: boolean;
  /** Comes from a Sonic Launchpad release, whose publishing has its own checks. */
  linkedRelease: boolean;
  /** Holds something an admin took down, so nobody can buy it. */
  blocked: boolean;
  items: SellableItem[];
}

export async function getArtistDrops(
  artistId: string
): Promise<{ drops: ManagedDrop[]; sellable: SellableItem[] }> {
  const [rows, sellable] = await Promise.all([
    prisma.drops.findMany({
      where: { artistId },
      orderBy: { createdAt: 'desc' },
      include: {
        drop_content: {
          select: { content: { select: { id: true, title: true, type: true, status: true } } },
        },
      },
    }),
    // Public content is already free, and removed content can't be opened.
    prisma.content.findMany({
      where: { artistId, visibility: { not: 'PUBLIC' }, status: { not: 'REJECTED' } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, type: true },
    }),
  ]);

  return {
    sellable,
    drops: rows.map(row => {
      const content = row.drop_content.map(link => link.content);
      return {
        id: row.id,
        title: row.title,
        description: row.description,
        status: row.status as ManagedDrop['status'],
        availability: getDropAvailability(row),
        priceType: row.priceType as ManagedDrop['priceType'],
        price: Number(row.price),
        startsAt: row.startsAt.toISOString(),
        presaleStartsAt: row.presaleStartsAt?.toISOString() ?? null,
        endsAt: row.endsAt?.toISOString() ?? null,
        quantityLimit: row.quantityLimit,
        memberDiscountPercent: row.memberDiscountPercent,
        soldCount: row.soldCount,
        locked: claimedUnits(row) > 0,
        linkedRelease: Boolean(row.seeReleaseId),
        blocked: content.some(item => item.status === 'REJECTED'),
        items: content.map(({ id, title, type }) => ({ id, title, type })),
      };
    }),
  };
}
