import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useEffect, useState } from 'react';
import { fetchAuthSession } from 'aws-amplify/auth';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetUsersMeQueryKey,
  useGetUsersMe,
  usePutUsersProfile,
} from '../../api/endpoints/users/users';
import {
  readAccountCapabilities,
  thirdPartyAccountNote,
  type AccountCapabilities,
} from '../../lib/account-capabilities';
import { getErrorMessage } from '../../lib/errors';
import { maskEmail, maskHandle, maskPhone } from '../../lib/masking';
import DeleteAccountDialog from './DeleteAccountDialog';
import PasswordChangeDialog from './PasswordChangeDialog';

const MAX_DISPLAY_NAME_LENGTH = 40;
const MIN_PHONE_LENGTH = 4;
const MAX_PHONE_LENGTH = 32;

/** A session that has not been read yet offers the ordinary, password-bearing entry. */
const UNSET_CAPABILITIES: AccountCapabilities = { linkedAccounts: [], canChangePassword: true };

function displayNameRefusal(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return 'Enter a display name.';
  if (trimmed.length > MAX_DISPLAY_NAME_LENGTH) {
    return `A display name can be at most ${MAX_DISPLAY_NAME_LENGTH} characters.`;
  }
  return null;
}

function phoneRefusal(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length < MIN_PHONE_LENGTH || trimmed.length > MAX_PHONE_LENGTH) {
    return `A phone number must be ${MIN_PHONE_LENGTH} to ${MAX_PHONE_LENGTH} characters.`;
  }
  return null;
}

/**
 * What the platform recorded about the signed-in person, in the caller's own
 * words: the email and phone masked at render, the linked accounts the session
 * states, an explicit edit form for the nickname and the optional phone, and the
 * two account controls — password change and account deletion.
 *
 * The wire keeps the caller's own email and phone at full fidelity, because this
 * page prefills its edit form from them; masking is a render transform only.
 */
export default function AccountInformationPage() {
  const { data: user, isLoading, isError } = useGetUsersMe();
  const updateProfile = usePutUsersProfile();
  const queryClient = useQueryClient();

  const [capabilities, setCapabilities] = useState<AccountCapabilities>(UNSET_CAPABILITIES);
  const [editing, setEditing] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [phoneDraft, setPhoneDraft] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [saved, setSaved] = useState(false);

  // The ID token is the only place this session states its external provider and
  // whether the pool holds a password for it. It never reaches the Service.
  useEffect(() => {
    let active = true;
    fetchAuthSession()
      .then((session) => session.tokens?.idToken?.payload)
      .then((payload) => {
        if (active) setCapabilities(readAccountCapabilities(payload));
      })
      .catch(() => {
        // An unreadable session keeps the ordinary entry; Cognito still refuses a
        // federated password change and the dialog maps that refusal.
      });
    return () => {
      active = false;
    };
  }, []);

  const phone = typeof user?.phoneNumber === 'string' && user.phoneNumber.length > 0
    ? user.phoneNumber
    : null;
  const provider = capabilities.linkedAccounts[0]?.provider;

  function openEditForm() {
    setNameDraft(user?.displayName ?? '');
    setPhoneDraft(phone ?? '');
    setFormError(null);
    setSaved(false);
    setEditing(true);
  }

  function cancelEditForm() {
    setEditing(false);
    setFormError(null);
  }

  function saveAccountDetails(event: React.FormEvent) {
    event.preventDefault();
    if (updateProfile.isPending) return;

    const nameProblem = displayNameRefusal(nameDraft);
    const phoneProblem = phoneRefusal(phoneDraft);
    const problem = nameProblem ?? phoneProblem;
    if (problem !== null) {
      setFormError(problem);
      return;
    }

    const trimmedName = nameDraft.trim();
    const trimmedPhone = phoneDraft.trim();
    setFormError(null);

    updateProfile.mutate(
      {
        data: {
          displayName: trimmedName,
          // An empty field is the absence of a phone, which the contract stores as
          // `null`; an empty string is refused because it is not an absence.
          phoneNumber: trimmedPhone === '' ? null : trimmedPhone,
        },
      },
      {
        onSuccess: (updatedProfile) => {
          // The returned profile replaces the cached one, so the new name is on
          // screen in the same paint: no refetch and no re-login.
          queryClient.setQueryData(getGetUsersMeQueryKey(), updatedProfile);
          setEditing(false);
          setSaved(true);
        },
        onError: (error) => {
          setFormError(getErrorMessage(error, 'Your account details could not be saved. Try again.'));
        },
      },
    );
  }

  return (
    <div className="mx-auto max-w-lg space-y-8">
      <div>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Account information</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          What the platform recorded about you, shown with the sensitive parts masked.
        </p>
      </div>

      {passwordChanged && (
        <p role="status" className="rounded-lg bg-secondary px-3 py-2 text-sm text-secondary-foreground">
          Your password was changed.
        </p>
      )}
      {saved && !editing && (
        <p role="status" className="rounded-lg bg-secondary px-3 py-2 text-sm text-secondary-foreground">
          Account details saved.
        </p>
      )}

      {isLoading && (
        <p role="status" className="text-sm text-muted-foreground">Loading your account...</p>
      )}

      {isError && !isLoading && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          Your account details could not be loaded. Check your connection and try again.
        </p>
      )}

      {user && (
        <section aria-labelledby="account-summary-heading" className="bg-background shadow rounded-lg p-6">
          <h2 id="account-summary-heading" className="text-lg font-semibold text-foreground mb-4">
            Your account
          </h2>

          <dl className="space-y-3">
            <div>
              <dt className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Display name</dt>
              <dd className="mt-0.5 text-sm text-foreground">{user.displayName ?? 'Not set'}</dd>
            </div>
            <div>
              <dt className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Email</dt>
              <dd className="mt-0.5 text-sm text-foreground">{maskEmail(user.email)}</dd>
            </div>
            {phone !== null && (
              <div>
                <dt className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Phone number</dt>
                <dd className="mt-0.5 text-sm text-foreground">{maskPhone(phone)}</dd>
              </div>
            )}
          </dl>

          <div className="mt-6">
            <h3 className="text-sm font-semibold text-foreground">Linked accounts</h3>
            {capabilities.linkedAccounts.length === 0 ? (
              <p className="mt-1 text-sm text-muted-foreground">No third-party account is linked to this account.</p>
            ) : (
              <ul className="mt-1 space-y-1">
                {capabilities.linkedAccounts.map((account) => (
                  <li key={`${account.provider}:${account.handle}`} className="text-sm text-muted-foreground">
                    <span className="font-medium text-foreground">{account.provider}</span>
                    {' · '}
                    {maskHandle(account.handle)}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {!editing && (
            <div className="mt-6">
              <Button
                type="button"
                onClick={openEditForm}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring"
              >
                Edit account details
              </Button>
            </div>
          )}
        </section>
      )}

      {user && editing && (
        <section aria-labelledby="account-edit-heading" className="bg-background shadow rounded-lg p-6">
          <h2 id="account-edit-heading" className="text-lg font-semibold text-foreground mb-4">
            Edit account details
          </h2>
          <form onSubmit={saveAccountDetails} className="space-y-4">
            <div>
              <label htmlFor="account-display-name" className="block text-sm font-medium text-muted-foreground">
                Display name
              </label>
              <Input
                id="account-display-name"
                type="text"
                value={nameDraft}
                onChange={(event) => setNameDraft(event.target.value)}
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                {MAX_DISPLAY_NAME_LENGTH} characters at most. This is the name other people see.
              </p>
            </div>

            <div>
              <label htmlFor="account-phone-number" className="block text-sm font-medium text-muted-foreground">
                Phone number
              </label>
              <Input
                id="account-phone-number"
                type="tel"
                value={phoneDraft}
                onChange={(event) => setPhoneDraft(event.target.value)}
                autoComplete="tel"
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                Optional. {MIN_PHONE_LENGTH}–{MAX_PHONE_LENGTH} characters. Leave it empty to remove it.
              </p>
            </div>

            {formError && (
              <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {formError}
              </p>
            )}

            <div className="flex justify-end gap-3">
              <Button
                type="button"
                onClick={cancelEditForm}
                disabled={updateProfile.isPending}
                className="rounded-lg bg-muted px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:opacity-50"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={updateProfile.isPending}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              >
                {updateProfile.isPending ? 'Saving...' : 'Save changes'}
              </Button>
            </div>
          </form>
        </section>
      )}

      <section aria-labelledby="account-security-heading" className="bg-background shadow rounded-lg p-6">
        <h2 id="account-security-heading" className="text-lg font-semibold text-foreground mb-4">
          Password and account
        </h2>

        {capabilities.canChangePassword ? (
          <div>
            <p className="text-sm text-muted-foreground">Change your password by confirming the current one.</p>
            <Button
              type="button"
              onClick={() => setPasswordDialogOpen(true)}
              className="mt-3 rounded-lg bg-muted px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring"
            >
              Change password
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{thirdPartyAccountNote(provider)}</p>
        )}

        <div className="mt-6 border-t border-border pt-6">
          <p className="text-sm text-muted-foreground">
            Deleting your account removes it, everything it holds and the login that reaches it. This
            cannot be undone.
          </p>
          <Button
            type="button"
            onClick={() => setDeleteDialogOpen(true)}
            className="mt-3 rounded-md bg-destructive hover:bg-destructive text-primary-foreground px-4 py-2 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-destructive"
          >
            Delete account
          </Button>
        </div>
      </section>

      {passwordDialogOpen && (
        <PasswordChangeDialog
          onClose={() => setPasswordDialogOpen(false)}
          federated={!capabilities.canChangePassword}
          provider={provider}
          onPasswordChanged={() => setPasswordChanged(true)}
        />
      )}

      {deleteDialogOpen && <DeleteAccountDialog onClose={() => setDeleteDialogOpen(false)} />}
    </div>
  );
}
