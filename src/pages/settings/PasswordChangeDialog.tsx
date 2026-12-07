import { useState } from 'react';
import { fetchAuthSession, updatePassword } from 'aws-amplify/auth';
import useAccessibleDialog from '../../hooks/useAccessibleDialog';
import { readAccountCapabilities, thirdPartyAccountNote } from '../../lib/account-capabilities';

/** The pool's declared policy, stated verbatim when Cognito refuses a password. */
export const PASSWORD_POLICY_SENTENCE =
  'Your new password must be at least 8 characters long and include a lower case letter, an upper case letter, a digit and a symbol.';

interface PasswordChangeDialogProps {
  onClose: () => void;
  /** A session a third-party provider vouches for has no password to change. */
  federated: boolean;
  provider?: string;
  onPasswordChanged: () => void;
}

/** The SDK's error name, so a refusal is mapped by name rather than by message copy. */
function errorName(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const name = (error as { name?: unknown }).name;
  return typeof name === 'string' ? name : undefined;
}

/**
 * The password change is a Client flow against Cognito: `updatePassword` verifies
 * the current password with the caller's own access token and enforces the pool
 * policy. No Service route is involved and the session survives the change.
 */
export default function PasswordChangeDialog({
  onClose,
  federated,
  provider,
  onPasswordChanged,
}: PasswordChangeDialogProps) {
  const dialogRef = useAccessibleDialog(onClose);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A password change Cognito refuses because the account is provider-managed
  // replaces the form with the same note the account page shows.
  const [providerManaged, setProviderManaged] = useState(federated);
  const [noteProvider, setNoteProvider] = useState<string | undefined>(provider);

  /**
   * Whether this session is provider-managed, read from its own ID token. `null`
   * means the session states a password, so a `NotAuthorizedException` is a wrong
   * current password rather than a missing one.
   */
  async function federatedProvider(): Promise<string | null> {
    if (federated) return noteProvider ?? '';
    try {
      const session = await fetchAuthSession();
      const capabilities = readAccountCapabilities(session.tokens?.idToken?.payload);
      if (capabilities.canChangePassword) return null;
      return capabilities.linkedAccounts[0]?.provider ?? '';
    } catch {
      return null;
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (isPending) return;

    setError(null);
    setIsPending(true);
    try {
      await updatePassword({ oldPassword: currentPassword, newPassword });
    } catch (failure) {
      const name = errorName(failure);
      if (name === 'NotAuthorizedException') {
        const linkedProvider = await federatedProvider();
        if (linkedProvider !== null) {
          setNoteProvider(linkedProvider);
          setProviderManaged(true);
        } else {
          setError('Your current password is not correct.');
        }
      } else if (name === 'InvalidPasswordException') {
        setError(PASSWORD_POLICY_SENTENCE);
      } else if (name === 'LimitExceededException' || name === 'TooManyRequestsException') {
        setError('Too many attempts. Wait a moment and try again.');
      } else {
        setError('Your password could not be changed. Check your connection and try again.');
      }
      setIsPending(false);
      return;
    }

    setIsPending(false);
    onPasswordChanged();
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="fixed inset-0 bg-gray-500/75" onClick={onClose} />
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="password-change-dialog-title"
          tabIndex={-1}
          className="relative w-full max-w-md rounded-xl bg-white p-5 shadow-xl sm:p-6"
        >
          <h2 id="password-change-dialog-title" className="text-lg font-semibold text-gray-900">
            Change password
          </h2>

          {providerManaged ? (
            <p className="mt-2 text-sm text-gray-600">{thirdPartyAccountNote(noteProvider)}</p>
          ) : (
            <form onSubmit={(event) => { void handleSubmit(event); }} className="mt-4 space-y-4">
              <p className="text-sm text-gray-600">
                Enter your current password, then the new one. You stay signed in.
              </p>

              <div>
                <label htmlFor="password-change-current" className="block text-sm font-medium text-gray-700">
                  Current password
                </label>
                <input
                  id="password-change-current"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div>
                <label htmlFor="password-change-new" className="block text-sm font-medium text-gray-700">
                  New password
                </label>
                <input
                  id="password-change-new"
                  type="password"
                  autoComplete="new-password"
                  required
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              {error && (
                <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                  {error}
                </p>
              )}

              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isPending}
                  className="rounded-lg bg-gray-100 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isPending}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isPending ? 'Saving...' : 'Save password'}
                </button>
              </div>
            </form>
          )}

          {providerManaged && (
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg bg-gray-100 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
              >
                Close
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
