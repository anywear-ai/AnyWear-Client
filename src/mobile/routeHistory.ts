import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { observePhoneOwnedRouteChange } from './phoneOwnedPresentation';
import { isTopLevelRoot } from '@/layouts/shell/shellRoutes';

export interface ObservedRoute {
  key: string;
  pathname: string;
}

export type ScreenTransitionKind = 'forward' | 'back' | 'none';

export interface ScreenTransition {
  token: number;
  kind: ScreenTransitionKind;
  /**
   * True when both the actually displayed source and the destination are exact
   * top-level roots: the ledger still records the PUSH/POP as `forward`/`back`,
   * but the presenter applies no directional slide. Presentation only.
   */
  suppressDirectional: boolean;
}

let entries: ObservedRoute[] = [];
let index = -1;
let popHandler: (() => void) | null = null;
let version = 0;
let pendingPopAnimation = false;
let transition: ScreenTransition = { token: 0, kind: 'none', suppressDirectional: false };
const listeners = new Set<() => void>();

function emit(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

function setTransition(kind: ScreenTransitionKind, suppressDirectional = false): void {
  transition = { token: transition.token + 1, kind, suppressDirectional };
}

function isRootPair(from: string | null | undefined, to: string | null | undefined): boolean {
  return typeof from === 'string' && typeof to === 'string'
    && isTopLevelRoot(from) && isTopLevelRoot(to);
}

export function subscribeRouteHistory(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getRouteHistoryVersion(): number {
  return version;
}

export function getRouteTransition(): ScreenTransition {
  return transition;
}

/** Re-renders when the observed ledger changes (a predecessor appeared or went away). */
export function useRouteHistoryVersion(): number {
  return useSyncExternalStore(subscribeRouteHistory, getRouteHistoryVersion, getRouteHistoryVersion);
}

/** The animation intent of the latest observed route change. */
export function useRouteTransition(): ScreenTransition {
  return useSyncExternalStore(subscribeRouteHistory, getRouteTransition, getRouteTransition);
}

export function resetRouteHistory(current?: { key: string; pathname: string }): void {
  pendingPopAnimation = false;
  setTransition('none');
  if (current === undefined) {
    entries = [];
    index = -1;
  } else {
    entries = [{ key: current.key, pathname: current.pathname }];
    index = 0;
  }
  observePhoneOwnedRouteChange(null, current?.pathname ?? null);
  emit();
}

export function observeRouteChange(
  location: { key: string; pathname: string },
  navigationType: string,
): void {
  const previousPathname = index >= 0 ? entries[index]?.pathname ?? null : null;
  if (navigationType === 'REPLACE') {
    if (index < 0) {
      entries = [{ key: location.key, pathname: location.pathname }];
      index = 0;
    } else {
      entries[index] = { key: location.key, pathname: location.pathname };
    }
    pendingPopAnimation = false;
    setTransition('none');
    observePhoneOwnedRouteChange(previousPathname, location.pathname);
    emit();
    return;
  }
  if (navigationType === 'PUSH') {
    entries = entries.slice(0, index + 1);
    entries.push({ key: location.key, pathname: location.pathname });
    index = entries.length - 1;
    pendingPopAnimation = false;
    setTransition('forward', isRootPair(previousPathname, location.pathname));
    observePhoneOwnedRouteChange(previousPathname, location.pathname);
    emit();
    return;
  }
  // A browser-pop entry only joins the ledger when its key was observed here.
  const previousIndex = index;
  const found = entries.findIndex((entry) => entry.key === location.key);
  if (found >= 0) {
    entries[found] = { key: location.key, pathname: location.pathname };
    index = found;
    // The top-row Back consumes its predecessor before asking React Router to
    // pop, so the cursor is already at the destination when the POP arrives.
    const wasPendingPopAnimation = pendingPopAnimation;
    // The top-row Back consumes its predecessor before asking React Router to
    // pop, so `previousPathname` is already the destination for that path. The
    // actually displayed source is the entry one step forward in that case.
    const displayedSource = wasPendingPopAnimation
      ? entries[previousIndex + 1]?.pathname ?? previousPathname
      : previousPathname;
    const kind: ScreenTransitionKind = wasPendingPopAnimation || found < previousIndex
      ? 'back'
      : found > previousIndex
        ? 'forward'
        : 'none';
    pendingPopAnimation = false;
    setTransition(kind, kind !== 'none' && isRootPair(displayedSource, location.pathname));
    observePhoneOwnedRouteChange(previousPathname, location.pathname);
    emit();
    return;
  }
  pendingPopAnimation = false;
  resetRouteHistory(location);
}

export function observedRouteHistory(): readonly ObservedRoute[] {
  return entries;
}

export function observedRouteIndex(): number {
  return index;
}

export function observedRoutePredecessor(): ObservedRoute | null {
  return index > 0 ? entries[index - 1] ?? null : null;
}

/** Consume one predecessor only after the ledger observed an earlier entry. */
export function consumeObservedRoutePredecessor(): ObservedRoute | null {
  if (index <= 0) return null;
  index -= 1;
  emit();
  return entries[index] ?? null;
}

export function setRoutePopHandler(handler: (() => void) | null): void {
  popHandler = handler;
}

export function popObservedRoute(): boolean {
  if (popHandler === null || observedRoutePredecessor() === null) return false;
  const predecessor = consumeObservedRoutePredecessor();
  if (predecessor === null) return false;
  pendingPopAnimation = true;
  popHandler();
  return true;
}

/** Test seam: the transition presenter is a pure reader of this module. */
export function resetRouteTransitionsForTests(): void {
  pendingPopAnimation = false;
  setTransition('none');
  emit();
}

/**
 * Observes React Router's own transition action. The component is mounted only
 * inside the authenticated shell, so its mount/unmount is the session boundary.
 */
export function RouteHistoryObserver() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const initialized = useRef(false);
  const initialLocation = useRef(location);

  useLayoutEffect(() => {
    resetRouteHistory({
      key: initialLocation.current.key,
      pathname: initialLocation.current.pathname,
    });
    return () => {
      resetRouteHistory();
      setRoutePopHandler(null);
    };
  }, []);

  useLayoutEffect(() => {
    if (!initialized.current) {
      initialized.current = true;
      return;
    }
    observeRouteChange(location, navigationType);
  }, [location, navigationType]);

  useEffect(() => {
    setRoutePopHandler(() => {
      navigate(-1);
    });
    return () => setRoutePopHandler(null);
  }, [navigate]);

  return null;
}
