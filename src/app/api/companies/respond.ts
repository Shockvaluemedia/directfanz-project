import { NextResponse } from 'next/server';
import { z } from 'zod';
import { CompanyError } from '@/lib/companies';

/** Runs a company action and answers { success, data } or { success, error }. */
export async function companyResponse(action: () => Promise<unknown>, fallback: string) {
  try {
    return NextResponse.json({ success: true, data: await action() });
  } catch (error) {
    if (error instanceof z.ZodError) {
      const message = error.issues[0]?.message ?? 'Validation failed';
      return NextResponse.json({ success: false, error: message }, { status: 400 });
    }
    if (error instanceof SyntaxError) {
      return NextResponse.json({ success: false, error: 'Invalid request' }, { status: 400 });
    }
    if (error instanceof CompanyError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.status });
    }
    console.error(`${fallback}:`, error);
    return NextResponse.json({ success: false, error: fallback }, { status: 500 });
  }
}
