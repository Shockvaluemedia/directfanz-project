'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { FanMembership } from '@/lib/membership';
import { readError } from './content-fields';
import { Artwork, formatMoney, primaryButton, StagePill, smallButton } from './primitives';
import { LocalTime } from './time';

/** The artists a fan supports every month, with a way to stop and to manage the card. */

const FAILED = 'That did not work. Please try again.';

function Membership({
  membership,
  onCanceled,
}: {
  membership: FanMembership;
  onCanceled: () => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { artistId, artistName, status } = membership;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : FAILED);
      setBusy(false);
    }
  };

  const cancel = () =>
    run(async () => {
      const response = await fetch(`/api/fan/subscriptions/${membership.id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(await readError(response, FAILED));
      onCanceled();
    });

  const openBilling = () =>
    run(async () => {
      const response = await fetch('/api/payments/portal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ artistId }),
      });
      if (!response.ok) throw new Error(await readError(response, FAILED));
      window.location.assign((await response.json()).portalUrl);
    });

  return (
    <li className='rounded-media border border-stage-line bg-stage-surface p-5 sm:p-6'>
      <div className='flex flex-wrap items-center gap-4'>
        <div className='h-14 w-14 shrink-0 overflow-hidden rounded-full'>
          <Artwork src={membership.avatar} name={artistName} rounded='rounded-none' />
        </div>
        <div className='min-w-0 flex-1'>
          <h2 className='truncate text-lg font-semibold text-stage-text'>
            <Link href={`/membership/${artistId}`} className='hover:underline'>
              {artistName}
            </Link>
          </h2>
          <p className='text-sm text-stage-muted'>
            {membership.tierName}, {formatMoney(membership.amount)} a month
          </p>
        </div>
        <StagePill
          tone={status === 'ACTIVE' ? 'pulse' : status === 'PAST_DUE' ? 'ember' : 'neutral'}
        >
          {status === 'ACTIVE' ? 'Active' : status === 'PAST_DUE' ? 'Payment due' : 'Ended'}
        </StagePill>
      </div>

      {status === 'ACTIVE' && (
        <p className='mt-4 text-sm text-stage-muted'>
          Paid until <LocalTime iso={membership.paidUntil} dayOnly />, then it renews.
        </p>
      )}
      {status === 'PAST_DUE' && (
        <p className='mt-4 text-sm text-stage-muted'>
          The last payment has not come through, so what only members can open is locked for now.
        </p>
      )}
      {error && (
        <p role='alert' className='mt-4 text-sm text-stage-ember'>
          {error}
        </p>
      )}

      {status !== 'ENDED' &&
        (asking ? (
          <div className='mt-5'>
            <p className='text-stage-text'>
              Cancel your {artistName} membership? It ends right away, and what only members can
              open will be locked. Drops you bought stay yours.
            </p>
            <div className='mt-4 flex flex-wrap gap-3'>
              <button type='button' disabled={busy} onClick={cancel} className={smallButton}>
                Yes, cancel it
              </button>
              <button
                type='button'
                disabled={busy}
                onClick={() => setAsking(false)}
                className={smallButton}
              >
                Keep it
              </button>
            </div>
          </div>
        ) : (
          <div className='mt-5 flex flex-wrap gap-3'>
            {membership.billed && (
              <button type='button' disabled={busy} onClick={openBilling} className={smallButton}>
                Card and receipts
              </button>
            )}
            <button type='button' onClick={() => setAsking(true)} className={smallButton}>
              Cancel membership
            </button>
          </div>
        ))}
    </li>
  );
}

export function FanMemberships({
  memberships,
  justPaid,
}: {
  memberships: FanMembership[];
  /** The fan has just come back from paying for a membership. */
  justPaid: boolean;
}) {
  const router = useRouter();
  const [canceled, setCanceled] = useState<string | null>(null);

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-3xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <Link href='/dashboard/fan' className='text-sm text-stage-muted hover:text-stage-text'>
          Back to your library
        </Link>
        <h1 className='mt-4 text-4xl font-bold tracking-tight text-stage-text sm:text-5xl'>
          Your memberships
        </h1>

        {(canceled || justPaid) && (
          <p role='status' className='mt-6 text-stage-pulse'>
            {canceled
              ? `Your ${canceled} membership is canceled.`
              : 'Thank you. A new membership shows up here as soon as the payment is confirmed.'}
          </p>
        )}

        {memberships.length === 0 ? (
          <div className='mt-10'>
            <p className='text-stage-muted'>You have not joined an artist yet.</p>
            <Link href='/discover' className={`${primaryButton} mt-6`}>
              Find artists
            </Link>
          </div>
        ) : (
          <ul className='mt-10 space-y-5'>
            {memberships.map(membership => (
              <Membership
                // A new status starts the card afresh.
                key={`${membership.id}-${membership.status}`}
                membership={membership}
                onCanceled={() => {
                  setCanceled(membership.artistName);
                  router.refresh();
                }}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
