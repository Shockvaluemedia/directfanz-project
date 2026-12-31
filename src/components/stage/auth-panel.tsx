import type { ReactNode } from 'react';

export const authLabelClass = 'block text-sm font-medium text-stage-text';
export const authLinkClass = 'font-semibold text-stage-pulse hover:underline';

/** One small panel on the stage: sign-in, password reset and sign-in errors. */
export function AuthPanel({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className='stage min-h-screen'>
      <div className='stage-spotlight min-h-screen px-4 pb-28 pt-12 sm:px-6 lg:pt-24'>
        <div className='mx-auto max-w-md'>
          <h1 className='text-4xl font-bold tracking-tight text-stage-text'>{title}</h1>
          {intro && <p className='mt-3 text-stage-muted'>{intro}</p>}
          {children && (
            <div className='mt-8 space-y-5 rounded-media border border-stage-line bg-stage-surface p-5 sm:p-8'>
              {children}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function AuthAlert({ children }: { children: ReactNode }) {
  return (
    <p
      role='alert'
      className='rounded-control border border-stage-line-strong bg-stage-raised p-3 text-sm text-stage-text'
    >
      {children}
    </p>
  );
}
