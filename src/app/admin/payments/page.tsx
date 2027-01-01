import type { Metadata } from 'next';
import { AdminPage } from '@/components/stage/admin';
import { PaymentReviewCard } from '@/components/stage/payment-review-card';
import { listPaymentsUnderReview } from '@/lib/payment-review';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Payments to check | DirectFanz admin' };

export default async function AdminPaymentsPage() {
  const { payments, total } = await listPaymentsUnderReview();
  return (
    <AdminPage current='/admin/payments' title='Payments to check'>
      <p className='mt-4 max-w-2xl text-stage-muted'>
        These buyers have paid but don&apos;t have access, and the sale isn&apos;t counted. Complete
        or refund each one within two business days.
      </p>
      {payments.length === 0 ? (
        <p className='mt-10 text-stage-muted'>Nothing to check.</p>
      ) : (
        <ul className='mt-8 space-y-4'>
          {payments.map(payment => (
            <li key={payment.id}>
              <PaymentReviewCard payment={payment} />
            </li>
          ))}
        </ul>
      )}
      {total > payments.length && (
        <p className='mt-6 text-stage-muted'>
          Showing the oldest {payments.length} of {total}.
        </p>
      )}
    </AdminPage>
  );
}
