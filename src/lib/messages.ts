import { prisma } from '@/lib/prisma';

/** How many conversations, and how many contacts, one page of the list holds. */
export const LIST_PAGE_SIZE = 100;

/** Longest text one message may hold. */
export const MESSAGE_MAX_LENGTH = 1000;

interface Person {
  id: string;
  role: string;
}

/**
 * Why `sender` may not write to `recipient`, or null when they may.
 *
 * Fans write to artists whose members they are. They can also answer an artist
 * or admin who wrote to them first, so a reply never bounces after a membership
 * ends. Fans do not message each other; that is what the fan board is for.
 */
export async function messageBlockedReason(
  sender: Person,
  recipient: Person
): Promise<string | null> {
  if (sender.id === recipient.id) return 'You cannot message yourself';
  if (sender.role !== 'FAN') return null;
  if (recipient.role === 'FAN') return 'Fans can only message artists';

  const [membership, earlierMessage] = await Promise.all([
    prisma.subscriptions.findFirst({
      where: { fanId: sender.id, artistId: recipient.id, status: 'ACTIVE' },
      select: { id: true },
    }),
    prisma.messages.findFirst({
      where: { senderId: recipient.id, recipientId: sender.id },
      select: { id: true },
    }),
  ]);
  if (membership || earlierMessage) return null;
  return recipient.role === 'ARTIST'
    ? 'You must be a member to message this artist'
    : 'You can only reply to this person';
}

export interface ConversationSummary {
  person: { id: string; displayName: string; avatar: string | null; role: string };
  lastMessage: { content: string; createdAt: string; mine: boolean };
  unreadCount: number;
}

/** Everyone the user has exchanged messages with, most recent first. */
export async function listConversations(
  userId: string,
  limit = LIST_PAGE_SIZE
): Promise<ConversationSummary[]> {
  // The latest message with each person. Prisma can't express "latest per group"
  // across two columns, so this one is SQL; the names are quoted because the
  // columns are camelCase.
  const latest = await prisma.$queryRaw<
    Array<{ otherId: string; senderId: string; content: string; createdAt: Date }>
  >`
    SELECT * FROM (
      SELECT DISTINCT ON (1)
             CASE WHEN m."senderId" = ${userId} THEN m."recipientId" ELSE m."senderId" END AS "otherId",
             m."senderId", m."content", m."createdAt"
        FROM "messages" m
       WHERE m."senderId" = ${userId} OR m."recipientId" = ${userId}
       ORDER BY 1, m."createdAt" DESC, m."id" DESC
    ) latest
    ORDER BY "createdAt" DESC
    LIMIT ${limit}
  `;
  if (latest.length === 0) return [];

  const ids = latest.map(row => row.otherId);
  const [people, unread] = await Promise.all([
    prisma.users.findMany({
      where: { id: { in: ids } },
      select: { id: true, displayName: true, avatar: true, role: true },
    }),
    prisma.messages.groupBy({
      by: ['senderId'],
      where: { senderId: { in: ids }, recipientId: userId, readAt: null },
      _count: { id: true },
    }),
  ]);
  const personById = new Map(people.map(person => [person.id, person]));
  const unreadById = new Map(unread.map(row => [row.senderId, row._count.id]));

  return latest.flatMap(row => {
    const person = personById.get(row.otherId);
    if (!person) return [];
    return [
      {
        person,
        lastMessage: {
          content: row.content,
          createdAt: row.createdAt.toISOString(),
          mine: row.senderId === userId,
        },
        unreadCount: unreadById.get(row.otherId) ?? 0,
      },
    ];
  });
}

/**
 * People the user can start a conversation with: an artist's active members, or
 * the artists a fan is a member of. Most recent members first.
 */
export async function listContacts(user: Person, limit = LIST_PAGE_SIZE) {
  if (user.role !== 'ARTIST' && user.role !== 'FAN') return [];
  const mine = user.role === 'ARTIST' ? { artistId: user.id } : { fanId: user.id };
  const memberships = await prisma.subscriptions.findMany({
    where: { ...mine, status: 'ACTIVE' },
    orderBy: { createdAt: 'desc' },
    distinct: [user.role === 'ARTIST' ? 'fanId' : 'artistId'],
    take: limit,
    select: { fanId: true, artistId: true },
  });
  const ids = memberships.map(row => (user.role === 'ARTIST' ? row.fanId : row.artistId));
  if (ids.length === 0) return [];

  const people = await prisma.users.findMany({
    where: { id: { in: ids } },
    select: { id: true, displayName: true, avatar: true, role: true },
  });
  const personById = new Map(people.map(person => [person.id, person]));
  return ids.flatMap(id => personById.get(id) ?? []);
}
