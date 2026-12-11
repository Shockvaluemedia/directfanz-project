/**
 * @jest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  BoardLocked,
  BoardView,
  ThreadView,
  type StageBoardReply,
  type StageBoardThread,
} from '../board-view';

const refresh = jest.fn();
const push = jest.fn();
jest.mock('next/navigation', () => ({
  usePathname: () => '/board/artist_1',
  useRouter: () => ({ refresh, push }),
}));

const artist = { id: 'artist_1', displayName: 'Nahvee', avatar: null };

const thread: StageBoardThread = {
  id: 'th_1',
  artistId: 'artist_1',
  title: 'Setlist ideas',
  body: 'Play the deep cuts.',
  pinned: true,
  locked: false,
  replyCount: 1,
  lastActivityAt: '2026-12-11T12:00:00.000Z',
  createdAt: '2026-12-11T11:00:00.000Z',
  author: { id: 'fan_1', displayName: 'Fan One', avatar: null, isArtist: false },
  canModerate: false,
  canRemove: false,
};

const reply: StageBoardReply = {
  id: 'r_1',
  body: 'Noted!',
  createdAt: '2026-12-11T12:00:00.000Z',
  author: { id: 'artist_1', displayName: 'Nahvee', avatar: null, isArtist: true },
  canRemove: false,
};

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = jest.fn();
});

describe('BoardLocked', () => {
  it('asks a signed-out visitor to sign in and a signed-in fan to join', () => {
    const { rerender } = render(<BoardLocked artist={artist} signedIn={false} />);
    expect(screen.getByText('This board is for members')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/auth/signin?callbackUrl=%2Fboard%2Fartist_1'
    );
    rerender(<BoardLocked artist={artist} signedIn />);
    expect(screen.getByRole('link', { name: 'Become a member' })).toHaveAttribute(
      'href',
      '/membership/artist_1'
    );
  });
});

describe('BoardView', () => {
  it('lists threads with pinned state and reply counts', () => {
    render(<BoardView artist={artist} canPost={false} threads={[thread]} nextCursor={null} />);
    expect(screen.getByRole('link', { name: /Setlist ideas/ })).toHaveAttribute(
      'href',
      '/board/artist_1/th_1'
    );
    expect(screen.getByText('Pinned')).toBeInTheDocument();
    expect(screen.getByText('1 reply')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start a thread' })).not.toBeInTheDocument();
  });

  it('posts a new thread and refreshes, or shows the error', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: false,
        json: async () => ({ success: false, error: 'You are posting too fast' }),
      })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, data: thread }) });
    render(<BoardView artist={artist} canPost threads={[]} nextCursor={null} />);
    expect(screen.getByText(/No threads yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start a thread' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Hi' } });
    fireEvent.change(screen.getByLabelText(/on your mind/), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post thread' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You are posting too fast');
    expect(refresh).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Post thread' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(global.fetch).toHaveBeenLastCalledWith(
      '/api/board/artists/artist_1/threads',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ title: 'Hi', body: 'Hello' }),
      })
    );
  });

  it('loads older threads without repeating ones already shown', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          threads: [thread, { ...thread, id: 'th_2', title: 'Older one', pinned: false }],
          nextCursor: null,
        },
      }),
    });
    render(<BoardView artist={artist} canPost={false} threads={[thread]} nextCursor='th_1' />);
    fireEvent.click(screen.getByRole('button', { name: 'Show older threads' }));
    expect(await screen.findByText('Older one')).toBeInTheDocument();
    expect(screen.getAllByText('Setlist ideas')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Show older threads' })).not.toBeInTheDocument();
  });

  it('starts paging again from a refreshed first page', () => {
    const { rerender } = render(
      <BoardView artist={artist} canPost={false} threads={[thread]} nextCursor={null} />
    );
    expect(screen.queryByRole('button', { name: 'Show older threads' })).not.toBeInTheDocument();
    // A new thread pushed the old one off the first page: older threads are reachable again.
    rerender(
      <BoardView
        artist={artist}
        canPost={false}
        threads={[{ ...thread, id: 'th_new', title: 'Brand new' }]}
        nextCursor='th_new'
      />
    );
    expect(screen.getByRole('button', { name: 'Show older threads' })).toBeInTheDocument();
  });

  it('drops an older-threads answer that arrives after the first page changed', async () => {
    let answer: (value: unknown) => void = () => undefined;
    (global.fetch as jest.Mock).mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
    const { rerender } = render(
      <BoardView artist={artist} canPost={false} threads={[thread]} nextCursor='th_1' />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show older threads' }));
    // A post refreshes the first page while the request is still out.
    rerender(
      <BoardView
        artist={artist}
        canPost={false}
        threads={[{ ...thread, id: 'th_new', title: 'Brand new' }]}
        nextCursor='th_new'
      />
    );
    answer({
      ok: true,
      json: async () => ({
        success: true,
        data: { threads: [{ ...thread, id: 'th_old', title: 'Stale page' }], nextCursor: null },
      }),
    });
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(screen.queryByText('Stale page')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show older threads' })).toBeEnabled();
  });
});

describe('ThreadView', () => {
  const view = (overrides: Partial<StageBoardThread> = {}, canPost = true) =>
    render(
      <ThreadView
        artist={artist}
        canPost={canPost}
        thread={{ ...thread, ...overrides }}
        replies={[reply]}
        nextPageHref={null}
        firstPageHref={null}
      />
    );

  it('shows the thread, replies marked by the artist, and a reply box', () => {
    view();
    expect(screen.getByRole('heading', { name: 'Setlist ideas' })).toBeInTheDocument();
    expect(screen.getByText('Noted!')).toBeInTheDocument();
    expect(screen.getAllByText('Artist').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Reply')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pin' })).not.toBeInTheDocument();
  });

  it('shows a reply posted from a full page, which lands on a later page', async () => {
    const mine = {
      ...reply,
      id: 'r_new',
      body: 'My take',
      author: { ...reply.author, id: 'fan_1', isArtist: false },
      canRemove: true,
    };
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: mine }),
    });
    render(
      <ThreadView
        artist={artist}
        canPost
        thread={thread}
        replies={[reply]}
        nextPageHref='/board/artist_1/th_1?after=r_1'
        firstPageHref={null}
      />
    );
    fireEvent.change(screen.getByLabelText('Reply'), { target: { value: 'My take' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));
    expect(await screen.findByRole('status')).toHaveTextContent('at the end of the thread');
    expect(screen.getByText('My take', { selector: 'p' })).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });

  it('does not bring back a posted reply after it is removed from the page', async () => {
    const mine = { ...reply, id: 'r_new', body: 'My take', canRemove: true };
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, data: mine }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true, data: {} }) });
    jest.spyOn(window, 'confirm').mockReturnValue(true);
    const props = { artist, canPost: true, thread, nextPageHref: null, firstPageHref: null };
    const { rerender } = render(<ThreadView {...props} replies={[reply]} />);
    fireEvent.change(screen.getByLabelText('Reply'), { target: { value: 'My take' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));
    await screen.findByRole('status');
    // The refresh puts the reply on this page, then the author removes it there.
    rerender(<ThreadView {...props} replies={[reply, mine]} />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(global.fetch).toHaveBeenLastCalledWith('/api/board/replies/r_new', expect.anything())
    );
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    rerender(<ThreadView {...props} replies={[reply]} />);
    expect(screen.queryByText('My take', { selector: 'p' })).not.toBeInTheDocument();
  });

  it('closes replies on a locked thread', () => {
    view({ locked: true });
    expect(screen.getByText('Replies are closed on this thread.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Reply')).not.toBeInTheDocument();
  });

  it('gives the artist pin and lock controls', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data: {} }),
    });
    view({ canModerate: true, canRemove: true });
    fireEvent.click(screen.getByRole('button', { name: 'Unpin' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/board/threads/th_1',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ pinned: false }) })
    );
    expect(screen.getByRole('button', { name: 'Lock replies' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove thread' })).toBeInTheDocument();
  });
});
