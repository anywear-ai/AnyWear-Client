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

export function handoffAcceptedOutfitLook(
  outfitId: string,
  latch: AcceptedOutfitLookHandoff,
): void {
  pending = { ...pending, [outfitId]: latch };
}

export function peekAcceptedOutfitLookHandoffs(): Record<string, AcceptedOutfitLookHandoff> {
  return pending;
}

export function clearAcceptedOutfitLookHandoffs(): void {
  pending = {};
}

export function resetOutfitLookHandoffForTests(): void {
  pending = {};
}
