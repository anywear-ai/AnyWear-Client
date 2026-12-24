import type { GetOutfits200OutfitsItem } from '@/api/model/getOutfits200OutfitsItem';
import type { GetFittingRooms200 } from '@/api/model/getFittingRooms200';
import type { GetFittingRoomsFittingRoomId200 } from '@/api/model/getFittingRoomsFittingRoomId200';

/**
 * The read-only eligibility of one saved outfit for Step 1 `Add from Outfit`.
 * Nothing is filtered, truncated, deduplicated or dropped: an unavailable row
 * stays visible with one readable reason, and an eligible outfit exposes its
 * complete original member-ID set in order.
 */
export interface AddFromOutfitInfo {
  name: string;
  count: number;
  memberIds: string[];
  eligible: boolean;
  reason: string | null;
}

/**
 * One checked outfit, retained by id with the display label and member-set
 * snapshot the person reviewed. `memberIds` is a membership snapshot, not the
 * request order: the request follows each latest returned member array.
 */
export interface AddFromOutfitSelection {
  id: string;
  displayName: string;
  ordinalLabel: string | null;
  memberIds: string[];
}

/** The one staged request plus the reviewed labels needed for its notice. */
export interface AddFromOutfitSubmission {
  memberIds: string[];
  outfits: AddFromOutfitSelection[];
}

export interface AddFromOutfitRow {
  outfit: GetOutfits200OutfitsItem;
  info: AddFromOutfitInfo;
  ordinalLabel: string | null;
}

export type AddFromOutfitSelectionStatus = 'eligible' | 'changed' | 'invalid' | 'missing';

export interface AddFromOutfitResolvedSelection {
  selection: AddFromOutfitSelection;
  info: AddFromOutfitInfo | null;
  status: AddFromOutfitSelectionStatus;
  reason: string | null;
}

export interface AddFromOutfitReview {
  entries: AddFromOutfitResolvedSelection[];
  checkedCount: number;
  uniquePieceCount: number;
  ready: boolean;
  submission: AddFromOutfitSubmission | null;
}

export function addFromOutfitInfo(outfit: GetOutfits200OutfitsItem): AddFromOutfitInfo {
  const rawName = typeof outfit.name === 'string' ? outfit.name.trim() : '';
  const name = rawName.length > 0 ? rawName : 'Untitled Outfit';
  const raw = (outfit as { wearableItems?: unknown }).wearableItems;
  if (!Array.isArray(raw)) {
    return {
      name,
      count: 0,
      memberIds: [],
      eligible: false,
      reason: 'This outfit’s pieces could not be read.',
    };
  }

  let invalidMembership = false;
  let duplicateMembership = false;
  let archivedMember = false;
  let imageLessMember = false;
  const memberIds: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) {
      invalidMembership = true;
      continue;
    }
    const member = entry as {
      id?: unknown;
      archivedAt?: unknown;
      images?: unknown;
    };
    if (typeof member.id !== 'string' || member.id.length === 0) {
      invalidMembership = true;
    } else {
      memberIds.push(member.id);
      if (seen.has(member.id)) duplicateMembership = true;
      seen.add(member.id);
    }
    if (member.archivedAt !== null && member.archivedAt !== undefined) archivedMember = true;
    const images = Array.isArray(member.images) ? member.images : [];
    if (images.length === 0 || !images.some((image) => (
      typeof image === 'object' && image !== null
      && typeof (image as { imageId?: unknown }).imageId === 'string'
      && (image as { imageId: string }).imageId.length > 0
    ))) {
      imageLessMember = true;
    }
  }

  let reason: string | null = null;
  if (invalidMembership || duplicateMembership) {
    reason = duplicateMembership
      ? 'This outfit lists the same piece more than once.'
      : 'This outfit’s pieces could not be read.';
  } else if (raw.length === 0) {
    reason = 'This outfit has no pieces.';
  } else if (raw.length > 5) {
    reason = 'This outfit has more than 5 pieces.';
  } else if (archivedMember) {
    reason = 'This outfit includes an archived piece.';
  } else if (imageLessMember) {
    reason = 'This outfit includes a piece with no image.';
  }

  return {
    name,
    count: raw.length,
    memberIds,
    eligible: reason === null,
    reason,
  };
}

/**
 * Rows in the latest rendered outfit-list order. Duplicate names and the
 * generic fallback get a visible and spoken ordinal that distinguishes them.
 */
export function addFromOutfitRows(outfits: readonly GetOutfits200OutfitsItem[]): AddFromOutfitRow[] {
  const infos = outfits.map(addFromOutfitInfo);
  const counts = new Map<string, number>();
  for (const info of infos) counts.set(info.name, (counts.get(info.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return outfits.map((outfit, index) => {
    const info = infos[index];
    const ordinal = (seen.get(info.name) ?? 0) + 1;
    seen.set(info.name, ordinal);
    const total = counts.get(info.name) ?? 1;
    // A fallback name is generic even when only one row currently carries it.
    const ordinalLabel = total > 1 || info.name === 'Untitled Outfit'
      ? `Outfit ${ordinal} of ${total}`
      : null;
    return { outfit, info, ordinalLabel };
  });
}

/** Capture one newly checked outfit after a valid, actual list render. */
export function addFromOutfitSelection(
  outfits: readonly GetOutfits200OutfitsItem[],
  outfitId: string,
): AddFromOutfitSelection | null {
  const row = addFromOutfitRows(outfits).find((entry) => entry.outfit.id === outfitId);
  if (row === undefined || !row.info.eligible) return null;
  return {
    id: row.outfit.id,
    displayName: row.info.name,
    ordinalLabel: row.ordinalLabel,
    memberIds: [...row.info.memberIds],
  };
}

/** Membership, not order, is what the person reviewed. */
export function addFromOutfitSameMemberSet(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  const members = new Set(left);
  return right.every((id) => members.has(id));
}

/**
 * Compare one checked outfit with a new read. A valid equal set keeps the
 * reviewed snapshot; a set change, invalidity or disappearance blocks it.
 */
export function resolveAddFromOutfitSelection(
  outfits: readonly GetOutfits200OutfitsItem[],
  selection: AddFromOutfitSelection,
): AddFromOutfitResolvedSelection {
  const outfit = outfits.find((entry) => entry.id === selection.id);
  if (outfit === undefined) {
    return {
      selection,
      info: null,
      status: 'missing',
      reason: 'This outfit is no longer in your saved outfits.',
    };
  }
  const info = addFromOutfitInfo(outfit);
  if (!info.eligible) {
    return { selection, info, status: 'invalid', reason: info.reason };
  }
  if (!addFromOutfitSameMemberSet(info.memberIds, selection.memberIds)) {
    return {
      selection,
      info,
      status: 'changed',
      reason: 'This outfit’s pieces changed. Remove it and select it again.',
    };
  }
  return { selection, info, status: 'eligible', reason: null };
}

/**
 * Resolve every checked outfit against the latest rendered list. The request
 * union walks that list's order, then each selected outfit's current returned
 * member order, keeping the first occurrence. No subset is submitted while any
 * checked entry is unavailable, and shared pieces count once.
 */
export function reviewAddFromOutfitSelection(
  outfits: readonly GetOutfits200OutfitsItem[],
  selections: readonly AddFromOutfitSelection[],
): AddFromOutfitReview {
  const uniqueSelections = [...new Map(selections.map((selection) => [selection.id, selection])).values()];
  const selectedById = new Map(uniqueSelections.map((selection) => [selection.id, selection]));
  const entries = uniqueSelections.map((selection) => resolveAddFromOutfitSelection(outfits, selection));
  const resolvedById = new Map(entries.map((entry) => [entry.selection.id, entry]));
  const ready = uniqueSelections.length > 0 && entries.every((entry) => entry.status === 'eligible');
  const seen = new Set<string>();
  const memberIds: string[] = [];
  const orderedOutfits: AddFromOutfitSelection[] = [];
  if (ready) {
    for (const outfit of outfits) {
      if (!selectedById.has(outfit.id)) continue;
      const entry = resolvedById.get(outfit.id);
      if (entry === undefined || entry.info === null || entry.status !== 'eligible') continue;
      const ordered = orderedOutfits.find((selected) => selected.id === outfit.id);
      if (ordered === undefined) {
        orderedOutfits.push({
          ...entry.selection,
          memberIds: [...entry.info.memberIds],
        });
      }
      for (const id of entry.info.memberIds) {
        if (!seen.has(id)) {
          seen.add(id);
          memberIds.push(id);
        }
      }
    }
  }
  const uniquePieceCount = new Set(uniqueSelections.flatMap((selection) => selection.memberIds)).size;
  return {
    entries,
    checkedCount: uniqueSelections.length,
    uniquePieceCount,
    ready,
    submission: ready ? { memberIds, outfits: orderedOutfits } : null,
  };
}

/**
 * The one success notice for every ordinary 200. P is the distinct requested
 * ids present in the returned room; N is the distinct submitted union. Extras,
 * `itemCount` and insert deltas never contribute.
 */
export function addFromOutfitNotice(input: {
  submittedMemberIds: readonly string[];
  selectedOutfits: readonly Pick<AddFromOutfitSelection, 'displayName'>[];
  roomItems: readonly { id: string }[];
}): string {
  const requested = new Set(input.submittedMemberIds);
  const returned = new Set(input.roomItems.map((item) => item.id));
  let shown = 0;
  for (const id of requested) {
    if (returned.has(id)) shown += 1;
  }
  const total = requested.size;
  const source = input.selectedOutfits.length === 1
    ? `“${input.selectedOutfits[0].displayName}”`
    : `${input.selectedOutfits.length} outfits`;
  return `The room now shows ${shown} of ${total} selected ${total === 1 ? 'piece' : 'pieces'} from ${source}. Your current try-on choices are unchanged.`;
}

/**
 * Update only the matching summary in a room list that already exists. The
 * detail list is never created here; `undefined` and unrelated rooms are
 * returned unchanged.
 */
export function patchAddFromOutfitRoomListSummary(
  existing: GetFittingRooms200 | undefined,
  updated: GetFittingRoomsFittingRoomId200,
): GetFittingRooms200 | undefined {
  if (existing === undefined) return undefined;
  const index = existing.fittingRooms.findIndex((room) => room.id === updated.id);
  if (index < 0) return existing;
  const fittingRooms = existing.fittingRooms.slice();
  fittingRooms[index] = {
    id: updated.id,
    userId: updated.userId,
    name: updated.name,
    isDefault: updated.isDefault,
    itemCount: updated.itemCount,
    createdAt: updated.createdAt,
  };
  return { ...existing, fittingRooms };
}

/**
 * The sentence a definitive refusal of the whole-batch staging POST shows.
 * Unlike the generation/selection refusal helper, it never claims anything was
 * unticked: the prior staged pieces and tick set stay exactly as they were.
 */
export function addFromOutfitRefusalMessage(error: unknown, fallback: string): string {
  const record = typeof error === 'object' && error !== null
    ? error as { response?: { data?: { details?: Record<string, unknown>; message?: unknown; error?: unknown } } }
    : null;
  const data = record?.response?.data;
  const details = data?.details;
  const readIds = (key: string): string[] => {
    const value = details?.[key];
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0) : [];
  };
  const countLabel = (count: number, plural: string, singular: string) => `${count} ${count === 1 ? singular : plural}`;
  const reasons: string[] = [];
  const archived = readIds('archivedItemIds');
  const missing = readIds('missingItemIds');
  const imageLess = readIds('imageLessItemIds');
  const duplicates = readIds('duplicateItemIds');
  if (archived.length > 0) reasons.push(`${countLabel(archived.length, 'pieces are', 'piece is')} in the Storage Box`);
  if (missing.length > 0) reasons.push(`${countLabel(missing.length, 'pieces are', 'piece is')} no longer in your wardrobe`);
  if (imageLess.length > 0) reasons.push(`${countLabel(imageLess.length, 'pieces have', 'piece has')} no image yet`);
  if (duplicates.length > 0) reasons.push(`${countLabel(duplicates.length, 'pieces were', 'piece was')} listed twice`);
  if (reasons.length > 0) {
    return `Nothing was added: ${reasons.join('; ')}. Your staged pieces and current selection are unchanged.`;
  }
  if (typeof data?.message === 'string' && data.message.length > 0) return data.message;
  if (typeof data?.error === 'string' && data.error.length > 0) return data.error;
  if (typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string') {
    const message = (error as { message: string }).message;
    if (message.length > 0) return message;
  }
  return fallback;
}
