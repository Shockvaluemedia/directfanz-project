import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { SettingsView } from '@/components/stage/settings-view';
import { deletionBlocker } from '@/lib/account-deletion';
import { authOptions } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { readNotificationPreferences } from '@/lib/notification-types';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Settings | DirectFanz' };

/** A waiting request to delete the account, and what holds it up. The page works without it. */
async function waitingDeletion(userId: string) {
  try {
    const waiting = await prisma.gdpr_requests.count({
      where: { userId, type: 'DATA_DELETION', status: 'PENDING' },
    });
    if (waiting === 0) return { deletionRequested: false, deletionBlocker: null };
    return { deletionRequested: true, deletionBlocker: await deletionBlocker(userId) };
  } catch (error) {
    logger.error('Deletion request lookup failed', { userId }, error as Error);
    return { deletionRequested: false, deletionBlocker: null };
  }
}

export default async function SettingsPage() {
  const session = await getServerSession(authOptions);
  const user = session?.user?.id
    ? await prisma.users.findUnique({
        where: { id: session.user.id },
        select: {
          id: true,
          displayName: true,
          email: true,
          bio: true,
          avatar: true,
          role: true,
          password: true,
          socialLinks: true,
          notificationPreferences: true,
        },
      })
    : null;
  if (!user) redirect('/auth/signin?callbackUrl=%2Fsettings');

  const links = (user.socialLinks ?? {}) as Record<string, unknown>;
  return (
    <SettingsView
      email={user.email}
      role={user.role}
      {...await waitingDeletion(user.id)}
      hasPassword={Boolean(user.password)}
      profile={{
        displayName: user.displayName,
        bio: user.bio ?? '',
        avatar: user.avatar,
        socialLinks: Object.fromEntries(
          Object.entries(links).filter((entry): entry is [string, string] =>
            Boolean(entry[1] && typeof entry[1] === 'string')
          )
        ),
      }}
      emails={readNotificationPreferences(user.notificationPreferences)}
    />
  );
}
