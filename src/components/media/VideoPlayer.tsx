'use client';

import { useEffect, useRef, useState } from 'react';
import { trackContentView } from '@/lib/track-content-view';
import { shouldRecoverPlayback, withPlaybackAttempt } from '@/lib/playback-recovery';

interface VideoPlayerProps {
  src: string;
  poster?: string;
  title: string;
  contentId: string;
  onTimeUpdate?: (currentTime: number) => void;
  onPlay?: () => void;
  onPause?: () => void;
  onEnded?: () => void;
  className?: string;
}

/** A video with the browser's own controls, which picks up again after a playback link expires. */
export function VideoPlayer({
  src,
  poster,
  title,
  contentId,
  onTimeUpdate,
  onPlay,
  onPause,
  onEnded,
  className,
}: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const isPlayingRef = useRef(false);

  // Long videos outlive one signed playback link: on a failure after the video
  // has played, ask the stream route again and resume at the same spot.
  const [attempt, setAttempt] = useState(0);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const recovery = useRef({
    hadLoaded: false,
    recoveries: 0,
    lastRecoveryAt: null as number | null,
  });
  const resumeAt = useRef<{ time: number; play: boolean } | null>(null);

  useEffect(() => {
    setAttempt(0);
    setPlaybackError(null);
    recovery.current = { hadLoaded: false, recoveries: 0, lastRecoveryAt: null };
    resumeAt.current = null;
  }, [src]);

  function handleLoadedData(video: HTMLVideoElement) {
    recovery.current.hadLoaded = true;
    const resume = resumeAt.current;
    if (!resume) return;
    resumeAt.current = null;
    video.currentTime = resume.time;
    if (resume.play) void video.play().catch(() => undefined);
  }

  function handleError(video: HTMLVideoElement) {
    const now = Date.now();
    if (shouldRecoverPlayback({ ...recovery.current, now })) {
      recovery.current.recoveries += 1;
      recovery.current.lastRecoveryAt = now;
      resumeAt.current = { time: video.currentTime, play: !video.paused || isPlayingRef.current };
      setAttempt(n => n + 1);
      return;
    }
    setPlaybackError(
      recovery.current.hadLoaded
        ? 'Playback stopped. Refresh the page to keep watching.'
        : "This video can't play in this browser. MP4 (H.264) plays everywhere."
    );
  }

  // An error can arrive before React attaches its handlers to server-rendered
  // markup; report it once mounted.
  useEffect(() => {
    if (videoRef.current?.error) handleError(videoRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className={`relative overflow-hidden rounded-media bg-black ${className ?? ''}`}>
      {/* src on the element (not a <source>) so network errors reach its error event.
          No hard-coded type: the gated stream route sets the real Content-Type. */}
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <video
        ref={videoRef}
        src={withPlaybackAttempt(src, attempt)}
        poster={poster}
        controls
        preload='metadata'
        playsInline
        aria-label={title}
        className='max-h-[80vh] w-full object-contain'
        onLoadedData={event => handleLoadedData(event.currentTarget)}
        onError={event => handleError(event.currentTarget)}
        onTimeUpdate={event => onTimeUpdate?.(event.currentTarget.currentTime)}
        onPlay={() => {
          isPlayingRef.current = true;
          trackContentView(contentId);
          onPlay?.();
        }}
        onPause={() => {
          isPlayingRef.current = false;
          onPause?.();
        }}
        onEnded={() => {
          isPlayingRef.current = false;
          onEnded?.();
        }}
      />
      {playbackError && (
        <div
          role='alert'
          className='absolute inset-0 flex items-center justify-center bg-black/80 p-6 text-center text-sm text-white'
        >
          {playbackError}
        </div>
      )}
    </div>
  );
}
