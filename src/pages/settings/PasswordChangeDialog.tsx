import { useState } from 'react';
import { fetchAuthSession, updatePassword } from 'aws-amplify/auth';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { Input } from '@/components/ui/input';
import { ResponsiveOverlay } from '@/mobile/ResponsiveOverlay';
import { COARSE_TARGET } from '@/mobile/touch';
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

  const formId = 'password-change-form';
  return (
    <ResponsiveOverlay
      open
      onOpenChange={(open) => { if (!open && !isPending) onClose(); }}
      title="Change password"
      description={providerManaged
        ? thirdPartyAccountNote(noteProvider)
        : 'Enter your current password, then the new one. You stay signed in.'}
      footer={providerManaged ? undefined : (
        <>
          <Button
            type="button"
            variant="outline"
            className={COARSE_TARGET}
            onClick={() => { if (!isPending) onClose(); }}
            disabled={isPending}
          >
            Cancel
          </Button>
          <Button type="submit" form={formId} className={COARSE_TARGET} disabled={isPending}>
            {isPending ? 'Saving...' : 'Save password'}
          </Button>
        </>
      )}
    >
      {providerManaged ? null : (
          <form id={formId} onSubmit={(event) => { void handleSubmit(event); }} className="space-y-4">
            <div>
              <label htmlFor="password-change-current" className="block text-sm font-medium text-muted-foreground">
                Current password
              </label>
              <Input
                id="password-change-current"
                type="password"
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                disabled={isPending}
              />
            </div>

            <div>
              <label htmlFor="password-change-new" className="block text-sm font-medium text-muted-foreground">
                New password
              </label>
              <Input
                id="password-change-new"
                type="password"
                autoComplete="new-password"
                required
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                disabled={isPending}
              />
            </div>

            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

          </form>
      )}
    </ResponsiveOverlay>
  );
}
