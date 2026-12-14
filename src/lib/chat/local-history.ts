import type { Interrupt } from '@ag-ui/client';

// Client-side assembly of the official local history (D22).
//
// The Agent publishes protocol-faithful journal rows and parked snapshots; it
// never writes assistant-ui metadata. This module adds the one UI metadata the
// official runtime reads — `metadata.custom.agui.interrupts` — to a *copy* of
// the local history records, and only when the authoritative run state and the
// pending-only approvals read still name that gate. Nothing here is persisted
// or sent back to the Agent.

/** The approvals read's shape, narrowed to the fields this module filters on. */
export interface PendingApprovalLike {
  readonly id: string;
}

export interface AuthoritativeHistoryState {
  /** The run row's status from the events read (`waiting_approval` parks a gate). */
  readonly status: string;
  /** The interrupts named by the journal's parked `RUN_FINISHED`, verbatim. */
  readonly interrupts: readonly Interrupt[];
  /** `GET /chat/approvals`, pending-only. */
  readonly approvals: readonly PendingApprovalLike[];
  /** Injectable clock for the expiry filter. */
  readonly now?: number;
}

/** The official AG-UI tool-approval gate reason. */
export const TOOL_APPROVAL_REASON = 'tool_call';
/** The credential grant park reason; app-owned and never a ToolFallback gate. */
export const AUTHORIZATION_REASON = 'anywear:authorization_required';

type MessageRecord = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function isExpired(interrupt: Interrupt, now: number): boolean {
  if (typeof interrupt.expiresAt !== 'string' || interrupt.expiresAt === '') return false;
  const at = Date.parse(interrupt.expiresAt);
  return Number.isFinite(at) && at <= now;
}

function isToolApprovalGate(interrupt: Interrupt): boolean {
  return interrupt.reason === TOOL_APPROVAL_REASON
    && textOf(interrupt.id) !== null
    && textOf(interrupt.toolCallId) !== null;
}

/** The raw message records this module can annotate (assistant wire records). */
function isAssistantRecord(value: unknown): value is MessageRecord {
  return isRecord(value) && value.role === 'assistant';
}

/** The wire tool-call ids one assistant record renders. */
function toolCallIdsOf(message: MessageRecord): readonly string[] {
  if (!Array.isArray(message.toolCalls)) return [];
  const ids: string[] = [];
  for (const call of message.toolCalls) {
    if (!isRecord(call)) continue;
    const id = textOf(call.id);
    if (id !== null) ids.push(id);
  }
  return ids;
}

function withInterrupts(message: MessageRecord, interrupts: readonly Interrupt[]): MessageRecord {
  const metadata = isRecord(message.metadata) ? message.metadata : {};
  const custom = isRecord(metadata.custom) ? metadata.custom : {};
  const agui = isRecord(custom.agui) ? custom.agui : {};
  return {
    ...message,
    metadata: {
      ...metadata,
      custom: {
        ...custom,
        agui: {
          ...agui,
          interrupts: [...interrupts],
        },
      },
    },
  };
}

/**
 * Returns the history records with the official interrupt metadata attached
 * where the authoritative state still asks a question.
 *
 *   * `waiting_approval` — every still-pending, unexpired `tool_call` gate is
 *     attached to the assistant record that renders its `toolCallId` (the
 *     official seam projects the approval on that part). If any gate cannot be
 *     bound to a rendered call, the whole batch stays unprojected: the official
 *     seam refuses a partial batch, so showing some gates would be a lie.
 *   * `awaiting_grant` — the credential park is not a `ToolFallback` gate; its
 *     interrupts ride the trailing assistant record so the official runtime
 *     exposes them to the app's Continue action and blocks a new send.
 *   * any other status — no interrupt metadata: the run is not parked.
 *
 * The input records are never mutated.
 */
export function withAuthoritativeInterrupts(
  messages: readonly unknown[],
  state: AuthoritativeHistoryState,
): readonly unknown[] {  const now = state.now ?? Date.now();

  if (state.status === 'awaiting_grant') {
    const grants = state.interrupts.filter((interrupt) => (
      interrupt.reason === AUTHORIZATION_REASON && !isExpired(interrupt, now)
    ));
    if (grants.length === 0) return messages;
    let trailing = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (isAssistantRecord(messages[index])) {
        trailing = index;
        break;
      }
    }
    if (trailing < 0) return messages;
    return messages.map((message, index) => (
      index === trailing ? withInterrupts(message as MessageRecord, grants) : message
    ));
  }

  if (state.status !== 'waiting_approval') return messages;

  const pendingIds = new Set(state.approvals.map((approval) => approval.id));
  // A mixed batch is not answerable through the official seam. Fail closed
  // instead of inventing a partial path for it.
  if (state.interrupts.some((interrupt) => interrupt.reason !== TOOL_APPROVAL_REASON)) return messages;
  const gates = state.interrupts.filter((interrupt) => (
    isToolApprovalGate(interrupt)
    && pendingIds.has(interrupt.id)
    && !isExpired(interrupt, now)
  ));
  if (gates.length === 0) return messages;

  const owners = new Map<number, Interrupt[]>();
  for (const gate of gates) {
    const owner = messages.findIndex((message) => (
      isAssistantRecord(message) && toolCallIdsOf(message).includes(gate.toolCallId as string)
    ));
    if (owner < 0) return messages;
    const list = owners.get(owner) ?? [];
    list.push(gate);
    owners.set(owner, list);
  }

  return messages.map((message, index) => {
    const list = owners.get(index);
    return list === undefined ? message : withInterrupts(message as MessageRecord, list);
  });
}

interface ConvertedMessageLike {
  readonly role?: string;
  readonly status?: { readonly type?: string; readonly reason?: string };
  readonly metadata?: { readonly custom?: unknown };
}

/**
 * Removes the official "approval" affordance from unresolved tool calls that
 * are *not* backed by an authoritative pending gate.
 *
 * `fromAgUiMessages` turns any unresolved tool call into a
 * `requires-action / tool-calls` message. The official `ToolFallback` then
 * offers its local Allow/Deny controls (which would `addResult` locally) even
 * though no interrupt metadata was attached. That is only correct while the
 * Client has just attached an authoritative interrupt batch: otherwise the
 * gate is already decided, expired or gone, and the local history must not
 * offer an answer the Agent would refuse. Those unattached action states are
 * settled to `complete` before the official runtime consumes the history.
 *
 * The converted records are never mutated; a copied message is returned only
 * when its status changes.
 */
export function settleUnattachedActionState<T extends ConvertedMessageLike>(messages: readonly T[]): T[] {
  return messages.map((message) => {
    if (message.role !== 'assistant') return message;
    if (message.status?.type !== 'requires-action') return message;
    const metadata = isRecord(message.metadata) ? message.metadata : undefined;
    const custom = metadata !== undefined && isRecord(metadata.custom) ? metadata.custom : undefined;
    const agui = custom !== undefined && isRecord(custom.agui) ? custom.agui : undefined;
    if (agui !== undefined && Array.isArray(agui.interrupts) && agui.interrupts.length > 0) return message;
    return { ...message, status: { type: 'complete', reason: 'unknown' } } as T;
  });
}
