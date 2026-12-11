/**
 * Sign-in finds both lower-cased (new) and mixed-case (older) accounts,
 * whatever case the address is typed in.
 */
import { prisma } from '@/lib/prisma';
import { findUserByLoginEmail } from '@/lib/find-user-by-login-email';

const findUnique = prisma.users.findUnique as jest.Mock;
const queryRaw = prisma.$queryRaw as unknown as jest.Mock;

describe('findUserByLoginEmail', () => {
  beforeEach(() => {
    findUnique.mockReset().mockResolvedValue(null);
    queryRaw.mockReset().mockResolvedValue([]);
  });

  it('finds an exact match first', async () => {
    findUnique.mockResolvedValueOnce({ id: 'legacy', email: 'Fan@Example.com' });
    await expect(findUserByLoginEmail(' Fan@Example.com ')).resolves.toMatchObject({ id: 'legacy' });
    expect(findUnique).toHaveBeenCalledWith({ where: { email: 'Fan@Example.com' } });
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('finds a lower-cased account when the address is typed in mixed case', async () => {
    findUnique.mockImplementation(async ({ where }: { where: { email: string } }) =>
      where.email === 'fan@example.com' ? { id: 'new', email: 'fan@example.com' } : null
    );
    await expect(findUserByLoginEmail('Fan@Example.COM')).resolves.toMatchObject({ id: 'new' });
  });

  it('falls back to a literal case-insensitive match for older mixed-case accounts', async () => {
    queryRaw.mockResolvedValue([{ id: 'legacy' }]);
    findUnique.mockImplementation(async ({ where }: { where: { id?: string } }) =>
      where.id === 'legacy' ? { id: 'legacy', email: 'Fan@Example.com' } : null
    );
    await expect(findUserByLoginEmail('fan@example.com')).resolves.toMatchObject({ id: 'legacy' });
    const [strings, ...values] = queryRaw.mock.calls[0];
    expect(strings.join('?')).toMatch(/lower\(email\) = lower\(\?\)/);
    expect(strings.join('?')).not.toMatch(/like/i); // no pattern matching on % or _
    expect(values).toEqual(['fan@example.com']);
  });

  it('refuses to guess between accounts that differ only in case', async () => {
    queryRaw.mockResolvedValue([{ id: 'a' }, { id: 'b' }]);
    await expect(findUserByLoginEmail('fan@example.com')).resolves.toBeNull();
  });

  it('returns null when nothing matches', async () => {
    await expect(findUserByLoginEmail('nobody@example.com')).resolves.toBeNull();
  });
});
