import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { notFound } from 'next/navigation';
import { AdminCompanies } from '@/components/stage/admin-companies';
import { authOptions } from '@/lib/auth';
import { listCompaniesForAdmin } from '@/lib/companies';

export const metadata: Metadata = { title: 'Companies | DirectFanz admin' };

// The admin layout already keeps everyone else out; listCompaniesForAdmin checks again.
export default async function AdminCompaniesPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) notFound();
  return <AdminCompanies companies={await listCompaniesForAdmin(session.user.id)} />;
}
