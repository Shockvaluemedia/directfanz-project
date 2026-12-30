import { prisma } from '@/lib/prisma';
import { listContacts, listConversations, messageBlockedReason } from '@/lib/messages';
// The test setup mocks this module.
const { idSchema } = jest.requireActual('@/lib/validations');

const db = prisma as any;
const fan = { id: 'fan_1', role: 'FAN' };
const artist = { id: 'artist_1', role: 'ARTIST' };

beforeEach(() => {
  jest.clearAllMocks();
  db.subscriptions = { findFirst: jest.fn(), findMany: jest.fn() };
  db.messages = { findFirst: jest.fn(), groupBy: jest.fn() };
  db.users = { ...db.users, findMany: jest.fn() };
  db.$queryRaw = jest.fn();
  db.subscriptions.findFirst.mockResolvedValue(null);
  db.messages.findFirst.mockResolvedValue(null);
});

describe('messageBlockedReason', () => {
  it('lets a member write to their artist', async () => {
    db.subscriptions.findFirst.mockResolvedValue({ id: 'sub_1' });
    expect(await messageBlockedReason(fan, artist)).toBeNull();
    expect(db.subscriptions.findFirst.mock.calls[0][0].where).toEqual({
      fanId: 'fan_1',
      artistId: 'artist_1',
      status: 'ACTIVE',
    });
  });

  it('stops a fan who is not a member', async () => {
    expect(await messageBlockedReason(fan, artist)).toMatch(/must be a member/);
  });

  it('lets a fan answer someone who wrote to them first', async () => {
    db.messages.findFirst.mockResolvedValue({ id: 'm_1' });
    expect(await messageBlockedReason(fan, artist)).toBeNull();
    expect(db.messages.findFirst.mock.calls[0][0].where).toEqual({
      senderId: 'artist_1',
      recipientId: 'fan_1',
    });
  });

  it('stops fans writing to each other, and anyone writing to themselves', async () => {
    expect(await messageBlockedReason(fan, { id: 'fan_2', role: 'FAN' })).toMatch(/only message/);
    expect(await messageBlockedReason(artist, artist)).toMatch(/yourself/);
  });

  it('lets an artist write to a fan', async () => {
    expect(await messageBlockedReason(artist, fan)).toBeNull();
  });
});

describe('listConversations', () => {
  it('joins the latest message with the person and unread count', async () => {
    db.$queryRaw.mockResolvedValue([
      { otherId: 'artist_1', senderId: 'fan_1', content: 'Hi', createdAt: new Date(0) },
      { otherId: 'gone', senderId: 'gone', content: 'x', createdAt: new Date(0) },
    ]);
    const person = { id: 'artist_1', displayName: 'Nova', avatar: null, role: 'ARTIST' };
    db.users.findMany.mockResolvedValue([person]);
    db.messages.groupBy.mockResolvedValue([{ senderId: 'artist_1', _count: { id: 3 } }]);

    expect(await listConversations('fan_1')).toEqual([
      {
        person,
        lastMessage: { content: 'Hi', createdAt: new Date(0).toISOString(), mine: true },
        unreadCount: 3,
      },
    ]);
  });
});

describe('listContacts', () => {
  it('gives an artist each active member once', async () => {
    db.subscriptions.findMany.mockResolvedValue([
      { fanId: 'fan_1', artistId: 'artist_1' },
      { fanId: 'fan_1', artistId: 'artist_1' },
    ]);
    db.users.findMany.mockResolvedValue([
      { id: 'fan_1', displayName: 'F', avatar: null, role: 'FAN' },
    ]);
    expect((await listContacts(artist)).map(person => person.id)).toEqual(['fan_1']);
    expect(db.subscriptions.findMany.mock.calls[0][0].where).toEqual({
      artistId: 'artist_1',
      status: 'ACTIVE',
    });
  });

  it('gives admins nobody', async () => {
    expect(await listContacts({ id: 'admin_1', role: 'ADMIN' })).toEqual([]);
  });
});

describe('idSchema', () => {
  it('accepts the ids real accounts have, old and new', () => {
    expect(idSchema.safeParse('3f2b8c1e-8a55-4d0e-9d38-0c3f5b1a7e42').success).toBe(true);
    expect(idSchema.safeParse('cjld2cjxh0000qzrmn831i7rn').success).toBe(true);
    expect(idSchema.safeParse("x' OR 1=1").success).toBe(false);
    expect(idSchema.safeParse('').success).toBe(false);
  });
});
