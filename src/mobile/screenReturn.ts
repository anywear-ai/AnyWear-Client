/**
 * The single top-row Back button's cold hierarchy fallback and the one-shot
 * landing intents it hands to a destination page. Observed predecessors always
 * win; this module only answers the "no predecessor" question.
 */

import { normalizePathname } from './pathname';

export const MY_OUTFITS_ARRIVAL_STATE_KEY = 'anywearWardrobeMyOutfitsArrival';

export interface MyOutfitsArrivalIntent {
  nonce: string;
  section: 'my-outfits';
}

export interface ColdReturnTarget {
  to: string;
  /** The accessible name that states the destination; visible text stays `Back`. */
  accessibleName: string;
  /** The destination page action that must run once after the replace. */
  landing?: 'my-outfits';
}

let landingFocusRequests = 0;
let addFromOutfitFocusRequests = 0;
let routeLandingFocusSkips = 0;
let addFromOutfitReturnNoFetch: { roomId: string } | null = null;

/** Ask the destination screen to take focus after the next replace navigation. */
export function requestLandingFocus(): void {
  landingFocusRequests += 1;
}

/** Consume the pending request; true when a focus landing was asked for. */
export function consumeLandingFocus(): boolean {
  if (landingFocusRequests <= 0) return false;
  landingFocusRequests = 0;
  return true;
}

export function resetLandingFocusForTests(): void {
  landingFocusRequests = 0;
  addFromOutfitFocusRequests = 0;
  routeLandingFocusSkips = 0;
  addFromOutfitReturnNoFetch = null;
}

/** The next Step-1 mount restores focus and scroll to its `Add from Outfit` button. */
export function requestAddFromOutfitFocus(): void {
  addFromOutfitFocusRequests += 1;
}

export function consumeAddFromOutfitFocus(): boolean {
  if (addFromOutfitFocusRequests <= 0) return false;
  addFromOutfitFocusRequests = 0;
  return true;
}

/**
 * The next Step-1 mount for this captured room is the successful Add return.
 * It reads the just-updated room/list caches without a mount refetch; ordinary
 * entry, another room and every later mount keep the normal query policy.
 */
export function requestAddFromOutfitReturnNoFetch(roomId: string): void {
  addFromOutfitReturnNoFetch = { roomId };
}

/**
 * Pure render read: the pending suppression is cleared in a committed effect,
 * so a discarded render/interrupted attempt never consumes the one-shot intent.
 */
export function peekAddFromOutfitReturnNoFetch(roomId: string | null): boolean {
  return addFromOutfitReturnNoFetch !== null
    && roomId !== null
    && addFromOutfitReturnNoFetch.roomId === roomId;
}

/** Clear after the returned Step-1 mount has committed. */
export function clearAddFromOutfitReturnNoFetch(): void {
  addFromOutfitReturnNoFetch = null;
}

/**
 * An explicit landing focus (for example Step 1's `Add from Outfit` success)
 * owns focus for the next replace/pop, so the shell's heading landing skips it.
 */
export function requestRouteLandingFocusSkip(): void {
  routeLandingFocusSkips += 1;
}

export function consumeRouteLandingFocusSkip(): boolean {
  if (routeLandingFocusSkips <= 0) return false;
  routeLandingFocusSkips = 0;
  return true;
}

/**
 * Focus the destination's explicit landing region or main heading. The heading
 * receives `tabindex=-1` only when it has none, so a programmatic landing never
 * introduces a tab stop.
 */
export function focusRouteLanding(region: HTMLElement | null): boolean {
  if (region === null) return false;
  const target = region.querySelector<HTMLElement>('[data-route-landing]')
    ?? region.querySelector<HTMLElement>('h1');
  if (target === null) return false;
  if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
  return true;
}

function fallback(to: string, accessibleName: string, landing?: 'my-outfits'): ColdReturnTarget {
  return { to, accessibleName, ...(landing ? { landing } : {}) };
}

/**
 * Cold children and their parent hub/list. `/wardrobe/add-photo` is intentionally
 * absent: it has no declared parent target even though its path shares the
 * Wardrobe prefix. Every fresh root and unmatched path has no fallback either.
 */
export function coldReturnTarget(pathname: string): ColdReturnTarget | null {
  const normalized = normalizePathname(pathname).toLowerCase();
  if (/^\/wardrobe\/items\/[^/]+$/.test(normalized)) {
    return fallback('/wardrobe', 'Back to Wardrobe');
  }
  if (/^\/wardrobe\/outfits\/[^/]+$/.test(normalized)) {
    return fallback('/wardrobe', 'Back to My outfits', 'my-outfits');
  }
  if (/^\/settings\/(account|location|device)$/.test(normalized)) {
    return fallback('/settings', 'Back to All settings');
  }
  return null;
}

export function createMyOutfitsArrivalIntent(): MyOutfitsArrivalIntent {
  const nonce = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return { nonce, section: 'my-outfits' };
}

export function readMyOutfitsArrivalIntent(state: unknown): MyOutfitsArrivalIntent | null {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return null;
  const candidate = (state as Record<string, unknown>)[MY_OUTFITS_ARRIVAL_STATE_KEY];
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return null;
  const record = candidate as Record<string, unknown>;
  return record.section === 'my-outfits' && typeof record.nonce === 'string' && record.nonce.length > 0
    ? { nonce: record.nonce, section: 'my-outfits' }
    : null;
}

/** Remove only the one-shot arrival intent while preserving unrelated router state. */
export function clearMyOutfitsArrivalIntent(state: unknown): Record<string, unknown> | null {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return null;
  const next = { ...(state as Record<string, unknown>) };
  delete next[MY_OUTFITS_ARRIVAL_STATE_KEY];
  return Object.keys(next).length > 0 ? next : null;
}
