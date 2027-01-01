import { NextRequest, NextResponse } from 'next/server';
import { withApi, withAdminApi } from '@/lib/api-auth';
import { prisma } from '@/lib/prisma';
import { z } from 'zod';
import { idSchema } from '@/lib/validations';
import { logger } from '@/lib/logger';
import { isAdminInDatabase, ModerationError } from '@/lib/admin-moderation';
import {
  decideReport,
  listReports,
  REPORT_ACTIONS,
  REPORT_STATUSES,
  REPORTS_PAGE_SIZE,
} from '@/lib/reports';

const reportSchema = z.object({
  targetType: z.enum(['user', 'content', 'comment']),
  targetId: idSchema,
  reason: z.enum([
    'spam',
    'harassment',
    'inappropriate_content',
    'copyright_violation',
    'fraud',
    'hate_speech',
    'violence',
    'other',
  ]),
  description: z.string().trim().min(10).max(1000),
  evidence: z.array(z.string().url()).optional(), // URLs to evidence screenshots/files
});

const reportStatusSchema = z.object({
  reportId: idSchema,
  status: z.enum(REPORT_STATUSES),
  resolution: z.string().max(500).optional(),
  action: z.enum(REPORT_ACTIONS).optional(),
});

const listSchema = z.object({
  status: z.enum([...REPORT_STATUSES, 'all']).default('pending'),
  targetType: z.enum(['user', 'content', 'comment']).optional(),
  priority: z.enum(['low', 'medium', 'high', 'all']).default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(REPORTS_PAGE_SIZE),
  offset: z.coerce.number().int().min(0).default(0),
});

// User endpoint to submit reports
export async function POST(request: NextRequest) {
  return withApi(request, async req => {
    try {
      const body = await request.json();
      const validatedData = reportSchema.parse(body);

      const { targetType, targetId, reason, description, evidence } = validatedData;

      // Verify target exists
      let target = null;
      switch (targetType) {
        case 'user':
          target = await prisma.users.findUnique({
            where: { id: targetId },
            select: { id: true, displayName: true, role: true },
          });
          break;
        case 'content':
          target = await prisma.content.findUnique({
            where: { id: targetId },
            include: {
              users: {
                select: { id: true, displayName: true },
              },
            },
          });
          break;
        case 'comment':
          target = await prisma.comments.findUnique({
            where: { id: targetId },
            include: {
              users: {
                select: { id: true, displayName: true },
              },
              content: {
                select: { id: true, title: true },
              },
            },
          });
          break;
      }

      if (!target) {
        return NextResponse.json({ error: 'Target not found' }, { status: 404 });
      }

      // Check for duplicate reports from same user
      const existingReport = await prisma.reports.findFirst({
        where: {
          reporterId: req.user.id,
          targetType: targetType.toUpperCase(),
          targetId,
        },
      });

      if (existingReport) {
        return NextResponse.json({ error: 'You have already reported this item' }, { status: 409 });
      }

      // Create the report in the database
      const report = await prisma.reports.create({
        data: {
          id: crypto.randomUUID(),
          reporterId: req.user.id,
          targetType: targetType.toUpperCase(),
          targetId,
          reason: reason.toUpperCase(),
          description,
          evidence: JSON.stringify(evidence || []),
          priority: getPriority(reason),
          status: 'PENDING',
          updatedAt: new Date(),
        },
      });

      logger.warn('Content report submitted', {
        reportId: report.id,
        reporterId: req.user.id,
        targetType,
        targetId,
        reason,
      });

      return NextResponse.json({
        success: true,
        message: 'Report sent. Our team will look at it.',
        data: {
          reportId: report.id,
          status: report.status,
        },
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json(
          {
            error: 'Invalid report data',
            details: error.issues,
          },
          { status: 400 }
        );
      }

      logger.error('Submit report error', { userId: req.user?.id }, error as Error);
      return NextResponse.json({ error: 'Failed to submit report' }, { status: 500 });
    }
  });
}

// Admin endpoint to view and manage reports
export async function GET(request: NextRequest) {
  return withAdminApi(request, async req => {
    try {
      const params = listSchema.safeParse(
        Object.fromEntries(new URL(request.url).searchParams.entries())
      );
      if (!params.success) {
        return NextResponse.json(
          { error: 'Invalid filter', details: params.error.issues },
          { status: 400 }
        );
      }
      const { limit, offset } = params.data;
      const { reports, stats, total } = await listReports(params.data);

      return NextResponse.json({
        success: true,
        data: { reports, stats },
        pagination: { limit, offset, total, hasNext: offset + limit < total },
      });
    } catch (error) {
      logger.error('Get reports error', { adminId: req.user?.id }, error as Error);
      return NextResponse.json({ error: 'Failed to fetch reports' }, { status: 500 });
    }
  });
}

// Admin endpoint to decide on a report. The action is carried out, not just noted.
export async function PUT(request: NextRequest) {
  return withAdminApi(request, async req => {
    try {
      if (!(await isAdminInDatabase(req.user.id))) {
        return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 });
      }

      const parsed = reportStatusSchema.safeParse(await request.json().catch(() => null));
      if (!parsed.success) {
        return NextResponse.json(
          { error: 'Invalid update data', details: parsed.error.issues },
          { status: 400 }
        );
      }

      await decideReport({ ...parsed.data, adminId: req.user.id });
      logger.info('Report updated', { ...parsed.data, adminId: req.user.id });
      return NextResponse.json({ success: true });
    } catch (error) {
      if (error instanceof ModerationError) {
        return NextResponse.json({ error: error.message }, { status: error.status });
      }
      logger.error('Update report error', { adminId: req.user?.id }, error as Error);
      return NextResponse.json({ error: 'Failed to update report' }, { status: 500 });
    }
  });
}

function getPriority(reason: string): 'LOW' | 'MEDIUM' | 'HIGH' {
  const highPriorityReasons = ['harassment', 'hate_speech', 'violence', 'fraud'];
  const mediumPriorityReasons = ['inappropriate_content', 'copyright_violation'];

  if (highPriorityReasons.includes(reason)) return 'HIGH';
  if (mediumPriorityReasons.includes(reason)) return 'MEDIUM';
  return 'LOW';
}
