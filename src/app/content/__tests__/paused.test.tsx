/**
 * @jest-environment jsdom
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import ContentPage from '../[id]/page';

const mockAccess = jest.fn();
const mockFind = jest.fn();
jest.mock('next-auth', () => ({
  getServerSession: async () => ({ user: { id: 'fan-1', role: 'FAN' } }),
}));
jest.mock('@/lib/auth', () => ({ authOptions: {} }));
jest.mock('@/lib/content-access', () => ({
  checkContentAccess: (...args: unknown[]) => mockAccess(...args),
}));
jest.mock('@/lib/database', () => ({ getCommentsByContentId: async () => [] }));
jest.mock('@/lib/prisma', () => ({
  prisma: { content: { findUnique: (...args: unknown[]) => mockFind(...args) } },
}));
jest.mock('@/components/stage/content-view', () => ({ ContentView: () => null }));
jest.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
}));

const page = () => ContentPage({ params: Promise.resolve({ id: 'audio-1' }) });
const content = { id: 'audio-1', title: 'Synthetic', visibility: 'PRIVATE', status: 'PUBLISHED' };

it('tells an owner that a release on hold is paused instead of missing', async () => {
  mockFind.mockResolvedValue(content);
  mockAccess.mockResolvedValue({ hasAccess: false, reason: 'rights_hold' });
  render(await page());
  expect(screen.getByRole('status')).toHaveTextContent('Paused for a rights review');
});

it('still hides private content from everyone else, and anything taken down', async () => {
  mockFind.mockResolvedValue(content);
  mockAccess.mockResolvedValue({ hasAccess: false, reason: 'no_subscription' });
  await expect(page()).rejects.toThrow('not found');
  mockFind.mockResolvedValue({ ...content, status: 'REJECTED' });
  mockAccess.mockResolvedValue({ hasAccess: false, reason: 'rights_hold' });
  await expect(page()).rejects.toThrow('not found');
});
