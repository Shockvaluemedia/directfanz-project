/**
 * @jest-environment node
 */
import AdminLayout from '../layout';
import { getServerSession } from 'next-auth';
import { notFound, redirect } from 'next/navigation';
import { isAdminInDatabase } from '@/lib/admin-moderation';

jest.mock('next-auth', () => ({ getServerSession: jest.fn() }));
jest.mock('@/lib/auth', () => ({ authOptions: {} }));
jest.mock('@/lib/admin-moderation', () => ({ isAdminInDatabase: jest.fn() }));
jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => {
    throw new Error('REDIRECT');
  }),
  notFound: jest.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));

const session = getServerSession as jest.Mock;
const isAdmin = isAdminInDatabase as jest.Mock;

describe('admin layout gate', () => {
  beforeEach(() => jest.clearAllMocks());

  it('sends signed-out visitors to sign in', async () => {
    session.mockResolvedValue(null);
    await expect(AdminLayout({ children: 'secret' })).rejects.toThrow('REDIRECT');
    expect(redirect).toHaveBeenCalledWith('/auth/signin?callbackUrl=%2Fadmin');
  });

  it('hides admin pages from non-admins, using the database role', async () => {
    session.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN' } });
    isAdmin.mockResolvedValue(false);
    await expect(AdminLayout({ children: 'secret' })).rejects.toThrow('NOT_FOUND');
    expect(isAdmin).toHaveBeenCalledWith('u1');
    expect(notFound).toHaveBeenCalled();
  });

  it('renders for admins', async () => {
    session.mockResolvedValue({ user: { id: 'a1', role: 'FAN' } });
    isAdmin.mockResolvedValue(true);
    const out = await AdminLayout({ children: 'secret' });
    expect(out.props.children).toBe('secret');
  });
});
