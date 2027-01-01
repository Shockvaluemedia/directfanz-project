import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { CompanyView } from '@/components/stage/company-view';
import { authOptions } from '@/lib/auth';
import { getCompany, invitableRoles, listMyPlaces } from '@/lib/companies';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Company | DirectFanz' };

interface CompanyPageProps {
  searchParams: Promise<{ id?: string | string[] }>;
}

// A company's roster for its staff, and the places someone holds. `?id=` picks
// between several companies. Who sees what is decided in src/lib/companies.ts.
export default async function CompanyPage({ searchParams }: CompanyPageProps) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=%2Fcompany');

  const { id } = await searchParams;
  const places = await listMyPlaces(session.user.id);
  const staff = places.filter(place => place.role !== 'ARTIST');
  const current = staff.find(place => place.companyId === id) ?? staff[0] ?? null;
  const company = current && (await getCompany(session.user.id, current.companyId));

  return (
    <CompanyView
      key={current?.id}
      places={places}
      current={current}
      details={
        company && {
          roster: company.roster,
          ownSales: company.ownSales,
          people: company.people,
          manages: invitableRoles(company.role),
        }
      }
    />
  );
}
