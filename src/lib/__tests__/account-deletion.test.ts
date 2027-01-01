/** @jest-environment node */
/** One database table, with nothing in it. */
const mockTable = () => ({
  findUnique: jest.fn(),
  findUniqueOrThrow: jest.fn(),
  findMany: jest.fn().mockResolvedValue([]),
  count: jest.fn().mockResolvedValue(0),
  update: jest.fn().mockResolvedValue({}),
  updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
  createMany: jest.fn().mockResolvedValue({ count: 0 }),
});

jest.mock('@/lib/prisma', () => {
  const tables: Record<string, unknown> = {};
  const prisma: any = new Proxy(tables, {
    get: (_target, name: string) => {
      if (name === '$transaction') return (work: any) => work(prisma);
      if (name === '__esModule' || name === 'then') return undefined;
      return (tables[name] ??= mockTable());
    },
  });
  return { prisma };
});
jest.mock('@/lib/stripe', () => ({ stripe: { subscriptions: { cancel: jest.fn() } } }));
jest.mock('@/lib/email', () => ({ sendEmail: jest.fn() }));
jest.mock('@/lib/ivs', () => ({ removeChannel: jest.fn() }));
jest.mock('@/lib/storage', () => ({
  ...jest.requireActual('@/lib/storage/refs'),
  deleteStoredFile: jest.fn(),
}));
jest.mock('@/lib/companies', () => ({
  eraseCompanyPlaces: jest.fn(),
  lockCompany: jest.fn(),
}));
jest.mock('@/lib/see/media-lock', () => ({ deleteUnlockedContent: jest.fn() }));
jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import { deletionBlocker, deletionDate, runAccountDeletions } from '@/lib/account-deletion';
import { lockCompany } from '@/lib/companies';
import { sendEmail } from '@/lib/email';
import { removeChannel } from '@/lib/ivs';
import { prisma } from '@/lib/prisma';
import { deleteUnlockedContent } from '@/lib/see/media-lock';
import { deleteStoredFile } from '@/lib/storage';
import { stripe } from '@/lib/stripe';

const db = prisma as any;
const cancel = stripe.subscriptions.cancel as unknown as jest.Mock;
const now = new Date('2027-02-01T12:00:00Z');

/** What the two lookups of a run find: requests past the 30 days, and closed accounts. */
function requests({ due = [], closed = [] }: { due?: string[]; closed?: string[] }) {
  db.gdpr_requests.findMany.mockImplementation(async ({ where }: any) =>
    (where.status === 'PENDING' ? due : closed).map(userId => ({ id: `r-${userId}`, userId }))
  );
}

function membership(stripeSubscriptionId: string) {
  db.subscriptions.findMany.mockResolvedValue([{ id: 's1', artistId: 'a1', stripeSubscriptionId }]);
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const name of ['company_people', 'live_streams', 'events', 'content', 'messages']) {
    db[name].findMany.mockResolvedValue([]);
  }
  for (const name of [
    'company_people',
    'see_artists',
    'purchases',
    'subscriptions',
    'board_replies',
  ]) {
    db[name].count.mockResolvedValue(0);
  }
  db.board_replies.findMany.mockResolvedValue([]);
  db.fan_list_members.findMany.mockResolvedValue([]);
  db.subscriptions.findMany.mockResolvedValue([]);
  db.gdpr_requests.updateMany.mockResolvedValue({ count: 1 });
  db.users.findUnique.mockResolvedValue({ role: 'FAN' });
  db.users.findUniqueOrThrow.mockResolvedValue({
    email: 'fan@example.test',
    avatar: '/api/media/content/x/me.png',
  });
  db.artists.findUnique.mockResolvedValue({ stripeAccountId: 'acct_1' });
  (sendEmail as jest.Mock).mockResolvedValue(undefined);
  (deleteStoredFile as jest.Mock).mockResolvedValue(undefined);
  (deleteUnlockedContent as jest.Mock).mockResolvedValue('deleted');
  cancel.mockResolvedValue({});
  requests({});
});

it('gives people 30 days', () => {
  expect(deletionDate(new Date('2027-01-01T00:00:00Z')).toISOString()).toBe(
    '2027-01-31T00:00:00.000Z'
  );
});

describe('what holds a deletion up', () => {
  it('is nothing for an ordinary account', async () => {
    expect(await deletionBlocker('u1')).toBeNull();
  });

  it('is being an admin', async () => {
    db.users.findUnique.mockResolvedValue({ role: 'ADMIN' });
    expect(await deletionBlocker('u1')).toMatch(/admin/);
  });

  it('is being the only owner of a company, not one of two', async () => {
    db.company_people.findMany.mockResolvedValue([{ companyId: 'c1' }]);
    expect(await deletionBlocker('u1')).toMatch(/another owner/);
    db.company_people.count.mockResolvedValue(1);
    expect(await deletionBlocker('u1')).toBeNull();
  });

  it('is a release managed with Streetlight', async () => {
    db.see_artists.count.mockResolvedValue(1);
    expect(await deletionBlocker('u1')).toMatch(/Streetlight/);
    expect(db.see_artists.count).toHaveBeenCalledWith({ where: { localArtistId: 'u1' } });
  });

  it('is tickets that fans still hold', async () => {
    db.purchases.count.mockResolvedValue(2);
    expect(await deletionBlocker('u1')).toMatch(/tickets/);
  });
});

describe('a run', () => {
  it('looks only at requests older than 30 days, and closes before it erases', async () => {
    requests({ due: ['u1'] });
    expect(await runAccountDeletions(now)).toEqual({ closed: 1, erased: 0, blocked: 0, failed: 0 });

    const [due, closed] = db.gdpr_requests.findMany.mock.calls.map(([query]: any) => query.where);
    expect(due.requestDate.lte.toISOString()).toBe('2027-01-02T12:00:00.000Z');
    expect(closed.updatedAt.lte.toISOString()).toBe('2027-02-01T11:00:00.000Z');
    expect(db.users.update).toHaveBeenCalledTimes(1);
    expect(db.users.update.mock.calls[0][0].data.status).toBe('DELETED');
    expect(db.users.update.mock.calls[0][0].data.email).toBeUndefined();
  });

  it('leaves the account alone when the person canceled a moment earlier', async () => {
    requests({ due: ['u1'] });
    db.gdpr_requests.updateMany.mockResolvedValue({ count: 0 });
    expect((await runAccountDeletions(now)).closed).toBe(0);
    expect(db.users.update).not.toHaveBeenCalled();
  });

  it('counts a blocked request and leaves it waiting', async () => {
    requests({ due: ['u1'] });
    db.purchases.count.mockResolvedValue(1);
    expect(await runAccountDeletions(now)).toMatchObject({ closed: 0, blocked: 1, failed: 0 });
    expect(db.gdpr_requests.updateMany).not.toHaveBeenCalled();
  });

  it('cancels memberships on the account of the artist who bills them', async () => {
    membership('sub_1');
    expect((await runAccountDeletions(now)).failed).toBe(0);
    expect(cancel).toHaveBeenCalledWith('sub_1', { stripeAccount: 'acct_1' });
    expect(db.subscriptions.update.mock.calls[0][0].data.status).toBe('CANCELED');
  });

  it('never calls Stripe for a simulated membership', async () => {
    membership('sim_1');
    await runAccountDeletions(now);
    expect(cancel).not.toHaveBeenCalled();
    expect(db.subscriptions.update).toHaveBeenCalled();
  });

  it('accepts a membership that Stripe no longer has', async () => {
    membership('sub_1');
    cancel.mockRejectedValue(Object.assign(new Error('gone'), { code: 'resource_missing' }));
    expect((await runAccountDeletions(now)).failed).toBe(0);
    expect(db.subscriptions.update).toHaveBeenCalled();
  });

  it('erases nothing while Stripe could still charge', async () => {
    membership('sub_1');
    cancel.mockRejectedValue(new Error('Stripe is down'));
    requests({ closed: ['u1'] });
    db.subscriptions.count.mockResolvedValue(1);
    expect(await runAccountDeletions(now)).toMatchObject({ erased: 0, failed: 2 });
    expect(db.subscriptions.update).not.toHaveBeenCalled();
    expect(db.users.update).not.toHaveBeenCalled();
    expect(deleteStoredFile).not.toHaveBeenCalled();
  });

  it('erases the person, finishes the request and tells them at their old address', async () => {
    requests({ closed: ['u1'] });
    expect((await runAccountDeletions(now)).erased).toBe(1);
    expect(db.users.update.mock.calls[0][0].data).toMatchObject({
      email: 'deleted-u1@deleted.invalid',
      displayName: 'Deleted user',
      password: null,
      avatar: null,
      bio: null,
    });
    expect(deleteStoredFile).toHaveBeenCalledWith('/api/media/content/x/me.png', 'u1');
    expect(db.gdpr_requests.updateMany.mock.calls.at(-1)[0].data.status).toBe('COMPLETED');
    expect((sendEmail as jest.Mock).mock.calls[0][0].to).toBe('fan@example.test');
  });

  it('keeps uploads that fans bought, and removes the files of the rest with their row', async () => {
    requests({ closed: ['a1'] });
    db.content.findMany.mockResolvedValue([
      { id: 'sold', fileUrl: '/api/media/content/x/sold.mp3', thumbnailUrl: null },
      { id: 'unsold', fileUrl: '/api/media/content/x/unsold.mp3', thumbnailUrl: null },
    ]);
    (deleteUnlockedContent as jest.Mock).mockImplementation(
      async (id, { keepSold, removeFiles }) => {
        if (id === 'sold' && keepSold) return 'sold';
        await removeFiles();
        return 'deleted';
      }
    );
    await runAccountDeletions(now);
    const files = (deleteStoredFile as jest.Mock).mock.calls.map(([file]) => file);
    expect(files).toContain('/api/media/content/x/unsold.mp3');
    expect(files).not.toContain('/api/media/content/x/sold.mp3');
  });

  it('removes recordings, except of a party that fans paid to see', async () => {
    requests({ closed: ['a1'] });
    const party = (id: string) => ({
      id,
      recordingUrl: `/api/media/content/x/${id}.mp4`,
      thumbnailUrl: null,
      stream_recordings: [],
    });
    db.live_streams.findMany.mockImplementation(async ({ select }: any) =>
      select.recordingUrl ? [party('free'), party('paid')] : []
    );
    db.purchases.count.mockImplementation(async ({ where }: any) =>
      where.itemId?.in?.includes('paid') && where.status.in.includes('PENDING') ? 1 : 0
    );
    await runAccountDeletions(now);
    const files = (deleteStoredFile as jest.Mock).mock.calls.map(([file]) => file);
    expect(files).toContain('/api/media/content/x/free.mp4');
    expect(files).not.toContain('/api/media/content/x/paid.mp4');
    expect(db.live_streams.update).toHaveBeenCalledTimes(1);
    expect(db.live_streams.update.mock.calls[0][0]).toMatchObject({
      where: { id: 'free' },
      data: { recordingUrl: null },
    });
  });

  it('waits while a fan is still paying the artist', async () => {
    requests({ closed: ['a1'] });
    db.purchases.count.mockImplementation(async ({ where }: any) =>
      where.status === 'PENDING' ? 1 : 0
    );
    expect(await runAccountDeletions(now)).toMatchObject({ erased: 0, failed: 1 });
    expect(deleteStoredFile).not.toHaveBeenCalled();
  });

  it('tells the marketing tool to stop, by id only, and keeps opt-outs it has not taken', async () => {
    process.env.MARKETING_WEBHOOK_URL = 'https://hooks.example.test/x';
    process.env.MARKETING_WEBHOOK_SECRET = 'secret';
    requests({ closed: ['u1'] });
    db.fan_list_members.findMany.mockResolvedValue([
      {
        artistId: 'a1',
        fanId: 'u1',
        emailConsentedAt: now,
        smsConsentedAt: now,
        smsPhone: '+1555',
      },
      { artistId: 'a2', fanId: 'u1', emailConsentedAt: now, emailUnsubscribedAt: now },
    ]);
    await runAccountDeletions(now);
    delete process.env.MARKETING_WEBHOOK_URL;
    delete process.env.MARKETING_WEBHOOK_SECRET;

    const rows = db.marketing_events.createMany.mock.calls[0][0].data;
    expect(rows.map((row: any) => row.type)).toEqual(['email.opted_out', 'sms.opted_out']);
    expect(rows[0].payload).toMatchObject({ artist: { id: 'a1' }, fan: { id: 'u1' } });
    expect(JSON.stringify(rows)).not.toContain('+1555');
    expect(db.marketing_events.deleteMany.mock.calls[0][0].where.NOT.status).toBe('PENDING');
  });

  it('removes files on both sides of a conversation, each as its sender', async () => {
    requests({ closed: ['u1'] });
    db.messages.findMany.mockResolvedValue([
      { attachmentUrl: '/api/media/content/x/mine.png', senderId: 'u1' },
      { attachmentUrl: '/api/media/content/x/theirs.png', senderId: 'u2' },
    ]);
    await runAccountDeletions(now);
    expect(deleteStoredFile).toHaveBeenCalledWith('/api/media/content/x/mine.png', 'u1');
    expect(deleteStoredFile).toHaveBeenCalledWith('/api/media/content/x/theirs.png', 'u2');
  });

  it('removes challenge entries, playlist covers and campaign banners from storage', async () => {
    requests({ closed: ['u1'] });
    const file = (name: string) => `/api/media/public/u1/${name}`;
    db.challenge_submissions.findMany.mockResolvedValueOnce([
      { contentUrl: file('entry.mp4'), thumbnailUrl: file('entry.jpg') },
    ]);
    db.playlists.findMany.mockResolvedValueOnce([{ coverImage: file('cover.jpg') }]);
    db.campaigns.findMany.mockResolvedValueOnce([{ bannerImage: file('banner.jpg') }]);
    expect((await runAccountDeletions(now)).erased).toBe(1);
    for (const name of ['entry.mp4', 'entry.jpg', 'cover.jpg', 'banner.jpg']) {
      expect(deleteStoredFile).toHaveBeenCalledWith(file(name), 'u1');
    }
  });

  it('keeps a file that its sender also sent to someone else', async () => {
    requests({ closed: ['u1'] });
    db.messages.findMany.mockResolvedValue([
      { attachmentUrl: '/api/media/content/x/shared.png', senderId: 'u2' },
    ]);
    db.messages.count.mockResolvedValueOnce(1);
    expect((await runAccountDeletions(now)).erased).toBe(1);
    expect(deleteStoredFile).not.toHaveBeenCalledWith(
      '/api/media/content/x/shared.png',
      expect.anything()
    );
  });

  it('deletes unused invites before clearing the email that limits who can use them', async () => {
    requests({ closed: ['u1'] });
    await runAccountDeletions(now);
    const unused = db.artist_invites.deleteMany;
    expect(unused.mock.calls[0][0].where).toMatchObject({
      email: { equals: 'fan@example.test' },
      usedAt: null,
    });
    expect(unused.mock.invocationCallOrder[0]).toBeLessThan(
      db.artist_invites.updateMany.mock.invocationCallOrder[0]
    );
    expect(db.company_people.deleteMany.mock.calls[0][0].where).toMatchObject({ userId: null });
  });

  it('tries again when a live channel cannot be removed', async () => {
    requests({ closed: ['a1'] });
    db.live_streams.findMany.mockImplementation(async ({ select }: any) =>
      select.ivsChannelArn ? [{ ivsChannelArn: 'arn:1' }] : []
    );
    (removeChannel as jest.Mock).mockRejectedValueOnce(new Error('IVS is down'));
    expect(await runAccountDeletions(now)).toMatchObject({ erased: 0, failed: 1 });
    expect(db.users.update).not.toHaveBeenCalled();
  });

  it('takes everything off sale again when it erases', async () => {
    requests({ closed: ['a1'] });
    await runAccountDeletions(now);
    expect(db.tiers.updateMany).toHaveBeenCalledWith({
      where: { artistId: 'a1' },
      data: { isActive: false },
    });
  });

  it('ends company places when it closes, after locking the company', async () => {
    requests({ due: ['u1'] });
    db.company_people.findMany.mockResolvedValue([{ companyId: 'c1' }]);
    db.company_people.count.mockResolvedValue(1);
    expect((await runAccountDeletions(now)).closed).toBe(1);
    expect(lockCompany).toHaveBeenCalledWith(expect.anything(), 'c1');
    expect(db.company_people.count.mock.calls[0][0].where.user.status.notIn).toContain('DELETED');
    expect(db.company_people.updateMany.mock.calls[0][0].data.status).toBe('ENDED');
  });

  it('keeps a file that a sold upload shares with an unsold one, in either stored form', async () => {
    process.env.AWS_S3_BUCKET_NAME = 'media';
    requests({ closed: ['a1'] });
    db.content.findMany.mockResolvedValue([
      { id: 'unsold', fileUrl: '/api/media/content/x/same.mp3', thumbnailUrl: null },
    ]);
    (deleteUnlockedContent as jest.Mock).mockImplementation(async (_id, { removeFiles }) => {
      await removeFiles();
      return 'deleted';
    });
    db.content.count.mockResolvedValueOnce(1);
    await runAccountDeletions(now);
    delete process.env.AWS_S3_BUCKET_NAME;
    expect(db.content.count.mock.calls[0][0].where).toMatchObject({
      id: { not: 'unsold' },
      OR: [
        { fileUrl: { in: ['/api/media/content/x/same.mp3', 's3://media/content/x/same.mp3'] } },
        {},
      ],
    });
    expect(deleteStoredFile).not.toHaveBeenCalledWith(
      '/api/media/content/x/same.mp3',
      expect.anything()
    );
  });

  it('keeps the row for the next run when a file cannot be deleted', async () => {
    requests({ closed: ['u1'] });
    (deleteStoredFile as jest.Mock).mockRejectedValue(new Error('storage down'));
    expect(await runAccountDeletions(now)).toMatchObject({ erased: 0, failed: 1 });
    expect(db.users.update).not.toHaveBeenCalled();
  });

  it('carries on with other accounts after one fails', async () => {
    requests({ due: ['u1', 'u2'] });
    db.users.findUnique.mockRejectedValueOnce(new Error('timeout'));
    expect(await runAccountDeletions(now)).toMatchObject({ closed: 1, failed: 1 });
  });
});
