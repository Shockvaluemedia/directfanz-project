'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReportAction, ReportItem, ReportStatus } from '@/lib/reports';
import { primaryButton, secondaryButton, StagePill } from './primitives';
import { LocalTime } from './time';

const FAILED = 'Something went wrong. Try again.';

const DONE: Record<string, string> = {
  none: 'No action',
  warning: 'Warning sent',
  content_removal: 'Removed',
  permanent_ban: 'Account banned',
};

/** One report, what it is about, and what an admin can do with it. */
export function ReportCard({ report }: { report: ReportItem }) {
  const router = useRouter();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { target } = report;
  const open = report.status === 'pending' || report.status === 'reviewing';
  const owner = target?.owner?.displayName;

  async function decide(status: ReportStatus, action: ReportAction, question?: string) {
    if (question && !window.confirm(question)) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/moderation/reports', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reportId: report.id,
          status,
          action,
          resolution: note.trim() || undefined,
        }),
      });
      if (!response.ok) {
        const json = await response.json().catch(() => null);
        throw new Error(typeof json?.error === 'string' ? json.error : FAILED);
      }
      router.refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className='rounded-media border border-stage-line bg-stage-surface p-5 sm:p-6'>
      <div className='flex flex-wrap items-center gap-3 text-sm'>
        <StagePill tone={open && report.priority === 'high' ? 'ember' : 'neutral'}>
          {report.reason.replace(/_/g, ' ')}
        </StagePill>
        {report.priority === 'high' && <span className='text-stage-ember'>High priority</span>}
        <LocalTime iso={report.createdAt} className='text-stage-subtle' />
      </div>

      <p className='mt-4 break-words text-lg font-semibold text-stage-text'>
        {target ? (
          target.href ? (
            <Link href={target.href} className='hover:text-stage-pulse'>
              {target.label}
            </Link>
          ) : (
            target.label
          )
        ) : (
          'No longer there'
        )}
      </p>
      <p className='text-sm text-stage-muted'>
        {report.targetType === 'user' ? 'Account' : report.targetType === 'comment' ? 'Comment' : 'Content'}
        {owner && report.targetType !== 'user' ? ` by ${owner}` : ''}. Reported by{' '}
        {report.reporter.displayName}.
      </p>
      <p className='mt-3 whitespace-pre-line break-words text-stage-text'>{report.description}</p>
      {report.evidence.length > 0 && (
        <ul className='mt-2 text-sm'>
          {report.evidence.map((url, index) => (
            <li key={url}>
              {/^https?:\/\//i.test(url) ? (
                <a
                  href={url}
                  target='_blank'
                  rel='noopener noreferrer nofollow'
                  className='text-stage-pulse hover:underline'
                >
                  Evidence {index + 1}
                </a>
              ) : (
                <span className='text-stage-muted'>{url}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {open ? (
        <div className='mt-5 border-t border-stage-line pt-5'>
          <label className='block text-sm text-stage-muted'>
            Note (goes in the warning email and on the record)
            <textarea
              className='mt-2 min-h-20 w-full rounded-control border border-stage-line-strong bg-stage-ink px-4 py-3 text-stage-text focus:border-stage-pulse focus:outline-none'
              maxLength={500}
              value={note}
              onChange={event => setNote(event.target.value)}
            />
          </label>
          <div className='mt-4 flex flex-wrap gap-3'>
            {target && report.targetType !== 'user' && (
              <button
                type='button'
                disabled={busy}
                className={primaryButton}
                onClick={() =>
                  decide(
                    'resolved',
                    'content_removal',
                    report.targetType === 'comment'
                      ? 'Delete this comment? This cannot be undone.'
                      : 'Remove this from the site? You can approve it again under Content.'
                  )
                }
              >
                Remove {report.targetType === 'comment' ? 'comment' : 'content'}
              </button>
            )}
            {target?.owner && (
              <>
                <button
                  type='button'
                  disabled={busy}
                  className={secondaryButton}
                  onClick={() => decide('resolved', 'warning')}
                >
                  Send a warning
                </button>
                <button
                  type='button'
                  disabled={busy}
                  className={secondaryButton}
                  onClick={() =>
                    decide(
                      'resolved',
                      'permanent_ban',
                      `Ban ${owner}? They will not be able to sign in.`
                    )
                  }
                >
                  Ban {owner}
                </button>
              </>
            )}
            {report.status === 'pending' && (
              <button
                type='button'
                disabled={busy}
                className={secondaryButton}
                onClick={() => decide('reviewing', 'none')}
              >
                I am looking at it
              </button>
            )}
            <button
              type='button'
              disabled={busy}
              className={secondaryButton}
              onClick={() => decide('dismissed', 'none')}
            >
              Dismiss
            </button>
          </div>
        </div>
      ) : (
        <p className='mt-5 border-t border-stage-line pt-4 text-sm text-stage-muted'>
          {report.status === 'dismissed' ? 'Dismissed' : (DONE[report.action ?? 'none'] ?? 'Resolved')}
          {report.reviewer ? ` by ${report.reviewer.displayName}` : ''}
          {report.resolution ? `: ${report.resolution}` : ''}
        </p>
      )}
      {error && (
        <p role='alert' className='mt-4 text-sm text-stage-ember'>
          {error}
        </p>
      )}
    </article>
  );
}
