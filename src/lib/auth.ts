import { NextAuthOptions } from 'next-auth';
import type { JWT } from 'next-auth/jwt';
import CredentialsProvider from 'next-auth/providers/credentials';
import bcrypt from 'bcryptjs';
import { findUserByLoginEmail } from './find-user-by-login-email';
import { prisma } from './prisma';
import { mayUseAccount } from './account-status';
import { LOGIN_BLOCKED_ERROR, clientIpFromHeaders, getLoginGuard } from './login-guard';

// Environment variable validation (skip during build)
if (process.env.NODE_ENV === 'production' && typeof window === 'undefined') {
  if (!process.env.NEXTAUTH_SECRET) {
    throw new Error('NEXTAUTH_SECRET must be set in production');
  }
  if (!process.env.DATABASE_URL) {
    console.warn('WARNING: DATABASE_URL is not set');
  }
}

/** False once an account is banned or deleted. A database error keeps people signed in. */
async function accountIsOpen(userId: string): Promise<boolean> {
  try {
    const user = await prisma.users.findUnique({
      where: { id: userId },
      select: { status: true },
    });
    return user !== null && mayUseAccount(user.status);
  } catch (error) {
    console.error('Session check failed:', error instanceof Error ? error.message : 'Unknown');
    return true;
  }
}

interface DirectFanzJWT {
  statusCheckedAt?: number;
  id?: string;
  role?: string;
  lastActivity?: number;
  sessionStart?: number;
  name?: string | null;
  email?: string | null;
  picture?: string | null;
  sub?: string;
  iat?: number;
  exp?: number;
  jti?: string;
  [key: string]: unknown;
}

/** How long a session goes on before its account is looked up again. */
export const SESSION_STATUS_CHECK_MS = 10 * 60 * 1000;

export const authOptions: NextAuthOptions = {
  debug: process.env.NODE_ENV === 'development',
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials, req) {
        if (!credentials?.email || !credentials?.password) {
          return null;
        }

        // Refuse before touching the database or bcrypt while the address is
        // locked or this client has failed too often. The thrown message is
        // what signIn() returns as `error`, so the sign-in page can explain it.
        const guard = getLoginGuard();
        const ip = clientIpFromHeaders(req?.headers as Record<string, string> | undefined);
        const check = await guard.begin(credentials.email, ip);
        if (!check.allowed) {
          throw new Error(LOGIN_BLOCKED_ERROR);
        }

        try {
          const user = await findUserByLoginEmail(credentials.email);

          if (!user || !user.password) {
            await guard.recordFailure(credentials.email, ip, { reservation: check.reservation });
            return null;
          }

          const isPasswordValid = await bcrypt.compare(credentials.password, user.password);

          if (!isPasswordValid) {
            await guard.recordFailure(credentials.email, ip, { reservation: check.reservation });
            return null;
          }

          await guard.recordSuccess(credentials.email, { reservation: check.reservation });

          // Checked after the password so a banned account can't be told apart
          // from a wrong password by an unauthenticated caller.
          if (!mayUseAccount(user.status)) {
            console.warn(`Sign-in refused for ${user.status.toLowerCase()} account`, {
              userId: user.id,
            });
            return null;
          }

          return {
            id: user.id,
            email: user.email,
            name: user.displayName,
            image: user.avatar,
            role: user.role,
          };
        } catch (error) {
          // An infrastructure error is not a wrong password: free the slot
          // without counting a failure (a no-op if it was already settled).
          await guard.cancel(credentials.email, check.reservation);
          console.error(
            'Authorization error:',
            error instanceof Error ? error.message : 'Unknown error'
          );
          return null;
        }
      },
    }),
    // OAuth providers removed - add back when credentials are configured
  ],
  cookies: {
    sessionToken: {
      name: 'next-auth.session-token',
      options: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: process.env.NODE_ENV === 'production', // Only secure in production
      },
    },
    callbackUrl: {
      name: 'next-auth.callback-url',
      options: {
        sameSite: 'lax',
        path: '/',
        secure: process.env.NODE_ENV === 'production', // Only secure in production
      },
    },
    csrfToken: {
      name: 'next-auth.csrf-token',
      options: {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        secure: process.env.NODE_ENV === 'production', // Only secure in production
      },
    },
  },
  session: {
    strategy: 'jwt',
    maxAge: 2 * 60 * 60, // 2 hours for better security
    updateAge: 15 * 60, // Update every 15 minutes
  },
  jwt: {
    maxAge: 2 * 60 * 60, // Match session maxAge
    // Enhanced JWT encoding with security context
    encode: async ({ token, secret }) => {
      const jwt = await import('jsonwebtoken');
      const crypto = await import('crypto');

      return jwt.sign(
        {
          ...token,
          // Add security context
          iat: Math.floor(Date.now() / 1000),
          exp: Math.floor(Date.now() / 1000) + 2 * 60 * 60,
          jti: crypto.randomUUID(), // JWT ID for revocation support
          iss: process.env.NEXTAUTH_URL || 'directfanz',
          aud: 'directfanz-platform',
        },
        secret,
        {
          algorithm: 'HS256',
        }
      );
    },
    decode: async ({ token, secret }) => {
      const jwt = await import('jsonwebtoken');

      try {
        return jwt.verify(token!, secret, {
          algorithms: ['HS256'],
          issuer: process.env.NEXTAUTH_URL || 'directfanz',
          audience: 'directfanz-platform',
        }) as any;
      } catch {
        return null;
      }
    },
  },
  // Use NextAuth's secure cookie defaults
  // (no custom cookie overrides in development)
  callbacks: {
    async redirect({ url, baseUrl }) {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || baseUrl;

      // Handle static generation where URLs might not be available
      if (!appUrl || appUrl === '') {
        return url.startsWith('/') ? url : '/';
      }

      try {
        const target = new URL(url, appUrl);
        const normalizedBase = new URL(appUrl);
        // Force host/port to appUrl
        target.host = normalizedBase.host;
        target.protocol = normalizedBase.protocol;
        return target.toString();
      } catch {
        // Return safe fallback
        return url.startsWith('/') ? url : appUrl || '/';
      }
    },
    async jwt({ token, user, trigger }) {
      const t = token as unknown as DirectFanzJWT;
      if (user) {
        const u = user as {
          id: string;
          role?: string;
          name?: string;
          displayName?: string;
          email?: string;
          image?: string;
          avatar?: string;
        };
        t.id = u.id;
        t.role = u.role;
        t.name = u.name || u.displayName || t.name;
        t.email = u.email || t.email;
        t.picture = u.image || u.avatar || t.picture;

        // Add security context for session validation
        t.lastActivity = Date.now();
        t.sessionStart = Date.now();
        t.statusCheckedAt = Date.now();
      } else if (t.id && Date.now() - (t.statusCheckedAt ?? 0) > SESSION_STATUS_CHECK_MS) {
        // Throwing ends the session: NextAuth clears the cookie and answers "signed out".
        if (!(await accountIsOpen(t.id))) throw new Error('This account is closed');
        t.statusCheckedAt = Date.now();
      }

      // Update last activity on token refresh
      if (trigger === 'update') {
        t.lastActivity = Date.now();
      }

      return t as any;
    },
    async session({ session, token }) {
      const t = token as DirectFanzJWT;
      if (t && session?.user) {
        (session.user as Record<string, unknown>).id = t.id;
        (session.user as Record<string, unknown>).role = t.role;
        session.user.name = t.name || session.user.name;
        session.user.email = t.email || session.user.email;
        session.user.image = (t.picture as string) || session.user.image;
      }
      return session;
    },
    async signIn({ user, account }) {
      // For OAuth providers, create user profile if it doesn't exist
      if (account?.provider !== 'credentials' && user.email) {
        const existingUser = await prisma.users.findUnique({
          where: { email: user.email },
        });
        if (!existingUser) {
          await prisma.users.create({
            data: {
              id: `user_${Date.now()}`,
              email: user.email,
              displayName: user.name || user.email.split('@')[0],
              avatar: user.image,
              role: 'FAN',
              emailVerified: new Date(),
              updatedAt: new Date(),
            },
          });
        }
      }
      return true;
    },
  },
  pages: {
    signIn: '/auth/signin',
    error: '/auth/error',
  },
  secret: process.env.NEXTAUTH_SECRET,
} as NextAuthOptions;

// Securely store OAuth tokens in encrypted database storage
async function storeOAuthTokens(userId: string, account: any) {
  try {
    // Encrypt tokens before storing
    const encryptedAccessToken = await encryptToken(account.access_token);
    const encryptedRefreshToken = account.refresh_token
      ? await encryptToken(account.refresh_token)
      : null;

    // Store in database with expiration
    await prisma.oauth_tokens.upsert({
      where: {
        userId_provider: {
          userId,
          provider: account.provider,
        },
      },
      update: {
        encryptedAccessToken,
        encryptedRefreshToken,
        expiresAt: account.expires_at ? new Date(account.expires_at * 1000) : null,
        updatedAt: new Date(),
      },
      create: {
        id: `oauth_${Date.now()}`,
        userId,
        provider: account.provider,
        encryptedAccessToken,
        encryptedRefreshToken,
        expiresAt: account.expires_at ? new Date(account.expires_at * 1000) : null,
        updatedAt: new Date(),
      },
    });
  } catch {
    // Token storage failed — non-critical, user can still authenticate
  }
}

// Token encryption utility - SECURE IMPLEMENTATION
async function encryptToken(token: string): Promise<string> {
  const crypto = await import('crypto');
  const algorithm = 'aes-256-gcm'; // Use GCM for authenticated encryption

  // Ensure we have the encryption key
  if (!process.env.TOKEN_ENCRYPTION_KEY) {
    throw new Error('TOKEN_ENCRYPTION_KEY environment variable is required for token encryption');
  }

  const secretKey = crypto.createHash('sha256').update(process.env.TOKEN_ENCRYPTION_KEY).digest();
  const iv = crypto.randomBytes(16); // 128-bit IV for GCM

  const cipher = crypto.createCipheriv(algorithm, secretKey, iv);

  let encrypted = cipher.update(token, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  const authTag = cipher.getAuthTag(); // Get authentication tag for GCM

  // Return format: iv:authTag:encrypted
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

// Token decryption utility - SECURE IMPLEMENTATION
async function decryptToken(encryptedToken: string): Promise<string> {
  const crypto = await import('crypto');
  const algorithm = 'aes-256-gcm';

  // Ensure we have the encryption key
  if (!process.env.TOKEN_ENCRYPTION_KEY) {
    throw new Error('TOKEN_ENCRYPTION_KEY environment variable is required for token decryption');
  }

  const secretKey = crypto.createHash('sha256').update(process.env.TOKEN_ENCRYPTION_KEY).digest();

  try {
    const [ivHex, authTagHex, encrypted] = encryptedToken.split(':');

    if (!ivHex || !authTagHex || !encrypted) {
      throw new Error('Invalid encrypted token format');
    }

    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');

    const decipher = crypto.createDecipheriv(algorithm, secretKey, iv);
    decipher.setAuthTag(authTag); // Set authentication tag for verification

    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    return decrypted;
  } catch (error) {
    throw new Error('Invalid or tampered token');
  }
}
