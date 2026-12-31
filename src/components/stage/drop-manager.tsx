'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ManagedDrop, SellableItem } from '@/lib/artist-drops';
import { Field, fromLocalInput, toLocalInput } from './content-fields';
import {
  AVAILABILITY,
  formatMoney,
  primaryButton,
  secondaryButton,
  StagePill,
  fieldClass,
  smallButton,
} from './primitives';
import { LocalTime } from './time';

/** Where an artist makes a drop, edits it, and puts it on or takes it off sale. */

type DropStatus = ManagedDrop['status'];

async function send(url: string, method: 'POST' | 'PATCH', body: unknown): Promise<void> {
  const response = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (response.ok) return;
  const result = await response.json().catch(() => ({}));
  throw new Error(
    result.details?.[0]?.message ?? result.error ?? 'That did not save. Please try again.'
  );
}

function DropForm({
  drop,
  sellable,
  onDone,
}: {
  drop: ManagedDrop | null;
  sellable: SellableItem[];
  onDone: (message: string | null) => void;
}) {
  const [form, setForm] = useState({
    title: drop?.title ?? '',
    description: drop?.description ?? '',
    priceType: drop?.priceType ?? 'FIXED',
    price: drop ? String(drop.price) : '',
    startsAt: toLocalInput(drop?.startsAt ?? null),
    presaleStartsAt: toLocalInput(drop?.presaleStartsAt ?? null),
    endsAt: toLocalInput(drop?.endsAt ?? null),
    quantityLimit: drop?.quantityLimit ? String(drop.quantityLimit) : '',
    memberDiscountPercent: drop?.memberDiscountPercent ? String(drop.memberDiscountPercent) : '',
  });
  const [chosen, setChosen] = useState<string[]>(drop?.items.map(item => item.id) ?? []);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = drop?.locked ?? false;
  // Something already in the drop can have been made free or taken down since.
  // It stays listed so the artist can take it out.
  const unsellable = locked
    ? []
    : (drop?.items ?? []).filter(item => !sellable.some(option => option.id === item.id));
  const unsellableIds = unsellable.map(item => item.id);
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm(current => ({ ...current, [key]: event.target.value }));

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const publish =
      ((event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value ===
      'publish';
    if (chosen.length === 0) {
      setError('Choose at least one thing to sell.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const startsAt = fromLocalInput(form.startsAt);
      const body = {
        title: form.title,
        description: form.description || null,
        ...(startsAt ? { startsAt } : drop ? {} : { startsAt: new Date().toISOString() }),
        presaleStartsAt: fromLocalInput(form.presaleStartsAt),
        endsAt: fromLocalInput(form.endsAt),
        quantityLimit: form.quantityLimit ? Number(form.quantityLimit) : null,
        // The price and the content are fixed once someone has bought it.
        ...(locked
          ? {}
          : {
              priceType: form.priceType,
              price: Number(form.price),
              memberDiscountPercent: form.memberDiscountPercent
                ? Number(form.memberDiscountPercent)
                : null,
              contentIds: chosen,
            }),
        ...(publish ? { status: 'PUBLISHED' } : {}),
      };
      if (drop) await send(`/api/artist/drops/${drop.id}`, 'PATCH', body);
      else await send('/api/artist/drops', 'POST', body);
      onDone(
        publish ? `${form.title} is published.` : drop ? 'Changes saved.' : 'Saved as a draft.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not save. Please try again.');
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={save}
      aria-label={drop ? `Edit ${drop.title}` : 'New drop'}
      className='space-y-6 rounded-media border border-stage-line bg-stage-surface p-5 sm:p-6'
    >
      <Field label='Name'>
        <input
          required
          maxLength={200}
          value={form.title}
          onChange={set('title')}
          className={fieldClass}
        />
      </Field>

      <fieldset disabled={locked}>
        <legend className='text-sm font-medium text-stage-text'>What fans get</legend>
        <ul className='mt-1.5 max-h-72 divide-y divide-stage-line overflow-y-auto rounded-control border border-stage-line-strong'>
          {(locked && drop ? drop.items : [...unsellable, ...sellable]).map(item => (
            <li key={item.id}>
              <label className='flex min-h-11 items-center gap-3 px-3 py-2 text-sm text-stage-text'>
                <input
                  type='checkbox'
                  checked={chosen.includes(item.id)}
                  onChange={event =>
                    setChosen(current =>
                      event.target.checked
                        ? [...current, item.id]
                        : current.filter(id => id !== item.id)
                    )
                  }
                  className='h-4 w-4 accent-stage-pulse'
                />
                <span className='min-w-0 flex-1 truncate'>{item.title}</span>
                {unsellableIds.includes(item.id) ? (
                  <span className='text-stage-ember'>free or removed, take it out</span>
                ) : (
                  <span className='text-stage-subtle'>{item.type.toLowerCase()}</span>
                )}
              </label>
            </li>
          ))}
        </ul>
      </fieldset>

      <div className='grid gap-6 sm:grid-cols-2'>
        <Field label='How fans pay'>
          <select
            value={form.priceType}
            onChange={set('priceType')}
            disabled={locked}
            className={fieldClass}
          >
            <option value='FIXED'>One set price</option>
            <option value='PAY_WHAT_YOU_WANT'>Pay what you want</option>
          </select>
        </Field>
        <Field label={form.priceType === 'FIXED' ? 'Price (USD)' : 'Lowest price (USD)'}>
          <input
            type='number'
            required
            min={0.5}
            max={1000}
            step='0.01'
            value={form.price}
            onChange={set('price')}
            disabled={locked}
            className={fieldClass}
          />
        </Field>
      </div>
      {locked && (
        <p className='text-sm text-stage-muted'>
          Fans have already bought this, so its price and content can no longer change.
        </p>
      )}

      <Field label='About this drop'>
        <textarea
          rows={3}
          maxLength={2000}
          value={form.description}
          onChange={set('description')}
          className={fieldClass}
        />
      </Field>

      <details open={Boolean(drop)}>
        <summary className='cursor-pointer text-sm font-semibold text-stage-pulse'>
          Dates, limits and member offers
        </summary>
        <div className='mt-4 grid gap-6 sm:grid-cols-2'>
          <Field label='On sale from' hint='Leave empty to start as soon as you publish.'>
            <input
              type='datetime-local'
              value={form.startsAt}
              onChange={set('startsAt')}
              className={fieldClass}
            />
          </Field>
          <Field label='Off sale after' hint='Leave empty to keep selling.'>
            <input
              type='datetime-local'
              value={form.endsAt}
              onChange={set('endsAt')}
              className={fieldClass}
            />
          </Field>
          <Field label='Copies to sell' hint='Leave empty for no limit.'>
            <input
              type='number'
              min={1}
              step={1}
              value={form.quantityLimit}
              onChange={set('quantityLimit')}
              className={fieldClass}
            />
          </Field>
          <Field label='Member discount (%)' hint='For fans with an active membership.'>
            <input
              type='number'
              min={1}
              max={90}
              step={1}
              value={form.memberDiscountPercent}
              onChange={set('memberDiscountPercent')}
              disabled={locked}
              className={fieldClass}
            />
          </Field>
          <Field label='Members can buy early from' hint='Must be before the date it goes on sale.'>
            <input
              type='datetime-local'
              value={form.presaleStartsAt}
              onChange={set('presaleStartsAt')}
              className={fieldClass}
            />
          </Field>
        </div>
      </details>

      {error && (
        <p role='alert' className='text-sm text-stage-ember'>
          {error}
        </p>
      )}
      <div className='flex flex-wrap gap-3'>
        {drop?.status !== 'PUBLISHED' && (
          <button type='submit' value='publish' disabled={saving} className={primaryButton}>
            Publish
          </button>
        )}
        <button
          type='submit'
          value='save'
          disabled={saving}
          className={drop?.status === 'PUBLISHED' ? primaryButton : secondaryButton}
        >
          {drop ? 'Save changes' : 'Save as draft'}
        </button>
        <button type='button' onClick={() => onDone(null)} className={smallButton}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Puts a Sonic Launchpad release on sale: the artist's recording of it and its price. */
function ReleaseForm({
  drop,
  recordings,
  onDone,
}: {
  drop: ManagedDrop;
  recordings: SellableItem[];
  onDone: (message: string | null) => void;
}) {
  const current = drop.items[0]?.id;
  const [recording, setRecording] = useState(
    recordings.some(item => item.id === current) ? current : ''
  );
  const [price, setPrice] = useState(drop.price > 0 ? String(drop.price) : '');
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const publish = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await send(`/api/artist/drops/${drop.id}`, 'PATCH', {
        status: 'PUBLISHED',
        price: Number(price),
        contentIds: [recording],
        seeRecordingId: drop.recordingId,
      });
      onDone(`${drop.title} is published.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not save. Please try again.');
      setSaving(false);
    }
  };

  if (recordings.length === 0) {
    return (
      <div className='mt-5 space-y-4 border-t border-stage-line pt-5'>
        <p className='text-sm text-stage-muted'>
          Upload the recording first. Choose “Only me” for who can open it, then come back here.
        </p>
        <div className='flex flex-wrap gap-3'>
          <Link href='/dashboard/artist/upload' className={primaryButton}>
            Upload the recording
          </Link>
          <button type='button' onClick={() => onDone(null)} className={smallButton}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={publish}
      aria-label={`Put ${drop.title} on sale`}
      className='mt-5 space-y-6 border-t border-stage-line pt-5'
    >
      <div className='grid gap-6 sm:grid-cols-2'>
        <Field label='Recording' hint='Your audio that is set to “Only me”.'>
          <select
            required
            value={recording}
            onChange={event => {
              setRecording(event.target.value);
              setConfirmed(false);
            }}
            className={fieldClass}
          >
            <option value='' disabled>
              Choose the recording
            </option>
            {recordings.map(item => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label='Price (USD)'
          hint='The price and recording can’t change after the first order.'
        >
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
      </div>
      {recording && (
        <Link
          href={`/content/${recording}`}
          target='_blank'
          className='inline-block text-sm font-semibold text-stage-pulse underline-offset-4 hover:underline'
        >
          Listen to it first
        </Link>
      )}
      <label className='flex min-h-11 items-start gap-3 text-sm text-stage-text'>
        <input
          type='checkbox'
          required
          checked={confirmed}
          onChange={event => setConfirmed(event.target.checked)}
          className='mt-0.5 h-4 w-4 shrink-0 accent-stage-pulse'
        />
        <span>
          This is the same recording as {drop.title} in Sonic Launchpad.
          <span className='mt-1 block break-all text-xs text-stage-subtle'>
            Recording ID: {drop.recordingId}
          </span>
        </span>
      </label>
      {error && (
        <p role='alert' className='text-sm text-stage-ember'>
          {error}
        </p>
      )}
      <div className='flex flex-wrap gap-3'>
        <button type='submit' disabled={saving} className={primaryButton}>
          Put on sale
        </button>
        <button type='button' onClick={() => onDone(null)} className={smallButton}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function statusPill(drop: ManagedDrop) {
  if (drop.status === 'DRAFT') return <StagePill>Draft</StagePill>;
  if (drop.status === 'ARCHIVED') return <StagePill>Off sale</StagePill>;
  if (drop.blocked) return <StagePill tone='ember'>Blocked</StagePill>;
  const { label, tone } = AVAILABILITY[drop.availability];
  return <StagePill tone={tone}>{label}</StagePill>;
}

export function DropManager({
  drops,
  sellable,
  companies = [],
  recordings = [],
}: {
  drops: ManagedDrop[];
  sellable: SellableItem[];
  /** Companies that may sell this artist's releases for them. */
  companies?: { id: string; name: string }[];
  /** Private audio, for putting a release on sale. */
  recordings?: SellableItem[];
}) {
  const router = useRouter();
  /** The drop being edited, 'new' for a new one. */
  const [open, setOpen] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const done = (message: string | null) => {
    setOpen(null);
    setNotice(message);
    setError(null);
    if (message) router.refresh();
  };

  const setStatus = async (drop: ManagedDrop, status: DropStatus) => {
    setBusy(drop.id);
    setNotice(null);
    setError(null);
    try {
      await send(`/api/artist/drops/${drop.id}`, 'PATCH', { status });
      done(status === 'PUBLISHED' ? `${drop.title} is published.` : `${drop.title} is off sale.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not save. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  const setSeller = async (drop: ManagedDrop, companyId: string | null) => {
    setBusy(drop.id);
    setNotice(null);
    setError(null);
    try {
      await send(`/api/artist/drops/${drop.id}`, 'PATCH', { sellerCompanyId: companyId });
      const name = companies.find(company => company.id === companyId)?.name;
      done(
        name ? `${name} now sells ${drop.title} and is paid for it.` : `You now sell ${drop.title}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not save. Please try again.');
    } finally {
      setBusy(null);
    }
  };

  /** Who sells a release: a choice while it is off sale, a fact while it is on sale. */
  const sellerOf = (drop: ManagedDrop) => {
    if (!drop.linkedRelease) return null;
    // A company the artist has left stays listed until they choose someone else.
    const left = drop.soldBy && !companies.some(company => company.id === drop.soldBy?.id);
    if (drop.status === 'PUBLISHED' || (companies.length === 0 && !drop.soldBy)) {
      return (
        drop.soldBy && (
          <p className='mt-3 text-sm text-stage-muted'>
            Sold by {drop.soldBy.name}, which is paid for each sale.
            {left && ' You are no longer on its roster, so fans can’t buy it.'}
          </p>
        )
      );
    }
    return (
      <div className='mt-4 max-w-md'>
        <Field
          label={`Who sells ${drop.title}`}
          hint='The seller is paid for each sale. If a company sells it, the company is paid, not you.'
        >
          <select
            value={drop.soldBy?.id ?? ''}
            disabled={busy === drop.id}
            onChange={event => void setSeller(drop, event.target.value || null)}
            className={fieldClass}
          >
            <option value=''>You</option>
            {drop.soldBy && left && (
              <option value={drop.soldBy.id} disabled>
                {drop.soldBy.name} (you left its roster)
              </option>
            )}
            {companies.map(company => (
              <option key={company.id} value={company.id}>
                {company.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
    );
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
              Your drops
            </h1>
            <p className='mt-3 max-w-xl text-stage-muted'>
              Sell a single, an EP or a bundle once. Fans who buy it keep it.
            </p>
          </div>
          {open !== 'new' && sellable.length > 0 && (
            <button type='button' onClick={() => setOpen('new')} className={primaryButton}>
              New drop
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

        {sellable.length === 0 && (
          <div className='mt-10 rounded-media border border-stage-line bg-stage-surface p-6'>
            <p className='font-semibold text-stage-text'>Upload something to sell first</p>
            <p className='mt-2 text-stage-muted'>
              Keep it private or for members only. Public uploads are free for everyone, so they
              can&apos;t go in a drop.
            </p>
            <Link href='/dashboard/artist/upload' className={`${primaryButton} mt-5`}>
              Upload
            </Link>
          </div>
        )}

        {open === 'new' && (
          <div className='mt-8'>
            <DropForm drop={null} sellable={sellable} onDone={done} />
          </div>
        )}

        <ul className='mt-10 space-y-5'>
          {drops.map(drop =>
            open === drop.id && !drop.linkedRelease ? (
              <li key={drop.id}>
                <DropForm drop={drop} sellable={sellable} onDone={done} />
              </li>
            ) : (
              <li
                key={drop.id}
                className='rounded-media border border-stage-line bg-stage-surface p-5 sm:p-6'
              >
                <div className='flex flex-wrap items-start justify-between gap-3'>
                  <h2 className='text-lg font-semibold text-stage-text'>{drop.title}</h2>
                  {statusPill(drop)}
                </div>
                <p className='mt-2 text-sm text-stage-muted'>
                  {drop.price === 0
                    ? 'No price yet'
                    : drop.priceType === 'FIXED'
                      ? formatMoney(drop.price)
                      : `${formatMoney(drop.price)} or more`}
                  {', '}
                  {drop.soldCount} sold
                  {drop.quantityLimit !== null && ` of ${drop.quantityLimit}`}
                  {', '}
                  {drop.items.length} {drop.items.length === 1 ? 'item' : 'items'}
                </p>
                {drop.availability === 'not_started' && (
                  <p className='mt-1 text-sm text-stage-muted'>
                    Goes on sale <LocalTime iso={drop.startsAt} />
                  </p>
                )}
                {drop.blocked && (
                  <p className='mt-3 text-sm text-stage-ember'>
                    Something in this drop was taken down, so fans can&apos;t buy it.
                  </p>
                )}
                {drop.linkedRelease && drop.status === 'DRAFT' && (
                  <p className='mt-3 text-sm text-stage-muted'>
                    This came from a Sonic Launchpad release. Confirm its recording and set a price
                    to put it on sale. Streetlight must have approved its rights first.
                  </p>
                )}
                {sellerOf(drop)}
                {open === drop.id && (
                  <ReleaseForm drop={drop} recordings={recordings} onDone={done} />
                )}
                <div className='mt-5 flex flex-wrap gap-3'>
                  {drop.status !== 'DRAFT' && (
                    <Link href={`/drops/${drop.id}`} className={smallButton}>
                      See its page
                    </Link>
                  )}
                  {drop.linkedRelease &&
                    !drop.ordered &&
                    drop.status !== 'PUBLISHED' &&
                    open !== drop.id && (
                      <button
                        type='button'
                        onClick={() => setOpen(drop.id)}
                        className={primaryButton}
                      >
                        {drop.status === 'DRAFT' ? 'Get it ready to sell' : 'Put back on sale'}
                      </button>
                    )}
                  {!drop.linkedRelease && (
                    <button type='button' onClick={() => setOpen(drop.id)} className={smallButton}>
                      Edit
                    </button>
                  )}
                  {drop.status !== 'PUBLISHED' &&
                    (!drop.linkedRelease || drop.ordered) &&
                    !drop.blocked && (
                      <button
                        type='button'
                        disabled={busy === drop.id}
                        onClick={() => void setStatus(drop, 'PUBLISHED')}
                        className={smallButton}
                      >
                        {drop.status === 'DRAFT' ? 'Publish' : 'Put back on sale'}
                      </button>
                    )}
                  {drop.status === 'PUBLISHED' && (
                    <button
                      type='button'
                      disabled={busy === drop.id}
                      onClick={() => void setStatus(drop, 'ARCHIVED')}
                      className={smallButton}
                    >
                      Take off sale
                    </button>
                  )}
                </div>
              </li>
            )
          )}
        </ul>
      </div>
    </div>
  );
}
