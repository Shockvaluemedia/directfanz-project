import crypto from 'crypto';
import { z } from 'zod';
import { isAdminInDatabase } from '@/lib/admin-moderation';
import { hashInviteCode } from '@/lib/artist-invites';
import { toCents } from '@/lib/drops';
import { logger } from '@/lib/logger';
import { prisma } from '@/lib/prisma';

/**
 * Company accounts: a label or manager, its staff and its artist roster.
 *
 * An admin opens a company and invites its owner, and that is all: being an
 * admin does not show them a company's roster or sales. Everyone joins by
 * opening a single-use invite link while signed in with the invited email. The
 * link matters because DirectFanz does not confirm email addresses at sign-up,
 * so the address alone proves nothing. Artists can leave at any time.
 *
 * Every change locks the company row first, so two changes to one company
 * (two owners removing each other, the same invite used twice) run in turn.
 */

export const COMPANY_ROLES = ['OWNER', 'MANAGER', 'VIEWER', 'ARTIST'] as const;
export type CompanyRole = (typeof COMPANY_ROLES)[number];

const INVITE_DAYS = 14;
const INVITE_CODE_BYTES = 18;
const DAY_MS = 24 * 60 * 60 * 1000;

export class CompanyError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = 'CompanyError';
  }
}

const emailField = z.string().trim().toLowerCase().email('Enter a valid email address');

export const invitePersonSchema = z
  .object({ email: emailField, role: z.enum(COMPANY_ROLES) })
  .strict();

export const createCompanySchema = z
  .object({
    name: z.string().trim().min(1, 'Enter a company name').max(120),
    ownerEmail: emailField,
  })
  .strict();

export const inviteCodeSchema = z.object({ code: z.string().trim().min(1).max(200) }).strict();

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** An open invite or a held place. An expired invite is neither. */
const openPlace = (now: Date) => ({
  OR: [{ status: 'ACCEPTED' }, { status: 'PENDING', expiresAt: { gt: now } }],
});

export async function lockCompany(tx: Tx, companyId: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "companies" WHERE "id" = ${companyId} FOR UPDATE`;
  if (rows.length === 0) throw new CompanyError('Company not found', 404);
}

/** The person's staff role in a company; null for artists, admins and everyone else. */
async function staffRole(db: Tx, companyId: string, userId: string): Promise<CompanyRole | null> {
  const place = await db.company_people.findFirst({
    where: { companyId, userId, status: 'ACCEPTED', role: { not: 'ARTIST' } },
    select: { role: true },
  });
  return (place?.role as CompanyRole | undefined) ?? null;
}

/** The roles someone may invite. The page uses this too, to choose what to offer. */
export function invitableRoles(role: string | null): CompanyRole[] {
  if (role === 'OWNER') return ['ARTIST', 'VIEWER', 'MANAGER', 'OWNER'];
  return role === 'MANAGER' ? ['ARTIST'] : [];
}

async function addInvite(
  tx: Tx,
  companyId: string,
  input: z.infer<typeof invitePersonSchema>,
  invitedBy: string,
  now: Date
) {
  // One staff place and one artist place each, so an owner can also be an artist.
  const taken = await tx.company_people.findFirst({
    where: {
      companyId,
      email: input.email,
      role: input.role === 'ARTIST' ? 'ARTIST' : { not: 'ARTIST' },
      ...openPlace(now),
    },
    select: { id: true },
  });
  if (taken) throw new CompanyError('That person already has a place or an open invite', 409);

  const code = crypto.randomBytes(INVITE_CODE_BYTES).toString('base64url');
  const invite = await tx.company_people.create({
    data: {
      id: crypto.randomUUID(),
      companyId,
      email: input.email,
      role: input.role,
      codeHash: hashInviteCode(code),
      expiresAt: new Date(now.getTime() + INVITE_DAYS * DAY_MS),
      invitedBy,
    },
    select: { id: true, email: true, role: true, expiresAt: true },
  });
  return { ...invite, code };
}

/** Invite someone. The code is returned once; only its hash is stored. */
export async function invitePerson(
  actorId: string,
  companyId: string,
  input: z.infer<typeof invitePersonSchema>,
  now: Date = new Date()
) {
  const isAdmin = input.role === 'OWNER' && (await isAdminInDatabase(actorId));
  const invite = await prisma.$transaction(async tx => {
    await lockCompany(tx, companyId);
    const role = await staffRole(tx, companyId, actorId);
    if (!isAdmin && !invitableRoles(role).includes(input.role)) {
      throw new CompanyError('You cannot invite people to that role', 403);
    }
    return addInvite(tx, companyId, input, actorId, now);
  });
  if (isAdmin) logger.info('Admin invited a company owner', { userId: actorId, companyId });
  return invite;
}

/** Admins only: open a company and invite its first owner. */
export async function createCompany(
  actorId: string,
  input: z.infer<typeof createCompanySchema>,
  now: Date = new Date()
) {
  if (!(await isAdminInDatabase(actorId))) throw new CompanyError('Admins only', 403);
  const result = await prisma.$transaction(async tx => {
    const company = await tx.companies.create({
      data: { id: crypto.randomUUID(), name: input.name, createdBy: actorId },
      select: { id: true, name: true },
    });
    const invite = await addInvite(
      tx,
      company.id,
      { email: input.ownerEmail, role: 'OWNER' },
      actorId,
      now
    );
    return { company, invite };
  });
  logger.info('Admin opened a company', { userId: actorId, companyId: result.company.id });
  return result;
}

const INVITE_GONE = 'This invite link has been used, cancelled or has expired';

/** Check that an invite can be used by this person, and return it. */
async function usableInvite(db: Tx, userId: string, code: string, now: Date) {
  const [invite, user] = await Promise.all([
    db.company_people.findUnique({
      where: { codeHash: hashInviteCode(code) },
      include: { company: { select: { name: true } } },
    }),
    db.users.findUnique({ where: { id: userId }, select: { email: true, role: true } }),
  ]);
  if (!invite || invite.status !== 'PENDING' || invite.expiresAt <= now) {
    throw new CompanyError(INVITE_GONE, 410);
  }
  if (user?.email.toLowerCase() !== invite.email) {
    throw new CompanyError(
      'This invite is for a different email address. Sign in with the one it was sent to',
      403
    );
  }
  if (invite.role === 'ARTIST' && user.role !== 'ARTIST') {
    throw new CompanyError('This invite needs an artist account on DirectFanz', 403);
  }
  return invite;
}

/** What an invite offers, shown before the person says yes. */
export async function previewInvite(userId: string, code: string, now: Date = new Date()) {
  const invite = await usableInvite(prisma, userId, code, now);
  return { companyName: invite.company.name, role: invite.role as CompanyRole };
}

export async function acceptInvite(userId: string, code: string, now: Date = new Date()) {
  return prisma.$transaction(async tx => {
    const { companyId } = await usableInvite(tx, userId, code, now);
    await lockCompany(tx, companyId);
    // Read again under the lock: it may have been used or cancelled meanwhile.
    const invite = await usableInvite(tx, userId, code, now);
    const held = await tx.company_people.findFirst({
      where: {
        companyId,
        userId,
        status: 'ACCEPTED',
        role: invite.role === 'ARTIST' ? 'ARTIST' : { not: 'ARTIST' },
      },
      select: { id: true },
    });
    if (held) throw new CompanyError('You already have a place in this company', 409);
    await tx.company_people.update({
      where: { id: invite.id },
      data: { status: 'ACCEPTED', userId, acceptedAt: now, codeHash: null },
    });
    return { companyId, companyName: invite.company.name, role: invite.role as CompanyRole };
  });
}

/** Cancel an open invite or end a place. People can always end their own. */
export async function removePerson(actorId: string, personId: string, now: Date = new Date()) {
  const isAdmin = await isAdminInDatabase(actorId);
  await prisma.$transaction(async tx => {
    const found = await tx.company_people.findUnique({
      where: { id: personId },
      select: { companyId: true },
    });
    if (!found) throw new CompanyError('You cannot remove that person', 403);
    await lockCompany(tx, found.companyId);
    const person = await tx.company_people.findUnique({ where: { id: personId } });
    if (!person) throw new CompanyError('You cannot remove that person', 403);

    const role = await staffRole(tx, person.companyId, actorId);
    const allowed =
      person.userId === actorId ||
      invitableRoles(role).includes(person.role as CompanyRole) ||
      // An admin can take back an owner invite, for example one sent to the wrong address.
      (isAdmin && person.role === 'OWNER' && person.status === 'PENDING');
    if (!allowed) throw new CompanyError('You cannot remove that person', 403);
    if (person.status !== 'PENDING' && person.status !== 'ACCEPTED') {
      throw new CompanyError('They have already left', 409);
    }
    if (person.role === 'OWNER' && person.status === 'ACCEPTED') {
      const others = await tx.company_people.count({
        where: {
          companyId: person.companyId,
          role: 'OWNER',
          status: 'ACCEPTED',
          id: { not: personId },
        },
      });
      if (others === 0) {
        throw new CompanyError('A company needs an owner. Add another owner first', 409);
      }
    }
    await tx.company_people.update({
      where: { id: personId },
      data: {
        status: person.status === 'PENDING' ? 'CANCELLED' : 'ENDED',
        codeHash: null,
        endedAt: now,
        endedBy: actorId,
      },
    });
  });
  if (isAdmin) logger.info('Admin removed a company place', { userId: actorId, personId });
}

/** The companies someone belongs to, as staff or as an artist. */
export async function listMyPlaces(userId: string) {
  const places = await prisma.company_people.findMany({
    where: { userId, status: 'ACCEPTED' },
    select: { id: true, companyId: true, role: true, company: { select: { name: true } } },
    orderBy: { acceptedAt: 'asc' },
  });
  return places.map(({ company, role, ...place }) => ({
    ...place,
    role: role as CompanyRole,
    companyName: company.name,
  }));
}

export interface RosterArtist {
  personId: string;
  name: string;
  members: number;
  itemsSold: number;
  itemSalesCents: number;
  membershipCents: number;
}

export interface CompanySales {
  itemsSold: number;
  grossCents: number;
  refundsCents: number;
  /** DirectFanz's share, less what it gives back on refunds. */
  platformFeeCents: number;
}

/**
 * What the company itself sold (src/lib/release-seller.ts), whether or not the artist is
 * still on its roster. Before card fees, costs and any split with its artists.
 */
async function companySales(companyId: string): Promise<CompanySales> {
  const [row] = await prisma.$queryRaw<CompanySales[]>`
    SELECT
      COUNT(*) FILTER (WHERE status = 'PAID')::int AS "itemsSold",
      COALESCE(SUM(amount), 0)::float8 AS "grossCents",
      COALESCE(SUM(refunded), 0)::float8 AS "refundsCents",
      COALESCE(SUM(fee - ROUND(fee * refunded / NULLIF(amount, 0))), 0)::float8 AS "platformFeeCents"
    FROM (
      SELECT p."status" AS status,
        ROUND(p."amount" * 100) AS amount,
        ROUND(p."platformFee" * 100) AS fee,
        CASE WHEN p."status" = 'REFUNDED' THEN ROUND(p."amount" * 100)
          -- Refund records are cumulative, so take the highest.
          ELSE COALESCE((SELECT MAX(l."refundedMinor") FROM "see_sales_ledger" l
            WHERE l."purchaseId" = p."id"), 0)
        END AS refunded
      FROM "purchases" p
      WHERE p."sellerCompanyId" = ${companyId}
        AND p."status" IN ('PAID', 'REFUNDED') AND p."currency" = 'usd'
    ) sold`;
  return row;
}

/**
 * What staff see: the people in the company, and totals for artists who
 * accepted. Never fans, payout details or messages. Sales leave out full refunds
 * and the partial refunds DirectFanz records (S.E.E. releases only), and are
 * before DirectFanz's share and card fees.
 */
export async function getCompany(viewerId: string, companyId: string, now: Date = new Date()) {
  const role = await staffRole(prisma, companyId, viewerId);
  if (!role) throw new CompanyError('Company not found', 404);

  const company = await prisma.companies.findUniqueOrThrow({
    where: { id: companyId },
    select: { internal: true },
  });
  const people = await prisma.company_people.findMany({
    where: { companyId, ...openPlace(now) },
    select: {
      id: true,
      email: true,
      role: true,
      status: true,
      userId: true,
      user: { select: { displayName: true } },
    },
    orderBy: { createdAt: 'asc' },
  });
  const artists = people.filter(p => p.role === 'ARTIST' && p.status === 'ACCEPTED' && p.userId);
  const ids = artists.map(p => p.userId as string);

  // Fan ids, not rows: one fan can hold two tiers of the same artist.
  const [members, sales, partialRefunds, invoices] = await Promise.all([
    prisma.subscriptions.groupBy({
      by: ['artistId', 'fanId'],
      where: { artistId: { in: ids }, status: 'ACTIVE' },
    }),
    prisma.purchases.groupBy({
      by: ['artistId'],
      where: { artistId: { in: ids }, status: 'PAID', currency: 'usd' },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    // A partly refunded purchase stays PAID. Its refunds are cumulative, so take the highest.
    prisma.$queryRaw<{ artistId: string; refundedMinor: number }[]>`
      SELECT "artistId", SUM(refunded)::float8 AS "refundedMinor"
      FROM (
        SELECT p."artistId", MAX(l."refundedMinor") AS refunded
        FROM "purchases" p
        JOIN "see_sales_ledger" l ON l."purchaseId" = p."id"
        WHERE p."artistId" = ANY(${ids}) AND p."status" = 'PAID' AND p."currency" = 'usd'
        GROUP BY p."id", p."artistId"
      ) latest
      GROUP BY "artistId"`,
    Promise.all(
      ids.map(artistId =>
        prisma.invoices.aggregate({
          where: { status: 'PAID', subscriptions: { artistId } },
          _sum: { amount: true },
        })
      )
    ),
  ]);

  const roster: RosterArtist[] = artists
    .map((person, index) => {
      const sold = sales.find(row => row.artistId === person.userId);
      const refunded = partialRefunds.find(row => row.artistId === person.userId);
      return {
        personId: person.id,
        name: person.user?.displayName ?? person.email,
        members: members.filter(row => row.artistId === person.userId).length,
        itemsSold: sold?._count._all ?? 0,
        itemSalesCents: toCents(sold?._sum.amount) - (refunded?.refundedMinor ?? 0),
        membershipCents: toCents(invoices[index]._sum.amount),
      };
    })
    .sort((a, b) => b.itemSalesCents + b.membershipCents - (a.itemSalesCents + a.membershipCents));

  return {
    role,
    roster,
    // Only Streetlight's own company can be a seller.
    ownSales: company.internal ? await companySales(companyId) : null,
    people: people.map(({ id, email, role: personRole, status }) => ({
      id,
      email,
      role: personRole as CompanyRole,
      pending: status === 'PENDING',
    })),
  };
}

/** Admins only: whether each company has an owner yet, and nothing about its artists. */
export async function listCompaniesForAdmin(actorId: string, now: Date = new Date()) {
  if (!(await isAdminInDatabase(actorId))) throw new CompanyError('Admins only', 403);
  const companies = await prisma.companies.findMany({
    select: {
      id: true,
      name: true,
      internal: true,
      people: {
        where: { role: 'OWNER', ...openPlace(now) },
        select: { id: true, email: true, status: true },
      },
    },
    orderBy: [{ internal: 'desc' }, { name: 'asc' }],
  });
  return companies.map(({ people, ...company }) => {
    const invite = people.find(p => p.status === 'PENDING');
    return {
      ...company,
      owners: people.filter(p => p.status === 'ACCEPTED').length,
      ownerInvite: invite ? { id: invite.id, email: invite.email } : null,
    };
  });
}

/** For account deletion: end the person's places and drop their email from past ones. */
export async function eraseCompanyPlaces(userId: string, now: Date = new Date()): Promise<void> {
  await prisma.company_people.updateMany({
    where: { userId, status: 'ACCEPTED' },
    data: { status: 'ENDED', endedAt: now, endedBy: userId },
  });
  await prisma.company_people.updateMany({
    where: { userId },
    data: { email: 'deleted@deleted.invalid' },
  });
}
