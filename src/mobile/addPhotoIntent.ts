export const ADD_WARDROBE_PHOTO_STATE_KEY = 'anywearAddWardrobePhoto';

export interface AddWardrobePhotoIntent {
  nonce: string;
}

const listeners = new Set<() => void>();

export function createAddWardrobePhotoIntent(): AddWardrobePhotoIntent {
  const nonce = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return { nonce };
}

export function readAddWardrobePhotoIntent(state: unknown): AddWardrobePhotoIntent | null {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return null;
  const candidate = (state as Record<string, unknown>)[ADD_WARDROBE_PHOTO_STATE_KEY];
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return null;
  const nonce = (candidate as Record<string, unknown>).nonce;
  return typeof nonce === 'string' && nonce.length > 0 ? { nonce } : null;
}

/** Remove only the one-shot intent while preserving unrelated router state. */
export function clearAddWardrobePhotoIntent(state: unknown): Record<string, unknown> | null {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return null;
  const next = { ...(state as Record<string, unknown>) };
  delete next[ADD_WARDROBE_PHOTO_STATE_KEY];
  return Object.keys(next).length > 0 ? next : null;
}

export function subscribeToAddWardrobePhotoRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Used only when the centre action is already on the Wardrobe owner route. */
export function requestAddWardrobePhoto(): void {
  for (const listener of [...listeners]) listener();
}
