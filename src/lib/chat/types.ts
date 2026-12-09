import type { UIMessageChunk } from 'ai';

// The chat wire vocabulary, as data.
//
// The producer (`AnyWear-Agent`'s chat bridge) owns this vocabulary: it writes
// one `ai@6` `UIMessageChunk` JSON object per persisted event, and that object is
// replayed verbatim. This list is a copy, so it exists for one reason only: the
// runtime guard below has no access to a TypeScript type at runtime, and a
// generic `data-*` member would accept any `data-` prefix. The copy is pinned to
// the producer's `WIRE_EVENT_KINDS` by `fold.test.ts`, which validates every
// frame against the package's own `uiMessageChunkSchema`.
//
// Two notes the list cannot carry:
//
//   * `data-outfit` is reserved vocabulary. No merged revision emits it, and no
//     surface may depend on it (§3.3), so the fold acknowledges it and renders
//     nothing.
//   * `data-heartbeat` is deliberately absent. The bridge's 15-second keepalive
//     is framed as `event: heartbeat`, and the reader drops those frames at the
//     `event:` level, so a heartbeat is never a chunk kind and never advances a
//     cursor. A `heartbeat` key stays in `ChatDataTypes` because the chunk schema
//     the package publishes requires the payload to validate; it is not a kind
//     this surface handles.

export const WIRE_EVENT_KINDS = [
  'start',
  'start-step',
  'text-start',
  'text-delta',
  'text-end',
  'reasoning-start',
  'reasoning-delta',
  'reasoning-end',
  'tool-input-start',
  'tool-input-delta',
  'tool-input-available',
  'tool-input-error',
  'tool-approval-request',
  'tool-output-available',
  'tool-output-error',
  'tool-output-denied',
  'data-subagent',
  'data-outfit',
  'data-grant-required',
  'finish-step',
  'finish',
  'error',
] as const;

export type WireEventKind = (typeof WIRE_EVENT_KINDS)[number];

/** The run status a `finish` chunk's metadata may carry. */
export type ChatFinishStatus =
  | 'waiting_approval'
  | 'awaiting_grant'
  | 'succeeded'
  | 'succeeded_with_tool_errors'
  | 'failed';

/**
 * The `start` and `finish` metadata. `runId` equals the message id: the bridge
 * passes the run's own uuid as both, so a replayed `start` names the run the
 * replay belongs to.
 */
export interface ChatMessageMetadata {
  runId?: string;
  conversationId?: string;
  attempt?: number;
  status?: ChatFinishStatus;
}

/**
 * The four `data-*` kinds this surface expects. Four keys, so the generic
 * `data-*` union member collapses to exactly four concrete kinds instead of
 * `data-${string}`.
 *
 * A type alias rather than an interface on purpose: only an alias gets the
 * implicit index signature that satisfies the `Record<string, unknown>`
 * constraint on `UIDataTypes`. `outfit` carries an opaque record because no
 * surface reads it.
 */
export type ChatDataTypes = {
  subagent: {
    specialist: string;
    namespace: string;
    state: 'started' | 'completed' | 'failed' | 'interrupted';
  };
  outfit: Record<string, unknown>;
  'grant-required': { reason: string; tool?: string };
  heartbeat: Record<string, never>;
};

/** One `ai@6` UI-message chunk, with this feature's metadata and data kinds. */
export type ChatChunk = UIMessageChunk<ChatMessageMetadata, ChatDataTypes>;

/**
 * The chunks this Client reads. `Extract` distributes over the union, so the
 * result is exactly the 22 members whose `type` is one of `WIRE_EVENT_KINDS`;
 * `data-heartbeat` is excluded because it is not a kind here.
 *
 * The fold's exhaustive `switch` over `WireChunk['type']` keeps this exact: a
 * missing kind fails the type check at its `case`, an extra one fails at the
 * `never` default.
 */
export type WireChunk = Extract<ChatChunk, { type: WireEventKind }>;

/**
 * Whether a decoded frame payload names one of the 22 wire kinds.
 *
 * Deliberately shallow: a chunk whose `type` is known but whose fields are
 * missing is still a wire chunk, and the fold handles the missing fields without
 * throwing. Only the discriminator is claimed here.
 */
export function isWireChunk(value: unknown): value is WireChunk {
  if (typeof value !== 'object' || value === null) return false;
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string' && (WIRE_EVENT_KINDS as readonly string[]).includes(type);
}

/** Whether a value is one of the five `finish` statuses. */
export function isChatFinishStatus(value: unknown): value is ChatFinishStatus {
  return value === 'waiting_approval'
    || value === 'awaiting_grant'
    || value === 'succeeded'
    || value === 'succeeded_with_tool_errors'
    || value === 'failed';
}
