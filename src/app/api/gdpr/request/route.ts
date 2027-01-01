import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { GDPRComplianceService } from '@/lib/legal-compliance';
import { z } from 'zod';

// Deletion has its own route, /api/user/gdpr/delete, with 30 days to change your mind.
const gdprRequestSchema = z.object({
  type: z.enum(['DATA_EXPORT', 'DATA_PORTABILITY', 'DATA_RECTIFICATION'], {
    error: issue =>
      issue.input === undefined
        ? 'Request type is required'
        : 'Invalid request type. Must be one of: DATA_EXPORT, DATA_PORTABILITY, DATA_RECTIFICATION',
  }),
  reason: z.string().max(1000).optional(),
});

// POST /api/gdpr/request - Submit a new GDPR request
export async function POST(request: NextRequest) {
  try {
    const session = await getServerSession(authOptions);

    if (!session?.user?.id || !session?.user?.email) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized. You must be logged in to submit a GDPR request.' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const parsed = gdprRequestSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: 'Validation failed',
          details: parsed.error.issues.map(e => ({
            field: e.path.join('.'),
            message: e.message,
          })),
        },
        { status: 400 }
      );
    }

    const { type, reason } = parsed.data;

    const result = await GDPRComplianceService.submitRequest(
      session.user.id,
      type,
      session.user.email,
      reason
    );

    if (result.success) {
      return NextResponse.json({
        success: true,
        requestId: result.requestId,
        message:
          'Your GDPR request has been submitted. A verification email has been sent to your email address. Please verify to proceed.',
      });
    }

    return NextResponse.json({ success: false, error: result.error }, { status: 500 });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON in request body' },
        { status: 400 }
      );
    }
    console.error('GDPR request submission error:', error);
    return NextResponse.json(
      { success: false, error: 'An internal error occurred while submitting your GDPR request' },
      { status: 500 }
    );
  }
}
