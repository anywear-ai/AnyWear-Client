// The framework-free client for the #559 accepted-checkpoint HTTP adapter.
//
// Reads carry the bearer token and the build's Client version. Every path is
// owner-scoped on the server; this module never invents a title, a reply
// status, a message view or a cleanup state. History is read only from the
// accepted snapshot named by `view_checkpoint_id`; the DTO never carries raw
// checkpoint state. Admissions carry their owner-wide R-b request key in the
// `Idempotency-Key` header and that key must be persisted by the caller across
// lost responses. The SSE stream is ephemeral: only the accepted history read
// is durable.

import { parseClientVersionRefusal } from '../client-version-refusal';
import { useClientVersionRefusalStore } from '../../store/clientVersionRefusalStore';
import { consumeEventStream } from '../sse';
import { isCanonicalUuid } from './canonical-uuid';
import { isReservedProposalToolName } from './structured-proposals';
import type {
  DeleteThreadResponse as AgentDeleteThreadResponse,
  DeletionCleanup as AgentDeletionCleanup,
  DeletionCleanupState,
  DeletionPage as AgentDeletionPage,
  DeletionReceipt as AgentDeletionReceipt,
  LatestReply as AgentLatestReply,
  ListChatDeletionsParams,
  ListChatThreadsParams,
  RenameThreadRequest,
  ThreadPage as AgentThreadPage,
  ThreadSummary as AgentThreadSummary,
} from '../../api/agent/model';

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
/** One owner-scoped image reference from a structured assistant image activity. */
export interface ChatImageActivityImage {
  readonly image_id: string;
  readonly item_id: string;
  readonly name: string;
}
export interface ChatImageActivityPart {
  readonly type: 'image_activity';
  readonly images: readonly ChatImageActivityImage[];
}
export interface ChatTaskCardChild {
  readonly role: 'assistant';
  readonly text: string;
  readonly state: 'done' | 'failed';
}
export type ChatTaskActivityToolName = 'query_wardrobe' | 'get_weather';
export type ChatTaskActivityState = 'done' | 'failed';
export interface ChatTaskActivityEntry {
  readonly activity_id: string;
  readonly tool_name: ChatTaskActivityToolName;
  readonly state: ChatTaskActivityState;
}
export interface ChatTaskActivity {
  readonly version: 1;
  readonly entries: readonly ChatTaskActivityEntry[];
  readonly truncated: boolean;
  readonly incomplete?: boolean;
}
export interface ChatTaskCardPart {
  readonly type: 'task_card';
  readonly task_id: string;
  readonly title: string;
  /** Optional bounded lowercase subagent identifier (≤64, `^[a-z][a-z0-9_-]*$`); null when absent. */
  readonly subagent_type: string | null;
  readonly state: 'done' | 'failed';
  readonly children: readonly ChatTaskCardChild[];
  /** O7 compact child tool activity (terminal rows only); absent = summary-only. */
  readonly tool_activity?: ChatTaskActivity;
}
export type ChatActionState = 'open' | 'declined' | 'allow_intent' | 'unknown' | 'submitted';
export interface ChatActionCost {
  readonly credits: number;
  readonly label: string;
}
export interface ChatActionPreviewItem {
  readonly item_id: string;
  readonly name: string;
  readonly image_id: string;
}
export interface ChatActionPreview {
  readonly items: readonly ChatActionPreviewItem[];
}
export interface ChatActionPart {
  readonly type: 'action';
  readonly action_id: string;
  readonly kind: 'vto.start' | 'wardrobe.add_item';
  readonly state: ChatActionState;
  /** Server-derived disclosure shown before Allow; never model text. */
  readonly disclosed_cost: ChatActionCost | null;
  /** Server-derived bounded summary of what the action would do. */
  readonly summary: string;
  /**
   * A migrated v7 card is history only: its `state` is the terminal `declined`
   * marker, but no user decision was recorded and every transition 409s.
   */
  readonly legacy: boolean;
  /**
   * The Agent's typed public reference to an accepted VTO generation. Null for
   * every non-submitted, non-VTO or legacy action; the Client reads the
   * Service-owned outcome itself and never expects an outcome in this DTO.
   */
  readonly effect_id: string | null;
  /**
   * Optional immutable accepted proposal snapshot. Present only on new
   * nonlegacy VTO cards; a malformed/over-bound preview is dropped whole and
   * never changes the action's eligibility.
   */
  readonly preview?: ChatActionPreview;
}
export interface ChatToolCallPart {
  readonly type: 'tool_call';
  readonly tool_call_id: string;
  readonly name: string;
  /** Bounded JSON arguments, or null when the server truncated them. */
  readonly args: unknown;
  readonly args_truncated: boolean;
}
export interface ChatToolResultPart {
  readonly type: 'tool_result';
  readonly tool_call_id: string;
  readonly name: string;
  readonly text: string;
  readonly state: 'done' | 'failed';
}
export type ChatMessagePart =
  | ChatTextPart
  | ChatImagePart
  | ChatImageActivityPart
  | ChatTaskCardPart
  | ChatActionPart
  | ChatToolCallPart
  | ChatToolResultPart;

export interface ChatMessageView {
  readonly message_id: string;
  readonly parent_id: string | null;
  readonly role: 'user' | 'assistant';
  readonly status: ChatAssistantStatus | 'complete';
  readonly parts: readonly ChatMessagePart[];
  readonly version: number;
  readonly reply_id: string | null;
  readonly created_at: string;
  readonly terminal_at: string | null;
  readonly error_code: string | null;
}

export interface ChatReplyView {
  readonly reply_id: string;
  readonly conversation_id: string;
  readonly message: ChatMessageView;
}

export interface ChatStopReceipt {
  readonly reply_id: string;
  readonly conversation_id: string;
  readonly status: string;
  readonly terminal: boolean;
  readonly cancelled: boolean;
  readonly message: ChatMessageView;
}

/**
 * The Agent DTO's latest-reply shape with the Client's normalized string status
 * and terminal flag. The wire DTO's closed status union is narrower than the
 * parser, which keeps its existing tolerance for additive status values.
 */
export type ChatLatestReply = Readonly<Omit<NonNullable<AgentLatestReply>, 'status' | 'terminal'>> & {
  readonly status: string;
  readonly terminal: boolean;
};

/**
 * The Agent `ThreadSummary` DTO with the Client's normalized view fields: a
 * missing title becomes the existing `New chat` text and an unknown/missing
 * `title_source` becomes `auto`. Every other field is the generated DTO's.
 */
export type ChatThreadSummary = Readonly<Omit<AgentThreadSummary, 'title' | 'title_source' | 'latest_reply'>> & {
  readonly title: string;
  readonly title_source: 'auto' | 'fallback' | 'manual';
  readonly latest_reply: ChatLatestReply | null;
};

export type ChatThreadListPage = Readonly<Omit<AgentThreadPage, 'threads'>> & {
  readonly threads: readonly ChatThreadSummary[];
};

/**
 * One page of the accepted snapshot. `view_checkpoint_id` is the snapshot
 * revision: a different revision between pages means the caller reloads from
 * the first page and never renders a mix of two snapshots.
 */
export interface ChatMessagePage {
  readonly conversation_id: string;
  readonly view_checkpoint_id: string;
  readonly default_head_id: string | null;
  readonly messages: readonly ChatMessageView[];
  readonly next_cursor: string | null;
}

export interface ChatAdmissionReceipt {
  readonly conversation_id: string;
  readonly turn_id: string;
  readonly user_message_id: string;
  readonly reply_id: string;
  readonly assistant_message_id: string;
  readonly duplicate: boolean;
}

export type ChatCleanupState = DeletionCleanupState;

/** The Agent `DeletionCleanup` DTO, keeping the parser's tolerant state string. */
export type ChatDeletionCleanup = Readonly<Omit<AgentDeletionCleanup, 'state'>> & {
  readonly state: string;
};

export type ChatDeletionReceipt = Readonly<Omit<AgentDeletionReceipt, 'cleanup'>> & {
  readonly cleanup: ChatDeletionCleanup;
};

export type ChatDeletionListPage = Readonly<Omit<AgentDeletionPage, 'deletions'>> & {
  readonly deletions: readonly ChatDeletionReceipt[];
};

export type ChatDeleteThreadResponse = Readonly<Omit<AgentDeleteThreadResponse, 'outcome' | 'cleanup'>> & {
  readonly outcome: string;
  readonly cleanup: ChatDeletionCleanup;
};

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
  const replyId = nonEmptyString(value.reply_id);
  const assistantMessageId = nonEmptyString(value.assistant_message_id);
  const status = nonEmptyString(value.status);
  if (replyId === null || assistantMessageId === null || status === null) return null;
  return {
    reply_id: replyId,
    assistant_message_id: assistantMessageId,
    status,
    terminal: value.terminal === true || isTerminalAssistantStatus(status),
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

// --- #559 accepted-checkpoint message parts / views -------------------------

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

const IMAGE_ACTIVITY_MAX_IMAGES = 4;
const IMAGE_ACTIVITY_NAME_MAX = 200;

/**
 * Strict shared descriptor for accepted image_activity parts and successful
 * show_wardrobe_images SSE end frames. Any malformed entry rejects the whole
 * array so a partial/fabricated image list is never rendered.
 */
export function parseImageActivityImages(value: unknown): readonly ChatImageActivityImage[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > IMAGE_ACTIVITY_MAX_IMAGES) return null;
  const images: ChatImageActivityImage[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const imageId = entry.image_id;
    const itemId = entry.item_id;
    const name = entry.name;
    if (!isCanonicalUuid(imageId) || !isCanonicalUuid(itemId)) return null;
    if (typeof name !== 'string' || name.length < 1 || name.length > IMAGE_ACTIVITY_NAME_MAX) return null;
    images.push({ image_id: imageId, item_id: itemId, name });
  }
  return images;
}

export function parseImageActivityPart(raw: Record<string, unknown>): ChatImageActivityPart | null {
  const images = parseImageActivityImages(raw.images);
  return images === null ? null : { type: 'image_activity', images };
}

const TASK_ACTIVITY_VERSION = 1;
const TASK_ACTIVITY_MAX_ENTRIES = 16;
const TASK_ACTIVITY_MAX_REPLY_ENTRIES = 64;
const TASK_ACTIVITY_MAX_BYTES = 8 * 1024;

/**
 * Strict O7 `tool_activity` envelope: version 1, at most 16 ordered unique
 * terminal entries, and an ~8 KiB envelope. Only activity_id/tool_name/state
 * are copied; any arguments, results, prose, reasoning or extra fields are
 * dropped and can never reach the UI. Invalid/over-cap returns null so the
 * task summary still renders with the summary-only fallback.
 */
export function parseTaskActivity(value: unknown): ChatTaskActivity | null {
  if (!isRecord(value)) return null;
  if (value.version !== TASK_ACTIVITY_VERSION) return null;
  if (!Array.isArray(value.entries) || value.entries.length > TASK_ACTIVITY_MAX_ENTRIES) return null;
  if (typeof value.truncated !== 'boolean') return null;
  if (value.incomplete !== undefined && typeof value.incomplete !== 'boolean') return null;
  try {
    if (new TextEncoder().encode(JSON.stringify(value)).length > TASK_ACTIVITY_MAX_BYTES) return null;
  } catch {
    return null;
  }
  const entries: ChatTaskActivityEntry[] = [];
  const seen = new Set<string>();
  for (const raw of value.entries) {
    if (!isRecord(raw)) return null;
    const activityId = raw.activity_id;
    const toolName = raw.tool_name;
    const state = raw.state;
    if (!isCanonicalUuid(activityId)) return null;
    if (toolName !== 'query_wardrobe' && toolName !== 'get_weather') return null;
    if (state !== 'done' && state !== 'failed') return null;
    if (seen.has(activityId)) return null;
    seen.add(activityId);
    entries.push({ activity_id: activityId, tool_name: toolName, state });
  }
  return {
    version: TASK_ACTIVITY_VERSION,
    entries,
    truncated: value.truncated,
    ...(value.incomplete === undefined ? {} : { incomplete: value.incomplete }),
  };
}

function parseTaskCardPart(raw: Record<string, unknown>): ChatTaskCardPart | null {
  const taskId = nonEmptyString(raw.task_id);
  if (taskId === null || typeof raw.title !== 'string') return null;
  const state = raw.state;
  if (state !== 'done' && state !== 'failed') return null;
  const rawSubagent = raw.subagent_type;
  // Agent v1.1 sends an optional bounded lowercase identifier; any other
  // shape (free text, whitespace, overlong) is treated as absent.
  const subagentType = typeof rawSubagent === 'string'
    && rawSubagent.length <= 64
    && /^[a-z][a-z0-9_-]*$/.test(rawSubagent)
    ? rawSubagent
    : null;
  const children: ChatTaskCardChild[] = [];
  if (Array.isArray(raw.children)) {
    for (const entry of raw.children) {
      if (!isRecord(entry)) continue;
      if (entry.role !== 'assistant' && entry.role !== 'tool') continue;
      if (typeof entry.text !== 'string') continue;
      const childState = entry.state;
      if (childState !== 'done' && childState !== 'failed') continue;
      children.push({ role: 'assistant', text: entry.text, state: childState });
      if (children.length === 1) break;
    }
  }
  const toolActivity = parseTaskActivity(raw.tool_activity);
  return {
    type: 'task_card',
    task_id: taskId,
    title: raw.title,
    subagent_type: subagentType,
    state,
    children,
    ...(toolActivity === null ? {} : { tool_activity: toolActivity }),
  };
}

function withoutTaskActivity(part: ChatTaskCardPart): ChatTaskCardPart {
  return {
    type: 'task_card',
    task_id: part.task_id,
    title: part.title,
    subagent_type: part.subagent_type,
    state: part.state,
    children: part.children,
  };
}

function parseActionCost(value: unknown): ChatActionCost | null {
  if (!isRecord(value)) return null;
  if (typeof value.credits !== 'number' || !Number.isFinite(value.credits) || value.credits < 0) return null;
  if (typeof value.label !== 'string') return null;
  return { credits: value.credits, label: value.label };
}

const ACTION_PREVIEW_MAX_ITEMS = 5;
const ACTION_PREVIEW_MAX_NAME_CODE_POINTS = 120;
const ACTION_PREVIEW_MAX_BYTES = 4_096;
const ACTION_PREVIEW_ITEM_KEYS = ['item_id', 'name', 'image_id'] as const;
const UNTITLED_GARMENT = 'Wardrobe item';

function cleanGarmentDisplayText(value: string): string {
  let cleaned = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127 || /\s/.test(char)) {
      if (!cleaned.endsWith(' ')) cleaned += ' ';
    } else {
      cleaned += char;
    }
  }
  return cleaned.trim();
}

/** Mirrors Agent `garmentDisplayName`: collapse control/whitespace runs, trim, and fall back. */
function garmentDisplayName(value: string | null): string {
  if (value === null) return UNTITLED_GARMENT;
  const cleaned = cleanGarmentDisplayText(value);
  return cleaned === '' ? UNTITLED_GARMENT : cleaned;
}

/** Mirrors Agent `clipGarmentPreviewName`: clean/fallback, then clip to 120 code points with `…`. */
export function clipGarmentPreviewName(value: string | null): string {
  const display = garmentDisplayName(value);
  const points = Array.from(display);
  if (points.length <= ACTION_PREVIEW_MAX_NAME_CODE_POINTS) return display;
  return `${points.slice(0, ACTION_PREVIEW_MAX_NAME_CODE_POINTS - 1).join('')}…`;
}

function isSanitizedGarmentPreviewName(value: string): boolean {
  const points = Array.from(value);
  return points.length >= 1
    && points.length <= ACTION_PREVIEW_MAX_NAME_CODE_POINTS
    && clipGarmentPreviewName(value) === value;
}

/**
 * Tolerant, all-or-nothing optional accepted preview parser. The scene is a
 * closed allowlist: no URLs, object keys, MIME/dimensions, version/state,
 * selector copy or other extra fields survive; an invalid item drops the whole
 * preview while the action itself remains readable.
 */
export function parseActionPreview(value: unknown): ChatActionPreview | null {
  if (!isRecord(value)) return null;
  const previewKeys = Object.keys(value);
  if (previewKeys.length !== 1 || previewKeys[0] !== 'items') return null;
  const rawItems = value.items;
  if (!Array.isArray(rawItems)
    || rawItems.length < 1
    || rawItems.length > ACTION_PREVIEW_MAX_ITEMS) return null;
  try {
    if (new TextEncoder().encode(JSON.stringify(value)).length > ACTION_PREVIEW_MAX_BYTES) return null;
  } catch {
    return null;
  }
  const items: ChatActionPreviewItem[] = [];
  const seenItemIds = new Set<string>();
  for (const rawItem of rawItems) {
    if (!isRecord(rawItem)) return null;
    const itemKeys = Object.keys(rawItem);
    if (itemKeys.length !== ACTION_PREVIEW_ITEM_KEYS.length
      || !ACTION_PREVIEW_ITEM_KEYS.every((key) => Object.hasOwn(rawItem, key))) return null;
    const itemId = rawItem.item_id;
    const imageId = rawItem.image_id;
    const name = rawItem.name;
    if (!isCanonicalUuid(itemId) || !isCanonicalUuid(imageId)) return null;
    if (seenItemIds.has(itemId)) return null;
    if (typeof name !== 'string' || !isSanitizedGarmentPreviewName(name)) return null;
    seenItemIds.add(itemId);
    items.push({ item_id: itemId, name, image_id: imageId });
  }
  return { items };
}

function parseActionPart(raw: Record<string, unknown>): ChatActionPart | null {
  const actionId = nonEmptyString(raw.action_id);
  if (actionId === null) return null;
  if (raw.kind !== 'vto.start' && raw.kind !== 'wardrobe.add_item') return null;
  const state = raw.state;
  if (state !== 'open' && state !== 'declined' && state !== 'allow_intent'
    && state !== 'unknown' && state !== 'submitted') return null;
  const legacy = raw.legacy === true;
  const effectId = !legacy && raw.kind === 'vto.start' && state === 'submitted'
    && isCanonicalUuid(raw.effect_id)
    ? raw.effect_id
    : null;
  const preview = !legacy && raw.kind === 'vto.start' ? parseActionPreview(raw.preview) : null;
  return {
    type: 'action',
    action_id: actionId,
    kind: raw.kind,
    state,
    disclosed_cost: parseActionCost(raw.disclosed_cost),
    summary: typeof raw.summary === 'string' ? raw.summary : '',
    legacy,
    effect_id: effectId,
    ...(preview === null ? {} : { preview }),
  };
}

function parseToolCallPart(raw: Record<string, unknown>): ChatToolCallPart | null {
  const toolCallId = nonEmptyString(raw.tool_call_id);
  const name = nonEmptyString(raw.name);
  if (toolCallId === null || name === null) return null;
  const args = raw.args;
  if (args !== null && args !== undefined && typeof args !== 'object') return null;
  return {
    type: 'tool_call',
    tool_call_id: toolCallId,
    name,
    args: args ?? null,
    args_truncated: raw.args_truncated === true,
  };
}

function parseToolResultPart(raw: Record<string, unknown>): ChatToolResultPart | null {
  const toolCallId = nonEmptyString(raw.tool_call_id);
  const name = nonEmptyString(raw.name);
  if (toolCallId === null || name === null || typeof raw.text !== 'string') return null;
  if (raw.state !== 'done' && raw.state !== 'failed') return null;
  return {
    type: 'tool_result',
    tool_call_id: toolCallId,
    name,
    text: raw.text,
    state: raw.state,
  };
}

/** Parses one allowlisted part; unknown or malformed parts are ignored. */
export function parseMessagePart(value: unknown): ChatMessagePart | null {
  if (!isRecord(value)) return null;
  switch (value.type) {
    case 'text':
      return typeof value.text === 'string' ? { type: 'text', text: value.text } : null;
    case 'image':
      return parseImagePart(value);
    case 'image_activity':
      return parseImageActivityPart(value);
    case 'task_card':
      return parseTaskCardPart(value);
    case 'action':
      return parseActionPart(value);
    case 'tool_call':
      return parseToolCallPart(value);
    case 'tool_result':
      return parseToolResultPart(value);
    default:
      return null;
  }
}

export function parseMessageView(value: unknown): ChatMessageView | null {
  if (!isRecord(value)) return null;
  const messageId = nonEmptyString(value.message_id);
  if (messageId === null) return null;
  if (value.role !== 'user' && value.role !== 'assistant') return null;
  const rawStatus = typeof value.status === 'string' ? value.status : 'complete';
  const status = rawStatus === 'pending' || rawStatus === 'running' || rawStatus === 'complete'
    || rawStatus === 'failed' || rawStatus === 'cancelled' || rawStatus === 'expired'
    ? rawStatus
    : 'complete';
  const version = finiteNumber(value.version);
  const createdAt = nonEmptyString(value.created_at);
  if (version === null || createdAt === null) return null;
  const parts: ChatMessagePart[] = [];
  const seenTaskActivities = new Set<string>();
  const reservedProposalCallIds = new Set<string>();
  let taskActivityCount = 0;
  if (Array.isArray(value.parts)) {
    for (const entry of value.parts) {
      const parsed = parseMessagePart(entry);
      if (parsed === null) continue;
      if (parsed.type === 'tool_call' && isReservedProposalToolName(parsed.name)) {
        reservedProposalCallIds.add(parsed.tool_call_id);
        continue;
      }
      if (parsed.type === 'tool_result'
        && (isReservedProposalToolName(parsed.name) || reservedProposalCallIds.has(parsed.tool_call_id))) {
        continue;
      }
      if (parsed.type === 'task_card' && parsed.tool_activity !== undefined) {
        const entries = parsed.tool_activity.entries;
        const duplicate = entries.some((item) => seenTaskActivities.has(item.activity_id));
        if (duplicate || taskActivityCount + entries.length > TASK_ACTIVITY_MAX_REPLY_ENTRIES) {
          parts.push(withoutTaskActivity(parsed));
          continue;
        }
        for (const item of entries) seenTaskActivities.add(item.activity_id);
        taskActivityCount += entries.length;
      }
      parts.push(parsed);
    }
  }
  return {
    message_id: messageId,
    parent_id: nullableString(value.parent_id),
    role: value.role,
    status,
    parts,
    version,
    reply_id: nullableString(value.reply_id),
    created_at: createdAt,
    terminal_at: nullableString(value.terminal_at),
    error_code: nullableString(value.error_code),
  };
}

/**
 * Parses one history page. A page with no `view_checkpoint_id` is rejected:
 * the accepted snapshot revision is mandatory, because the caller detects a
 * changed snapshot between pages by comparing it.
 */
export function parseHistoryPage(body: unknown): ChatMessagePage {
  if (!isRecord(body) || !Array.isArray(body.messages)) {
    throw new Error('The history response is not a checkpoint page');
  }
  const conversationId = nonEmptyString(body.conversation_id);
  const viewCheckpointId = nonEmptyString(body.view_checkpoint_id);
  if (conversationId === null) throw new Error('The history response names no conversation');
  if (viewCheckpointId === null) throw new Error('The history response names no accepted snapshot');
  const messages: ChatMessageView[] = [];
  for (const entry of body.messages) {
    const parsed = parseMessageView(entry);
    if (parsed !== null) messages.push(parsed);
  }
  return {
    conversation_id: conversationId,
    view_checkpoint_id: viewCheckpointId,
    default_head_id: nullableString(body.default_head_id),
    messages,
    next_cursor: nullableString(body.next_cursor),
  };
}

export function parseReplyView(value: unknown): ChatReplyView | null {
  if (!isRecord(value)) return null;
  const replyId = nonEmptyString(value.reply_id);
  const conversationId = nonEmptyString(value.conversation_id);
  const message = parseMessageView(value.message);
  if (replyId === null || conversationId === null || message === null) return null;
  return { reply_id: replyId, conversation_id: conversationId, message };
}

export function parseStopReceipt(value: unknown): ChatStopReceipt | null {
  if (!isRecord(value)) return null;
  const replyId = nonEmptyString(value.reply_id);
  const conversationId = nonEmptyString(value.conversation_id);
  const status = nonEmptyString(value.status);
  const message = parseMessageView(value.message);
  if (replyId === null || conversationId === null || status === null || message === null) return null;
  return {
    reply_id: replyId,
    conversation_id: conversationId,
    status,
    terminal: value.terminal === true,
    cancelled: value.cancelled === true,
    message,
  };
}

export function parseAdmissionReceipt(body: unknown): ChatAdmissionReceipt {
  if (!isRecord(body)) throw new Error('The admission response is not an object');
  const conversationId = nonEmptyString(body.conversation_id);
  const replyId = nonEmptyString(body.reply_id);
  const assistantMessageId = nonEmptyString(body.assistant_message_id);
  if (conversationId === null || replyId === null || assistantMessageId === null) {
    throw new Error('The admission receipt is incomplete');
  }
  return {
    conversation_id: conversationId,
    turn_id: typeof body.turn_id === 'string' ? body.turn_id : '',
    user_message_id: nonEmptyString(body.user_message_id) ?? '',
    reply_id: replyId,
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
    readonly cursor?: string | null;
    readonly signal?: AbortSignal;
  } = {}): Promise<ChatThreadListPage> {
    const params: ListChatThreadsParams = { limit: String(options.limit ?? 50) };
    if (options.cursor !== null && options.cursor !== undefined && options.cursor !== '') {
      params.cursor = options.cursor;
    }
    const query = new URLSearchParams();
    if (params.limit !== undefined) query.set('limit', params.limit);
    if (params.cursor !== undefined) query.set('cursor', params.cursor);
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
    const request: RenameThreadRequest = { title, expected_title_version: expectedTitleVersion };
    const response = await this.#fetch(this.#url(`/chat/threads/${encodeURIComponent(threadId)}`), {
      method: 'PATCH',
      headers: await this.#headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(request),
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
    const params: ListChatDeletionsParams = { limit: String(options.limit ?? 50) };
    if (options.after !== null && options.after !== undefined && options.after !== '') {
      params.after = options.after;
    }
    const query = new URLSearchParams();
    if (params.limit !== undefined) query.set('limit', params.limit);
    if (params.after !== undefined) query.set('after', params.after);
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
 * `conversations.version === 1 && conversations.enabled === true`.
 * Absent, malformed or false keeps the app-shell layer unmounted.
 */
export function conversationsEnabledFromCapabilities(body: unknown): boolean {
  if (!isRecord(body) || !isRecord(body.conversations)) return false;
  return body.conversations.version === 1 && body.conversations.enabled === true;
}

export type ChatStreamOutcome = 'done' | 'ended';

export interface ChatStreamHandlers {
  readonly onSnapshot: (view: ChatReplyView) => void;
  readonly onStatus: (event: ChatStreamStatusEvent) => void;
  readonly onDelta: (event: ChatStreamDeltaEvent) => void;
  readonly onTool: (event: ChatStreamToolEvent) => void;
  readonly onTaskActivity?: (event: ChatStreamTaskActivityEvent) => void;
  readonly onDone: (event: ChatStreamDoneEvent) => void;
}

export interface ChatStreamStatusEvent {
  readonly reply_id: string;
  readonly status: string;
  readonly terminal: boolean;
}

/** Ephemeral text increment. Never durable and never replayed after reload. */
export interface ChatStreamDeltaEvent {
  readonly reply_id: string;
  readonly text: string;
}

export interface ChatStreamToolEvent {
  readonly reply_id: string;
  readonly phase: 'start' | 'end';
  readonly tool_call_id: string;
  readonly name: string;
  readonly ok: boolean | null;
  /**
   * Present only on a successful show_wardrobe_images end frame. The same
   * strict owner-scoped reference descriptor as the accepted image_activity.
   */
  readonly images?: readonly ChatImageActivityImage[];
  /** Task-start hints only: same bounded identifier/title as the accepted task_card. */
  readonly subagent_type?: string;
  readonly title?: string;
  readonly description?: string;
}

export type ChatStreamTaskActivityState = 'running' | 'done' | 'failed';

/** Additive O7 live event: compact child tool activity for a task call. */
export interface ChatStreamTaskActivityEvent {
  readonly reply_id: string;
  readonly task_id: string;
  readonly activity_id: string;
  readonly tool_name: ChatTaskActivityToolName;
  readonly state: ChatStreamTaskActivityState;
  readonly order: number;
  readonly subagent_type?: string;
  readonly description?: string;
}

function taskSubagentType(value: unknown): string | null {
  return typeof value === 'string'
    && value.length <= 64
    && /^[a-z][a-z0-9_-]*$/.test(value)
    ? value
    : null;
}

function taskDescription(value: unknown): string | null {
  return typeof value === 'string' && Array.from(value).length >= 1 && Array.from(value).length <= 200
    ? value
    : null;
}

export function parseTaskActivityStreamEvent(data: Record<string, unknown>): ChatStreamTaskActivityEvent | null {
  const replyId = nonEmptyString(data.reply_id);
  const taskId = nonEmptyString(data.task_id);
  const activityId = data.activity_id;
  const toolName = data.tool_name;
  const state = data.state;
  const order = data.order;
  if (replyId === null || taskId === null || !isCanonicalUuid(activityId)) return null;
  if (toolName !== 'query_wardrobe' && toolName !== 'get_weather') return null;
  if (state !== 'running' && state !== 'done' && state !== 'failed') return null;
  if (typeof order !== 'number' || !Number.isSafeInteger(order) || order < 0) return null;
  const subagent = taskSubagentType(data.subagent_type);
  const description = taskDescription(data.description);
  return {
    reply_id: replyId,
    task_id: taskId,
    activity_id: activityId,
    tool_name: toolName,
    state,
    order,
    ...(subagent === null ? {} : { subagent_type: subagent }),
    ...(description === null ? {} : { description }),
  };
}

/** Sent only after the terminal accepted visible pointer commit. */
export interface ChatStreamDoneEvent {
  readonly reply_id: string;
  readonly conversation_id: string;
  readonly status: string;
  readonly terminal: true;
  readonly view_checkpoint_id: string;
}

/** The #559 accepted-checkpoint message/reply client. */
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

  /** One accepted-snapshot history page: `cursor` is opaque and snapshot-bound. */
  async listHistoryPage(
    conversationId: string,
    options: { readonly cursor?: string | null; readonly limit?: number; readonly signal?: AbortSignal } = {},
  ): Promise<ChatMessagePage> {
    const query = new URLSearchParams();
    query.set('limit', String(options.limit ?? 100));
    if (options.cursor !== null && options.cursor !== undefined && options.cursor !== '') {
      query.set('cursor', options.cursor);
    }
    const response = await this.#fetch(
      this.#url(`/chat/threads/${encodeURIComponent(conversationId)}/history?${query.toString()}`),
      { method: 'GET', headers: await this.#headers(), signal: options.signal },
    );
    if (!response.ok) throw await this.#failure(response);
    return parseHistoryPage(await response.json());
  }

  /**
   * Send a new user message. `parentId` must be an accepted assistant message
   * with accepted status `complete` (the selected path's completed memory), or
   * null for a new root from the explicit empty baseline. The request key is
   * the owner-wide R-b `Idempotency-Key` header, never a body field.
   */
  async postMessage(
    conversationId: string,
    input: { readonly parentId: string | null; readonly parts: readonly ChatMessagePart[] },
    requestKey: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatAdmissionReceipt> {
    const response = await this.#fetch(this.#url(`/chat/threads/${encodeURIComponent(conversationId)}/messages`), {
      method: 'POST',
      headers: await this.#headers({
        'Content-Type': 'application/json',
        'Idempotency-Key': requestKey,
      }),
      body: JSON.stringify({ parent_id: input.parentId, parts: input.parts }),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return parseAdmissionReceipt(await response.json());
  }

  /** Edit an accepted user message: forks from its verified pre-user base. */
  async editMessage(
    conversationId: string,
    userMessageId: string,
    parts: readonly ChatMessagePart[],
    requestKey: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatAdmissionReceipt> {
    const response = await this.#fetch(
      this.#url(`/chat/threads/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(userMessageId)}/edit`),
      {
        method: 'POST',
        headers: await this.#headers({
          'Content-Type': 'application/json',
          'Idempotency-Key': requestKey,
        }),
        body: JSON.stringify({ parts }),
        signal: options.signal,
      },
    );
    if (!response.ok) throw await this.#failure(response);
    return parseAdmissionReceipt(await response.json());
  }

  /**
   * Reload an accepted user message's reply: the server reuses the original
   * input once from its verified boundary. No body is sent.
   */
  async reloadMessage(
    conversationId: string,
    userMessageId: string,
    requestKey: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatAdmissionReceipt> {
    const response = await this.#fetch(
      this.#url(`/chat/threads/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(userMessageId)}/reload`),
      {
        method: 'POST',
        headers: await this.#headers({ 'Idempotency-Key': requestKey }),
        signal: options.signal,
      },
    );
    if (!response.ok) throw await this.#failure(response);
    return parseAdmissionReceipt(await response.json());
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

  async stopReply(replyId: string, options: { readonly signal?: AbortSignal } = {}): Promise<ChatStopReceipt> {
    const response = await this.#fetch(this.#url(`/chat/replies/${encodeURIComponent(replyId)}/stop`), {
      method: 'POST',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const receipt = parseStopReceipt(await response.json());
    if (receipt === null) throw new Error('The stop response is not a stop receipt');
    return receipt;
  }

  /**
   * Reads one ephemeral `GET /chat/replies/{replyId}/stream` response until
   * the server's `done` event (sent only after the terminal visible pointer
   * commit) or the stream ends. Reconnect with a fresh GET after reloading
   * accepted history; the stream carries no replay identity.
   */
  async streamReply(
    replyId: string,
    options: {
      readonly signal?: AbortSignal;
    } & ChatStreamHandlers,
  ): Promise<ChatStreamOutcome> {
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
      let done = false;
      const reservedProposalCallIds = new Set<string>();
      await consumeEventStream<unknown>(
        response,
        controller,
        () => undefined,
        {
          onNamedEvent: (event, data) => {
            if (!isRecord(data)) return;
            if (event === 'snapshot') {
              const view = parseReplyView(data);
              if (view !== null) options.onSnapshot(view);
            } else if (event === 'status') {
              const replyIdValue = nonEmptyString(data.reply_id);
              const status = nonEmptyString(data.status);
              if (replyIdValue !== null && status !== null) {
                options.onStatus({
                  reply_id: replyIdValue,
                  status,
                  terminal: data.terminal === true,
                });
              }
            } else if (event === 'delta') {
              if (typeof data.text === 'string' && typeof data.reply_id === 'string') {
                options.onDelta({ reply_id: data.reply_id, text: data.text });
              }
            } else if (event === 'tool') {
              if (typeof data.tool_call_id === 'string' && typeof data.name === 'string'
                && (data.phase === 'start' || data.phase === 'end')) {
                if (isReservedProposalToolName(data.name)) {
                  reservedProposalCallIds.add(data.tool_call_id);
                  return;
                }
                if (reservedProposalCallIds.has(data.tool_call_id)) return;
                const images = data.phase === 'end' && data.ok === true
                  && data.name === 'show_wardrobe_images' && data.images !== undefined
                  ? parseImageActivityImages(data.images)
                  : null;
                const isTaskStart = data.phase === 'start' && data.name === 'task';
                const subagentType = isTaskStart ? taskSubagentType(data.subagent_type) : null;
                const boundedTitle = (value: unknown): string | null => (
                  isTaskStart ? taskDescription(value) : null
                );
                const title = boundedTitle(data.title);
                const description = boundedTitle(data.description);
                options.onTool({
                  reply_id: typeof data.reply_id === 'string' ? data.reply_id : '',
                  phase: data.phase,
                  tool_call_id: data.tool_call_id,
                  name: data.name,
                  ok: typeof data.ok === 'boolean' ? data.ok : null,
                  ...(images === null ? {} : { images }),
                  ...(subagentType === null ? {} : { subagent_type: subagentType }),
                  ...(title === null ? {} : { title }),
                  ...(description === null ? {} : { description }),
                });
              }
            } else if (event === 'task_activity') {
              const taskActivity = parseTaskActivityStreamEvent(data);
              if (taskActivity !== null) options.onTaskActivity?.(taskActivity);
            } else if (event === 'done') {
              if (typeof data.reply_id === 'string' && typeof data.conversation_id === 'string'
                && typeof data.status === 'string' && typeof data.view_checkpoint_id === 'string') {
                done = true;
                options.onDone({
                  reply_id: data.reply_id,
                  conversation_id: data.conversation_id,
                  status: data.status,
                  terminal: true,
                  view_checkpoint_id: data.view_checkpoint_id,
                });
              }
            }
          },
          isTerminal: () => done,
          idleTimeoutMs: 35_000,
        },
      );
      return done ? 'done' : 'ended';
    } finally {
      options.signal?.removeEventListener('abort', abort);
      if (!controller.signal.aborted) controller.abort();
    }
  }
}
