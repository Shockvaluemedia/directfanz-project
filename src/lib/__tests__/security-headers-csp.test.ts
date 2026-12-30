import { createCspNonce, SecurityHeadersManager } from '@/lib/security-headers';

const scriptSrc = (csp: string) => csp.split('; ').find(d => d.startsWith('script-src ')) ?? '';

describe('script CSP', () => {
  const env = process.env.NODE_ENV;
  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = env;
  });

  it('allows page scripts only with the request nonce', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    const src = scriptSrc(SecurityHeadersManager.getCSPHeader('abc123'));
    expect(src).toContain("'nonce-abc123'");
    expect(src).toContain("'strict-dynamic'");
    expect(src).not.toContain("'unsafe-eval'");
    expect(src).not.toContain('www.google.com');
  });

  it('gives non-page responses no inline script allowance', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    const src = scriptSrc(SecurityHeadersManager.getCSPHeader());
    expect(src).not.toContain("'unsafe-inline'");
    expect(src).not.toContain('nonce-');
  });

  it('keeps eval for development tooling only', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    expect(scriptSrc(SecurityHeadersManager.getCSPHeader('n'))).toContain("'unsafe-eval'");
  });

  it('creates a fresh base64 nonce each time', () => {
    const a = createCspNonce();
    expect(a).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(createCspNonce()).not.toBe(a);
  });
});
