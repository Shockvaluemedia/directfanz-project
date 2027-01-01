import { prisma } from '@/lib/prisma';

/**
 * Memberships are billed on the artist's own Stripe account, so every Stripe call about one
 * has to name that account. Without it Stripe looks on the platform's account and finds nothing.
 */
export async function onArtistAccount(artistId: string): Promise<{ stripeAccount: string }> {
  const artist = await prisma.artists.findUnique({
    where: { userId: artistId },
    select: { stripeAccountId: true },
  });
  if (!artist?.stripeAccountId) throw new Error('This artist is not set up for payments');
  return { stripeAccount: artist.stripeAccountId };
}
