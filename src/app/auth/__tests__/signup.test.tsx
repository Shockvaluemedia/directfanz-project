/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { signIn } from 'next-auth/react';
import SignUpPage from '../signup/page';

const mockPush = (global as any).__mockNavigationPush;

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

function reachLastStep() {
  type('Display name', 'Sample Fan');
  type('Email address', 'sample@example.test');
  press('Continue');
  type('Password', 'Sample-Pass-1');
  type('Password again', 'Sample-Pass-1');
  press('Continue');
}

describe('sign-up page', () => {
  const fetchMock = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) });
    global.fetch = fetchMock as unknown as typeof fetch;
    (signIn as jest.Mock).mockResolvedValue({ error: null });
    window.history.replaceState(null, '', '/auth/signup');
  });

  const sent = () => JSON.parse(fetchMock.mock.calls[0][1].body);

  it('creates a fan account after all three steps', async () => {
    render(<SignUpPage />);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    reachLastStep();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    press('Create account');
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/dashboard/fan?onboarding=true'));
    expect(sent()).toEqual({
      email: 'sample@example.test',
      password: 'Sample-Pass-1',
      displayName: 'Sample Fan',
      role: 'FAN',
    });
  });

  it('picks the artist role and sends the code from an invite link', async () => {
    window.history.replaceState(null, '', '/auth/signup#invite=SAMPLECODE');
    render(<SignUpPage />);
    expect(window.location.hash).toBe('');
    reachLastStep();
    expect(screen.getByLabelText('Artist invite code')).toHaveValue('SAMPLECODE');
    fireEvent.click(screen.getByRole('checkbox'));
    press('Create account');
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/dashboard/artist?onboarding=true'));
    expect(sent()).toMatchObject({ role: 'ARTIST', inviteCode: 'SAMPLECODE' });
  });

  it('says why the account was not created', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'User already exists' }),
    });
    render(<SignUpPage />);
    reachLastStep();
    fireEvent.click(screen.getByRole('checkbox'));
    press('Create account');
    expect(await screen.findByRole('alert')).toHaveTextContent('User already exists');
    expect(mockPush).not.toHaveBeenCalled();
  });
});
