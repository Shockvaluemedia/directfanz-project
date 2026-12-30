'use client';

import { useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import type { TierOption } from '@/lib/artist-content';
import { kindsForType, suggestKind } from '@/lib/media-kinds';
import { isLikelyUnplayableInBrowsers } from '@/lib/playback-recovery';
import { FILE_SIZE_LIMITS, SUPPORTED_FILE_TYPES } from '@/lib/upload-policy';
import { getPresignedUrl, uploadFileWithProgress } from '@/lib/upload-utils';
import { readAudioDuration, readVideoDetails } from '@/lib/video-poster';
import {
  ContentFields,
  detailsProblem,
  Field,
  fieldClass,
  readError,
  smallButton,
  splitTags,
  type ContentDetails,
} from './content-fields';
import { primaryButton } from './primitives';

/** Where an artist adds songs, videos, photos and documents, one form for each file. */

type Category = keyof typeof FILE_SIZE_LIMITS;

const ACCEPT = Object.entries(SUPPORTED_FILE_TYPES)
  .flatMap(([mime, { extension }]) => [mime, `.${extension}`])
  .join(',');

const fileSize = (bytes: number) =>
  bytes < 100_000
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(bytes < 1e7 ? 1 : 0)} MB`;

const categoryOf = (file: File): Category | null =>
  (SUPPORTED_FILE_TYPES as Record<string, { category: Category }>)[file.type]?.category ?? null;

/** Why this file can't be uploaded, or null when it can. */
export function fileProblem(file: File): string | null {
  const category = categoryOf(file);
  if (!category) return `${file.name} is not a file type we can play.`;
  if (file.size === 0) return `${file.name} is empty.`;
  if (file.size > FILE_SIZE_LIMITS[category])
    return `${file.name} is too big. The limit is ${fileSize(FILE_SIZE_LIMITS[category])}.`;
  return null;
}

interface Pending {
  id: string;
  file: File;
  type: Category;
  duration?: number;
  poster?: Blob;
}

async function store(file: File, onProgress?: (percent: number) => void): Promise<string> {
  const info = await getPresignedUrl({
    fileName: file.name,
    fileType: file.type,
    fileSize: file.size,
  });
  return uploadFileWithProgress(file, info.data, onProgress);
}

function UploadForm({
  pending,
  tiers,
  onPublished,
  onRemove,
}: {
  pending: Pending;
  tiers: TierOption[];
  onPublished: (item: { id: string; title: string }) => void;
  onRemove: () => void;
}) {
  const { file, type, duration, poster } = pending;
  const kinds = Object.entries(kindsForType(type));
  const [details, setDetails] = useState<ContentDetails>({
    title: file.name.replace(/\.[^.]+$/, ''),
    description: '',
    tags: '',
    audience: 'PUBLIC',
    tierIds: [],
  });
  const [kind, setKind] = useState<string>(suggestKind(type, duration) ?? '');
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Kept so a failed save can be tried again without sending the file twice.
  const stored = useRef<{ fileUrl: string; thumbnailUrl?: string } | null>(null);

  const publish = async (event: FormEvent) => {
    event.preventDefault();
    const problem = detailsProblem(details);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setProgress(0);
    try {
      if (!stored.current) {
        const fileUrl = await store(file, setProgress);
        // A video's still picture is a bonus: without it the video still goes up.
        const thumbnailUrl = poster
          ? await store(new File([poster], 'poster.jpg', { type: 'image/jpeg' })).catch(
              () => undefined
            )
          : undefined;
        stored.current = { fileUrl, thumbnailUrl };
      }
      const response = await fetch('/api/content/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: details.title.trim(),
          description: details.description,
          tags: splitTags(details.tags).join(','),
          type,
          ...stored.current,
          ...(duration ? { duration: Math.max(1, Math.round(duration)) } : {}),
          ...(kind ? { kind } : {}),
          visibility: details.audience,
          tierIds: details.audience === 'SUBSCRIBERS_ONLY' ? details.tierIds : [],
          fileSize: file.size,
          format: file.type,
        }),
      });
      if (!response.ok) {
        throw new Error(await readError(response, 'That did not save. Please try again.'));
      }
      const { data } = await response.json();
      onPublished({ id: data.id, title: data.title });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The upload failed. Please try again.');
      setProgress(null);
    }
  };

  const working = progress !== null;
  return (
    <form
      onSubmit={publish}
      aria-label={file.name}
      className='space-y-6 rounded-media border border-stage-line bg-stage-surface p-5 sm:p-6'
    >
      <p className='flex flex-wrap justify-between gap-2 text-sm text-stage-muted'>
        <span className='min-w-0 truncate'>{file.name}</span>
        <span>{fileSize(file.size)}</span>
      </p>
      {isLikelyUnplayableInBrowsers(file.type) && (
        <p className='text-sm text-stage-ember'>
          Some browsers can&apos;t play this format. An MP4 file plays everywhere.
        </p>
      )}
      <fieldset disabled={working} className='space-y-6'>
        <ContentFields
          id={pending.id}
          details={details}
          tiers={tiers}
          onChange={changes => setDetails(current => ({ ...current, ...changes }))}
        />
        {kinds.length > 0 && (
          <Field label='What it is'>
            <select value={kind} onChange={event => setKind(event.target.value)} className={fieldClass}>
              <option value=''>Not set</option>
              {kinds.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        )}
      </fieldset>

      {error && (
        <p role='alert' className='text-sm text-stage-ember'>
          {error}
        </p>
      )}
      {working && (
        <div
          role='progressbar'
          aria-label={`Uploading ${file.name}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
          className='h-1.5 overflow-hidden rounded-full bg-white/10'
        >
          <div className='h-full bg-stage-pulse' style={{ width: `${progress}%` }} />
        </div>
      )}
      <div className='flex flex-wrap gap-3'>
        <button type='submit' disabled={working} className={primaryButton}>
          {working ? 'Uploading' : details.audience === 'PRIVATE' ? 'Upload' : 'Upload and publish'}
        </button>
        <button type='button' disabled={working} onClick={onRemove} className={smallButton}>
          Remove
        </button>
      </div>
    </form>
  );
}

export function ContentUploader({ tiers }: { tiers: TierOption[] }) {
  const picker = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [published, setPublished] = useState<Array<{ id: string; title: string }>>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [over, setOver] = useState(false);

  const add = async (files: File[]) => {
    setProblems(files.map(fileProblem).filter((text): text is string => text !== null));
    for (const file of files) {
      const type = categoryOf(file);
      if (!type || fileProblem(file)) continue;
      const video = type === 'VIDEO' ? await readVideoDetails(file) : null;
      const duration = video ? video.duration : type === 'AUDIO' ? await readAudioDuration(file) : undefined;
      setPending(current => [
        ...current,
        { id: crypto.randomUUID(), file, type, duration, poster: video?.poster },
      ]);
    }
  };

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-4xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <Link href='/dashboard/artist' className='text-sm text-stage-muted hover:text-stage-text'>
          Back to dashboard
        </Link>
        <h1 className='mt-4 text-4xl font-bold tracking-tight text-stage-text sm:text-5xl'>Upload</h1>

        <div
          onDragOver={event => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={event => {
            event.preventDefault();
            setOver(false);
            void add(Array.from(event.dataTransfer.files));
          }}
          className={`mt-8 rounded-media border border-dashed p-8 text-center ${
            over ? 'border-stage-pulse bg-stage-pulse/[0.06]' : 'border-stage-line-strong'
          }`}
        >
          <p className='text-lg font-semibold text-stage-text'>Drop your files here</p>
          <button
            type='button'
            onClick={() => picker.current?.click()}
            className={`${primaryButton} mt-4`}
          >
            Choose files
          </button>
          <p className='mx-auto mt-5 max-w-xl text-sm text-stage-muted'>
            Songs up to {fileSize(FILE_SIZE_LIMITS.AUDIO)} (MP3, WAV, FLAC, AAC), videos up to{' '}
            {fileSize(FILE_SIZE_LIMITS.VIDEO)} (MP4, M4V, MOV, WebM), photos up to{' '}
            {fileSize(FILE_SIZE_LIMITS.IMAGE)} (JPG, PNG, WebP, GIF) and documents up to{' '}
            {fileSize(FILE_SIZE_LIMITS.DOCUMENT)} (PDF, TXT).
          </p>
          <input
            ref={picker}
            type='file'
            multiple
            accept={ACCEPT}
            aria-label='Files to upload'
            className='hidden'
            onChange={event => {
              void add(Array.from(event.target.files ?? []));
              event.target.value = '';
            }}
          />
        </div>

        {problems.length > 0 && (
          <ul role='alert' className='mt-6 space-y-1 text-sm text-stage-ember'>
            {problems.map(problem => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )}

        {published.length > 0 && (
          <div role='status' className='mt-6 rounded-media border border-stage-pulse/30 bg-stage-pulse/[0.06] p-5'>
            <p className='font-semibold text-stage-text'>Uploaded</p>
            <ul className='mt-2 space-y-1 text-sm'>
              {published.map(item => (
                <li key={item.id}>
                  <Link href={`/content/${item.id}`} className='text-stage-pulse underline'>
                    {item.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className='mt-8 space-y-6'>
          {pending.map(item => {
            const drop = () => setPending(current => current.filter(other => other.id !== item.id));
            return (
              <UploadForm
                key={item.id}
                pending={item}
                tiers={tiers}
                onRemove={drop}
                onPublished={result => {
                  setPublished(current => [...current, result]);
                  drop();
                }}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}
