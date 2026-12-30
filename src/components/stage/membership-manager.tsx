'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ManagedMembership } from '@/lib/membership';
import { Field, readError } from './content-fields';
import { formatMoney, primaryButton, StagePill, fieldClass, smallButton } from './primitives';

/** Where an artist sets up the one membership they sell, changes it, or turns it off. */

const FAILED = 'That did not save. Please try again.';

async function call(url: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(await readError(response, FAILED));
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : FAILED);

function MembershipForm({
  membership,
  onDone,
}: {
  membership: ManagedMembership | null;
  onDone: (message: string | null) => void;
}) {
  const [name, setName] = useState(membership?.name ?? '');
  const [price, setPrice] = useState(membership ? String(membership.price) : '3');
  const [description, setDescription] = useState(membership?.description ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    const body = {
      name: name.trim(),
      description: description.trim(),
      minimumPrice: Number(price),
    };
    try {
      if (membership) await call(`/api/artist/tiers/${membership.id}`, 'PUT', body);
      else await call('/api/artist/tiers', 'POST', body);
      onDone(membership ? 'Changes saved.' : `${body.name} is open. Fans can join now.`);
    } catch (err) {
      setError(messageOf(err));
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={save}
      aria-label={membership ? `Edit ${membership.name}` : 'New membership'}
      className='space-y-6 rounded-media border border-stage-line bg-stage-surface p-5 sm:p-6'
    >
      <Field label='Name'>
        <input
          required
          maxLength={100}
          value={name}
          onChange={event => setName(event.target.value)}
          className={fieldClass}
        />
      </Field>
      <Field
        label='Price a month (USD)'
        hint={
          membership && membership.members > 0
            ? 'New members pay this. You can raise it by up to half at a time while you have members.'
            : 'Most artists start around $3.'
        }
      >
        <input
          type='number'
          required
          min={1}
          max={1000}
          step='0.01'
          value={price}
          onChange={event => setPrice(event.target.value)}
          className={fieldClass}
        />
      </Field>
      <Field label='What members get' hint='Fans see this next to the price.'>
        <textarea
          required
          rows={3}
          maxLength={500}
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
          {membership ? 'Save changes' : 'Open membership'}
        </button>
        <button type='button' onClick={() => onDone(null)} className={smallButton}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function MembershipManager({
  artistId,
  memberships,
}: {
  artistId: string;
  memberships: ManagedMembership[];
}) {
  const router = useRouter();
  /** The membership being edited, 'new' for a new one. */
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const onOffer = memberships.some(membership => membership.isActive);

  const done = (message: string | null) => {
    setOpen(null);
    setNotice(message);
    setError(null);
    if (message) router.refresh();
  };

  const change = async (work: () => Promise<void>, message: string) => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      await work();
      done(message);
    } catch (err) {
      setError(messageOf(err));
    }
    setBusy(false);
  };

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-3xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <Link href='/dashboard/artist' className='text-sm text-stage-muted hover:text-stage-text'>
          Back to dashboard
        </Link>
        <div className='mt-4 flex flex-wrap items-end justify-between gap-4'>
          <div>
            <h1 className='text-4xl font-bold tracking-tight text-stage-text sm:text-5xl'>
              Membership
            </h1>
            <p className='mt-3 max-w-xl text-stage-muted'>
              One monthly price. Members hear drops early, pay your member price and open what you
              share only with them.
            </p>
          </div>
          {onOffer ? (
            <Link href={`/membership/${artistId}`} className={smallButton}>
              See it as a fan
            </Link>
          ) : (
            open !== 'new' && (
              <button type='button' onClick={() => setOpen('new')} className={primaryButton}>
                Set up a membership
              </button>
            )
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
            <MembershipForm membership={null} onDone={done} />
          </div>
        )}
        {memberships.length === 0 && open !== 'new' && (
          <p className='mt-10 text-stage-muted'>You are not selling a membership yet.</p>
        )}

        <ul className='mt-10 space-y-5'>
          {memberships.map(membership => {
            const url = `/api/artist/tiers/${membership.id}`;
            if (open === membership.id)
              return (
                <li key={membership.id}>
                  <MembershipForm membership={membership} onDone={done} />
                </li>
              );
            return (
              <li
                key={membership.id}
                className='rounded-media border border-stage-line bg-stage-surface p-5 sm:p-6'
              >
                <div className='flex flex-wrap items-start justify-between gap-3'>
                  <h2 className='min-w-0 break-words text-lg font-semibold text-stage-text'>
                    {membership.name}
                  </h2>
                  <StagePill tone={membership.isActive ? 'pulse' : 'neutral'}>
                    {membership.isActive ? 'Open' : 'Off'}
                  </StagePill>
                </div>
                <p className='mt-1 text-stage-text'>
                  {formatMoney(membership.price)} a month, {membership.members}{' '}
                  {membership.members === 1 ? 'member' : 'members'}
                </p>
                <p className='mt-2 whitespace-pre-line break-words text-stage-muted'>
                  {membership.description}
                </p>
                <div className='mt-5 flex flex-wrap gap-3'>
                  <button
                    type='button'
                    onClick={() => {
                      setNotice(null);
                      setError(null);
                      setOpen(membership.id);
                    }}
                    className={smallButton}
                  >
                    Edit
                  </button>
                  {membership.isActive && membership.members === 0 && (
                    <button
                      type='button'
                      disabled={busy}
                      onClick={() =>
                        change(
                          () => call(url, 'PUT', { isActive: false }),
                          `${membership.name} is off. Nobody can join it now.`
                        )
                      }
                      className={smallButton}
                    >
                      Turn off
                    </button>
                  )}
                  {!membership.isActive && !onOffer && (
                    <button
                      type='button'
                      disabled={busy}
                      onClick={() =>
                        change(
                          () => call(url, 'PUT', { isActive: true }),
                          `${membership.name} is open again.`
                        )
                      }
                      className={smallButton}
                    >
                      Turn on
                    </button>
                  )}
                  {!membership.isActive && membership.removable && (
                    <button
                      type='button'
                      disabled={busy}
                      onClick={() =>
                        change(() => call(url, 'DELETE'), `${membership.name} is deleted.`)
                      }
                      className={smallButton}
                    >
                      Delete
                    </button>
                  )}
                </div>
                {membership.isActive && membership.members > 0 && (
                  <p className='mt-4 text-sm text-stage-subtle'>
                    You can turn this off once nobody is a member.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
