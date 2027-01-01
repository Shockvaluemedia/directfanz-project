import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { deleteFile } from '@/lib/s3';
import { deleteUnlockedContent } from '@/lib/see/media-lock';
import { asMediaPath, storageRefOwnershipError } from '@/lib/storage/refs';
import { z } from 'zod';
import { fileUrlField } from '@/lib/storage/validation';

const updateContentSchema = z.object({
  title: z.string().min(1, 'Title is required').max(200, 'Title too long').optional(),
  description: z.string().optional(),
  tags: z.array(z.string()).optional(),
  // Who can open it. Members-only content names the memberships that unlock it.
  visibility: z.enum(['PUBLIC', 'PRIVATE', 'SUBSCRIBERS_ONLY']).optional(),
  tierIds: z.array(z.string()).optional(),
  thumbnailUrl: fileUrlField().optional(),
});

export async function GET(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id || session.user.role !== 'ARTIST') {
      return NextResponse.json(
        { error: { code: 'UNAUTHORIZED', message: 'Artist authentication required' } },
        { status: 401 }
      );
    }

    const content = await prisma.content.findFirst({
      where: {
        id: params.id,
        artistId: session.user.id,
      },
      include: {
        tiers: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    if (!content) {
      return NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'Content not found' } },
        { status: 404 }
      );
    }

    return NextResponse.json({
      success: true,
      data: content,
    });
  } catch (error) {
    console.error('Content fetch error:', error);
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'Failed to fetch content' } },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id || session.user.role !== 'ARTIST') {
      return NextResponse.json(
        { error: { code: 'UNAUTHORIZED', message: 'Artist authentication required' } },
        { status: 401 }
      );
    }

    const body = await request.json();
    const validatedData = updateContentSchema.parse(body);

    // Check if content exists and belongs to artist
    const existingContent = await prisma.content.findFirst({
      where: {
        id: params.id,
        artistId: session.user.id,
      },
    });

    if (!existingContent) {
      return NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'Content not found' } },
        { status: 404 }
      );
    }

    if (validatedData.visibility === 'SUBSCRIBERS_ONLY' && !validatedData.tierIds?.length) {
      return NextResponse.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Choose at least one membership that unlocks this',
          },
        },
        { status: 400 }
      );
    }

    // Verify that specified tiers belong to the artist
    if (validatedData.tierIds && validatedData.tierIds.length > 0) {
      const tierCount = await prisma.tiers.count({
        where: {
          id: { in: validatedData.tierIds },
          artistId: session.user.id,
        },
      });

      if (tierCount !== validatedData.tierIds.length) {
        return NextResponse.json(
          {
            error: {
              code: 'INVALID_TIERS',
              message: 'One or more tiers do not belong to this artist',
            },
          },
          { status: 400 }
        );
      }
    }

    // Update content
    const updateData: any = { updatedAt: new Date() };

    if (validatedData.title !== undefined) updateData.title = validatedData.title;
    if (validatedData.description !== undefined) updateData.description = validatedData.description;
    if (validatedData.tags !== undefined) updateData.tags = JSON.stringify(validatedData.tags);
    if (validatedData.visibility !== undefined) updateData.visibility = validatedData.visibility;
    if (validatedData.thumbnailUrl !== undefined) {
      const refError = storageRefOwnershipError(validatedData.thumbnailUrl, session.user.id);
      if (refError) {
        return NextResponse.json(
          { error: { code: 'VALIDATION_ERROR', message: refError } },
          { status: 400 }
        );
      }
      updateData.thumbnailUrl = asMediaPath(validatedData.thumbnailUrl);
    }

    // Handle tier updates
    const tierIds =
      validatedData.visibility && validatedData.visibility !== 'SUBSCRIBERS_ONLY'
        ? [] // A membership must not keep unlocking something made private.
        : validatedData.tierIds;
    if (tierIds !== undefined) {
      updateData.tiers = {
        set: tierIds.map(id => ({ id })),
      };
    }

    const updatedContent = await prisma.content.update({
      where: { id: params.id },
      data: updateData,
      include: {
        tiers: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    return NextResponse.json({
      success: true,
      data: updatedContent,
    });
  } catch (error) {
    console.error('Content update error:', error);

    if (error instanceof z.ZodError) {
      return NextResponse.json(
        {
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Invalid request data',
            details: { errors: error.issues },
          },
        },
        { status: 400 }
      );
    }

    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'Failed to update content' } },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id || session.user.role !== 'ARTIST') {
      return NextResponse.json(
        { error: { code: 'UNAUTHORIZED', message: 'Artist authentication required' } },
        { status: 401 }
      );
    }

    // Check if content exists and belongs to artist
    const existingContent = await prisma.content.findFirst({
      where: {
        id: params.id,
        artistId: session.user.id,
      },
    });

    if (!existingContent) {
      return NextResponse.json(
        { error: { code: 'NOT_FOUND', message: 'Content not found' } },
        { status: 404 }
      );
    }

    // The pilot media trigger rejects the row after the fact. Refuse, and keep the object,
    // while a checkout can still insert an order against this drop.
    const removed = await deleteUnlockedContent(params.id, { keepSold: true });
    if (removed === 'locked') {
      return NextResponse.json(
        {
          error: {
            code: 'CONFLICT',
            message: 'This recording is locked by a release order',
          },
        },
        { status: 409 }
      );
    }
    if (removed === 'sold') {
      return NextResponse.json(
        {
          error: {
            code: 'CONFLICT',
            message: 'Fans have bought a drop with this in it, so it has to stay available to them',
          },
        },
        { status: 409 }
      );
    }

    try {
      await deleteFile(existingContent.fileUrl, session.user.id);
      if (existingContent.thumbnailUrl) {
        await deleteFile(existingContent.thumbnailUrl, session.user.id);
      }
    } catch (s3Error) {
      console.error('S3 deletion error:', s3Error);
    }

    return NextResponse.json({
      success: true,
      message: 'Content deleted successfully',
    });
  } catch (error) {
    console.error('Content deletion error:', error);
    return NextResponse.json(
      { error: { code: 'INTERNAL_ERROR', message: 'Failed to delete content' } },
      { status: 500 }
    );
  }
}
