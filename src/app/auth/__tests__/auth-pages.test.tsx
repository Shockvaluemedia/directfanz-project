/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { signIn } from 'next-auth/react';
import * as navigation from 'next/navigation';
import { LOGIN_BLOCKED_ERROR } from '@/lib/login-blocked';
import ForgotPasswordPage from '../forgot-password/page';
import ResetPasswordPage from '../reset-password/page';
import SignInPage from '../signin/page';
import AuthErrorPage from '../error/page';

const mockPush = (global as any).__mockNavigationPush;
const fetchMock = jest.fn();

const at = (query: string) =>
  jest
    .spyOn(navigation, 'useSearchParams')
    .mockReturnValue(new URLSearchParams(query) as ReturnType<typeof navigation.useSearchParams>);
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = fetchMock as unknown as typeof fetch;
  at('');
});

afterEach(() => jest.restoreAllMocks());

describe('sign-in page', () => {
  const submit = () => {
    render(<SignInPage />);
    type('Email address', 'sample@example.test');
    type('Password', 'Sample-Pass-1');
    press('Sign in');
  };

  it('returns the person to the page they came from', async () => {
    at('callbackUrl=/community');
    (signIn as jest.Mock).mockResolvedValue({ error: null });
    submit();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/community'));
    expect(signIn).toHaveBeenCalledWith('credentials', {
      email: 'sample@example.test',
      password: 'Sample-Pass-1',
      redirect: false,
    });
  });

  it.each([
    ['CredentialsSignin', 'Invalid email or password'],
    [LOGIN_BLOCKED_ERROR, 'Too many sign-in attempts. Please wait 15 minutes and try again.'],
  ])('explains a refused sign-in (%s)', async (error, message) => {
    (signIn as jest.Mock).mockResolvedValue({ error });
    submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe('forgot-password page', () => {
  const submit = () => {
    render(<ForgotPasswordPage />);
    type('Email address', 'sample@example.test');
    press('Send reset link');
  };

  it('does not say whether the account exists', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200 });
    submit();
    expect(await screen.findByRole('status')).toHaveTextContent(
      'If an account exists for sample@example.test'
    );
  });

  it('explains the request limit', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 429 });
    submit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests');
  });
});

describe('reset-password page', () => {
  const submit = (again = 'Sample-Pass-1') => {
    render(<ResetPasswordPage />);
    type('New password', 'Sample-Pass-1');
    type('New password again', again);
    press('Update password');
  };

  it('offers a new link when the token is missing', () => {
    render(<ResetPasswordPage />);
    expect(screen.getByRole('link', { name: 'Request a new reset link' })).toHaveAttribute(
      'href',
      '/auth/forgot-password'
    );
  });

  it('sends nothing when the passwords differ', async () => {
    at('token=sample-token');
    submit('Other-Pass-1');
    expect(await screen.findByRole('alert')).toHaveTextContent("Passwords don't match.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('updates the password', async () => {
    at('token=sample-token');
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    submit();
    expect(await screen.findByRole('status')).toHaveTextContent('Your password has been reset.');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ token: 'sample-token' });
  });

  it('links to a new request when the token has expired', async () => {
    at('token=sample-token');
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: 'Password reset token is invalid or has expired' }),
    });
    submit();
    expect(await screen.findByRole('link', { name: 'Request a new link' })).toBeInTheDocument();
  });
});

it('sign-in error page explains the code and links back', () => {
  at('error=AccessDenied');
  render(<AuthErrorPage />);
  expect(screen.getByText(/do not have permission/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Try signing in again' })).toHaveAttribute(
    'href',
    '/auth/signin'
  );
});
