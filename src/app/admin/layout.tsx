import type { ReactNode } from 'react';
import { getServerSession } from 'next-auth';
import { notFound, redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import { isAdminInDatabase } from '@/lib/admin-moderation';

// Role checks need the database, so this layout must render per request.
export const dynamic = 'force-dynamic';

/**
 * Server-side gate for every /admin page. Middleware only sees whether a
 * session cookie exists; this layout decodes the session and re-checks the
 * role in the database (the JWT role can be stale), so admin pages never
 * render for anyone else, even with JavaScript off.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) redirect('/auth/signin?callbackUrl=%2Fadmin');
  if (!(await isAdminInDatabase(session.user.id))) notFound();
  return <>{children}</>;
}
