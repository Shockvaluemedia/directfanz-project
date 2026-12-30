'use client';

import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { ArrowLeft, Download, Heart, Lock } from 'lucide-react';
import { VideoPlayer } from '@/components/media/VideoPlayer';
import { trackContentView } from '@/lib/track-content-view';
import { Artwork, Eyebrow, primaryButton, secondaryButton, StagePill } from './primitives';
import { ReportForm } from './report-form';
import { LocalTime } from './time';

export interface ContentComment {
  id: string;
  text: string;
  createdAt: string;
  users: { id: string; displayName: string; avatar: string | null };
}

export interface ContentViewProps {
  viewer: { id: string; role: string } | null;
  /** Decided by the server; false shows how to get in instead of the player. */
  hasAccess: boolean;
  liked: boolean;
  content: {
    id: string;
    title: string;
    description: string | null;
    type: string;
    isPublic: boolean;
    /** Kind and length, such as "Single · 3:20". */
    label: string;
    poster: string | null;
    tags: string[];
    createdAt: string;
    views: number;
    likes: number;
    artist: { id: string; displayName: string; avatar: string | null };
    /** Published drops that include this item. */
    drops: { id: string; title: string }[];
  };
  comments: ContentComment[];
}

const FAILED = 'Something went wrong. Try again.';

/** Calls an API and returns its data, or throws an Error with words to show. */
async function call<T>(url: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof json?.error === 'string' ? json.error : FAILED);
  return json as T;
}

function Player({ content }: { content: ContentViewProps['content'] }) {
  // The access-checked address, never the raw file.
  const src = `/api/content/${content.id}/stream`;
  const onView = () => trackContentView(content.id);

  if (content.type === 'VIDEO') {
    return (
      <VideoPlayer
        contentId={content.id}
        title={content.title}
        src={src}
        poster={content.poster ?? undefined}
        className='w-full'
      />
    );
  }
  if (content.type === 'AUDIO') {
    return (
      <div className='flex flex-col gap-6 rounded-media border border-stage-line bg-stage-surface p-6 sm:flex-row sm:items-center'>
        <div className='h-40 w-40 shrink-0'>
          <Artwork src={content.poster} name={content.title} />
        </div>
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <audio
          controls
          preload='metadata'
          src={src}
          onPlay={onView}
          aria-label={content.title}
          className='w-full'
        />
      </div>
    );
  }
  if (content.type === 'IMAGE') {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={content.title}
        onLoad={onView}
        className='max-h-[80vh] w-full rounded-media bg-stage-surface object-contain'
      />
    );
  }
  return (
    <a
      href={`/api/content/${content.id}/download`}
      onClick={onView}
      className={clsx(primaryButton, 'w-fit')}
    >
      <Download aria-hidden className='h-4 w-4' /> Download file
    </a>
  );
}

function Locked({ content, viewer }: Pick<ContentViewProps, 'content' | 'viewer'>) {
  const { artist } = content;
  return (
    <div className='relative overflow-hidden rounded-media border border-stage-line-strong bg-stage-surface'>
      {content.poster && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={content.poster}
          alt=''
          className='absolute inset-0 h-full w-full object-cover opacity-20 blur-xl'
        />
      )}
      <div className='relative p-8 sm:p-12'>
        <p className='flex items-center gap-2 text-xl font-semibold text-stage-text'>
          <Lock aria-hidden className='h-5 w-5 text-stage-pulse' />
          {content.isPublic ? 'Sign in to play this' : 'This is for members'}
        </p>
        <p className='mt-3 max-w-lg text-stage-muted'>
          {content.isPublic
            ? 'It is free with a DirectFanz account.'
            : `Join ${artist.displayName}'s membership to open it${
                content.drops.length > 0 ? ', or buy a drop that includes it' : ''
              }.`}
        </p>
        <div className='mt-6 flex flex-wrap gap-3'>
          {!content.isPublic && (
            <Link href={`/membership/${artist.id}`} className={primaryButton}>
              See the membership
            </Link>
          )}
          {!viewer && (
            <Link
              href={`/auth/signin?callbackUrl=${encodeURIComponent(`/content/${content.id}`)}`}
              className={content.isPublic ? primaryButton : secondaryButton}
            >
              Sign in
            </Link>
          )}
          {!content.isPublic &&
            content.drops.map(drop => (
              <Link key={drop.id} href={`/drops/${drop.id}`} className={secondaryButton}>
                Get {drop.title}
              </Link>
            ))}
        </div>
      </div>
    </div>
  );
}

function LikeButton({
  contentId,
  liked: first,
  likes,
}: {
  contentId: string;
  liked: boolean;
  likes: number;
}) {
  const [state, setState] = useState({ liked: first, likes });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function toggle() {
    setBusy(true);
    setError(false);
    try {
      const result = await call<{ liked: boolean; totalLikes: number }>(
        `/api/content/${contentId}/like`,
        state.liked ? 'DELETE' : 'POST'
      );
      setState({ liked: result.liked, likes: result.totalLikes });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type='button'
        onClick={toggle}
        disabled={busy}
        aria-pressed={state.liked}
        className={secondaryButton}
      >
        <Heart
          aria-hidden
          className={clsx('h-4 w-4', state.liked && 'fill-stage-pulse text-stage-pulse')}
        />
        {state.liked ? 'Liked' : 'Like'} · {state.likes}
      </button>
      {error && (
        <span role='alert' className='text-sm text-stage-ember'>
          Your like was not saved. Try again.
        </span>
      )}
    </>
  );
}

function Comments({
  contentId,
  artistId,
  viewer,
  first,
}: {
  contentId: string;
  artistId: string;
  viewer: { id: string; role: string };
  first: ContentComment[];
}) {
  const [comments, setComments] = useState(first);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : FAILED);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const { comment } = await call<{ comment: ContentComment }>('/api/fan/comments', 'POST', {
        contentId,
        text: text.trim(),
      });
      setComments(current => [comment, ...current]);
      setText('');
    });
  }

  function remove(id: string) {
    if (!window.confirm('Remove this comment?')) return;
    void run(async () => {
      await call(`/api/fan/comments/${id}`, 'DELETE');
      setComments(current => current.filter(comment => comment.id !== id));
    });
  }

  return (
    <section className='mt-14'>
      <Eyebrow>{comments.length === 1 ? '1 comment' : `${comments.length} comments`}</Eyebrow>
      <form onSubmit={submit} className='mt-4 space-y-3'>
        <label className='block'>
          <span className='sr-only'>Your comment</span>
          <textarea
            className='min-h-24 w-full rounded-control border border-stage-line-strong bg-stage-ink px-4 py-3 text-stage-text placeholder:text-stage-subtle focus:border-stage-pulse focus:outline-none'
            placeholder='Add a comment'
            maxLength={1000}
            value={text}
            onChange={event => setText(event.target.value)}
          />
        </label>
        {error && (
          <p role='alert' className='text-sm text-stage-ember'>
            {error}
          </p>
        )}
        <button type='submit' className={primaryButton} disabled={busy || !text.trim()}>
          Post comment
        </button>
      </form>
      <ul className='mt-8 space-y-3'>
        {comments.map(comment => (
          <li
            key={comment.id}
            className='rounded-media border border-stage-line bg-stage-surface p-5'
          >
            <div className='flex flex-wrap items-center gap-3 text-sm'>
              <span className='font-semibold text-stage-text'>{comment.users.displayName}</span>
              {comment.users.id === artistId && <StagePill tone='pulse'>Artist</StagePill>}
              <LocalTime iso={comment.createdAt} className='text-stage-subtle' />
            </div>
            <p className='mt-2 whitespace-pre-line break-words text-stage-text'>{comment.text}</p>
            {(viewer.role === 'ADMIN' ||
              viewer.id === comment.users.id ||
              viewer.id === artistId) && (
              <button
                type='button'
                className='mt-2 min-h-11 text-sm text-stage-subtle hover:text-stage-ember disabled:opacity-50'
                onClick={() => remove(comment.id)}
                disabled={busy}
              >
                Remove
              </button>
            )}
            {viewer.id !== comment.users.id && viewer.role !== 'ADMIN' && (
              <div className='mt-2'>
                <ReportForm targetType='comment' targetId={comment.id} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One song, video, picture or file: the player, or how to get access to it. */
export function ContentView({ viewer, hasAccess, liked, content, comments }: ContentViewProps) {
  const { artist } = content;
  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-4xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <Link
          href={`/membership/${artist.id}`}
          className='inline-flex min-h-11 items-center gap-2 text-sm text-stage-muted hover:text-stage-text'
        >
          <ArrowLeft aria-hidden className='h-4 w-4' /> {artist.displayName}
        </Link>

        <header className='mt-6'>
          {content.label && <Eyebrow>{content.label}</Eyebrow>}
          <h1 className='stage-display mt-2 text-[clamp(2.25rem,6vw,4rem)] text-stage-text'>
            {content.title}
          </h1>
        </header>

        <div className='mt-8'>
          {hasAccess ? <Player content={content} /> : <Locked content={content} viewer={viewer} />}
        </div>

        <div className='mt-6 flex flex-wrap items-center gap-4 text-sm text-stage-muted'>
          {hasAccess && <LikeButton contentId={content.id} liked={liked} likes={content.likes} />}
          <span>
            {content.views === 1 ? '1 view' : `${content.views.toLocaleString('en-US')} views`}
          </span>
          <LocalTime iso={content.createdAt} />
          {!content.isPublic && <StagePill>Members</StagePill>}
        </div>

        {content.description && (
          <p className='mt-6 whitespace-pre-line leading-relaxed text-stage-text'>
            {content.description}
          </p>
        )}
        {content.tags.length > 0 && (
          <p className='mt-4 text-sm text-stage-subtle'>
            {content.tags.map(tag => `#${tag}`).join(' ')}
          </p>
        )}

        {viewer && viewer.id !== artist.id && viewer.role !== 'ADMIN' && (
          <div className='mt-6'>
            <ReportForm targetType='content' targetId={content.id} />
          </div>
        )}

        {hasAccess && viewer && (
          <Comments contentId={content.id} artistId={artist.id} viewer={viewer} first={comments} />
        )}
      </div>
    </div>
  );
}
