'use client';

import { useState } from 'react';
import { secondaryButton } from './primitives';

export const ROLE_LABELS = {
  OWNER: 'Owner',
  MANAGER: 'Manager',
  VIEWER: 'Viewer',
  ARTIST: 'Artist',
} as const;

export type Role = keyof typeof ROLE_LABELS;

export const fieldClass =
  'w-full rounded-control border border-stage-line-strong bg-stage-ink px-4 py-3 text-sm text-stage-text placeholder:text-stage-subtle';

export const panelClass = 'rounded-media border border-stage-line bg-stage-surface p-6';

/** Calls a company route and returns its data, or throws with words to show. */
export async function callCompanyApi<T>(url: string, method: string, body?: object): Promise<T> {
  let json: any = null;
  try {
    const response = await fetch(url, {
      method,
      ...(body && {
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    });
    json = await response.json();
  } catch {
    throw new Error("That didn't go through. Check your connection and try again.");
  }
  if (json?.success) return json.data;
  // Routes send a string; the rate limiter sends an object.
  const message = typeof json?.error === 'string' ? json.error : json?.error?.message;
  throw new Error(message || "That didn't go through. Try again.");
}

/** The link to pass on. It is shown once, because only a hash of its code is kept. */
export function InviteLink({ email, code }: { email: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const link = `${window.location.origin}/company/join#invite=${encodeURIComponent(code)}`;
  return (
    <div className='mt-5 rounded-control border border-stage-pulse/40 p-4' role='status'>
      <p className='text-sm text-stage-text'>
        Send this link to {email}. It works once, for 14 days, and won&apos;t be shown again. We
        don&apos;t email it for you.
      </p>
      <div className='mt-3 flex flex-wrap gap-3'>
        <input
          readOnly
          aria-label='Invite link'
          value={link}
          onFocus={event => event.target.select()}
          className={`${fieldClass} min-w-0 flex-1 basis-60 font-mono`}
        />
        <button
          type='button'
          className={secondaryButton}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(link);
              setCopied(true);
            } catch {
              // No clipboard access: the field above can still be selected and copied.
            }
          }}
        >
          {copied ? 'Copied' : 'Copy link'}
        </button>
      </div>
    </div>
  );
}
