/**
 * Where to go after signing in or up: a page of this site, or the fallback.
 * Absolute (https://evil), protocol-relative (//evil) and backslash (/\evil,
 * which browsers read as //evil) URLs are refused, to prevent open redirects.
 */
export function getSafeCallbackUrl(
  raw: string | null | undefined,
  fallback = '/dashboard'
): string {
  if (!raw || raw === '/') return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return fallback;
  return raw;
}
