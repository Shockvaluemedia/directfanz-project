// Mock dependencies first
jest.mock('@/lib/artist-stripe-account', () => ({
  onArtistAccount: jest.fn(async (artistId: string) => {
    if (!artistId) throw new Error('No artist given');
    return { stripeAccount: 'acct_artist' };
  }),
}));
jest.mock('@/lib/prisma', () => ({
  prisma: {
    subscriptions: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
      aggregate: jest.fn(),
    },
    payment_failures: {
      findMany: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    payment_failures: { count: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn().mockResolvedValue(1),
  },
}));

jest.mock('@/lib/stripe', () => ({
  stripe: {
    invoices: {
      retrieveUpcoming: jest.fn(),
      retrieve: jest.fn(),
    },
    subscriptions: {
      retrieve: jest.fn(),
      cancel: jest.fn(),
    },
  },
}));

jest.mock('@/lib/notifications', () => ({
  sendEmail: jest.fn(),
}));

import {
  getUpcomingInvoices,
  processBillingRenewals,
  processFailedPaymentRetries,
  sendBillingReminders,
  getBillingCycleStats,
} from '../billing-cycle';
import { prisma } from '@/lib/prisma';
import { stripe } from '@/lib/stripe';
import { sendEmail } from '@/lib/notifications';
import { Decimal } from '@prisma/client/runtime/library';

const mockPrisma = prisma as jest.Mocked<typeof prisma>;
const mockStripe = stripe as jest.Mocked<typeof stripe>;
const mockSendEmail = sendEmail as jest.MockedFunction<typeof sendEmail>;

describe('Billing Cycle Functions', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000';
  });

  afterEach(() => {
    delete process.env.NEXT_PUBLIC_APP_URL;
  });

  describe('getUpcomingInvoices', () => {
    it('should retrieve upcoming invoices for active subscriptions', async () => {
      const mockSubscriptions = [
        {
          id: 'sub1',
          stripeSubscriptionId: 'stripe_sub1',
          artistId: 'artist1',
          fan: { id: 'fan1' },
          tier: { artist: { id: 'artist1' } },
        },
        {
          id: 'sub2',
          stripeSubscriptionId: 'stripe_sub2',
          artistId: 'artist1',
          fan: { id: 'fan2' },
          tier: { artist: { id: 'artist2' } },
        },
      ];

      const mockUpcomingInvoice1 = {
        amount_due: 1000, // $10.00
        due_date: 1640995200,
        period_start: 1640995200,
        period_end: 1643673600,
        lines: {
          data: [{ proration: false, amount: 1000 }],
        },
      };

      const mockUpcomingInvoice2 = {
        amount_due: 2000, // $20.00
        due_date: 1640995200,
        period_start: 1640995200,
        period_end: 1643673600,
        lines: {
          data: [
            { proration: true, amount: 500 }, // $5.00 proration
            { proration: false, amount: 1500 },
          ],
        },
      };

      mockPrisma.subscriptions.findMany.mockResolvedValue(mockSubscriptions as any);
      mockStripe.invoices.retrieveUpcoming
        .mockResolvedValueOnce(mockUpcomingInvoice1 as any)
        .mockResolvedValueOnce(mockUpcomingInvoice2 as any);

      const result = await getUpcomingInvoices();

      expect(result).toHaveLength(2);
      expect(result[0]).toEqual({
        subscriptionId: 'sub1',
        amount: 10.0,
        dueDate: new Date(1640995200 * 1000),
        periodStart: new Date(1640995200 * 1000),
        periodEnd: new Date(1643673600 * 1000),
        prorationAmount: undefined,
      });
      expect(result[1]).toEqual({
        subscriptionId: 'sub2',
        amount: 20.0,
        dueDate: new Date(1640995200 * 1000),
        periodStart: new Date(1640995200 * 1000),
        periodEnd: new Date(1643673600 * 1000),
        prorationAmount: 5.0,
      });
    });

    it('should handle errors gracefully and continue with other subscriptions', async () => {
      const mockSubscriptions = [
        {
          id: 'sub1',
          stripeSubscriptionId: 'stripe_sub1',
          artistId: 'artist1',
        },
        {
          id: 'sub2',
          stripeSubscriptionId: 'stripe_sub2',
          artistId: 'artist1',
        },
      ];

      mockPrisma.subscriptions.findMany.mockResolvedValue(mockSubscriptions as any);
      mockStripe.invoices.retrieveUpcoming
        .mockRejectedValueOnce(new Error('Invoice not found'))
        .mockResolvedValueOnce({
          amount_due: 1000,
          due_date: 1640995200,
          period_start: 1640995200,
          period_end: 1643673600,
          lines: { data: [] },
        } as any);

      const result = await getUpcomingInvoices();

      expect(result).toHaveLength(1); // Only successful one
      expect(result[0].subscriptionId).toBe('sub2');
    });
  });

  describe('processBillingRenewals', () => {
    it('should process renewals for subscriptions due in next 24 hours', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2022-01-31T12:00:00Z'));

      const mockSubscriptions = [
        {
          id: 'sub1',
          stripeSubscriptionId: 'stripe_sub1',
          artistId: 'artist1',
          users: {
            email: 'fan1@example.com',
            notificationPreferences: { billing: true },
          },
          tiers: {
            name: 'Premium',
            users: { displayName: 'Test Artist' },
          },
          amount: new Decimal(10.0),
        },
      ];

      const mockStripeSubscription = {
        current_period_start: 1640995200,
        current_period_end: 1643673600,
        status: 'active',
      };

      mockPrisma.subscriptions.findMany.mockResolvedValue(mockSubscriptions as any);
      mockStripe.subscriptions.retrieve.mockResolvedValue(mockStripeSubscription as any);
      mockPrisma.subscriptions.update.mockResolvedValue({} as any);
      mockSendEmail.mockResolvedValue(undefined);

      const result = await processBillingRenewals('artist1');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('renewal');
      expect(result[0].subscriptionId).toBe('sub1');
      expect(result[0].amount).toBe(10.0);

      expect(mockPrisma.subscriptions.update).toHaveBeenCalledWith({
        where: { id: 'sub1' },
        data: {
          currentPeriodStart: new Date(1640995200 * 1000),
          currentPeriodEnd: new Date(1643673600 * 1000),
          status: 'ACTIVE',
        },
      });

      expect(mockSendEmail).toHaveBeenCalledWith({
        to: 'fan1@example.com',
        subject: 'Subscription Renewed - Test Artist',
        html: expect.stringContaining('Subscription Renewed'),
        text: expect.stringContaining('Subscription Renewed'),
      });

      jest.useRealTimers();
    });

    it('should skip email notification if billing notifications disabled', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2022-01-31T12:00:00Z'));

      const mockSubscriptions = [
        {
          id: 'sub1',
          stripeSubscriptionId: 'stripe_sub1',
          artistId: 'artist1',
          users: {
            email: 'fan1@example.com',
            notificationPreferences: { billing: false },
          },
          tiers: {
            name: 'Premium',
            users: { displayName: 'Test Artist' },
          },
          amount: new Decimal(10.0),
        },
      ];

      const mockStripeSubscription = {
        current_period_start: 1640995200,
        current_period_end: 1643673600,
        status: 'active',
      };

      mockPrisma.subscriptions.findMany.mockResolvedValue(mockSubscriptions as any);
      mockStripe.subscriptions.retrieve.mockResolvedValue(mockStripeSubscription as any);
      mockPrisma.subscriptions.update.mockResolvedValue({} as any);

      await processBillingRenewals('artist1');

      expect(mockSendEmail).not.toHaveBeenCalled();

      jest.useRealTimers();
    });
  });

  describe('processFailedPaymentRetries', () => {
    it('should mark resolved failures as resolved', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2022-01-31T12:00:00Z'));

      const mockFailures = [
        {
          id: 'failure1',
          subscriptionId: 'sub1',
          stripeInvoiceId: 'in_test123',
          artistId: 'artist1',
          amount: new Decimal(10.0),
          attemptCount: 2,
          fanEmail: 'fan@example.com',
          tierName: 'Premium',
          artistDisplayName: 'Test Artist',
        },
      ];

      const mockInvoice = {
        status: 'paid',
        attempt_count: 2,
      };

      // Mock $queryRaw to return failures
      mockPrisma.$queryRaw.mockResolvedValue(mockFailures as any);
      mockStripe.invoices.retrieve.mockResolvedValue(mockInvoice as any);
      mockPrisma.$executeRaw.mockResolvedValue(1);
      mockPrisma.subscriptions.update.mockResolvedValue({} as any);

      const result = await processFailedPaymentRetries('artist1');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('retry');
      expect(result[0].metadata?.resolved).toBe(true);

      // The $executeRaw is called with template literals
      expect(mockPrisma.$executeRaw).toHaveBeenCalled();
      const sqlTemplate = mockPrisma.$executeRaw.mock.calls[0][0];
      expect(sqlTemplate.join('')).toContain('UPDATE "payment_failures"');
      expect(mockPrisma.$executeRaw.mock.calls[0][2]).toBe('failure1');

      expect(mockPrisma.subscriptions.update).toHaveBeenCalledWith({
        where: { id: 'sub1' },
        data: { status: 'ACTIVE' },
      });

      jest.useRealTimers();
    });

    it('should cancel subscription after max attempts', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2022-01-31T12:00:00Z'));

      const mockFailures = [
        {
          id: 'failure1',
          subscriptionId: 'sub1',
          stripeSubscriptionId: 'stripe_sub1',
          stripeInvoiceId: 'in_test123',
          artistId: 'artist1',
          amount: new Decimal(10.0),
          attemptCount: 3,
          artistId: 'artist1',
          fanEmail: 'fan@example.com',
          tierName: 'Premium',
          artistDisplayName: 'Test Artist',
        },
      ];

      const mockInvoice = {
        status: 'open',
        attempt_count: 3,
      };

      // Mock $queryRaw to return failures
      mockPrisma.$queryRaw.mockResolvedValue(mockFailures as any);
      mockStripe.invoices.retrieve.mockResolvedValue(mockInvoice as any);
      mockStripe.subscriptions.cancel.mockResolvedValue({} as any);
      mockPrisma.subscriptions.update.mockResolvedValue({} as any);
      mockSendEmail.mockResolvedValue(undefined);

      const result = await processFailedPaymentRetries('artist1');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('cancellation');
      expect(result[0].metadata?.reason).toBe('payment_failure');

      expect(mockStripe.subscriptions.cancel).toHaveBeenCalledWith('stripe_sub1', {
        stripeAccount: 'acct_artist',
      });
      expect(mockPrisma.subscriptions.update).toHaveBeenCalledWith({
        where: { id: 'sub1' },
        data: { status: 'CANCELED', updatedAt: expect.any(Date) },
      });

      expect(mockSendEmail).toHaveBeenCalledWith({
        to: 'fan@example.com',
        subject: 'Subscription Canceled - Payment Failed',
        html: expect.stringContaining('Subscription Canceled'),
        text: expect.stringContaining('Subscription Canceled'),
      });

      jest.useRealTimers();
    });

    it('should update retry information for ongoing failures', async () => {
      jest.useFakeTimers();
      const now = new Date('2022-01-31T12:00:00Z');
      const nextRetry = new Date('2022-02-01T12:00:00Z');
      jest.setSystemTime(now);

      const mockFailures = [
        {
          id: 'failure1',
          subscriptionId: 'sub1',
          stripeInvoiceId: 'in_test123',
          artistId: 'artist1',
          amount: new Decimal(10.0),
          attemptCount: 1,
          fanEmail: 'fan@example.com',
          tierName: 'Premium',
          artistDisplayName: 'Test Artist',
        },
      ];

      const mockInvoice = {
        status: 'open',
        attempt_count: 2,
        next_payment_attempt: Math.floor(nextRetry.getTime() / 1000),
      };

      // Mock $queryRaw to return failures
      mockPrisma.$queryRaw.mockResolvedValue(mockFailures as any);
      mockStripe.invoices.retrieve.mockResolvedValue(mockInvoice as any);
      mockPrisma.$executeRaw.mockResolvedValue(1);

      const result = await processFailedPaymentRetries('artist1');

      expect(result).toHaveLength(1);
      expect(result[0].type).toBe('retry');
      expect(result[0].metadata?.resolved).toBe(false);

      // The $executeRaw is called with template literals
      expect(mockPrisma.$executeRaw).toHaveBeenCalled();
      const sqlTemplate = mockPrisma.$executeRaw.mock.calls[0][0];
      expect(sqlTemplate.join('')).toContain('UPDATE "payment_failures"');
      expect(mockPrisma.$executeRaw.mock.calls[0][4]).toBe('failure1');

      jest.useRealTimers();
    });
  });

  describe('sendBillingReminders', () => {
    it('should send reminders for subscriptions renewing in 3 days', async () => {
      jest.useFakeTimers();
      const now = new Date('2022-01-29T12:00:00Z');
      const renewalDate = new Date('2022-02-01T12:00:00Z');
      jest.setSystemTime(now);

      const mockSubscriptions = [
        {
          id: 'sub1',
          currentPeriodEnd: renewalDate,
          amount: new Decimal(10.0),
          users: {
            email: 'fan1@example.com',
            notificationPreferences: { billing: true },
          },
          tiers: {
            name: 'Premium',
            users: { displayName: 'Test Artist' },
          },
        },
        {
          id: 'sub2',
          currentPeriodEnd: renewalDate,
          amount: new Decimal(15.0),
          users: {
            email: 'fan2@example.com',
            notificationPreferences: { billing: false }, // Disabled
          },
          tiers: {
            name: 'VIP',
            users: { displayName: 'Test Artist' },
          },
        },
      ];

      mockPrisma.subscriptions.findMany.mockResolvedValue(mockSubscriptions as any);
      mockSendEmail.mockResolvedValue(undefined);

      const result = await sendBillingReminders('artist1');

      expect(result).toBe(1); // Only one reminder sent (second one disabled)
      expect(mockSendEmail).toHaveBeenCalledTimes(1);
      expect(mockSendEmail).toHaveBeenCalledWith({
        to: 'fan1@example.com',
        subject: 'Upcoming Renewal - Test Artist',
        html: expect.stringContaining('Upcoming Subscription Renewal'),
        text: expect.stringContaining('Upcoming Subscription Renewal'),
      });

      jest.useRealTimers();
    });
  });

  describe('getBillingCycleStats', () => {
    it('should return billing cycle statistics', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2022-01-29T12:00:00Z'));

      mockPrisma.subscriptions.count
        .mockResolvedValueOnce(100) // Active subscriptions
        .mockResolvedValueOnce(15); // Upcoming renewals

      (mockPrisma.payment_failures.count as jest.Mock).mockResolvedValue(5);

      mockPrisma.subscriptions.aggregate.mockResolvedValue({
        _sum: { amount: new Decimal(2500.0) },
      } as any);

      const result = await getBillingCycleStats('artist1');

      expect(result).toEqual({
        activeSubscriptions: 100,
        upcomingRenewals: 15,
        failedPayments: 5,
        totalMonthlyRevenue: 2500.0,
      });
      // One artist never sees another's numbers.
      for (const [query] of [
        ...mockPrisma.subscriptions.count.mock.calls,
        ...mockPrisma.subscriptions.aggregate.mock.calls,
      ]) {
        expect(query?.where).toEqual(expect.objectContaining({ artistId: 'artist1' }));
      }

      jest.useRealTimers();
    });

    it('should handle null revenue sum', async () => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2022-01-29T12:00:00Z'));

      mockPrisma.subscriptions.count.mockResolvedValueOnce(0).mockResolvedValueOnce(0);

      (mockPrisma.payment_failures.count as jest.Mock).mockResolvedValue(0);

      mockPrisma.subscriptions.aggregate.mockResolvedValue({
        _sum: { amount: null },
      } as any);

      const result = await getBillingCycleStats('artist1');

      expect(result.totalMonthlyRevenue).toBe(0);

      jest.useRealTimers();
    });
  });
});
