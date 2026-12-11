import { NextResponse } from 'next/server';
import { z } from 'zod';
import { BoardError } from '@/lib/fan-board';

/** The board routes' shared error answer. */
export function boardErrorResponse(error: unknown, fallback: string) {
  if (error instanceof z.ZodError) {
    return NextResponse.json(
      { success: false, error: error.errors[0]?.message ?? 'Validation failed' },
      { status: 400 }
    );
  }
  if (error instanceof BoardError) {
    return NextResponse.json({ success: false, error: error.message }, { status: error.status });
  }
  console.error(`${fallback}:`, error);
  return NextResponse.json({ success: false, error: fallback }, { status: 500 });
}
