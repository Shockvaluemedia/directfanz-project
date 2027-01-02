import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

/**
 * Who sells a Sonic Rights release: the artist (the default), or Streetlight for an
 * artist on its roster. The artist chooses, on their own release. The seller's Stripe
 * account takes the payment.
 *
 * Money from a company's sales is never added to the artist's earnings. How the company
 * shares it, and which costs come off first, is settled outside DirectFanz.
 */

export interface SellingCompany {
  id: string;
  name: string;
  stripeAccountId: string | null;
  isStripeOnboarded: boolean;
}

/**
 * The internal companies whose roster the artist is on now. Outside labels can't sell
 * for an artist: only Streetlight's own company is marked internal.
 */
export async function sellingCompanies(
  artistId: string,
  db: Pick<Prisma.TransactionClient, 'companies'> = prisma
): Promise<SellingCompany[]> {
  return db.companies.findMany({
    where: {
      internal: true,
      people: { some: { userId: artistId, role: 'ARTIST', status: 'ACCEPTED' } },
    },
    select: { id: true, name: true, stripeAccountId: true, isStripeOnboarded: true },
    orderBy: { name: 'asc' },
  });
}

/** The company, when it may sell this artist's releases today. */
export async function sellingCompany(
  artistId: string,
  companyId: string
): Promise<SellingCompany | null> {
  return (await sellingCompanies(artistId)).find(company => company.id === companyId) ?? null;
}
