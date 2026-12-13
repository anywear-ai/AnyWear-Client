import { Button } from '@/components/ui/button';
import { useGetUsersMe } from '../api/endpoints/users/users';

/**
 * The non-blocking profile state inside the signed-in shell. It renders nothing
 * once a profile exists, and it never replaces the navigation or the routed
 * page: a pending or failed profile read is a notice beside the content, and its
 * retry re-runs the request instead of reloading the document.
 */
export default function ProfileSyncStatus() {
  const { data, isPending, isError, isFetching, refetch } = useGetUsersMe();

  if (data) return null;

  if (isPending) {
    return (
      <div
        role="status"
        className="mb-4 rounded-lg border border-border bg-background px-4 py-3 text-sm text-muted-foreground shadow-sm"
      >
        Checking your profile...
      </div>
    );
  }

  if (isError) {
    return (
      <div
        role="status"
        className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted px-4 py-3 text-sm text-muted-foreground shadow-sm"
      >
        <p>We couldn&apos;t load your profile. Some features may be unavailable until it loads.</p>
        <Button
          type="button"
          onClick={() => { void refetch(); }}
          disabled={isFetching}
          className="inline-flex items-center rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Retry
        </Button>
      </div>
    );
  }

  return null;
}
