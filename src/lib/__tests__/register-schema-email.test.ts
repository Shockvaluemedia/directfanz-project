/**
 * Registration stores a normalised address, so case variants of one email
 * can't become separate accounts that share sign-in limits.
 */
// The shared test setup mocks @/lib/validations; this test needs the real schema.
const { registerSchema } = jest.requireActual<typeof import('@/lib/validations')>('@/lib/validations');

describe('registerSchema email', () => {
  it('trims and lower-cases the address', () => {
    const parsed = registerSchema.parse({
      email: '  Fan@Example.COM ',
      password: 'correct-horse-battery',
      displayName: 'Fan',
    });
    expect(parsed.email).toBe('fan@example.com');
  });

  it('still rejects an invalid address', () => {
    expect(() =>
      registerSchema.parse({ email: 'not-an-email', password: 'correct-horse-battery', displayName: 'Fan' })
    ).toThrow();
  });
});
