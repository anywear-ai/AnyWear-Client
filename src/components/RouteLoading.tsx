import { Alert, AlertTitle } from '@/components/ui/alert';
import { Spinner } from '@/components/ui/spinner';

/**
 * The page-area wait for a route module. It is content-sized by design: the
 * navigation stays visible and usable because this card never leaves the page
 * column, unlike the full-page bootstrap overlay.
 */
export default function RouteLoading({ destination }: { destination: string }) {
  return (
    <Alert role="status">
      <Spinner aria-hidden="true" />
      <AlertTitle>Loading {destination}...</AlertTitle>
    </Alert>
  );
}
