'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { primaryButton } from '@/components/stage/primitives';

const STORAGE_KEY = 'cookie_notice_seen';

/**
 * Says which cookies the site uses. There are only the ones that keep people
 * signed in and error reports, so there is nothing to choose. Anything that
 * adds tracking or advertising cookies has to add a real choice here first.
 */
export default function CookieNotice() {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    try {
      setShown(!localStorage.getItem(STORAGE_KEY));
    } catch {
      // Storage is blocked: showing the notice on every page would only annoy.
    }
  }, []);

  if (!shown) return null;

  return (
    <aside
      aria-label='Cookies'
      className='stage fixed inset-x-0 bottom-0 z-50 border-t border-stage-line-strong bg-stage-raised'
    >
      <div className='mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6'>
        <p className='text-sm text-stage-muted'>
          DirectFanz uses cookies to keep you signed in and to find problems with the site. It does
          not use advertising cookies.{' '}
          <Link href='/privacy' className='text-stage-text underline underline-offset-4'>
            Privacy policy
          </Link>
        </p>
        <button
          type='button'
          className={primaryButton}
          onClick={() => {
            localStorage.setItem(STORAGE_KEY, 'yes');
            setShown(false);
          }}
        >
          Got it
        </button>
      </div>
    </aside>
  );
}
