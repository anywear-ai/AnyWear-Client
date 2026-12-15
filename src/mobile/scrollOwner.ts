import { getAppMode, type AppMode } from './widthPolicy';

let routeRegion: HTMLElement | null = null;

export function setRouteScrollRegion(element: HTMLElement | null): void {
  routeRegion = element;
}

export function getRouteScrollRegion(): HTMLElement | null {
  return routeRegion;
}

export function getScrollOwner(mode: AppMode = getAppMode()): HTMLElement | Window {
  return mode === 'phone' && routeRegion !== null ? routeRegion : window;
}

export function scrollOwnerTo(options: ScrollToOptions = {}): void {
  const owner = getScrollOwner();
  if (owner === window) {
    window.scrollTo({ top: 0, ...options });
  } else {
    owner.scrollTo({ top: 0, ...options });
  }
}

/** Reset only the owner that currently owns the route's scrolling. */
export function resetRouteScroll(mode: AppMode = getAppMode()): void {
  if (mode === 'phone' && routeRegion !== null) {
    routeRegion.scrollTop = 0;
  } else {
    window.scrollTo({ top: 0 });
  }
}
