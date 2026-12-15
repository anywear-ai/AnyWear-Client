import { Suspense } from 'react';
import { Outlet, useLocation } from 'react-router-dom';

import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import ProfileSyncStatus from '../components/ProfileSyncStatus';
import RouteErrorBoundary from '../components/RouteErrorBoundary';
import RouteLoading from '../components/RouteLoading';
import { routeDestinationName } from '../lib/routeDestination';
import RootNavigation from './shell/RootNavigation';
import ShellTopRow from './shell/ShellTopRow';

/**
 * The signed-in shell: the official shadcn `Sidebar` (a `Sheet` on mobile),
 * the top row and the routed content. The bottom bar and its reserved centre
 * slot were retired for the standard `Sidebar` + mobile `Sheet` (D14).
 */
export default function MainLayout() {
  const location = useLocation();
  const isStylist = location.pathname === '/stylist';

  return (
    <TooltipProvider>
      <div className={isStylist ? 'flex h-svh flex-col overflow-hidden' : undefined}>
        <SidebarProvider>
          <RootNavigation />

          <SidebarInset>
            <ShellTopRow />

            <div
              className={isStylist
                ? 'flex min-h-0 flex-1 flex-col gap-4 p-4 lg:p-6'
                : 'flex flex-1 flex-col gap-4 p-4 lg:p-6'}
            >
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
            </div>
          </SidebarInset>
        </SidebarProvider>
      </div>
    </TooltipProvider>
  );
}
