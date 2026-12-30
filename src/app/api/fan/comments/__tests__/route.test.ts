import { NextRequest } from 'next/server';
import { getServerSession } from 'next-auth';
import { checkContentAccess } from '@/lib/content-access';
import { createComment, getCommentsByContentId } from '@/lib/database';
import { notifyContentComment } from '@/lib/notifications';
import { prisma } from '@/lib/prisma';
import { GET, POST } from '../route';
import { DELETE, PUT } from '../[id]/route';

jest.mock('next-auth', () => ({ getServerSession: jest.fn() }));
jest.mock('@/lib/auth', () => ({ authOptions: { secret: 'test' } }));
jest.mock('@/lib/content-access', () => ({ checkContentAccess: jest.fn() }));
jest.mock('@/lib/database', () => ({
  createComment: jest.fn(),
  getCommentsByContentId: jest.fn(),
}));
jest.mock('@/lib/notifications', () => ({ notifyContentComment: jest.fn() }));
jest.mock('@/lib/validations', () => jest.requireActual('@/lib/validations'));

const session = getServerSession as jest.Mock;
const access = checkContentAccess as jest.Mock;
const db = prisma as any;
const CONTENT = '3f2b8c1e-8a55-4d0e-9d38-0c3f5b1a7e42';
const url = 'http://localhost/api/fan/comments';
const props = { params: Promise.resolve({ id: 'c_1' }) };

const as = (id: string, role = 'FAN') =>
  session.mockResolvedValue({ user: { id, role, name: 'Fan', email: 'fan@test.local' } });
const post = (body: unknown) =>
  POST(new NextRequest(url, { method: 'POST', body: JSON.stringify(body) }));

beforeEach(() => {
  jest.clearAllMocks();
  as('fan_1');
  access.mockResolvedValue({ hasAccess: true, reason: 'subscription' });
  (notifyContentComment as jest.Mock).mockResolvedValue(undefined);
  db.comments = { findUnique: jest.fn(), update: jest.fn(), delete: jest.fn() };
  db.comments.findUnique.mockResolvedValue({ fanId: 'fan_1', content: { artistId: 'artist_1' } });
});

describe('reading and adding comments', () => {
  it('reads the session with the app options, which carry the user id', async () => {
    (getCommentsByContentId as jest.Mock).mockResolvedValue([{ id: 'c_1' }]);
    const response = await GET(new NextRequest(`${url}?contentId=${CONTENT}`));
    expect(response.status).toBe(200);
    expect(session).toHaveBeenCalledWith({ secret: 'test' });
  });

  it('refuses a signed-out visitor and a missing content id', async () => {
    expect((await GET(new NextRequest(url))).status).toBe(400);
    session.mockResolvedValue(null);
    expect((await GET(new NextRequest(`${url}?contentId=${CONTENT}`))).status).toBe(401);
  });

  it('hides comments from someone who cannot open the content', async () => {
    access.mockResolvedValue({ hasAccess: false, reason: 'no_subscription' });
    expect((await GET(new NextRequest(`${url}?contentId=${CONTENT}`))).status).toBe(403);
    expect((await post({ contentId: CONTENT, text: 'Hi' })).status).toBe(403);
    expect(getCommentsByContentId).not.toHaveBeenCalled();
    expect(createComment).not.toHaveBeenCalled();
  });

  it('saves a comment on content with a UUID', async () => {
    (createComment as jest.Mock).mockResolvedValue({ id: 'c_1' });
    expect((await post({ contentId: CONTENT, text: 'Great' })).status).toBe(201);
    expect(createComment).toHaveBeenCalledWith({
      contentId: CONTENT,
      fanId: 'fan_1',
      text: 'Great',
    });
    expect(notifyContentComment).toHaveBeenCalledWith(CONTENT, 'Great', 'fan_1', 'Fan');
  });

  it('reports a saved comment as saved when the email fails', async () => {
    (createComment as jest.Mock).mockResolvedValue({ id: 'c_1' });
    (notifyContentComment as jest.Mock).mockRejectedValue(new Error('mail down'));
    expect((await post({ contentId: CONTENT, text: 'Great' })).status).toBe(201);
  });

  it('refuses an empty comment', async () => {
    const response = await post({ contentId: CONTENT, text: '' });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe('Comment cannot be empty');
  });
});

describe('changing and removing comments', () => {
  const remove = () => DELETE(new NextRequest(`${url}/c_1`, { method: 'DELETE' }), props);
  const edit = () =>
    PUT(new NextRequest(`${url}/c_1`, { method: 'PUT', body: '{"text":"New"}' }), props);

  it.each([
    ['the author', 'fan_1', 'FAN', 200],
    ['the artist whose content it is on', 'artist_1', 'ARTIST', 200],
    ['an admin', 'admin_1', 'ADMIN', 200],
    ['another fan', 'fan_2', 'FAN', 403],
    ['another artist', 'artist_2', 'ARTIST', 403],
  ])('removal by %s', async (_who, id, role, status) => {
    as(id, role);
    expect((await remove()).status).toBe(status);
    expect(db.comments.delete).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  it('only lets the author change the words', async () => {
    db.comments.update.mockResolvedValue({ id: 'c_1', text: 'New' });
    expect((await edit()).status).toBe(200);
    as('admin_1', 'ADMIN');
    expect((await edit()).status).toBe(403);
    expect(db.comments.update).toHaveBeenCalledTimes(1);
  });
});
