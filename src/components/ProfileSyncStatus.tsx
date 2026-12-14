import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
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
      <Alert role="status">
        <AlertTitle>Checking your profile...</AlertTitle>
      </Alert>
    );
  }

  if (isError) {
    return (
      <Alert role="status">
        <AlertTitle>
          We couldn&apos;t load your profile. Some features may be unavailable until it loads.
        </AlertTitle>
        <AlertDescription>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => { void refetch(); }}
            disabled={isFetching}
          >
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  return null;
}
