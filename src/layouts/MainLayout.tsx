import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import ProfileSyncStatus from '../components/ProfileSyncStatus';
import RouteErrorBoundary from '../components/RouteErrorBoundary';
import RouteLoading from '../components/RouteLoading';
import { routeDestinationName } from '../lib/routeDestination';
import MobileRootNavigation from './shell/MobileRootNavigation';
import RootNavigation from './shell/RootNavigation';
import ShellTopRow from './shell/ShellTopRow';

/**
 * The signed-in shell: the root navigation, the top row and the routed content.
 *
 * This layout owns composition and the route content host only. The left column
 * (`RootNavigation`), the bottom bar (`MobileRootNavigation`), the top row
 * (`ShellTopRow`), the account cluster and the chat entry each own their own
 * markup and state.
 */
export default function MainLayout() {
  const location = useLocation();

  return (
    <div className="min-h-screen bg-gray-100 sm:flex">
      <RootNavigation />

      <div className="flex min-w-0 flex-1 flex-col">
        <ShellTopRow />

        {/* `pb-24` below `sm` keeps the last card scrollable clear of the fixed
            bottom navigation; `sm:pb-6` is the same promise at the breakpoint
            that has no bar. The safe-area inset itself is consumed by the
            Android shell (MainActivity), not by CSS, so this is the only bottom
            clearance the shell owns. */}
        <main className="mx-auto w-full max-w-7xl flex-1 px-4 pt-6 pb-24 sm:px-6 sm:pb-6 lg:px-8">
          <ProfileSyncStatus />
          {/* Keyed by path so a navigation mounts a boundary with no revealed
              content: the fallback can then name the destination instead of the
              transition retaining the previous page. The error boundary sits
              outside the Suspense so a rejected route module lands in it. */}
          <RouteErrorBoundary key={location.pathname}>
            <Suspense
              key={location.pathname}
              fallback={<RouteLoading destination={routeDestinationName(location.pathname)} />}
            >
              <Outlet />
            </Suspense>
          </RouteErrorBoundary>
        </main>
      </div>

      <MobileRootNavigation />
    </div>
  );
}
