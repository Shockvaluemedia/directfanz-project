import { hashInviteCode } from '@/lib/artist-invites';
import {
  acceptInvite,
  createCompany,
  eraseCompanyPlaces,
  getCompany,
  invitableRoles,
  invitePerson,
  previewInvite,
  removePerson,
} from '@/lib/companies';
import { prisma } from '@/lib/prisma';

const db = prisma as any;
const NOW = new Date('2026-12-30T12:00:00Z');
const LATER = new Date('2027-01-05T12:00:00Z');

/** People by id: `role` is their DirectFanz role, `place` their staff role in co_1. */
const USERS: Record<string, { email: string; role: string; place?: string }> = {
  owner: { email: 'owner@example.test', role: 'FAN', place: 'OWNER' },
  manager: { email: 'manager@example.test', role: 'FAN', place: 'MANAGER' },
  viewer: { email: 'viewer@example.test', role: 'FAN', place: 'VIEWER' },
  artist: { email: 'artist@example.test', role: 'ARTIST' },
  fan: { email: 'fan@example.test', role: 'FAN' },
  admin: { email: 'admin@example.test', role: 'ADMIN' },
};

const place = (overrides: Record<string, unknown> = {}) => ({
  id: 'p_1',
  companyId: 'co_1',
  email: 'artist@example.test',
  userId: null,
  role: 'ARTIST',
  status: 'PENDING',
  expiresAt: LATER,
  company: { name: 'Test Label' },
  ...overrides,
});

beforeEach(() => {
  jest.resetAllMocks();
  db.$transaction.mockImplementation((run: (tx: unknown) => unknown) => run(db));
  db.$queryRaw = jest.fn().mockResolvedValue([{ id: 'co_1' }]);
  db.users.findUnique.mockImplementation(({ where }: any) =>
    Promise.resolve(USERS[where.id] ?? null)
  );
  // Staff lookups name a user; "is this place taken" lookups do not, unless accepting.
  db.company_people.findFirst.mockImplementation(({ where }: any) => {
    const role = where.userId && where.role?.not === 'ARTIST' && USERS[where.userId]?.place;
    return Promise.resolve(role ? { id: `place_${where.userId}`, role } : null);
  });
  db.company_people.create.mockImplementation(({ data }: any) => Promise.resolve(data));
  db.companies.findUniqueOrThrow = jest.fn().mockResolvedValue({ internal: false });
  db.companies.create.mockImplementation(({ data }: any) => Promise.resolve(data));
});

const invite = (actor: string, role: any) =>
  invitePerson(actor, 'co_1', { email: 'new@example.test', role }, NOW);

describe('inviting', () => {
  it.each([
    ['owner', 'OWNER'],
    ['owner', 'VIEWER'],
    ['manager', 'ARTIST'],
    ['admin', 'OWNER'],
  ])('lets a %s invite %s', async (actor, role) => {
    const { code } = await invite(actor, role);
    const { data } = db.company_people.create.mock.calls[0][0];
    expect(data.codeHash).toBe(hashInviteCode(code));
    expect(JSON.stringify(data)).not.toContain(code);
  });

  it.each([
    ['manager', 'MANAGER'],
    ['manager', 'OWNER'],
    ['viewer', 'ARTIST'],
    ['artist', 'ARTIST'],
    ['fan', 'ARTIST'],
    ['admin', 'ARTIST'],
    ['admin', 'MANAGER'],
  ])('does not let a %s invite %s', async (actor, role) => {
    await expect(invite(actor, role)).rejects.toMatchObject({ status: 403 });
    expect(db.company_people.create).not.toHaveBeenCalled();
  });

  it('refuses a second open invite for the same person', async () => {
    db.company_people.findFirst.mockImplementation(({ where }: any) =>
      Promise.resolve(where.userId ? { id: 'x', role: 'OWNER' } : { id: 'taken' })
    );
    await expect(invite('owner', 'ARTIST')).rejects.toMatchObject({ status: 409 });
  });

  it('lets only admins open a company', async () => {
    const input = { name: 'New', ownerEmail: 'boss@example.test' };
    await expect(createCompany('owner', input, NOW)).rejects.toMatchObject({ status: 403 });
    const { invite: first } = await createCompany('admin', input, NOW);
    expect(first).toMatchObject({ email: 'boss@example.test', role: 'OWNER' });
  });
});

describe('accepting', () => {
  it('gives the place to the invited person and uses up the link', async () => {
    db.company_people.findUnique.mockResolvedValue(place());
    await expect(acceptInvite('artist', 'code', NOW)).resolves.toMatchObject({
      companyName: 'Test Label',
      role: 'ARTIST',
    });
    expect(db.company_people.update).toHaveBeenCalledWith({
      where: { id: 'p_1' },
      data: { status: 'ACCEPTED', userId: 'artist', acceptedAt: NOW, codeHash: null },
    });
  });

  it.each([
    ['someone else', 'fan', {}, 403],
    ['a fan account in an artist place', 'fan', { email: 'fan@example.test' }, 403],
    ['an expired link', 'artist', { expiresAt: NOW }, 410],
    ['a cancelled link', 'artist', { status: 'CANCELLED' }, 410],
  ])('refuses %s', async (_label, userId, overrides, status) => {
    db.company_people.findUnique.mockResolvedValue(place(overrides));
    await expect(acceptInvite(userId, 'code', NOW)).rejects.toMatchObject({ status });
    await expect(previewInvite(userId, 'code', NOW)).rejects.toMatchObject({ status });
    expect(db.company_people.update).not.toHaveBeenCalled();
  });

  it('refuses a link that was used while waiting for the lock', async () => {
    db.company_people.findUnique
      .mockResolvedValueOnce(place())
      .mockResolvedValueOnce(place({ status: 'ACCEPTED' }));
    await expect(acceptInvite('artist', 'code', NOW)).rejects.toMatchObject({ status: 410 });
    expect(db.company_people.update).not.toHaveBeenCalled();
  });
});

describe('removing', () => {
  const held = (role: string, userId: string) => place({ role, userId, status: 'ACCEPTED' });

  it('lets an artist leave', async () => {
    db.company_people.findUnique.mockResolvedValue(held('ARTIST', 'artist'));
    await removePerson('artist', 'p_1', NOW);
    expect(db.company_people.update.mock.calls[0][0].data).toMatchObject({
      status: 'ENDED',
      endedBy: 'artist',
    });
  });

  it.each([
    ['manager', 'OWNER', 'ACCEPTED'],
    ['viewer', 'ARTIST', 'ACCEPTED'],
    ['fan', 'ARTIST', 'ACCEPTED'],
    ['admin', 'ARTIST', 'ACCEPTED'],
    ['admin', 'OWNER', 'ACCEPTED'],
    ['admin', 'ARTIST', 'PENDING'],
  ])('does not let a %s remove %s (%s)', async (actor, role, status) => {
    db.company_people.findUnique.mockResolvedValue(place({ role, status, userId: 'other' }));
    await expect(removePerson(actor, 'p_1', NOW)).rejects.toMatchObject({ status: 403 });
    expect(db.company_people.update).not.toHaveBeenCalled();
  });

  it('lets an admin take back an owner invite', async () => {
    db.company_people.findUnique.mockResolvedValue(place({ role: 'OWNER' }));
    await removePerson('admin', 'p_1', NOW);
    expect(db.company_people.update.mock.calls[0][0].data.status).toBe('CANCELLED');
  });

  it('keeps the last owner', async () => {
    db.company_people.findUnique.mockResolvedValue(held('OWNER', 'owner'));
    db.company_people.count.mockResolvedValue(0);
    await expect(removePerson('owner', 'p_1', NOW)).rejects.toMatchObject({ status: 409 });
    db.company_people.count.mockResolvedValue(1);
    await removePerson('owner', 'p_1', NOW);
    expect(db.company_people.update).toHaveBeenCalledTimes(1);
  });
});

describe('the roster', () => {
  it.each(['artist', 'fan', 'admin'])('is hidden from a %s', async viewer => {
    await expect(getCompany(viewer, 'co_1', NOW)).rejects.toMatchObject({ status: 404 });
    expect(db.company_people.findMany).not.toHaveBeenCalled();
  });

  it('adds up only artists who accepted, takes off partial refunds and counts a fan with two tiers once', async () => {
    db.company_people.findMany.mockResolvedValue([
      { ...place({ status: 'ACCEPTED', userId: 'artist' }), user: { displayName: 'Artist One' } },
      { ...place({ id: 'p_2', email: 'waiting@example.test' }), user: null },
    ]);
    db.subscriptions.groupBy.mockResolvedValue([{ artistId: 'artist', fanId: 'fan' }]);
    db.purchases.groupBy.mockResolvedValue([
      { artistId: 'artist', _sum: { amount: '12.50' }, _count: { _all: 3 } },
    ]);
    db.$queryRaw.mockResolvedValue([{ artistId: 'artist', refundedMinor: 200 }]);
    db.invoices.aggregate.mockResolvedValue({ _sum: { amount: '6.00' } });

    const company = await getCompany('viewer', 'co_1', NOW);
    expect(company.roster).toEqual([
      {
        personId: 'p_1',
        name: 'Artist One',
        members: 1,
        itemsSold: 3,
        itemSalesCents: 1050,
        membershipCents: 600,
      },
    ]);
    expect(company.people).toHaveLength(2);
    expect(company.ownSales).toBeNull();
    expect(db.purchases.groupBy.mock.calls[0][0].where.artistId.in).toEqual(['artist']);
  });
});

it('offers nothing to viewers and artists', () => {
  expect(invitableRoles('VIEWER')).toEqual([]);
  expect(invitableRoles('ARTIST')).toEqual([]);
  expect(invitableRoles(null)).toEqual([]);
});

it('ends places and drops the email when an account is deleted', async () => {
  await eraseCompanyPlaces('artist', NOW);
  const [ended, scrubbed] = db.company_people.updateMany.mock.calls.map(([args]: any) => args);
  expect(ended).toMatchObject({ where: { userId: 'artist', status: 'ACCEPTED' } });
  expect(scrubbed.data.email).not.toContain('artist@');
});
