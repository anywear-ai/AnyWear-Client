import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import RouteErrorBoundary from '../components/RouteErrorBoundary';
import RouteLoading from '../components/RouteLoading';
import { routeDestinationName } from '../lib/routeDestination';

export default function AuthLayout() {
  const location = useLocation();

  return (
    <main className="flex min-h-svh flex-col items-center justify-start gap-6 bg-muted p-6 md:justify-center md:p-10">
      <div className="flex w-full max-w-sm flex-col gap-2">
        <p className="text-center text-lg font-semibold">AnyWear</p>
        <RouteErrorBoundary key={location.pathname}>
          <Suspense
            key={location.pathname}
            fallback={<RouteLoading destination={routeDestinationName(location.pathname)} />}
          >
            <Outlet />
          </Suspense>
        </RouteErrorBoundary>
      </div>
    </main>
  );
}
