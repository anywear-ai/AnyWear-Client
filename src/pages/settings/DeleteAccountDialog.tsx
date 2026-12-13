import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useDeleteUsersMe } from '../../api/endpoints/users/users';
import { getHttpStatus } from '../../lib/errors';
import { useAuthStore } from '../../store/authStore';
import useAccessibleDialog from '../../hooks/useAccessibleDialog';

/** The word the person types, exactly, before the destructive action is offered. */
const CONFIRMATION_WORD = 'DELETE';

interface DeleteAccountDialogProps {
  onClose: () => void;
}

interface DeleteFailure {
  status?: number;
  code?: string;
  activeTaskCount?: number;
  generationCount?: number;
}

function readFailure(error: unknown): DeleteFailure {
  if (typeof error !== 'object' || error === null) return {};
  const body = (error as { response?: { data?: unknown } }).response?.data;
  if (typeof body !== 'object' || body === null) return { status: getHttpStatus(error) };

  const record = body as Record<string, unknown>;
  const details = record.details;
  const detailRecord = typeof details === 'object' && details !== null
    ? (details as Record<string, unknown>)
    : {};

  return {
    status: getHttpStatus(error),
    code: typeof record.error === 'string' ? record.error : undefined,
    activeTaskCount: typeof detailRecord.active_task_count === 'number' ? detailRecord.active_task_count : undefined,
    generationCount: typeof detailRecord.generation_count === 'number' ? detailRecord.generation_count : undefined,
  };
}

function plural(count: number, singular: string, pluralForm: string): string {
  return count === 1 ? singular : pluralForm;
}

/**
 * The account delete is a hard delete: the rows, the stored objects and the
 * Cognito identity all go, the identity last. This dialog states that plainly
 * and holds the affirmative behind the typed word, so nothing irreversible is
 * one mis-click away.
 *
 * The answers are mapped by what actually happened, not by status code alone:
 * `409` deleted nothing, `502 IDENTITY_DELETION_INCOMPLETE` is retryable with
 * the same request, `502 OBJECT_DELETION_INCOMPLETE` is a completed deletion
 * whose files are still being cleaned, and a network failure proves nothing.
 */
export default function DeleteAccountDialog({ onClose }: DeleteAccountDialogProps) {
  const dialogRef = useAccessibleDialog(onClose);
  const navigate = useNavigate();
  const endDeletedSession = useAuthStore((state) => state.endDeletedSession);
  const deleteAccount = useDeleteUsersMe();

  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [retryable, setRetryable] = useState(false);

  const confirmed = confirmation === CONFIRMATION_WORD;

  function finishDeletion() {
    // The identity behind this session is already gone, so Amplify's `signOut()`
    // would fail against it: the session ends locally by removing its keys.
    endDeletedSession();
    navigate('/login', { replace: true });
  }

  function requestDeletion() {
    if (deleteAccount.isPending) return;
    setError(null);
    setRetryable(false);
    deleteAccount.mutate(undefined, {
      onSuccess: () => finishDeletion(),
      onError: (failure) => {
        const { status, code, activeTaskCount, generationCount } = readFailure(failure);

        if (code === 'OBJECT_DELETION_INCOMPLETE') {
          // Every row and the identity are already gone; only stored files are
          // still being cleaned up, and the worker reaper retries that manifest.
          finishDeletion();
          return;
        }

        if (code === 'IDENTITY_DELETION_INCOMPLETE') {
          setRetryable(true);
          setError(
            'Your account data is already gone, but the sign-in could not be removed yet. Nothing else needs to change: try again to finish it.',
          );
          return;
        }

        if (status === 409 || code === 'ACCOUNT_WORK_IN_PROGRESS') {
          const tasks = activeTaskCount ?? 0;
          const generations = generationCount ?? 0;
          setError(
            `Nothing was deleted: ${tasks} ${plural(tasks, 'task', 'tasks')} and ${generations} ${plural(generations, 'try-on', 'try-ons')} are still running. Wait for them to finish, then confirm again.`,
          );
          return;
        }

        if (status === 503) {
          setError('Something else was using your account, so nothing was deleted. Try again.');
          return;
        }

        if (typeof status === 'number' && status >= 500) {
          setError(`Account deletion failed (server error ${status}). Try again.`);
          return;
        }

        if (typeof status === 'number') {
          setError(`Account deletion failed (status ${status}). Try again.`);
          return;
        }

        setError('Could not reach the server. Check your connection and try again.');
      },
    });
  }

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto">
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="fixed inset-0 bg-muted/75" onClick={onClose} />
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-account-dialog-title"
          aria-describedby="delete-account-dialog-description"
          tabIndex={-1}
          className="relative w-full max-w-md rounded-xl bg-background p-5 shadow-xl sm:p-6"
        >
          <h2 id="delete-account-dialog-title" className="text-lg font-semibold text-foreground">
            Delete account
          </h2>
          <p id="delete-account-dialog-description" className="mt-2 text-sm text-muted-foreground">
            Your account, everything it holds and the login that reaches it are permanently removed.
            This cannot be undone.
          </p>

          <label htmlFor="delete-account-confirmation" className="mt-4 block text-sm font-medium text-muted-foreground">
            Type DELETE to confirm
          </label>
          <Input
            id="delete-account-confirmation"
            type="text"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            autoComplete="off"
            className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring"
          />

          {error && (
            <p role="alert" className="mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
          )}

          <div className="mt-5 flex justify-end gap-3">
            <Button
              type="button"
              onClick={onClose}
              disabled={deleteAccount.isPending}
              className="rounded-lg bg-muted px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:opacity-50"
            >
              Cancel
            </Button>
            {retryable && (
              <Button
                type="button"
                onClick={requestDeletion}
                disabled={deleteAccount.isPending}
                className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              >
                Try again
              </Button>
            )}
            <Button
              type="button"
              onClick={requestDeletion}
              disabled={!confirmed || deleteAccount.isPending}
              className="rounded-lg bg-destructive px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-destructive focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              {deleteAccount.isPending ? 'Deleting...' : 'Delete account permanently'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
