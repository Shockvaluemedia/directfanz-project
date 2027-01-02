import type { ReactNode } from 'react';
import { SUPPORT_EMAIL } from '@/lib/contact';
import { Eyebrow } from './primitives';

const link = 'text-stage-text underline underline-offset-4 hover:text-stage-pulse';

/** A long page of plain sections: the terms and the privacy policy. */
export function LegalPage({
  title,
  updated,
  intro,
  children,
}: {
  title: string;
  /** The day the words last changed. Update it by hand with every change. */
  updated: string;
  intro: string;
  children: ReactNode;
}) {
  return (
    <div className='stage min-h-screen'>
      <article className='mx-auto max-w-3xl px-4 py-16 sm:px-6 lg:py-24'>
        <Eyebrow>Last updated {updated}</Eyebrow>
        <h1 className='stage-display mt-5 text-[clamp(2.25rem,6vw,4rem)] text-stage-text'>
          {title}
        </h1>
        <p className='mt-6 text-lg leading-relaxed text-stage-muted'>{intro}</p>
        <div className='mt-12 divide-y divide-stage-line border-t border-stage-line'>
          {children}
        </div>
      </article>
    </div>
  );
}

export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className='space-y-4 py-8 leading-relaxed text-stage-muted [&_li]:ml-5 [&_li]:list-disc [&_strong]:font-semibold [&_strong]:text-stage-text [&_ul]:space-y-2'>
      <h2 className='text-xl font-semibold text-stage-text'>{title}</h2>
      {children}
    </section>
  );
}

export function SupportEmail() {
  return (
    <a href={`mailto:${SUPPORT_EMAIL}`} className={link}>
      {SUPPORT_EMAIL}
    </a>
  );
}

export { link as legalLink };
