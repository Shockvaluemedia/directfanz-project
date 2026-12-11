'use client';

import { useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import { ArrowLeft, Lock, MessageSquare, Pin } from 'lucide-react';
import { Artwork, Eyebrow, primaryButton, secondaryButton, StagePill } from './primitives';
import { LocalTime } from './time';

export interface StageBoardAuthor {
  id: string;
  displayName: string;
  avatar: string | null;
  isArtist: boolean;
}

export interface StageBoardThread {
  id: string;
  artistId: string;
  title: string;
  body: string;
  pinned: boolean;
  locked: boolean;
  replyCount: number;
  lastActivityAt: string;
  createdAt: string;
  author: StageBoardAuthor;
  canModerate: boolean;
  canRemove: boolean;
}

export interface StageBoardReply {
  id: string;
  body: string;
  createdAt: string;
  author: StageBoardAuthor;
  canRemove: boolean;
}

export interface BoardArtist {
  id: string;
  displayName: string;
  avatar: string | null;
}

type Sent = { error: string; data?: undefined } | { error: null; data: unknown };

/**
 * Calls a board API. The routes answer { success, data } or { success, error };
 * this returns the error message, or the unwrapped data when it worked.
 */
async function send(url: string, method: string, body?: unknown): Promise<Sent> {
  try {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await response.json().catch(() => null);
    if (response.ok) return { error: null, data: json?.data };
    return {
      error:
        (json && typeof json.error === 'string' && json.error) ||
        'Something went wrong. Try again.',
    };
  } catch {
    return { error: 'Could not reach DirectFanz. Check your connection and try again.' };
  }
}

const field =
  'w-full rounded-control border border-stage-line-strong bg-stage-ink px-4 py-3 text-stage-text placeholder:text-stage-subtle focus:border-stage-pulse focus:outline-none';

function ErrorLine({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role='alert' className='text-sm text-stage-ember'>
      {message}
    </p>
  );
}

function AuthorLine({ author, iso }: { author: StageBoardAuthor; iso: string }) {
  return (
    <div className='flex items-center gap-3 text-sm'>
      <span className='h-8 w-8 shrink-0 overflow-hidden rounded-full border border-stage-line'>
        <Artwork src={author.avatar} name={author.displayName} rounded='rounded-full' />
      </span>
      <span className='font-semibold text-stage-text'>{author.displayName}</span>
      {author.isArtist && <StagePill tone='pulse'>Artist</StagePill>}
      <LocalTime iso={iso} className='text-stage-subtle' />
    </div>
  );
}

function BoardHeader({
  artist,
  back,
}: {
  artist: BoardArtist;
  back: { href: string; label: string };
}) {
  return (
    <>
      <Link
        href={back.href}
        className='inline-flex min-h-11 items-center gap-2 text-sm text-stage-muted hover:text-stage-text'
      >
        <ArrowLeft aria-hidden className='h-4 w-4' /> {back.label}
      </Link>
      <div className='mt-8 flex items-center gap-5'>
        <span className='h-16 w-16 shrink-0 overflow-hidden rounded-full border border-stage-line-strong sm:h-20 sm:w-20'>
          <Artwork src={artist.avatar} name={artist.displayName} rounded='rounded-full' />
        </span>
        <div>
          <Eyebrow>Fan board</Eyebrow>
          <h1 className='stage-display mt-2 text-[clamp(2.25rem,6vw,4.5rem)] text-stage-text'>
            {artist.displayName}
          </h1>
        </div>
      </div>
    </>
  );
}

/** Shown to anyone who can't read the board: what it is and how to get in. */
export function BoardLocked({ artist, signedIn }: { artist: BoardArtist; signedIn: boolean }) {
  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-3xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <BoardHeader
          artist={artist}
          back={{ href: `/membership/${artist.id}`, label: 'Membership' }}
        />
        <div className='mt-12 rounded-media border border-stage-line bg-stage-surface p-8'>
          <p className='flex items-center gap-2 text-xl font-semibold text-stage-text'>
            <Lock aria-hidden className='h-5 w-5 text-stage-pulse' /> This board is for members
          </p>
          <p className='mt-3 text-stage-muted'>
            Members talk with {artist.displayName} and each other here.
          </p>
          <div className='mt-6 flex flex-wrap gap-3'>
            {signedIn ? (
              <Link href={`/membership/${artist.id}`} className={primaryButton}>
                Become a member
              </Link>
            ) : (
              <Link
                href={`/auth/signin?callbackUrl=${encodeURIComponent(`/board/${artist.id}`)}`}
                className={primaryButton}
              >
                Sign in
              </Link>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function NewThreadForm({ artistId }: { artistId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <button type='button' className={primaryButton} onClick={() => setOpen(true)}>
        Start a thread
      </button>
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const { error: failed } = await send(`/api/board/artists/${artistId}/threads`, 'POST', {
      title,
      body,
    });
    setBusy(false);
    if (failed) {
      setError(failed);
      return;
    }
    setTitle('');
    setBody('');
    setOpen(false);
    router.refresh();
  }

  return (
    <form
      onSubmit={submit}
      className='space-y-4 rounded-media border border-stage-line bg-stage-surface p-6'
    >
      <label className='block'>
        <span className='text-sm font-medium text-stage-text'>Title</span>
        <input
          className={clsx(field, 'mt-2')}
          value={title}
          maxLength={120}
          required
          onChange={event => setTitle(event.target.value)}
        />
      </label>
      <label className='block'>
        <span className='text-sm font-medium text-stage-text'>What&apos;s on your mind?</span>
        <textarea
          className={clsx(field, 'mt-2 min-h-32')}
          value={body}
          maxLength={5000}
          required
          onChange={event => setBody(event.target.value)}
        />
      </label>
      <ErrorLine message={error} />
      <div className='flex flex-wrap gap-3'>
        <button type='submit' className={primaryButton} disabled={busy}>
          {busy ? 'Posting…' : 'Post thread'}
        </button>
        <button
          type='button'
          className={secondaryButton}
          onClick={() => setOpen(false)}
          disabled={busy}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function ThreadRow({ thread }: { thread: StageBoardThread }) {
  return (
    <li>
      <Link
        href={`/board/${thread.artistId}/${thread.id}`}
        className='block rounded-media border border-stage-line bg-stage-surface p-5 transition-colors duration-200 ease-stage hover:border-stage-line-strong'
      >
        <div className='flex flex-wrap items-center gap-2'>
          {thread.pinned && (
            <StagePill tone='pulse'>
              <Pin aria-hidden className='h-3 w-3' /> Pinned
            </StagePill>
          )}
          {thread.locked && (
            <StagePill>
              <Lock aria-hidden className='h-3 w-3' /> Locked
            </StagePill>
          )}
        </div>
        <p className='mt-2 text-lg font-semibold text-stage-text'>{thread.title}</p>
        <div className='mt-3 flex flex-wrap items-center justify-between gap-3'>
          <AuthorLine author={thread.author} iso={thread.createdAt} />
          <span className='flex items-center gap-1.5 text-sm text-stage-muted'>
            <MessageSquare aria-hidden className='h-4 w-4' />
            {thread.replyCount === 1 ? '1 reply' : `${thread.replyCount} replies`}
          </span>
        </div>
      </Link>
    </li>
  );
}

export interface BoardViewProps {
  artist: BoardArtist;
  canPost: boolean;
  threads: StageBoardThread[];
  nextCursor: string | null;
}

/** An artist's fan board: pinned threads first, then the most recently active. */
export function BoardView({
  artist,
  canPost,
  threads: firstPage,
  nextCursor: firstCursor,
}: BoardViewProps) {
  const [more, setMore] = useState<StageBoardThread[]>([]);
  const [cursor, setCursor] = useState(firstCursor);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // A refresh (after posting) brings a new first page: start paging again from
  // it, so a thread pushed off the first page is reachable and none repeat.
  const firstPageKey = `${firstPage.map(thread => thread.id).join(',')}|${firstCursor ?? ''}`;
  const [pagedFrom, setPagedFrom] = useState(firstPageKey);
  if (pagedFrom !== firstPageKey) {
    setPagedFrom(firstPageKey);
    setMore([]);
    setCursor(firstCursor);
    setLoading(false);
  }
  // The first page a pending "show older" request started from. An answer that
  // comes back after the first page changed belongs to the old list: drop it.
  const currentFirstPage = useRef(firstPageKey);
  currentFirstPage.current = firstPageKey;

  async function loadMore() {
    if (!cursor) return;
    const startedFrom = firstPageKey;
    const stale = () => currentFirstPage.current !== startedFrom;
    setLoading(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/board/artists/${artist.id}/threads?cursor=${encodeURIComponent(cursor)}`
      );
      if (!response.ok) throw new Error('load failed');
      const json = (await response.json()) as {
        data?: { threads: StageBoardThread[]; nextCursor: string | null };
      };
      const data = json.data;
      if (stale()) return;
      if (!data || !Array.isArray(data.threads)) throw new Error('unexpected answer');
      // A page that overlaps after a refresh should not repeat threads.
      setMore(current => {
        const seen = new Set([...firstPage, ...current].map(thread => thread.id));
        return [...current, ...data.threads.filter(thread => !seen.has(thread.id))];
      });
      setCursor(data.nextCursor);
    } catch {
      setError('Could not load more threads. Try again.');
    } finally {
      setLoading(false);
    }
  }

  const threads = [...firstPage, ...more];
  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-3xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <BoardHeader
          artist={artist}
          back={{ href: `/membership/${artist.id}`, label: 'Membership' }}
        />
        {canPost && (
          <div className='mt-10'>
            <NewThreadForm artistId={artist.id} />
          </div>
        )}
        {threads.length === 0 ? (
          <p className='mt-12 text-stage-muted'>No threads yet. Start the first conversation.</p>
        ) : (
          <ul className='mt-10 space-y-3'>
            {threads.map(thread => (
              <ThreadRow key={thread.id} thread={thread} />
            ))}
          </ul>
        )}
        <div className='mt-6 space-y-3'>
          <ErrorLine message={error} />
          {cursor && (
            <button type='button' className={secondaryButton} onClick={loadMore} disabled={loading}>
              {loading ? 'Loading…' : 'Show older threads'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ModerationBar({ thread }: { thread: StageBoardThread }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(change: { pinned?: boolean; locked?: boolean; remove?: true }) {
    if (change.remove && !window.confirm('Remove this thread for everyone?')) return;
    setBusy(true);
    setError(null);
    const { error: failed } = await send(`/api/board/threads/${thread.id}`, 'PATCH', change);
    setBusy(false);
    if (failed) {
      setError(failed);
      return;
    }
    if (change.remove) {
      router.push(`/board/${thread.artistId}`);
    }
    router.refresh();
  }

  const small =
    'min-h-11 rounded-control border border-stage-line-strong px-3 text-sm text-stage-muted hover:text-stage-text disabled:opacity-50';
  return (
    <div className='mt-6 space-y-2'>
      <div className='flex flex-wrap gap-2'>
        {thread.canModerate && (
          <>
            <button
              type='button'
              className={small}
              disabled={busy}
              onClick={() => act({ pinned: !thread.pinned })}
            >
              {thread.pinned ? 'Unpin' : 'Pin'}
            </button>
            <button
              type='button'
              className={small}
              disabled={busy}
              onClick={() => act({ locked: !thread.locked })}
            >
              {thread.locked ? 'Unlock' : 'Lock replies'}
            </button>
          </>
        )}
        {thread.canRemove && (
          <button
            type='button'
            className={clsx(small, 'hover:border-stage-ember hover:text-stage-ember')}
            disabled={busy}
            onClick={() => act({ remove: true })}
          >
            Remove thread
          </button>
        )}
      </div>
      <ErrorLine message={error} />
    </div>
  );
}

function ReplyItem({
  reply,
  onRemoved,
}: {
  reply: StageBoardReply;
  onRemoved?: (id: string) => void;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (!window.confirm('Remove this reply?')) return;
    setBusy(true);
    setError(null);
    const { error: failed } = await send(`/api/board/replies/${reply.id}`, 'DELETE');
    setBusy(false);
    if (failed) {
      setError(failed);
      return;
    }
    onRemoved?.(reply.id);
    router.refresh();
  }

  return (
    <li className='rounded-media border border-stage-line bg-stage-surface p-5'>
      <AuthorLine author={reply.author} iso={reply.createdAt} />
      <p className='mt-3 whitespace-pre-line break-words leading-relaxed text-stage-text'>
        {reply.body}
      </p>
      {reply.canRemove && (
        <button
          type='button'
          className='mt-3 min-h-11 text-sm text-stage-subtle hover:text-stage-ember disabled:opacity-50'
          onClick={remove}
          disabled={busy}
        >
          Remove
        </button>
      )}
      <ErrorLine message={error} />
    </li>
  );
}

function ReplyForm({
  threadId,
  onPosted,
}: {
  threadId: string;
  onPosted: (reply: StageBoardReply) => void;
}) {
  const router = useRouter();
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const sent = await send(`/api/board/threads/${threadId}/replies`, 'POST', { body });
    setBusy(false);
    if (sent.error !== null) {
      setError(sent.error);
      return;
    }
    if (sent.data) onPosted(sent.data as StageBoardReply);
    setBody('');
    router.refresh();
  }

  return (
    <form onSubmit={submit} className='space-y-3'>
      <label className='block'>
        <span className='text-sm font-medium text-stage-text'>Reply</span>
        <textarea
          className={clsx(field, 'mt-2 min-h-28')}
          value={body}
          maxLength={5000}
          required
          onChange={event => setBody(event.target.value)}
        />
      </label>
      <ErrorLine message={error} />
      <button type='submit' className={primaryButton} disabled={busy}>
        {busy ? 'Posting…' : 'Post reply'}
      </button>
    </form>
  );
}

export interface ThreadViewProps {
  artist: BoardArtist;
  canPost: boolean;
  thread: StageBoardThread;
  replies: StageBoardReply[];
  /** The next page of replies, when there are more than fit on one page. */
  nextPageHref: string | null;
  /** Back to the first replies, when this is a later page. */
  firstPageHref: string | null;
}

/** One thread with its replies, and a reply box while it is open. */
export function ThreadView({
  artist,
  canPost,
  thread,
  replies,
  nextPageHref,
  firstPageHref,
}: ThreadViewProps) {
  // Replies posted here. A reply lands at the end of the thread, which may be
  // a later page than this one, so it is shown below until this page has it.
  const [posted, setPosted] = useState<StageBoardReply[]>([]);
  const onPage = new Set(replies.map(reply => reply.id));
  const justPosted = posted.filter(reply => !onPage.has(reply.id));
  // Removing a reply from either list also forgets it here, so a removed
  // reply never comes back under "Posted".
  const forget = (id: string) => setPosted(current => current.filter(item => item.id !== id));

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-3xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <BoardHeader artist={artist} back={{ href: `/board/${artist.id}`, label: 'All threads' }} />

        <article className='mt-12'>
          <div className='flex flex-wrap items-center gap-2'>
            {thread.pinned && <StagePill tone='pulse'>Pinned</StagePill>}
            {thread.locked && <StagePill>Locked</StagePill>}
          </div>
          <h2 className='mt-3 text-3xl font-bold text-stage-text'>{thread.title}</h2>
          <div className='mt-4'>
            <AuthorLine author={thread.author} iso={thread.createdAt} />
          </div>
          <p className='mt-6 whitespace-pre-line break-words text-lg leading-relaxed text-stage-text'>
            {thread.body}
          </p>
          {(thread.canModerate || thread.canRemove) && <ModerationBar thread={thread} />}
        </article>

        <section className='mt-14'>
          <Eyebrow>{thread.replyCount === 1 ? '1 reply' : `${thread.replyCount} replies`}</Eyebrow>
          {firstPageHref && (
            <Link href={firstPageHref} className={clsx(secondaryButton, 'mt-6')}>
              First replies
            </Link>
          )}
          {replies.length > 0 && (
            <ul className='mt-6 space-y-3'>
              {replies.map(reply => (
                <ReplyItem key={reply.id} reply={reply} onRemoved={forget} />
              ))}
            </ul>
          )}
          {justPosted.length > 0 && (
            <div className='mt-6'>
              <p role='status' className='text-sm font-semibold text-stage-pulse'>
                {nextPageHref ? 'Posted. Your reply is at the end of the thread:' : 'Posted.'}
              </p>
              <ul className='mt-3 space-y-3'>
                {justPosted.map(reply => (
                  <ReplyItem key={reply.id} reply={reply} onRemoved={forget} />
                ))}
              </ul>
            </div>
          )}
          {nextPageHref && (
            <Link href={nextPageHref} className={clsx(secondaryButton, 'mt-6')}>
              More replies
            </Link>
          )}
        </section>

        <section className='mt-10'>
          {thread.locked ? (
            <p className='flex items-center gap-2 text-stage-muted'>
              <Lock aria-hidden className='h-4 w-4' /> Replies are closed on this thread.
            </p>
          ) : canPost ? (
            <ReplyForm
              threadId={thread.id}
              onPosted={reply => setPosted(current => [...current, reply])}
            />
          ) : null}
        </section>
      </div>
    </div>
  );
}
