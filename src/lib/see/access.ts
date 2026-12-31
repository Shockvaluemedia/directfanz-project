import { z } from 'zod';
import { mayUseAccount } from '@/lib/account-status';
import { findUserByLoginEmail } from '@/lib/find-user-by-login-email';
import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';
import { isSeeId } from './contracts';
import { PILOT_TERRITORY } from './eligibility';

/**
 * The two records an admin keeps for Sonic Rights releases: which DirectFanz artist a
 * Streetlight artist ID belongs to, and which buyers' country has been checked. Neither one
 * can clear a release: every sale still asks Rights for the current decision.
 */

export class SeeAccessError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'SeeAccessError';
  }
}

const DAY_MS = 86_400_000;
/** A country check is good for a year at most. */
export const MAX_CHECK_DAYS = 365;

const email = z.string().trim().email('Enter a valid email address');
const artistId = z
  .string()
  .trim()
  .refine(
    value => isSeeId(value, 'artist'),
    'The artist ID starts with art_ and has 30 characters'
  );

export const seeAccessSchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('link'),
      email,
      artistId,
      tenantRef: z
        .string()
        .trim()
        .regex(
          /^ten_[0-9A-HJKMNP-TV-Z]{26}$/,
          'The Sonic Rights account ID starts with ten_ and has 30 characters'
        ),
    })
    .strict(),
  z.object({ action: z.enum(['pause', 'resume', 'unlink']), artistId }).strict(),
  z
    .object({
      action: z.literal('confirm-country'),
      email,
      validUntil: z.iso.date('Choose the last day the check is good for'),
      checked: z.literal(true, 'Confirm that you checked proof of the country'),
    })
    .strict(),
  z.object({ action: z.literal('remove-country'), fanId: z.string().min(1).max(100) }).strict(),
]);
export type SeeAccessInput = z.infer<typeof seeAccessSchema>;

const refuse = (message: string, status = 409): never => {
  throw new SeeAccessError(message, status);
};

/** Matches the way people sign in, so older addresses stored with capitals are found too. */
async function openAccount(address: string) {
  const user = await findUserByLoginEmail(address);
  if (!user || !mayUseAccount(user.status)) return refuse('No open account uses that email', 404);
  return user;
}

async function linkArtist(input: Extract<SeeAccessInput, { action: 'link' }>) {
  const user = await openAccount(input.email);
  return prisma.$transaction(async tx => {
    // Two admins linking the same artist wait for each other here.
    const artist = await tx.$queryRaw<unknown[]>`
      SELECT "userId" FROM "artists" WHERE "userId" = ${user.id} FOR UPDATE`;
    if (!artist.length) return refuse('That account is not an artist account');
    if (await tx.see_artists.findFirst({ where: { localArtistId: user.id } })) {
      return refuse('That artist is already linked');
    }
    const { count } = await tx.see_artists.createMany({
      data: { artistId: input.artistId, tenantRef: input.tenantRef, localArtistId: user.id },
      skipDuplicates: true,
    });
    if (!count) return refuse('That artist ID is already linked to someone else');
    return input.artistId;
  });
}

async function setLinkEnabled(id: string, enabled: boolean) {
  const { count } = await prisma.see_artists.updateMany({
    where: { artistId: id },
    data: { enabled },
  });
  if (!count) refuse('That link no longer exists', 404);
  return id;
}

/** Only a link that never had a release. A release's history stays tied to its artist. */
async function unlinkArtist(id: string) {
  const { count } = await prisma.see_artists.deleteMany({
    where: { artistId: id, releases: { none: {} } },
  });
  if (!count) refuse('This link has a release, so it can only be paused');
  return id;
}

async function confirmCountry(
  input: Extract<SeeAccessInput, { action: 'confirm-country' }>,
  now: Date
) {
  const validUntil = new Date(`${input.validUntil}T23:59:59.999Z`);
  if (validUntil <= now) return refuse('Choose a day that has not passed', 400);
  if (validUntil.getTime() - now.getTime() > (MAX_CHECK_DAYS + 1) * DAY_MS) {
    return refuse('A check is good for a year at most', 400);
  }
  const user = await openAccount(input.email);
  const record = { country: PILOT_TERRITORY, validUntil };
  await prisma.see_markets.upsert({
    where: { fanId: user.id },
    create: { fanId: user.id, ...record },
    update: record,
  });
  return user.id;
}

/** Applies one change. Who made it is kept in the security log. */
export async function changeSeeAccess(
  input: SeeAccessInput,
  adminId: string,
  now = new Date()
): Promise<void> {
  let subject: string;
  switch (input.action) {
    case 'link':
      subject = await linkArtist(input);
      break;
    case 'pause':
    case 'resume':
      subject = await setLinkEnabled(input.artistId, input.action === 'resume');
      break;
    case 'unlink':
      subject = await unlinkArtist(input.artistId);
      break;
    case 'confirm-country':
      subject = await confirmCountry(input, now);
      break;
    case 'remove-country':
      subject = input.fanId;
      await prisma.see_markets.deleteMany({ where: { fanId: input.fanId } });
      break;
  }
  logger.securityEvent(`admin_see_${input.action.replace('-', '_')}`, 'medium', {
    adminUserId: adminId,
    subject,
  });
}

export interface LinkedArtist {
  artistId: string;
  tenantRef: string;
  name: string;
  email: string;
  enabled: boolean;
  releases: number;
}
export interface CheckedBuyer {
  fanId: string;
  name: string;
  email: string;
  validUntil: string;
  expired: boolean;
}

const PAGE = 100;

/** Lists every link, and the buyers whose email contains `buyerEmail` (all when empty). */
export async function listSeeAccess(
  buyerEmail = '',
  now = new Date()
): Promise<{
  artists: LinkedArtist[];
  buyers: CheckedBuyer[];
  buyerTotal: number;
}> {
  const where = buyerEmail
    ? { fan: { email: { contains: buyerEmail, mode: 'insensitive' as const } } }
    : {};
  const person = { select: { displayName: true, email: true } };
  const [artists, buyers, buyerTotal] = await Promise.all([
    prisma.see_artists.findMany({
      orderBy: { artistId: 'asc' },
      include: { artist: { select: { users: person } }, _count: { select: { releases: true } } },
    }),
    prisma.see_markets.findMany({
      where,
      orderBy: [{ validUntil: 'asc' }, { fanId: 'asc' }],
      take: PAGE,
      include: { fan: person },
    }),
    prisma.see_markets.count({ where }),
  ]);
  return {
    buyerTotal,
    artists: artists.map(row => ({
      artistId: row.artistId,
      tenantRef: row.tenantRef,
      name: row.artist.users.displayName,
      email: row.artist.users.email,
      enabled: row.enabled,
      releases: row._count.releases,
    })),
    buyers: buyers.map(row => ({
      fanId: row.fanId,
      name: row.fan.displayName,
      email: row.fan.email,
      validUntil: row.validUntil.toISOString(),
      expired: row.validUntil <= now,
    })),
  };
}
