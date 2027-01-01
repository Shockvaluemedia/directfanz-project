import type { ReactNode } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { Eyebrow } from './primitives';

const SECTIONS = [
  { href: '/admin/dashboard', label: 'Overview' },
  { href: '/admin/moderation', label: 'Reports' },
  { href: '/admin/payments', label: 'Payments' },
  { href: '/admin/rights', label: 'Rights' },
  { href: '/admin/content', label: 'Content' },
  { href: '/admin/users', label: 'People' },
  { href: '/admin/companies', label: 'Companies' },
  { href: '/admin/analytics', label: 'Analytics' },
  { href: '/admin/monitoring', label: 'System' },
] as const;

export type AdminSection = (typeof SECTIONS)[number]['href'];

/** The frame of an admin page: the links between them and a title. */
export function AdminPage({
  current,
  title,
  children,
}: {
  current: AdminSection;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-6xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <nav aria-label='Admin' className='flex flex-wrap gap-2'>
          {SECTIONS.map(section => (
            <ChoiceLink
              key={section.href}
              href={section.href}
              current={section.href === current ? 'page' : undefined}
            >
              {section.label}
            </ChoiceLink>
          ))}
        </nav>
        <header className='mt-10'>
          <Eyebrow>Admin</Eyebrow>
          <h1 className='stage-display mt-2 text-[clamp(2rem,5vw,3.25rem)] text-stage-text'>
            {title}
          </h1>
        </header>
        {children}
      </div>
    </div>
  );
}

/** One of a row of links where one is chosen: a section, a filter or a period. */
export function ChoiceLink({
  href,
  current,
  children,
}: {
  href: string;
  current?: 'page' | 'true';
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={current}
      className={clsx(
        'inline-flex min-h-11 items-center rounded-control border px-4 text-sm transition-colors',
        current
          ? 'border-stage-pulse bg-stage-pulse/10 text-stage-text'
          : 'border-stage-line text-stage-muted hover:border-stage-line-strong hover:text-stage-text'
      )}
    >
      {children}
    </Link>
  );
}

/** One number with what it counts, linked to where an admin acts on it. */
export function Figure({
  label,
  value,
  note,
  href,
}: {
  label: string;
  value: string;
  note?: string;
  href?: string;
}) {
  const body = (
    <>
      <span className='block text-sm text-stage-muted'>{label}</span>
      <span className='mt-2 block text-3xl font-semibold tabular-nums text-stage-text'>
        {value}
      </span>
      {note && <span className='mt-1 block text-sm text-stage-subtle'>{note}</span>}
    </>
  );
  const box = 'block rounded-media border border-stage-line bg-stage-surface p-5';
  return href ? (
    <Link href={href} className={clsx(box, 'transition-colors hover:border-stage-line-strong')}>
      {body}
    </Link>
  ) : (
    <div className={box}>{body}</div>
  );
}
