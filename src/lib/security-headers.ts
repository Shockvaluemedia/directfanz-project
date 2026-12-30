import { NextRequest, NextResponse } from 'next/server';
import { storageOrigin } from '@/lib/storage/refs';

/**
 * The one page where the browser may use the camera and microphone: the
 * artist's listening party broadcast page. Everywhere else they stay off.
 */
export const BROADCAST_PAGE_PATTERN = /^\/dashboard\/artist\/livestreams\/[^/]+\/broadcast\/?$/;

export function permissionsPolicyFor(pathname?: string): string {
  const media =
    pathname && BROADCAST_PAGE_PATTERN.test(pathname)
      ? 'camera=(self), microphone=(self)'
      : 'camera=(), microphone=()';
  return `${media}, geolocation=(), payment=()`;
}

export class SecurityHeadersManager {
  /**
   * Pages get a per-request nonce: Next.js stamps it on its own scripts, and
   * 'strict-dynamic' lets those scripts load others (Stripe.js). Inline or
   * injected scripts without the nonce are blocked. 'unsafe-inline' only
   * applies to old browsers that ignore nonces. Eval stays off outside dev.
   */
  static scriptSrc(nonce?: string): string {
    const parts = ["'self'"];
    if (nonce) parts.push(`'nonce-${nonce}'`, "'strict-dynamic'", "'unsafe-inline'");
    if (process.env.NODE_ENV === 'development') parts.push("'unsafe-eval'");
    parts.push('https://js.stripe.com');
    return `script-src ${parts.join(' ')}`;
  }

  static getCSPHeader(nonce?: string): string {
    // The private media bucket: browsers upload to it directly with signed
    // links and play media from signed links the app redirects to.
    const storage = storageOrigin();
    const withStorage = (directive: string) => (storage ? `${directive} ${storage}` : directive);
    const csp = [
      "default-src 'self'",
      this.scriptSrc(nonce),
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: https: blob:",
      // Amazon IVS: party playback (HLS) and the browser broadcaster's ingest.
      withStorage("connect-src 'self' https://api.stripe.com wss: https://*.live-video.net"),
      withStorage("media-src 'self' blob: https://*.live-video.net"),
      "worker-src 'self' blob:",
      "frame-src https://js.stripe.com",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "upgrade-insecure-requests",
    ];
    return csp.join('; ');
  }

  static getSecurityHeaders(pathname?: string, nonce?: string): Record<string, string> {
    return {
      // Content Security Policy
      'Content-Security-Policy': this.getCSPHeader(nonce),
      
      // HSTS
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
      
      // Prevent clickjacking
      'X-Frame-Options': 'DENY',
      
      // Prevent MIME type sniffing
      'X-Content-Type-Options': 'nosniff',
      
      // XSS Protection
      'X-XSS-Protection': '1; mode=block',
      
      // Referrer Policy
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      
      // Permissions Policy
      'Permissions-Policy': permissionsPolicyFor(pathname),
      
      // Remove server information
      'Server': '',
      'X-Powered-By': '',
    };
  }

  static applySecurityHeaders(
    response: NextResponse,
    pathname?: string,
    nonce?: string
  ): NextResponse {
    const headers = this.getSecurityHeaders(pathname, nonce);
    
    Object.entries(headers).forEach(([key, value]) => {
      response.headers.set(key, value);
    });
    
    return response;
  }

  static validateSecurityHeaders(headers: Headers): {
    valid: boolean;
    missing: string[];
    issues: string[];
  } {
    const requiredHeaders = [
      'Content-Security-Policy',
      'Strict-Transport-Security',
      'X-Frame-Options',
      'X-Content-Type-Options',
    ];
    
    const missing: string[] = [];
    const issues: string[] = [];
    
    requiredHeaders.forEach(header => {
      if (!headers.get(header)) {
        missing.push(header);
      }
    });
    
    // Validate specific header values
    const csp = headers.get('Content-Security-Policy');
    if (csp && !csp.includes("default-src 'self'")) {
      issues.push('CSP should include default-src self');
    }
    
    const hsts = headers.get('Strict-Transport-Security');
    if (hsts && !hsts.includes('max-age=')) {
      issues.push('HSTS should include max-age');
    }
    
    return {
      valid: missing.length === 0 && issues.length === 0,
      missing,
      issues,
    };
  }
}

export function securityMiddleware(request: NextRequest) {
  const response = NextResponse.next();
  return SecurityHeadersManager.applySecurityHeaders(response);
}

// Standalone exports for middleware compatibility
export function applySecurityHeaders(
  response: NextResponse,
  pathname?: string,
  nonce?: string
): NextResponse {
  return SecurityHeadersManager.applySecurityHeaders(response, pathname, nonce);
}

export function getSecurityConfig() {
  return {
    headers: SecurityHeadersManager.applySecurityHeaders,
  };
}

/** A fresh CSP nonce (base64 of 16 random bytes). Works in the edge runtime. */
export function createCspNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}
