import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth/next';
import { authOptions } from '@/lib/auth';
import { applyRateLimit } from '@/lib/security/middleware';
import { getAudienceAnalytics, getWindow } from '@/lib/audience-analytics';
import { z } from 'zod';

export const dynamic = 'force-dynamic';

const analyticsQuerySchema = z.object({
  timeRange: z.enum(['7d', '30d', '90d', '1y']).optional().default('30d'),
  userId: z.string().min(1).max(200).optional(),
});

// GET /api/analytics?timeRange=30d[&userId=...]
// Artists get their own audience analytics. Admins get the whole platform, or
// one artist's numbers when they pass userId. Every figure comes from stored
// rows (see src/lib/audience-analytics.ts); nothing is simulated.
export async function GET(request: NextRequest) {
  try {
    const rateLimitResult = await applyRateLimit(request);
    if (!rateLimitResult.success) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    }

    const session = await getServerSession(authOptions);
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const parsed = analyticsQuerySchema.safeParse({
      timeRange: searchParams.get('timeRange') || '30d',
      userId: searchParams.get('userId') || undefined,
    });
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid query' }, { status: 400 });
    }
    const { timeRange, userId } = parsed.data;

    const role = session.user.role;
    let artistId: string | null;
    if (role === 'ADMIN') {
      artistId = userId ?? null; // null = whole platform
    } else if (role === 'ARTIST') {
      if (userId && userId !== session.user.id) {
        return NextResponse.json({ error: 'Access denied' }, { status: 403 });
      }
      artistId = session.user.id;
    } else {
      return NextResponse.json({ error: 'Access denied' }, { status: 403 });
    }

    const now = new Date();
    const { start, end } = getWindow(timeRange, now);
    const data = await getAudienceAnalytics(artistId, timeRange, now);

    return NextResponse.json({
      success: true,
      data,
      scope: artistId ? 'artist' : 'platform',
      timeRange,
      dateRange: { start: start.toISOString(), end: end.toISOString() },
    });
  } catch (error) {
    console.error('Analytics API error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
