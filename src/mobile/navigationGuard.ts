import { useEffect } from 'react';
import { registerControlledOverlay } from './overlayRegistry';

let navigationGuards = 0;

/** True while an in-page protected submit refuses route-leaving. */
export function isNavigationBlocked(): boolean {
  return navigationGuards > 0;
}

/** Hold navigation until the returned release function runs. */
export function acquireNavigationGuard(): () => void {
  navigationGuards += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    navigationGuards = Math.max(0, navigationGuards - 1);
  };
}

/**
 * An inline protected submit (the Fitting Room's phone room creation form)
 * refuses route-leaving while pending. Links are blocked at the document click
 * boundary; the top-row Back and centre Add check `isNavigationBlocked`, and the
 * guarded surface itself registers as a controlled overlay for Android Back.
 */
export function useRouteLeaveGuard(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    const release = acquireNavigationGuard();
    const onClickCapture = (event: MouseEvent) => {
      if (!isNavigationBlocked()) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const link = target.closest('a[href], [role="link"]');
      if (link !== null) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener('click', onClickCapture, true);
    return () => {
      document.removeEventListener('click', onClickCapture, true);
      release();
    };
  }, [active]);
}

export function resetNavigationGuardsForTests(): void {
  navigationGuards = 0;
}

/**
 * A full-page protected submit holds the same guard as the inline create form:
 * links and the top-row Back are refused, and a no-op controlled overlay makes
 * Android Back consume the event without popping the route.
 */
export function useProtectedRouteLeave(active: boolean, id: string): void {
  useRouteLeaveGuard(active);
  useEffect(() => {
    if (!active) return undefined;
    return registerControlledOverlay({
      id,
      element: null,
      dismiss: () => undefined,
    });
  }, [active, id]);
}
