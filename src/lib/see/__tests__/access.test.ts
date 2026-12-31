import { prisma } from '@/lib/prisma';
import { changeSeeAccess, listSeeAccess, seeAccessSchema } from '@/lib/see/access';

const db = prisma as any;
const artistId = 'art_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const tenantRef = 'ten_01ARZ3NDEKTSV4RRFFQ69G5FAV';
const now = new Date('2026-12-31T12:00:00Z');
const link = { action: 'link' as const, email: 'artist@example.test', artistId, tenantRef };
const check = (validUntil: string) => ({
  action: 'confirm-country' as const,
  email: 'fan@example.test',
  validUntil,
  checked: true as const,
});

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  db.see_artists = {
    findFirst: jest.fn().mockResolvedValue(null),
    createMany: jest.fn().mockResolvedValue({ count: 1 }),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  db.see_markets = {
    upsert: jest.fn(),
    deleteMany: jest.fn(),
    findMany: jest.fn().mockResolvedValue([]),
    count: jest.fn().mockResolvedValue(0),
  };
  db.see_artists.findMany = jest.fn().mockResolvedValue([]);
  db.$queryRaw = jest.fn().mockResolvedValue([{ userId: 'user_1' }]);
  db.$transaction = jest.fn((work: (tx: unknown) => unknown) => work(db));
  db.users.findUnique.mockResolvedValue({
    id: 'user_1',
    status: 'ACTIVE',
  });
});

describe('artist links', () => {
  it('links the artist account behind the email', async () => {
    await changeSeeAccess(link, 'admin_1');
    expect(db.see_artists.createMany).toHaveBeenCalledWith({
      data: { artistId, tenantRef, localArtistId: 'user_1' },
      skipDuplicates: true,
    });
  });

  it.each([
    [
      'nobody has the email',
      () => {
        db.users.findUnique.mockResolvedValue(null);
        db.$queryRaw.mockResolvedValue([]);
      },
      404,
    ],
    [
      'the account is banned',
      () => db.users.findUnique.mockResolvedValue({ id: 'u', status: 'BANNED' }),
      404,
    ],
    ['the account is a fan', () => db.$queryRaw.mockResolvedValue([]), 409],
    ['the artist is linked', () => db.see_artists.findFirst.mockResolvedValue({ artistId }), 409],
    ['the ID is taken', () => db.see_artists.createMany.mockResolvedValue({ count: 0 }), 409],
  ])('refuses when %s', async (_name, arrange, status) => {
    arrange();
    await expect(changeSeeAccess(link, 'admin_1')).rejects.toMatchObject({ status });
  });

  it('finds an account whose email was stored with capitals', async () => {
    const stored = { id: 'user_1', status: 'ACTIVE' };
    db.users.findUnique.mockImplementation(async ({ where }: any) => (where.id ? stored : null));
    db.$queryRaw.mockResolvedValue([{ id: 'user_1' }]);
    await changeSeeAccess(link, 'admin_1');
    expect(db.see_artists.createMany).toHaveBeenCalled();
  });

  it('removes only a link that never had a release', async () => {
    db.see_artists.deleteMany.mockResolvedValue({ count: 0 });
    await expect(changeSeeAccess({ action: 'unlink', artistId }, 'admin_1')).rejects.toThrow(
      'only be paused'
    );
    expect(db.see_artists.deleteMany).toHaveBeenCalledWith({
      where: { artistId, releases: { none: {} } },
    });
  });
});

describe('buyer country checks', () => {
  it('is good through the end of the chosen day, and only for the United States', async () => {
    await changeSeeAccess(check('2026-12-31'), 'admin_1', now);
    const record = { country: 'US', validUntil: new Date('2026-12-31T23:59:59.999Z') };
    expect(db.see_markets.upsert).toHaveBeenCalledWith({
      where: { fanId: 'user_1' },
      create: { fanId: 'user_1', ...record },
      update: record,
    });
  });

  it.each(['2026-12-30', '2028-01-01'])('refuses %s', async day => {
    await expect(changeSeeAccess(check(day), 'admin_1', now)).rejects.toMatchObject({
      status: 400,
    });
    expect(db.see_markets.upsert).not.toHaveBeenCalled();
  });

  it('needs the admin to say they checked proof', () => {
    expect(seeAccessSchema.safeParse(check('2026-12-31')).success).toBe(true);
    expect(seeAccessSchema.safeParse({ ...check('2026-12-31'), checked: false }).success).toBe(
      false
    );
    expect(seeAccessSchema.safeParse({ ...check('2026-12-31'), country: 'CA' }).success).toBe(
      false
    );
  });

  it('can find any checked buyer by email', async () => {
    await listSeeAccess('Fan@');
    const where = { fan: { email: { contains: 'Fan@', mode: 'insensitive' } } };
    expect(db.see_markets.findMany).toHaveBeenCalledWith(expect.objectContaining({ where }));
    expect(db.see_markets.count).toHaveBeenCalledWith({ where });
  });
});
