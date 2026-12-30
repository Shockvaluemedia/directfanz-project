// What artists pay to sell on DirectFanz (approved 2026-12-30). Plus and All Access are
// not on sale until billing is connected, so every artist is on Free today.
import { PLATFORM_FEE_RATE } from './stripe';

export const PLUS_FEE_PERCENT = 5;
export const PLUS_MONTHLY_CENTS = 1900;
export const ALL_ACCESS_MONTHLY_CENTS = 3900;

export interface ArtistPlanFields {
  plan?: string | null;
  planEndsAt?: Date | null;
}

export function hasPlus(artist: ArtistPlanFields, now: Date = new Date()): boolean {
  return artist.plan === 'plus' && artist.planEndsAt != null && artist.planEndsAt > now;
}

/** The platform's share of this artist's sales, as a fraction (0.05 = 5%). */
export function feeRateFor(artist: ArtistPlanFields, now: Date = new Date()): number {
  // Never above the normal rate, in case PLATFORM_FEE_PERCENT is set below 5.
  return hasPlus(artist, now)
    ? Math.min(PLATFORM_FEE_RATE, PLUS_FEE_PERCENT / 100)
    : PLATFORM_FEE_RATE;
}

/** Monthly sales, in cents, at which Plus costs less than Free. */
export function plusBreakEvenCents(): number | null {
  const saving = PLATFORM_FEE_RATE - PLUS_FEE_PERCENT / 100;
  return saving > 0 ? Math.round(PLUS_MONTHLY_CENTS / saving) : null;
}
