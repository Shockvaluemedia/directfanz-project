'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { VENUE_TIME_ZONES, venueLocalToInstant } from '@/lib/venue-time';
import { primaryButton } from '@/components/stage/primitives';

// The artist's in-person shows: create, publish or cancel, see the door list,
// and check tickets in. Parked with the "events" feature until it launches.

interface ArtistEvent {
  id: string;
  title: string;
  venueName: string;
  city: string;
  startsAt: string;
  timezone: string;
  ticketPrice: number;
  status: 'DRAFT' | 'PUBLISHED' | 'CANCELED';
  availability: string;
  capacity: number | null;
  soldCount: number;
  reservedCount: number;
}

interface Attendee {
  ticketId: string;
  fanName: string | null;
  paidAt: string | null;
  checkedInAt: string | null;
}

const emptyForm = {
  title: '',
  venueName: '',
  address: '',
  city: '',
  startsAt: '',
  timezone: '',
  ticketPrice: '',
  capacity: '',
  description: '',
};

const inputClass =
  'mt-1 w-full rounded-control border border-stage-line-strong bg-stage-ink px-3 py-2 text-sm text-stage-text placeholder:text-stage-subtle focus:border-stage-pulse focus:outline-none [color-scheme:dark]';

function showTime(iso: string, timeZone: string) {
  return new Date(iso).toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  });
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof body.error === 'string' ? body.error : 'Request failed');
  return body.data as T;
}

function DoorPanel({ event }: { event: ArtistEvent }) {
  const [attendees, setAttendees] = useState<Attendee[] | null>(null);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const data = await api<{ attendees: Attendee[] }>(`/api/artist/events/${event.id}`);
    setAttendees(data.attendees);
  }, [event.id]);

  useEffect(() => {
    load().catch(err => setMessage(err.message));
  }, [load]);

  const checkIn = async (ticketCode: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await api<{ status: string; fanName: string | null }>(
        `/api/artist/events/${event.id}/checkin`,
        { method: 'POST', body: JSON.stringify({ code: ticketCode.trim() }) }
      );
      setMessage(
        result.status === 'checked_in'
          ? `Checked in ${result.fanName ?? 'fan'}.`
          : `Already checked in: ${result.fanName ?? 'fan'}.`
      );
      setCode('');
      await load();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Check-in failed');
    } finally {
      setBusy(false);
    }
  };

  const inCount = attendees?.filter(a => a.checkedInAt).length ?? 0;

  return (
    <div className='mt-4 rounded-control border border-stage-line bg-stage-ink p-4'>
      <form
        className='flex flex-col gap-2 sm:flex-row'
        onSubmit={e => {
          e.preventDefault();
          if (code.trim()) void checkIn(code);
        }}
      >
        <label className='sr-only' htmlFor={`code-${event.id}`}>
          Ticket code
        </label>
        <input
          id={`code-${event.id}`}
          value={code}
          onChange={e => setCode(e.target.value)}
          placeholder='Ticket code from the fan'
          className={`${inputClass} mt-0 font-mono`}
        />
        <button
          type='submit'
          disabled={busy || !code.trim()}
          className={primaryButton}
        >
          Check in
        </button>
      </form>
      {message && (
        <p role='status' className='mt-2 text-sm text-stage-text'>
          {message}
        </p>
      )}
      {attendees && (
        <>
          <p className='mt-4 text-sm text-stage-muted'>
            {inCount} of {attendees.length} ticket holders checked in
          </p>
          <ul className='mt-2 divide-y divide-stage-line text-sm'>
            {attendees.map(a => (
              <li key={a.ticketId} className='flex items-center justify-between py-2'>
                <span>{a.fanName ?? 'Fan'}</span>
                {a.checkedInAt ? (
                  <span className='font-mono text-xs uppercase tracking-[0.14em] text-stage-pulse'>In</span>
                ) : (
                  <button
                    type='button'
                    disabled={busy}
                    onClick={() => void checkIn(a.ticketId)}
                    className='text-stage-pulse underline underline-offset-4 disabled:opacity-50'
                  >
                    Check in
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export default function ArtistEventsPage() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const [events, setEvents] = useState<ArtistEvent[] | null>(null);
  const [form, setForm] = useState(emptyForm);
  // Default the venue zone to the artist's own, and offer it if it isn't listed.
  const [browserZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  const listed = VENUE_TIME_ZONES.some(zone => zone.value === browserZone);
  const defaultZone = browserZone || 'America/Chicago';
  const zoneOptions = listed
    ? VENUE_TIME_ZONES
    : [{ value: browserZone, label: `${browserZone} (your time zone)` }, ...VENUE_TIME_ZONES];
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [openDoor, setOpenDoor] = useState<string | null>(null);

  useEffect(() => {
    if (status === 'loading') return;
    if (!session) router.push('/auth/signin');
    else if (session.user.role !== 'ARTIST') router.push('/dashboard/fan');
  }, [session, status, router]);

  const load = useCallback(async () => {
    try {
      setEvents(await api<ArtistEvent[]>('/api/artist/events'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your shows');
    }
  }, []);

  useEffect(() => {
    if (session?.user?.role === 'ARTIST') void load();
  }, [session, load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const venueZone = form.timezone || defaultZone;
    const startsAt = venueLocalToInstant(form.startsAt, venueZone);
    if (!startsAt) {
      setError(
        form.startsAt
          ? "That time doesn't exist at the venue (the clocks spring forward that night). Pick another time."
          : 'Enter the date and time of the show'
      );
      return;
    }
    setSaving(true);
    try {
      await api('/api/artist/events', {
        method: 'POST',
        body: JSON.stringify({
          title: form.title,
          venueName: form.venueName,
          address: form.address || null,
          city: form.city,
          // The date and time are the venue's clock, in the venue's zone.
          startsAt: startsAt.toISOString(),
          timezone: venueZone,
          ticketPrice: Number(form.ticketPrice),
          capacity: form.capacity ? Number(form.capacity) : null,
          description: form.description || null,
        }),
      });
      setForm(emptyForm);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the show');
    } finally {
      setSaving(false);
    }
  };

  const setStatus = async (id: string, next: 'PUBLISHED' | 'CANCELED') => {
    setError(null);
    try {
      await api(`/api/artist/events/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: next }),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update the show');
    }
  };

  if (status === 'loading' || !session || session.user.role !== 'ARTIST') return null;

  return (
    <div className='min-h-screen bg-stage-ink p-4 text-stage-text sm:p-6 lg:p-8'>
      <div className='mx-auto max-w-4xl space-y-8'>
        <div>
          <Link href='/dashboard/artist' className='text-sm text-stage-muted hover:text-stage-text'>
            Back to dashboard
          </Link>
          <h1 className='stage-display mt-2 text-[clamp(2.25rem,5vw,3.5rem)] text-stage-text'>Live shows</h1>
          <p className='mt-1 text-stage-muted'>
            Sell tickets to in-person shows and check fans in at the door.
          </p>
        </div>

        {error && (
          <p role='alert' className='rounded-control border border-stage-ember/40 bg-stage-ember/10 p-3 text-sm text-stage-ember'>
            {error}
          </p>
        )}

        <section className='rounded-media border border-stage-line bg-stage-surface p-6'>
          <h2 className='text-lg font-semibold text-stage-text'>New show</h2>
          <form onSubmit={create} className='mt-4 grid gap-4 sm:grid-cols-2'>
            {(
              [
                ['title', 'Show name', 'text', true],
                ['venueName', 'Venue', 'text', true],
                ['address', 'Address (optional)', 'text', false],
                ['city', 'City', 'text', true],
                ['startsAt', "Date and time (venue's local time)", 'datetime-local', true],
                ['ticketPrice', 'Ticket price (USD)', 'number', true],
                ['capacity', 'Capacity (optional)', 'number', false],
              ] as const
            ).map(([key, label, type, required]) => (
              <label key={key} className='text-sm text-stage-muted'>
                {label}
                <input
                  type={type}
                  required={required}
                  min={type === 'number' ? (key === 'ticketPrice' ? 0.5 : 1) : undefined}
                  step={key === 'ticketPrice' ? '0.01' : undefined}
                  value={form[key]}
                  onChange={e => setForm({ ...form, [key]: e.target.value })}
                  className={inputClass}
                />
              </label>
            ))}
            <label className='text-sm text-stage-muted'>
              Venue time zone
              <select
                value={form.timezone || defaultZone}
                onChange={e => setForm({ ...form, timezone: e.target.value })}
                className={inputClass}
              >
                {zoneOptions.map(zone => (
                  <option key={zone.value} value={zone.value}>
                    {zone.label}
                  </option>
                ))}
              </select>
            </label>
            <label className='text-sm text-stage-muted sm:col-span-2'>
              About the show (optional)
              <textarea
                value={form.description}
                onChange={e => setForm({ ...form, description: e.target.value })}
                rows={3}
                className={inputClass}
              />
            </label>
            <div className='sm:col-span-2'>
              <button
                type='submit'
                disabled={saving}
                className={primaryButton}
              >
                {saving ? 'Saving...' : 'Save as draft'}
              </button>
            </div>
          </form>
        </section>

        <section className='space-y-4'>
          <h2 className='text-lg font-semibold text-stage-text'>Your shows</h2>
          {events === null && !error && <p className='text-sm text-stage-muted'>Loading...</p>}
          {events?.length === 0 && <p className='text-sm text-stage-muted'>No shows yet.</p>}
          {events?.map(ev => (
            <article key={ev.id} className='rounded-media border border-stage-line bg-stage-surface p-6'>
              <div className='flex flex-wrap items-start justify-between gap-4'>
                <div>
                  <h3 className='font-semibold text-stage-text'>{ev.title}</h3>
                  <p className='text-sm text-stage-muted'>
                    {showTime(ev.startsAt, ev.timezone)} · {ev.venueName}, {ev.city}
                  </p>
                  <p className='mt-1 text-sm text-stage-muted'>
                    ${ev.ticketPrice.toFixed(2)} · {ev.soldCount} sold
                    {ev.capacity !== null ? ` of ${ev.capacity}` : ''} · {ev.status.toLowerCase()}
                  </p>
                </div>
                <div className='flex flex-wrap gap-2'>
                  {ev.status === 'DRAFT' && (
                    <button
                      type='button'
                      onClick={() => void setStatus(ev.id, 'PUBLISHED')}
                      className='inline-flex items-center justify-center rounded-control bg-stage-pulse px-3 py-1.5 text-sm font-semibold text-stage-ink transition-colors duration-200 ease-stage hover:bg-stage-pulse-strong disabled:cursor-not-allowed disabled:opacity-50'
                    >
                      Publish
                    </button>
                  )}
                  {ev.status === 'PUBLISHED' && (
                    <>
                      <Link
                        href={`/events/${ev.id}`}
                        className='inline-flex items-center justify-center rounded-control border border-stage-line-strong bg-white/[0.03] px-3 py-1.5 text-sm text-stage-text transition-colors duration-200 ease-stage hover:border-white/30'
                      >
                        View page
                      </Link>
                      <button
                        type='button'
                        onClick={() => setOpenDoor(openDoor === ev.id ? null : ev.id)}
                        className='inline-flex items-center justify-center rounded-control border border-stage-line-strong bg-white/[0.03] px-3 py-1.5 text-sm text-stage-text transition-colors duration-200 ease-stage hover:border-white/30'
                      >
                        {openDoor === ev.id ? 'Close door list' : 'Door list'}
                      </button>
                    </>
                  )}
                  {ev.status !== 'CANCELED' && (
                    <button
                      type='button'
                      onClick={() => {
                        // Canceling can't be undone, so ask first.
                        if (window.confirm(
                            `Cancel "${ev.title}"? Everyone with a paid ticket gets a full refund from your Stripe balance. This cannot be undone.`
                          )) {
                          void setStatus(ev.id, 'CANCELED');
                        }
                      }}
                      className='inline-flex items-center justify-center rounded-control border border-stage-ember/40 px-3 py-1.5 text-sm text-stage-ember transition-colors duration-200 ease-stage hover:bg-stage-ember/10'
                    >
                      Cancel show
                    </button>
                  )}
                </div>
              </div>
              {ev.status === 'CANCELED' && ev.soldCount > 0 && (
                <p className='mt-3 text-sm text-stage-ember'>
                  Refunding tickets: {ev.soldCount} left. This goes away once Stripe confirms them
                  all.
                </p>
              )}
              {openDoor === ev.id && <DoorPanel event={ev} />}
            </article>
          ))}
        </section>
      </div>
    </div>
  );
}
