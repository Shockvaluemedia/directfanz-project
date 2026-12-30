/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { DropView } from '../drop-view';
import type { StageDrop } from '../types';

jest.mock('next/navigation', () => ({ usePathname: () => '/drops/drop_1' }));

const drop: StageDrop = {
  id: 'drop_1',
  artistId: 'artist_1',
  artistName: 'Synthetic Artist',
  title: 'Synthetic Single',
  description: null,
  priceType: 'FIXED',
  price: 10,
  memberPrice: null,
  memberDiscountPercent: null,
  startsAt: '2026-01-01T00:00:00.000Z',
  presaleStartsAt: null,
  endsAt: null,
  quantityLimit: null,
  remaining: null,
  itemCount: 1,
  availability: 'unavailable',
  artwork: null,
  media: { kind: 'music', format: 'Single', poster: null, runtimeSeconds: null },
};

const show = (paused: boolean) =>
  render(
    <DropView
      drop={drop}
      artistAvatar={null}
      viewer={{ signedIn: true, isFan: true, isMember: false }}
      owned
      paused={paused}
      tier={null}
    />
  );

it('tells an owner that a release on hold is paused, not lost', () => {
  show(true);
  expect(screen.getByRole('status')).toHaveTextContent('Paused for a rights review');
  expect(screen.getByRole('status')).toHaveTextContent('your purchase is safe');
  expect(screen.queryByText('Go to your library')).toBeNull();
});

it('returns the owner to the library once the hold lifts', () => {
  show(false);
  expect(screen.getByText('Go to your library')).toBeInTheDocument();
  expect(screen.queryByText('Paused for a rights review')).toBeNull();
});
