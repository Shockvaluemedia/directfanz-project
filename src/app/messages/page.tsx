import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import { listContacts, listConversations } from '@/lib/messages';
import { prisma } from '@/lib/prisma';
import { MessagesView } from '@/components/stage/messages-view';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Messages | DirectFanz' };

interface MessagesPageProps {
  searchParams: Promise<{ with?: string | string[] }>;
}

// Direct messages between artists and their members. `?with=<user id>` opens
// one conversation. Who may write to whom is decided in src/lib/messages.ts.
export default async function MessagesPage({ searchParams }: MessagesPageProps) {
  const requested = (await searchParams).with;
  const withId = typeof requested === 'string' ? requested : null;

  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    const back = withId ? `/messages?with=${encodeURIComponent(withId)}` : '/messages';
    redirect(`/auth/signin?callbackUrl=${encodeURIComponent(back)}`);
  }

  const me = { id: session.user.id, role: session.user.role ?? 'FAN' };
  const [conversations, contacts, selected] = await Promise.all([
    listConversations(me.id),
    listContacts(me),
    withId && withId !== me.id
      ? prisma.users.findUnique({
          where: { id: withId },
          select: { id: true, displayName: true, avatar: true, role: true },
        })
      : null,
  ]);

  return (
    <MessagesView me={me} conversations={conversations} contacts={contacts} selected={selected} />
  );
}
