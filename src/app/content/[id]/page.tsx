import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { checkContentAccess, type ContentAccessResult } from '@/lib/content-access';
import { parseStoredTags } from '@/lib/content-tags';
import { getCommentsByContentId } from '@/lib/database';
import { formatRuntime, kindFromMetadata, MEDIA_KINDS } from '@/lib/media-kinds';
import { prisma } from '@/lib/prisma';
import { isStorageRef } from '@/lib/storage/refs';
import { ContentView } from '@/components/stage/content-view';
import { PausedNotice } from '@/components/stage/paused-notice';

export const dynamic = 'force-dynamic';

interface ContentPageProps {
  params: Promise<{ id: string }>;
}

function loadContent(id: string) {
  return prisma.content.findUnique({
    where: { id },
    include: {
      users: { select: { id: true, displayName: true, avatar: true } },
      drop_content: {
        where: { drops: { status: 'PUBLISHED' } },
        select: { drops: { select: { id: true, title: true } } },
      },
    },
  });
}

export async function generateMetadata({ params }: ContentPageProps): Promise<Metadata> {
  const content = await loadContent((await params).id);
  if (!content || content.visibility === 'PRIVATE' || content.status === 'REJECTED')
    return { title: 'Content | DirectFanz' };
  return { title: `${content.title} by ${content.users.displayName} | DirectFanz` };
}

// One piece of content with its player and comments. Whether the viewer may
// open it is decided by checkContentAccess, the rule the media routes use.
export default async function ContentPage({ params }: ContentPageProps) {
  const content = await loadContent((await params).id);
  if (!content) notFound();

  const session = await getServerSession(authOptions);
  const viewer = session?.user?.id ? { id: session.user.id, role: session.user.role } : null;
  // Playing needs an account, even for public content.
  const access: ContentAccessResult = viewer
    ? await checkContentAccess(viewer.id, content.id)
    : { hasAccess: false };
  // Only someone who could otherwise open it gets this reason.
  if (access.reason === 'rights_hold' && content.status !== 'REJECTED') {
    return (
      <div className='mx-auto max-w-2xl px-5 py-16 sm:px-8'>
        <h1 className='mb-6 text-3xl font-semibold text-stage-text'>{content.title}</h1>
        <PausedNotice />
      </div>
    );
  }
  if (!access.hasAccess && (content.visibility === 'PRIVATE' || content.status === 'REJECTED'))
    notFound();

  const [comments, like] = await Promise.all([
    access.hasAccess ? getCommentsByContentId(content.id) : [],
    viewer
      ? prisma.content_likes.findUnique({
          where: { userId_contentId: { userId: viewer.id, contentId: content.id } },
          select: { id: true },
        })
      : null,
  ]);

  // An image's thumbnail is a small copy of the image itself, so a locked one
  // stays hidden.
  const poster =
    content.thumbnailUrl && (access.hasAccess || content.type !== 'IMAGE')
      ? isStorageRef(content.thumbnailUrl)
        ? `/api/content/${content.id}/thumbnail`
        : content.thumbnailUrl
      : null;
  const kind = kindFromMetadata(content.metadata, content.type);

  return (
    <ContentView
      viewer={viewer}
      hasAccess={access.hasAccess}
      liked={Boolean(like)}
      content={{
        id: content.id,
        title: content.title,
        description: content.description,
        type: content.type,
        isPublic: content.visibility === 'PUBLIC',
        label: [kind && MEDIA_KINDS[kind], formatRuntime(content.duration)]
          .filter(Boolean)
          .join(' · '),
        poster,
        tags: parseStoredTags(content.tags),
        createdAt: content.createdAt.toISOString(),
        views: content.totalViews,
        likes: content.totalLikes,
        artist: content.users,
        drops: content.drop_content.map(row => row.drops),
      }}
      comments={comments.map(comment => ({
        id: comment.id,
        text: comment.text,
        createdAt: comment.createdAt.toISOString(),
        users: comment.users,
      }))}
    />
  );
}
