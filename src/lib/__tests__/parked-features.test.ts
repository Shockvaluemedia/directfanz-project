import { isFeatureParked, parkedFeatureForPath } from '@/lib/parked-features';

describe('parked features', () => {
  it('parks campaigns, AI, media optimisation and playlists by default', () => {
    expect(parkedFeatureForPath('/campaigns', '')).toBe('campaigns');
    expect(parkedFeatureForPath('/campaigns/abc', '')).toBe('campaigns');
    expect(parkedFeatureForPath('/dashboard/artist/campaigns/create', '')).toBe('campaigns');
    expect(parkedFeatureForPath('/api/challenges/c-1/leaderboard', '')).toBe('campaigns');
    expect(parkedFeatureForPath('/api/fan/campaigns', '')).toBe('campaigns');
    expect(parkedFeatureForPath('/api/fan/submissions', '')).toBe('campaigns');
    expect(parkedFeatureForPath('/api/ai/revenue', '')).toBe('ai');
    expect(parkedFeatureForPath('/api/content/optimize', '')).toBe('optimization');
    expect(parkedFeatureForPath('/playlists', '')).toBe('playlists');
  });

  it('parks in-person events until switched on', () => {
    expect(parkedFeatureForPath('/events/ev-1', '')).toBe('events');
    expect(parkedFeatureForPath('/api/events/ev-1', '')).toBe('events');
    expect(parkedFeatureForPath('/api/artist/events/ev-1/checkin', '')).toBe('events');
    expect(parkedFeatureForPath('/dashboard/artist/events', '')).toBe('events');
    expect(parkedFeatureForPath('/api/artist/events', 'events')).toBeNull();
    // Paths that only share a prefix are not caught.
    expect(parkedFeatureForPath('/api/eventsfeed', '')).toBeNull();
    expect(isFeatureParked('events', '')).toBe(true);
    expect(isFeatureParked('events', 'events')).toBe(false);
  });

  it('parks fan discussion boards until switched on', () => {
    expect(parkedFeatureForPath('/board/artist-1', '')).toBe('discussions');
    expect(parkedFeatureForPath('/board/artist-1/thread-1', '')).toBe('discussions');
    expect(parkedFeatureForPath('/api/board/artists/artist-1/threads', '')).toBe('discussions');
    expect(parkedFeatureForPath('/api/board/replies/r-1', '')).toBe('discussions');
    expect(parkedFeatureForPath('/api/board/threads/t-1', 'discussions')).toBeNull();
    expect(parkedFeatureForPath('/boardroom', '')).toBeNull();
    expect(isFeatureParked('discussions', '')).toBe(true);
  });

  it('leaves the launch paths alone', () => {
    for (const path of [
      '/',
      '/community',
      '/api/community',
      '/api/drops/d-1',
      '/api/parties',
      '/api/fan/subscriptions',
      '/api/content/upload',
      '/dashboard/artist',
      '/dashboard/fan',
      // Same start, different path: must not match a parked prefix.
      '/campaignsx',
      '/api/aircraft',
    ]) {
      expect(parkedFeatureForPath(path, '')).toBeNull();
    }
  });

  it('switches a group back on through the setting', () => {
    expect(parkedFeatureForPath('/campaigns', 'campaigns')).toBeNull();
    expect(parkedFeatureForPath('/api/challenges', ' Campaigns , playlists')).toBeNull();
    expect(parkedFeatureForPath('/playlists', 'campaigns,playlists')).toBeNull();
    expect(parkedFeatureForPath('/api/ai', 'campaigns,playlists')).toBe('ai');

    expect(isFeatureParked('campaigns', undefined)).toBe(true);
    expect(isFeatureParked('campaigns', 'campaigns')).toBe(false);
    expect(isFeatureParked('ai', 'campaigns')).toBe(true);
  });
});
