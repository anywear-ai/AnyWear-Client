import type { GetOutfits200OutfitsItem } from '@/api/model/getOutfits200OutfitsItem';

/**
 * The read-only eligibility of one saved outfit for Step 2 `Add from Outfit`.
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

export function addFromOutfitInfo(outfit: GetOutfits200OutfitsItem): AddFromOutfitInfo {
  const rawName = typeof outfit.name === 'string' ? outfit.name.trim() : '';
  const name = rawName.length > 0 ? outfit.name as string : 'Untitled Outfit';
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
