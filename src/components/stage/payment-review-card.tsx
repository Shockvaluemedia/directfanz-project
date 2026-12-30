'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { PaymentUnderReview } from '@/lib/payment-review';
import { callCompanyApi, panelClass } from './company-shared';
import { formatMoney, primaryButton, secondaryButton, StagePill } from './primitives';

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** One held payment, with the two ways to settle it. A refund asks once more first. */
export function PaymentReviewCard({ payment }: { payment: PaymentUnderReview }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [refunded, setRefunded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const settle = async (action: 'complete' | 'refund') => {
    setBusy(true);
    setError(null);
    try {
      await callCompanyApi(`/api/admin/payments/${payment.id}`, 'POST', { action });
      if (action === 'refund') setRefunded(true);
      router.refresh();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  const amount = formatMoney(payment.amount);
  return (
    <article className={panelClass} aria-label={`${payment.title}, ${payment.buyer}`}>
      <div className='flex flex-wrap items-center gap-3'>
        <h2 className='text-lg font-semibold text-stage-text'>{payment.title}</h2>
        {payment.overdue && <StagePill tone='ember'>Overdue</StagePill>}
      </div>
      <p className='mt-1 text-sm text-stage-muted'>
        {payment.mismatch ? `${amount} order` : amount} from {payment.buyer}
        {payment.paidAt && `, paid ${day(payment.paidAt)}`}
        {payment.dueAt && `, settle by ${day(payment.dueAt)}`}
      </p>
      <p className='mt-4 text-stage-text'>{payment.reason}</p>
      {error && (
        <p role='alert' className='mt-4 text-sm text-stage-ember'>
          {error}
        </p>
      )}
      {refunded ? (
        <p role='status' className='mt-5 text-sm text-stage-muted'>
          Refund sent. This leaves the list once Stripe confirms it.
        </p>
      ) : confirming ? (
        <div className='mt-5 flex flex-wrap items-center gap-3'>
          <p className='text-sm text-stage-text'>
            {payment.mismatch
              ? 'Refund everything the buyer paid? It is not the order amount, so check Stripe first.'
              : `Refund ${amount} in full?`}{' '}
            This can&apos;t be undone.
          </p>
          <button
            type='button'
            className={primaryButton}
            disabled={busy}
            onClick={() => settle('refund')}
          >
            Yes, refund
          </button>
          <button
            type='button'
            className={secondaryButton}
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            Keep it
          </button>
        </div>
      ) : (
        <div className='mt-5 flex flex-wrap gap-3'>
          {payment.canComplete && (
            <button
              type='button'
              className={primaryButton}
              disabled={busy}
              onClick={() => settle('complete')}
            >
              Check again and complete
            </button>
          )}
          <button
            type='button'
            className={secondaryButton}
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            Refund in full
          </button>
        </div>
      )}
    </article>
  );
}
