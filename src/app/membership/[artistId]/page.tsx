import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { prisma } from '@/lib/prisma';
import { DROP_STATUS, toPublicDrop } from '@/lib/drops';
import { getArtistListing } from '@/lib/content-listing';
import { listUpcomingParties } from '@/lib/parties';
import { MembershipView } from '@/components/stage/membership-view';
import { isFeatureParked } from '@/lib/parked-features';
import {
  getActiveTier,
  getDropMedia,
  getViewer,
  toStageDrop,
  viewerIsMember,
} from '@/components/stage/server';

export const dynamic = 'force-dynamic';

interface MembershipPageProps {
  params: Promise<{ artistId: string }>;
  /** `tier`: the membership a members-only party asks for, when it isn't the usual one. */
  searchParams: Promise<{ tier?: string | string[] }>;
}

async function loadArtist(artistId: string) {
  return prisma.users.findFirst({
    where: { id: artistId, role: 'ARTIST', status: 'ACTIVE' },
    select: { id: true, displayName: true, avatar: true, bio: true },
  });
}

export async function generateMetadata({ params }: MembershipPageProps): Promise<Metadata> {
  const artist = await loadArtist((await params).artistId);
  if (!artist) return { title: 'Artist not found | DirectFanz' };
  return {
    title: `${artist.displayName} membership | DirectFanz`,
    description: `Get in early on ${artist.displayName}'s drops and listening parties.`,
  };
}

// An artist's membership (one monthly tier) with their open drops and parties.
// Joining goes through the existing subscription checkout route.
export default async function MembershipPage({ params, searchParams }: MembershipPageProps) {
  const artist = await loadArtist((await params).artistId);
  if (!artist) notFound();

  const viewer = await getViewer();
  const { tier: wanted } = await searchParams;
  const asked = typeof wanted === 'string' ? await getActiveTier(artist.id, [wanted]) : null;
  const now = new Date();
  const [tier, isMember, dropRows, parties, content] = await Promise.all([
    asked ?? getActiveTier(artist.id),
    viewerIsMember(viewer.userId, artist.id, asked?.id),
    prisma.drops.findMany({
      where: {
        artistId: artist.id,
        status: DROP_STATUS.PUBLISHED,
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      },
      orderBy: { startsAt: 'asc' },
      take: 6,
      include: { drop_content: { select: { contentId: true } } },
    }),
    listUpcomingParties(artist.id),
    getArtistListing(artist.id, viewer.userId),
  ]);

  const media = await getDropMedia(dropRows.map(drop => drop.id));

  return (
    <MembershipView
      artist={artist}
      tier={tier}
      viewer={{ signedIn: viewer.signedIn, isFan: viewer.isFan, isMember }}
      drops={dropRows.map(drop =>
        toStageDrop(
          toPublicDrop(drop),
          artist.displayName,
          artist.avatar,
          drop.quantityLimit,
          media.get(drop.id)
        )
      )}
      parties={parties}
      content={content}
      boardHref={isFeatureParked('discussions') ? null : `/board/${artist.id}`}
    />
  );
}
