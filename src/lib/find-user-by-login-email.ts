/**
 * Find the account a sign-in address belongs to.
 *
 * Registration stores addresses trimmed and lower-cased, but older accounts may
 * have been stored with the case the user typed. Try the address as typed, then
 * its lower-cased form, then an exact case-insensitive match, so both kinds of account
 * can sign in whatever case is entered.
 */
import { prisma } from './prisma';

export async function findUserByLoginEmail(email: string) {
  const typed = email.trim();
  const exact = await prisma.users.findUnique({ where: { email: typed } });
  if (exact) return exact;

  const lower = typed.toLowerCase();
  if (lower !== typed) {
    const normalised = await prisma.users.findUnique({ where: { email: lower } });
    if (normalised) return normalised;
  }

  // Literal case-insensitive comparison. Prisma's `mode: 'insensitive'` uses
  // ILIKE on PostgreSQL without escaping `%` and `_`, so an address containing
  // them could match someone else's account.
  const matches = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM users WHERE lower(email) = lower(${typed}) LIMIT 2
  `;
  // Two accounts differing only in case: refuse rather than guess.
  if (matches.length !== 1) return null;
  return prisma.users.findUnique({ where: { id: matches[0].id } });
}
