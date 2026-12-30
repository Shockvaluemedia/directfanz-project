import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import IvsPlayer from '@/components/livestream/ivs-player';
import { PartyChat } from '@/components/stage/party-chat';
import { Eyebrow, primaryButton, StagePill } from '@/components/stage/primitives';
import { getActiveTier, getViewer } from '@/components/stage/server';
import { LocalTime } from '@/components/stage/time';
import { prisma } from '@/lib/prisma';
import { canViewStream, isTicketed, parseTierIds, STREAM_ACCESS_SELECT } from '@/lib/stream-access';

export const dynamic = 'force-dynamic';

interface StreamPageProps {
  params: Promise<{ streamId: string }>;
}

const loadStream = (id: string) =>
  prisma.live_streams.findUnique({
    where: { id },
    select: {
      ...STREAM_ACCESS_SELECT,
      title: true,
      description: true,
      status: true,
      scheduledAt: true,
      recordingUrl: true,
      users: { select: { id: true, displayName: true } },
    },
  });

export async function generateMetadata({ params }: StreamPageProps): Promise<Metadata> {
  const stream = await loadStream((await params).streamId);
  if (!stream) return { title: 'Party not found | DirectFanz' };
  return {
    title: `${stream.title}: live with ${stream.users.displayName} | DirectFanz`,
    description: stream.description ?? `A live listening party with ${stream.users.displayName}.`,
  };
}

// The room a listening party plays in: the stream, or its recording once it is
// over, with the chat. Anyone without a ticket goes to the ticket page.
export default async function StreamPage({ params }: StreamPageProps) {
  const { streamId } = await params;
  const [stream, viewer] = await Promise.all([loadStream(streamId), getViewer()]);
  if (!stream) notFound();

  const canView = await canViewStream(viewer.userId, stream);
  if (!canView && isTicketed(stream)) redirect(`/parties/${stream.id}`);

  // The membership that lets this viewer in, which may not be the artist's usual one.
  const tierIds = parseTierIds(stream.tierIds);
  const tier = canView
    ? null
    : await getActiveTier(stream.artistId, tierIds.length > 0 ? tierIds : undefined);

  const live = stream.status === 'LIVE';
  const ended = stream.status === 'ENDED';
  const { users: artist } = stream;

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-7xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <Link
          href='/streams'
          className='inline-flex min-h-11 items-center gap-2 text-sm text-stage-muted hover:text-stage-text'
        >
          <ArrowLeft aria-hidden className='h-4 w-4' /> Listening parties
        </Link>

        <div className='mt-4 flex flex-wrap items-center gap-3'>
          <Eyebrow>{artist.displayName}</Eyebrow>
          {live && (
            <StagePill tone='live' live>
              Live
            </StagePill>
          )}
        </div>
        <h1 className='mt-2 text-3xl font-bold tracking-tight text-stage-text sm:text-5xl'>
          {stream.title}
        </h1>
        {!live && !ended && stream.scheduledAt && (
          <p className='mt-2 text-stage-muted'>
            Starts <LocalTime iso={stream.scheduledAt.toISOString()} />
          </p>
        )}

        {canView ? (
          <div className='mt-8 grid gap-6 lg:grid-cols-[2fr_1fr]'>
            <div>
              {ended && stream.recordingUrl ? (
                <video
                  controls
                  playsInline
                  src={`/api/livestream/${stream.id}/recording`}
                  className='aspect-video w-full rounded-media bg-black'
                />
              ) : (
                <IvsPlayer streamId={stream.id} />
              )}
              {stream.description && (
                <p className='mt-6 max-w-2xl whitespace-pre-line text-stage-muted'>
                  {stream.description}
                </p>
              )}
              {viewer.userId === artist.id && !ended && (
                <Link
                  href={`/dashboard/artist/livestreams/${stream.id}/broadcast`}
                  className={`${primaryButton} mt-6`}
                >
                  Open the broadcast page
                </Link>
              )}
            </div>
            <PartyChat streamId={stream.id} signedIn={viewer.signedIn} status={stream.status} />
          </div>
        ) : (
          <div className='mt-8 max-w-xl rounded-media border border-stage-line bg-stage-surface p-6'>
            <p className='text-lg font-semibold text-stage-text'>This party is for members</p>
            <p className='mt-2 text-stage-muted'>
              {!tier
                ? `${artist.displayName} is not taking new members for it right now.`
                : viewer.signedIn
                  ? `Join ${artist.displayName}'s ${tier.name} membership to come in.`
                  : `Sign in with your member account, or join ${tier.name} to come in.`}
            </p>
            <div className='mt-6 flex flex-wrap items-center gap-5'>
              {tier && (
                <Link href={`/membership/${artist.id}?tier=${tier.id}`} className={primaryButton}>
                  See the membership
                </Link>
              )}
              {!viewer.signedIn && (
                <Link
                  href={`/auth/signin?callbackUrl=/stream/${stream.id}`}
                  className='text-sm font-semibold text-stage-pulse hover:underline'
                >
                  Sign in
                </Link>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
