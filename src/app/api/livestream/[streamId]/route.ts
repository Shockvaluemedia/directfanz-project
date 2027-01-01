import { after, NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { canViewStream, clientRecordingUrl, ticketPriceError } from '@/lib/stream-access';
import { deletePartyChannel, hideIvsFields } from '@/lib/ivs';
import { heldTickets } from '@/lib/artist-parties';
import { refundCanceledTickets } from '@/lib/canceled-tickets';

const updateStreamSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(1000).optional(),
  scheduledAt: z.string().datetime().nullable().optional(),
  isRecorded: z.boolean().optional(),
  tierIds: z.array(z.string()).optional(),
  isPublic: z.boolean().optional(),
  requiresPayment: z.boolean().optional(),
  paymentAmount: z.number().min(0).optional(),
  maxViewers: z.number().min(1).max(10000).optional(),
  status: z.enum(['SCHEDULED', 'LIVE', 'ENDED', 'CANCELLED']).optional(),
});

// GET /api/livestream/[streamId] - Get specific stream
export async function GET(request: NextRequest, props: { params: Promise<{ streamId: string }> }) {
  const params = await props.params;
  let session: any;
  try {
    session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json(
        { success: false, error: { message: 'Unauthorized' } },
        { status: 401 }
      );
    }

    const stream = await prisma.live_streams.findUnique({
      where: {
        id: params.streamId,
      },
      include: {
        users: {
          select: {
            id: true,
            displayName: true,
            avatar: true,
          },
        },
        stream_viewers: {
          include: {
            users: {
              select: {
                id: true,
                displayName: true,
                avatar: true,
              },
            },
          },
          where: {
            leftAt: null, // Currently viewing
          },
        },
        _count: {
          select: {
            stream_viewers: true,
            stream_chat_messages: true,
            stream_tips: true,
            stream_polls: true,
          },
        },
      },
    });

    if (!stream) {
      return NextResponse.json(
        { success: false, error: { message: 'Stream not found' } },
        { status: 404 }
      );
    }

    // Check access permissions
    const canView = await canViewStream(session.user.id, stream);

    if (!canView) {
      return NextResponse.json(
        { success: false, error: { message: 'Access denied' } },
        { status: 403 }
      );
    }

    // Don't expose stream key to non-owners
    const responseStream = {
      ...stream,
      ...hideIvsFields(stream, session.user.id),
      tierIds: JSON.parse(stream.tierIds),
      streamKey: stream.artistId === session.user.id ? stream.streamKey : undefined,
      recordingUrl: clientRecordingUrl(stream, session.user.id),
      currentViewers: stream.stream_viewers,
      stats: {
        totalViewers: stream._count.stream_viewers,
        totalMessages: stream._count.stream_chat_messages,
        totalTips: stream._count.stream_tips,
        totalPolls: stream._count.stream_polls,
      },
    };

    return NextResponse.json({
      success: true,
      data: { stream: responseStream },
    });
  } catch (error) {
    logger.error(
      'Failed to fetch livestream',
      {
        streamId: params.streamId,
        userId: session?.user?.id,
      },
      error as Error
    );

    return NextResponse.json(
      { success: false, error: { message: 'Internal server error' } },
      { status: 500 }
    );
  }
}

// PUT /api/livestream/[streamId] - Update stream
export async function PUT(request: NextRequest, props: { params: Promise<{ streamId: string }> }) {
  const params = await props.params;
  let session: any;
  try {
    session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json(
        { success: false, error: { message: 'Unauthorized' } },
        { status: 401 }
      );
    }

    // Check if user owns this stream
    const existingStream = await prisma.live_streams.findUnique({
      where: {
        id: params.streamId,
        artistId: session.user.id,
      },
    });

    if (!existingStream) {
      return NextResponse.json(
        { success: false, error: { message: 'Stream not found or access denied' } },
        { status: 404 }
      );
    }

    const body = await request.json();
    const validatedData = updateStreamSchema.parse(body);

    if (
      existingStream.status === 'CANCELLED' &&
      validatedData.status &&
      validatedData.status !== 'CANCELLED'
    ) {
      // Its tickets are being refunded, so nobody would hold one.
      return NextResponse.json(
        { success: false, error: { message: 'A canceled party cannot be brought back' } },
        { status: 400 }
      );
    }

    if (validatedData.status === 'CANCELLED' && existingStream.startedAt) {
      // Canceling refunds every ticket, and this party did happen.
      return NextResponse.json(
        { success: false, error: { message: 'This party already started. End it instead.' } },
        { status: 400 }
      );
    }

    const priceError = ticketPriceError(
      validatedData.requiresPayment ?? existingStream.requiresPayment,
      validatedData.paymentAmount ?? existingStream.paymentAmount
    );
    if (priceError) {
      return NextResponse.json({ success: false, error: { message: priceError } }, { status: 400 });
    }

    // Validate tier access if updating tiers
    if (validatedData.tierIds && validatedData.tierIds.length > 0) {
      const validTiers = await prisma.tiers.findMany({
        where: {
          id: { in: validatedData.tierIds },
          artistId: session.user.id,
          isActive: true,
        },
      });

      if (validTiers.length !== validatedData.tierIds.length) {
        return NextResponse.json(
          { success: false, error: { message: 'Invalid tier selection' } },
          { status: 400 }
        );
      }
    }

    const updateData: any = { updatedAt: new Date() };

    if (validatedData.title !== undefined) updateData.title = validatedData.title;
    if (validatedData.description !== undefined) updateData.description = validatedData.description;
    if (validatedData.scheduledAt !== undefined)
      updateData.scheduledAt = validatedData.scheduledAt ? new Date(validatedData.scheduledAt) : null;
    if (validatedData.isRecorded !== undefined) updateData.isRecorded = validatedData.isRecorded;
    if (validatedData.tierIds !== undefined)
      updateData.tierIds = JSON.stringify(validatedData.tierIds);
    if (validatedData.isPublic !== undefined) updateData.isPublic = validatedData.isPublic;
    if (validatedData.requiresPayment !== undefined)
      updateData.requiresPayment = validatedData.requiresPayment;
    if (validatedData.paymentAmount !== undefined)
      updateData.paymentAmount = validatedData.paymentAmount;
    if (validatedData.maxViewers !== undefined) updateData.maxViewers = validatedData.maxViewers;
    if (validatedData.status !== undefined) {
      updateData.status = validatedData.status;

      // Update timestamps based on status
      if (validatedData.status === 'LIVE' && !existingStream.startedAt) {
        updateData.startedAt = new Date();
      } else if (validatedData.status === 'ENDED' && !existingStream.endedAt) {
        updateData.endedAt = new Date();
      }
    }

    // The party may have started or been canceled since it was read above, so the write itself
    // checks: canceling refunds everyone, and must not overlap with the party going live.
    const { count } = await prisma.live_streams.updateMany({
      where: {
        id: params.streamId,
        ...(validatedData.status === 'CANCELLED' ? { startedAt: null } : {}),
        ...(validatedData.status && validatedData.status !== 'CANCELLED'
          ? { status: { not: 'CANCELLED' } }
          : {}),
      },
      data: updateData,
    });
    const updatedStream =
      count > 0 && (await prisma.live_streams.findUnique({ where: { id: params.streamId } }));
    if (!updatedStream) {
      return NextResponse.json(
        {
          success: false,
          error: { message: 'This party just changed. Refresh the page and try again.' },
        },
        { status: 409 }
      );
    }

    if (validatedData.status === 'CANCELLED') {
      after(() => refundCanceledTickets(params.streamId));
    }

    logger.info('Livestream updated', {
      streamId: params.streamId,
      artistId: session.user.id,
      changes: Object.keys(updateData),
    });

    return NextResponse.json({
      success: true,
      data: {
        stream: {
          ...updatedStream,
          tierIds: JSON.parse(updatedStream.tierIds),
        },
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { success: false, error: { message: 'Invalid request data', details: error.issues } },
        { status: 400 }
      );
    }

    logger.error(
      'Failed to update livestream',
      {
        streamId: params.streamId,
        userId: session?.user?.id,
      },
      error as Error
    );

    return NextResponse.json(
      { success: false, error: { message: 'Internal server error' } },
      { status: 500 }
    );
  }
}

// DELETE /api/livestream/[streamId] - Delete stream
export async function DELETE(request: NextRequest, props: { params: Promise<{ streamId: string }> }) {
  const params = await props.params;
  let session: any;
  try {
    session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json(
        { success: false, error: { message: 'Unauthorized' } },
        { status: 401 }
      );
    }

    // Check if user owns this stream and it's not currently live
    const existingStream = await prisma.live_streams.findUnique({
      where: {
        id: params.streamId,
        artistId: session.user.id,
      },
    });

    if (!existingStream) {
      return NextResponse.json(
        { success: false, error: { message: 'Stream not found or access denied' } },
        { status: 404 }
      );
    }

    if (existingStream.status === 'LIVE') {
      return NextResponse.json(
        { success: false, error: { message: 'Cannot delete a live stream' } },
        { status: 400 }
      );
    }

    if (await prisma.purchases.findFirst({ where: heldTickets([params.streamId]) })) {
      return NextResponse.json(
        {
          success: false,
          error: { message: 'Fans hold tickets to this party. Cancel it instead of deleting it.' },
        },
        { status: 409 }
      );
    }

    await prisma.live_streams.delete({
      where: {
        id: params.streamId,
      },
    });
    await deletePartyChannel(existingStream.ivsChannelArn);

    logger.info('Livestream deleted', {
      streamId: params.streamId,
      artistId: session.user.id,
    });

    return NextResponse.json({
      success: true,
      message: 'Stream deleted successfully',
    });
  } catch (error) {
    logger.error(
      'Failed to delete livestream',
      {
        streamId: params.streamId,
        userId: session?.user?.id,
      },
      error as Error
    );

    return NextResponse.json(
      { success: false, error: { message: 'Internal server error' } },
      { status: 500 }
    );
  }
}
