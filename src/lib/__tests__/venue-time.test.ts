import { venueLocalToInstant, VENUE_TIME_ZONES } from '@/lib/venue-time';

describe('venueLocalToInstant', () => {
  it("reads the time on the venue's clock, whatever the browser's zone", () => {
    // 8 PM in Chicago in January is 02:00 UTC the next day (CST, UTC-6).
    expect(venueLocalToInstant('2027-01-19T20:00', 'America/Chicago')?.toISOString()).toBe(
      '2027-01-20T02:00:00.000Z'
    );
    // The same wall time in New York is an hour earlier.
    expect(venueLocalToInstant('2027-01-19T20:00', 'America/New_York')?.toISOString()).toBe(
      '2027-01-20T01:00:00.000Z'
    );
  });

  it('handles daylight saving time', () => {
    // July in Chicago is CDT, UTC-5.
    expect(venueLocalToInstant('2027-07-04T21:30', 'America/Chicago')?.toISOString()).toBe(
      '2027-07-05T02:30:00.000Z'
    );
    // Phoenix has no DST: UTC-7 all year.
    expect(venueLocalToInstant('2027-07-04T21:30', 'America/Phoenix')?.toISOString()).toBe(
      '2027-07-05T04:30:00.000Z'
    );
  });

  it('refuses a time skipped when the clocks spring forward', () => {
    // Chicago skips 2:00-2:59 AM on 14 March 2027.
    expect(venueLocalToInstant('2027-03-14T02:30', 'America/Chicago')).toBeNull();
    expect(venueLocalToInstant('2027-03-14T03:30', 'America/Chicago')?.toISOString()).toBe(
      '2027-03-14T08:30:00.000Z'
    );
    // A repeated hour in the fall resolves to one real instant.
    expect(venueLocalToInstant('2027-11-07T01:30', 'America/Chicago')).not.toBeNull();
  });

  it('refuses input that is not a date and time', () => {
    expect(venueLocalToInstant('', 'UTC')).toBeNull();
    expect(venueLocalToInstant('tomorrow at 8', 'UTC')).toBeNull();
  });

  it('offers only valid zones', () => {
    for (const zone of VENUE_TIME_ZONES) {
      expect(() => new Intl.DateTimeFormat('en-US', { timeZone: zone.value })).not.toThrow();
    }
  });
});
