import { prisma } from '@/lib/prisma';

/** How long a session or live connection goes on before its account is looked up again. */
export const SESSION_STATUS_CHECK_MS = 10 * 60 * 1000;

/** Whether someone may sign in to and use an account with this status. */
export function mayUseAccount(status: string): boolean {
  return status !== 'BANNED' && status !== 'DELETED';
}

/** False once an account is banned or deleted. A database error keeps people signed in. */
export async function accountIsOpen(userId: string): Promise<boolean> {
  try {
    const user = await prisma.users.findUnique({
      where: { id: userId },
      select: { status: true },
    });
    return user !== null && mayUseAccount(user.status);
  } catch (error) {
    console.error('Session check failed:', error instanceof Error ? error.message : 'Unknown');
    return true;
  }
}
