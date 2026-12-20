import { getAppMode, type AppMode } from './widthPolicy';
import { normalizePathname } from './pathname';

/**
 * Routes that only exist as phone-owned full pages. They use the phone shell
 * presentation only when the open cycle began at phone width (or the route is
 * being left/entered in phone mode); desktop direct loads keep desktop surfaces.
 */
export function isPhoneOwnedRoute(pathname: string): boolean {
  const base = normalizePathname(pathname);
  const normalized = base === '/' ? '/dashboard' : base;
  return normalized === '/wardrobe/add-photo'
    || /^\/wardrobe\/items\/[^/]+\/?$/.test(normalized)
    || /^\/wardrobe\/outfits\/[^/]+\/?$/.test(normalized)
    || /^\/fitting-room\/wizard\/[^/]+\/?$/.test(normalized);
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

/** True while the current route should present the phone shell/owned page. */
export function isPhonePresentation(pathname: string, appMode: AppMode): boolean {
  return appMode === 'phone' || (isPhoneOwnedRoute(pathname) && latched === 'phone');
}

/** Test seam and session boundary reset. */
export function resetPhoneOwnedPresentationForTests(): void {
  latched = null;
}
