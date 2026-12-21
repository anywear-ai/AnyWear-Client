import { ArrowLeft } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';

import { Button } from '@/mobile/TouchButton';
import { isNavigationBlocked } from '@/mobile/navigationGuard';
import {
  createMyOutfitsArrivalIntent,
  coldReturnTarget,
  MY_OUTFITS_ARRIVAL_STATE_KEY,
  requestLandingFocus,
} from '@/mobile/screenReturn';
import {
  observedRoutePredecessor,
  popObservedRoute,
  useRouteHistoryVersion,
} from '@/mobile/routeHistory';
import { isTopLevelRoot } from './shellRoutes';

/**
 * The single arrow-only top-row Back control inside the fixed 44×44 leading slot.
 *
 * A top-level root renders neither a button nor a slot. Every other phone
 * screen keeps the same 44×44 box whether it holds the button or not: the empty
 * box has no content, no role, no tab stop and no accessibility-tree node. The
 * button fills the slot and shows only the decorative ArrowLeft glyph; its
 * accessible name is exactly `Back` for a chronological return and the existing
 * destination-specific fallback name for a cold child.
 */
export default function TopRowBack() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useRouteHistoryVersion();

  // An exact top-level root never offers a return, cold or warm. Root→root
  // switches remain chronological ledger pushes; only this affordance is absent.
  if (isTopLevelRoot(pathname)) return null;

  const hasPredecessor = observedRoutePredecessor() !== null;
  const fallback = hasPredecessor ? null : coldReturnTarget(pathname);
  const show = hasPredecessor || fallback !== null;

  const onBack = () => {
    // A protected in-page submit refuses every route-leaving path, including Back.
    if (isNavigationBlocked()) return;
    if (hasPredecessor) {
      // The ledger consumes the predecessor before React Router pops. If no
      // handler is installed yet (a router-less unit mount) try the plain pop.
      if (!popObservedRoute()) navigate(-1);
      return;
    }
    if (fallback === null) return;
    if (fallback.landing === 'my-outfits') {
      navigate(fallback.to, {
        replace: true,
        state: {
          [MY_OUTFITS_ARRIVAL_STATE_KEY]: createMyOutfitsArrivalIntent(),
        },
      });
      return;
    }
    requestLandingFocus();
    navigate(fallback.to, { replace: true });
  };

  return (
    <div
      data-testid="top-row-back-slot"
      className="flex h-11 w-11 shrink-0 items-stretch"
    >
      {show ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={hasPredecessor ? 'Back' : fallback?.accessibleName}
          onClick={onBack}
          data-testid="top-row-back"
          className="flex h-11 w-11 min-w-0 items-center justify-center rounded-md p-0"
        >
          <ArrowLeft aria-hidden="true" className="size-5 shrink-0" />
        </Button>
      ) : null}
    </div>
  );
}
