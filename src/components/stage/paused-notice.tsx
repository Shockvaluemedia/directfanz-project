import { Clock } from 'lucide-react';

/** Shown to a fan who can normally open a release while its rights are reviewed. */
export function PausedNotice() {
  return (
    <div
      role='status'
      className='rounded-media border border-stage-ember/30 bg-stage-ember/[0.06] p-5'
    >
      <p className='flex items-center gap-2 font-semibold text-stage-ember'>
        <Clock aria-hidden className='h-5 w-5' /> Paused for a rights review
      </p>
      <p className='mt-2 text-sm text-stage-muted'>
        Nothing is lost, and your purchase is safe. Playback and downloads are paused while this
        release&apos;s rights are reviewed. They return once the review is finished.
      </p>
    </div>
  );
}
