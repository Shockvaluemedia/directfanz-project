/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ManagedDrop } from '@/lib/artist-drops';
import { DropManager } from '../drop-manager';

const refresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const release: ManagedDrop = {
  id: 'd1',
  title: 'Test Song',
  description: null,
  status: 'DRAFT',
  availability: 'unavailable',
  priceType: 'FIXED',
  price: 0,
  startsAt: '2026-12-01T00:00:00.000Z',
  presaleStartsAt: null,
  endsAt: null,
  quantityLimit: null,
  memberDiscountPercent: null,
  soldCount: 0,
  locked: false,
  linkedRelease: true,
  recordingId: 'rec_1',
  ordered: false,
  soldBy: null,
  blocked: false,
  items: [],
};
const song = { id: 'c1', title: 'Final mix', type: 'AUDIO' };

const show = (drop: Partial<ManagedDrop> = {}, recordings = [song]) =>
  render(
    <DropManager drops={[{ ...release, ...drop }]} sellable={recordings} recordings={recordings} />
  );
const answer = (ok: boolean, body: unknown = {}) => {
  global.fetch = jest.fn().mockResolvedValue({ ok, json: async () => body });
};
const sent = () => JSON.parse((global.fetch as jest.Mock).mock.calls[0][1].body);

function fillIn() {
  fireEvent.click(screen.getByRole('button', { name: 'Get it ready to sell' }));
  fireEvent.change(screen.getByLabelText(/^Recording/), { target: { value: 'c1' } });
  fireEvent.change(screen.getByLabelText(/^Price/), { target: { value: '1.29' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Put on sale' }));
}

beforeEach(() => jest.clearAllMocks());

it('puts a release on sale with its recording and price', async () => {
  answer(true);
  show();
  fillIn();

  await screen.findByText('Test Song is published.');
  expect(sent()).toEqual({
    status: 'PUBLISHED',
    price: 1.29,
    contentIds: ['c1'],
    seeRecordingId: 'rec_1',
  });
  expect(refresh).toHaveBeenCalled();
});

it('keeps the form and says why when the release is not approved', async () => {
  answer(false, { error: 'Not approved yet' });
  show();
  fillIn();

  expect(await screen.findByRole('alert')).toHaveTextContent('Not approved yet');
  expect(screen.getByLabelText(/^Price/)).toHaveValue(1.29);
});

it('asks for the confirmation again when the recording changes', () => {
  show({}, [song, { ...song, id: 'c2', title: 'Other mix' }]);
  fireEvent.click(screen.getByRole('button', { name: 'Get it ready to sell' }));
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByLabelText(/^Recording/), { target: { value: 'c2' } });

  expect(screen.getByRole('checkbox')).not.toBeChecked();
});

it('sends an artist without private audio to upload it', () => {
  show({}, []);
  fireEvent.click(screen.getByRole('button', { name: 'Get it ready to sell' }));

  expect(screen.getByRole('link', { name: 'Upload the recording' })).toBeInTheDocument();
});

it('puts an ordered release back on sale without touching its price or recording', async () => {
  answer(true);
  show({ status: 'ARCHIVED', price: 1.29, ordered: true, items: [song] });
  fireEvent.click(screen.getByRole('button', { name: 'Put back on sale' }));

  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  expect(sent()).toEqual({ status: 'PUBLISHED' });
});
