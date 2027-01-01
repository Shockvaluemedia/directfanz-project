'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { fieldClass, primaryButton } from '@/components/stage/primitives';
import { AuthAlert, AuthPanel, authLabelClass, authLinkClass } from '@/components/stage/auth-panel';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError('');

    try {
      const response = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });

      if (response.status === 429) {
        setError('Too many requests. Please wait a while before trying again.');
      } else if (!response.ok) {
        setError('Something went wrong. Please check the email address and try again.');
      } else {
        setSubmitted(true);
      }
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  if (submitted) {
    return (
      <AuthPanel title='Check your email'>
        <p role='status' className='text-stage-muted'>
          If an account exists for <span className='break-words text-stage-text'>{email}</span>,
          we&apos;ve sent a password reset link. It expires in 1 hour. Check your spam folder if you
          don&apos;t see it.
        </p>
        <p>
          <Link href='/auth/signin' className={authLinkClass}>
            Back to sign in
          </Link>
        </p>
      </AuthPanel>
    );
  }

  return (
    <AuthPanel
      title='Reset your password'
      intro="Enter your email and we'll send you a link to choose a new password."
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
        <button type='submit' disabled={isLoading} className={`${primaryButton} min-h-12 w-full`}>
          {isLoading ? 'Sending…' : 'Send reset link'}
        </button>
        <p className='text-sm text-stage-muted'>
          Remembered it?{' '}
          <Link href='/auth/signin' className={authLinkClass}>
            Sign in
          </Link>
        </p>
      </form>
    </AuthPanel>
  );
}
