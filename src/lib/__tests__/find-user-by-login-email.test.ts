/**
 * Sign-in finds both lower-cased (new) and mixed-case (older) accounts,
 * whatever case the address is typed in.
 */
import { prisma } from '@/lib/prisma';
import { findUserByLoginEmail } from '@/lib/find-user-by-login-email';

const findUnique = prisma.users.findUnique as jest.Mock;
const findFirst = prisma.users.findFirst as jest.Mock;

describe('findUserByLoginEmail', () => {
  beforeEach(() => {
    findUnique.mockReset().mockResolvedValue(null);
    findFirst.mockReset().mockResolvedValue(null);
  });

  it('finds an exact match first', async () => {
    findUnique.mockResolvedValueOnce({ id: 'legacy', email: 'Fan@Example.com' });
    await expect(findUserByLoginEmail(' Fan@Example.com ')).resolves.toMatchObject({ id: 'legacy' });
    expect(findUnique).toHaveBeenCalledWith({ where: { email: 'Fan@Example.com' } });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('finds a lower-cased account when the address is typed in mixed case', async () => {
    findUnique.mockImplementation(async ({ where }: { where: { email: string } }) =>
      where.email === 'fan@example.com' ? { id: 'new', email: 'fan@example.com' } : null
    );
    await expect(findUserByLoginEmail('Fan@Example.COM')).resolves.toMatchObject({ id: 'new' });
  });

  it('falls back to a case-insensitive match for older mixed-case accounts', async () => {
    findFirst.mockResolvedValue({ id: 'legacy', email: 'Fan@Example.com' });
    await expect(findUserByLoginEmail('fan@example.com')).resolves.toMatchObject({ id: 'legacy' });
    expect(findFirst).toHaveBeenCalledWith({
      where: { email: { equals: 'fan@example.com', mode: 'insensitive' } },
    });
  });

  it('returns null when nothing matches', async () => {
    await expect(findUserByLoginEmail('nobody@example.com')).resolves.toBeNull();
  });
});
