'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { readInviteFromHash } from '@/lib/invite-link';
import { callCompanyApi, panelClass, ROLE_LABELS, type Role } from './company-shared';
import { Eyebrow, primaryButton, secondaryButton } from './primitives';

/** Keeps the code through sign-in, which drops the link's fragment. This tab only. */
const STORAGE_KEY = 'company-invite';

const MEANING: Record<Role, string> = {
  OWNER: "You can add and remove staff and artists, and see the roster's sales.",
  MANAGER: "You can add and remove artists, and see the roster's sales.",
  VIEWER: 'You can see the roster and its sales, but not change anything.',
  ARTIST:
    "Its staff will see your name, your email, how many members you have, and your sales totals. They won't see your fans, payout details or messages, and they can't post or sell for you. You can leave at any time.",
};

type State =
  | { step: 'loading' | 'signin' | 'missing' }
  | { step: 'error'; message: string }
  | { step: 'offer'; companyName: string; role: Role };

export function CompanyJoin({ signedIn }: { signedIn: boolean }) {
  const [state, setState] = useState<State>({ step: 'loading' });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);

  // Opening another invite in this tab changes only the fragment, so start over.
  useEffect(() => {
    const reload = () => window.location.reload();
    window.addEventListener('hashchange', reload);
    return () => window.removeEventListener('hashchange', reload);
  }, []);

  useEffect(() => {
    const found = readInviteFromHash(window.location.hash) ?? sessionStorage.getItem(STORAGE_KEY);
    if (!found) {
      setState({ step: 'missing' });
      return;
    }
    setCode(found);
    if (!signedIn) {
      sessionStorage.setItem(STORAGE_KEY, found);
      setState({ step: 'signin' });
      return;
    }
    callCompanyApi<{ companyName: string; role: Role }>('/api/companies/invites/preview', 'POST', {
      code: found,
    })
      .then(offer => setState({ step: 'offer', ...offer }))
      .catch((error: Error) => setState({ step: 'error', message: error.message }));
  }, [signedIn]);

  const accept = async () => {
    setBusy(true);
    try {
      const { companyId } = await callCompanyApi<{ companyId: string }>(
        '/api/companies/invites/accept',
        'POST',
        { code }
      );
      sessionStorage.removeItem(STORAGE_KEY);
      // A full load, so the header picks up its Company link.
      window.location.assign(`/company?id=${companyId}`);
    } catch (error) {
      setState({ step: 'error', message: (error as Error).message });
      setBusy(false);
    }
  };

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-2xl px-4 py-16 sm:px-6'>
        <Eyebrow>Company invite</Eyebrow>
        <div className={`mt-6 ${panelClass}`}>
          {state.step === 'loading' && <p className='text-stage-muted'>Opening your invite…</p>}
          {state.step === 'missing' && (
            <p className='text-stage-muted'>
              This link is incomplete. Copy the whole link you were sent and open it again.
            </p>
          )}
          {state.step === 'signin' && (
            <>
              <h1 className='text-2xl font-semibold text-stage-text'>Sign in to see this invite</h1>
              <p className='mt-3 text-stage-muted'>
                Use the email address the invite was sent to. If you don&apos;t have an account,
                sign up first, then open the link again.
              </p>
              <div className='mt-6 flex flex-wrap gap-3'>
                <Link href='/auth/signin?callbackUrl=%2Fcompany%2Fjoin' className={primaryButton}>
                  Sign in
                </Link>
                <Link href='/auth/signup' className={secondaryButton}>
                  Sign up
                </Link>
              </div>
            </>
          )}
          {state.step === 'error' && (
            <p role='alert' className='text-stage-text'>
              {state.message}.
            </p>
          )}
          {state.step === 'offer' && (
            <>
              <h1 className='text-2xl font-semibold text-stage-text'>
                Join {state.companyName} as {ROLE_LABELS[state.role].toLowerCase()}
              </h1>
              <p className='mt-3 text-stage-muted'>{MEANING[state.role]}</p>
              <div className='mt-6 flex flex-wrap gap-3'>
                <button type='button' className={primaryButton} disabled={busy} onClick={accept}>
                  Accept
                </button>
                <Link
                  href='/'
                  className={secondaryButton}
                  onClick={() => sessionStorage.removeItem(STORAGE_KEY)}
                >
                  Not now
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
