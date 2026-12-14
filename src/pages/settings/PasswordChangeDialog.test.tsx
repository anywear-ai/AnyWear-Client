// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fetchAuthSession, updatePassword } from 'aws-amplify/auth';
import { checkPendingDialog } from '@/components/dialogTestSupport';
import PasswordChangeDialog, { PASSWORD_POLICY_SENTENCE } from './PasswordChangeDialog';

vi.mock('aws-amplify/auth', () => ({ updatePassword: vi.fn(), fetchAuthSession: vi.fn() }));

function passwordSession() {
  return {
    tokens: { idToken: { payload: { 'cognito:username': 'test@anywear.local' } } },
  } as unknown as Awaited<ReturnType<typeof fetchAuthSession>>;
}

function federatedSession() {
  return {
    tokens: {
      idToken: {
        payload: {
          identities: JSON.stringify([{ userId: '1234567890', providerName: 'Google' }]),
        },
      },
    },
  } as unknown as Awaited<ReturnType<typeof fetchAuthSession>>;
}

function sdkError(name: string, message = name): Error {
  return Object.assign(new Error(message), { name });
}

function renderDialog(onClose = vi.fn(), federated = false) {
  render(
    <PasswordChangeDialog
      onClose={onClose}
      federated={federated}
      provider="Google"
      onPasswordChanged={vi.fn()}
    />,
  );
  return { onClose };
}

function submitPassword(current = 'old-password', next = 'New-password-1!') {
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: current } });
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: next } });
  fireEvent.submit(screen.getByRole('button', { name: 'Save password' }).closest('form')!);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(updatePassword).mockResolvedValue(undefined);
  vi.mocked(fetchAuthSession).mockResolvedValue(passwordSession());
});

afterEach(cleanup);

describe('the password change dialog', () => {
  it('asks for the current password and calls Cognito through Amplify', async () => {
    const { onClose } = renderDialog();
    submitPassword();
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();
    checkPendingDialog(screen.getByRole('dialog', { name: 'Change password' }));
    expect(onClose).not.toHaveBeenCalled();

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(updatePassword).toHaveBeenCalledTimes(1);
    expect(vi.mocked(updatePassword).mock.calls[0][0]).toEqual({
      oldPassword: 'old-password',
      newPassword: 'New-password-1!',
    });
  });

  it('states a wrong current password inline and leaves the dialog open', async () => {
    vi.mocked(updatePassword).mockRejectedValue(sdkError('NotAuthorizedException'));
    const { onClose } = renderDialog();
    submitPassword();

    expect(await screen.findByRole('alert')).toHaveTextContent('Your current password is not correct.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText('Current password')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('states the pool policy when Cognito refuses the new password', async () => {
    vi.mocked(updatePassword).mockRejectedValue(sdkError('InvalidPasswordException'));
    renderDialog();
    submitPassword();

    expect(await screen.findByRole('alert')).toHaveTextContent(PASSWORD_POLICY_SENTENCE);
    expect(PASSWORD_POLICY_SENTENCE).toContain('at least 8 characters');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('asks the person to wait when attempts are rate limited', async () => {
    vi.mocked(updatePassword).mockRejectedValue(sdkError('LimitExceededException'));
    renderDialog();
    submitPassword();

    expect(await screen.findByRole('alert')).toHaveTextContent('Wait a moment and try again.');
  });

  it('reports an unreachable server without claiming the password changed', async () => {
    vi.mocked(updatePassword).mockRejectedValue(new Error('Network Error'));
    renderDialog();
    submitPassword();

    expect(await screen.findByRole('alert')).toHaveTextContent('Check your connection and try again.');
  });

  it('closes after a successful change', async () => {
    const { onClose } = renderDialog();
    submitPassword();

    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('replaces the form with the third-party note when a federated session is refused', async () => {
    vi.mocked(updatePassword).mockRejectedValue(sdkError('NotAuthorizedException'));
    vi.mocked(fetchAuthSession).mockResolvedValue(federatedSession());
    renderDialog();
    submitPassword();

    expect(await screen.findByText(/managed by Google/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).toBeNull();
  });

  it('shows the third-party note and no form when it is opened for a federated session', async () => {
    renderDialog(vi.fn(), true);

    expect(screen.getByText(/managed by Google/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save password' })).toBeNull();
    expect(updatePassword).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());
  });
});
