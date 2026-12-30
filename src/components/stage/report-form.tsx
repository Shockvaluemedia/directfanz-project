'use client';

import { useState, type FormEvent } from 'react';
import { primaryButton, secondaryButton } from './primitives';

const REASONS = [
  ['spam', 'Spam'],
  ['harassment', 'Harassment'],
  ['hate_speech', 'Hate speech'],
  ['violence', 'Violence'],
  ['inappropriate_content', 'Inappropriate content'],
  ['copyright_violation', 'Uses my work without permission'],
  ['fraud', 'Scam or fraud'],
  ['other', 'Something else'],
] as const;

const FAILED = 'Your report was not sent. Try again.';
const MIN_LENGTH = 10;
const field =
  'mt-2 w-full rounded-control border border-stage-line-strong bg-stage-ink px-4 py-3 text-stage-text focus:border-stage-pulse focus:outline-none';

/** A quiet "Report" link that opens a short form for the admins. */
export function ReportForm({
  targetType,
  targetId,
}: {
  targetType: 'content' | 'comment' | 'user';
  targetId: string;
}) {
  const [stage, setStage] = useState<'closed' | 'open' | 'sent'>('closed');
  const [reason, setReason] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/moderation/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType, targetId, reason, description: description.trim() }),
      });
      if (!response.ok) {
        const json = await response.json().catch(() => null);
        throw new Error(typeof json?.error === 'string' ? json.error : FAILED);
      }
      setStage('sent');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : FAILED);
    } finally {
      setBusy(false);
    }
  }

  if (stage === 'sent') {
    return (
      <p role='status' className='py-3 text-sm text-stage-muted'>
        Thank you. Our team will look at it.
      </p>
    );
  }
  if (stage === 'closed') {
    return (
      <button
        type='button'
        onClick={() => setStage('open')}
        className='min-h-11 text-sm text-stage-subtle hover:text-stage-text'
      >
        Report
      </button>
    );
  }
  return (
    <form
      onSubmit={submit}
      className='mt-3 w-full max-w-lg space-y-4 rounded-media border border-stage-line-strong bg-stage-raised p-5'
    >
      <label className='block text-sm text-stage-muted'>
        What is wrong with it?
        <select
          required
          value={reason}
          onChange={event => setReason(event.target.value)}
          className={field}
        >
          <option value='' disabled>
            Choose a reason
          </option>
          {REASONS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className='block text-sm text-stage-muted'>
        Tell us more (at least {MIN_LENGTH} characters)
        <textarea
          required
          maxLength={1000}
          value={description}
          onChange={event => setDescription(event.target.value)}
          className={`${field} min-h-24`}
        />
      </label>
      {error && (
        <p role='alert' className='text-sm text-stage-ember'>
          {error}
        </p>
      )}
      <div className='flex flex-wrap gap-3'>
        <button
          type='submit'
          className={primaryButton}
          disabled={busy || !reason || description.trim().length < MIN_LENGTH}
        >
          Send report
        </button>
        <button type='button' className={secondaryButton} onClick={() => setStage('closed')}>
          Cancel
        </button>
      </div>
    </form>
  );
}
