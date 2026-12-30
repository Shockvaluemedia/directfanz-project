import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { SettingsView } from '@/components/stage/settings-view';
import { authOptions } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { readNotificationPreferences } from '@/lib/notification-types';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Settings | DirectFanz' };

/** Whether a request to delete the account is waiting. The page works without it. */
async function deletionRequested(userId: string): Promise<boolean> {
  try {
    const where = { userId, type: 'DATA_DELETION', status: 'PENDING' };
    return (await prisma.gdpr_requests.count({ where })) > 0;
  } catch (error) {
    logger.error('Deletion request lookup failed', { userId }, error as Error);
    return false;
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
      deletionRequested={await deletionRequested(user.id)}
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
