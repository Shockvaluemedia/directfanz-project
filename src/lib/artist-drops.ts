import { claimedUnits, getDropAvailability, type DropAvailability } from '@/lib/drops';
import { prisma } from '@/lib/prisma';
import { sellingCompanies } from '@/lib/release-seller';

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
  /** The release's recording, as Sonic Launchpad names it. Null for an ordinary drop. */
  recordingId: string | null;
  /** The release has had an order, so its price and recording are fixed for good. */
  ordered: boolean;
  /** The company that sells it. Null when the artist does. */
  soldBy: { id: string; name: string } | null;
  /** Holds something an admin took down, so nobody can buy it. */
  blocked: boolean;
  items: SellableItem[];
}

export async function getArtistDrops(artistId: string): Promise<{
  drops: ManagedDrop[];
  sellable: SellableItem[];
  /** Companies that may sell this artist's releases for them. */
  companies: { id: string; name: string }[];
  /** Private audio, the only thing a release can sell. */
  recordings: SellableItem[];
}> {
  const [rows, sellable, companies, orders] = await Promise.all([
    prisma.drops.findMany({
      where: { artistId },
      orderBy: { createdAt: 'desc' },
      include: {
        sellerCompany: { select: { id: true, name: true } },
        seeRelease: { select: { recordingId: true } },
        drop_content: {
          select: { content: { select: { id: true, title: true, type: true, status: true } } },
        },
      },
    }),
    // Public content is already free, and removed content can't be opened.
    prisma.content.findMany({
      where: { artistId, visibility: { not: 'PUBLIC' }, status: { not: 'REJECTED' } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, type: true, visibility: true, status: true },
    }),
    sellingCompanies(artistId),
    prisma.purchases.findMany({
      where: { artistId, seeReleaseId: { not: null } },
      distinct: ['seeReleaseId'],
      select: { seeReleaseId: true },
    }),
  ]);

  const orderedReleases = new Set(orders.map(order => order.seeReleaseId));
  const asItem = ({ id, title, type }: SellableItem) => ({ id, title, type });

  return {
    sellable: sellable.map(asItem),
    recordings: sellable
      .filter(
        item =>
          item.type === 'AUDIO' && item.visibility === 'PRIVATE' && item.status === 'PUBLISHED'
      )
      .map(asItem),
    companies: companies.map(({ id, name }) => ({ id, name })),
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
        recordingId: row.seeRelease?.recordingId ?? null,
        ordered: orderedReleases.has(row.seeReleaseId),
        soldBy: row.sellerCompany,
        blocked: content.some(item => item.status === 'REJECTED'),
        items: content.map(asItem),
      };
    }),
  };
}
