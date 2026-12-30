import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';

// Everyone's content, wherever their role keeps it.
export default async function Page() {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect('/auth/signin?callbackUrl=/content');
  if (session.user.role === 'ARTIST') redirect('/dashboard/artist/content');
  redirect(session.user.role === 'ADMIN' ? '/admin/content' : '/feed');
}
