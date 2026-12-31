'use client';

import React, { useState, Suspense } from 'react';
import { signIn, getSession } from 'next-auth/react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { fieldClass, primaryButton } from '@/components/stage/primitives';
import { AuthAlert, AuthPanel, authLabelClass, authLinkClass } from '@/components/stage/auth-panel';
import { LOGIN_BLOCKED_ERROR } from '@/lib/login-blocked';
import { getSafeCallbackUrl } from '@/lib/callback-url';

function SignInContent() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  const router = useRouter();
  const searchParams = useSearchParams();
  const callbackUrl = searchParams?.get('callbackUrl') || '/';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError('');

    try {
      const result = await signIn('credentials', {
        email,
        password,
        redirect: false,
      });

      if (result?.error === LOGIN_BLOCKED_ERROR) {
        setError('Too many sign-in attempts. Please wait 15 minutes and try again.');
      } else if (result?.error) {
        setError('Invalid email or password');
      } else {
        await getSession();
        // Honor the (sanitized) deep link the user was bounced from; otherwise
        // send them to /dashboard, which fans them out to the right role dashboard.
        router.push(getSafeCallbackUrl(callbackUrl));
      }
    } catch {
      setError('An error occurred. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthPanel
      title='Sign in'
      intro={
        <>
          New here?{' '}
          <Link href='/auth/signup' className={authLinkClass}>
            Create an account
          </Link>
        </>
      }
    >
      <form className='space-y-5' onSubmit={handleSubmit}>
        {error && <AuthAlert>{error}</AuthAlert>}
        <div>
          <label htmlFor='email' className={authLabelClass}>
            Email address
          </label>
          <input
            id='email'
            name='email'
            type='email'
            autoComplete='email'
            required
            className={fieldClass}
            value={email}
            onChange={e => setEmail(e.target.value)}
          />
        </div>
        <div>
          <label htmlFor='password' className={authLabelClass}>
            Password
          </label>
          <input
            id='password'
            name='password'
            type='password'
            autoComplete='current-password'
            required
            className={fieldClass}
            value={password}
            onChange={e => setPassword(e.target.value)}
          />
        </div>
        <p className='text-sm'>
          <Link href='/auth/forgot-password' className={authLinkClass}>
            Forgot your password?
          </Link>
        </p>
        <button type='submit' disabled={isLoading} className={`${primaryButton} min-h-12 w-full`}>
          {isLoading ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </AuthPanel>
  );
}

export default function SignInPage() {
  return (
    <Suspense fallback={<AuthPanel title='Sign in' intro='Loading…' />}>
      <SignInContent />
    </Suspense>
  );
}
