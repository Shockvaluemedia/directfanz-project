/**
 * Simulated subscriptions let fans exercise the full subscribe / content-access
 * flow before real Stripe billing is configured.
 *
 * Safety model:
 * - production (NODE_ENV=production) -> **never**, whatever the flag says, so a
 *   stray env var can't grant free ACTIVE subscriptions. If the flag is set to
 *   `true` there, the first evaluation logs a loud server error so the
 *   misconfiguration shows up in logs/alerts.
 * - `ALLOW_SIMULATED_SUBSCRIPTIONS=true`  -> enabled outside production.
 * - `ALLOW_SIMULATED_SUBSCRIPTIONS=false` -> disabled everywhere.
 * - unset, outside production -> auto-enables only while Stripe is not really
 *   set up (no secret key, or a placeholder one), so local/dev work needs no
 *   extra config.
 *
 * Once real Stripe keys are present (non-production, unset flag) this returns
 * false and the normal checkout path (and the Stripe-onboarding requirement)
 * applies.
 */
let productionOverrideWarned = false;

export function simulatedSubscriptionsEnabled(): boolean {
  const flag = process.env.ALLOW_SIMULATED_SUBSCRIPTIONS;

  if (process.env.NODE_ENV === 'production') {
    if (flag === 'true' && !productionOverrideWarned) {
      productionOverrideWarned = true;
      console.error(
        '[SECURITY] ALLOW_SIMULATED_SUBSCRIPTIONS=true is ignored in production: ' +
          'simulated subscriptions are always off there. Remove the variable.'
      );
    }
    return false;
  }

  if (flag === 'true') return true;
  if (flag === 'false') return false;

  const key = process.env.STRIPE_SECRET_KEY || '';
  return key === '' || key.includes('placeholder');
}
