import type { Metadata } from 'next';
import { AdminPage } from '@/components/stage/admin';
import { RightsAccess } from '@/components/stage/rights-access';
import { listSeeAccess } from '@/lib/see/access';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Sonic Rights access | DirectFanz admin' };

export default async function AdminRightsPage({
  searchParams,
}: {
  searchParams: Promise<{ buyer?: string | string[] }>;
}) {
  const { buyer } = await searchParams;
  const buyerSearch = typeof buyer === 'string' ? buyer.trim().slice(0, 254) : '';
  return (
    <AdminPage current='/admin/rights' title='Sonic Rights access'>
      <RightsAccess {...await listSeeAccess(buyerSearch)} buyerSearch={buyerSearch} />
    </AdminPage>
  );
}
