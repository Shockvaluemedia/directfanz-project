import type { Metadata } from 'next';
import Link from 'next/link';
import { Eyebrow, formatMoney, primaryButton } from '@/components/stage/primitives';
import {
  ALL_ACCESS_MONTHLY_CENTS,
  PLUS_FEE_PERCENT,
  PLUS_MONTHLY_CENTS,
  plusBreakEvenCents,
} from '@/lib/artist-plan';
import { platformFeePercentForStripe } from '@/lib/stripe';

export const metadata: Metadata = {
  title: 'Pricing for artists | DirectFanz',
  description: 'Sell to your fans for free, or pay monthly to keep more of every sale.',
};

// The free share comes from server settings, so read it on each request.
export const dynamic = 'force-dynamic';

export default function PricingPage() {
  const freePercent = platformFeePercentForStripe();
  const breakEven = plusBreakEvenCents();
  const plans = [
    {
      name: 'Free',
      cents: 0,
      share: freePercent,
      features: [
        'Memberships, music drops and listening parties',
        'Your fan list',
        'Release reports',
      ],
    },
    {
      name: 'Plus',
      cents: PLUS_MONTHLY_CENTS,
      share: PLUS_FEE_PERCENT,
      features: ['Everything in Free', 'A lower share on every new sale and membership'],
    },
    {
      name: 'Streetlight All Access',
      cents: ALL_ACCESS_MONTHLY_CENTS,
      share: PLUS_FEE_PERCENT,
      features: [
        'Everything in Plus',
        'Producer Pro on Sonic Launchpad, for selling beats',
        "Sonic Rights for one artist's catalog",
      ],
    },
  ];

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8 lg:py-24'>
        <Eyebrow>For artists</Eyebrow>
        <h1 className='stage-display mt-5 max-w-3xl text-[clamp(2.5rem,7vw,5rem)] text-stage-text'>
          Sell for free. Keep more when you grow.
        </h1>
        <p className='mt-6 max-w-xl text-lg leading-relaxed text-stage-muted'>
          On Free you keep {100 - freePercent}% of every sale, less card fees. Fans pay the price
          you set. New artists join by invitation for now.
        </p>

        <div className='mt-14 grid divide-y divide-stage-line border-y border-stage-line lg:grid-cols-3 lg:divide-x lg:divide-y-0'>
          {plans.map(plan => (
            <section key={plan.name} className='flex flex-col py-8 lg:px-8 lg:first:pl-0'>
              <h2 className='text-xl font-semibold text-stage-text'>{plan.name}</h2>
              <p className='mt-4 text-stage-text'>
                <span className='text-4xl font-semibold'>{formatMoney(plan.cents / 100)}</span>
                <span className='text-stage-muted'> a month</span>
              </p>
              <p className='mt-2 text-stage-pulse'>We keep {plan.share}% of each sale</p>
              <ul className='mt-6 flex-1 space-y-2 text-stage-muted'>
                {plan.features.map(feature => (
                  <li key={feature}>{feature}</li>
                ))}
              </ul>
              <div className='mt-8'>
                {plan.cents === 0 ? (
                  <Link href='/auth/signup' className={`${primaryButton} min-h-12 px-6 text-base`}>
                    Join
                  </Link>
                ) : (
                  <p className='flex min-h-12 items-center text-stage-subtle'>Not on sale yet</p>
                )}
              </div>
            </section>
          ))}
        </div>

        {breakEven && (
          <p className='mt-8 max-w-xl text-stage-muted'>
            Plus costs less than Free once you sell about {formatMoney(Math.round(breakEven / 100))}{' '}
            a month.
          </p>
        )}
      </div>
    </div>
  );
}
