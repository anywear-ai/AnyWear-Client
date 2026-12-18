import { getOutfitLookImage, type ResolvedImage } from './image-utils';

/**
 * Look state shared by the Wardrobe cards, the Edit Outfit dialog and the
 * Fitting Room's try-on result.
 *
 * `latestGeneration` describes what is happening now (any status) while `look`
 * describes what the outfit looks like (newest complete generation). The card
 * shows both: the last look under a live badge. Polling exists while a returned
 * generation is Pending or Processing, and the page also polls while its own
 * accepted/unresolved request latch is open.
 */
export interface OutfitLookUrls {
  original?: string | null;
  thumb?: string | null;
  display?: string | null;
}

export interface OutfitLookGeneration {
  id?: string;
  status?: string;
  errorCode?: string | null;
  createdAt?: string;
}

export interface OutfitLookRecord {
  generationId?: string;
  url?: string | null;
  urls?: OutfitLookUrls | null;
  createdAt?: string;
}

export interface OutfitLookState {
  latestGeneration?: OutfitLookGeneration | null;
  look?: OutfitLookRecord | null;
}

/** The statuses that mean "a generation is still running for this outfit". */
export const ACTIVE_LOOK_STATUSES: readonly string[] = ['Pending', 'Processing'];

/** The four look-generation statuses the Service defines. */
export const RECOGNIZED_LOOK_STATUSES: readonly string[] = ['Pending', 'Processing', 'Complete', 'Failed'];

export type OutfitLookStatus = 'Pending' | 'Processing' | 'Complete' | 'Failed';

/** How often an outfit list with an active generation is re-read. */
export const OUTFIT_LOOK_POLL_INTERVAL_MS = 10_000;

/** The page-owned request state for one outfit's look action. */
export type LocalLookState = 'idle' | 'submitting' | 'accepted' | 'unresolved';

/** The approved action label / kind. Never a validation authority by itself. */
export type OutfitLookActionKind = 'Generate look' | 'New look' | 'Retry';

export type OutfitLookDecisionState =
  | 'idle'
  | 'failed'
  | 'active'
  | 'submitting'
  | 'accepted'
  | 'unresolved'
  | 'unknown';

export interface OutfitLookDecision {
  /** `null` means the action element is omitted entirely. */
  action: OutfitLookActionKind | null;
  /** Machine-readable reason the presentation is in this state. */
  state: OutfitLookDecisionState;
  /** The recognized latest-generation status, when one exists. */
  latestStatus: OutfitLookStatus | null;
  /** True only when the record is structurally well formed and self-consistent. */
  valid: boolean;
  /** True only when both fields are explicitly null. */
  neverGenerated: boolean;
}

/** The interior facts extracted from a possibly-malformed outfit row. */
export interface OutfitLookEvidence {
  hasLatestGenerationField: boolean;
  hasLookField: boolean;
  latestGeneration: { id: string; status: OutfitLookStatus } | null;
  look: { generationId: string; url: string | null; urls?: OutfitLookUrls | null } | null;
  valid: boolean;
  inconsistent: boolean;
  neverGenerated: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function isRecognizedStatus(value: unknown): value is OutfitLookStatus {
  return typeof value === 'string' && RECOGNIZED_LOOK_STATUSES.includes(value);
}

/**
 * Reads just the fields the classifier needs without trusting their presence.
 * A missing field is not the same fact as an explicit `null`: the former is
 * malformed evidence and fails closed.
 */
export function inspectOutfitLook(outfit: OutfitLookState | null | undefined): OutfitLookEvidence {
  const empty: OutfitLookEvidence = {
    hasLatestGenerationField: false,
    hasLookField: false,
    latestGeneration: null,
    look: null,
    valid: false,
    inconsistent: false,
    neverGenerated: false,
  };
  if (!isRecord(outfit)) return empty;

  const hasLatestGenerationField = hasOwn(outfit, 'latestGeneration');
  const hasLookField = hasOwn(outfit, 'look');
  const rawLatest = (outfit as Record<string, unknown>).latestGeneration;
  const rawLook = (outfit as Record<string, unknown>).look;

  let latestGeneration: OutfitLookEvidence['latestGeneration'] = null;
  let latestShapeValid = true;
  if (rawLatest !== null) {
    if (
      !isRecord(rawLatest)
      || typeof rawLatest.id !== 'string'
      || rawLatest.id.length === 0
      || !isRecognizedStatus(rawLatest.status)
    ) {
      latestShapeValid = false;
    } else {
      latestGeneration = { id: rawLatest.id, status: rawLatest.status };
    }
  }

  let look: OutfitLookEvidence['look'] = null;
  let lookShapeValid = true;
  if (rawLook !== null) {
    if (
      !isRecord(rawLook)
      || typeof rawLook.generationId !== 'string'
      || rawLook.generationId.length === 0
      || !hasOwn(rawLook, 'url')
      || !(rawLook.url === null || typeof rawLook.url === 'string')
    ) {
      lookShapeValid = false;
    } else {
      const urls = rawLook.urls;
      const urlsValid = urls === undefined || urls === null || isRecord(urls);
      if (!urlsValid) {
        lookShapeValid = false;
      } else {
        look = {
          generationId: rawLook.generationId,
          url: rawLook.url as string | null,
          ...(urls === undefined ? {} : { urls: urls as OutfitLookUrls | null }),
        };
      }
    }
  }

  const valid = hasLatestGenerationField && hasLookField && latestShapeValid && lookShapeValid;
  const neverGenerated = valid && rawLatest === null && rawLook === null;

  let inconsistent = false;
  if (valid) {
    if (latestGeneration === null) {
      // A completed look cannot exist without its latest generation.
      inconsistent = look !== null;
    } else if (latestGeneration.status === 'Complete') {
      // The completed look record must be the completed latest generation.
      inconsistent = look === null || look.generationId !== latestGeneration.id;
    } else if (look !== null && look.generationId === latestGeneration.id) {
      // An active or failed attempt cannot itself be the completed look record.
      inconsistent = true;
    }
  }

  return {
    hasLatestGenerationField,
    hasLookField,
    latestGeneration,
    look,
    valid,
    inconsistent,
    neverGenerated,
  };
}

/**
 * The recognized latest-generation status when the field is structurally sound.
 * This gates the non-actionable card badge/active copy, so an unrecognized
 * status or a malformed generation object invents nothing.
 */
export function outfitLookLatestStatus(
  outfit: OutfitLookState | null | undefined,
): OutfitLookStatus | null {
  if (!isRecord(outfit) || !hasOwn(outfit, 'latestGeneration')) return null;
  const rawLatest = (outfit as Record<string, unknown>).latestGeneration;
  if (
    !isRecord(rawLatest)
    || typeof rawLatest.id !== 'string'
    || rawLatest.id.length === 0
    || !isRecognizedStatus(rawLatest.status)
  ) {
    return null;
  }
  return rawLatest.status;
}

/**
 * The single authority for the normal look action and the confirmation gate.
 *
 * Order is deliberate and must not be reshuffled:
 * 1. a page-owned submitting, accepted or unresolved request offers no normal action;
 * 2. Pending/Processing offers no action;
 * 3. Failed offers Retry, even when an older completed look exists;
 * 4. any completed look record — signed or unsigned — offers New look;
 * 5. both fields explicitly null offers Generate look;
 * 6. everything unknown, malformed or inconsistent fails closed.
 */
export function classifyOutfitLookAction(
  outfit: OutfitLookState | null | undefined,
  localState: LocalLookState = 'idle',
): OutfitLookDecision {
  const evidence = inspectOutfitLook(outfit);
  const latestStatus = evidence.latestGeneration?.status ?? null;
  const base = { latestStatus, valid: evidence.valid && !evidence.inconsistent, neverGenerated: evidence.neverGenerated };

  if (localState === 'submitting') {
    return { ...base, action: null, state: 'submitting' };
  }
  if (localState === 'accepted') {
    return { ...base, action: null, state: 'accepted' };
  }
  if (localState === 'unresolved') {
    return { ...base, action: null, state: 'unresolved' };
  }

  if (!evidence.valid || evidence.inconsistent) {
    return { ...base, action: null, state: 'unknown' };
  }
  if (evidence.latestGeneration === null) {
    // Valid evidence with no latest generation is exactly the never-generated
    // record: both fields are explicitly null.
    return { ...base, action: 'Generate look', state: 'idle' };
  }
  if (latestStatus === 'Pending' || latestStatus === 'Processing') {
    return { ...base, action: null, state: 'active' };
  }
  if (latestStatus === 'Failed') {
    return { ...base, action: 'Retry', state: 'failed' };
  }
  if (evidence.look !== null) {
    return { ...base, action: 'New look', state: 'idle' };
  }
  if (evidence.neverGenerated) {
    return { ...base, action: 'Generate look', state: 'idle' };
  }
  return { ...base, action: null, state: 'unknown' };
}

export type OutfitLookMediaReason =
  | 'look'
  | 'never-generated'
  | 'image-unavailable'
  | 'failed'
  | 'active'
  | 'checking'
  | 'unknown';

export interface OutfitLookMedia {
  kind: 'image' | 'placeholder';
  /** Present only when `getOutfitLookImage(outfit.look)` resolved a signed source. */
  image: ResolvedImage | null;
  /** The generation of the resolved look image, when one exists. */
  generationId: string | null;
  /** True when the image is the latest completed generation. */
  current: boolean;
  /** True when the image belongs to an older completed look. */
  lastCompleted: boolean;
  /** Truthful caption beside the media; null for active/checking with no image. */
  caption: string | null;
  reason: OutfitLookMediaReason;
}

export const LOOK_MEDIA_CAPTIONS = {
  neverGenerated: 'No look yet',
  imageUnavailable: 'Image unavailable',
  failed: 'Last try-on failed',
  lastCompleted: 'Last completed look',
  unknown: 'Look status unavailable',
} as const;

/**
 * Media eligibility is derived separately from the action. The only real image
 * source is `getOutfitLookImage(outfit.look)`; member garments are never read.
 * It never decides an action, and an action label never decides the media.
 */
export function deriveOutfitLookMedia(
  outfit: OutfitLookState | null | undefined,
  localState: LocalLookState = 'idle',
): OutfitLookMedia {
  const evidence = inspectOutfitLook(outfit);
  const look = evidence.look;
  const image = look === null ? null : getOutfitLookImage({
    generationId: look.generationId,
    url: look.url,
    urls: look.urls ?? null,
  });

  if (image !== null && look !== null) {
    const current = localState === 'idle'
      && evidence.valid
      && !evidence.inconsistent
      && evidence.latestGeneration?.status === 'Complete'
      && evidence.latestGeneration.id === look.generationId;
    return {
      kind: 'image',
      image,
      generationId: look.generationId,
      current,
      lastCompleted: !current,
      caption: current ? null : LOOK_MEDIA_CAPTIONS.lastCompleted,
      reason: 'look',
    };
  }

  const placeholder = (caption: string | null, reason: OutfitLookMediaReason): OutfitLookMedia => ({
    kind: 'placeholder',
    image: null,
    generationId: null,
    current: false,
    lastCompleted: false,
    caption,
    reason,
  });

  if (localState !== 'idle') return placeholder(null, 'checking');
  if (!evidence.valid || evidence.inconsistent) {
    return placeholder(LOOK_MEDIA_CAPTIONS.unknown, 'unknown');
  }
  if (evidence.latestGeneration === null) {
    return placeholder(LOOK_MEDIA_CAPTIONS.neverGenerated, 'never-generated');
  }
  const status = evidence.latestGeneration.status;
  if (status === 'Pending' || status === 'Processing') return placeholder(null, 'active');
  if (status === 'Failed') {
    return look !== null
      ? placeholder(LOOK_MEDIA_CAPTIONS.imageUnavailable, 'failed')
      : placeholder(LOOK_MEDIA_CAPTIONS.failed, 'failed');
  }
  if (look !== null) return placeholder(LOOK_MEDIA_CAPTIONS.imageUnavailable, 'image-unavailable');
  if (evidence.neverGenerated) return placeholder(LOOK_MEDIA_CAPTIONS.neverGenerated, 'never-generated');
  return placeholder(LOOK_MEDIA_CAPTIONS.unknown, 'unknown');
}

export function outfitHasActiveGeneration(outfit: OutfitLookState | null | undefined): boolean {
  const status = outfit?.latestGeneration?.status;
  return typeof status === 'string' && ACTIVE_LOOK_STATUSES.includes(status);
}

export function outfitsHaveActiveGeneration(outfits: readonly OutfitLookState[] | undefined): boolean {
  return Array.isArray(outfits) && outfits.some(outfitHasActiveGeneration);
}

/**
 * The outfits query's `refetchInterval`: a fixed interval while any returned
 * generation is Pending or Processing, and `false` once none is. A page with an
 * accepted/unresolved look latch adds its own interval around this helper, so a
 * stale cached row with no active status still polls.
 */
export function outfitLookRefetchInterval(data: { outfits?: OutfitLookState[] } | undefined): number | false {
  return outfitsHaveActiveGeneration(data?.outfits) ? OUTFIT_LOOK_POLL_INTERVAL_MS : false;
}
