'use client';

import { useState } from 'react';
import type { PayoutState } from '@/lib/payout-account';
import { primaryButton, secondaryButton, StagePill } from './primitives';

const WORDS: Record<
  PayoutState,
  { label: string; tone: 'pulse' | 'ember' | 'neutral'; text: string; button: string }
> = {
  NONE: {
    label: 'Not set up',
    tone: 'neutral',
    text: 'Fans can’t pay until this is done. Stripe asks who you are and which bank account to pay.',
    button: 'Set up payouts',
  },
  STARTED: {
    label: 'Not finished',
    tone: 'ember',
    text: 'Stripe still needs some details. You can pick up where you stopped.',
    button: 'Continue setup',
  },
  CHECKING: {
    label: 'Stripe is checking',
    tone: 'ember',
    text: 'Your details are in, and Stripe hasn’t opened payments yet. It may be checking them or need something more.',
    button: 'See what Stripe needs',
  },
  HELD: {
    label: 'Bank payouts on hold',
    tone: 'ember',
    text: 'You can sell, but Stripe isn’t sending money to your bank yet. It usually needs one more detail.',
    button: 'See what Stripe needs',
  },
  READY: {
    label: 'Ready',
    tone: 'pulse',
    text: 'You can sell and be paid. Your balance, payout dates and bank details are on Stripe.',
    button: 'Open Stripe',
  },
  UNKNOWN: {
    label: 'Can’t check right now',
    tone: 'neutral',
    text: 'Stripe isn’t answering. Nothing about your account has changed. Try again in a few minutes.',
    button: 'Try again',
  },
};

/** Where a seller's money goes: what state it is in, and the one button that moves it on. */
export function PayoutSetup({
  state,
  startUrl,
  linkExpired = false,
}: {
  state: PayoutState;
  /** The route that answers with a Stripe page to open. */
  startUrl: string;
  linkExpired?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const words = WORDS[state];

  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(startUrl, { method: 'POST' });
      const body = await response.json().catch(() => null);
      if (response.ok && typeof body?.url === 'string') {
        window.location.assign(body.url);
        return;
      }
      // Routes send a string; the rate limiter sends an object.
      const message = typeof body?.error === 'string' ? body.error : body?.error?.message;
      setError(message || 'That didn’t go through. Try again.');
    } catch {
      setError('That didn’t go through. Check your connection and try again.');
    }
    setBusy(false);
  };

  return (
    <div>
      <StagePill tone={words.tone}>{words.label}</StagePill>
      <p className='mt-4 max-w-xl text-stage-muted'>{words.text}</p>
      {linkExpired && state !== 'READY' && (
        <p role='status' className='mt-4 text-sm text-stage-ember'>
          That Stripe link had expired. Use the button for a new one.
        </p>
      )}
      <button
        type='button'
        disabled={busy}
        onClick={open}
        className={`mt-6 ${state === 'READY' ? secondaryButton : primaryButton}`}
      >
        {busy ? 'Opening Stripe…' : words.button}
      </button>
      {error && (
        <p role='alert' className='mt-4 text-sm text-stage-ember'>
          {error}
        </p>
      )}
    </div>
  );
}
