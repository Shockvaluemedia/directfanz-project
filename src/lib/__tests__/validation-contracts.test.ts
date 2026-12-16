jest.unmock('@/lib/validations');
import { createContentSchema, updateContentSchema, userProfileSchema } from '@/lib/validations';

describe('validation contracts', () => {
  it('defaults visibility only when creating content', () => {
    expect(createContentSchema.shape.isPublic.parse(undefined)).toBe(false);
    expect(updateContentSchema.parse({ title: 'Revised' })).toEqual({ title: 'Revised' });
    expect(updateContentSchema.parse({ isPublic: false })).toEqual({ isPublic: false });
    expect(updateContentSchema.parse({ isPublic: true })).toEqual({ isPublic: true });
  });

  it('validates each social link and reports its field path', () => {
    const profile = { displayName: 'Test artist', socialLinks: { music: 'https://example.test' } };
    expect(userProfileSchema.parse(profile)).toEqual(profile);
    const result = userProfileSchema.safeParse({ ...profile, socialLinks: { music: 'invalid' } });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0].path).toEqual(['socialLinks', 'music']);
  });
});
