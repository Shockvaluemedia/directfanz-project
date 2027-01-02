import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';

// Numbers live in the artist dashboard and the admin area.
export default async function Page() {
  const session = await getServerSession(authOptions);
  if (!session?.user) redirect('/auth/signin?callbackUrl=/analytics');
  if (session.user.role === 'ARTIST') redirect('/dashboard/artist/analytics');
  redirect(session.user.role === 'ADMIN' ? '/admin/analytics' : '/dashboard/fan');
}
