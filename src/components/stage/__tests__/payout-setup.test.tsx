/**
 * @jest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { PayoutSetup } from '../payout-setup';

const answer = (ok: boolean, body: unknown) => {
  global.fetch = jest.fn().mockResolvedValue({ ok, json: async () => body }) as never;
};
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

describe('PayoutSetup', () => {
  it.each([
    ['NONE', 'Set up payouts'],
    ['STARTED', 'Continue setup'],
    ['CHECKING', 'See what Stripe needs'],
    ['HELD', 'See what Stripe needs'],
    ['READY', 'Open Stripe'],
    ['UNKNOWN', 'Try again'],
  ] as const)('offers the next step when %s', (state, button) => {
    render(<PayoutSetup state={state} startUrl='/start' />);
    expect(screen.getByRole('button', { name: button })).toBeEnabled();
  });

  it('asks the given route for a link and says why when there is none', async () => {
    answer(false, { error: 'Payouts aren’t switched on yet' });
    render(<PayoutSetup state='NONE' startUrl='/start' />);
    press('Set up payouts');
    expect(await screen.findByRole('alert')).toHaveTextContent('switched on yet');
    expect(global.fetch).toHaveBeenCalledWith('/start', { method: 'POST' });
    expect(screen.getByRole('button', { name: 'Set up payouts' })).toBeEnabled();
  });

  it('reads the rate limiter’s error too', async () => {
    answer(false, { error: { message: 'Too many requests' } });
    render(<PayoutSetup state='NONE' startUrl='/start' />);
    press('Set up payouts');
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests');
  });

  it('explains an expired link until setup is done', () => {
    const { rerender } = render(<PayoutSetup state='STARTED' startUrl='/start' linkExpired />);
    expect(screen.getByRole('status')).toHaveTextContent('expired');
    rerender(<PayoutSetup state='READY' startUrl='/start' linkExpired />);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
