'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { TierOption } from '@/lib/artist-content';
import type { ManagedParty, PartyAccess } from '@/lib/artist-parties';
import { Field, fromLocalInput, readError, toLocalInput } from './content-fields';
import { formatMoney, primaryButton, StagePill, fieldClass, smallButton } from './primitives';
import { LocalTime } from './time';

/** Where an artist schedules a listening party, changes it, and opens it to go live. */

const ACCESS: Array<{ value: PartyAccess; label: string; note: string }> = [
  { value: 'EVERYONE', label: 'Everyone', note: 'Free, listed for all fans' },
  { value: 'MEMBERS', label: 'Members', note: 'Fans with your membership' },
  { value: 'TICKET', label: 'Ticket holders', note: 'Fans pay once to get in' },
];

async function call(url: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok)
    throw new Error(await readError(response, 'That did not save. Please try again.'));
  return response.json();
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'That did not save. Please try again.';

function PartyForm({
  party,
  tiers,
  onDone,
}: {
  party: ManagedParty | null;
  tiers: TierOption[];
  onDone: (message: string | null) => void;
}) {
  const [title, setTitle] = useState(party?.title ?? '');
  const [description, setDescription] = useState(party?.description ?? '');
  const [startsAt, setStartsAt] = useState(toLocalInput(party?.scheduledAt ?? null));
  const [access, setAccess] = useState<PartyAccess>(party?.access ?? 'EVERYONE');
  const [price, setPrice] = useState(party?.price ? String(party.price) : '');
  const [tierIds, setTierIds] = useState<string[]>(party?.tierIds ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (access === 'MEMBERS' && tierIds.length === 0) {
      setError('Choose which membership gets in.');
      return;
    }
    setSaving(true);
    setError(null);
    const scheduledAt = fromLocalInput(startsAt);
    const body = {
      title: title.trim(),
      description,
      ...(scheduledAt ? { scheduledAt } : party ? { scheduledAt: null } : {}),
      isPublic: access !== 'MEMBERS',
      requiresPayment: access === 'TICKET',
      ...(access === 'TICKET' ? { paymentAmount: Number(price) } : {}),
      tierIds: access === 'EVERYONE' ? [] : tierIds,
    };
    try {
      if (party) await call(`/api/livestream/${party.id}`, 'PUT', body);
      else await call('/api/livestream', 'POST', body);
      onDone(party ? 'Changes saved.' : `${body.title} is scheduled.`);
    } catch (err) {
      setError(messageOf(err));
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={save}
      aria-label={party ? `Edit ${party.title}` : 'New party'}
      className='space-y-6 rounded-media border border-stage-line bg-stage-surface p-5 sm:p-6'
    >
      <Field label='Name'>
        <input
          required
          maxLength={200}
          value={title}
          onChange={event => setTitle(event.target.value)}
          className={fieldClass}
        />
      </Field>
      <Field label='Starts' hint='Your local time. Leave empty if you have not picked a date.'>
        <input
          type='datetime-local'
          value={startsAt}
          onChange={event => setStartsAt(event.target.value)}
          className={fieldClass}
        />
      </Field>

      <fieldset>
        <legend className='text-sm font-medium text-stage-text'>Who gets in</legend>
        <div className='mt-1.5 grid gap-3 sm:grid-cols-3'>
          {ACCESS.map(option => (
            <label
              key={option.value}
              className='flex cursor-pointer gap-3 rounded-control border border-stage-line-strong p-3 text-sm has-[:checked]:border-stage-pulse has-[:checked]:bg-stage-pulse/[0.06]'
            >
              <input
                type='radio'
                name={`access-${party?.id ?? 'new'}`}
                value={option.value}
                checked={access === option.value}
                onChange={() => {
                  setAccess(option.value);
                  setTierIds(option.value === 'MEMBERS' && tiers.length === 1 ? [tiers[0].id] : []);
                }}
                className='mt-0.5 h-4 w-4 accent-stage-pulse'
              />
              <span>
                <span className='block font-semibold text-stage-text'>{option.label}</span>
                <span className='mt-0.5 block text-stage-muted'>{option.note}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {access === 'TICKET' && (
        <Field label='Ticket price (USD)'>
          <input
            type='number'
            required
            min={0.5}
            max={1000}
            step='0.01'
            value={price}
            onChange={event => setPrice(event.target.value)}
            className={fieldClass}
          />
        </Field>
      )}
      {access === 'MEMBERS' && tiers.length === 0 && (
        <p className='text-sm text-stage-muted'>
          You have no membership yet.{' '}
          <Link href='/dashboard/artist/tiers' className='text-stage-pulse underline'>
            Set one up first
          </Link>
          .
        </p>
      )}
      {access !== 'EVERYONE' && tiers.length > 0 && (
        <fieldset>
          <legend className='text-sm font-medium text-stage-text'>
            {access === 'TICKET' ? 'Members who get in free' : 'Memberships that get in'}
          </legend>
          <div className='mt-1 flex flex-wrap gap-x-6'>
            {tiers.map(tier => (
              <label
                key={tier.id}
                className='flex min-h-11 items-center gap-2 text-sm text-stage-text'
              >
                <input
                  type='checkbox'
                  checked={tierIds.includes(tier.id)}
                  onChange={event =>
                    setTierIds(current =>
                      event.target.checked
                        ? [...current, tier.id]
                        : current.filter(id => id !== tier.id)
                    )
                  }
                  className='h-4 w-4 accent-stage-pulse'
                />
                {tier.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <Field label='About it'>
        <textarea
          rows={3}
          maxLength={1000}
          value={description}
          onChange={event => setDescription(event.target.value)}
          className={fieldClass}
        />
      </Field>

      {error && (
        <p role='alert' className='text-sm text-stage-ember'>
          {error}
        </p>
      )}
      <div className='flex flex-wrap gap-3'>
        <button type='submit' disabled={saving} className={primaryButton}>
          {party ? 'Save changes' : 'Schedule it'}
        </button>
        <button type='button' onClick={() => onDone(null)} className={smallButton}>
          Cancel
        </button>
      </div>
    </form>
  );
}

const STATUS: Record<ManagedParty['status'], string> = {
  SCHEDULED: 'Scheduled',
  LIVE: 'Live',
  ENDED: 'Over',
  CANCELLED: 'Canceled',
};

function describe(party: ManagedParty): string {
  const parts = [
    party.access === 'TICKET'
      ? `${formatMoney(party.price ?? 0)} ticket, ${party.ticketsSold} sold`
      : party.access === 'MEMBERS'
        ? 'Members only'
        : 'Free for everyone',
  ];
  if (party.status !== 'SCHEDULED')
    parts.push(`${party.viewers} ${party.viewers === 1 ? 'viewer' : 'viewers'}`);
  return parts.join(', ');
}

export function PartyManager({ parties, tiers }: { parties: ManagedParty[]; tiers: TierOption[] }) {
  const router = useRouter();
  /** The party being edited, 'new' for a new one. */
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const done = (message: string | null) => {
    setOpen(null);
    setNotice(message);
    setError(null);
    if (message) router.refresh();
  };

  // A live party is ended, for when its broadcast page was closed first. One with
  // tickets is canceled, so its fans can still see what happened.
  const stop = async (party: ManagedParty) => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const url = `/api/livestream/${party.id}`;
      if (party.status === 'LIVE') {
        await call(url, 'PUT', { status: 'ENDED' });
        done(`${party.title} is over.`);
      } else if (party.hasHeldTickets) {
        await call(url, 'PUT', { status: 'CANCELLED' });
        done(`${party.title} is canceled.`);
      } else {
        await call(url, 'DELETE');
        done(`${party.title} is deleted.`);
      }
    } catch (err) {
      setError(messageOf(err));
    }
    setAsking(null);
    setBusy(false);
  };

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-4xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <Link href='/dashboard/artist' className='text-sm text-stage-muted hover:text-stage-text'>
          Back to dashboard
        </Link>
        <div className='mt-4 flex flex-wrap items-end justify-between gap-4'>
          <div>
            <h1 className='text-4xl font-bold tracking-tight text-stage-text sm:text-5xl'>
              Listening parties
            </h1>
            <p className='mt-3 max-w-xl text-stage-muted'>
              Play new music live and talk with your fans while they listen.
            </p>
          </div>
          {open !== 'new' && (
            <button type='button' onClick={() => setOpen('new')} className={primaryButton}>
              New party
            </button>
          )}
        </div>

        {notice && (
          <p role='status' className='mt-6 text-stage-pulse'>
            {notice}
          </p>
        )}
        {error && (
          <p role='alert' className='mt-6 text-stage-ember'>
            {error}
          </p>
        )}

        {open === 'new' && (
          <div className='mt-8'>
            <PartyForm party={null} tiers={tiers} onDone={done} />
          </div>
        )}

        {parties.length === 0 && open !== 'new' && (
          <p className='mt-10 text-stage-muted'>You have not scheduled a party yet.</p>
        )}

        <ul className='mt-10 space-y-5'>
          {parties.map(party => {
            if (open === party.id)
              return (
                <li key={party.id}>
                  <PartyForm party={party} tiers={tiers} onDone={done} />
                </li>
              );
            const upcoming = party.status === 'SCHEDULED';
            const live = party.status === 'LIVE';
            const cancels = party.hasHeldTickets;
            return (
              <li
                key={party.id}
                className='rounded-media border border-stage-line bg-stage-surface p-5 sm:p-6'
              >
                <div className='flex flex-wrap items-start justify-between gap-3'>
                  <h2 className='min-w-0 break-words text-lg font-semibold text-stage-text'>
                    {party.title}
                  </h2>
                  <StagePill
                    tone={party.status === 'LIVE' ? 'live' : upcoming ? 'pulse' : 'neutral'}
                    live={party.status === 'LIVE'}
                  >
                    {STATUS[party.status]}
                  </StagePill>
                </div>
                <p className='mt-2 text-sm text-stage-muted'>
                  {party.scheduledAt ? <LocalTime iso={party.scheduledAt} /> : 'No date yet'}
                </p>
                <p className='mt-1 text-sm text-stage-muted'>{describe(party)}</p>
                {party.status === 'CANCELLED' && cancels && (
                  <p className='mt-3 text-sm text-stage-ember'>
                    Paid tickets are being refunded. This goes away once Stripe confirms them all.
                  </p>
                )}

                {asking === party.id ? (
                  <div className='mt-5'>
                    <p className='text-sm text-stage-text'>
                      {live
                        ? 'End this party? Stop your broadcast first if it is still running.'
                        : cancels
                          ? 'Cancel this party? Everyone with a paid ticket gets a full refund from your Stripe balance. This cannot be undone.'
                          : "Delete this party? It can't be brought back."}
                    </p>
                    <div className='mt-3 flex flex-wrap gap-3'>
                      <button
                        type='button'
                        disabled={busy}
                        onClick={() => void stop(party)}
                        className='inline-flex min-h-11 items-center rounded-control border border-stage-ember/50 px-4 text-sm font-semibold text-stage-ember disabled:opacity-50'
                      >
                        {live ? 'End the party' : cancels ? 'Cancel the party' : 'Delete it'}
                      </button>
                      <button type='button' onClick={() => setAsking(null)} className={smallButton}>
                        Keep it
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className='mt-5 flex flex-wrap gap-3'>
                    {(upcoming || party.status === 'LIVE') && (
                      // A full page load: only that page may use the camera and microphone.
                      <a
                        href={`/dashboard/artist/livestreams/${party.id}/broadcast`}
                        className={primaryButton}
                      >
                        {upcoming ? 'Go live' : 'Open the broadcast'}
                      </a>
                    )}
                    <Link
                      href={
                        party.access === 'TICKET' ? `/parties/${party.id}` : `/stream/${party.id}`
                      }
                      className={smallButton}
                    >
                      See its page
                    </Link>
                    {upcoming && (
                      <button
                        type='button'
                        onClick={() => setOpen(party.id)}
                        className={smallButton}
                      >
                        Edit
                      </button>
                    )}
                    {(upcoming || live || !cancels) && (
                      <button
                        type='button'
                        onClick={() => setAsking(party.id)}
                        className={smallButton}
                      >
                        {live ? 'End party' : cancels ? 'Cancel party' : 'Delete'}
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
