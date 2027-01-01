import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage, LegalSection, SupportEmail, legalLink } from '@/components/stage/legal-page';

export const metadata: Metadata = {
  title: 'Terms of Service | DirectFanz',
  description: 'The rules for using DirectFanz as a fan or an artist.',
};

export default function TermsPage() {
  return (
    <LegalPage
      title='Terms of Service'
      updated='December 30, 2026'
      intro='These are the rules for using DirectFanz. By making an account or buying something here, you agree to them.'
    >
      <LegalSection title='Who we are'>
        <p>
          DirectFanz is run by Streetlight Eternal Entertainment. It is a place where artists sell
          memberships, music and video drops, and listening party and event tickets straight to
          their fans. In these terms, &quot;we&quot; and &quot;us&quot; mean Streetlight Eternal
          Entertainment.
        </p>
      </LegalSection>

      <LegalSection title='Who can use DirectFanz'>
        <ul>
          <li>You must be at least 13.</li>
          <li>If you are under 18, a parent or guardian must agree to these terms for you.</li>
          <li>
            You must be at least 18 to sell as an artist. Artists currently join by invitation.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title='Your account'>
        <p>
          Give us correct details and keep your password to yourself. You are responsible for what
          happens on your account. If you think someone else is using it, change your password and
          write to us.
        </p>
      </LegalSection>

      <LegalSection title='Buying from an artist'>
        <p>
          When you buy something, the artist is the seller. The payment goes through Stripe to the
          artist, and we keep a share of it. The price is shown before you pay.
        </p>
        <ul>
          <li>
            <strong>Memberships</strong> renew every month and charge your card until you cancel.
            You can cancel at any time from your memberships page. You keep the membership until the
            end of the month you paid for, and then it does not renew.
          </li>
          <li>
            <strong>Drops</strong> stay in your library after you buy them. We may have to remove
            one if the law requires it or if the artist did not have the right to sell it.
          </li>
          <li>
            <strong>Listening party and event tickets</strong> are for the date shown. An artist can
            change or cancel a date.
          </li>
        </ul>
        <p>
          What you buy is for your own personal use. You may not copy it for others, resell it or
          post it elsewhere unless the artist says so in writing.
        </p>
      </LegalSection>

      <LegalSection title='Refunds'>
        <p>Sales are final, except in these cases:</p>
        <ul>
          <li>
            The artist cancels a listening party or event you have a ticket for. We refund these
            without you asking.
          </li>
          <li>You were charged twice for the same thing.</li>
          <li>You cannot open what you paid for, and we cannot fix it.</li>
          <li>What you got is very different from what was described.</li>
          <li>Someone used your account or card without your permission.</li>
        </ul>
        <p>
          For the others, write to <SupportEmail /> within 14 days of paying. An approved refund
          goes back to the card you paid with. If the law where you live gives you more rights than
          this, you keep them.
        </p>
      </LegalSection>

      <LegalSection title='Selling as an artist'>
        <ul>
          <li>You keep the rights to your work.</li>
          <li>
            You let us store, show, stream and deliver your work on DirectFanz, so that we can run
            the service. That ends when you remove the work, except for fans who already bought it
            and records we must keep.
          </li>
          <li>
            You must own what you upload or have permission for all of it, including samples,
            features, beats and artwork.
          </li>
          <li>You must deliver what you sell and run the events you sell tickets for.</li>
          <li>You are responsible for refunds you owe and for your own taxes.</li>
          <li>
            We keep a share of each sale. The current shares are on the{' '}
            <Link href='/pricing' className={legalLink}>
              pricing page
            </Link>
            . Stripe has its own fees and terms.
          </li>
          <li>
            Use your fan list only to tell those fans about your work. Do not sell or share it.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title='What is not allowed'>
        <ul>
          <li>Sexual content involving anyone under 18, in any form.</li>
          <li>Harassment, hate speech, threats or violence.</li>
          <li>Someone else&apos;s work without permission.</li>
          <li>Scams, spam, or pretending to be someone else.</li>
          <li>Breaking into accounts, copying content in bulk, or getting around a paywall.</li>
          <li>Anything against the law.</li>
        </ul>
        <p>
          You can report a post, comment or person from the page they are on. We may remove content,
          or suspend or close accounts, when these rules are broken.
        </p>
      </LegalSection>

      <LegalSection title='Copyright complaints'>
        <p>
          If your work is on DirectFanz without your permission, write to <SupportEmail />. Tell us
          what the work is, where it appears, how to reach you, and that you own it or act for the
          owner. We will look into it and remove what should not be there.
        </p>
      </LegalSection>

      <LegalSection title='Closing your account'>
        <p>
          You can ask us to delete your account in{' '}
          <Link href='/settings' className={legalLink}>
            settings
          </Link>
          . You have 30 days to change your mind. Then we cancel your memberships and close the
          account, and you lose what you bought. Memberships renew until then unless you cancel them
          yourself. Fans keep the drops they bought from an artist who leaves.
        </p>
      </LegalSection>

      <LegalSection title='Our responsibility'>
        <p>
          We work to keep DirectFanz running, but we provide it as it is and cannot promise it will
          always be available or free of errors. As far as the law allows, we are not responsible
          for indirect losses, or for what artists and fans do. Nothing here limits a responsibility
          that the law does not let us limit.
        </p>
      </LegalSection>

      <LegalSection title='Changes to these terms'>
        <p>
          If we change these terms, we will post the new ones here with a new date. If a change
          matters to you, we will tell you before it starts.
        </p>
      </LegalSection>

      <LegalSection title='Contact'>
        <p>
          Questions? Write to <SupportEmail />. Our{' '}
          <Link href='/privacy' className={legalLink}>
            privacy policy
          </Link>{' '}
          explains what we do with your information.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
