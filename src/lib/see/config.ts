/**
 * Server-side configuration for the S.E.E. integration (DirectFanz <-> Sonic Launchpad <->
 * Sonic Rights, connected only through signed events and authorized APIs).
 *
 * Server only: never import this from a client component. Everything is read from process.env at
 * call time (not module load), so tests and runtime env changes are picked up and nothing is
 * inlined into a bundle.
 *
 * The integration is OFF unless SEE_INTEGRATION_ENABLED is exactly "true" or "1".
 */
import { isSeeFlagOn, readSeeOrigins, type SeeOrigins } from './contracts';

/** Matches the minimum enforced by signSeeBody / verifySeeSignature in the contracts. */
export const SEE_MIN_SECRET_LENGTH = 32;

export interface SeeConfig {
  enabled: boolean;
  /** Valid signing secrets, in the order given (the first one signs; all verify, for rotation). */
  signingSecrets: string[];
  /** Origins that are set and valid. */
  origins: Partial<SeeOrigins>;
  /** Names of origin env vars that are set but invalid (names only, never values). */
  invalidOrigins: string[];
}

type Env = Readonly<Record<string, string | undefined>>;

export function isSeeIntegrationEnabled(env: Env = process.env): boolean {
  return isSeeFlagOn(env.SEE_INTEGRATION_ENABLED);
}

/** Comma-separated secrets; blanks and anything shorter than 32 characters are ignored. */
export function parseSeeSigningSecrets(value: string | undefined): string[] {
  if (typeof value !== 'string') return [];
  return value
    .split(',')
    .map(s => s.trim())
    .filter(s => s.length >= SEE_MIN_SECRET_LENGTH);
}

export function getSeeConfig(env: Env = process.env): SeeConfig {
  const { origins, invalid } = readSeeOrigins(env, 'SEE_');
  return {
    enabled: isSeeIntegrationEnabled(env),
    signingSecrets: parseSeeSigningSecrets(env.SEE_EVENT_SIGNING_SECRETS),
    origins,
    invalidOrigins: invalid,
  };
}
