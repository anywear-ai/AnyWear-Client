import { Suspense, useEffect, useRef } from 'react';
import { Outlet, useLocation } from 'react-router-dom';

import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { RouteHistoryObserver } from '@/mobile/routeHistory';
import { resetRouteScroll, setRouteScrollRegion } from '@/mobile/scrollOwner';
import { AndroidBackCoordinator } from '@/mobile/useAndroidBack';
import { useAppMode } from '@/mobile/widthPolicy';
import ProfileSyncStatus from '../components/ProfileSyncStatus';
import RouteErrorBoundary from '../components/RouteErrorBoundary';
import RouteLoading from '../components/RouteLoading';
import { routeDestinationName } from '../lib/routeDestination';
import MobileBottomBar from './shell/MobileBottomBar';
import RootNavigation from './shell/RootNavigation';
import ShellTopRow from './shell/ShellTopRow';

/**
 * The signed-in shell: desktop keeps the official shadcn Sidebar and document
 * scroll; phone swaps only navigation siblings for the persistent five-slot
 * bar and scrolls inside the bounded route region.
 */
export default function MainLayout() {
  const location = useLocation();
  const appMode = useAppMode();
  const isPhone = appMode === 'phone';
  const isStylist = location.pathname === '/stylist';
  const routeRegionRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef(appMode);

  useEffect(() => {
    modeRef.current = appMode;
  }, [appMode]);

  useEffect(() => {
    setRouteScrollRegion(routeRegionRef.current);
    return () => setRouteScrollRegion(null);
  }, []);

  useEffect(() => {
    resetRouteScroll(modeRef.current);
  }, [location.pathname]);

  return (
    <TooltipProvider>
      <div
        className={cn(
          isPhone ? 'flex h-dvh flex-col overflow-hidden' : undefined,
          !isPhone && isStylist ? 'flex h-svh flex-col overflow-hidden' : undefined,
        )}
      >
        <RouteHistoryObserver />
        <AndroidBackCoordinator />
        <SidebarProvider
          className={cn(
            isPhone ? 'h-full min-h-0 min-w-0 overflow-hidden' : undefined,
            !isPhone && isStylist ? 'h-full min-h-0' : undefined,
          )}
        >
          <RootNavigation />

          <SidebarInset
            className={cn(
              isPhone ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden' : undefined,
              !isPhone && isStylist ? 'min-h-0' : undefined,
            )}
          >
            <ShellTopRow />

            <div
              ref={routeRegionRef}
              className={isPhone
                ? isStylist
                  ? 'flex min-h-0 flex-1 flex-col gap-4 overflow-hidden p-4'
                  : 'flex min-h-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain p-4'
                : isStylist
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
            {isPhone ? <MobileBottomBar /> : null}
          </SidebarInset>
        </SidebarProvider>
      </div>
    </TooltipProvider>
  );
}
