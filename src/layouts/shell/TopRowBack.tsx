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

/**
 * The single top-row Back control inside the always-reserved 72×44 slot.
 *
 * A horizontal sizer with the same content always occupies the slot, so the
 * title and Ask Stylist never shift when Back appears. It is invisible,
 * `aria-hidden`, non-interactive and outside focus order; the occupied state
 * overlays the same box with one native button. At larger text scaling the
 * sizer grows to keep `Back` whole in both states.
 */
export default function TopRowBack() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useRouteHistoryVersion();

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
      className="relative flex h-11 shrink-0 items-stretch"
    >
      <span
        aria-hidden="true"
        data-testid="top-row-back-sizer"
        className="invisible flex h-11 min-w-[72px] items-center gap-1 whitespace-nowrap px-1.5 text-sm font-medium"
      >
        <ArrowLeft className="size-5 shrink-0" />
        <span>Back</span>
      </span>
      {show ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={fallback?.accessibleName}
          onClick={onBack}
          data-testid="top-row-back"
          className="absolute inset-0 flex h-11 w-full min-w-0 items-center justify-start gap-1 whitespace-nowrap rounded-md px-1.5 text-sm font-medium"
        >
          <ArrowLeft aria-hidden="true" className="size-5 shrink-0" />
          <span>Back</span>
        </Button>
      ) : null}
    </div>
  );
}
