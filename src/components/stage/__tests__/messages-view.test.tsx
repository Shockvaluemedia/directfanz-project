/**
 * @jest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { mergeMessages, MessagesView, type StageMessage } from '../messages-view';

const me = { id: 'fan_1', role: 'FAN' };
const artist = { id: 'artist_1', displayName: 'Nova', avatar: null, role: 'ARTIST' };
const message = (id: string, minute: number, senderId = 'artist_1'): StageMessage => ({
  id,
  senderId,
  content: `Message ${id}`,
  createdAt: `2026-12-30T12:0${minute}:00.000Z`,
  readAt: null,
});

function answer(blockedReason: string | null, post: { ok: boolean; body: unknown }) {
  global.fetch = jest.fn(async (url: any, init?: any) => {
    if (init?.method === 'POST') return { ok: post.ok, json: async () => post.body };
    if (String(url).includes('conversations'))
      return { ok: true, json: async () => ({ data: { conversations: [] } }) };
    return {
      ok: true,
      json: async () => ({
        data: { messages: [message('a', 1)], conversation: { blockedReason } },
      }),
    };
  }) as any;
}

const open = () =>
  render(<MessagesView me={me} conversations={[]} contacts={[artist]} selected={artist} />);

it('keeps messages in order without repeating any', () => {
  const merged = mergeMessages([message('b', 2)], [message('a', 1), message('b', 2)]);
  expect(merged.map(item => item.id)).toEqual(['a', 'b']);
});

it('sends a message and shows it', async () => {
  answer(null, { ok: true, body: { data: message('mine', 5, 'fan_1') } });
  open();
  fireEvent.change(await screen.findByPlaceholderText('Write a message'), {
    target: { value: '  Hello  ' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('Message mine');
  const post = (global.fetch as jest.Mock).mock.calls.find(call => call[1]?.method === 'POST');
  expect(JSON.parse(post[1].body)).toEqual({ recipientId: 'artist_1', content: 'Hello' });
});

it('keeps the text and says why when a message is refused', async () => {
  answer(null, { ok: false, body: { error: 'You must be a member to message this artist' } });
  open();
  const box = await screen.findByPlaceholderText('Write a message');
  fireEvent.change(box, { target: { value: 'Hello' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('must be a member');
  expect(box).toHaveValue('Hello');
});

it('replaces the message box with the reason when the fan may not write', async () => {
  answer('You must be a member to message this artist', { ok: true, body: {} });
  open();
  await waitFor(() => expect(screen.queryByPlaceholderText('Write a message')).toBeNull());
  expect(screen.getByRole('link', { name: 'See the membership' })).toHaveAttribute(
    'href',
    '/membership/artist_1'
  );
});
