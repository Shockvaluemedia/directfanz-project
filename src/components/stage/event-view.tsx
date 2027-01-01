import Link from 'next/link';
import { ArrowLeft, Check, MapPin, Ticket } from 'lucide-react';
import { TicketBuyPanel } from './checkout';
import { Artwork, Eyebrow, formatMoney, StagePill } from './primitives';
import { Countdown } from './time';
import type { StageViewer } from './types';

export interface StageEvent {
  id: string;
  title: string;
  description: string | null;
  venueName: string;
  address: string | null;
  city: string;
  startsAt: string;
  timezone: string;
  ticketPrice: number;
  salesStartAt: string | null;
  presaleStartsAt: string | null;
  status: string;
  availability: 'unavailable' | 'not_started' | 'presale' | 'on_sale' | 'sold_out' | 'ended';
  ticketsLeft: number | null;
}

export interface EventViewProps {
  event: StageEvent;
  artistName: string;
  artistAvatar: string | null;
  viewer: StageViewer & { isMember: boolean };
  /** Codes of the fan's paid tickets (each shown at the door, used once). */
  ticketCodes: string[];
}

/** The show's date and time in the venue's own time zone. */
export function venueTime(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
    timeZoneName: 'short',
  });
}

function TicketArea({ event, artistName, viewer, ticketCodes }: Omit<EventViewProps, 'artistAvatar'>) {
  // A canceled show comes first, also for ticket holders: their codes no
  // longer get anyone in.
  if (event.status === 'CANCELED') {
    return (
      <div className='space-y-2'>
        <p className='font-semibold text-stage-text'>This show was canceled.</p>
        {ticketCodes.length > 0 && (
          <p className='text-sm text-stage-muted'>
            Your ticket is being refunded in full to the card you paid with. Your bank can take 5 to
            10 days to show it.
          </p>
        )}
      </div>
    );
  }
  if (ticketCodes.length > 0) {
    const several = ticketCodes.length > 1;
    return (
      <div className='space-y-3'>
        <p className='flex items-center gap-2 font-semibold text-stage-pulse'>
          <Check aria-hidden className='h-5 w-5' />{' '}
          {several ? `You have ${ticketCodes.length} tickets` : 'You have a ticket'}
        </p>
        <p className='text-sm text-stage-muted'>
          {several ? 'Each code gets one person in at the door:' : 'Show this code at the door:'}
        </p>
        {ticketCodes.map(code => (
          <p
            key={code}
            className='break-all rounded-control border border-stage-line-strong bg-stage-ink px-4 py-3 font-mono text-sm text-stage-text'
          >
            {code}
          </p>
        ))}
      </div>
    );
  }

  const closed: Record<string, string> = {
    unavailable: 'This show is not on sale.',
    ended: 'Ticket sales have closed.',
    sold_out: 'Sold out.',
  };
  if (closed[event.availability]) {
    return <p className='font-semibold text-stage-text'>{closed[event.availability]}</p>;
  }

  if (event.availability === 'not_started' || (event.availability === 'presale' && !viewer.isMember)) {
    const presaleNow = event.availability === 'presale';
    return (
      <div className='space-y-2'>
        <p className='font-semibold text-stage-text'>
          {presaleNow ? 'Members presale is on now' : 'Tickets are not on sale yet'}
        </p>
        {!presaleNow && event.presaleStartsAt && (
          <p className='text-sm text-stage-muted'>
            Members get in from {venueTime(event.presaleStartsAt, event.timezone)}.
          </p>
        )}
        {event.salesStartAt && (
          <p className='text-sm text-stage-muted'>
            General sale opens {venueTime(event.salesStartAt, event.timezone)}.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className='space-y-3'>
      {event.ticketsLeft !== null && event.ticketsLeft <= 25 && (
        <p className='text-sm text-stage-ember'>{event.ticketsLeft} tickets left</p>
      )}
      <TicketBuyPanel
        streamId={event.id}
        itemType='EVENT_TICKET'
        artistName={artistName}
        price={event.ticketPrice}
        viewer={viewer}
      />
    </div>
  );
}

/** An in-person show: where, when, and the ticket (or the fan's door code). */
export function EventView({ event, artistName, artistAvatar, viewer, ticketCodes }: EventViewProps) {
  return (
    <div className='stage min-h-screen'>
      <section className='stage-grain relative isolate overflow-hidden border-b border-stage-line'>
        <div className='absolute inset-0 -z-10'>
          <Artwork
            src={artistAvatar}
            name={artistName}
            rounded='rounded-none'
            className='scale-105 blur-sm motion-reduce:transform-none'
          />
          <div className='absolute inset-0 bg-stage-ink/80' />
        </div>

        <div className='mx-auto max-w-7xl px-4 pb-14 pt-8 sm:px-6 lg:px-8 lg:pb-20'>
          <Link
            href='/community'
            className='inline-flex min-h-11 items-center gap-2 text-sm text-stage-muted hover:text-stage-text'
          >
            <ArrowLeft aria-hidden className='h-4 w-4' /> Community
          </Link>

          <div className='mt-10 grid gap-12 lg:grid-cols-[1.3fr_1fr] lg:items-end'>
            <div className='stage-rise'>
              <div className='flex flex-wrap items-center gap-3'>
                <StagePill tone='ember'>Live show</StagePill>
                <StagePill>{formatMoney(event.ticketPrice)} ticket</StagePill>
              </div>
              <Eyebrow className='mt-6'>{artistName} presents</Eyebrow>
              <h1 className='stage-display mt-3 text-[clamp(3rem,8vw,6.5rem)] text-stage-text'>
                {event.title}
              </h1>
              <p className='mt-6 text-lg text-stage-muted'>{venueTime(event.startsAt, event.timezone)}</p>
              <p className='mt-2 flex items-center gap-2 text-stage-muted'>
                <MapPin aria-hidden className='h-4 w-4' />
                {event.venueName}
                {event.address ? `, ${event.address}` : ''}, {event.city}
              </p>
              {/* Only for a show still ahead: a past show keeps its date above, not a countdown. */}
              {event.status !== 'CANCELED' && event.availability !== 'ended' && (
                <Countdown to={event.startsAt} label='Doors in' size='lg' doneText='Doors are open' className='mt-10' />
              )}
            </div>

            <div className='rounded-media border border-stage-line bg-stage-ink/75 p-6 backdrop-blur-md'>
              <p className='mb-4 flex items-center gap-2 text-sm text-stage-subtle'>
                <Ticket aria-hidden className='h-4 w-4' /> One ticket per fan account
              </p>
              <TicketArea event={event} artistName={artistName} viewer={viewer} ticketCodes={ticketCodes} />
            </div>
          </div>
        </div>
      </section>

      {event.description && (
        <section className='mx-auto max-w-3xl px-4 py-16 sm:px-6 lg:px-8'>
          <Eyebrow>About the show</Eyebrow>
          <p className='mt-6 whitespace-pre-line leading-relaxed text-stage-muted'>{event.description}</p>
        </section>
      )}
    </div>
  );
}
