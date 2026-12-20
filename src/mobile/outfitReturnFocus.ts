/**
 * One-shot return focus handed from the Edit Outfit page back to Wardrobe after
 * an accepted look generation (also usable by the desktop direct-ID dialog).
 * Warm and cold returns both land on the originating outfit card; Wardrobe
 * falls back to its outfits region/list when the card is no longer there.
 */
export interface PendingOutfitReturnFocus {
  outfitId: string;
  nonce: string;
}

let pending: PendingOutfitReturnFocus | null = null;
let skipNextLandingFocus = false;

export function requestOutfitReturnFocus(outfitId: string): void {
  const nonce = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  pending = { outfitId, nonce };
  // The generic phone Back landing must not override the explicit card focus
  // after the child screen has consumed its own one-shot intent.
  skipNextLandingFocus = true;
}

export function peekOutfitReturnFocus(): PendingOutfitReturnFocus | null {
  return pending;
}

export function consumeOutfitReturnFocus(nonce?: string): void {
  if (pending === null) return;
  if (nonce === undefined || pending.nonce === nonce) pending = null;
}

/** Consumed once by MainLayout's route-transition effect before its heading landing. */
export function consumeOutfitReturnFocusLandingSkip(): boolean {
  const skip = skipNextLandingFocus;
  skipNextLandingFocus = false;
  return skip;
}

/** Signed-in-session boundary: no previous screen's one-shot intent may survive. */
export function clearOutfitReturnFocusState(): void {
  pending = null;
  skipNextLandingFocus = false;
}

export function resetOutfitReturnFocusForTests(): void {
  clearOutfitReturnFocusState();
}
