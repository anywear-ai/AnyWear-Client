// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { signOut } from 'aws-amplify/auth';
import { checkPendingDialog } from '@/components/dialogTestSupport';
import { useAuthStore } from '../../store/authStore';
import DeleteAccountDialog from './DeleteAccountDialog';

const deletion = vi.hoisted(() => ({ mutate: vi.fn(), isPending: false }));

vi.mock('../../api/endpoints/users/users', () => ({
  useDeleteUsersMe: () => deletion,
}));

vi.mock('aws-amplify/auth', () => ({ signOut: vi.fn() }));

const PERSISTED_KEYS = [
  'CognitoIdentityServiceProvider.us-east-1_abc.client.idToken',
  'CognitoIdentityServiceProvider.us-east-1_abc.test@anywear.local.userData',
];

/** A rejection shaped like the Axios error the generated mutation receives. */
function apiError(status: number, body: Record<string, unknown>) {
  return { response: { status, data: body } };
}

function rejectWith(error: unknown) {
  deletion.mutate.mockImplementation(
    (_variables: void, options?: { onError?: (failure: unknown) => void }) => {
      options?.onError?.(error);
    },
  );
}

function resolveWithSuccess() {
  deletion.mutate.mockImplementation(
    (_variables: void, options?: { onSuccess?: (value: void) => void }) => {
      options?.onSuccess?.(undefined);
    },
  );
}

function renderDialog(onClose = vi.fn()) {
  render(
    <MemoryRouter initialEntries={['/settings/account']}>
      <Routes>
        <Route path="/settings/account" element={<DeleteAccountDialog onClose={onClose} />} />
        <Route path="/login" element={<div>login page</div>} />
      </Routes>
    </MemoryRouter>,
  );
  return { onClose };
}

function confirmDeletion() {
  fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
  fireEvent.click(screen.getByRole('button', { name: 'Delete account permanently' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  deletion.isPending = false;
  localStorage.clear();
  for (const key of PERSISTED_KEYS) localStorage.setItem(key, 'persisted');
  localStorage.setItem('unrelated.setting', 'kept');
  useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
  vi.mocked(signOut).mockResolvedValue();
});

afterEach(cleanup);

describe('the delete account dialog', () => {
  it('titles itself Delete account and holds the confirmation behind the typed word', () => {
    renderDialog();

    expect(screen.getByRole('dialog', { name: 'Delete account' })).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: 'Delete account permanently' });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'delete' } });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE ' } });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
    expect(confirm).toBeEnabled();
  });

  it('keeps the dialog and names what is still running on 409', () => {
    rejectWith(apiError(409, {
      error: 'ACCOUNT_WORK_IN_PROGRESS',
      message: 'Account work is in progress',
      details: { active_task_count: 2, generation_count: 1 },
    }));
    renderDialog();

    confirmDeletion();

    expect(screen.getByRole('dialog', { name: 'Delete account' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Nothing was deleted: 2 tasks and 1 try-on are still running.',
    );
    expect(screen.queryByText('login page')).toBeNull();
  });

  it('offers Try again on 502 IDENTITY_DELETION_INCOMPLETE and re-sends the request', () => {
    rejectWith(apiError(502, { error: 'IDENTITY_DELETION_INCOMPLETE', message: 'identity left' }));
    renderDialog();

    confirmDeletion();
    expect(deletion.mutate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'Delete account' })).toBeInTheDocument();

    const retry = screen.getByRole('button', { name: 'Try again' });
    fireEvent.click(retry);

    expect(deletion.mutate).toHaveBeenCalledTimes(2);
  });

  it('treats 502 OBJECT_DELETION_INCOMPLETE as a completed deletion and ends the session locally', () => {
    rejectWith(apiError(502, {
      error: 'OBJECT_DELETION_INCOMPLETE',
      message: 'objects left',
      details: { manifest_id: 'manifest-1', retained_key_count: 1 },
    }));
    renderDialog();

    confirmDeletion();

    expect(screen.getByText('login page')).toBeInTheDocument();
    expect(signOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    for (const key of PERSISTED_KEYS) expect(localStorage.getItem(key)).toBeNull();
    expect(localStorage.getItem('unrelated.setting')).toBe('kept');
  });

  it('ends the session and lands on /login after a 204', () => {
    resolveWithSuccess();
    renderDialog();

    confirmDeletion();

    expect(screen.getByText('login page')).toBeInTheDocument();
    expect(signOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    for (const key of PERSISTED_KEYS) expect(localStorage.getItem(key)).toBeNull();
  });

  it('keeps the dialog and reports contention on 503', () => {
    rejectWith(apiError(503, { error: 'DATABASE_ERROR', message: 'busy' }));
    renderDialog();

    confirmDeletion();

    expect(screen.getByRole('dialog', { name: 'Delete account' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Something else was using your account, so nothing was deleted. Try again.',
    );
  });

  it('keeps the dialog and says the server was not reached on a network failure', () => {
    rejectWith(new Error('Network Error'));
    renderDialog();

    confirmDeletion();

    expect(screen.getByRole('dialog', { name: 'Delete account' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not reach the server.');
  });

  it('closes from Cancel only when idle, without sending the request', () => {
    const { onClose } = renderDialog();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(deletion.mutate).not.toHaveBeenCalled();

    cleanup();
    deletion.isPending = true;
    const pending = renderDialog();
    expect(screen.getByLabelText('Type DELETE to confirm')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deleting...' })).toBeDisabled();
    checkPendingDialog(screen.getByRole('dialog', { name: 'Delete account' }));
    expect(pending.onClose).not.toHaveBeenCalled();
    expect(deletion.mutate).not.toHaveBeenCalled();
  });
});
