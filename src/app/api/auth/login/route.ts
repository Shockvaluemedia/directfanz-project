import { mayUseAccount } from '@/lib/account-status';
import { NextRequest } from 'next/server';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { businessMetrics } from '@/lib/business-metrics';
import { userEngagementTracker } from '@/lib/user-engagement-tracking';
import { 
  withApiHandler, 
  ApiRequestContext, 
  validateApiRequest 
} from '@/lib/api-error-handler';
import { AppError, ErrorCode } from '@/lib/errors';
import { z } from 'zod';
import { clientIpFromHeaders, getLoginGuard, loginBlockedMessage } from '@/lib/login-guard';
import { findUserByLoginEmail } from '@/lib/find-user-by-login-email';

const loginSchema = z.object({
  email: z.string().email('Invalid email format').min(1, 'Email is required'),
  password: z.string().min(1, 'Password is required'),
});

export const POST = withApiHandler(
  async (context: ApiRequestContext, request: NextRequest) => {
    // Validate request body
    const body = await request.json();
    const { email, password } = validateApiRequest(loginSchema, body, context);

    // Same sign-in limits as the NextAuth credentials provider, checked before
    // the database or bcrypt run.
    const guard = getLoginGuard();
    const ip = clientIpFromHeaders(request.headers);
    const check = await guard.begin(email, ip);
    if (!check.allowed) {
      throw new AppError(
        ErrorCode.RATE_LIMIT_EXCEEDED,
        loginBlockedMessage(check.retryAfterSeconds),
        429,
        { retryAfterSeconds: check.retryAfterSeconds },
        context.requestId
      );
    }

    // A database or bcrypt error or timeout is not a wrong password: free the
    // reservation without counting a failure, then let the error propagate.
    const reservation = check.reservation;
    const releaseOnError = async <T>(work: Promise<T>): Promise<T> => {
      try {
        return await work;
      } catch (error) {
        await guard.cancel(email, reservation);
        throw error;
      }
    };

    // Find user by email with timeout protection
    const user = await releaseOnError(Promise.race([
      findUserByLoginEmail(email),
      new Promise((_, reject) => 
        setTimeout(() => reject(new AppError(
          ErrorCode.REQUEST_TIMEOUT,
          'Database query timeout',
          408,
          undefined,
          context.requestId
        )), 10000)
      )
    ])) as any;

    if (!user || !user.password) {
      await guard.recordFailure(email, ip, { reservation });
      // Track failed login (non-blocking)
      try {
        businessMetrics.track({
          event: 'login_failed',
          properties: {
            reason: 'user_not_found',
            email,
          },
        });
      } catch (err: unknown) { console.warn('Failed to track login failure:', err); }

      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Invalid credentials',
        401,
        undefined,
        context.requestId
      );
    }

    // Compare password with timeout protection
    const isPasswordValid = await releaseOnError(Promise.race([
      bcrypt.compare(password, user.password),
      new Promise((_, reject) => 
        setTimeout(() => reject(new AppError(
          ErrorCode.REQUEST_TIMEOUT,
          'Password comparison timeout',
          408,
          undefined,
          context.requestId
        )), 5000)
      )
    ])) as boolean;

    if (!isPasswordValid) {
      await guard.recordFailure(email, ip, { reservation });
      // Track failed login (non-blocking)
      try {
        businessMetrics.track({
          event: 'login_failed',
          userId: user.id,
          properties: {
            reason: 'invalid_password',
            email,
          },
        });
      } catch (err: unknown) { console.warn('Failed to track login failure:', err); }

      throw new AppError(
        ErrorCode.UNAUTHORIZED,
        'Invalid credentials',
        401,
        undefined,
        context.requestId
      );
    }

    await guard.recordSuccess(email, { reservation });

    // Checked after the password so a banned account can't be told apart from
    // a wrong password by an unauthenticated caller.
    if (!mayUseAccount(user.status)) {
      throw new AppError(
        ErrorCode.FORBIDDEN,
        'This account has been suspended',
        403,
        undefined,
        context.requestId,
        user.id
      );
    }

    // Generate JWT token. Never fall back to a hardcoded secret — a known
    // signing key would let anyone forge tokens (including admin roles).
    const jwtSecret = process.env.JWT_SECRET || process.env.NEXTAUTH_SECRET;
    if (!jwtSecret) {
      throw new AppError(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'Server authentication is not configured',
        500,
        undefined,
        context.requestId
      );
    }
    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role },
      jwtSecret,
      { expiresIn: '24h' }
    );

    // Track successful login (non-blocking)
    Promise.all([
      businessMetrics.track({
        event: 'user_login',
        userId: user.id,
        properties: {
          role: user.role,
          source: 'login_form',
        },
      }),
      userEngagementTracker.trackUserAuthentication(
        {
          userId: user.id,
          sessionId: 'session_' + Date.now(),
          action: 'login',
          method: 'email',
        },
        {
          source: 'web',
          platform: 'desktop',
        }
      )
    ]).catch(err => console.warn('Failed to track login success:', err));

    // Return success data (wrapper handles response structure)
    const { password: _, ...userWithoutPassword } = user;
    return {
      message: 'Login successful',
      user: userWithoutPassword,
      token,
    };
  }
);
