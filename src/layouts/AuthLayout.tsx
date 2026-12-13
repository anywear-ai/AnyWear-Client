import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import RouteErrorBoundary from '../components/RouteErrorBoundary';
import RouteLoading from '../components/RouteLoading';
import { routeDestinationName } from '../lib/routeDestination';

export default function AuthLayout() {
  const location = useLocation();

  return (
    <div className="min-h-screen bg-muted flex flex-col justify-center py-12 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <h2 className="mt-6 text-center text-3xl font-extrabold text-foreground">
          AnyWear
        </h2>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-background py-8 px-4 shadow sm:rounded-lg sm:px-10">
          <RouteErrorBoundary key={location.pathname}>
            <Suspense
              key={location.pathname}
              fallback={<RouteLoading destination={routeDestinationName(location.pathname)} />}
            >
              <Outlet />
            </Suspense>
          </RouteErrorBoundary>
        </div>
      </div>
    </div>
  );
}
