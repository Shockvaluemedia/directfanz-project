import Link from 'next/link';
import type { ReactNode } from 'react';
import clsx from 'clsx';
import { ArrowUpRight, FileText, ImageIcon, Music, Video } from 'lucide-react';
import type { FanLibrary, LibraryDrop, LibraryItem, LibraryTicket } from '@/lib/fan-library';
import { Artwork, Eyebrow, primaryButton, secondaryButton, StagePill } from './primitives';
import { LocalTime } from './time';

const ITEM_KINDS: Record<string, { icon: typeof Music; action: string }> = {
  AUDIO: { icon: Music, action: 'Listen' },
  VIDEO: { icon: Video, action: 'Watch' },
  IMAGE: { icon: ImageIcon, action: 'View' },
};
const OTHER_KIND = { icon: FileText, action: 'Open' };

/** The songs, films and files in something the fan owns, each one a link that opens it. */
export function OwnedItems({ items, className }: { items: LibraryItem[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <ul className={clsx('divide-y divide-stage-line border-y border-stage-line', className)}>
      {items.map(item => {
        const { icon: Icon, action } = ITEM_KINDS[item.type] ?? OTHER_KIND;
        return (
          <li key={item.id}>
            <Link
              href={`/content/${item.id}`}
              className='group flex min-h-11 items-center gap-3 py-2 text-sm text-stage-text'
            >
              <Icon aria-hidden className='h-4 w-4 shrink-0 text-stage-subtle' />
              <span className='min-w-0 flex-1 truncate'>{item.title}</span>
              <span className='font-semibold text-stage-pulse group-hover:underline'>{action}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Who the fan bought it from, and so who owes them a refund. */
function SoldBy({ name }: { name: string }) {
  if (!name) return null;
  return <p className='mt-1 text-sm text-stage-muted'>Sold by {name}</p>;
}

function OwnedDrop({ drop }: { drop: LibraryDrop }) {
  return (
    <article className='flex h-full flex-col rounded-media border border-stage-line bg-stage-surface p-5'>
      <div className='flex items-center gap-4'>
        <div className='h-20 w-20 shrink-0 overflow-hidden rounded-control'>
          <Artwork src={drop.artwork} name={drop.title} rounded='rounded-none' />
        </div>
        <div className='min-w-0'>
          <p className='truncate text-sm text-stage-subtle'>{drop.artistName}</p>
          <h3 className='text-lg font-semibold leading-snug text-stage-text'>
            <Link href={`/drops/${drop.dropId}`} className='hover:underline'>
              {drop.title}
            </Link>
          </h3>
          <SoldBy name={drop.soldBy} />
        </div>
      </div>
      {drop.items.length > 0 ? (
        <OwnedItems items={drop.items} className='mt-5' />
      ) : (
        <p className='mt-5 text-sm text-stage-muted'>
          There is nothing to open in this drop right now.
        </p>
      )}
    </article>
  );
}

function ticketTime(ticket: LibraryTicket) {
  if (ticket.live) return 'Happening now';
  if (!ticket.startsAt) return 'Date to be announced';
  if (!ticket.timeZone) return <LocalTime iso={ticket.startsAt} />;
  return new Date(ticket.startsAt).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: ticket.timeZone,
    timeZoneName: 'short',
  });
}

function Ticket({ ticket }: { ticket: LibraryTicket }) {
  return (
    <Link
      href={ticket.href}
      className='group flex items-center justify-between gap-4 rounded-media border border-stage-line bg-stage-surface p-5 transition-colors duration-300 ease-stage hover:border-stage-line-strong'
    >
      <div className='min-w-0'>
        <div className='flex flex-wrap items-center gap-2'>
          <p className='text-sm text-stage-subtle'>{ticket.artistName}</p>
          {ticket.live && (
            <StagePill tone='live' live>
              Live
            </StagePill>
          )}
        </div>
        <h3 className='mt-0.5 text-lg font-semibold text-stage-text'>{ticket.title}</h3>
        <p className='mt-1 text-sm text-stage-muted'>
          {ticketTime(ticket)}
          {ticket.place && <span className='block'>{ticket.place}</span>}
        </p>
        <SoldBy name={ticket.soldBy} />
      </div>
      <ArrowUpRight
        aria-hidden
        className='h-5 w-5 shrink-0 text-stage-subtle group-hover:text-stage-pulse'
      />
    </Link>
  );
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <section className='mt-14'>
      <div className='mb-5 flex items-baseline justify-between gap-4'>
        <h2 className='text-2xl font-bold tracking-tight text-stage-text'>{title}</h2>
        {action && (
          <Link
            href={action.href}
            className='text-sm font-semibold text-stage-pulse underline-offset-4 hover:underline'
          >
            {action.label}
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

export interface LibraryLink {
  href: string;
  label: string;
}

export interface LibraryViewProps {
  name: string;
  library: FanLibrary;
  links: LibraryLink[];
  /** What happened at checkout, when the fan has just come back from paying. */
  notice: { ready: boolean; text: string } | null;
}

/** A fan's home: what they own, where they have a seat, and who they support. */
export function LibraryView({ name, library, links, notice }: LibraryViewProps) {
  const { drops, tickets, memberships } = library;
  const empty = drops.length === 0 && tickets.length === 0 && memberships.length === 0;

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-6xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <nav aria-label='Your account' className='flex flex-wrap gap-2'>
          {links.map(link => (
            <Link
              key={link.href}
              href={link.href}
              className='inline-flex min-h-11 items-center rounded-control border border-stage-line px-4 text-sm font-medium text-stage-muted transition-colors hover:border-stage-line-strong hover:text-stage-text'
            >
              {link.label}
            </Link>
          ))}
        </nav>

        <Eyebrow className='mt-10'>{name}</Eyebrow>
        <h1 className='mt-2 text-4xl font-bold tracking-tight text-stage-text sm:text-5xl'>
          Your library
        </h1>

        {notice && (
          <p
            role='status'
            className={clsx(
              'mt-8 rounded-media border p-5 text-stage-text',
              notice.ready
                ? 'border-stage-pulse/30 bg-stage-pulse/[0.06]'
                : 'border-stage-ember/30 bg-stage-ember/[0.06]'
            )}
          >
            {notice.text}
          </p>
        )}

        {empty && (
          <div className='mt-10 rounded-media border border-stage-line bg-stage-surface p-8'>
            <p className='text-lg font-semibold text-stage-text'>Nothing here yet</p>
            <p className='mt-2 max-w-xl text-stage-muted'>
              Drops you buy, tickets you hold and artists you support all show up here.
            </p>
            <div className='mt-6 flex flex-wrap gap-3'>
              <Link href='/community' className={primaryButton}>
                See what is out now
              </Link>
              <Link href='/discover' className={secondaryButton}>
                Find artists
              </Link>
            </div>
          </div>
        )}

        {tickets.length > 0 && (
          <Section title='Your tickets'>
            <ul className='grid gap-4 md:grid-cols-2'>
              {tickets.map(ticket => (
                <li key={ticket.purchaseId}>
                  <Ticket ticket={ticket} />
                </li>
              ))}
            </ul>
          </Section>
        )}

        {drops.length > 0 && (
          <Section title='Your drops'>
            <ul className='grid gap-5 md:grid-cols-2'>
              {drops.map(drop => (
                <li key={drop.purchaseId}>
                  <OwnedDrop drop={drop} />
                </li>
              ))}
            </ul>
          </Section>
        )}

        {memberships.length > 0 && (
          <Section
            title='Your memberships'
            action={{ href: '/dashboard/fan/subscriptions', label: 'Manage' }}
          >
            <ul className='grid gap-4 md:grid-cols-2'>
              {memberships.map(membership => (
                <li key={membership.id}>
                  <Link
                    href={`/membership/${membership.artistId}`}
                    className='flex items-center gap-4 rounded-media border border-stage-line bg-stage-surface p-5 transition-colors duration-300 ease-stage hover:border-stage-line-strong'
                  >
                    <div className='h-14 w-14 shrink-0 overflow-hidden rounded-full'>
                      <Artwork
                        src={membership.avatar}
                        name={membership.artistName}
                        rounded='rounded-none'
                      />
                    </div>
                    <div className='min-w-0'>
                      <h3 className='truncate font-semibold text-stage-text'>
                        {membership.artistName}
                      </h3>
                      <p className='text-sm text-stage-muted'>
                        {membership.tierName}, paid until <LocalTime iso={membership.paidUntil} />
                      </p>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          </Section>
        )}
      </div>
    </div>
  );
}
