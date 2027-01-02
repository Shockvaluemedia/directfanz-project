'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import {
  callCompanyApi,
  fieldClass,
  InviteLink,
  panelClass,
  ROLE_LABELS,
  type Role,
} from './company-shared';
import type { PayoutState } from '@/lib/payout-account';
import { PayoutSetup } from './payout-setup';
import { Eyebrow, primaryButton, secondaryButton, StagePill } from './primitives';

export interface CompanyPlace {
  id: string;
  companyId: string;
  companyName: string;
  role: Role;
}

export interface CompanyDetails {
  roster: {
    personId: string;
    name: string;
    members: number;
    itemsSold: number;
    itemSalesCents: number;
    membershipCents: number;
  }[];
  /** What the company sold itself. Null for a company that can't be a seller. */
  ownSales: {
    itemsSold: number;
    grossCents: number;
    refundsCents: number;
    platformFeeCents: number;
  } | null;
  /** Where the company's own sales are paid. Null for anyone who can't set it up. */
  payouts: PayoutState | null;
  payoutLinkExpired: boolean;
  people: { id: string; email: string; role: Role; pending: boolean }[];
  /** Roles this person may invite, which are also the ones they may remove. */
  manages: Role[];
}

const money = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

/** A button that asks once more before it acts. */
function ConfirmButton({
  label,
  question,
  confirm,
  disabled,
  onConfirm,
}: {
  label: string;
  question: string;
  confirm: string;
  disabled: boolean;
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button
        type='button'
        className={secondaryButton}
        disabled={disabled}
        onClick={() => setAsking(true)}
      >
        {label}
      </button>
    );
  }
  return (
    <span className='flex flex-wrap items-center gap-2'>
      <span className='text-sm text-stage-muted'>{question}</span>
      <button
        type='button'
        autoFocus
        className={secondaryButton}
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirm}
      </button>
      <button type='button' className={secondaryButton} onClick={() => setAsking(false)}>
        Keep
      </button>
    </span>
  );
}

export function CompanyView({
  places,
  current,
  details,
}: {
  places: CompanyPlace[];
  /** The company whose roster is open, when the person is on its staff. */
  current: CompanyPlace | null;
  details: CompanyDetails | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('ARTIST');
  const [invite, setInvite] = useState<{ email: string; code: string } | null>(null);
  const staffPlaces = places.filter(place => place.role !== 'ARTIST');

  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError((reason as Error).message);
    }
    setBusy(false);
    router.refresh();
  };

  const remove = (id: string) =>
    act(async () => {
      await callCompanyApi(`/api/companies/people/${id}`, 'DELETE');
      setInvite(null);
    });

  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!current) return;
    act(async () => {
      setInvite(
        await callCompanyApi<{ email: string; code: string }>(
          `/api/companies/${current.companyId}/people`,
          'POST',
          { email, role }
        )
      );
      setEmail('');
    });
  };

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-6xl space-y-8 px-4 py-12 sm:px-6 lg:px-8 lg:py-16'>
        <div>
          <Eyebrow>Company</Eyebrow>
          <h1 className='stage-display mt-4 text-[clamp(2rem,5vw,3.5rem)] text-stage-text'>
            {current?.companyName ?? 'Your companies'}
          </h1>
          {staffPlaces.length > 1 && (
            <nav aria-label='Your companies' className='mt-6 flex flex-wrap gap-2'>
              {staffPlaces.map(place => (
                <Link
                  key={place.id}
                  href={`/company?id=${place.companyId}`}
                  aria-current={place.id === current?.id ? 'page' : undefined}
                  className={clsx(
                    secondaryButton,
                    place.id === current?.id && 'border-stage-pulse'
                  )}
                >
                  {place.companyName}
                </Link>
              ))}
            </nav>
          )}
        </div>

        {error && (
          <p
            role='alert'
            className='rounded-control border border-stage-ember/50 p-4 text-sm text-stage-ember'
          >
            {error}
          </p>
        )}

        {details && (
          <>
            {details.ownSales && (
              <section className={panelClass}>
                <h2 className='text-xl font-semibold text-stage-text'>
                  Sold by {current?.companyName}
                </h2>
                <p className='mt-2 text-sm text-stage-muted'>
                  Releases your artists chose to have the company sell. All-time, before card fees,
                  costs and any split with artists.
                </p>
                <dl className='mt-6 grid grid-cols-2 gap-4 border-t border-stage-line pt-5 sm:grid-cols-5'>
                  {[
                    ['Items sold', details.ownSales.itemsSold],
                    ['Sales', money(details.ownSales.grossCents)],
                    ['Refunds', money(details.ownSales.refundsCents)],
                    ['DirectFanz fee', money(details.ownSales.platformFeeCents)],
                    [
                      'Left after these',
                      money(
                        details.ownSales.grossCents -
                          details.ownSales.refundsCents -
                          details.ownSales.platformFeeCents
                      ),
                    ],
                  ].map(([label, value]) => (
                    <div key={label}>
                      <dt className='text-xs text-stage-subtle'>{label}</dt>
                      <dd className='mt-1 font-mono text-stage-text'>{value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}

            {details.payouts && current && (
              <section className={panelClass}>
                <h2 className='text-xl font-semibold text-stage-text'>Company payouts</h2>
                <p className='mb-5 mt-2 text-sm text-stage-muted'>
                  Where the money goes for what {current.companyName} sells itself. Your
                  artists&apos; own sales go to their own accounts.
                </p>
                <PayoutSetup
                  state={details.payouts}
                  startUrl={`/api/companies/${current.companyId}/payouts`}
                  linkExpired={details.payoutLinkExpired}
                />
              </section>
            )}

            <section className={panelClass}>
              <h2 className='text-xl font-semibold text-stage-text'>Artist roster</h2>
              <p className='mt-2 text-sm text-stage-muted'>
                All-time sales, without fully refunded items, before DirectFanz&apos;s share and
                card fees.{details.ownSales && ' Includes what the company sold for them.'}
              </p>
              {details.roster.length === 0 ? (
                <p className='mt-6 text-stage-muted'>
                  No artists yet. An artist appears here once they accept your invite.
                </p>
              ) : (
                <ul className='mt-6 divide-y divide-stage-line border-t border-stage-line'>
                  {details.roster.map(artist => (
                    <li
                      key={artist.personId}
                      className='grid gap-4 py-5 lg:grid-cols-[1.5fr_3fr] lg:items-center'
                    >
                      <p className='break-words text-lg font-semibold text-stage-text'>
                        {artist.name}
                      </p>
                      <dl className='grid grid-cols-2 gap-4 sm:grid-cols-4'>
                        {[
                          ['Members', artist.members],
                          ['Memberships', money(artist.membershipCents)],
                          ['Items sold', artist.itemsSold],
                          ['Item sales', money(artist.itemSalesCents)],
                        ].map(([label, value]) => (
                          <div key={label}>
                            <dt className='text-xs text-stage-subtle'>{label}</dt>
                            <dd className='mt-1 font-mono text-stage-text'>{value}</dd>
                          </div>
                        ))}
                      </dl>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className={panelClass}>
              <h2 className='text-xl font-semibold text-stage-text'>People and invites</h2>
              {details.manages.length > 0 && (
                <form onSubmit={send} className='mt-5 flex flex-wrap items-end gap-3'>
                  <label className='min-w-0 flex-1 basis-60 text-sm text-stage-muted'>
                    Email
                    <input
                      type='email'
                      required
                      value={email}
                      onChange={event => setEmail(event.target.value)}
                      className={clsx(fieldClass, 'mt-2')}
                    />
                  </label>
                  {details.manages.length > 1 && (
                    <label className='text-sm text-stage-muted'>
                      Role
                      <select
                        value={role}
                        onChange={event => setRole(event.target.value as Role)}
                        className={clsx(fieldClass, 'mt-2')}
                      >
                        {details.manages.map(option => (
                          <option key={option} value={option}>
                            {ROLE_LABELS[option]}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <button type='submit' className={primaryButton} disabled={busy}>
                    {details.manages.length > 1 ? 'Invite' : 'Invite artist'}
                  </button>
                </form>
              )}
              {invite && <InviteLink key={invite.code} {...invite} />}
              <ul className='mt-6 divide-y divide-stage-line border-t border-stage-line'>
                {details.people.map(person => (
                  <li
                    key={person.id}
                    className='flex flex-wrap items-center justify-between gap-x-4 gap-y-3 py-4'
                  >
                    <div>
                      <p className='break-all font-medium text-stage-text'>{person.email}</p>
                      <p className='mt-1 text-sm text-stage-muted'>{ROLE_LABELS[person.role]}</p>
                    </div>
                    <div className='flex flex-wrap items-center gap-3'>
                      {person.pending && <StagePill>Invited</StagePill>}
                      {person.id !== current?.id && details.manages.includes(person.role) && (
                        <ConfirmButton
                          label={person.pending ? 'Cancel invite' : 'Remove'}
                          question={
                            person.pending ? 'The link will stop working.' : 'Remove them now?'
                          }
                          confirm={person.pending ? 'Cancel it' : 'Remove'}
                          disabled={busy}
                          onConfirm={() => remove(person.id)}
                        />
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}

        {places.length === 0 ? (
          <p className={clsx(panelClass, 'text-stage-muted')}>
            You aren&apos;t part of a company. If a label or manager sent you an invite link, open
            it while signed in with the email they used.
          </p>
        ) : (
          <section className={panelClass}>
            <h2 className='text-xl font-semibold text-stage-text'>Your places</h2>
            <ul className='mt-4 divide-y divide-stage-line'>
              {places.map(place => (
                <li
                  key={place.id}
                  className='flex flex-wrap items-center justify-between gap-x-4 gap-y-3 py-4'
                >
                  <div>
                    <p className='font-medium text-stage-text'>{place.companyName}</p>
                    <p className='mt-1 text-sm text-stage-muted'>{ROLE_LABELS[place.role]}</p>
                  </div>
                  <ConfirmButton
                    label='Leave'
                    question={
                      place.role === 'ARTIST'
                        ? 'Its staff stop seeing your sales.'
                        : 'You lose access to its roster.'
                    }
                    confirm='Leave now'
                    disabled={busy}
                    onConfirm={() => remove(place.id)}
                  />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
