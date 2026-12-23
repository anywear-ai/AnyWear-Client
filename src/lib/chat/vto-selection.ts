import type { GetOutfits200OutfitsItem } from '../../api/model/getOutfits200OutfitsItem';
import type { GetWardrobe200Item } from '../../api/model/getWardrobe200Item';
import { addFromOutfitInfo } from '../addFromOutfit';

// The #529 explicit try-on selection contract, read-only against the Agent
// that owns it (AnyWear-Agent PR #57).
//
// The Agent is the authority for every display fact: the current gate's
// interrupt `message` is the server-derived summary, and the revision route
// returns the new public approval id, the original wire tool-call id and the
// new structured summary. This module only types and validates that contract;
// it never derives names, counts, credit or a selection of its own.

export const START_VTO_MAX_GARMENTS = 5;
export const VTO_CREDIT_COST = 'one daily AI credit' as const;

/** The exact revision body: one typed selector, never a decision. */
export type VtoSelectionRequest =
  | { readonly mode: 'outfit'; readonly outfit_id: string }
  | { readonly mode: 'items'; readonly wearable_item_ids: readonly string[] };

const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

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

/**
 * The explicit-selection gate predicate available to the Client.
 *
 * The Agent freezes the initial `start_vto` request from the model's
 * validated flat arguments: exactly `{outfit_id}` or
 * `{wearable_item_ids}`. A legacy zero-argument gate carries `{}` (or any
 * other non-selector argument) and is therefore not this gate. Review
 * revisions change the current receipt's frozen request but keep the original
 * rendered wire call `T0` and its arguments, so the predicate stays true for
 * every revision of an explicit gate.
 */
export function isExplicitSelectionArgs(args: unknown): boolean {
  if (!isRecord(args)) return false;
  const keys = Object.keys(args);
  if (keys.length !== 1) return false;
  if (keys[0] === 'outfit_id') return isCanonicalUuid(args.outfit_id);
  if (keys[0] === 'wearable_item_ids') return isOrderedWearableIds(args.wearable_item_ids);
  return false;
}

/** The current root-level explicit-selection approval ids a projection shows. */
export function currentExplicitGateIds(messages: readonly unknown[]): readonly string[] {
  const ids: string[] = [];
  for (const message of messages) {
    if (!isRecord(message) || message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (!isRecord(part) || part.type !== 'tool-call' || part.toolName !== 'start_vto') continue;
      const approval = part.approval;
      if (!isRecord(approval) || !nonEmptyString(approval.id)) continue;
      if (approval.approved !== undefined || approval.resolution !== undefined) continue;
      if (!isExplicitSelectionArgs(part.args)) continue;
      ids.push(approval.id);
    }
  }
  return ids;
}

export interface VtoSummaryItem {
  readonly id: string;
  readonly name: string | null;
  readonly display_name: string;
  readonly category: string | null;
  readonly archived: boolean;
  readonly has_image: boolean;
}

export interface VtoApprovalSummary {
  readonly kind: 'outfit' | 'garments';
  readonly outfit_name: string | null;
  readonly outfit_display_name: string | null;
  readonly items: readonly VtoSummaryItem[];
  readonly item_count: number;
  readonly reuse: 'saved_outfit' | 'existing_or_new_outfit';
  readonly credit_cost: typeof VTO_CREDIT_COST;
  readonly message: string;
}

/** Exactly the fields the Agent's revision route returns on 200. */
export interface VtoSelectionRevisionResponse {
  readonly approval_id: string;
  readonly tool_call_id: string;
  readonly summary: VtoApprovalSummary;
  readonly credit_cost: typeof VTO_CREDIT_COST;
  readonly expires_at: string;
  readonly last_seq: number;
}

function parseSummaryItem(value: unknown): VtoSummaryItem | null {
  if (!isRecord(value)) return null;
  if (!nonEmptyString(value.id)) return null;
  if (value.name !== null && typeof value.name !== 'string') return null;
  if (typeof value.display_name !== 'string') return null;
  if (value.category !== null && typeof value.category !== 'string') return null;
  if (typeof value.archived !== 'boolean' || typeof value.has_image !== 'boolean') return null;
  return {
    id: value.id,
    name: value.name,
    display_name: value.display_name,
    category: value.category,
    archived: value.archived,
    has_image: value.has_image,
  };
}

function parseSummary(value: unknown): VtoApprovalSummary | null {
  if (!isRecord(value)) return null;
  if (value.kind !== 'outfit' && value.kind !== 'garments') return null;
  if (value.outfit_name !== null && typeof value.outfit_name !== 'string') return null;
  if (value.outfit_display_name !== null && typeof value.outfit_display_name !== 'string') return null;
  if (!Array.isArray(value.items)) return null;
  const items: VtoSummaryItem[] = [];
  for (const raw of value.items) {
    const item = parseSummaryItem(raw);
    if (item === null) return null;
    items.push(item);
  }
  if (typeof value.item_count !== 'number' || !Number.isSafeInteger(value.item_count) || value.item_count < 0) return null;
  if (value.reuse !== 'saved_outfit' && value.reuse !== 'existing_or_new_outfit') return null;
  if (value.credit_cost !== VTO_CREDIT_COST) return null;
  if (typeof value.message !== 'string' || value.message === '') return null;
  return {
    kind: value.kind,
    outfit_name: value.outfit_name,
    outfit_display_name: value.outfit_display_name,
    items,
    item_count: value.item_count,
    reuse: value.reuse,
    credit_cost: VTO_CREDIT_COST,
    message: value.message,
  };
}

/** Validates one 200 body; a malformed success is treated as a lost response. */
export function parseVtoSelectionRevisionResponse(value: unknown): VtoSelectionRevisionResponse | null {
  if (!isRecord(value)) return null;
  if (!nonEmptyString(value.approval_id) || !nonEmptyString(value.tool_call_id)) return null;
  const summary = parseSummary(value.summary);
  if (summary === null) return null;
  if (value.credit_cost !== VTO_CREDIT_COST) return null;
  if (!nonEmptyString(value.expires_at) || !Number.isFinite(Date.parse(value.expires_at))) return null;
  if (typeof value.last_seq !== 'number' || !Number.isSafeInteger(value.last_seq) || value.last_seq < 0) return null;
  return {
    approval_id: value.approval_id,
    tool_call_id: value.tool_call_id,
    summary,
    credit_cost: VTO_CREDIT_COST,
    expires_at: value.expires_at,
    last_seq: value.last_seq,
  };
}

/** The one revision route; nothing is appended after the approval id. */
export function vtoSelectionRevisionPath(runId: string, approvalId: string): string {
  return `/chat/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(approvalId)}/selection`;
}

export type VtoSelectionRevisionOutcome =
  | { readonly kind: 'revised'; readonly response: VtoSelectionRevisionResponse }
  | {
    readonly kind: 'invalid';
    readonly error: 'invalid_request' | 'selection_invalid';
    readonly reason: string | null;
    readonly message: string | null;
  }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'conflict'; readonly reason: string | null }
  | {
    readonly kind: 'unavailable';
    readonly status: number | null;
    readonly error: string | null;
    readonly reason: string | null;
    readonly message: string | null;
  };

export interface VtoSelectionRevisionClientConfig {
  readonly baseUrl: string;
  readonly clientVersion: number;
  readonly getAuthToken: () => Promise<string>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

function failureFields(body: unknown): { error: string | null; reason: string | null; message: string | null } {
  const record = isRecord(body) ? body : null;
  return {
    error: typeof record?.error === 'string' && record.error !== '' ? record.error : null,
    reason: typeof record?.reason === 'string' && record.reason !== '' ? record.reason : null,
    message: typeof record?.message === 'string' && record.message !== '' ? record.message : null,
  };
}

/**
 * Framework-free client for the non-decision selection revision route. The
 * request body is only the typed selector the picker built; a 200 is the only
 * success, and every other outcome is returned for the page to reconcile by
 * re-reading the current projection.
 */
export class VtoSelectionRevisionClient {
  readonly #config: VtoSelectionRevisionClientConfig;
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;

  constructor(config: VtoSelectionRevisionClientConfig) {
    this.#config = { ...config, baseUrl: config.baseUrl.replace(/\/$/, '') };
    this.#fetch = config.fetch ?? ((url, init) => fetch(url, init));
  }

  async revise(
    runId: string,
    approvalId: string,
    selection: VtoSelectionRequest,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<VtoSelectionRevisionOutcome> {
    let response: Response;
    try {
      const token = await this.#config.getAuthToken();
      response = await this.#fetch(
        `${this.#config.baseUrl}${vtoSelectionRevisionPath(runId, approvalId)}`,
        {
          method: 'POST',
          headers: new Headers({
            Authorization: `Bearer ${token}`,
            'X-AnyWear-Client-Version': String(this.#config.clientVersion),
            Accept: 'application/json',
            'Content-Type': 'application/json',
          }),
          body: JSON.stringify(selection),
          ...(options.signal === undefined ? {} : { signal: options.signal }),
        },
      );
    } catch {
      return { kind: 'unavailable', status: null, error: null, reason: null, message: null };
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    const fields = failureFields(body);
    // The contract returns exactly 200 for the new current gate. Any other 2xx
    // is not a selection revision and is reconciled like a lost response.
    if (response.status === 200) {
      const parsed = parseVtoSelectionRevisionResponse(body);
      if (parsed !== null) return { kind: 'revised', response: parsed };
      return { kind: 'unavailable', status: response.status, ...fields };
    }
    if (response.status === 400) {
      return {
        kind: 'invalid',
        error: fields.error === 'selection_invalid' ? 'selection_invalid' : 'invalid_request',
        reason: fields.reason,
        message: fields.message,
      };
    }
    if (response.status === 404) return { kind: 'not_found' };
    if (response.status === 409) return { kind: 'conflict', reason: fields.reason };
    return { kind: 'unavailable', status: response.status, ...fields };
  }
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
 * mirroring the Agent's whole-selection validation.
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
