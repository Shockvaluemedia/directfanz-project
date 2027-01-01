/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { PartyView } from '../party-view';
import type { StageParty } from '../types';

jest.mock('../checkout', () => ({ TicketBuyPanel: () => <p>Buy panel</p> }));

const party = (status: string) =>
  ({
    id: 'party',
    title: 'Made-up Listen',
    status,
    scheduledAt: '2099-01-01T00:00:00.000Z',
    requiresPayment: true,
    price: 8,
    artist: { id: 'artist', displayName: 'Made-up Artist' },
  }) as unknown as StageParty;
const show = (status: string, hasTicket: boolean) =>
  render(
    <PartyView
      party={party(status)}
      artistAvatar={null}
      viewer={{ id: 'fan', role: 'FAN' } as never}
      hasTicket={hasTicket}
      canWatch={hasTicket}
    />
  );

it('tells a ticket holder a canceled party is being refunded, without counting down to it', () => {
  show('CANCELLED', true);
  expect(screen.getByText('This party was canceled.')).toBeInTheDocument();
  expect(screen.getByText(/being refunded in full/)).toBeInTheDocument();
  expect(screen.queryByText('Doors in')).not.toBeInTheDocument();
});

it('does not promise a refund to someone without a ticket', () => {
  show('CANCELLED', false);
  expect(screen.queryByText(/refunded/)).not.toBeInTheDocument();
});

it('still counts down to one that is on', () => {
  show('SCHEDULED', true);
  expect(screen.getByText('Doors in')).toBeInTheDocument();
});
