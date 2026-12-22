import { Suspense, useEffect, useRef } from 'react';
import { Outlet, useLocation } from 'react-router-dom';

import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { RouteHistoryObserver, useRouteTransition } from '@/mobile/routeHistory';
import {
  consumeLandingFocus,
  consumeRouteLandingFocusSkip,
  focusRouteLanding,
} from '@/mobile/screenReturn';
import { resetRouteScroll, setRouteScrollRegion } from '@/mobile/scrollOwner';
import { AndroidBackCoordinator } from '@/mobile/useAndroidBack';
import { useAppMode } from '@/mobile/widthPolicy';
import { useChatCapabilityStore } from '@/store/chatCapabilityStore';
import { useChatLayerStore } from '@/store/chatLayerStore';
import ChatSessionBridge from '@/components/stylist/ChatSessionBridge';
import StylistLayerHost from '@/components/stylist/StylistLayer';
import { resetFittingRoomSession } from '@/mobile/fittingRoomSession';
import ProfileSyncStatus from '../components/ProfileSyncStatus';
import PhoneFittingRoomGenerationHost from '../pages/fitting-room/PhoneFittingRoomGenerationHost';
import RouteErrorBoundary from '../components/RouteErrorBoundary';
import RouteLoading from '../components/RouteLoading';
import { routeDestinationName } from '../lib/routeDestination';
import MobileBottomBar from './shell/MobileBottomBar';
import RootNavigation from './shell/RootNavigation';
import ShellTopRow from './shell/ShellTopRow';
import { isPhonePresentation } from './shell/shellRoutes';
import { normalizePathname } from '@/mobile/pathname';
import {
  clearOutfitReturnFocusState,
  consumeOutfitReturnFocusLandingSkip,
} from '@/mobile/outfitReturnFocus';
import { clearOutfitLookAttempts } from '@/mobile/outfitLookAttemptStore';
import { clearAcceptedOutfitLookHandoffs } from '@/mobile/outfitLookHandoff';

/**
 * The signed-in shell: desktop keeps the official shadcn Sidebar and document
 * scroll; phone swaps only navigation siblings for the persistent five-slot
 * bar and scrolls inside the bounded route region.
 */
export default function MainLayout() {
  const location = useLocation();
  const appMode = useAppMode();
  const conversationsEnabled = useChatCapabilityStore((state) => state.conversationsEnabled);
  const layerPhase = useChatLayerStore((state) => state.phase);
  const inertWorkbench = conversationsEnabled && appMode === 'phone' && layerPhase === 'summoned';
  const pathname = normalizePathname(location.pathname);
  const isPhone = isPhonePresentation(pathname, appMode);
  const isStylist = pathname.toLowerCase() === '/stylist';
  const routeRegionRef = useRef<HTMLDivElement>(null);
  const modeRef = useRef(appMode);
  const transition = useRouteTransition();
  const seenTransition = useRef(transition.token);

  useEffect(() => {
    // A phone-owned full page keeps the phone route-region scroll owner when a
    // widened window stays on that mounted page.
    modeRef.current = isPhone ? 'phone' : appMode;
  }, [appMode, isPhone]);

  useEffect(() => {
    setRouteScrollRegion(routeRegionRef.current);
    return () => setRouteScrollRegion(null);
  }, []);

  useEffect(() => {
    resetRouteScroll(modeRef.current);
  }, [location.pathname]);

  // The Fitting Room wizard controller is in-memory, signed-in-session state:
  // leaving the authenticated shell resets it (logout, 401, refusal, session).
  useEffect(() => () => {
    resetFittingRoomSession();
    clearOutfitLookAttempts();
    clearAcceptedOutfitLookHandoffs();
    clearOutfitReturnFocusState();
  }, []);

  // Directional page transitions are driven by the observed ledger: PUSH enters
  // from the right, a POP reverses it, REPLACE (and any reset) stays instant.
  // Reduced motion is enforced in CSS, so history, guards and focus do not change.
  useEffect(() => {
    if (transition.token === seenTransition.current) return;
    seenTransition.current = transition.token;
    const region = routeRegionRef.current;
    // Consume the explicit outfit landing skip in every presentation mode and
    // even before the phone-only early return below: a desktop direct-Dialog
    // acceptance arms it before its replace, and a stale flag must never
    // suppress a later phone Back heading landing after resize.
    const explicitOutfitLanding = consumeOutfitReturnFocusLandingSkip();
    const explicitAddFromOutfitLanding = consumeRouteLandingFocusSkip();
    if (region === null) return;
    region.classList.remove('anywear-screen-forward', 'anywear-screen-back');
    // Component modes §6: the app-owned directional animations and phone
    // landing focus are phone-only. Desktop navigation stays exactly as before:
    // the ledger still records screens, but nothing animates or takes focus.
    if (!isPhone) return;
    if (transition.kind !== 'none' && !transition.suppressDirectional) {
      // Restart the keyframe even when two consecutive pushes share a kind.
      void region.offsetWidth;
      region.classList.add(
        transition.kind === 'forward' ? 'anywear-screen-forward' : 'anywear-screen-back',
      );
    }

    const landing = !explicitOutfitLanding && !explicitAddFromOutfitLanding
      && (transition.kind === 'back' || consumeLandingFocus());
    let cancelled = false;
    let frame = 0;
    let attempts = 0;
    if (landing) {
      const attempt = () => {
        if (cancelled) return;
        if (!focusRouteLanding(routeRegionRef.current)) {
          attempts += 1;
          if (attempts < 60) frame = requestAnimationFrame(attempt);
        }
      };
      attempt();
    }

    const clear = () => {
      region.classList.remove('anywear-screen-forward', 'anywear-screen-back');
    };
    region.addEventListener('animationend', clear, { once: true });
    return () => {
      cancelled = true;
      if (frame !== 0) cancelAnimationFrame(frame);
      region.removeEventListener('animationend', clear);
      clear();
    };
  }, [transition.token, transition.kind, transition.suppressDirectional, isPhone]);

  return (
    <TooltipProvider>
      <div
        data-slot="workbench-shell"
        inert={inertWorkbench ? true : undefined}
        className={cn(
          isPhone ? 'flex h-dvh flex-col overflow-hidden' : undefined,
          !isPhone && isStylist ? 'flex h-svh flex-col overflow-hidden' : undefined,
        )}
      >
        <RouteHistoryObserver />
        <AndroidBackCoordinator />
        <PhoneFittingRoomGenerationHost />
        <ChatSessionBridge />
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
              data-testid="route-region"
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
      {conversationsEnabled ? <StylistLayerHost /> : null}
    </TooltipProvider>
  );
}
