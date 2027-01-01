/** Pages drawn in the dark stage style; everything else stays light. */
export const STAGE_PREFIXES = [
  '/auth',
  '/admin/companies',
  '/community',
  '/company',
  '/drops',
  '/parties',
  '/stream',
  '/membership',
  '/feed',
  '/messages',
  '/content',
  '/board',
  '/events',
  '/pricing',
  '/privacy',
  '/terms',
  '/dashboard/artist/drops',
  '/dashboard/artist/content',
  '/dashboard/artist/upload',
  '/dashboard/artist/payouts',
  '/dashboard/artist/tiers',
  '/dashboard/fan/subscriptions',
  '/settings',
  '/admin/dashboard',
  '/admin/moderation',
  '/admin/payments',
  '/admin/rights',
  '/admin/analytics',
  '/design-preview',
];

/** Stage pages whose sub-pages are still light. */
const STAGE_PAGES = ['/', '/dashboard/artist', '/dashboard/artist/livestreams', '/dashboard/fan', '/discover', '/streams'];

export function isStagePath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  if (STAGE_PAGES.includes(pathname)) return true;
  return STAGE_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(prefix + '/'));
}
