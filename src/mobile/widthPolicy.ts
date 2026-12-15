import { useSyncExternalStore } from 'react';

export type AppMode = 'phone' | 'desktop';

export const DESKTOP_MIN_WIDTH_PX = 768;
export const DESKTOP_MEDIA_QUERY = `(min-width: ${DESKTOP_MIN_WIDTH_PX}px)`;

let mediaQueryList: MediaQueryList | null = null;

function query(): MediaQueryList {
  if (mediaQueryList === null) {
    mediaQueryList = window.matchMedia(DESKTOP_MEDIA_QUERY);
  }
  return mediaQueryList;
}

export function subscribeToAppMode(onStoreChange: () => void): () => void {
  const list = query();
  list.addEventListener('change', onStoreChange);
  return () => list.removeEventListener('change', onStoreChange);
}

/** Phone is the strict inverse of the single desktop media query. */
export function getAppMode(): AppMode {
  return query().matches ? 'desktop' : 'phone';
}

/** There is no server render; the app is a Vite SPA inside a WebView. */
export function getInitialAppMode(): AppMode {
  return 'phone';
}

export function useAppMode(): AppMode {
  return useSyncExternalStore(subscribeToAppMode, getAppMode, getInitialAppMode);
}

/** Test-only seam: forget the cached MediaQueryList after replacing matchMedia. */
export function resetWidthPolicyForTests(): void {
  mediaQueryList = null;
}
