/** @jest-environment node */
const mockComplete = jest.fn();
const mockRefund = jest.fn();
const mockIsAdmin = jest.fn();
jest.mock('@/lib/payment-review', () => {
  class PaymentReviewError extends Error {
    constructor(
      message: string,
      readonly status: number
    ) {
      super(message);
    }
  }
  return {
    PaymentReviewError,
    completeHeldPayment: (...args: unknown[]) => mockComplete(...args),
    refundHeldPayment: (...args: unknown[]) => mockRefund(...args),
  };
});
jest.mock('@/lib/admin-moderation', () => ({ isAdminInDatabase: () => mockIsAdmin() }));
jest.mock('@/lib/api-auth', () => ({
  withAdminApi: (_request: unknown, handler: (req: unknown) => unknown) =>
    handler({ user: { id: 'admin_1' } }),
}));

import { PaymentReviewError } from '@/lib/payment-review';
import { POST } from '../route';

const call = (body: unknown) =>
  POST({ json: async () => body } as any, { params: Promise.resolve({ id: 'pur_1' }) });

beforeEach(() => {
  jest.resetAllMocks();
  mockIsAdmin.mockResolvedValue(true);
});

it('runs the chosen action once', async () => {
  expect((await call({ action: 'refund' })).status).toBe(200);
  expect(mockRefund).toHaveBeenCalledWith('pur_1', 'admin_1');
  expect(mockComplete).not.toHaveBeenCalled();
});

it('refuses someone who is no longer an admin, and unknown actions', async () => {
  expect((await call({ action: 'approve' })).status).toBe(400);
  mockIsAdmin.mockResolvedValue(false);
  expect((await call({ action: 'refund' })).status).toBe(403);
  expect(mockRefund).not.toHaveBeenCalled();
});

it('shows why a payment cannot be completed, but not internal errors', async () => {
  mockComplete.mockRejectedValue(new PaymentReviewError('This release is still paused', 409));
  const refused = await call({ action: 'complete' });
  expect([refused.status, (await refused.json()).error]).toEqual([
    409,
    'This release is still paused',
  ]);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockComplete.mockRejectedValue(new Error('secret detail'));
  const failed = await call({ action: 'complete' });
  expect(failed.status).toBe(500);
  expect((await failed.json()).error).not.toContain('secret');
});
