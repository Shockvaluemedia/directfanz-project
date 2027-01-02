import Link from 'next/link';
import { FileText, ImageIcon, Lock, Music, Video } from 'lucide-react';
import type { ContentListing } from '@/lib/content-listing';
import { Artwork } from './primitives';
import { LocalTime } from './time';

const KINDS: Record<string, { icon: typeof Music; label: string }> = {
  AUDIO: { icon: Music, label: 'Audio' },
  VIDEO: { icon: Video, label: 'Video' },
  IMAGE: { icon: ImageIcon, label: 'Photo' },
  DOCUMENT: { icon: FileText, label: 'File' },
};

/** Uploads as a grid of cards. A locked one still opens, to say how to get in. */
export function ContentGrid({
  items,
  showArtist = true,
}: {
  items: ContentListing[];
  showArtist?: boolean;
}) {
  return (
    <ul className='grid grid-cols-2 gap-x-5 gap-y-8 lg:grid-cols-4'>
      {items.map(item => {
        const { icon: Icon, label } = KINDS[item.type] ?? KINDS.DOCUMENT;
        return (
          <li key={item.id} className='min-w-0'>
            <Link href={`/content/${item.id}`} className='group block'>
              <div className='aspect-square overflow-hidden rounded-media border border-stage-line transition-colors duration-300 ease-stage group-hover:border-stage-line-strong'>
                <Artwork src={item.poster} name={item.title} rounded='rounded-none' />
              </div>
              <h3 className='mt-3 line-clamp-2 break-words font-semibold text-stage-text'>
                {item.title}
              </h3>
              {showArtist && (
                <p className='truncate text-sm text-stage-muted'>{item.artistName}</p>
              )}
              <p className='mt-1 flex flex-wrap items-center gap-x-1.5 text-sm text-stage-subtle'>
                <Icon aria-hidden className='h-3.5 w-3.5' /> {label},{' '}
                <LocalTime iso={item.createdAt} dayOnly />
              </p>
              {item.locked && (
                <p className='mt-1 flex items-center gap-1.5 text-sm text-stage-ember'>
                  <Lock aria-hidden className='h-3.5 w-3.5' /> Members only
                </p>
              )}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
