'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { NotificationPreferences } from '@/lib/notification-types';
import { getPresignedUrl, uploadFileWithProgress } from '@/lib/upload-utils';
import { Artwork, Eyebrow, primaryButton, secondaryButton } from './primitives';

export interface SettingsViewProps {
  email: string;
  role: string;
  /** False for accounts that sign in with another service. */
  hasPassword: boolean;
  /** A request to delete the account is waiting. */
  deletionRequested: boolean;
  /** What has to be settled before that request can go ahead. */
  deletionBlocker: string | null;
  profile: {
    displayName: string;
    bio: string;
    avatar: string | null;
    socialLinks: Record<string, string>;
  };
  emails: NotificationPreferences;
}

const FAILED = 'Something went wrong. Try again.';

const field =
  'mt-2 block w-full rounded-control border border-stage-line-strong bg-stage-ink px-4 py-3 text-stage-text placeholder:text-stage-subtle focus:border-stage-pulse focus:outline-none';
const labelStyle = 'block text-sm text-stage-muted';

const LINKS = [
  ['website', 'Website'],
  ['instagram', 'Instagram'],
  ['youtube', 'YouTube'],
  ['spotify', 'Spotify'],
  ['tiktok', 'TikTok'],
] as const;

/** Calls an API, or throws an Error with words to show. */
async function call(url: string, method: string, body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = json?.details?.[0]?.message;
    const words = [detail, json?.error, json?.error?.message].find(w => typeof w === 'string');
    throw new Error(words ?? FAILED);
  }
  return json;
}

/** Runs one save at a time and keeps what to tell the person about it. */
function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run(task: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(await task());
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : FAILED);
    } finally {
      setBusy(false);
    }
  }

  const notice = error ? (
    <p role='alert' className='text-sm text-stage-ember'>
      {error}
    </p>
  ) : done ? (
    <p role='status' className='text-sm text-stage-muted'>
      {done}
    </p>
  ) : null;

  return { busy, run, notice };
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className='mt-12 border-t border-stage-line pt-8'>
      <h2 className='text-xl font-semibold text-stage-text'>{title}</h2>
      <div className='mt-6'>{children}</div>
    </section>
  );
}

function ProfileForm({
  email,
  role,
  profile,
}: Pick<SettingsViewProps, 'email' | 'role' | 'profile'>) {
  const router = useRouter();
  const { busy, run, notice } = useSave();
  const [values, setValues] = useState(profile);
  const [picture, setPicture] = useState<{ file: File; preview: string } | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      let avatar = values.avatar;
      if (picture) {
        const { data } = await getPresignedUrl({
          fileName: picture.file.name,
          fileType: picture.file.type,
          fileSize: picture.file.size,
          purpose: 'image',
        });
        avatar = await uploadFileWithProgress(picture.file, data);
      }
      await call('/api/auth/profile', 'PUT', {
        displayName: values.displayName.trim(),
        bio: values.bio,
        ...(avatar ? { avatar } : {}),
        socialLinks: Object.fromEntries(
          Object.entries(values.socialLinks)
            .map(([key, url]) => [key, url.trim()])
            .filter(([, url]) => url)
        ),
      });
      setValues(current => ({ ...current, avatar }));
      setPicture(null);
      router.refresh();
      return 'Saved.';
    });
  }

  return (
    <form onSubmit={submit} className='max-w-xl space-y-6'>
      <div className='flex items-center gap-5'>
        <span className='h-20 w-20 shrink-0 overflow-hidden rounded-full border border-stage-line'>
          <Artwork
            src={picture?.preview ?? values.avatar}
            name={values.displayName}
            rounded='rounded-full'
          />
        </span>
        <label className={labelStyle}>
          Picture
          <input
            type='file'
            accept='image/jpeg,image/png,image/webp,image/gif'
            className='mt-2 block text-sm text-stage-muted file:mr-4 file:rounded-control file:border file:border-stage-line-strong file:bg-transparent file:px-4 file:py-2 file:text-stage-text'
            onChange={event => {
              const file = event.target.files?.[0];
              if (!file) return setPicture(null);
              const reader = new FileReader();
              reader.onload = () => setPicture({ file, preview: String(reader.result) });
              reader.readAsDataURL(file);
            }}
          />
        </label>
      </div>
      <label className={labelStyle}>
        Name
        <input
          required
          minLength={2}
          maxLength={100}
          value={values.displayName}
          onChange={event => setValues({ ...values, displayName: event.target.value })}
          className={field}
        />
      </label>
      <label className={labelStyle}>
        About you
        <textarea
          maxLength={500}
          value={values.bio}
          onChange={event => setValues({ ...values, bio: event.target.value })}
          className={`${field} min-h-28`}
        />
      </label>
      {role === 'ARTIST' && (
        <fieldset className='space-y-4'>
          <legend className={labelStyle}>Links on your page</legend>
          {LINKS.map(([key, label]) => (
            <label key={key} className={labelStyle}>
              {label}
              <input
                type='url'
                placeholder='https://'
                value={values.socialLinks[key] ?? ''}
                onChange={event =>
                  setValues({
                    ...values,
                    socialLinks: { ...values.socialLinks, [key]: event.target.value },
                  })
                }
                className={field}
              />
            </label>
          ))}
        </fieldset>
      )}
      <p className='text-sm text-stage-muted'>You sign in as {email}.</p>
      {notice}
      <button type='submit' className={primaryButton} disabled={busy}>
        Save profile
      </button>
    </form>
  );
}

function EmailForm({ role, emails }: Pick<SettingsViewProps, 'role' | 'emails'>) {
  const { busy, run, notice } = useSave();
  const [values, setValues] = useState(emails);
  const choices: [keyof NotificationPreferences, string, string][] = [
    ...(role === 'ARTIST'
      ? ([['comments', 'Comments', 'When someone comments on your content.']] as [
          keyof NotificationPreferences,
          string,
          string,
        ][])
      : []),
    ['newContent', 'New content', 'When an artist you are a member of posts something new.'],
    ['billing', 'Payments', 'Renewals, receipts and failed payments for your memberships.'],
  ];

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      await call('/api/user/notifications/preferences', 'PUT', values);
      return 'Saved.';
    });
  }

  return (
    <form onSubmit={submit} className='max-w-xl space-y-5'>
      {choices.map(([key, label, detail]) => (
        <label key={key} className='flex min-h-11 cursor-pointer items-start gap-4'>
          <input
            type='checkbox'
            checked={values[key]}
            onChange={event => setValues({ ...values, [key]: event.target.checked })}
            className='mt-1 h-5 w-5 shrink-0 accent-stage-pulse'
          />
          <span>
            <span className='block font-semibold text-stage-text'>{label}</span>
            <span className='block text-sm text-stage-muted'>{detail}</span>
          </span>
        </label>
      ))}
      {notice}
      <button type='submit' className={primaryButton} disabled={busy}>
        Save emails
      </button>
    </form>
  );
}

const EMPTY = { currentPassword: '', newPassword: '', confirmPassword: '' };

function PasswordForm() {
  const { busy, run, notice } = useSave();
  const [values, setValues] = useState(EMPTY);

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      await call('/api/auth/change-password', 'POST', values);
      setValues(EMPTY);
      return 'Your password is changed.';
    });
  }

  const input = (key: keyof typeof EMPTY, label: string, autoComplete: string) => (
    <label className={labelStyle}>
      {label}
      <input
        type='password'
        required
        minLength={key === 'currentPassword' ? undefined : 8}
        autoComplete={autoComplete}
        value={values[key]}
        onChange={event => setValues({ ...values, [key]: event.target.value })}
        className={field}
      />
    </label>
  );

  return (
    <form onSubmit={submit} className='max-w-xl space-y-5'>
      {input('currentPassword', 'Current password', 'current-password')}
      {input('newPassword', 'New password (at least 8 characters)', 'new-password')}
      {input('confirmPassword', 'New password again', 'new-password')}
      {notice}
      <button type='submit' className={primaryButton} disabled={busy}>
        Change password
      </button>
    </form>
  );
}

function YourData({
  deletionRequested,
  deletionBlocker,
}: Pick<SettingsViewProps, 'deletionRequested' | 'deletionBlocker'>) {
  const { busy, run, notice } = useSave();
  const [requested, setRequested] = useState(deletionRequested);

  function requestDeletion() {
    if (
      !window.confirm(
        'Delete your account? After 30 days we cancel your memberships, and you lose everything you bought or posted here. You can change your mind until then.'
      )
    ) {
      return;
    }
    void run(async () => {
      const result = await call('/api/user/gdpr/delete', 'POST');
      setRequested(true);
      const date = new Date(result.data.scheduledDeletion).toLocaleDateString('en-US', {
        dateStyle: 'long',
      });
      return `We have your request. You can cancel it until ${date}.`;
    });
  }

  function cancelDeletion() {
    void run(async () => {
      await call('/api/user/gdpr/delete', 'DELETE');
      setRequested(false);
      return 'Your account stays open.';
    });
  }

  return (
    <div className='max-w-xl space-y-5'>
      <p className='text-stage-muted'>
        Download what DirectFanz holds about you, or ask us to delete your account.
        {requested && ' You have asked us to delete it.'} Our{' '}
        <Link href='/privacy' className='text-stage-text underline underline-offset-4'>
          privacy policy
        </Link>{' '}
        explains what we keep.
      </p>
      {requested && deletionBlocker && (
        <p className='text-stage-ember'>We cannot delete it yet. {deletionBlocker}</p>
      )}
      {notice}
      <div className='flex flex-wrap gap-3'>
        <a href='/api/gdpr/export' download className={secondaryButton}>
          Download my data
        </a>
        <button
          type='button'
          disabled={busy}
          onClick={requested ? cancelDeletion : requestDeletion}
          className={secondaryButton}
        >
          {requested ? 'Keep my account' : 'Delete my account'}
        </button>
      </div>
    </div>
  );
}

/** Everything a person can change about their account. Every control here works. */
export function SettingsView(props: SettingsViewProps) {
  const { email, role, hasPassword, deletionRequested, deletionBlocker, profile, emails } = props;
  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-4xl px-4 pb-20 pt-10 sm:px-6 lg:px-8'>
        <Eyebrow>Your account</Eyebrow>
        <h1 className='stage-display mt-2 text-[clamp(2rem,5vw,3.25rem)] text-stage-text'>
          Settings
        </h1>
        <Section title='Profile'>
          <ProfileForm email={email} role={role} profile={profile} />
        </Section>
        <Section title='Emails'>
          <EmailForm role={role} emails={emails} />
        </Section>
        {role === 'FAN' && (
          <Section title='Memberships'>
            <Link href='/dashboard/fan/subscriptions' className={secondaryButton}>
              Manage memberships
            </Link>
          </Section>
        )}
        {hasPassword && (
          <Section title='Password'>
            <PasswordForm />
          </Section>
        )}
        <Section title='Your data'>
          <YourData deletionRequested={deletionRequested} deletionBlocker={deletionBlocker} />
        </Section>
      </div>
    </div>
  );
}
