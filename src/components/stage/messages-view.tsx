'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { ArrowLeft } from 'lucide-react';
import type { ConversationSummary } from '@/lib/messages';
import { Artwork, Eyebrow, primaryButton, secondaryButton, StagePill } from './primitives';
import { LocalTime } from './time';

export interface MessagePerson {
  id: string;
  displayName: string;
  avatar: string | null;
  role: string;
}

export interface StageMessage {
  id: string;
  senderId: string;
  content: string;
  createdAt: string;
  readAt: string | null;
}

export interface MessagesViewProps {
  me: { id: string; role: string };
  conversations: ConversationSummary[];
  contacts: MessagePerson[];
  /** The person whose conversation is open, or null for the list alone. */
  selected: MessagePerson | null;
}

/** How often an open page asks for new messages. */
const REFRESH_MS = 8000;
const PAGE_SIZE = 50;
/** Same as LIST_PAGE_SIZE in src/lib/messages.ts, which only the server can import. */
const LIST_PAGE_SIZE = 100;
const MAX_LENGTH = 1000;

/** Runs `task` on a timer, skipping while the tab is hidden. */
function useRefresh(task: () => void, every = REFRESH_MS) {
  const latest = useRef(task);
  latest.current = task;
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') latest.current();
    }, every);
    return () => clearInterval(timer);
  }, [every]);
}

/** The words of an API error: routes send a string, the rate limiter an object. */
function errorText(json: any): string | null {
  const error = json?.error;
  if (typeof error === 'string') return error;
  return typeof error?.message === 'string' ? error.message : null;
}

/** Adds newly loaded messages to the ones shown, oldest first, none twice. */
export function mergeMessages(shown: StageMessage[], loaded: StageMessage[]): StageMessage[] {
  const byId = new Map(shown.map(message => [message.id, message]));
  loaded.forEach(message => byId.set(message.id, message));
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

function Avatar({ person }: { person: MessagePerson }) {
  return (
    <span className='h-11 w-11 shrink-0 overflow-hidden rounded-full border border-stage-line'>
      {person.avatar ? (
        <Artwork src={person.avatar} name={person.displayName} rounded='rounded-full' />
      ) : (
        <span
          aria-hidden
          className='flex h-full w-full items-center justify-center bg-stage-raised font-semibold text-stage-muted'
        >
          {person.displayName.charAt(0).toUpperCase()}
        </span>
      )}
    </span>
  );
}

const row = (active: boolean) =>
  clsx(
    'flex w-full items-center gap-3 rounded-media border p-3 text-left transition-colors duration-200 ease-stage',
    active
      ? 'border-stage-pulse/50 bg-stage-raised'
      : 'border-stage-line bg-stage-surface hover:border-stage-line-strong'
  );

function ConversationList({ me, conversations, contacts, selected }: MessagesViewProps) {
  const known = new Set(conversations.map(conversation => conversation.person.id));
  const fresh = contacts.filter(person => !known.has(person.id));
  return (
    <nav aria-label='Conversations' className='space-y-8'>
      {conversations.length > 0 && (
        <ul className='space-y-2'>
          {conversations.map(({ person, lastMessage, unreadCount }) => (
            <li key={person.id}>
              <Link
                href={`/messages?with=${person.id}`}
                aria-current={person.id === selected?.id ? 'page' : undefined}
                className={row(person.id === selected?.id)}
              >
                <Avatar person={person} />
                <span className='min-w-0 flex-1'>
                  <span className='flex items-center justify-between gap-2'>
                    <span className='truncate font-semibold text-stage-text'>
                      {person.displayName}
                    </span>
                    {unreadCount > 0 && person.id !== selected?.id && (
                      <StagePill tone='pulse'>{unreadCount} new</StagePill>
                    )}
                  </span>
                  <span className='mt-0.5 block truncate text-sm text-stage-muted'>
                    {lastMessage.mine ? 'You: ' : ''}
                    {lastMessage.content}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {fresh.length > 0 && (
        <section>
          <Eyebrow>{me.role === 'ARTIST' ? 'Your members' : 'Your artists'}</Eyebrow>
          <ul className='mt-3 space-y-2'>
            {fresh.map(person => (
              <li key={person.id}>
                <Link
                  href={`/messages?with=${person.id}`}
                  aria-current={person.id === selected?.id ? 'page' : undefined}
                  className={row(person.id === selected?.id)}
                >
                  <Avatar person={person} />
                  <span className='truncate font-semibold text-stage-text'>
                    {person.displayName}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {conversations.length === 0 && fresh.length === 0 && (
        <div className='rounded-media border border-stage-line bg-stage-surface p-6'>
          <p className='font-semibold text-stage-text'>No messages yet</p>
          <p className='mt-2 text-sm text-stage-muted'>
            {me.role === 'ARTIST'
              ? 'When fans join your membership, you can message them here.'
              : "Join an artist's membership to message them directly."}
          </p>
          {me.role === 'FAN' && (
            <Link href='/community' className={clsx(secondaryButton, 'mt-5')}>
              Find artists
            </Link>
          )}
        </div>
      )}
    </nav>
  );
}

/** One conversation. Mount it with the person's id as key. */
function Conversation({
  me,
  person,
  onChange,
}: {
  me: MessagesViewProps['me'];
  person: MessagePerson;
  /** Called when messages were read or sent, so the list can catch up. */
  onChange: () => void;
}) {
  const [messages, setMessages] = useState<StageMessage[] | null>(null);
  // The same list, for requests that finish after the render that started them.
  const shown = useRef<StageMessage[]>([]);
  const show = useCallback((next: StageMessage[]) => {
    shown.current = next;
    setMessages(next);
  }, []);
  const [hasOlder, setHasOlder] = useState(false);
  const [blockedReason, setBlockedReason] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);

  const load = useCallback(
    async (before?: string) => {
      const query = new URLSearchParams({ conversationWith: person.id, limit: String(PAGE_SIZE) });
      if (before) query.set('before', before);
      const response = await fetch(`/api/messages?${query}`);
      if (!response.ok) throw new Error('load failed');
      const { data } = (await response.json()) as {
        data: { messages: StageMessage[]; conversation: { blockedReason: string | null } };
      };
      return data;
    },
    [person.id]
  );

  const refresh = useCallback(async () => {
    try {
      const data = await load();
      const known = new Set(shown.current.map(message => message.id));
      const continues = data.messages.some(message => known.has(message.id));
      if (data.messages.length === PAGE_SIZE && !continues) {
        // The first load, or more than a page arrived since the last one. Start
        // from the newest page, so "Show older" leads back without a gap.
        show(data.messages);
        setHasOlder(true);
      } else {
        show(mergeMessages(shown.current, data.messages));
      }
      setBlockedReason(data.conversation.blockedReason);
      setError(null);
    } catch {
      setError('Could not load messages. Trying again soon.');
    }
  }, [load, show]);

  useEffect(() => {
    void refresh().then(onChange);
    // Opening the conversation marks it read; refresh the list once after that.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);
  useRefresh(refresh);

  const newestId = messages?.[messages.length - 1]?.id;
  useEffect(() => {
    const box = scroller.current;
    if (newestId && box) box.scrollTop = box.scrollHeight;
  }, [newestId]);

  async function showOlder() {
    const oldest = messages?.[0];
    if (!oldest) return;
    setBusy(true);
    try {
      const data = await load(oldest.id);
      show(mergeMessages(shown.current, data.messages));
      setHasOlder(data.messages.length === PAGE_SIZE);
    } catch {
      setError('Could not load older messages. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const content = text.trim();
    if (!content || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipientId: person.id, content }),
      });
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        setError(errorText(json) ?? 'Your message was not sent. Try again.');
        return;
      }
      show(mergeMessages(shown.current, [json.data]));
      // Keep anything written while this one was being sent.
      setText(current => (current === text ? '' : current));
      onChange();
    } catch {
      setError('Your message was not sent. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label={`Conversation with ${person.displayName}`}
      className='flex h-[70vh] min-h-[28rem] flex-col rounded-media border border-stage-line bg-stage-surface'
    >
      <header className='flex items-center gap-3 border-b border-stage-line p-4'>
        <Link
          href='/messages'
          aria-label='All conversations'
          className='inline-flex h-11 w-11 items-center justify-center text-stage-muted hover:text-stage-text lg:hidden'
        >
          <ArrowLeft aria-hidden className='h-5 w-5' />
        </Link>
        <Avatar person={person} />
        <h2 className='min-w-0 truncate text-lg font-semibold text-stage-text'>
          {person.role === 'ARTIST' ? (
            <Link href={`/membership/${person.id}`} className='hover:text-stage-pulse'>
              {person.displayName}
            </Link>
          ) : (
            person.displayName
          )}
        </h2>
      </header>

      <div ref={scroller} className='flex-1 space-y-3 overflow-y-auto p-4' aria-live='polite'>
        {hasOlder && (
          <button type='button' className={secondaryButton} onClick={showOlder} disabled={busy}>
            Show older messages
          </button>
        )}
        {messages === null && !error && <p className='text-stage-muted'>Loading messages…</p>}
        {messages?.length === 0 && (
          <p className='text-stage-muted'>No messages with {person.displayName} yet.</p>
        )}
        {messages?.map(message => {
          const mine = message.senderId === me.id;
          return (
            <div key={message.id} className={clsx('flex', mine && 'justify-end')}>
              <div
                className={clsx(
                  'max-w-[85%] rounded-media px-4 py-3 sm:max-w-[70%]',
                  mine ? 'bg-stage-pulse text-stage-ink' : 'bg-stage-raised text-stage-text'
                )}
              >
                <span className='sr-only'>{mine ? 'You' : person.displayName}: </span>
                <p className='whitespace-pre-line break-words'>{message.content}</p>
                <LocalTime
                  iso={message.createdAt}
                  className={clsx('mt-1 block text-xs', mine ? '' : 'text-stage-muted')}
                />
              </div>
            </div>
          );
        })}
      </div>

      <div className='border-t border-stage-line p-4'>
        {error && (
          <p role='alert' className='mb-3 text-sm text-stage-ember'>
            {error}
          </p>
        )}
        {blockedReason ? (
          <p className='text-sm text-stage-muted'>
            {blockedReason}.{' '}
            {person.role === 'ARTIST' && (
              <Link href={`/membership/${person.id}`} className='text-stage-pulse underline'>
                See the membership
              </Link>
            )}
          </p>
        ) : (
          <form onSubmit={submit} className='flex items-end gap-3'>
            <label className='flex-1'>
              <span className='sr-only'>Message {person.displayName}</span>
              <textarea
                className='block w-full resize-none rounded-control border border-stage-line-strong bg-stage-ink px-4 py-3 text-stage-text placeholder:text-stage-subtle focus:border-stage-pulse focus:outline-none'
                rows={2}
                maxLength={MAX_LENGTH}
                placeholder='Write a message'
                value={text}
                onChange={event => setText(event.target.value)}
              />
            </label>
            <button type='submit' className={primaryButton} disabled={busy || !text.trim()}>
              {busy ? 'Sending…' : 'Send'}
            </button>
          </form>
        )}
      </div>
    </section>
  );
}

/** Direct messages: the list on the left, the open conversation beside it. */
export function MessagesView(props: MessagesViewProps) {
  const { me, selected } = props;
  const [lists, setLists] = useState({
    conversations: props.conversations,
    contacts: props.contacts,
  });
  const [limit, setLimit] = useState(LIST_PAGE_SIZE);
  const hasMore = Math.max(lists.conversations.length, lists.contacts.length) >= limit;

  const refreshList = useCallback(async () => {
    try {
      const response = await fetch(`/api/messages/conversations?limit=${limit}`);
      if (!response.ok) return;
      const json = (await response.json()) as { data: typeof lists };
      setLists(json.data);
    } catch {
      // The list keeps what it has and tries again on the next refresh.
    }
  }, [limit]);
  useEffect(() => {
    // The server already sent the first page.
    if (limit > LIST_PAGE_SIZE) void refreshList();
  }, [limit, refreshList]);
  // The open conversation already asks for its own messages.
  useRefresh(refreshList, selected ? REFRESH_MS * 3 : REFRESH_MS);

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-6xl px-4 pb-20 pt-8 sm:px-6 lg:px-8'>
        <Link
          href='/dashboard'
          className='inline-flex min-h-11 items-center gap-2 text-sm text-stage-muted hover:text-stage-text'
        >
          <ArrowLeft aria-hidden className='h-4 w-4' /> Dashboard
        </Link>
        <h1 className='stage-display mt-6 text-[clamp(2.25rem,6vw,4.5rem)] text-stage-text'>
          Messages
        </h1>
        <div className='mt-8 grid gap-6 lg:grid-cols-[20rem_1fr]'>
          <div className={clsx(selected && 'hidden lg:block')}>
            <ConversationList me={me} selected={selected} {...lists} />
            {hasMore && (
              <button
                type='button'
                className={clsx(secondaryButton, 'mt-4 w-full')}
                onClick={() => setLimit(limit + LIST_PAGE_SIZE)}
              >
                Show more people
              </button>
            )}
          </div>
          {selected ? (
            <Conversation key={selected.id} me={me} person={selected} onChange={refreshList} />
          ) : (
            lists.conversations.length + lists.contacts.length > 0 && (
              <p className='hidden text-stage-muted lg:block'>Choose someone to message.</p>
            )
          )}
        </div>
      </div>
    </div>
  );
}
