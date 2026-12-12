import type { Interrupt, ResumeEntry } from '@ag-ui/client';

// The one application-owned interrupt helper (ADR-0045 §10 mitigation 2).
//
// `@assistant-ui/react-ag-ui@0.1.15` is a `0.1.x` line that marks its thread and
// interrupt APIs experimental, so every read of an interrupt, every `resume[]`
// entry this surface assembles, and every decision it submits goes through this
// module. If the adapter moves, one file moves with it.
//
// What an interrupt is comes from the protocol, not from here: `@ag-ui/client`'s
// `Interrupt` is `@ag-ui/core`'s published type. The two reason strings are this
// application's own open-vocabulary values, which the agent's encoder writes
// (`AnyWear-Agent` `src/agui/events.ts`):
//
//   * `anywear:approval_required`     — an unsafe tool call waits for a person;
//   * `anywear:authorization_required` — the run needs a fresh bearer token.
//
// The submission rule is the protocol's: a resume answers **every** open
// interrupt of the run's latest `RUN_FINISHED`, on a new protocol run under the
// same `threadId`. Naming only some of them is refused by the agent
// (`interrupt_not_covered`), so `resumeEntries` refuses to build a partial list.

/** The reason an approval park carries on the wire. */
export const APPROVAL_INTERRUPT_REASON = 'anywear:approval_required';

/** The reason a credential park carries on the wire. */
export const AUTHORIZATION_INTERRUPT_REASON = 'anywear:authorization_required';

/** The two decisions an approval card offers. */
export type InterruptDecision = 'approve' | 'deny';

/** The settled sentence a decided card shows, keyed by the recorded outcome. */
export type ApprovalOutcome = 'approved' | 'rejected' | 'expired' | 'already_decided' | 'not_found';

/** One open interrupt, flattened to the fields this surface renders and answers. */
export interface OpenInterrupt {
  /** The public interrupt id, which is the durable `chat.approvals.id`. */
  readonly id: string;
  /** `anywear:approval_required`, `anywear:authorization_required`, or another producer value. */
  readonly reason: string;
  /** The producer's own sentence about what is waiting. */
  readonly message: string;
  /** The tool call the park belongs to, when it named one. */
  readonly toolCallId: string | null;
  /** When the interrupt stops being answerable, ISO-8601, when it stated one. */
  readonly expiresAt: string | null;
  /** The schema a `resolved` answer's `payload` must satisfy. */
  readonly responseSchema: Record<string, unknown> | null;
  /** The specialist child run the interrupt belongs to, when it named one. */
  readonly subagentRunId: string | null;
}

/** Raised when a resume would leave an open interrupt unanswered. */
export class UncoveredInterruptError extends Error {
  readonly uncovered: readonly string[];

  constructor(uncovered: readonly string[]) {
    super(`A resume must answer every open interrupt; ${uncovered.length} were left unanswered`);
    this.name = 'UncoveredInterruptError';
    this.uncovered = uncovered;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Flattens one protocol interrupt into the shape the card renders. */
export function openInterrupt(interrupt: Interrupt): OpenInterrupt {
  return {
    id: interrupt.id,
    reason: textOf(interrupt.reason) ?? '',
    message: textOf(interrupt.message) ?? '',
    toolCallId: textOf(interrupt.toolCallId),
    expiresAt: textOf(interrupt.expiresAt),
    responseSchema: isRecord(interrupt.responseSchema) ? interrupt.responseSchema : null,
    subagentRunId: textOf(interrupt.subagentRunId),
  };
}

/** Flattens a list, dropping entries without an id. */
export function openInterrupts(interrupts: readonly Interrupt[] | undefined): readonly OpenInterrupt[] {
  if (interrupts === undefined || interrupts.length === 0) return [];
  const open: OpenInterrupt[] = [];
  const seen = new Set<string>();
  for (const interrupt of interrupts) {
    if (!isRecord(interrupt) || typeof interrupt.id !== 'string' || interrupt.id === '') continue;
    // A repeated interrupt for the same id renders no second card.
    if (seen.has(interrupt.id)) continue;
    seen.add(interrupt.id);
    open.push(openInterrupt(interrupt));
  }
  return open;
}

/** Whether the interrupt parks on a tool approval. */
export function isApprovalInterrupt(interrupt: OpenInterrupt): boolean {
  return interrupt.reason === APPROVAL_INTERRUPT_REASON;
}

/** Whether the interrupt parks on a fresh bearer token. */
export function isAuthorizationInterrupt(interrupt: OpenInterrupt): boolean {
  return interrupt.reason === AUTHORIZATION_INTERRUPT_REASON;
}

/** Whether the interrupt has an `expiresAt` that is already in the past. */
export function isExpired(interrupt: OpenInterrupt, now: number = Date.now()): boolean {
  if (interrupt.expiresAt === null) return false;
  const at = Date.parse(interrupt.expiresAt);
  return Number.isFinite(at) && at <= now;
}

/**
 * The `resume[]` entry one decision becomes.
 *
 * A denial rides `cancelled`, which the agent records as a rejection; an
 * approval rides `resolved` with the answer its `responseSchema` publishes. A
 * credential park is answered with an empty object: the resume exists so the
 * fresh token is presented through the one ingress, and nothing is decided in
 * `chat.approvals`.
 */
export function resumeEntryFor(interrupt: OpenInterrupt, decision: InterruptDecision): ResumeEntry {
  if (isAuthorizationInterrupt(interrupt)) {
    return { interruptId: interrupt.id, status: 'resolved', payload: {} };
  }
  if (decision === 'deny') return { interruptId: interrupt.id, status: 'cancelled' };
  return { interruptId: interrupt.id, status: 'resolved', payload: { decision: 'approve' } };
}

/** The ids the caller's decisions leave unanswered. */
export function uncoveredInterrupts(
  open: readonly OpenInterrupt[],
  decisions: ReadonlyMap<string, InterruptDecision>,
): readonly string[] {
  return open.filter((interrupt) => !decisions.has(interrupt.id)).map((interrupt) => interrupt.id);
}

/**
 * The covered `resume[]` for one decision set.
 *
 * Throws `UncoveredInterruptError` rather than sending a partial list: the
 * protocol and the agent both require every open interrupt to be addressed, and
 * a partial resume would be refused with no effect anyway.
 */
export function resumeEntries(
  open: readonly OpenInterrupt[],
  decisions: ReadonlyMap<string, InterruptDecision>,
): readonly ResumeEntry[] {
  const uncovered = uncoveredInterrupts(open, decisions);
  if (uncovered.length > 0) throw new UncoveredInterruptError(uncovered);
  return open.map((interrupt) => resumeEntryFor(interrupt, decisions.get(interrupt.id) ?? 'deny'));
}

/** The settled sentence one decision records before the answer is handled. */
export function outcomeForDecision(decision: InterruptDecision): ApprovalOutcome {
  return decision === 'approve' ? 'approved' : 'rejected';
}

/**
 * The recorded outcome a refused resume settles into.
 *
 * A resume can be refused because the approval expired, because the same
 * decision was already applied, or because the row is gone. The card never
 * offers the action again: it states the one sentence the refusal proved.
 */
export function outcomeForRefusal(error: unknown): ApprovalOutcome {
  const message = error instanceof Error ? error.message : String(error);
  if (/expired|expiry/i.test(message)) return 'expired';
  if (/already|decided|no longer/i.test(message)) return 'already_decided';
  if (/not.?found|unknown interrupt/i.test(message)) return 'not_found';
  return 'already_decided';
}

/** One tool-call part, structurally: the fields a card needs to name an input or a result. */
export interface ToolCallPartLike {
  readonly type: string;
  readonly toolCallId?: unknown;
  readonly args?: unknown;
  readonly argsText?: unknown;
  readonly result?: unknown;
}

/** One message, structurally: only `content` is read. */
export interface MessageLike {
  readonly content?: unknown;
}

/**
 * The input the stream delivered for one tool call, found among the thread's
 * messages.
 *
 * The AG-UI interrupt names the tool call but carries no input, so a card names
 * the tool from the interrupt and the input from the part the run already
 * streamed. `found` says whether a part existed at all, so the card can state
 * "The input is unavailable." instead of an empty block.
 */
export function toolInputFor(
  messages: readonly MessageLike[],
  toolCallId: string | null,
): { readonly found: boolean; readonly input: unknown } {
  const part = toolPartFor(messages, toolCallId);
  if (part === null) return { found: false, input: undefined };
  return { found: true, input: part.args !== undefined ? part.args : part.argsText };
}

/** The result the run delivered for one tool call, or `undefined`. */
export function toolResultFor(
  messages: readonly MessageLike[],
  toolCallId: string | null,
): { readonly found: boolean; readonly result: unknown } {
  const part = toolPartFor(messages, toolCallId);
  if (part === null || !('result' in part)) return { found: false, result: undefined };
  return { found: true, result: part.result };
}

/** One tool-call part, found by its call id. */
function toolPartFor(
  messages: readonly MessageLike[],
  toolCallId: string | null,
): ToolCallPartLike | null {
  if (toolCallId === null) return null;
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content as readonly ToolCallPartLike[]) {
      if (!isRecord(part) || part.type !== 'tool-call' || part.toolCallId !== toolCallId) continue;
      return part;
    }
  }
  return null;
}

/**
 * Whether one tool result is this application's denial marker.
 *
 * A denied approval does not fail the tool: `AnyWear-Agent`'s bridge emits the
 * ordinary `TOOL_CALL_RESULT` whose content is the JSON `{"denied":true}`
 * (`grep tool-denied` in its `src/http/agui-bridge.ts`). The Client has to read
 * that marker, because the wire carries no other "the person said no" signal —
 * which is also why a card settles from it rather than from a status code.
 */
export function isDeniedResult(result: unknown): boolean {
  const value = isRecord(result) && 'content' in result ? result.content : result;
  if (isRecord(value) && value.denied === true) return true;
  if (typeof value !== 'string') return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) && parsed.denied === true;
  } catch {
    return false;
  }
}

/**
 * The settled sentence a replayed tool part already proves, if any.
 *
 * This is the fallback §4.2 gives the card: a rebuilt card settles itself when
 * the part carries an outcome. A denial renders `Rejected`; any other final
 * result means the call ran, so the pending question is gone.
 */
export function settledFromReplay(
  messages: readonly MessageLike[],
  toolCallId: string | null,
): ApprovalOutcome | null {
  const { found, result } = toolResultFor(messages, toolCallId);
  if (!found) return null;
  return isDeniedResult(result) ? 'rejected' : 'already_decided';
}
