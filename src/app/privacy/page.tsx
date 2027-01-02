import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage, LegalSection, SupportEmail, legalLink } from '@/components/stage/legal-page';

export const metadata: Metadata = {
  title: 'Privacy Policy | DirectFanz',
  description: 'What DirectFanz knows about you, who sees it and how to delete it.',
};

/**
 * This describes what the code does today. Change it in the same pull request as
 * anything that collects something new, adds a provider or adds a cookie.
 */
export default function PrivacyPage() {
  return (
    <LegalPage
      title='Privacy Policy'
      updated='December 30, 2026'
      intro='What we know about you, why we keep it, who else sees it, and how to get it or delete it. We do not sell your information.'
    >
      <LegalSection title='What we collect'>
        <ul>
          <li>
            <strong>Your account:</strong> your email, name and password, and a photo, bio and links
            if you add them. Your password is stored scrambled, so we cannot read it.
          </li>
          <li>
            <strong>What you do here:</strong> what you play or open, the artists you follow, your
            likes, comments, messages, posts and reports.
          </li>
          <li>
            <strong>What you buy:</strong> the item, price, date and artist. Stripe collects your
            card details. We never see or store your full card number.
          </li>
          <li>
            <strong>Your phone number,</strong> only if you ask for texts from an artist.
          </li>
          <li>
            <strong>Technical details:</strong> your IP address, browser and device, used to run the
            site and protect accounts.
          </li>
          <li>
            <strong>Problem reports:</strong> when something breaks, and on a small share of other
            visits, we record how the page behaved. Text, pictures and video are hidden in these
            recordings.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title='What we use it for'>
        <ul>
          <li>To run your account and give you what you bought.</li>
          <li>To send receipts, reminders and the updates you ask for.</li>
          <li>To show artists how their work is doing.</li>
          <li>To stop fraud and abuse, and to fix problems.</li>
          <li>To meet our legal and tax duties.</li>
        </ul>
      </LegalSection>

      <LegalSection title='What artists see'>
        <p>
          An artist sees your name when you join, buy, comment on or message them. Stripe also gives
          the artist the billing details for a sale, such as your name and email, because the artist
          is the seller.
        </p>
        <p>
          If you join an artist&apos;s fan list, the artist can also see and download the email or
          phone number you signed up with. You choose this. It is never switched on for you. You can
          leave with the link in any email or by replying STOP to any text. A list the artist has
          already downloaded stays with the artist.
        </p>
      </LegalSection>

      <LegalSection title='Who else handles it'>
        <p>These companies work for us or for the artist and get only what their job needs:</p>
        <ul>
          <li>Stripe, for payments</li>
          <li>The company that hosts the site and its database</li>
          <li>Amazon Web Services, for storing files and showing live video</li>
          <li>SendGrid, for email, and Twilio, for texts</li>
          <li>Sentry, for problem reports</li>
        </ul>
        <p>
          We may also share information when the law requires it, to protect people from harm, or if
          the business is sold. The new owner would have to keep to this policy.
        </p>
      </LegalSection>

      <LegalSection title='Cookies'>
        <p>
          We use cookies to keep you signed in, and storage in your browser to remember small
          things, such as having seen the cookie notice. We do not use advertising cookies.
        </p>
      </LegalSection>

      <LegalSection title='Your choices'>
        <ul>
          <li>
            Change your details, choose your emails, download your data or ask us to delete your
            account in{' '}
            <Link href='/settings' className={legalLink}>
              settings
            </Link>
            .
          </li>
          <li>
            After you ask us to delete your account, you have 30 days to change your mind. Then we
            close it and delete or anonymize your information.
          </li>
          <li>
            Depending on where you live, you may have more rights, such as objecting to how we use
            your information or complaining to a regulator. Write to us to use them.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title='How long we keep it'>
        <p>
          We keep your information while your account is open. After that we keep only what the law
          requires, such as sales records, and what we need to settle a dispute or stop abuse.
        </p>
      </LegalSection>

      <LegalSection title='Keeping it safe'>
        <p>
          We protect your information with encryption in transit, limited access and sign-in limits.
          No service can promise perfect security. If a leak affects you, we will tell you as the
          law requires.
        </p>
      </LegalSection>

      <LegalSection title='Children'>
        <p>
          DirectFanz is not for children under 13, and we do not knowingly collect their
          information. If you think a child has an account, write to us and we will remove it.
        </p>
      </LegalSection>

      <LegalSection title='Where it is kept'>
        <p>We are based in the United States, and your information is stored and used there.</p>
      </LegalSection>

      <LegalSection title='Changes and contact'>
        <p>
          If this policy changes, we will post it here with a new date and tell you about anything
          important. For questions or requests, write to <SupportEmail />.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
