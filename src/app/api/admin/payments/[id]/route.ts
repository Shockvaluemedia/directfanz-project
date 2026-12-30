import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { isAdminInDatabase } from '@/lib/admin-moderation';
import { withAdminApi } from '@/lib/api-auth';
import { completeHeldPayment, PaymentReviewError, refundHeldPayment } from '@/lib/payment-review';

const schema = z.object({ action: z.enum(['complete', 'refund']) }).strict();

const failure = (error: string, status: number) =>
  NextResponse.json({ success: false, error }, { status });

// POST /api/admin/payments/:id { action } - finish or refund a payment held for review
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAdminApi(request, async req => {
    // The session role can be stale, and this moves money.
    if (!(await isAdminInDatabase(req.user.id))) return failure('Admins only', 403);
    const input = schema.safeParse(await request.json().catch(() => null));
    if (!input.success) return failure('Invalid request', 400);
    try {
      if (input.data.action === 'complete') await completeHeldPayment(id, req.user.id);
      else await refundHeldPayment(id, req.user.id);
      return NextResponse.json({ success: true, data: null });
    } catch (error) {
      if (error instanceof PaymentReviewError) return failure(error.message, error.status);
      console.error('Payment review failed:', error);
      return failure("That didn't go through. Nothing was changed here. Try again.", 500);
    }
  });
}
