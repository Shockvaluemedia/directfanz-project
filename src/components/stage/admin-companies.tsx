'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { callCompanyApi, fieldClass, InviteLink, panelClass } from './company-shared';
import { Eyebrow, primaryButton, secondaryButton, StagePill } from './primitives';

export interface AdminCompany {
  id: string;
  name: string;
  internal: boolean;
  owners: number;
  ownerInvite: { id: string; email: string } | null;
}

type Invite = { email: string; code: string };

export function AdminCompanies({ companies }: { companies: AdminCompany[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invite, setInvite] = useState<Invite | null>(null);

  /** Runs an action; returns whether it worked, so a form knows when to clear. */
  const act = async (action: () => Promise<Invite | null>) => {
    setBusy(true);
    setError(null);
    try {
      setInvite(await action());
      router.refresh();
      return true;
    } catch (reason) {
      setError((reason as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const submit =
    (action: (values: Record<string, FormDataEntryValue>) => Promise<Invite>) =>
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const form = event.currentTarget;
      if (await act(() => action(Object.fromEntries(new FormData(form))))) form.reset();
    };

  return (
    <div className='stage min-h-screen'>
      <div className='mx-auto max-w-4xl space-y-8 px-4 py-12 sm:px-6 lg:py-16'>
        <div>
          <Eyebrow>Admin</Eyebrow>
          <h1 className='stage-display mt-4 text-[clamp(2rem,5vw,3.5rem)] text-stage-text'>
            Companies
          </h1>
          <p className='mt-4 max-w-2xl text-stage-muted'>
            Each company has its own staff and artist roster. You can open one and invite its owner.
            Only its own staff see its artists and their sales.
          </p>
        </div>

        {error && (
          <p
            role='alert'
            className='rounded-control border border-stage-ember/50 p-4 text-sm text-stage-ember'
          >
            {error}
          </p>
        )}
        {invite && <InviteLink key={invite.code} {...invite} />}

        <ul className='divide-y divide-stage-line border-y border-stage-line'>
          {companies.map(company => (
            <li key={company.id} className='flex flex-wrap items-center justify-between gap-4 py-5'>
              <div>
                <p className='flex flex-wrap items-center gap-3 font-semibold text-stage-text'>
                  {company.name} {company.internal && <StagePill tone='pulse'>Internal</StagePill>}
                </p>
                <p className='mt-1 break-all text-sm text-stage-muted'>
                  {company.owners > 0
                    ? `${company.owners} ${company.owners === 1 ? 'owner' : 'owners'}`
                    : company.ownerInvite
                      ? `Waiting for ${company.ownerInvite.email} to accept`
                      : 'No owner yet'}
                </p>
              </div>
              {company.ownerInvite ? (
                <button
                  type='button'
                  className={secondaryButton}
                  disabled={busy}
                  onClick={() =>
                    act(() =>
                      callCompanyApi(`/api/companies/people/${company.ownerInvite?.id}`, 'DELETE')
                    )
                  }
                >
                  Cancel owner invite
                </button>
              ) : (
                company.owners === 0 && (
                  <form
                    className='flex flex-wrap gap-3'
                    onSubmit={submit(({ email }) =>
                      callCompanyApi(`/api/companies/${company.id}/people`, 'POST', {
                        email,
                        role: 'OWNER',
                      })
                    )}
                  >
                    <input
                      name='email'
                      type='email'
                      required
                      placeholder="Owner's email"
                      aria-label={`Owner's email for ${company.name}`}
                      className={`${fieldClass} min-w-0 flex-1 basis-52`}
                    />
                    <button type='submit' className={primaryButton} disabled={busy}>
                      Invite owner
                    </button>
                  </form>
                )
              )}
            </li>
          ))}
        </ul>

        <form
          className={`${panelClass} space-y-4`}
          onSubmit={submit(async ({ name, ownerEmail }) => {
            const created = await callCompanyApi<{ invite: Invite }>(
              '/api/admin/companies',
              'POST',
              {
                name,
                ownerEmail,
              }
            );
            return created.invite;
          })}
        >
          <h2 className='text-xl font-semibold text-stage-text'>Add a company</h2>
          <div className='grid gap-4 sm:grid-cols-2'>
            <label className='text-sm text-stage-muted'>
              Company name
              <input name='name' required maxLength={120} className={`${fieldClass} mt-2`} />
            </label>
            <label className='text-sm text-stage-muted'>
              Owner&apos;s email
              <input name='ownerEmail' type='email' required className={`${fieldClass} mt-2`} />
            </label>
          </div>
          <button type='submit' className={primaryButton} disabled={busy}>
            Add company
          </button>
        </form>
      </div>
    </div>
  );
}
