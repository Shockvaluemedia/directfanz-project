import type Stripe from 'stripe';
import { mayUseAccount } from '@/lib/account-status';
import { prisma } from '@/lib/prisma';
import {
  createAccountLink,
  createLoginLink,
  createStripeConnectAccount,
  stripe,
} from '@/lib/stripe';

/**
 * The Stripe account a seller is paid into: an artist's own, or the one of Streetlight's
 * own company for the releases it sells. Stripe collects the identity and bank details on
 * its own pages; DirectFanz only keeps the account id and whether it can take payments.
 */

export class PayoutAccountError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'PayoutAccountError';
  }
}

/**
 * NONE: nothing started. STARTED: Stripe still needs details. CHECKING: details sent, Stripe
 * hasn't opened payments. HELD: can sell, but Stripe isn't sending money to the bank yet.
 * READY: can sell and be paid. UNKNOWN: Stripe didn't answer.
 */
export type PayoutState = 'NONE' | 'STARTED' | 'CHECKING' | 'HELD' | 'READY' | 'UNKNOWN';

interface Seller {
  /** Stable name for this seller, so a double click can't open two accounts. */
  key: string;
  email: string;
  name: string;
  accountId: string | null;
  onboarded: boolean;
  /** Keeps the new account unless one was saved meanwhile. Returns the one on record. */
  save: (accountId: string) => Promise<string | null>;
  setOnboarded: (accountId: string, onboarded: boolean) => Promise<unknown>;
}

async function artistSeller(userId: string): Promise<Seller> {
  const user = await prisma.users.findUnique({
    where: { id: userId },
    select: {
      email: true,
      displayName: true,
      role: true,
      status: true,
      artists: { select: { stripeAccountId: true, isStripeOnboarded: true } },
    },
  });
  if (!user || user.role !== 'ARTIST' || !mayUseAccount(user.status)) {
    throw new PayoutAccountError('Only artists can set up payouts', 403);
  }
  return {
    key: `artist-${userId}`,
    email: user.email,
    name: user.displayName,
    accountId: user.artists?.stripeAccountId ?? null,
    onboarded: user.artists?.isStripeOnboarded ?? false,
    save: async accountId => {
      await prisma.artists.upsert({ where: { userId }, create: { userId }, update: {} });
      await prisma.artists.updateMany({
        where: { userId, stripeAccountId: null },
        data: { stripeAccountId: accountId, isStripeOnboarded: false },
      });
      const artist = await prisma.artists.findUnique({
        where: { userId },
        select: { stripeAccountId: true },
      });
      return artist?.stripeAccountId ?? null;
    },
    setOnboarded: (accountId, onboarded) =>
      prisma.artists.updateMany({
        where: { userId, stripeAccountId: accountId, isStripeOnboarded: !onboarded },
        data: { isStripeOnboarded: onboarded },
      }),
  };
}

/** Only an owner of Streetlight's own company: no other company can be a seller. */
async function companySeller(actorId: string, companyId: string): Promise<Seller> {
  const owner = await prisma.company_people.findFirst({
    where: {
      companyId,
      userId: actorId,
      role: 'OWNER',
      status: 'ACCEPTED',
      company: { internal: true },
    },
    select: {
      company: { select: { name: true, stripeAccountId: true, isStripeOnboarded: true } },
      user: { select: { email: true, status: true } },
    },
  });
  if (!owner?.user || !mayUseAccount(owner.user.status)) {
    throw new PayoutAccountError('Only an owner of a selling company can set up its payouts', 403);
  }
  const { company, user } = owner;
  return {
    key: `company-${companyId}`,
    email: user.email,
    name: company.name,
    accountId: company.stripeAccountId,
    onboarded: company.isStripeOnboarded,
    save: async accountId => {
      await prisma.companies.updateMany({
        where: { id: companyId, stripeAccountId: null },
        data: { stripeAccountId: accountId, isStripeOnboarded: false },
      });
      const saved = await prisma.companies.findUnique({
        where: { id: companyId },
        select: { stripeAccountId: true },
      });
      return saved?.stripeAccountId ?? null;
    },
    setOnboarded: (accountId, onboarded) =>
      prisma.companies.updateMany({
        where: { id: companyId, stripeAccountId: accountId, isStripeOnboarded: !onboarded },
        data: { isStripeOnboarded: onboarded },
      }),
  };
}

function stateOf(account: Stripe.Account): PayoutState {
  if (!account.details_submitted) return 'STARTED';
  if (!account.charges_enabled) return 'CHECKING';
  return account.payouts_enabled ? 'READY' : 'HELD';
}

/** Reads the account from Stripe and keeps our "can take payments" flag in step with it. */
async function readState(seller: Seller): Promise<PayoutState> {
  if (!seller.accountId) return 'NONE';
  let state: PayoutState;
  try {
    state = stateOf(await stripe.accounts.retrieve(seller.accountId));
  } catch (error) {
    // Leave the flag alone: an outage at Stripe must not take a seller's work off sale.
    console.error('Could not read a payout account from Stripe:', error);
    return 'UNKNOWN';
  }
  const onboarded = state === 'READY' || state === 'HELD';
  if (onboarded !== seller.onboarded) await seller.setOnboarded(seller.accountId, onboarded);
  return state;
}

async function startSetup(seller: Seller, page: string): Promise<string> {
  if (!process.env.STRIPE_SECRET_KEY) {
    throw new PayoutAccountError("Payouts aren't switched on yet", 503);
  }
  const state = await readState(seller);
  if (state === 'UNKNOWN') {
    throw new PayoutAccountError("Stripe isn't answering. Try again in a few minutes", 502);
  }
  // Nothing left to ask for: open their own Stripe page with balance and bank details.
  if (seller.accountId && state === 'READY') return createLoginLink(seller.accountId);

  const accountId =
    seller.accountId ??
    (await seller.save(await createStripeConnectAccount(seller.email, seller.name, seller.key)));
  if (!accountId) throw new PayoutAccountError('Could not save your payout account', 500);

  const url = new URL(page, process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000');
  const withSetup = (value: string) => {
    url.searchParams.set('setup', value);
    return url.toString();
  };
  return createAccountLink(accountId, withSetup('expired'), withSetup('done'));
}

export async function getArtistPayoutState(userId: string): Promise<PayoutState> {
  return readState(await artistSeller(userId));
}

/** A Stripe page to send the artist to: setup, or their own Stripe page once it is done. */
export async function startArtistPayouts(userId: string): Promise<string> {
  return startSetup(await artistSeller(userId), '/dashboard/artist/payouts');
}

export async function getCompanyPayoutState(
  actorId: string,
  companyId: string
): Promise<PayoutState> {
  return readState(await companySeller(actorId, companyId));
}

export async function startCompanyPayouts(actorId: string, companyId: string): Promise<string> {
  const page = `/company?id=${encodeURIComponent(companyId)}`;
  return startSetup(await companySeller(actorId, companyId), page);
}
