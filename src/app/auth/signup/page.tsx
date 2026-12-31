'use client';

import React, { useState, useEffect } from 'react';
import { signIn } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Check, Eye, EyeOff, X } from 'lucide-react';
import { Eyebrow, fieldClass, primaryButton, secondaryButton } from '@/components/stage/primitives';
import { getSafeCallbackUrl } from '@/lib/callback-url';
import { readInviteFromHash } from '@/lib/invite-link';

// Password validation helpers
const passwordChecks = {
  minLength: (password: string) => password.length >= 8,
  hasUpperCase: (password: string) => /[A-Z]/.test(password),
  hasLowerCase: (password: string) => /[a-z]/.test(password),
  hasNumbers: (password: string) => /\d/.test(password),
  hasSpecialChar: (password: string) => /[!@#$%^&*(),.?":{}|<>]/.test(password),
};

const getPasswordStrength = (password: string) => {
  const checks = Object.values(passwordChecks);
  const passedChecks = checks.filter(check => check(password)).length;
  if (passedChecks <= 2) return { strength: 'weak', width: '33%' };
  if (passedChecks <= 4) return { strength: 'medium', width: '66%' };
  return { strength: 'strong', width: '100%' };
};

const PASSWORD_RULES: Record<keyof typeof passwordChecks, string> = {
  minLength: '8 or more characters',
  hasUpperCase: 'A capital letter',
  hasLowerCase: 'A lowercase letter',
  hasNumbers: 'A number',
  hasSpecialChar: 'A symbol',
};

const STEP_TITLES = ['Your name and email', 'Choose a password', 'How will you use DirectFanz?'];

const ROLES = [
  {
    value: 'FAN',
    title: 'As a fan',
    text: 'Join memberships, buy drops and go to listening parties.',
  },
  {
    value: 'ARTIST',
    title: 'As an artist',
    text: 'Release music and film and sell straight to your fans. You need an invite.',
  },
] as const;

const labelClass = 'block text-sm font-medium text-stage-text';
const linkClass = 'font-semibold text-stage-pulse hover:underline';

function PasswordField({
  id,
  label,
  value,
  shown,
  describedBy,
  onChange,
  onToggle,
}: {
  id: string;
  label: string;
  value: string;
  shown: boolean;
  describedBy?: string;
  onChange: (value: string) => void;
  onToggle: () => void;
}) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <div className='relative'>
        <input
          id={id}
          type={shown ? 'text' : 'password'}
          autoComplete='new-password'
          required
          aria-describedby={describedBy}
          className={`${fieldClass} pr-12`}
          value={value}
          onChange={e => onChange(e.target.value)}
        />
        <button
          type='button'
          aria-label={`${shown ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          className='absolute bottom-0 right-0 flex h-11 w-11 items-center justify-center rounded-control text-stage-subtle hover:text-stage-text'
          onClick={onToggle}
        >
          {shown ? (
            <EyeOff aria-hidden className='h-5 w-5' />
          ) : (
            <Eye aria-hidden className='h-5 w-5' />
          )}
        </button>
      </div>
    </div>
  );
}

export default function SignUpPage() {
  const [formData, setFormData] = useState({
    email: '',
    password: '',
    confirmPassword: '',
    displayName: '',
    role: 'FAN' as 'ARTIST' | 'FAN',
    inviteCode: '',
    agreedToTerms: false,
  });

  const [uiState, setUiState] = useState({
    isLoading: false,
    showPassword: false,
    showConfirmPassword: false,
    currentStep: 1,
    maxSteps: 3,
  });

  const [validation, setValidation] = useState({
    error: '',
    passwordStrength: { strength: 'weak', width: '0%' },
    emailValid: false,
    passwordsMatch: false,
  });

  const router = useRouter();

  // An artist invite link carries its code in the fragment (#invite=...),
  // which never reaches the server. Fill it in, pick the artist role, and
  // drop the code from the address bar.
  useEffect(() => {
    const code = readInviteFromHash(window.location.hash);
    if (!code) return;
    setFormData(prev => ({ ...prev, role: 'ARTIST', inviteCode: code }));
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }, []);

  // Real-time validation
  useEffect(() => {
    setValidation(prev => ({
      ...prev,
      passwordStrength: getPasswordStrength(formData.password),
      emailValid: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email),
      passwordsMatch:
        formData.password === formData.confirmPassword && formData.confirmPassword.length > 0,
    }));
  }, [formData.password, formData.confirmPassword, formData.email]);

  const canProceedToNext = () => {
    if (uiState.currentStep === 1) {
      return formData.displayName.trim().length >= 2 && validation.emailValid;
    }
    if (uiState.currentStep === 2) {
      return validation.passwordStrength.strength !== 'weak' && validation.passwordsMatch;
    }
    if (uiState.currentStep === 3) {
      return formData.role && formData.agreedToTerms;
    }
    return false;
  };

  const nextStep = () => {
    if (canProceedToNext() && uiState.currentStep < uiState.maxSteps) {
      setUiState(prev => ({ ...prev, currentStep: prev.currentStep + 1 }));
    }
  };

  const prevStep = () => {
    if (uiState.currentStep > 1) {
      setUiState(prev => ({ ...prev, currentStep: prev.currentStep - 1 }));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Final validation
    if (!canProceedToNext()) {
      setValidation(prev => ({ ...prev, error: 'Please complete all required fields correctly.' }));
      return;
    }

    setUiState(prev => ({ ...prev, isLoading: true }));
    setValidation(prev => ({ ...prev, error: '' }));

    try {
      // Create account
      const response = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: formData.email,
          password: formData.password,
          displayName: formData.displayName,
          role: formData.role,
          ...(formData.role === 'ARTIST' && formData.inviteCode.trim()
            ? { inviteCode: formData.inviteCode.trim() }
            : {}),
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Failed to create account');
      }

      // Sign in the user after successful registration
      const result = await signIn('credentials', {
        email: formData.email,
        password: formData.password,
        redirect: false,
      });

      if (result?.error) {
        setValidation(prev => ({
          ...prev,
          error: 'Account created but failed to sign in. Please try signing in manually.',
        }));
      } else {
        // Redirect based on role with onboarding query
        if (formData.role === 'ARTIST') {
          router.push('/dashboard/artist?onboarding=true');
        } else {
          // Back to what they were about to buy, when that is where they came from.
          const callback = new URLSearchParams(window.location.search).get('callbackUrl');
          router.push(getSafeCallbackUrl(callback, '/dashboard/fan?onboarding=true'));
        }
      }
    } catch (error) {
      setValidation(prev => ({
        ...prev,
        error: error instanceof Error ? error.message : 'An error occurred. Please try again.',
      }));
    } finally {
      setUiState(prev => ({ ...prev, isLoading: false }));
    }
  };

  const { currentStep, maxSteps, isLoading } = uiState;

  const renderStep1 = () => (
    <div className='space-y-5'>
      <div>
        <label htmlFor='displayName' className={labelClass}>
          Display name
        </label>
        <input
          id='displayName'
          type='text'
          autoComplete='nickname'
          required
          aria-describedby='displayName-hint'
          className={fieldClass}
          value={formData.displayName}
          onChange={e => setFormData({ ...formData, displayName: e.target.value })}
        />
        <p id='displayName-hint' className='mt-1.5 text-sm text-stage-subtle'>
          At least 2 characters. Other people on DirectFanz see this.
        </p>
      </div>
      <div>
        <label htmlFor='email' className={labelClass}>
          Email address
        </label>
        <input
          id='email'
          type='email'
          autoComplete='email'
          required
          className={fieldClass}
          value={formData.email}
          onChange={e => setFormData({ ...formData, email: e.target.value })}
        />
      </div>
    </div>
  );

  const renderStep2 = () => (
    <div className='space-y-5'>
      <div>
        <PasswordField
          id='password'
          label='Password'
          value={formData.password}
          shown={uiState.showPassword}
          describedBy='password-strength'
          onChange={password => setFormData({ ...formData, password })}
          onToggle={() => setUiState(prev => ({ ...prev, showPassword: !prev.showPassword }))}
        />
        <div aria-hidden className='mt-3 h-1 overflow-hidden rounded-full bg-stage-line'>
          <div
            className='h-full bg-stage-pulse transition-[width] duration-300 motion-reduce:transition-none'
            style={{ width: formData.password ? validation.passwordStrength.width : '0%' }}
          />
        </div>
        <p id='password-strength' aria-live='polite' className='mt-2 text-sm text-stage-muted'>
          {formData.password
            ? `This password is ${validation.passwordStrength.strength}.`
            : 'Use at least three of these:'}
        </p>
        <ul className='mt-2 grid gap-1.5 text-sm sm:grid-cols-2'>
          {(Object.keys(passwordChecks) as (keyof typeof passwordChecks)[]).map(key => {
            const met = passwordChecks[key](formData.password);
            return (
              <li
                key={key}
                className={`flex items-center gap-2 ${met ? 'text-stage-text' : 'text-stage-subtle'}`}
              >
                {met ? (
                  <Check aria-hidden className='h-4 w-4 text-stage-pulse' />
                ) : (
                  <span aria-hidden className='mx-1.5 h-1 w-1 rounded-full bg-stage-subtle' />
                )}
                {PASSWORD_RULES[key]}
                {met && <span className='sr-only'> (done)</span>}
              </li>
            );
          })}
        </ul>
      </div>
      <div>
        <PasswordField
          id='confirmPassword'
          label='Password again'
          value={formData.confirmPassword}
          shown={uiState.showConfirmPassword}
          describedBy='password-match'
          onChange={confirmPassword => setFormData({ ...formData, confirmPassword })}
          onToggle={() =>
            setUiState(prev => ({ ...prev, showConfirmPassword: !prev.showConfirmPassword }))
          }
        />
        <p
          id='password-match'
          aria-live='polite'
          className='mt-1.5 min-h-5 text-sm text-stage-muted'
        >
          {formData.confirmPassword &&
            (validation.passwordsMatch ? 'The passwords match.' : 'The passwords don’t match yet.')}
        </p>
      </div>
    </div>
  );

  const renderStep3 = () => (
    <div className='space-y-6'>
      <fieldset className='space-y-3'>
        <legend className='sr-only'>{STEP_TITLES[2]}</legend>
        {ROLES.map(role => (
          <label
            key={role.value}
            className='flex cursor-pointer gap-3 rounded-control border border-stage-line-strong p-4 transition-colors hover:border-white/30 has-[:checked]:border-stage-pulse has-[:checked]:bg-stage-pulse/[0.06]'
          >
            <input
              type='radio'
              name='role'
              value={role.value}
              checked={formData.role === role.value}
              onChange={() => setFormData({ ...formData, role: role.value })}
              className='mt-1 h-4 w-4 shrink-0 accent-stage-pulse'
            />
            <span>
              <span className='block font-semibold text-stage-text'>{role.title}</span>
              <span className='mt-1 block text-sm text-stage-muted'>{role.text}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {formData.role === 'ARTIST' && (
        <div>
          <label htmlFor='inviteCode' className={labelClass}>
            Artist invite code
          </label>
          <input
            id='inviteCode'
            type='text'
            autoComplete='off'
            required
            aria-describedby='inviteCode-hint'
            value={formData.inviteCode}
            onChange={e => setFormData({ ...formData, inviteCode: e.target.value })}
            className={fieldClass}
          />
          <p id='inviteCode-hint' className='mt-1.5 text-sm text-stage-subtle'>
            It’s in the invite you were sent.
          </p>
        </div>
      )}

      <div className='flex items-start gap-3'>
        <input
          id='agreedToTerms'
          type='checkbox'
          checked={formData.agreedToTerms}
          onChange={e => setFormData({ ...formData, agreedToTerms: e.target.checked })}
          className='mt-1 h-4 w-4 shrink-0 accent-stage-pulse'
        />
        <label htmlFor='agreedToTerms' className='text-sm leading-relaxed text-stage-muted'>
          I agree to the{' '}
          <Link href='/terms' target='_blank' className={linkClass}>
            Terms of Service
          </Link>{' '}
          and{' '}
          <Link href='/privacy' target='_blank' className={linkClass}>
            Privacy Policy
          </Link>
        </label>
      </div>
    </div>
  );

  return (
    <div className='stage min-h-screen'>
      <div className='stage-spotlight min-h-screen'>
        <div className='mx-auto grid max-w-6xl gap-10 px-4 pb-28 pt-12 sm:px-6 lg:grid-cols-2 lg:gap-16 lg:px-8 lg:pt-24'>
          <div>
            <Eyebrow>Create an account</Eyebrow>
            <h1 className='stage-display mt-4 text-[clamp(2.75rem,7vw,5rem)] text-stage-text'>
              Join DirectFanz
            </h1>
            <p className='mt-5 max-w-md text-lg leading-relaxed text-stage-muted'>
              Music and film straight from the artist, released here first.
            </p>
            <p className='mt-6 text-stage-muted'>
              Already have an account?{' '}
              <Link href='/auth/signin' className={linkClass}>
                Sign in
              </Link>
            </p>
          </div>

          <form
            onSubmit={handleSubmit}
            className='rounded-media border border-stage-line bg-stage-surface p-5 sm:p-8'
          >
            <p className='text-sm text-stage-subtle'>
              Step {currentStep} of {maxSteps}
            </p>
            <div aria-hidden className='mt-3 flex gap-1.5'>
              {STEP_TITLES.map((title, index) => (
                <span
                  key={title}
                  className={`h-1 flex-1 rounded-full ${index < currentStep ? 'bg-stage-pulse' : 'bg-stage-line-strong'}`}
                />
              ))}
            </div>
            <h2 className='mb-6 mt-6 text-2xl font-semibold tracking-tight text-stage-text'>
              {STEP_TITLES[currentStep - 1]}
            </h2>

            {validation.error && (
              <p
                role='alert'
                className='mb-6 flex gap-2 rounded-control border border-stage-line-strong bg-stage-raised p-3 text-sm text-stage-text'
              >
                <X aria-hidden className='mt-0.5 h-4 w-4 shrink-0' />
                {validation.error}
              </p>
            )}

            {currentStep === 1 && renderStep1()}
            {currentStep === 2 && renderStep2()}
            {currentStep === 3 && renderStep3()}

            <div className='mt-8 flex gap-3'>
              {currentStep > 1 && (
                <button
                  type='button'
                  onClick={prevStep}
                  disabled={isLoading}
                  className={secondaryButton}
                >
                  Back
                </button>
              )}
              {currentStep < maxSteps ? (
                // The key keeps React from turning this button into the submit button mid-click.
                <button
                  key='continue'
                  type='button'
                  onClick={nextStep}
                  disabled={!canProceedToNext() || isLoading}
                  className={`${primaryButton} min-h-12 flex-1`}
                >
                  Continue
                </button>
              ) : (
                <button
                  key='submit'
                  type='submit'
                  disabled={!canProceedToNext() || isLoading}
                  className={`${primaryButton} min-h-12 flex-1`}
                >
                  {isLoading ? 'Creating your account…' : 'Create account'}
                </button>
              )}
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
