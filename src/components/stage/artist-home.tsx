import Link from 'next/link';
import type { ArtistOverview } from '@/lib/artist-overview';
import { Figure } from './admin';
import { Eyebrow, formatMoney, primaryButton, secondaryButton } from './primitives';
import { LocalTime } from './time';

const TODO: Record<ArtistOverview['todo'][number], { href: string; title: string; why: string }> = {
  content: {
    href: '/dashboard/artist/upload',
    title: 'Upload your first song, video or photo',
    why: 'Your page is empty until you do.',
  },
  tier: {
    href: '/dashboard/artist/tiers',
    title: 'Set up a membership',
    why: 'Fans can support you every month in return for members-only work.',
  },
  drop: {
    href: '/dashboard/artist/drops',
    title: 'Put something on sale',
    why: 'A drop sells a single, an EP or a bundle once, at your price.',
  },
  payouts: {
    href: '/dashboard/artist/payouts',
    title: 'Set up payouts',
    why: 'Fans can’t pay you until Stripe knows where to send the money.',
  },
};

export interface ArtistTool {
  href: string;
  label: string;
  note: string;
}

export interface ArtistHomeProps {
  artistId: string;
  name: string;
  overview: ArtistOverview;
  tools: ArtistTool[];
}

/** An artist's home: real numbers, what just happened and every tool they have. */
export function ArtistHome({ artistId, name, overview, tools }: ArtistHomeProps) {
  const { activity, todo } = overview;
  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-6xl px-4 pb-20 pt-10 sm:px-6 lg:px-8'>
        <div className='flex flex-wrap items-end justify-between gap-6'>
          <div>
            <Eyebrow>Artist dashboard</Eyebrow>
            <h1 className='mt-2 text-4xl font-bold tracking-tight text-stage-text sm:text-5xl'>
              {name}
            </h1>
          </div>
          <div className='flex flex-wrap gap-3'>
            <Link href='/dashboard/artist/upload' className={primaryButton}>
              Upload
            </Link>
            <Link href={`/artist/${artistId}`} className={secondaryButton}>
              See my page
            </Link>
          </div>
        </div>

        <section aria-label='Your numbers' className='mt-10'>
          <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-4'>
            <Figure
              label='Members'
              value={String(overview.members)}
              note={`${overview.newMembers} joined in the last 30 days`}
              href='/dashboard/artist/analytics'
            />
            <Figure
              label='Sales, last 30 days'
              value={formatMoney(overview.sales)}
              note={`${formatMoney(overview.previousSales)} in the 30 days before, fees not taken off`}
              href='/dashboard/artist/reports'
            />
            <Figure
              label='Songs, videos and photos'
              value={String(overview.contentCount)}
              note={`${overview.views} ${overview.views === 1 ? 'view' : 'views'} in the last 30 days`}
              href='/dashboard/artist/content'
            />
            <Figure
              label='Unread messages'
              value={String(overview.unreadMessages)}
              href='/messages'
            />
          </div>
        </section>

        {todo.length > 0 && (
          <section className='mt-14'>
            <h2 className='text-2xl font-bold tracking-tight text-stage-text'>Next steps</h2>
            <ul className='mt-5 divide-y divide-stage-line border-y border-stage-line'>
              {todo.map(step => (
                <li key={step}>
                  <Link href={TODO[step].href} className='group block py-4'>
                    <span className='font-semibold text-stage-text group-hover:underline'>
                      {TODO[step].title}
                    </span>
                    <span className='mt-1 block text-sm text-stage-muted'>{TODO[step].why}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className='mt-14 grid gap-14 lg:grid-cols-[3fr_2fr]'>
          <section>
            <h2 className='text-2xl font-bold tracking-tight text-stage-text'>Your tools</h2>
            <ul className='mt-5 grid gap-x-8 sm:grid-cols-2'>
              {tools.map(tool => (
                <li key={tool.href} className='border-t border-stage-line'>
                  <Link href={tool.href} className='group block py-4'>
                    <span className='font-semibold text-stage-text group-hover:text-stage-pulse'>
                      {tool.label}
                    </span>
                    <span className='mt-1 block text-sm text-stage-muted'>{tool.note}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className='text-2xl font-bold tracking-tight text-stage-text'>Latest from fans</h2>
            {activity.length === 0 ? (
              <p className='mt-5 text-stage-muted'>
                Nothing in the last 30 days. New members, sales and comments show up here.
              </p>
            ) : (
              <ul className='mt-5 divide-y divide-stage-line border-y border-stage-line'>
                {activity.map(item => (
                  <li key={item.id} className='py-3 text-sm'>
                    {item.href ? (
                      <Link href={item.href} className='text-stage-text hover:underline'>
                        {item.text}
                      </Link>
                    ) : (
                      <span className='text-stage-text'>{item.text}</span>
                    )}
                    <LocalTime iso={item.at} className='mt-1 block text-stage-subtle' />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
