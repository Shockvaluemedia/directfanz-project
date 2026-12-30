/** Pages drawn in the dark stage style; everything else stays light. */
export const STAGE_PREFIXES = [
  '/admin/companies',
  '/community',
  '/company',
  '/drops',
  '/parties',
  '/membership',
  '/messages',
  '/content',
  '/board',
  '/events',
  '/pricing',
  '/settings',
  '/admin/dashboard',
  '/admin/moderation',
  '/admin/analytics',
  '/design-preview',
];

export function isStagePath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  if (pathname === '/') return true;
  return STAGE_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(prefix + '/'));
}
