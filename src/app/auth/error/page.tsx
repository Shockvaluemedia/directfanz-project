'use client';

import { useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { primaryButton, secondaryButton } from '@/components/stage/primitives';
import { AuthPanel } from '@/components/stage/auth-panel';
import { logger } from '@/lib/logger';

function AuthErrorContent() {
  const searchParams = useSearchParams();
  const error = searchParams?.get('error') ?? null;

  useEffect(() => {
    // Log the auth error
    logger.warn('Authentication error', {
      error,
      url: typeof window !== 'undefined' ? window.location.href : undefined,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
    });
  }, [error]);

  // Map error codes to user-friendly messages
  const getErrorMessage = (errorCode: string | null) => {
    switch (errorCode) {
      case 'CredentialsSignin':
        return 'Invalid email or password. Please try again.';
      case 'OAuthSignin':
      case 'OAuthCallback':
      case 'OAuthCreateAccount':
      case 'EmailCreateAccount':
      case 'Callback':
        return 'There was a problem with your authentication provider. Please try again.';
      case 'OAuthAccountNotLinked':
        return 'To confirm your identity, sign in with the same account you used originally.';
      case 'EmailSignin':
        return 'The email could not be sent. Please try again later.';
      case 'SessionRequired':
        return 'Please sign in to access this page.';
      case 'AccessDenied':
        return 'You do not have permission to access this resource.';
      default:
        return 'An unexpected error occurred. Please try again.';
    }
  };

  return (
    <AuthPanel title='Sign-in didn’t work' intro={getErrorMessage(error)}>
      <div className='flex flex-col gap-3'>
        <Link href='/auth/signin' className={`${primaryButton} min-h-12`}>
          Try signing in again
        </Link>
        <Link href='/' className={`${secondaryButton} min-h-12`}>
          Go to the home page
        </Link>
      </div>
    </AuthPanel>
  );
}

export default function AuthError() {
  return (
    <Suspense fallback={<AuthPanel title='Sign-in didn’t work' intro='Loading…' />}>
      <AuthErrorContent />
    </Suspense>
  );
}
