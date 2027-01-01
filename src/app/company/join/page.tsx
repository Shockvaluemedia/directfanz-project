import type { Metadata } from 'next';
import { getServerSession } from 'next-auth';
import { CompanyJoin } from '@/components/stage/company-join';
import { authOptions } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Company invite | DirectFanz' };

// Where an invite link lands. The code is in the URL fragment, so the server
// never sees it here and the page has to read it in the browser.
export default async function CompanyJoinPage() {
  const session = await getServerSession(authOptions);
  return <CompanyJoin signedIn={Boolean(session?.user?.id)} />;
}
