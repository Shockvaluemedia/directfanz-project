import { Prisma } from '@prisma/client';
import { heldTickets } from '@/lib/artist-parties';
import { eraseCompanyPlaces, lockCompany } from '@/lib/companies';
import { SUPPORT_EMAIL } from '@/lib/contact';
import { DROP_STATUS } from '@/lib/drops';
import { sendEmail } from '@/lib/email';
import { EVENT_STATUS, EVENT_TICKET } from '@/lib/events';
import { removeChannel } from '@/lib/ivs';
import { logger } from '@/lib/logger';
import { queueListOptOuts, UNSENT_OPT_OUT } from '@/lib/marketing-events';
import { prisma } from '@/lib/prisma';
import { deleteUnlockedContent } from '@/lib/see/media-lock';
import {
  deleteStoredFile,
  storageBucket,
  storageKeyOf,
  toMediaPath,
  toStorageRef,
} from '@/lib/storage';
import { stripe } from '@/lib/stripe';

/**
 * Deleting an account, once its owner has had 30 days to change their mind.
 *
 * It takes two scheduled runs. The first closes the account: nobody can sign in,
 * and an artist's pages and sales stop. The second, at least an hour later so
 * that open sessions have ended, cancels memberships on Stripe and erases the
 * person. The users row itself stays, with nothing personal in it, because sales
 * records point at it and must be kept.
 *
 * Every step can be repeated. A run that fails leaves the request where it was
 * and the next run carries on. Nothing here can be undone.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
export const GRACE_PERIOD_DAYS = 30;
/** Longer than SESSION_STATUS_CHECK_MS in auth.ts, which ends open sessions. */
export const CLOSE_TO_ERASE_MS = 60 * 60 * 1000;
/** How long to wait for a payment that was started but not finished. Checkouts end in a day. */
const OPEN_PAYMENT_MS = 7 * DAY_MS;
export const DELETED_STATUS = 'DELETED';
const BATCH = 50;

const REQUEST = 'DATA_DELETION';
/** Memberships that Stripe will not charge for again. */
const OVER = ['CANCELED', 'INCOMPLETE_EXPIRED'];

/** When a request made at this time becomes final. */
export function deletionDate(requestedAt: Date): Date {
  return new Date(requestedAt.getTime() + GRACE_PERIOD_DAYS * DAY_MS);
}

export const deletedEmail = (userId: string) => `deleted-${userId}@deleted.invalid`;

type Db = Prisma.TransactionClient;

/**
 * Why this account cannot be deleted yet, in words for its owner, or null. These
 * are the things that would leave someone else out of pocket or locked out.
 */
export async function deletionBlocker(userId: string, db: Db = prisma): Promise<string | null> {
  const user = await db.users.findUnique({ where: { id: userId }, select: { role: true } });
  if (user?.role === 'ADMIN') {
    return 'An admin account cannot be deleted. Ask another admin to change your role first.';
  }

  const owned = await db.company_people.findMany({
    where: { userId, role: 'OWNER', status: 'ACCEPTED' },
    select: { companyId: true },
  });
  for (const { companyId } of owned) {
    const others = await db.company_people.count({
      where: {
        companyId,
        role: 'OWNER',
        status: 'ACCEPTED',
        userId: { not: userId },
        user: { status: { notIn: ['BANNED', DELETED_STATUS] } },
      },
    });
    if (others === 0) return 'Your company needs an owner. Add another owner first.';
  }

  // Every Streetlight release hangs off this link between the two artist IDs.
  if ((await db.see_artists.count({ where: { localArtistId: userId } })) > 0) {
    return `Your releases are managed with Streetlight. Write to ${SUPPORT_EMAIL} to close your account.`;
  }

  const [parties, events] = await Promise.all([
    db.live_streams.findMany({
      where: { artistId: userId, status: { not: 'ENDED' } },
      select: { id: true },
    }),
    db.events.findMany({
      where: {
        artistId: userId,
        OR: [{ status: EVENT_STATUS.CANCELED }, { startsAt: { gt: new Date() } }],
      },
      select: { id: true },
    }),
  ]);
  const tickets = await db.purchases.count({
    where: {
      OR: [
        heldTickets(parties.map(party => party.id)),
        { ...heldTickets(events.map(event => event.id)), itemType: EVENT_TICKET },
      ],
    },
  });
  if (tickets > 0) {
    return 'Fans hold tickets for something that has not happened. Run it, or cancel it and refund them, first.';
  }
  return null;
}

/**
 * Takes everything an artist sells off sale. Runs when the account closes and again
 * when it is erased, because a session that was open could still change things for
 * a few minutes after it closed.
 */
async function stopSales(tx: Db, userId: string) {
  await tx.tiers.updateMany({ where: { artistId: userId }, data: { isActive: false } });
  await tx.drops.updateMany({
    where: { artistId: userId },
    data: { status: DROP_STATUS.ARCHIVED },
  });
  await tx.events.updateMany({
    where: { artistId: userId, startsAt: { gt: new Date() } },
    data: { status: EVENT_STATUS.CANCELED },
  });
  await tx.live_streams.updateMany({
    where: { artistId: userId, status: { not: 'ENDED' } },
    data: { status: 'CANCELLED' },
  });
  await tx.campaigns.updateMany({
    where: { artistId: userId, status: { notIn: ['COMPLETED', 'CANCELLED'] } },
    data: { status: 'CANCELLED', updatedAt: new Date() },
  });
}

/**
 * Stops sign-in, and for an artist everything on sale. Returns what holds it up
 * instead, or 'canceled' if the person changed their mind just now.
 */
async function closeAccount(
  requestId: string,
  userId: string
): Promise<'closed' | 'canceled' | { blocker: string }> {
  return prisma.$transaction(async tx => {
    // Company changes take turns on this lock, so two owners can't leave at once.
    const places = await tx.company_people.findMany({
      where: { userId, status: 'ACCEPTED' },
      distinct: ['companyId'],
      orderBy: { companyId: 'asc' },
      select: { companyId: true },
    });
    for (const { companyId } of places) await lockCompany(tx, companyId);
    const blocker = await deletionBlocker(userId, tx);
    if (blocker) return { blocker };

    // The person can cancel only while it is PENDING, so exactly one of us wins.
    const claimed = await tx.gdpr_requests.updateMany({
      where: { id: requestId, status: 'PENDING' },
      data: { status: 'IN_PROGRESS' },
    });
    if (claimed.count === 0) return 'canceled';
    await tx.company_people.updateMany({
      where: { userId, status: 'ACCEPTED' },
      data: { status: 'ENDED', endedAt: new Date(), endedBy: userId },
    });
    await tx.users.update({
      where: { id: userId },
      data: { status: DELETED_STATUS, updatedAt: new Date() },
    });
    await stopSales(tx, userId);
    return 'closed';
  });
}

function isGoneFromStripe(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'resource_missing';
}

/**
 * Cancels every membership that a closed account pays for or is paid by. Runs
 * for all closed accounts each time, because a checkout that was already open
 * can still finish after the account closed.
 */
async function cancelMembershipsOfClosedAccounts(): Promise<number> {
  const rows = await prisma.subscriptions.findMany({
    where: {
      status: { notIn: OVER },
      OR: [{ users: { status: DELETED_STATUS } }, { tiers: { users: { status: DELETED_STATUS } } }],
    },
    select: { id: true, artistId: true, stripeSubscriptionId: true },
  });
  let failed = 0;
  for (const row of rows) {
    try {
      // A simulated one (before payments are set up) was never on Stripe.
      if (!row.stripeSubscriptionId.startsWith('sim_')) {
        const artist = await prisma.artists.findUnique({
          where: { userId: row.artistId },
          select: { stripeAccountId: true },
        });
        if (!artist?.stripeAccountId) throw new Error('The artist has no Stripe account');
        try {
          await stripe.subscriptions.cancel(row.stripeSubscriptionId, {
            stripeAccount: artist.stripeAccountId,
          });
        } catch (error) {
          if (!isGoneFromStripe(error)) throw error;
        }
      }
      await prisma.subscriptions.update({
        where: { id: row.id },
        data: { status: 'CANCELED', updatedAt: new Date() },
      });
    } catch (error) {
      failed += 1;
      logger.error('Could not cancel a closed account membership', { id: row.id }, error as Error);
    }
  }
  return failed;
}

/**
 * Removes a person's file, unless an upload or a party that is staying still uses it.
 * One file can sit behind several rows, written as either stored form. `except` is the
 * row being erased. The row that keeps the file removes it later, if it goes too.
 */
async function removeOwnFile(
  file: string | null,
  userId: string,
  except: { contentId?: string; streamId?: string } = {}
) {
  const key = storageKeyOf(file);
  if (!key) return;
  const forms = [toMediaPath(key), ...(storageBucket() ? [toStorageRef(key)] : [])];
  const [uploads, streams] = await Promise.all([
    prisma.content.count({
      where: {
        id: { not: except.contentId },
        OR: [{ fileUrl: { in: forms } }, { thumbnailUrl: { in: forms } }],
      },
    }),
    prisma.live_streams.count({
      where: {
        id: { not: except.streamId },
        OR: [{ recordingUrl: { in: forms } }, { thumbnailUrl: { in: forms } }],
      },
    }),
  ]);
  if (uploads + streams === 0) await deleteStoredFile(file, userId);
}

/** An artist's uploads go, except ones that fans bought or a release order holds. */
async function eraseContent(userId: string) {
  const uploads = await prisma.content.findMany({
    where: { artistId: userId },
    select: { id: true, fileUrl: true, thumbnailUrl: true },
  });
  for (const upload of uploads) {
    // If storage fails, the row stays and the next run tries again.
    await deleteUnlockedContent(upload.id, {
      keepSold: true,
      removeFiles: async () => {
        await removeOwnFile(upload.fileUrl, userId, { contentId: upload.id });
        await removeOwnFile(upload.thumbnailUrl, userId, { contentId: upload.id });
      },
    });
  }
}

/** Recordings go too, except of a party that fans paid to see or are still paying for. */
async function eraseRecordings(userId: string) {
  const streams = await prisma.live_streams.findMany({
    where: { artistId: userId },
    select: {
      id: true,
      recordingUrl: true,
      thumbnailUrl: true,
      stream_recordings: { select: { videoUrl: true, audioUrl: true, thumbnailUrl: true } },
    },
  });
  for (const stream of streams) {
    if ((await prisma.purchases.count({ where: heldTickets([stream.id]) })) > 0) continue;
    for (const file of [
      stream.recordingUrl,
      stream.thumbnailUrl,
      ...stream.stream_recordings.flatMap(r => [r.videoUrl, r.audioUrl, r.thumbnailUrl]),
    ]) {
      await removeOwnFile(file, userId, { streamId: stream.id });
    }
    await prisma.live_streams.update({
      where: { id: stream.id },
      data: {
        recordingUrl: null,
        thumbnailUrl: null,
        stream_recordings: { deleteMany: {} },
        updatedAt: new Date(),
      },
    });
  }
}

async function erasePerson(tx: Db, userId: string, email: string) {
  const own = { userId };
  await stopSales(tx, userId);

  // Sign-in and personal records.
  await tx.accounts.deleteMany({ where: own });
  await tx.sessions.deleteMany({ where: own });
  await tx.oauth_tokens.deleteMany({ where: own });
  await tx.refresh_tokens.deleteMany({ where: own });
  await tx.age_verifications.deleteMany({ where: own });
  await tx.see_markets.deleteMany({ where: { fanId: userId } });
  await tx.consent_records.updateMany({
    where: own,
    data: { ipAddress: null, userAgent: null },
  });
  // Unused invites go first: without its email, one would work for anybody.
  const theirAddress = { email: { equals: email, mode: 'insensitive' as const } };
  await tx.artist_invites.deleteMany({ where: { ...theirAddress, usedAt: null } });
  await tx.artist_invites.updateMany({
    where: { OR: [{ usedByUserId: userId }, theirAddress] },
    data: { email: null, label: null },
  });
  await tx.company_people.deleteMany({ where: { ...theirAddress, userId: null } });

  // What they did.
  await tx.comments.deleteMany({ where: { fanId: userId } });
  await tx.content_likes.deleteMany({ where: own });
  await tx.content_views.deleteMany({ where: { viewerId: userId } });
  await tx.follows.deleteMany({ where: { OR: [{ followerId: userId }, { followedId: userId }] } });
  await tx.messages.deleteMany({ where: { OR: [{ senderId: userId }, { recipientId: userId }] } });
  await tx.playlist_likes.deleteMany({ where: own });
  await tx.playlists.deleteMany({ where: own });
  await tx.challenge_leaderboards.deleteMany({ where: own });
  await tx.challenge_submissions.deleteMany({ where: { submitterId: userId } });
  await tx.challenge_participations.deleteMany({ where: { participantId: userId } });
  await tx.campaigns.updateMany({ where: { artistId: userId }, data: { bannerImage: null } });
  await tx.reward_distributions.updateMany({ where: own, data: { shippingAddress: null } });

  // Listening parties.
  await tx.stream_chat_messages.deleteMany({ where: { senderId: userId } });
  await tx.stream_poll_votes.updateMany({ where: { voterId: userId }, data: { voterId: null } });
  await tx.stream_tips.updateMany({
    where: { tipperId: userId },
    data: { tipperName: 'Deleted user', message: null },
  });
  await tx.stream_viewers.updateMany({
    where: { viewerId: userId },
    data: { viewerId: null, displayName: null, ipAddress: '', userAgent: '' },
  });

  // Fan boards: an artist's own board goes, and a fan's words go from other boards.
  await tx.board_threads.deleteMany({ where: { artistId: userId } });
  await tx.board_threads.updateMany({
    where: { authorId: userId },
    data: { title: 'Deleted post', body: '' },
  });
  const replied = await tx.board_replies.findMany({
    where: { authorId: userId },
    distinct: ['threadId'],
    select: { threadId: true },
  });
  await tx.board_replies.deleteMany({ where: { authorId: userId } });
  for (const { threadId } of replied) {
    await tx.board_threads.update({
      where: { id: threadId },
      data: {
        replyCount: await tx.board_replies.count({ where: { threadId, status: 'VISIBLE' } }),
      },
    });
  }

  // Fan lists, theirs and the ones they joined, and feed events that carry their address.
  // The marketing tool is told to stop messaging everyone who was on them.
  await tx.marketing_events.deleteMany({
    where: { payload: { path: ['fan', 'id'], equals: userId }, NOT: UNSENT_OPT_OUT },
  });
  const lists = { OR: [{ fanId: userId }, { artistId: userId }] };
  await queueListOptOuts(tx, await tx.fan_list_members.findMany({ where: lists }));
  await tx.fan_list_members.deleteMany({ where: lists });
  await tx.fan_list_announcements.deleteMany({ where: { artistId: userId } });

  await tx.artists.updateMany({ where: own, data: { communityId: null, featuredRank: null } });
  await tx.users.update({
    where: { id: userId },
    data: {
      status: DELETED_STATUS,
      email: deletedEmail(userId),
      displayName: 'Deleted user',
      password: null,
      bio: null,
      avatar: null,
      image: null,
      socialLinks: Prisma.DbNull,
      notificationPreferences: Prisma.DbNull,
      privacySettings: Prisma.DbNull,
      emailVerified: null,
      lastSeenAt: null,
      updatedAt: new Date(),
    },
  });
  await tx.gdpr_requests.updateMany({
    where: own,
    data: { email: deletedEmail(userId), verificationToken: null, reason: null },
  });
  await tx.gdpr_requests.updateMany({
    where: { userId, type: REQUEST, status: { in: ['PENDING', 'IN_PROGRESS'] } },
    data: { status: 'COMPLETED', completionDate: new Date() },
  });
}

async function eraseAccount(userId: string): Promise<void> {
  const blocker = await deletionBlocker(userId);
  if (blocker) throw new Error(`Closed, but not safe to erase: ${blocker}`);
  const stillPaying = await prisma.subscriptions.count({
    where: { status: { notIn: OVER }, OR: [{ fanId: userId }, { artistId: userId }] },
  });
  if (stillPaying > 0) throw new Error('Memberships are still open on Stripe');
  // What a fan is buying stays if they pay and goes if they do not, so wait to know which.
  const openPayments = await prisma.purchases.count({
    where: {
      status: 'PENDING',
      createdAt: { gt: new Date(Date.now() - OPEN_PAYMENT_MS) },
      OR: [{ fanId: userId }, { artistId: userId }],
    },
  });
  if (openPayments > 0) throw new Error('A payment is still open on Stripe');

  const user = await prisma.users.findUniqueOrThrow({
    where: { id: userId },
    select: { email: true, avatar: true, image: true },
  });
  await eraseContent(userId);
  await eraseRecordings(userId);

  // Files first: if one fails, the row that names it is still here for the next run.
  const attachments = await prisma.messages.findMany({
    where: { OR: [{ senderId: userId }, { recipientId: userId }], attachmentUrl: { not: null } },
    select: { attachmentUrl: true, senderId: true },
  });
  const [entries, playlists, campaigns] = await Promise.all([
    prisma.challenge_submissions.findMany({
      where: { submitterId: userId },
      select: { contentUrl: true, thumbnailUrl: true },
    }),
    prisma.playlists.findMany({ where: { userId }, select: { coverImage: true } }),
    prisma.campaigns.findMany({ where: { artistId: userId }, select: { bannerImage: true } }),
  ]);
  for (const file of [
    user.avatar,
    user.image,
    ...entries.flatMap(entry => [entry.contentUrl, entry.thumbnailUrl]),
    ...playlists.map(playlist => playlist.coverImage),
    ...campaigns.map(campaign => campaign.bannerImage),
  ]) {
    await removeOwnFile(file, userId);
  }
  // Both sides of a conversation go, and a file belongs to whoever sent it.
  for (const { attachmentUrl, senderId } of attachments) {
    if (senderId === userId) {
      await removeOwnFile(attachmentUrl, userId);
    } else {
      // They may have sent the same file to someone else, whose message keeps it.
      const elsewhere = await prisma.messages.count({
        where: { attachmentUrl, senderId, recipientId: { not: userId } },
      });
      if (elsewhere === 0) await removeOwnFile(attachmentUrl, senderId);
    }
  }
  const channels = await prisma.live_streams.findMany({
    where: { artistId: userId, ivsChannelArn: { not: null } },
    select: { ivsChannelArn: true },
  });
  for (const { ivsChannelArn } of channels) {
    if (ivsChannelArn) await removeChannel(ivsChannelArn);
  }

  await eraseCompanyPlaces(userId);
  await prisma.$transaction(tx => erasePerson(tx, userId, user.email), { timeout: 60_000 });

  await sendEmail({
    to: user.email,
    subject: 'Your DirectFanz account is deleted',
    html: `<p>We have deleted your DirectFanz account, as you asked. We keep only the sales records the law requires.</p><p>If you did not ask for this, write to ${SUPPORT_EMAIL}.</p>`,
  }).catch(error => logger.error('Deletion email not sent', { userId }, error as Error));
}

export interface DeletionRun {
  closed: number;
  erased: number;
  /** Past the 30 days, but something has to be settled first. */
  blocked: number;
  /** Tried again on the next run. */
  failed: number;
}

/** One scheduled run: close what is due, then erase what was closed an hour ago. */
export async function runAccountDeletions(now: Date = new Date()): Promise<DeletionRun> {
  const run: DeletionRun = { closed: 0, erased: 0, blocked: 0, failed: 0 };

  const due = await prisma.gdpr_requests.findMany({
    where: {
      type: REQUEST,
      status: 'PENDING',
      requestDate: { lte: new Date(now.getTime() - GRACE_PERIOD_DAYS * DAY_MS) },
    },
    orderBy: { requestDate: 'asc' },
    select: { id: true, userId: true },
  });
  for (const { id, userId } of due) {
    if (run.closed >= BATCH) break;
    try {
      const result = await closeAccount(id, userId);
      if (result === 'closed') {
        run.closed += 1;
      } else if (result !== 'canceled') {
        run.blocked += 1;
        logger.warn('Account deletion is waiting', { userId, blocker: result.blocker });
      }
    } catch (error) {
      run.failed += 1;
      logger.error('Could not close an account', { userId }, error as Error);
    }
  }

  run.failed += await cancelMembershipsOfClosedAccounts();

  const closed = await prisma.gdpr_requests.findMany({
    where: {
      type: REQUEST,
      status: 'IN_PROGRESS',
      updatedAt: { lte: new Date(now.getTime() - CLOSE_TO_ERASE_MS) },
    },
    orderBy: { updatedAt: 'asc' },
    select: { userId: true },
  });
  for (const { userId } of closed) {
    if (run.erased >= BATCH) break;
    try {
      await eraseAccount(userId);
      run.erased += 1;
    } catch (error) {
      run.failed += 1;
      logger.error('Could not erase an account', { userId }, error as Error);
    }
  }
  return run;
}
