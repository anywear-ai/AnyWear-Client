// The framework-free client for the #554 conversation, message and reply routes.
//
// Reads carry the bearer token and the build's Client version. Every path is
// owner-scoped on the server; this module never invents a title, a reply status,
// a message view or a cleanup state.

import { parseClientVersionRefusal } from '../client-version-refusal';
import { useClientVersionRefusalStore } from '../../store/clientVersionRefusalStore';
import { consumeEventStream } from '../sse';
import { isCanonicalUuid, isOrderedWearableIds } from './vto-selection';

export type ChatAssistantStatus = 'pending' | 'running' | 'complete' | 'failed' | 'cancelled' | 'expired';

export interface ChatTextPart {
  readonly type: 'text';
  readonly text: string;
}
export interface ChatImagePart {
  readonly type: 'image';
  readonly image_id: string;
  readonly mime_type: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly alt: string | null;
}
export interface ChatSelectionChoicePart {
  readonly type: 'selection_choice';
  readonly kind: 'vto.start';
  readonly payload:
    | { readonly outfit_id: string }
    | { readonly wearable_item_ids: readonly string[] };
}
export interface ChatTaskCardChild {
  readonly role: 'assistant' | 'tool';
  readonly text: string;
  readonly state: 'done' | 'failed' | 'cancelled';
}
export interface ChatTaskCardPart {
  readonly type: 'task_card';
  readonly task_id: string;
  readonly title: string;
  readonly state: 'done' | 'failed' | 'cancelled';
  readonly children: readonly ChatTaskCardChild[];
}
export interface ChatVtoOutfitActionRequest {
  readonly outfit_id: string;
}
export interface ChatVtoItemsActionRequest {
  readonly wearable_item_ids: readonly string[];
}
export type ChatVtoActionRequest = ChatVtoOutfitActionRequest | ChatVtoItemsActionRequest;
export interface ChatVtoOutfitSelection {
  readonly mode: 'outfit';
  readonly outfit_id: string;
  readonly outfit_name: string;
}
export interface ChatVtoSelectionItem {
  readonly wearable_item_id: string;
  readonly name: string;
  readonly image_id: string | null;
}
export interface ChatVtoItemsSelection {
  readonly mode: 'items';
  readonly items: readonly ChatVtoSelectionItem[];
  readonly count: number;
}
export type ChatVtoActionSelection = ChatVtoOutfitSelection | ChatVtoItemsSelection;
export interface ChatWardrobeActionRequest {
  readonly source_image_id: string;
}
export interface ChatWardrobeActionSelection {
  readonly source_image_id: string;
  readonly content_type: 'image/jpeg' | 'image/png' | 'image/webp';
  readonly byte_size: number;
}

/** The immutable Agent-owned action part written by the trusted reply domain. */
export type ChatActionPart =
  | {
      readonly type: 'action';
      readonly version: 1;
      readonly action_id: string;
      readonly kind: 'vto.start';
      readonly request: ChatVtoActionRequest;
      readonly selection: ChatVtoActionSelection;
      readonly credit_cost: 1;
      readonly created_at: string;
    }
  | {
      readonly type: 'action';
      readonly version: 1;
      readonly action_id: string;
      readonly kind: 'wardrobe.add_item';
      readonly request: ChatWardrobeActionRequest;
      readonly selection: ChatWardrobeActionSelection;
      readonly credit_cost: 0;
      readonly created_at: string;
    };

/** Chat-local state persisted as a separate part in the same assistant message. */
export type ChatActionStatePart =
  | {
      readonly type: 'action_state';
      readonly version: 1;
      readonly action_id: string;
      readonly state: 'declined';
      readonly effect_id: null;
    }
  | {
      readonly type: 'action_state';
      readonly version: 1;
      readonly action_id: string;
      readonly state: 'submitted';
      readonly effect_id: string;
    };

/** A v7 action without `version` is historical content, never a v1 card. */
export interface ChatLegacyActionPart {
  readonly type: 'legacy_action';
  readonly action_id: string | null;
  readonly kind: string | null;
}

export type ChatActionStateInput =
  | {
      readonly actionId: string;
      readonly state: 'declined';
      readonly effectId: null;
    }
  | {
      readonly actionId: string;
      readonly state: 'submitted';
      readonly effectId: string;
    };
export type ChatMessagePart =
  | ChatTextPart
  | ChatImagePart
  | ChatSelectionChoicePart
  | ChatTaskCardPart
  | ChatActionPart
  | ChatActionStatePart
  | ChatLegacyActionPart;

export interface ChatMessageView {
  readonly message_id: string;
  readonly parent_id: string | null;
  readonly role: 'user' | 'assistant';
  readonly status: ChatAssistantStatus | 'complete';
  readonly parts: readonly ChatMessagePart[];
  readonly version: number;
  readonly created_at: string;
  readonly terminal_at: string | null;
  readonly error_code: string | null;
}

export interface ChatReplyView {
  readonly conversation_id: string;
  readonly message: ChatMessageView;
}

export interface ChatLatestReply {
  readonly assistant_message_id: string;
  readonly status: string;
  readonly terminal: boolean;
}

export interface ChatThreadSummary {
  readonly thread_id: string;
  readonly title: string;
  readonly title_source: 'auto' | 'fallback' | 'manual';
  readonly title_version: number;
  readonly created_at: string;
  readonly last_activity_at: string;
  readonly default_head_id: string | null;
  readonly latest_reply: ChatLatestReply | null;
}

export interface ChatThreadListPage {
  readonly threads: readonly ChatThreadSummary[];
  readonly next_cursor: string | null;
}

export interface ChatMessagePage {
  readonly thread_id: string;
  readonly snapshot_seq: string;
  readonly default_head_id: string | null;
  readonly messages: readonly ChatMessageView[];
  readonly next_cursor: string | null;
}

export interface ChatAdmissionReceipt {
  readonly conversation_id: string;
  readonly user_message_id: string | null;
  readonly assistant_message_id: string;
  readonly duplicate: boolean;
}

export type ChatCleanupState = 'pending_cleanup' | 'failed' | 'complete';

export interface ChatDeletionCleanup {
  readonly state: string;
  readonly retryable: boolean;
  readonly next_retry_at: string | null;
}

export interface ChatDeletionReceipt {
  readonly thread_id: string;
  readonly deleted_at: string;
  readonly cleanup: ChatDeletionCleanup;
}

export interface ChatDeletionListPage {
  readonly deletions: readonly ChatDeletionReceipt[];
  readonly next_cursor: string | null;
}

export interface ChatDeleteThreadResponse {
  readonly thread_id: string;
  readonly deleted: boolean;
  readonly deleted_at: string;
  readonly outcome: string;
  readonly cleanup: ChatDeletionCleanup;
}

/** One refused or unreadable session call. */
export class ChatSessionError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly body: unknown;

  constructor(status: number, code: string | null, body: unknown, message?: string) {
    super(message ?? `Chat session request failed (${status}${code === null ? '' : ` ${code}`})`);
    this.name = 'ChatSessionError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

const TERMINAL_ASSISTANT_STATUSES: ReadonlySet<string> = new Set(['complete', 'failed', 'cancelled', 'expired']);

export function isTerminalAssistantStatus(status: string): boolean {
  return TERMINAL_ASSISTANT_STATUSES.has(status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function parseLatestReply(value: unknown): ChatLatestReply | null {
  if (!isRecord(value)) return null;
  const assistantMessageId = nonEmptyString(value.assistant_message_id);
  const status = nonEmptyString(value.status);
  if (assistantMessageId === null || status === null || typeof value.terminal !== 'boolean') return null;
  return {
    assistant_message_id: assistantMessageId,
    status,
    terminal: value.terminal,
  };
}

/** Parses one `ThreadSummary`, or `null` when the body is not one. */
export function parseThreadSummary(value: unknown): ChatThreadSummary | null {
  if (!isRecord(value)) return null;
  const threadId = nonEmptyString(value.thread_id);
  const titleVersion = finiteNumber(value.title_version);
  const createdAt = nonEmptyString(value.created_at);
  const lastActivityAt = nonEmptyString(value.last_activity_at);
  if (threadId === null || titleVersion === null || createdAt === null || lastActivityAt === null) return null;
  const source = value.title_source;
  const titleSource = source === 'auto' || source === 'fallback' || source === 'manual' ? source : 'auto';
  return {
    thread_id: threadId,
    title: typeof value.title === 'string' ? value.title : 'New chat',
    title_source: titleSource,
    title_version: titleVersion,
    created_at: createdAt,
    last_activity_at: lastActivityAt,
    default_head_id: nullableString(value.default_head_id),
    latest_reply: parseLatestReply(value.latest_reply),
  };
}

export function parseThreadListPage(body: unknown): ChatThreadListPage {
  if (!isRecord(body) || !Array.isArray(body.threads)) {
    throw new Error('The chat list response is not a thread page');
  }
  const threads: ChatThreadSummary[] = [];
  for (const entry of body.threads) {
    const parsed = parseThreadSummary(entry);
    if (parsed !== null) threads.push(parsed);
  }
  return { threads, next_cursor: nullableString(body.next_cursor) };
}

function parseCleanup(value: unknown): ChatDeletionCleanup | null {
  if (!isRecord(value)) return null;
  const state = nonEmptyString(value.state);
  if (state === null || typeof value.retryable !== 'boolean') return null;
  return {
    state,
    retryable: value.retryable,
    next_retry_at: nullableString(value.next_retry_at),
  };
}

export function parseDeletionReceipt(value: unknown): ChatDeletionReceipt | null {
  if (!isRecord(value)) return null;
  const threadId = nonEmptyString(value.thread_id);
  const deletedAt = nonEmptyString(value.deleted_at);
  const cleanup = parseCleanup(value.cleanup);
  if (threadId === null || deletedAt === null || cleanup === null) return null;
  return { thread_id: threadId, deleted_at: deletedAt, cleanup };
}

export function parseDeletionListPage(body: unknown): ChatDeletionListPage {
  if (!isRecord(body) || !Array.isArray(body.deletions)) {
    throw new Error('The cleanup receipts response is not a deletion page');
  }
  const deletions: ChatDeletionReceipt[] = [];
  for (const entry of body.deletions) {
    const parsed = parseDeletionReceipt(entry);
    if (parsed !== null) deletions.push(parsed);
  }
  return { deletions, next_cursor: nullableString(body.next_cursor) };
}

export function parseDeleteThreadResponse(body: unknown): ChatDeleteThreadResponse {
  if (!isRecord(body)) throw new Error('The delete response is not an object');
  const threadId = nonEmptyString(body.thread_id);
  const deletedAt = nonEmptyString(body.deleted_at);
  const cleanup = parseCleanup(body.cleanup);
  const outcome = nonEmptyString(body.outcome);
  if (threadId === null || deletedAt === null || cleanup === null || outcome === null || body.deleted !== true) {
    throw new Error('The delete response is incomplete');
  }
  return {
    thread_id: threadId,
    deleted: true,
    deleted_at: deletedAt,
    outcome,
    cleanup,
  };
}

// --- #554 message parts / views -------------------------------------------

function parseImagePart(raw: Record<string, unknown>): ChatImagePart | null {
  const imageId = nonEmptyString(raw.image_id);
  if (imageId === null) return null;
  const mimeType = typeof raw.mime_type === 'string' && raw.mime_type !== '' ? raw.mime_type : 'image/jpeg';
  const dimension = (value: unknown): number | null => (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null
  );
  return {
    type: 'image',
    image_id: imageId,
    mime_type: mimeType,
    width: dimension(raw.width),
    height: dimension(raw.height),
    alt: typeof raw.alt === 'string' ? raw.alt : null,
  };
}

function parseSelectionPart(raw: Record<string, unknown>): ChatSelectionChoicePart | null {
  if (raw.kind !== 'vto.start' || !isRecord(raw.payload)) return null;
  const payload = raw.payload;
  if (typeof payload.outfit_id === 'string') {
    return { type: 'selection_choice', kind: 'vto.start', payload: { outfit_id: payload.outfit_id } };
  }
  if (Array.isArray(payload.wearable_item_ids) && payload.wearable_item_ids.every((id) => typeof id === 'string')) {
    return {
      type: 'selection_choice',
      kind: 'vto.start',
      payload: { wearable_item_ids: payload.wearable_item_ids as string[] },
    };
  }
  return null;
}

const TASK_CARD_TITLE_MAX = 200;
const TASK_CARD_CHILD_TEXT_MAX = 2_000;
const TASK_CARD_CHILDREN_MAX = 8;

function boundText(value: string, maxCodePoints: number): string {
  const points = Array.from(value);
  return points.length <= maxCodePoints ? value : points.slice(0, maxCodePoints).join('');
}

function parseTaskCardPart(raw: Record<string, unknown>): ChatTaskCardPart | null {
  const taskId = nonEmptyString(raw.task_id);
  if (taskId === null || typeof raw.title !== 'string') return null;
  const state = raw.state;
  if (state !== 'done' && state !== 'failed' && state !== 'cancelled') return null;
  const children: ChatTaskCardChild[] = [];
  if (Array.isArray(raw.children)) {
    for (const entry of raw.children.slice(0, TASK_CARD_CHILDREN_MAX)) {
      if (!isRecord(entry)) continue;
      if (entry.role !== 'assistant' && entry.role !== 'tool') continue;
      if (typeof entry.text !== 'string') continue;
      const childState = entry.state;
      if (childState !== 'done' && childState !== 'failed' && childState !== 'cancelled') continue;
      children.push({
        role: entry.role,
        text: boundText(entry.text, TASK_CARD_CHILD_TEXT_MAX),
        state: childState,
      });
    }
  }
  return {
    type: 'task_card',
    task_id: taskId,
    title: boundText(raw.title, TASK_CARD_TITLE_MAX),
    state,
    children,
  };
}

function hasExactKeys(raw: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(raw);
  return own.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(raw, key));
}

function parseVtoActionRequest(raw: unknown): ChatVtoActionRequest | null {
  if (!isRecord(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length !== 1) return null;
  if (keys[0] === 'outfit_id' && isCanonicalUuid(raw.outfit_id)) {
    return { outfit_id: raw.outfit_id };
  }
  if (keys[0] === 'wearable_item_ids' && isOrderedWearableIds(raw.wearable_item_ids)) {
    return { wearable_item_ids: [...raw.wearable_item_ids] };
  }
  return null;
}

function parseVtoActionSelection(
  raw: unknown,
  request: ChatVtoActionRequest,
): ChatVtoActionSelection | null {
  if (!isRecord(raw)) return null;
  if ('outfit_id' in request) {
    if (!hasExactKeys(raw, ['mode', 'outfit_id', 'outfit_name'])) return null;
    if (raw.mode !== 'outfit' || raw.outfit_id !== request.outfit_id || typeof raw.outfit_name !== 'string') {
      return null;
    }
    return { mode: 'outfit', outfit_id: raw.outfit_id, outfit_name: raw.outfit_name };
  }
  if (!hasExactKeys(raw, ['mode', 'items', 'count']) || raw.mode !== 'items' || !Array.isArray(raw.items)) {
    return null;
  }
  if (raw.items.length < 1 || raw.items.length > 5 || raw.count !== raw.items.length) return null;
  if (raw.count !== request.wearable_item_ids.length) return null;
  const items: ChatVtoSelectionItem[] = [];
  for (let index = 0; index < raw.items.length; index += 1) {
    const item = raw.items[index];
    if (!isRecord(item) || !hasExactKeys(item, ['wearable_item_id', 'name', 'image_id'])) return null;
    if (!isCanonicalUuid(item.wearable_item_id) || item.wearable_item_id !== request.wearable_item_ids[index]) {
      return null;
    }
    if (typeof item.name !== 'string') return null;
    if (item.image_id !== null && !isCanonicalUuid(item.image_id)) return null;
    items.push({ wearable_item_id: item.wearable_item_id, name: item.name, image_id: item.image_id });
  }
  return { mode: 'items', items, count: raw.count };
}

function parseWardrobeActionSelection(
  raw: unknown,
  request: ChatWardrobeActionRequest,
): ChatWardrobeActionSelection | null {
  if (!isRecord(raw) || !hasExactKeys(raw, ['source_image_id', 'content_type', 'byte_size'])) return null;
  if (raw.source_image_id !== request.source_image_id) return null;
  if (raw.content_type !== 'image/jpeg' && raw.content_type !== 'image/png' && raw.content_type !== 'image/webp') {
    return null;
  }
  if (typeof raw.byte_size !== 'number' || !Number.isSafeInteger(raw.byte_size) || raw.byte_size <= 0) return null;
  return {
    source_image_id: raw.source_image_id,
    content_type: raw.content_type,
    byte_size: raw.byte_size,
  };
}

function parseActionPart(raw: Record<string, unknown>): ChatActionPart | null {
  if (!hasExactKeys(raw, [
    'type',
    'version',
    'action_id',
    'kind',
    'request',
    'selection',
    'credit_cost',
    'created_at',
  ])) return null;
  if (raw.version !== 1 || !isCanonicalUuid(raw.action_id)) return null;
  if (typeof raw.created_at !== 'string' || !Number.isFinite(Date.parse(raw.created_at))) return null;
  if (raw.kind === 'vto.start') {
    if (raw.credit_cost !== 1) return null;
    const request = parseVtoActionRequest(raw.request);
    if (request === null) return null;
    const selection = parseVtoActionSelection(raw.selection, request);
    if (selection === null) return null;
    return {
      type: 'action',
      version: 1,
      action_id: raw.action_id,
      kind: 'vto.start',
      request,
      selection,
      credit_cost: 1,
      created_at: raw.created_at,
    };
  }
  if (raw.kind === 'wardrobe.add_item') {
    if (raw.credit_cost !== 0) return null;
    if (!isRecord(raw.request) || !hasExactKeys(raw.request, ['source_image_id'])
      || !isCanonicalUuid(raw.request.source_image_id)) return null;
    const request = { source_image_id: raw.request.source_image_id };
    const selection = parseWardrobeActionSelection(raw.selection, request);
    if (selection === null) return null;
    return {
      type: 'action',
      version: 1,
      action_id: raw.action_id,
      kind: 'wardrobe.add_item',
      request,
      selection,
      credit_cost: 0,
      created_at: raw.created_at,
    };
  }
  return null;
}

function parseActionStatePart(raw: Record<string, unknown>): ChatActionStatePart | null {
  if (!hasExactKeys(raw, ['type', 'version', 'action_id', 'state', 'effect_id'])) return null;
  if (raw.version !== 1 || !isCanonicalUuid(raw.action_id)) return null;
  if (raw.state === 'declined') {
    if (raw.effect_id !== null) return null;
    return {
      type: 'action_state',
      version: 1,
      action_id: raw.action_id,
      state: 'declined',
      effect_id: null,
    };
  }
  if (raw.state === 'submitted' && isCanonicalUuid(raw.effect_id)) {
    return {
      type: 'action_state',
      version: 1,
      action_id: raw.action_id,
      state: 'submitted',
      effect_id: raw.effect_id,
    };
  }
  return null;
}

function parseLegacyActionPart(raw: Record<string, unknown>): ChatLegacyActionPart {
  return {
    type: 'legacy_action',
    action_id: nonEmptyString(raw.action_id),
    kind: nonEmptyString(raw.kind),
  };
}

/** Parses one stored part; unknown part types are ignored (a later version may have stored them). */
export function parseMessagePart(value: unknown): ChatMessagePart | null {
  if (!isRecord(value)) return null;
  switch (value.type) {
    case 'text':
      return typeof value.text === 'string' ? { type: 'text', text: value.text } : null;
    case 'image':
      return parseImagePart(value);
    case 'selection_choice':
      return parseSelectionPart(value);
    case 'task_card':
      return parseTaskCardPart(value);
    case 'action':
      if (!Object.prototype.hasOwnProperty.call(value, 'version')) return parseLegacyActionPart(value);
      return parseActionPart(value);
    case 'action_state':
      return parseActionStatePart(value);
    default:
      return null;
  }
}

export function parseMessageView(value: unknown): ChatMessageView | null {
  if (!isRecord(value)) return null;
  const messageId = nonEmptyString(value.message_id);
  if (messageId === null) return null;
  if (value.role !== 'user' && value.role !== 'assistant') return null;
  const status = typeof value.status === 'string' ? value.status : 'complete';
  const version = finiteNumber(value.version);
  const createdAt = nonEmptyString(value.created_at);
  if (version === null || createdAt === null) return null;
  const parts: ChatMessagePart[] = [];
  if (Array.isArray(value.parts)) {
    for (const entry of value.parts) {
      const parsed = parseMessagePart(entry);
      if (parsed !== null) parts.push(parsed);
    }
  }
  return {
    message_id: messageId,
    parent_id: nullableString(value.parent_id),
    role: value.role,
    status: status as ChatMessageView['status'],
    parts,
    version,
    created_at: createdAt,
    terminal_at: nullableString(value.terminal_at),
    error_code: nullableString(value.error_code),
  };
}

export function parseMessagePage(body: unknown): ChatMessagePage {
  if (!isRecord(body) || !Array.isArray(body.messages)) {
    throw new Error('The message history response is not a message page');
  }
  const threadId = nonEmptyString(body.thread_id);
  if (threadId === null) throw new Error('The message history response names no thread');
  const messages: ChatMessageView[] = [];
  for (const entry of body.messages) {
    const parsed = parseMessageView(entry);
    if (parsed !== null) messages.push(parsed);
  }
  const rawSeq = body.snapshot_seq;
  const snapshotSeq = typeof rawSeq === 'number' ? String(rawSeq) : nullableString(rawSeq) ?? '0';
  return {
    thread_id: threadId,
    snapshot_seq: snapshotSeq,
    default_head_id: nullableString(body.default_head_id),
    messages,
    next_cursor: nullableString(body.next_cursor),
  };
}

export function parseReplyView(value: unknown): ChatReplyView | null {
  if (!isRecord(value)) return null;
  const conversationId = nonEmptyString(value.conversation_id);
  const message = parseMessageView(value.message);
  if (conversationId === null || message === null) return null;
  return { conversation_id: conversationId, message };
}

export function parseAdmissionReceipt(body: unknown): ChatAdmissionReceipt {
  if (!isRecord(body)) throw new Error('The admission response is not an object');
  const conversationId = nonEmptyString(body.conversation_id);
  const assistantMessageId = nonEmptyString(body.assistant_message_id);
  if (conversationId === null || assistantMessageId === null) {
    throw new Error('The admission receipt is incomplete');
  }
  return {
    conversation_id: conversationId,
    user_message_id: nullableString(body.user_message_id),
    assistant_message_id: assistantMessageId,
    duplicate: body.duplicate === true,
  };
}

/** The one endpoint a capability read is made against. */
export const CHAT_CAPABILITIES_PATH = '/chat/capabilities';

export interface ChatSessionClientConfig {
  readonly baseUrl: string;
  readonly clientVersion: number;
  readonly getAuthToken: () => Promise<string>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /**
   * Runs on a confirmed 401/403 session-route answer, before the error is
   * raised. The app wires this to the one auth-session-end handoff.
   */
  readonly onUnauthorized?: () => void | Promise<void>;
}

function recordRefusal(status: number, body: unknown): void {
  const refusal = parseClientVersionRefusal(status, body);
  if (refusal !== null) useClientVersionRefusalStore.getState().recordRefusal(refusal);
}

async function errorBody(response: Response): Promise<unknown> {
  try {
    return await response.clone().json();
  } catch {
    return undefined;
  }
}

export class ChatSessionClient {
  readonly #config: ChatSessionClientConfig;
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;

  constructor(config: ChatSessionClientConfig) {
    this.#config = { ...config, baseUrl: config.baseUrl.replace(/\/$/, '') };
    this.#fetch = config.fetch ?? ((url, init) => fetch(url, init));
  }

  async #headers(extra: Record<string, string> = {}): Promise<Headers> {
    const token = await this.#config.getAuthToken();
    return new Headers({
      Authorization: `Bearer ${token}`,
      'X-AnyWear-Client-Version': String(this.#config.clientVersion),
      Accept: 'application/json',
      ...extra,
    });
  }

  #url(path: string): string {
    return `${this.#config.baseUrl}${path}`;
  }

  async #failure(response: Response): Promise<ChatSessionError> {
    const body = await errorBody(response);
    const code = isRecord(body) ? nonEmptyString(body.error) : null;
    recordRefusal(response.status, body);
    if (response.status === 401 || response.status === 403) {
      try {
        await this.#config.onUnauthorized?.();
      } catch {
        // The session-end handoff must not hide the refused response itself.
      }
    }
    return new ChatSessionError(response.status, code, body);
  }

  async listThreads(options: {
    readonly limit?: number;
    readonly after?: string | null;
    readonly signal?: AbortSignal;
  } = {}): Promise<ChatThreadListPage> {
    const query = new URLSearchParams();
    query.set('limit', String(options.limit ?? 50));
    if (options.after !== null && options.after !== undefined && options.after !== '') {
      query.set('after', options.after);
    }
    const response = await this.#fetch(this.#url(`/chat/threads?${query.toString()}`), {
      method: 'GET',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return parseThreadListPage(await response.json());
  }

  async getThread(threadId: string, options: { readonly signal?: AbortSignal } = {}): Promise<ChatThreadSummary> {
    const response = await this.#fetch(this.#url(`/chat/threads/${encodeURIComponent(threadId)}`), {
      method: 'GET',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const body: unknown = await response.json();
    if (!isRecord(body)) throw new Error('The chat detail response is not an object');
    const thread = parseThreadSummary(body.thread);
    if (thread === null) throw new Error('The chat detail response is incomplete');
    return thread;
  }

  async renameThread(
    threadId: string,
    title: string,
    expectedTitleVersion: number,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatThreadSummary> {
    const response = await this.#fetch(this.#url(`/chat/threads/${encodeURIComponent(threadId)}`), {
      method: 'PATCH',
      headers: await this.#headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title, expected_title_version: expectedTitleVersion }),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const body: unknown = await response.json();
    if (!isRecord(body)) throw new Error('The rename response is not an object');
    const thread = parseThreadSummary(body.thread);
    if (thread === null) throw new Error('The rename response is incomplete');
    return thread;
  }

  async deleteThread(
    threadId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatDeleteThreadResponse> {
    const response = await this.#fetch(this.#url(`/chat/threads/${encodeURIComponent(threadId)}`), {
      method: 'DELETE',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return parseDeleteThreadResponse(await response.json());
  }

  async listDeletions(options: {
    readonly limit?: number;
    readonly after?: string | null;
    readonly signal?: AbortSignal;
  } = {}): Promise<ChatDeletionListPage> {
    const query = new URLSearchParams();
    query.set('limit', String(options.limit ?? 50));
    if (options.after !== null && options.after !== undefined && options.after !== '') {
      query.set('after', options.after);
    }
    const response = await this.#fetch(this.#url(`/chat/deletions?${query.toString()}`), {
      method: 'GET',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return parseDeletionListPage(await response.json());
  }

  async retryDeletion(
    threadId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatDeletionReceipt> {
    const response = await this.#fetch(this.#url(`/chat/deletions/${encodeURIComponent(threadId)}/retry`), {
      method: 'POST',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const body: unknown = await response.json();
    if (!isRecord(body)) throw new Error('The cleanup retry response is not an object');
    const deletion = parseDeletionReceipt(body.deletion);
    if (deletion === null) throw new Error('The cleanup retry response is incomplete');
    return deletion;
  }

  /** The raw capability document; callers read the additive members they gate on. */
  async capabilities(options: { readonly signal?: AbortSignal } = {}): Promise<unknown> {
    const response = await this.#fetch(this.#url(CHAT_CAPABILITIES_PATH), {
      method: 'GET',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return response.json();
  }
}

/**
 * `conversations.version === 2 && conversations.enabled === true`.
 * Absent, malformed or false keeps the app-shell layer unmounted.
 */
export function conversationsEnabledFromCapabilities(body: unknown): boolean {
  if (!isRecord(body) || !isRecord(body.conversations)) return false;
  return body.conversations.version === 2 && body.conversations.enabled === true;
}

/** The #554 message/reply client: REST reads + admission + one fetch SSE stream. */
export class ChatMessagesClient {
  readonly #config: ChatSessionClientConfig;
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;

  constructor(config: ChatSessionClientConfig) {
    this.#config = { ...config, baseUrl: config.baseUrl.replace(/\/$/, '') };
    this.#fetch = config.fetch ?? ((url, init) => fetch(url, init));
  }

  async #headers(extra: Record<string, string> = {}): Promise<Headers> {
    const token = await this.#config.getAuthToken();
    return new Headers({
      Authorization: `Bearer ${token}`,
      'X-AnyWear-Client-Version': String(this.#config.clientVersion),
      Accept: 'application/json',
      ...extra,
    });
  }

  #url(path: string): string {
    return `${this.#config.baseUrl}${path}`;
  }

  async #failure(response: Response): Promise<ChatSessionError> {
    const body = await errorBody(response);
    const code = isRecord(body) ? nonEmptyString(body.error) : null;
    recordRefusal(response.status, body);
    if (response.status === 401 || response.status === 403) {
      try {
        await this.#config.onUnauthorized?.();
      } catch {
        // The session-end handoff must not hide the refused response itself.
      }
    }
    return new ChatSessionError(response.status, code, body);
  }

  async listMessagePage(
    threadId: string,
    options: { readonly after?: string | null; readonly limit?: number; readonly signal?: AbortSignal } = {},
  ): Promise<ChatMessagePage> {
    const query = new URLSearchParams();
    query.set('limit', String(options.limit ?? 100));
    if (options.after !== null && options.after !== undefined && options.after !== '') {
      query.set('after', options.after);
    }
    const response = await this.#fetch(
      this.#url(`/chat/threads/${encodeURIComponent(threadId)}/messages?${query.toString()}`),
      { method: 'GET', headers: await this.#headers(), signal: options.signal },
    );
    if (!response.ok) throw await this.#failure(response);
    return parseMessagePage(await response.json());
  }

  async postMessage(
    threadId: string,
    input: { readonly parentId: string | null; readonly parts: readonly ChatMessagePart[] },
    idempotencyKey: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatAdmissionReceipt> {
    const response = await this.#fetch(this.#url(`/chat/threads/${encodeURIComponent(threadId)}/messages`), {
      method: 'POST',
      headers: await this.#headers({
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      }),
      body: JSON.stringify({ parent_id: input.parentId, parts: input.parts }),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return parseAdmissionReceipt(await response.json());
  }

  async editMessage(
    threadId: string,
    sourceMessageId: string,
    parts: readonly ChatMessagePart[],
    idempotencyKey: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatAdmissionReceipt> {
    const response = await this.#fetch(
      this.#url(`/chat/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(sourceMessageId)}/edit`),
      {
        method: 'POST',
        headers: await this.#headers({
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        }),
        body: JSON.stringify({ parts }),
        signal: options.signal,
      },
    );
    if (!response.ok) throw await this.#failure(response);
    return parseAdmissionReceipt(await response.json());
  }

  async reloadMessage(
    threadId: string,
    sourceMessageId: string,
    idempotencyKey: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatAdmissionReceipt> {
    const response = await this.#fetch(
      this.#url(`/chat/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(sourceMessageId)}/reload`),
      {
        method: 'POST',
        headers: await this.#headers({
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        }),
        body: JSON.stringify({}),
        signal: options.signal,
      },
    );
    if (!response.ok) throw await this.#failure(response);
    return parseAdmissionReceipt(await response.json());
  }

  /**
   * Persists chat-local `declined` or `submitted` state on the same Agent
   * assistant message. This is not a Service decision endpoint: it starts no
   * model reply, token or tool and is idempotent/conflict-checked by the Agent.
   */
  async postActionState(
    threadId: string,
    assistantMessageId: string,
    input: ChatActionStateInput,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatMessageView> {
    const response = await this.#fetch(
      this.#url(
        `/chat/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(assistantMessageId)}/action-state`,
      ),
      {
        method: 'POST',
        headers: await this.#headers({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          action_id: input.actionId,
          state: input.state,
          effect_id: input.effectId,
        }),
        signal: options.signal,
      },
    );
    if (!response.ok) throw await this.#failure(response);
    const view = parseMessageView(await response.json());
    if (view === null) throw new Error('The action-state response is not a MessageView');
    return view;
  }

  async getReply(replyId: string, options: { readonly signal?: AbortSignal } = {}): Promise<ChatReplyView> {
    const response = await this.#fetch(this.#url(`/chat/replies/${encodeURIComponent(replyId)}`), {
      method: 'GET',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const view = parseReplyView(await response.json());
    if (view === null) throw new Error('The reply view is incomplete');
    return view;
  }

  async stopReply(replyId: string, options: { readonly signal?: AbortSignal } = {}): Promise<ChatReplyView> {
    const response = await this.#fetch(this.#url(`/chat/replies/${encodeURIComponent(replyId)}/stop`), {
      method: 'POST',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const view = parseReplyView(await response.json());
    if (view === null) throw new Error('The stop response is not a reply view');
    return view;
  }

  /**
   * Reads one `GET /chat/replies/{replyId}/stream` response until a terminal
   * view or the stream ends. A caller reconnects with a fresh GET (the first
   * event is a full snapshot; there is no Last-Event-ID and no replay).
   */
  async streamReply(
    replyId: string,
    options: {
      readonly signal?: AbortSignal;
      readonly onView: (view: ChatMessageView) => void;
    },
  ): Promise<'terminal' | 'ended'> {
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    if (options.signal?.aborted === true) controller.abort();
    else options.signal?.addEventListener('abort', abort, { once: true });
    try {
      const response = await this.#fetch(this.#url(`/chat/replies/${encodeURIComponent(replyId)}/stream`), {
        method: 'GET',
        headers: await this.#headers({ Accept: 'text/event-stream' }),
        signal: controller.signal,
      });
      if (!response.ok) throw await this.#failure(response);
      if (response.body === null) throw new Error('The reply stream response has no body');
      let terminal = false;
      const outcome = await consumeEventStream<unknown>(
        response,
        controller,
        (data) => {
          const view = parseMessageView(data);
          if (view === null) return;
          options.onView(view);
          if (isTerminalAssistantStatus(view.status)) terminal = true;
        },
        {
          isTerminal: (data) => {
            const view = parseMessageView(data);
            return view !== null && isTerminalAssistantStatus(view.status);
          },
          idleTimeoutMs: 30_000,
        },
      );
      return terminal || outcome === 'terminal' ? 'terminal' : 'ended';
    } finally {
      options.signal?.removeEventListener('abort', abort);
    }
  }
}
