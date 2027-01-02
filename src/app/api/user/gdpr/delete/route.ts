import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { deletionBlocker, deletionDate, GRACE_PERIOD_DAYS } from '@/lib/account-deletion';
import { logger } from '@/lib/logger';

export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json(
        { success: false, error: { message: 'Unauthorized' } },
        { status: 401 }
      );
    }

    const userId = (session.user as Record<string, unknown>).id as string;
    const userEmail = session.user.email || '';

    // Check for existing pending deletion request
    const existingRequest = await prisma.gdpr_requests.findFirst({
      where: {
        userId,
        type: 'DATA_DELETION',
        status: { in: ['PENDING', 'IN_PROGRESS'] },
      },
    });

    if (existingRequest) {
      return NextResponse.json({
        success: true,
        message: 'A deletion request is already pending',
        data: {
          requestId: existingRequest.id,
          status: existingRequest.status,
          requestDate: existingRequest.requestDate,
          scheduledDeletion: deletionDate(existingRequest.requestDate).toISOString(),
        },
      });
    }

    const blocker = await deletionBlocker(userId);
    if (blocker) {
      return NextResponse.json({ success: false, error: { message: blocker } }, { status: 409 });
    }

    // Create a new GDPR deletion request with grace period
    const gdprRequest = await prisma.gdpr_requests.create({
      data: {
        userId,
        type: 'DATA_DELETION',
        status: 'PENDING',
        email: userEmail,
        reason: 'User-initiated account deletion',
      },
    });

    const scheduledDeletion = deletionDate(gdprRequest.requestDate);

    logger.info('GDPR deletion request created with grace period', {
      userId,
      requestId: gdprRequest.id,
      gracePeriodDays: GRACE_PERIOD_DAYS,
      scheduledDeletion: scheduledDeletion.toISOString(),
    });

    return NextResponse.json({
      success: true,
      message: `Account deletion scheduled. You have ${GRACE_PERIOD_DAYS} days to cancel this request.`,
      data: {
        requestId: gdprRequest.id,
        scheduledDeletion: scheduledDeletion.toISOString(),
        gracePeriodDays: GRACE_PERIOD_DAYS,
      },
    });
  } catch (error) {
    console.error('GDPR deletion request failed:', error);
    return NextResponse.json(
      { success: false, error: { message: 'Internal server error' } },
      { status: 500 }
    );
  }
}

// Cancel a pending deletion request
export async function DELETE(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json(
        { success: false, error: { message: 'Unauthorized' } },
        { status: 401 }
      );
    }

    const userId = (session.user as Record<string, unknown>).id as string;

    // Only while it is waiting. The scheduled run claims a request the same way, so an
    // account can't be both kept and closed.
    const canceled = await prisma.gdpr_requests.updateMany({
      where: { userId, type: 'DATA_DELETION', status: 'PENDING' },
      data: {
        status: 'REJECTED',
        reason: 'Cancelled by user',
        completionDate: new Date(),
      },
    });
    if (canceled.count === 0) {
      return NextResponse.json(
        { success: false, error: { message: 'No pending deletion request found' } },
        { status: 404 }
      );
    }

    logger.info('GDPR deletion request cancelled by user', {
      userId,
    });

    return NextResponse.json({
      success: true,
      message: 'Deletion request has been cancelled',
    });
  } catch (error) {
    console.error('GDPR deletion cancel failed:', error);
    return NextResponse.json(
      { success: false, error: { message: 'Internal server error' } },
      { status: 500 }
    );
  }
}
