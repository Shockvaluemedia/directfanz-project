/**
 * Find the account a sign-in address belongs to.
 *
 * Registration stores addresses trimmed and lower-cased, but older accounts may
 * have been stored with the case the user typed. Try the address as typed, then
 * its lower-cased form, then a case-insensitive match, so both kinds of account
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

  return prisma.users.findFirst({
    where: { email: { equals: typed, mode: 'insensitive' } },
  });
}
