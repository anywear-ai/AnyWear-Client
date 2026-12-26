import type { GetOutfits200OutfitsItem } from '../../api/model/getOutfits200OutfitsItem';
import type { GetWardrobe200Item } from '../../api/model/getWardrobe200Item';
import { addFromOutfitInfo } from '../addFromOutfit';

// The #529 chooser's selection vocabulary. A submitted selection is sent as a
// NEW user message's `selection_choice` part; the Client never revises an
// Agent action part in place. The Agent-owned new message carries the frozen
// selection/cost; Service only validates and executes an accepted Allow.

export const START_VTO_MAX_GARMENTS = 5;
export const VTO_CREDIT_COST = 'one daily AI credit' as const;

/** The exact chooser selector: one saved Outfit or ordered 1–5 garment ids. */
export type VtoSelectionRequest =
  | { readonly mode: 'outfit'; readonly outfit_id: string }
  | { readonly mode: 'items'; readonly wearable_item_ids: readonly string[] };

const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isCanonicalUuid(value: unknown): value is string {
  return typeof value === 'string' && CANONICAL_UUID.test(value);
}

/** 1–5 distinct canonical garment ids, in the order the person chose. */
export function isOrderedWearableIds(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  if (value.length < 1 || value.length > START_VTO_MAX_GARMENTS) return false;
  if (!value.every((entry) => isCanonicalUuid(entry))) return false;
  return new Set(value).size === value.length;
}

export interface VtoOutfitChoice {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  readonly memberNames: readonly string[];
  readonly eligible: boolean;
  readonly reason: string | null;
}

export interface VtoGarmentChoice {
  readonly id: string;
  readonly name: string;
  readonly eligible: boolean;
  readonly reason: string | null;
}

/** The Agent's `garmentDisplayName` fallback, for picker rows only. */
export function garmentName(name: unknown): string {
  if (typeof name !== 'string') return 'Wardrobe item';
  const cleaned = name.replace(/\s+/g, ' ').trim();
  return cleaned === '' ? 'Wardrobe item' : cleaned;
}

/**
 * The picker's saved-Outfit rows come from the owner-scoped `GET /outfits`
 * read. Every row stays visible; an invalid row is disabled with one reason
 * mirroring the whole-selection validation.
 */
export function vtoOutfitChoices(outfits: readonly GetOutfits200OutfitsItem[]): readonly VtoOutfitChoice[] {
  return outfits.map((outfit) => {
    const info = addFromOutfitInfo(outfit);
    const memberNames = Array.isArray(outfit.wearableItems)
      ? outfit.wearableItems.map((member) => garmentName(member.name))
      : [];
    let eligible = info.eligible;
    let reason = info.reason;
    if (eligible && !isCanonicalUuid(outfit.id)) {
      eligible = false;
      reason = 'This Outfit’s identifier is not valid.';
    }
    if (eligible && info.memberIds.some((id) => !isCanonicalUuid(id))) {
      eligible = false;
      reason = 'This Outfit contains an invalid garment reference.';
    }
    return {
      id: outfit.id,
      name: info.name,
      count: info.count,
      memberNames,
      eligible,
      reason,
    };
  });
}

/**
 * The picker's garment rows come from the owner-scoped `GET /wardrobe` reads:
 * the default active list plus the existing archived list, so archived and
 * image-less choices stay visible but disabled with a reason.
 */
export function vtoGarmentChoices(
  active: readonly GetWardrobe200Item[],
  archived: readonly GetWardrobe200Item[] = [],
): readonly VtoGarmentChoice[] {
  const choices: VtoGarmentChoice[] = [];
  const seen = new Set<string>();
  const add = (item: GetWardrobe200Item, fromArchive: boolean): void => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    let reason: string | null = null;
    if (!isCanonicalUuid(item.id)) reason = 'This piece’s identifier is not valid.';
    else if (fromArchive || item.archivedAt !== null) reason = 'This piece is in the Storage Box.';
    else if (!Array.isArray(item.images) || item.images.length === 0) reason = 'This piece has no image yet.';
    choices.push({ id: item.id, name: garmentName(item.name), eligible: reason === null, reason });
  };
  for (const item of active) add(item, false);
  for (const item of archived) add(item, true);
  return choices;
}
