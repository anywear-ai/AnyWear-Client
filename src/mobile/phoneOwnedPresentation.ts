import { getAppMode, type AppMode } from './widthPolicy';
import { routePathnameKey } from './pathname';

/**
 * Routes that only exist as phone-owned full pages. They use the phone shell
 * presentation only when the open cycle began at phone width (or the route is
 * being left/entered in phone mode); desktop direct loads keep desktop surfaces.
 */
export function isPhoneOwnedRoute(pathname: string): boolean {
  const normalized = routePathnameKey(pathname);
  return normalized === '/wardrobe/add-photo'
    || /^\/wardrobe\/items\/[^/]+$/.test(normalized)
    || /^\/wardrobe\/outfits\/[^/]+$/.test(normalized)
    || normalized === '/fitting-room/wizard/2/add-from-outfit'
    || /^\/fitting-room\/wizard\/[^/]+$/.test(normalized);
}

let latched: 'phone' | 'desktop' | null = null;

/** The latched presentation of the currently displayed phone-owned route. */
export function getPhoneOwnedPresentation(): 'phone' | 'desktop' | null {
  return latched;
}

/**
 * Called by the observed ledger on every route entry/exit. The first screen of
 * a phone-owned route latches the presentation it opened with; moving between
 * phone-owned routes keeps that latch; leaving clears it for the next opening.
 */
export function observePhoneOwnedRouteChange(
  previousPathname: string | null,
  nextPathname: string | null,
): void {
  if (nextPathname === null || !isPhoneOwnedRoute(nextPathname)) {
    latched = null;
    return;
  }
  const wasOwned = previousPathname !== null && isPhoneOwnedRoute(previousPathname);
  if (!wasOwned || latched === null) {
    latched = getAppMode();
  }
}

/** Responsive shell chrome: phone at phone width, and while a phone-opened owned page is widened. */
export function isPhonePresentation(pathname: string, appMode: AppMode): boolean {
  return appMode === 'phone' || (isPhoneOwnedRoute(pathname) && latched === 'phone');
}

/**
 * The page surface follows the open-cycle latch, not just the current width: a
 * Dialog opened from a desktop direct-ID URL stays that same Dialog when the
 * window narrows, while a phone-opened full page widened stays the full page.
 * Shell chrome may still switch responsively around the retained surface.
 */
export function isPhoneSurface(pathname: string, appMode: AppMode): boolean {
  const owned = isPhoneOwnedRoute(pathname);
  if (owned && latched === 'desktop') return false;
  return appMode === 'phone' || (owned && latched === 'phone');
}

/** Test seam and session boundary reset. */
export function resetPhoneOwnedPresentationForTests(): void {
  latched = null;
}
