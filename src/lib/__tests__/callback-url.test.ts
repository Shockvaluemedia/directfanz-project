import { getSafeCallbackUrl } from '@/lib/callback-url';

describe('getSafeCallbackUrl', () => {
  it('keeps a page of this site with its query', () => {
    expect(getSafeCallbackUrl('/membership/a?tier=t')).toBe('/membership/a?tier=t');
  });

  it.each([null, '', '/', 'https://evil.test', '//evil.test', '/\\evil.test'])(
    'falls back for %p',
    raw => {
      expect(getSafeCallbackUrl(raw)).toBe('/dashboard');
      expect(getSafeCallbackUrl(raw, '/dashboard/fan')).toBe('/dashboard/fan');
    }
  );
});
