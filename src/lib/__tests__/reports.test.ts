import { prisma } from '@/lib/prisma';

jest.mock('@/lib/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    securityEvent: jest.fn(),
  },
}));
jest.mock('@/lib/notifications', () => ({ sendEmail: jest.fn() }));
jest.mock('@/lib/admin-moderation', () => ({
  ...jest.requireActual('@/lib/admin-moderation'),
  reviewContent: jest.fn(),
  setUserBanned: jest.fn(),
}));
jest.mock('@/lib/prisma', () => ({
  prisma: {
    reports: { findUnique: jest.fn(), updateMany: jest.fn(), update: jest.fn() },
    content: { findMany: jest.fn() },
    comments: { findMany: jest.fn(), deleteMany: jest.fn() },
    users: { findMany: jest.fn(), findUnique: jest.fn() },
  },
}));

const { sendEmail } = require('@/lib/notifications');
const { reviewContent, setUserBanned } = require('@/lib/admin-moderation');
import { decideReport, parseEvidence } from '../reports';

const db = prisma as any;
const owner = { id: 'artist-1', displayName: 'Casey' };
const report = (overrides = {}) => ({
  id: 'r1',
  targetType: 'CONTENT',
  targetId: 'c1',
  status: 'PENDING',
  resolution: null,
  action: null,
  reviewedBy: null,
  reviewedAt: null,
  ...overrides,
});
const decide = (overrides = {}) =>
  decideReport({ reportId: 'r1', adminId: 'admin-1', status: 'resolved', ...overrides });

beforeEach(() => {
  jest.resetAllMocks();
  db.reports.findUnique.mockResolvedValue(report());
  db.reports.updateMany.mockResolvedValue({ count: 1 });
  db.content.findMany.mockResolvedValue([{ id: 'c1', title: 'Track', users: owner }]);
  db.comments.findMany.mockResolvedValue([]);
  db.users.findMany.mockResolvedValue([]);
  db.users.findUnique.mockResolvedValue({ email: 'casey@example.com', displayName: 'Casey' });
});

describe('parseEvidence', () => {
  it('reads links and survives empty or broken values', () => {
    expect(parseEvidence('["https://a.example/1"]')).toEqual(['https://a.example/1']);
    expect(parseEvidence('')).toEqual([]);
    expect(parseEvidence('{nope')).toEqual([]);
  });
});

describe('decideReport', () => {
  it('takes content down through the shared review', async () => {
    reviewContent.mockResolvedValue({ id: 'c1' });
    await decide({ action: 'content_removal', resolution: 'Hateful' });
    expect(reviewContent).toHaveBeenCalledWith({
      contentId: 'c1',
      adminId: 'admin-1',
      decision: 'REJECTED',
      reason: 'Hateful',
    });
    expect(db.reports.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1', status: { in: ['PENDING', 'REVIEWING'] } },
        data: expect.objectContaining({ status: 'RESOLVED', action: 'CONTENT_REMOVAL' }),
      })
    );
  });

  it('bans whoever is behind the reported item', async () => {
    await decide({ action: 'permanent_ban' });
    expect(setUserBanned).toHaveBeenCalledWith({
      userId: 'artist-1',
      adminId: 'admin-1',
      isBanned: true,
    });
  });

  it('escapes the title in the warning email', async () => {
    db.content.findMany.mockResolvedValue([{ id: 'c1', title: '<b>x</b>', users: owner }]);
    sendEmail.mockResolvedValue(true);
    await decide({ action: 'warning' });
    expect(sendEmail.mock.calls[0][0].html).toContain('&lt;b&gt;x');
  });

  it('reopens the report when the warning was not sent', async () => {
    sendEmail.mockResolvedValue(undefined);
    await expect(decide({ action: 'warning' })).rejects.toMatchObject({ status: 503 });
    expect(db.reports.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'PENDING' }) })
    );
  });

  it('does nothing when another admin already handled it', async () => {
    db.reports.updateMany.mockResolvedValue({ count: 0 });
    await expect(decide({ action: 'permanent_ban' })).rejects.toMatchObject({ status: 409 });
    expect(setUserBanned).not.toHaveBeenCalled();
  });

  it('refuses an action on a report that is not being resolved', async () => {
    await expect(
      decide({ status: 'dismissed', action: 'permanent_ban' })
    ).rejects.toMatchObject({ status: 400 });
    expect(db.reports.updateMany).not.toHaveBeenCalled();
  });
});
