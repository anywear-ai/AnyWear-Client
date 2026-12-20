/**
 * A 202-accepted look latch installed by the Edit Outfit page survives its
 * return to Wardrobe: Wardrobe's own accepted-look state consumes this handoff
 * on mount, so its polling and authoritative-read clearing keep running with no
 * gap during the page transition.
 */
export interface AcceptedOutfitLookHandoff {
  generationId: string;
  baselineLatestGenerationId: string | null;
}

let pending: Record<string, AcceptedOutfitLookHandoff> = {};
const listeners = new Set<(outfitId: string, latch: AcceptedOutfitLookHandoff) => void>();

export function handoffAcceptedOutfitLook(
  outfitId: string,
  latch: AcceptedOutfitLookHandoff,
): void {
  pending = { ...pending, [outfitId]: latch };
  for (const listener of [...listeners]) listener(outfitId, latch);
}

export function peekAcceptedOutfitLookHandoffs(): Record<string, AcceptedOutfitLookHandoff> {
  return pending;
}

export function peekAcceptedOutfitLookHandoff(outfitId: string): AcceptedOutfitLookHandoff | null {
  return pending[outfitId] ?? null;
}

/** Receive a late 202 latch even when the destination Wardrobe is already mounted. */
export function subscribeAcceptedOutfitLook(
  listener: (outfitId: string, latch: AcceptedOutfitLookHandoff) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function clearAcceptedOutfitLookHandoff(outfitId: string): void {
  if (pending[outfitId] === undefined) return;
  const next = { ...pending };
  delete next[outfitId];
  pending = next;
}

export function clearAcceptedOutfitLookHandoffs(): void {
  pending = {};
}

export function resetOutfitLookHandoffForTests(): void {
  pending = {};
  listeners.clear();
}
