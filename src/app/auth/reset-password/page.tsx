'use client';

import React, { useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { fieldClass, primaryButton } from '@/components/stage/primitives';
import { AuthAlert, AuthPanel, authLabelClass, authLinkClass } from '@/components/stage/auth-panel';

function ResetPasswordContent() {
  const searchParams = useSearchParams();
  const token = searchParams?.get('token') || '';

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState('');

  if (!token) {
    return (
      <AuthPanel
        title='Invalid reset link'
        intro='This link is missing its reset token. Request a new one to continue.'
      >
        <Link href='/auth/forgot-password' className={authLinkClass}>
          Request a new reset link
        </Link>
      </AuthPanel>
    );
  }

  if (success) {
    return (
      <AuthPanel title='Password updated'>
        <p role='status' className='text-stage-muted'>
          Your password has been reset. You can now sign in with your new password.
        </p>
        <p>
          <Link href='/auth/signin' className={authLinkClass}>
            Go to sign in
          </Link>
        </p>
      </AuthPanel>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (newPassword.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Passwords don't match.");
      return;
    }

    setIsLoading(true);
    try {
      const response = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, newPassword }),
      });
      const data = await response.json().catch(() => ({}));

      if (response.ok) {
        setSuccess(true);
      } else if (typeof data?.error === 'string') {
        setError(data.error);
      } else {
        setError('This reset link is invalid or has expired. Please request a new one.');
      }
    } catch {
      setError('Something went wrong. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthPanel title='Choose a new password'>
      <form className='space-y-5' onSubmit={handleSubmit}>
        {error && (
          <AuthAlert>
            {error}{' '}
            {error.toLowerCase().includes('expired') && (
              <Link href='/auth/forgot-password' className={authLinkClass}>
                Request a new link
              </Link>
            )}
          </AuthAlert>
        )}
        <div>
          <label htmlFor='newPassword' className={authLabelClass}>
            New password
          </label>
          <input
            id='newPassword'
            name='newPassword'
            type='password'
            autoComplete='new-password'
            required
            minLength={8}
            aria-describedby='newPassword-hint'
            className={fieldClass}
            value={newPassword}
            onChange={e => setNewPassword(e.target.value)}
          />
          <p id='newPassword-hint' className='mt-1.5 text-sm text-stage-subtle'>
            At least 8 characters.
          </p>
        </div>
        <div>
          <label htmlFor='confirmPassword' className={authLabelClass}>
            New password again
          </label>
          <input
            id='confirmPassword'
            name='confirmPassword'
            type='password'
            autoComplete='new-password'
            required
            minLength={8}
            className={fieldClass}
            value={confirmPassword}
            onChange={e => setConfirmPassword(e.target.value)}
          />
        </div>
        <button type='submit' disabled={isLoading} className={`${primaryButton} min-h-12 w-full`}>
          {isLoading ? 'Updating…' : 'Update password'}
        </button>
      </form>
    </AuthPanel>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<AuthPanel title='Choose a new password' intro='Loading…' />}>
      <ResetPasswordContent />
    </Suspense>
  );
}
