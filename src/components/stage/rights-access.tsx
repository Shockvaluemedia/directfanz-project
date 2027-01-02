'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { CheckedBuyer, LinkedArtist } from '@/lib/see/access';
import { callCompanyApi, fieldClass, panelClass } from './company-shared';
import { primaryButton, smallButton, StagePill } from './primitives';

const day = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
const label = 'block text-sm text-stage-muted';
const field = `${fieldClass} mt-2`;

/** Artist links and buyer country checks, each with a form and the current list. */
export function RightsAccess({
  artists,
  buyers,
  buyerTotal,
  buyerSearch,
}: {
  artists: LinkedArtist[];
  buyers: CheckedBuyer[];
  buyerTotal: number;
  buyerSearch: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ part: 'artists' | 'buyers'; text: string } | null>(null);

  const change = async (part: 'artists' | 'buyers', body: object) => {
    setBusy(true);
    setError(null);
    try {
      await callCompanyApi('/api/admin/rights', 'POST', body);
      router.refresh();
      return true;
    } catch (reason) {
      setError({ part, text: (reason as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const submit =
    (part: 'artists' | 'buyers', extra: object) => async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = event.currentTarget;
      if (await change(part, { ...Object.fromEntries(new FormData(form)), ...extra })) form.reset();
    };
  const problem = (part: 'artists' | 'buyers') =>
    error?.part === part && (
      <p role='alert' className='text-sm text-stage-ember'>
        {error.text}
      </p>
    );

  return (
    <div className='mt-8 space-y-14'>
      <section aria-labelledby='linked-artists'>
        <h2 id='linked-artists' className='text-xl font-semibold text-stage-text'>
          Linked artists
        </h2>
        <p className='mt-2 max-w-2xl text-stage-muted'>
          A link lets an artist&apos;s Sonic Rights releases arrive here as drafts. Pausing it stops
          new sales. It never clears a release: that stays with the final approver.
        </p>
        <ul className='mt-6 divide-y divide-stage-line border-y border-stage-line'>
          {artists.length === 0 && (
            <li className='py-5 text-stage-muted'>No linked artists yet.</li>
          )}
          {artists.map(artist => (
            <li
              key={artist.artistId}
              className='flex flex-wrap items-center justify-between gap-4 py-5'
            >
              <div className='min-w-0'>
                <p className='flex flex-wrap items-center gap-3 font-semibold text-stage-text'>
                  {artist.name} {!artist.enabled && <StagePill tone='ember'>Paused</StagePill>}
                </p>
                <p className='mt-1 break-all text-sm text-stage-muted'>
                  {artist.email}, {artist.releases} {artist.releases === 1 ? 'release' : 'releases'}
                </p>
                <p className='mt-1 break-all font-mono text-xs text-stage-subtle'>
                  {artist.artistId} in {artist.tenantRef}
                </p>
              </div>
              <div className='flex flex-wrap gap-3'>
                <button
                  type='button'
                  className={smallButton}
                  disabled={busy}
                  aria-label={`${artist.enabled ? 'Pause' : 'Resume'} ${artist.name}`}
                  onClick={() =>
                    change('artists', {
                      action: artist.enabled ? 'pause' : 'resume',
                      artistId: artist.artistId,
                    })
                  }
                >
                  {artist.enabled ? 'Pause' : 'Resume'}
                </button>
                {artist.releases === 0 && (
                  <button
                    type='button'
                    className={smallButton}
                    disabled={busy}
                    aria-label={`Remove ${artist.name}`}
                    onClick={() =>
                      change('artists', { action: 'unlink', artistId: artist.artistId })
                    }
                  >
                    Remove
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
        <form
          className={`${panelClass} mt-6 space-y-4`}
          onSubmit={submit('artists', { action: 'link' })}
        >
          <h3 className='font-semibold text-stage-text'>Link an artist</h3>
          <div className='grid gap-4 sm:grid-cols-3'>
            <label className={label}>
              Artist&apos;s email here
              <input name='email' type='email' required className={field} />
            </label>
            <label className={label}>
              Streetlight artist ID
              <input name='artistId' required placeholder='art_' className={field} />
            </label>
            <label className={label}>
              Sonic Rights account ID
              <input name='tenantRef' required placeholder='ten_' className={field} />
            </label>
          </div>
          {problem('artists')}
          <button type='submit' className={primaryButton} disabled={busy}>
            Link artist
          </button>
        </form>
      </section>

      <section aria-labelledby='checked-buyers'>
        <h2 id='checked-buyers' className='text-xl font-semibold text-stage-text'>
          Buyers checked for the United States
        </h2>
        <p className='mt-2 max-w-2xl text-stage-muted'>
          Sonic Rights releases sell only in the United States for now. A buyer needs a current
          check here before they can pay.
        </p>
        <form method='get' role='search' className='mt-6 flex flex-wrap items-end gap-3'>
          <label className={`${label} w-full sm:w-80`}>
            Find a buyer by email
            <input
              key={buyerSearch}
              name='buyer'
              type='search'
              defaultValue={buyerSearch}
              className={field}
            />
          </label>
          <button type='submit' className={smallButton}>
            Search
          </button>
        </form>
        <ul className='mt-6 divide-y divide-stage-line border-y border-stage-line'>
          {buyers.length === 0 && (
            <li className='py-5 text-stage-muted'>
              {buyerSearch ? `No checked buyer matches ${buyerSearch}.` : 'No buyers checked yet.'}
            </li>
          )}
          {buyers.map(buyer => (
            <li
              key={buyer.fanId}
              className='flex flex-wrap items-center justify-between gap-4 py-5'
            >
              <div className='min-w-0'>
                <p className='flex flex-wrap items-center gap-3 font-semibold text-stage-text'>
                  {buyer.name} {buyer.expired && <StagePill tone='ember'>Expired</StagePill>}
                </p>
                <p className='mt-1 break-all text-sm text-stage-muted'>
                  {buyer.email}, good through {day(buyer.validUntil)}
                </p>
              </div>
              <button
                type='button'
                className={smallButton}
                disabled={busy}
                aria-label={`Remove the check for ${buyer.name}`}
                onClick={() => change('buyers', { action: 'remove-country', fanId: buyer.fanId })}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        {buyerTotal > buyers.length && (
          <p className='mt-4 text-sm text-stage-muted'>
            Showing the {buyers.length} that end first, of {buyerTotal}. Search by email to find the
            rest.
          </p>
        )}
        <form
          className={`${panelClass} mt-6 space-y-4`}
          onSubmit={submit('buyers', { action: 'confirm-country', checked: true })}
        >
          <h3 className='font-semibold text-stage-text'>Record a check</h3>
          <div className='grid gap-4 sm:grid-cols-2'>
            <label className={label}>
              Buyer&apos;s email
              <input name='email' type='email' required className={field} />
            </label>
            <label className={label}>
              Good through
              <input
                name='validUntil'
                type='date'
                required
                className={`${field} [color-scheme:dark]`}
              />
            </label>
          </div>
          <label className='flex items-start gap-3 text-sm text-stage-text'>
            <input name='checked' type='checkbox' required className='mt-0.5 h-5 w-5' />I checked
            proof that this buyer is in the United States. What they typed or their browser location
            is not proof.
          </label>
          {problem('buyers')}
          <button type='submit' className={primaryButton} disabled={busy}>
            Save check
          </button>
        </form>
      </section>
    </div>
  );
}
