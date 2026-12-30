import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from 'next-auth/middleware';
import {
  createAuthRateLimiter,
  createPaymentRateLimiter,
  createUploadRateLimiter,
  createAdminRateLimiter,
  createWebhookRateLimiter,
  createGeneralRateLimiter,
} from '@/middleware/rate-limit';
import { addSecurityHeaders, detectSuspiciousActivity } from '@/lib/security';
import { createRateLimitResponse } from '@/lib/error-handler';
import { logger, generateRequestId } from '@/lib/logger';
import {
  applySecurityHeaders,
  createCspNonce,
  SecurityHeadersManager,
} from '@/lib/security-headers';
import { AdaptiveRateLimiter } from './lib/adaptive-rate-limiter';
import { getToken } from 'next-auth/jwt';
import { captureError } from '@/lib/sentry';
import { parkedFeatureForPath } from '@/lib/parked-features';

// Define adaptive rate limiters with different configurations
const apiRateLimiter = new AdaptiveRateLimiter({
  windowMs: 60 * 1000, // 1 minute
  maxRequests: 100, // 100 requests per minute
  adaptiveRateLimiting: true,
  burstProtection: true,
  skipIpRanges: ['127.0.0.1', '::1'], // Skip localhost
  blockDuration: 300000, // 5 minutes
  maxViolations: 3,
});

// Coarse per-instance flood guard for every /api/auth/ route, including the
// session reads NextAuth makes on each page. Wrong-password limits and account
// lockout are enforced with Redis where the password is checked
// (src/lib/login-guard.ts), because this edge middleware can't reach Redis.
const authRateLimiter = new AdaptiveRateLimiter({
  windowMs: 60 * 1000, // 1 minute
  maxRequests: 60, // 60 requests per minute per IP
  adaptiveRateLimiting: false, // Session polling would read as suspicious
  burstProtection: false,
  blockDuration: 5 * 60 * 1000, // 5 minutes
  maxViolations: 5,
  skipIpRanges: ['127.0.0.1', '::1'], // Skip localhost
});

const contentRateLimiter = new AdaptiveRateLimiter({
  windowMs: 60 * 1000, // 1 minute
  maxRequests: 50, // 50 requests per minute
  adaptiveRateLimiting: true,
  burstProtection: true,
  blockDuration: 600000, // 10 minutes
  maxViolations: 3,
});

// Media playback issues many small Range requests (seeking, chunked loading at
// 4 MiB per request), which any burst-detecting limiter would flag and then
// block the IP for every /api route. Stream/download are already gated by
// session + subscription checks on each request, so they get a dedicated,
// generous limiter with burst and adaptive behaviour off.
// Media loads (playback chunks, images on busy pages) get the roomier media limit.
const MEDIA_ROUTE = /^\/api\/(content\/[^/]+\/(stream|download|thumbnail)$|media\/)/;
const mediaRateLimiter = new AdaptiveRateLimiter({
  windowMs: 60 * 1000, // 1 minute
  maxRequests: 600, // ~10 chunk requests per second
  adaptiveRateLimiting: false,
  burstProtection: false,
  blockDuration: 60000, // 1 minute
  maxViolations: 10,
});

export async function middleware(request: NextRequest) {
  const requestId = generateRequestId();
  const startTime = Date.now();
  const url = request.nextUrl.pathname;
  const method = request.method;
  const ip = request.headers.get('x-forwarded-for') || 'unknown';
  const userAgent = request.headers.get('user-agent') || 'unknown';
  const origin = request.headers.get('origin') || 'unknown';

  // Skip middleware for static assets and _next routes
  if (url.includes('/_next/') || url.includes('/static/') || url.includes('/favicon.ico')) {
    return NextResponse.next();
  }

  // Parked features (see src/lib/parked-features.ts) answer as if they did not exist.
  if (parkedFeatureForPath(url)) {
    const response = url.startsWith('/api/')
      ? NextResponse.json({ error: 'Not found' }, { status: 404 })
      : new NextResponse('Not found', { status: 404 });
    applySecurityHeaders(response);
    return response;
  }

  // For non-API routes, gate protected pages and apply browser security headers.
  if (!url.startsWith('/api/')) {
    // Server-side auth gate: redirect unauthenticated users away from protected
    // pages before they render (prevents the content flash and the JS-off
    // bypass that a client-only useSession guard leaves open). We check for the
    // session cookie rather than decoding it, because this app signs a custom
    // HS256 JWT that next-auth/jwt getToken can't read in the edge runtime;
    // full role authorization still happens in the pages and API routes.
    const PROTECTED_PAGE_PREFIXES = [
      '/dashboard',
      '/profile',
      '/messages',
      '/studio',
      '/upload',
      '/settings',
      '/admin',
    ];
    const isProtectedPage = PROTECTED_PAGE_PREFIXES.some(
      p => url === p || url.startsWith(p + '/')
    );

    if (isProtectedPage) {
      const hasSession =
        request.cookies.has('next-auth.session-token') ||
        request.cookies.has('__Secure-next-auth.session-token');

      if (!hasSession) {
        const signinUrl = request.nextUrl.clone();
        signinUrl.pathname = '/auth/signin';
        signinUrl.search = `?callbackUrl=${encodeURIComponent(url + request.nextUrl.search)}`;
        return NextResponse.redirect(signinUrl);
      }
    }

    // Next.js reads the nonce from the request's CSP header and stamps it on
    // the scripts it renders; the root layout reads headers so every page
    // renders per request with its own nonce.
    const nonce = createCspNonce();
    const pageHeaders = new Headers(request.headers);
    pageHeaders.set('x-nonce', nonce);
    pageHeaders.set('Content-Security-Policy', SecurityHeadersManager.getCSPHeader(nonce));
    const response = NextResponse.next({ request: { headers: pageHeaders } });
    // Apply browser-specific security headers (camera and mic only on the
    // listening party broadcast page)
    applySecurityHeaders(response, request.nextUrl.pathname, nonce);
    return response;
  }

  // Add request ID to headers
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-request-id', requestId);

  // CSRF Protection for state-changing operations (check BEFORE rate limiting for security)
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
    // Define specific CSRF-exempt routes (more secure than blanket exemption)
    const CSRF_EXEMPT_ROUTES = [
      '/api/auth/', // All NextAuth routes need to be exempt
      '/api/webhooks/', // Stripe/external webhooks
      '/api/health', // Health check endpoint
    ];

    const isCSRFExempt = CSRF_EXEMPT_ROUTES.some(exemptRoute => url.startsWith(exemptRoute));

    // Origin-based CSRF protection (OWASP "verifying origin" pattern). Browsers
    // always attach an Origin header to state-changing cross-origin requests, and
    // same-origin fetches from our own pages send an Origin equal to our host.
    // Requiring the Origin (or Referer) to match an allowed origin blocks
    // cross-site forgery without needing a client-issued token, and composes with
    // the SameSite=Lax session cookie. Requests with no Origin/Referer are
    // non-browser clients (server-to-server, curl); the SameSite session cookie
    // still prevents an authenticated cross-site browser request from carrying
    // credentials, so those are allowed through here.
    let sourceOrigin: string | null = request.headers.get('origin');
    if (!sourceOrigin) {
      const referer = request.headers.get('referer');
      if (referer) {
        try {
          sourceOrigin = new URL(referer).origin;
        } catch {
          sourceOrigin = 'invalid';
        }
      }
    }

    const allowedOrigins = new Set(
      [
        request.nextUrl.origin,
        process.env.NEXTAUTH_URL,
        process.env.NEXT_PUBLIC_APP_URL,
        process.env.NEXT_PUBLIC_FRONTEND_URL,
      ].filter(Boolean) as string[]
    );

    if (!isCSRFExempt && sourceOrigin && !allowedOrigins.has(sourceOrigin)) {
      logger.securityEvent('CSRF origin validation failed', 'high', {
        requestId,
        ip,
        url,
        method,
        sourceOrigin,
      });

      return new NextResponse(
        JSON.stringify({
          success: false,
          error: {
            code: 'CSRF_ORIGIN_INVALID',
            message: 'Cross-site request blocked',
          },
          requestId,
          timestamp: new Date().toISOString(),
        }),
        {
          status: 403,
          headers: {
            'Content-Type': 'application/json',
            'X-Request-ID': requestId,
          },
        }
      );
    }
  }

  // Apply appropriate rate limiter based on route
  let rateLimitResult;

  if (url.startsWith('/api/auth/')) {
    rateLimitResult = authRateLimiter.checkRequest(request);
  } else if (MEDIA_ROUTE.test(url)) {
    rateLimitResult = mediaRateLimiter.checkRequest(request);
  } else if (url.startsWith('/api/content/')) {
    rateLimitResult = contentRateLimiter.checkRequest(request);
  } else {
    rateLimitResult = apiRateLimiter.checkRequest(request);
  }

  if (rateLimitResult.limited) {
    // Log enhanced security event with adaptive rate limiting info
    logger.securityEvent('Adaptive rate limit triggered', 'medium', {
      requestId,
      ip,
      url,
      method,
      userAgent,
      rateLimitType: url.startsWith('/api/auth/')
        ? 'auth'
        : url.startsWith('/api/content/')
          ? 'content'
          : 'api',
      suspicionScore: rateLimitResult.suspicionScore || 0,
      remainingRequests: rateLimitResult.remaining || 0,
    });
    return rateLimitResult.response;
  }

  // Detect suspicious activity
  if (detectSuspiciousActivity(request)) {
    logger.securityEvent('Suspicious activity detected', 'medium', {
      requestId,
      ip,
      url,
      method,
      userAgent,
    });

    // For suspicious requests, we might want to:
    // 1. Add to a temporary blocklist
    // 2. Require additional verification
    // 3. Return a generic error

    // For now, we'll just return a 403 Forbidden
    return new NextResponse(
      JSON.stringify({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Access denied',
        },
        requestId,
        timestamp: new Date().toISOString(),
      }),
      {
        status: 403,
        headers: {
          'Content-Type': 'application/json',
          'X-Request-ID': requestId,
        },
      }
    );
  }

  // Log request
  logger.info(`API Request: ${method} ${url}`, {
    requestId,
    ip,
    method,
    url,
    userAgent,
    origin,
  });

  // OAuth session security checks for authenticated routes
  if (url.startsWith('/api/') && !url.startsWith('/api/auth/')) {
    try {
      const token = await getToken({ req: request, secret: process.env.NEXTAUTH_SECRET });

      if (token) {
        // Check for session hijacking indicators
        const currentUserAgent = userAgent;
        const storedUserAgent = token.userAgent as string;

        if (storedUserAgent && currentUserAgent !== storedUserAgent) {
          logger.securityEvent('Potential session hijacking detected', 'high', {
            requestId,
            userId: token.id,
            ip,
            currentUserAgent,
            storedUserAgent,
            url,
          });

          // For high-security operations, you might want to force re-authentication
          if (url.includes('/api/auth/refresh') || url.includes('/api/billing/')) {
            return new NextResponse(
              JSON.stringify({
                success: false,
                error: {
                  code: 'SESSION_SECURITY_CHECK_FAILED',
                  message: 'Security check failed. Please re-authenticate.',
                },
                requestId,
                timestamp: new Date().toISOString(),
              }),
              {
                status: 401,
                headers: {
                  'Content-Type': 'application/json',
                  'X-Request-ID': requestId,
                },
              }
            );
          }
        }

        // Log OAuth token refresh attempts for audit
        if (url.includes('/api/auth/refresh')) {
          logger.securityEvent('OAuth token refresh attempt', 'low', {
            requestId,
            userId: token.id,
            ip,
            userAgent,
          });
        }
      }
    } catch (error) {
      logger.error('Error during OAuth security check', { requestId, url }, error as Error);
    }
  }

  // Process the request
  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  // Add response headers
  response.headers.set('x-request-id', requestId);
  response.headers.set('x-response-time', `${Date.now() - startTime}ms`);

  // Apply comprehensive security headers
  applySecurityHeaders(response);

  // Add CORS headers for API routes if needed
  if (url.startsWith('/api/') && origin !== 'unknown') {
    // Check if the origin is allowed (you might want to use a whitelist)
    const allowedOrigins = [
      process.env.NEXT_PUBLIC_FRONTEND_URL || '',
      'http://localhost:3000',
      'https://direct-fan-platform.vercel.app',
    ];

    if (allowedOrigins.includes(origin)) {
      response.headers.set('Access-Control-Allow-Origin', origin);
      response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      response.headers.set(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, x-request-id'
      );
      response.headers.set('Access-Control-Max-Age', '86400'); // 24 hours

      // Handle preflight requests
      if (method === 'OPTIONS') {
        return new NextResponse(null, {
          status: 204,
          headers: response.headers,
        });
      }
    }
  }

  // Log response
  response
    .clone()
    .text()
    .then(body => {
      const duration = Date.now() - startTime;
      const status = response.status;

      if (status >= 400) {
        logger.warn(`API Response: ${method} ${url} ${status}`, {
          requestId,
          ip,
          method,
          url,
          status,
          duration,
          body: body.substring(0, 200) + (body.length > 200 ? '...' : ''),
        });

        // Log security-related errors with higher severity
        if (status === 401 || status === 403) {
          logger.securityEvent(`Authentication/Authorization failure: ${method} ${url}`, 'medium', {
            requestId,
            ip,
            method,
            url,
            status,
          });
        }
      } else {
        logger.info(`API Response: ${method} ${url} ${status}`, {
          requestId,
          ip,
          method,
          url,
          status,
          duration,
        });
      }
    })
    .catch(error => {
      logger.error('Error processing response body', { requestId, url }, error);
      captureError(error, { requestId, url, method });
    });

  return response;
}

// Configure which paths this middleware is run for
export const config = {
  matcher: [
    // Apply to all routes except static files
    '/((?!_next/static|_next/image|favicon.ico).*)',
  ],
};
