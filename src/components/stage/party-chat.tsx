'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { primaryButton } from './primitives';

const LIVE_POLL_MS = 3000;
const WAITING_POLL_MS = 15_000;

interface ChatMessage {
  id: string;
  senderName: string;
  message: string;
  createdAt: string;
  sender: { displayName: string; role: string } | null;
}

export interface PartyChatProps {
  streamId: string;
  signedIn: boolean;
  /** The party's status when the page loaded; the chat follows it from there. */
  status: string;
}

/** The party's chat. It checks for new messages while the party is on. */
export function PartyChat({ streamId, signedIn, status: initialStatus }: PartyChatProps) {
  const [status, setStatus] = useState(initialStatus);
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  // New messages are taken only while the party is live.
  const live = status === 'LIVE';
  const canceled = status === 'CANCELLED';
  const over = status === 'ENDED' || canceled;
  const url = `/api/livestream/${streamId}/chat`;

  const load = useCallback(async () => {
    try {
      const response = await fetch(`${url}?limit=50`, { cache: 'no-store' });
      if (!response.ok) return;
      const { data } = await response.json();
      setMessages(data.messages);
      setStatus(data.status);
    } catch {
      // The next check tries again.
    }
  }, [url]);

  useEffect(() => {
    void load();
    // An ended party is still checked: a broadcast that dropped can come back.
    if (canceled) return;
    const timer = setInterval(
      () => {
        if (!document.hidden) void load();
      },
      live ? LIVE_POLL_MS : WAITING_POLL_MS
    );
    return () => clearInterval(timer);
  }, [load, live, canceled]);

  // Keep the newest message in view, moving only the chat and not the page.
  const newest = messages?.at(-1)?.id;
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [newest]);

  const send = async (event: FormEvent) => {
    event.preventDefault();
    const message = draft.trim();
    if (!message || sending) return;
    setSending(true);
    setError(null);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error?.message);
      }
      setDraft('');
      await load();
    } catch (cause) {
      setError((cause as Error).message || 'Your message was not sent. Try again.');
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      aria-label='Chat'
      className='flex h-[28rem] flex-col rounded-media border border-stage-line bg-stage-surface lg:h-full lg:max-h-[36rem]'
    >
      <h2 className='border-b border-stage-line px-5 py-4 font-semibold text-stage-text'>Chat</h2>
      <ol
        ref={list}
        role='log'
        className='flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 py-4 text-sm'
      >
        {messages?.length === 0 && (
          <li className='text-stage-muted'>
            {live ? 'No messages yet. Say hello.' : 'No messages.'}
          </li>
        )}
        {messages?.map(message => (
          <li key={message.id} className='break-words'>
            <span
              className={`font-semibold ${message.sender?.role === 'ARTIST' ? 'text-stage-ember' : 'text-stage-text'}`}
            >
              {message.sender?.displayName ?? message.senderName}
              {message.sender?.role === 'ARTIST' && (
                <span className='ml-1 text-xs font-medium'>(artist)</span>
              )}
            </span>{' '}
            <span className='text-stage-muted'>{message.message}</span>
          </li>
        ))}
      </ol>
      <div className='border-t border-stage-line p-4'>
        {!live ? (
          <p className='text-sm text-stage-muted'>
            {over ? 'This party is over.' : 'Chat opens when the artist goes live.'}
          </p>
        ) : signedIn ? (
          <form onSubmit={send} className='flex gap-2'>
            <input
              value={draft}
              onChange={event => setDraft(event.target.value)}
              maxLength={500}
              aria-label='Message'
              placeholder='Say something'
              className='min-h-11 min-w-0 flex-1 rounded-control border border-stage-line-strong bg-stage-ink px-3 text-sm text-stage-text placeholder:text-stage-subtle focus:border-stage-pulse focus:outline-none'
            />
            <button type='submit' disabled={sending || !draft.trim()} className={primaryButton}>
              Send
            </button>
          </form>
        ) : (
          <p className='text-sm text-stage-muted'>
            <Link
              href={`/auth/signin?callbackUrl=/stream/${streamId}`}
              className='font-semibold text-stage-pulse hover:underline'
            >
              Sign in
            </Link>{' '}
            to join the chat.
          </p>
        )}
        {error && (
          <p role='alert' className='mt-2 text-sm text-stage-ember'>
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
