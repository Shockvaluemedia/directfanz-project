/**
 * Guards the production safety model of simulated subscriptions: simulated
 * (unpaid) ACTIVE subscriptions must stay off in production unless an operator
 * explicitly opts in, and that opt-in must be loudly logged.
 */

const ORIGINAL_ENV = process.env;

function load(env: Record<string, string | undefined>) {
  process.env = { ...ORIGINAL_ENV };
  delete process.env.ALLOW_SIMULATED_SUBSCRIPTIONS;
  delete process.env.STRIPE_SECRET_KEY;
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  let mod: typeof import('../subscription-mode');
  jest.isolateModules(() => {
    mod = require('../subscription-mode');
  });
  return mod!.simulatedSubscriptionsEnabled;
}

describe('simulatedSubscriptionsEnabled', () => {
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    process.env = ORIGINAL_ENV;
  });

  describe('production', () => {
    it('is off when the flag is unset and Stripe is not configured', () => {
      const enabled = load({ NODE_ENV: 'production' });
      expect(enabled()).toBe(false);
    });

    it('is off when the flag is unset and the Stripe key is a placeholder', () => {
      const enabled = load({ NODE_ENV: 'production', STRIPE_SECRET_KEY: 'sk_test_placeholder' });
      expect(enabled()).toBe(false);
    });

    it('is off when the flag is "false"', () => {
      const enabled = load({ NODE_ENV: 'production', ALLOW_SIMULATED_SUBSCRIPTIONS: 'false' });
      expect(enabled()).toBe(false);
    });

    it.each(['TRUE', '1', 'yes', ' true', ''])('is off for non-exact flag value %p', value => {
      const enabled = load({ NODE_ENV: 'production', ALLOW_SIMULATED_SUBSCRIPTIONS: value });
      expect(enabled()).toBe(false);
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('honours the explicit "true" override but logs a loud security error once', () => {
      const enabled = load({ NODE_ENV: 'production', ALLOW_SIMULATED_SUBSCRIPTIONS: 'true' });
      expect(enabled()).toBe(true);
      expect(enabled()).toBe(true);
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy.mock.calls[0][0]).toContain('[SECURITY] ALLOW_SIMULATED_SUBSCRIPTIONS=true');
    });

    it('does not log when simulation is off', () => {
      const enabled = load({ NODE_ENV: 'production' });
      enabled();
      expect(errorSpy).not.toHaveBeenCalled();
    });
  });

  describe('non-production', () => {
    it('auto-enables when Stripe is not configured', () => {
      expect(load({ NODE_ENV: 'development' })()).toBe(true);
    });

    it('auto-enables when the Stripe key is a placeholder', () => {
      expect(load({ NODE_ENV: 'test', STRIPE_SECRET_KEY: 'sk_test_placeholder_key' })()).toBe(true);
    });

    it('is off once a real-looking Stripe key is present', () => {
      expect(load({ NODE_ENV: 'development', STRIPE_SECRET_KEY: 'sk_test_realkey123' })()).toBe(
        false
      );
    });

    it('respects explicit "false" even without Stripe', () => {
      expect(load({ NODE_ENV: 'development', ALLOW_SIMULATED_SUBSCRIPTIONS: 'false' })()).toBe(
        false
      );
    });

    it('enables on explicit "true" without logging', () => {
      expect(
        load({
          NODE_ENV: 'development',
          ALLOW_SIMULATED_SUBSCRIPTIONS: 'true',
          STRIPE_SECRET_KEY: 'sk_test_realkey123',
        })()
      ).toBe(true);
      expect(errorSpy).not.toHaveBeenCalled();
    });
  });
});
