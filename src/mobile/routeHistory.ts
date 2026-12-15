import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';

export interface ObservedRoute {
  key: string;
  pathname: string;
}

let entries: ObservedRoute[] = [];
let index = -1;
let popHandler: (() => void) | null = null;

function emit(): void {
  // Route observations are intentionally external and synchronous; consumers
  // read them from Back events rather than from React's render cycle.
}

export function resetRouteHistory(current?: { key: string; pathname: string }): void {
  if (current === undefined) {
    entries = [];
    index = -1;
  } else {
    entries = [{ key: current.key, pathname: current.pathname }];
    index = 0;
  }
  emit();
}

export function observeRouteChange(
  location: { key: string; pathname: string },
  navigationType: string,
): void {
  if (navigationType === 'REPLACE') {
    if (index < 0) resetRouteHistory(location);
    else entries[index] = { key: location.key, pathname: location.pathname };
    emit();
    return;
  }
  if (navigationType === 'PUSH') {
    entries = entries.slice(0, index + 1);
    entries.push({ key: location.key, pathname: location.pathname });
    index = entries.length - 1;
    emit();
    return;
  }
  // A browser-pop entry only joins the ledger when its key was observed here.
  const found = entries.findIndex((entry) => entry.key === location.key);
  if (found >= 0) {
    entries[found] = { key: location.key, pathname: location.pathname };
    index = found;
  } else {
    resetRouteHistory(location);
  }
  emit();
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
  popHandler();
  return true;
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

  useEffect(() => {
    resetRouteHistory({
      key: initialLocation.current.key,
      pathname: initialLocation.current.pathname,
    });
    return () => {
      resetRouteHistory();
      setRoutePopHandler(null);
    };
  }, []);

  useEffect(() => {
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
