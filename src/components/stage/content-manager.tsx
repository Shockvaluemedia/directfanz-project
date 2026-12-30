'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Audience, ManagedContent, TierOption } from '@/lib/artist-content';
import {
  ContentFields,
  detailsProblem,
  fieldClass,
  readError,
  smallButton,
  splitTags,
  type ContentDetails,
} from './content-fields';
import { Artwork, primaryButton, StagePill } from './primitives';

/** Everything an artist has uploaded, with the ways to open, change and delete it. */

const AUDIENCE_LABEL: Record<Audience, string> = {
  PUBLIC: 'Everyone',
  SUBSCRIBERS_ONLY: 'Members',
  PRIVATE: 'Only me',
};

const count = (value: number, word: string) => `${value} ${word}${value === 1 ? '' : 's'}`;

function EditForm({
  item,
  tiers,
  onDone,
}: {
  item: ManagedContent;
  tiers: TierOption[];
  onDone: (message: string | null) => void;
}) {
  const [details, setDetails] = useState<ContentDetails>({
    title: item.title,
    description: item.description,
    tags: item.tags.join(', '),
    audience: item.audience,
    tierIds: item.tierIds,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const problem = detailsProblem(details);
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError(null);
    const audienceChanged =
      details.audience !== item.audience ||
      details.tierIds.slice().sort().join() !== item.tierIds.slice().sort().join();
    const response = await fetch(`/api/artist/content/${item.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: details.title.trim(),
        description: details.description,
        tags: splitTags(details.tags),
        ...(audienceChanged ? { visibility: details.audience, tierIds: details.tierIds } : {}),
      }),
    }).catch(() => null);
    if (response?.ok) {
      onDone('Changes saved.');
      return;
    }
    const fallback = 'That did not save. Please try again.';
    setError(response ? await readError(response, fallback) : fallback);
    setSaving(false);
  };

  return (
    <form
      onSubmit={save}
      aria-label={`Edit ${item.title}`}
      className='space-y-6 rounded-media border border-stage-line bg-stage-surface p-5 sm:p-6'
    >
      <ContentFields
        id={item.id}
        details={details}
        tiers={tiers}
        onChange={changes => setDetails(current => ({ ...current, ...changes }))}
      />
      {error && (
        <p role='alert' className='text-sm text-stage-ember'>
          {error}
        </p>
      )}
      <div className='flex flex-wrap gap-3'>
        <button type='submit' disabled={saving} className={primaryButton}>
          Save changes
        </button>
        <button type='button' onClick={() => onDone(null)} className={smallButton}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export interface ContentManagerProps {
  items: ManagedContent[];
  total: number;
  tiers: TierOption[];
  search: string;
  type: string;
  page: number;
  pageCount: number;
}

export function ContentManager({
  items,
  total,
  tiers,
  search,
  type,
  page,
  pageCount,
}: ContentManagerProps) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const remove = async (item: ManagedContent) => {
    setBusy(true);
    setNotice(null);
    setError(null);
    const response = await fetch(`/api/artist/content/${item.id}`, { method: 'DELETE' }).catch(
      () => null
    );
    if (response?.ok) {
      setNotice(`${item.title} is deleted.`);
      router.refresh();
    } else {
      const fallback = 'That could not be deleted. Please try again.';
      setError(response ? await readError(response, fallback) : fallback);
    }
    setDeleting(null);
    setBusy(false);
  };

  const pageHref = (to: number) =>
    `/dashboard/artist/content?${new URLSearchParams({
      ...(search ? { q: search } : {}),
      ...(type ? { type } : {}),
      page: String(to),
    })}`;

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-4xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <Link href='/dashboard/artist' className='text-sm text-stage-muted hover:text-stage-text'>
          Back to dashboard
        </Link>
        <div className='mt-4 flex flex-wrap items-end justify-between gap-4'>
          <h1 className='text-4xl font-bold tracking-tight text-stage-text sm:text-5xl'>
            Your content
          </h1>
          <Link href='/dashboard/artist/upload' className={primaryButton}>
            Upload
          </Link>
        </div>

        <form
          action='/dashboard/artist/content'
          role='search'
          className='mt-8 grid items-end gap-3 sm:grid-cols-[1fr_12rem_auto]'
        >
          <label className='text-sm font-medium text-stage-text'>
            Search
            <input type='search' name='q' defaultValue={search} className={fieldClass} />
          </label>
          <label className='text-sm font-medium text-stage-text'>
            Type
            <select name='type' defaultValue={type} className={fieldClass}>
              <option value=''>All</option>
              <option value='AUDIO'>Songs and audio</option>
              <option value='VIDEO'>Videos</option>
              <option value='IMAGE'>Photos</option>
              <option value='DOCUMENT'>Documents</option>
            </select>
          </label>
          <button type='submit' className={smallButton}>
            Show
          </button>
        </form>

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

        {items.length === 0 ? (
          <p className='mt-10 text-stage-muted'>
            {search || type ? 'Nothing matches that.' : 'You have not uploaded anything yet.'}
          </p>
        ) : (
          <p className='mt-8 text-sm text-stage-muted'>{count(total, 'item')}</p>
        )}

        <ul className='mt-3 space-y-4'>
          {items.map(item =>
            editing === item.id ? (
              <li key={item.id}>
                <EditForm
                  item={item}
                  tiers={tiers}
                  onDone={message => {
                    setEditing(null);
                    setNotice(message);
                    setError(null);
                    if (message) router.refresh();
                  }}
                />
              </li>
            ) : (
              <li
                key={item.id}
                className='flex flex-col gap-5 rounded-media border border-stage-line bg-stage-surface p-5 sm:flex-row'
              >
                <div className='h-24 w-24 shrink-0 overflow-hidden rounded-control'>
                  <Artwork src={item.thumbnailUrl} name={item.title} rounded='rounded-none' />
                </div>
                <div className='min-w-0 flex-1'>
                  <div className='flex flex-wrap items-start justify-between gap-3'>
                    <h2 className='min-w-0 break-words text-lg font-semibold text-stage-text'>
                      {item.title}
                    </h2>
                    {item.removed ? (
                      <StagePill tone='ember'>Taken down</StagePill>
                    ) : (
                      <StagePill tone={item.audience === 'PRIVATE' ? 'neutral' : 'pulse'}>
                        {AUDIENCE_LABEL[item.audience]}
                      </StagePill>
                    )}
                  </div>
                  <p className='mt-1 text-sm text-stage-muted'>
                    {item.type.toLowerCase()}, {count(item.views, 'view')},{' '}
                    {count(item.likes, 'like')}
                    {item.dropCount > 0 && `, in ${count(item.dropCount, 'drop')}`}
                  </p>
                  {item.removed && (
                    <p className='mt-2 text-sm text-stage-ember'>
                      Our team took this down. Only you can still open it.
                    </p>
                  )}
                  {deleting === item.id ? (
                    <div className='mt-4'>
                      <p className='text-sm text-stage-text'>
                        Delete this for good? It can&apos;t be brought back.
                      </p>
                      <div className='mt-3 flex flex-wrap gap-3'>
                        <button
                          type='button'
                          disabled={busy}
                          onClick={() => void remove(item)}
                          className='inline-flex min-h-11 items-center rounded-control border border-stage-ember/50 px-4 text-sm font-semibold text-stage-ember disabled:opacity-50'
                        >
                          Delete it
                        </button>
                        <button type='button' onClick={() => setDeleting(null)} className={smallButton}>
                          Keep it
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className='mt-4 flex flex-wrap gap-3'>
                      <Link href={`/content/${item.id}`} className={smallButton}>
                        Open
                      </Link>
                      <button type='button' onClick={() => setEditing(item.id)} className={smallButton}>
                        Edit
                      </button>
                      <button type='button' onClick={() => setDeleting(item.id)} className={smallButton}>
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              </li>
            )
          )}
        </ul>

        {pageCount > 1 && (
          <nav aria-label='Pages' className='mt-8 flex items-center gap-4 text-sm text-stage-muted'>
            {page > 1 && (
              <Link href={pageHref(page - 1)} className={smallButton}>
                Newer
              </Link>
            )}
            Page {page} of {pageCount}
            {page < pageCount && (
              <Link href={pageHref(page + 1)} className={smallButton}>
                Older
              </Link>
            )}
          </nav>
        )}
      </div>
    </div>
  );
}
