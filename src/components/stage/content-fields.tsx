'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Audience, TierOption } from '@/lib/artist-content';

/** The parts of a form an artist fills in for one upload, shared by uploading and editing. */

export const fieldClass =
  'mt-1.5 min-h-11 w-full rounded-control border border-stage-line-strong bg-stage-ink px-3 py-2 text-stage-text placeholder:text-stage-subtle focus:border-stage-pulse focus:outline-none disabled:opacity-60 [color-scheme:dark]';

export const smallButton =
  'inline-flex min-h-11 items-center rounded-control border border-stage-line-strong px-4 text-sm font-semibold text-stage-text transition-colors hover:border-white/30 disabled:opacity-50';

export interface ContentDetails {
  title: string;
  description: string;
  tags: string;
  audience: Audience;
  tierIds: string[];
}

/** An instant as the value of a datetime-local field, on this device's clock. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export const fromLocalInput = (local: string): string | null =>
  local ? new Date(local).toISOString() : null;

/** The message to show for a failed request, whichever way the route reports it. */
export async function readError(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => ({}));
  if (typeof body.error === 'string') return body.error;
  return typeof body.error?.message === 'string' ? body.error.message : fallback;
}

export const splitTags = (tags: string): string[] =>
  tags
    .split(',')
    .map(tag => tag.trim())
    .filter(Boolean);

/** Why these details can't be saved, or null when they can. */
export function detailsProblem(details: ContentDetails): string | null {
  if (!details.title.trim()) return 'Give it a name.';
  if (details.audience === 'SUBSCRIBERS_ONLY' && details.tierIds.length === 0)
    return 'Choose which membership unlocks this.';
  return null;
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className='block text-sm font-medium text-stage-text'>
      {label}
      {children}
      {hint && <span className='mt-1.5 block font-normal text-stage-muted'>{hint}</span>}
    </label>
  );
}

const AUDIENCES: Array<{ value: Audience; label: string; note: string }> = [
  { value: 'PUBLIC', label: 'Everyone', note: 'Free, on your page and in the feed' },
  { value: 'SUBSCRIBERS_ONLY', label: 'Members', note: 'Fans who pay you every month' },
  { value: 'PRIVATE', label: 'Only me', note: 'Hidden, until you sell it in a drop' },
];

export function ContentFields({
  id,
  details,
  tiers,
  onChange,
}: {
  /** Keeps the radio groups of several forms on one page apart. */
  id: string;
  details: ContentDetails;
  tiers: TierOption[];
  onChange: (changes: Partial<ContentDetails>) => void;
}) {
  return (
    <>
      <Field label='Name'>
        <input
          required
          maxLength={200}
          value={details.title}
          onChange={event => onChange({ title: event.target.value })}
          className={fieldClass}
        />
      </Field>

      <fieldset>
        <legend className='text-sm font-medium text-stage-text'>Who can open it</legend>
        <div className='mt-1.5 grid gap-3 sm:grid-cols-3'>
          {AUDIENCES.map(option => (
            <label
              key={option.value}
              className='flex cursor-pointer gap-3 rounded-control border border-stage-line-strong p-3 text-sm has-[:checked]:border-stage-pulse has-[:checked]:bg-stage-pulse/[0.06]'
            >
              <input
                type='radio'
                name={`audience-${id}`}
                value={option.value}
                checked={details.audience === option.value}
                onChange={() =>
                  onChange({
                    audience: option.value,
                    // With one membership there is nothing to choose.
                    ...(option.value === 'SUBSCRIBERS_ONLY' && tiers.length === 1
                      ? { tierIds: [tiers[0].id] }
                      : {}),
                  })
                }
                className='mt-0.5 h-4 w-4 accent-stage-pulse'
              />
              <span>
                <span className='block font-semibold text-stage-text'>{option.label}</span>
                <span className='mt-0.5 block text-stage-muted'>{option.note}</span>
              </span>
            </label>
          ))}
        </div>
        {details.audience === 'SUBSCRIBERS_ONLY' && tiers.length === 0 && (
          <p className='mt-3 text-sm text-stage-muted'>
            You have no membership yet.{' '}
            <Link href='/dashboard/artist/tiers' className='text-stage-pulse underline'>
              Set one up first
            </Link>
            .
          </p>
        )}
        {details.audience === 'SUBSCRIBERS_ONLY' && tiers.length > 1 && (
          <div className='mt-3 flex flex-wrap gap-4'>
            {tiers.map(tier => (
              <label key={tier.id} className='flex min-h-11 items-center gap-2 text-sm text-stage-text'>
                <input
                  type='checkbox'
                  checked={details.tierIds.includes(tier.id)}
                  onChange={event =>
                    onChange({
                      tierIds: event.target.checked
                        ? [...details.tierIds, tier.id]
                        : details.tierIds.filter(tierId => tierId !== tier.id),
                    })
                  }
                  className='h-4 w-4 accent-stage-pulse'
                />
                {tier.name}
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <Field label='About it'>
        <textarea
          rows={3}
          value={details.description}
          onChange={event => onChange({ description: event.target.value })}
          className={fieldClass}
        />
      </Field>
      <Field label='Tags' hint='Separate them with commas.'>
        <input
          value={details.tags}
          onChange={event => onChange({ tags: event.target.value })}
          className={fieldClass}
        />
      </Field>
    </>
  );
}
