/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { EventView, venueTime, type StageEvent } from '../event-view';

jest.mock('next/navigation', () => ({ usePathname: () => '/events/ev_1' }));

const base: StageEvent = {
  id: 'ev_1',
  title: 'Nahvee live',
  description: 'Full band.',
  venueName: 'The Hall',
  address: null,
  city: 'Chicago',
  startsAt: '2030-01-20T02:00:00.000Z',
  timezone: 'America/Chicago',
  ticketPrice: 25,
  salesStartAt: null,
  presaleStartsAt: null,
  status: 'PUBLISHED',
  availability: 'on_sale',
  ticketsLeft: 10,
};
const fan = { signedIn: true, isFan: true, isMember: false };

function show(overrides: Partial<StageEvent> = {}, extra: Partial<React.ComponentProps<typeof EventView>> = {}) {
  return render(
    <EventView event={{ ...base, ...overrides }} artistName='Nahvee' artistAvatar={null} viewer={fan} ticketCodes={[]} {...extra} />
  );
}

describe('EventView', () => {
  it('shows the time in the venue time zone', () => {
    expect(venueTime(base.startsAt, base.timezone)).toContain('Saturday, January 19');
    expect(venueTime(base.startsAt, base.timezone)).toContain('8:00');
  });

  it('offers a ticket and warns when few are left', () => {
    show();
    expect(screen.getByRole('button', { name: /Get a ticket · \$25/ })).toBeInTheDocument();
    expect(screen.getByText('10 tickets left')).toBeInTheDocument();
  });

  it('shows the door code instead of a buy button to a ticket holder', () => {
    show({}, { ticketCodes: ['pur_abc'] });
    expect(screen.getByText('pur_abc')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Get a ticket/ })).toBeNull();
  });

  it('tells a ticket holder a canceled show was canceled instead of showing door codes', () => {
    show({ status: 'CANCELED', availability: 'unavailable' }, { ticketCodes: ['pur_abc'] });
    expect(screen.getByText('This show was canceled.')).toBeInTheDocument();
    expect(screen.queryByText('pur_abc')).toBeNull();
    expect(screen.getByText(/will not be scanned at the door/)).toBeInTheDocument();
  });

  it('shows no countdown for a show that has already started', () => {
    show({ availability: 'ended', startsAt: '2026-01-01T02:00:00.000Z' });
    expect(screen.queryByText('Doors in')).toBeNull();
    expect(screen.queryByText('Doors are open')).toBeNull();
    expect(screen.getByText('Ticket sales have closed.')).toBeInTheDocument();
  });

  it('shows every code when the fan holds more than one ticket', () => {
    show({}, { ticketCodes: ['pur_abc', 'pur_def'] });
    expect(screen.getByText('You have 2 tickets')).toBeInTheDocument();
    expect(screen.getByText('pur_abc')).toBeInTheDocument();
    expect(screen.getByText('pur_def')).toBeInTheDocument();
  });

  it('says sold out, closed and canceled plainly', () => {
    const { unmount } = show({ availability: 'sold_out' });
    expect(screen.getByText('Sold out.')).toBeInTheDocument();
    unmount();
    show({ status: 'CANCELED', availability: 'unavailable' });
    expect(screen.getByText('This show was canceled.')).toBeInTheDocument();
  });

  it('keeps a presale to members', () => {
    const presale = {
      availability: 'presale' as const,
      salesStartAt: '2030-01-10T18:00:00.000Z',
      presaleStartsAt: '2030-01-08T18:00:00.000Z',
    };
    const { unmount } = show(presale);
    expect(screen.getByText('Members presale is on now')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Get a ticket/ })).toBeNull();
    unmount();
    show(presale, { viewer: { ...fan, isMember: true } });
    expect(screen.getByRole('button', { name: /Get a ticket/ })).toBeInTheDocument();
  });
});
