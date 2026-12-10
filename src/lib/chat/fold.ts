import {
  isChatFinishStatus,
  isWireChunk,
  type ChatFinishStatus,
  type ChatMessageMetadata,
  type WireChunk,
  type WireEventKind,
} from './types';
import type { SseFrame } from './sse';
import type { ApprovalOutcome } from '../chat-approvals';

// The chunk fold: the stream's parts, in the order they arrived, plus the replay
// cursor that makes a replayed stream idempotent.
//
// Three rules hold the whole module:
//
//   * the cursor is a frame's `id:` and nothing else — a gap (3 → 7) is normal
//     because `seq` is a database sequence and the replay skips audit events;
//   * a frame at or below the cursor changes nothing at all;
//   * every branch is total. A chunk missing a field, a delta for a part that
//     never opened, a tool output before its input: each degrades the answer
//     visibly and none of them throws.

/** How many consecutive malformed frames turn the answer into a reconnect. */
export const MALFORMED_FRAME_LIMIT = 3;

export interface ChatTextPart {
  kind: 'text';
  id: string;
  text: string;
  open: boolean;
}

export interface ChatReasoningPart {
  kind: 'reasoning';
  id: string;
  text: string;
  open: boolean;
}

/**
 * One tool call. A tool part owns at most one approval: the card is keyed by
 * `approvalId`, and a replayed `tool-approval-request` must not paint a second
 * one.
 */
export interface ChatToolPart {
  kind: 'tool';
  toolCallId: string;
  toolName: string;
  inputText: string;
  input: unknown;
  /** The stream delivered `tool-input-available`. */
  inputAvailable: boolean;
  /** The stream never delivered the input; the card says so instead of guessing. */
  inputUnavailable: boolean;
  /** A `tool-input-error` message, when the arguments failed to parse. */
  inputErrorText: string | null;
  approvalId: string | null;
  output: unknown;
  outputSeen: boolean;
  preliminary: boolean;
  errorText: string | null;
  denied: boolean;
  /**
   * A tool that carried an approval request and then failed may have executed
   * its effect. The card says "check before acting", never "did not run".
   */
  outcomeUnknown: boolean;
  /** The specialist whose child run was active when this part opened. */
  specialist: string | null;
  namespace: string | null;
  open: boolean;
}

export interface ChatSubagentPart {
  kind: 'subagent';
  namespace: string;
  specialist: string;
  state: 'started' | 'completed' | 'failed' | 'interrupted';
}

export interface ChatGrantPart {
  kind: 'grant-required';
  reason: string;
  tool: string | null;
}

export type ChatPart =
  | ChatTextPart
  | ChatReasoningPart
  | ChatToolPart
  | ChatSubagentPart
  | ChatGrantPart;

/** The parts and pointers a surface renders. */
export interface ChatFoldSnapshot {
  readonly messageId: string | null;
  readonly metadata: ChatMessageMetadata | null;
  readonly parts: readonly ChatPart[];
  readonly degraded: boolean;
  readonly partial: boolean;
  readonly finishStatus: ChatFinishStatus | null;
  readonly errorText: string | null;
  readonly stepOpen: boolean;
  readonly lastAppliedSeq: number;
  readonly pendingApprovalIds: readonly string[];
}

/** Why a frame changed nothing. */
export type FoldDropReason = 'stale' | 'missing-id' | 'unknown-type' | 'malformed' | 'heartbeat';

export type FoldOutcome =
  | { readonly applied: true; readonly type: WireEventKind; readonly seq: number }
  | { readonly applied: false; readonly reason: FoldDropReason };

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The decision a tool part already carries, or null while the tool has produced
 * nothing.
 *
 * A part that saw an approval request and then its output or its error has moved
 * past the decision, so no new decision belongs on it; a denial is the decision.
 * This is the same condition `snapshot().pendingApprovalIds` filters with, so a
 * rebuilt card and the pending pointer cannot disagree.
 */
export function approvalSettledFrom(part: ChatToolPart): ApprovalOutcome | null {
  if (part.approvalId === null) return null;
  if (part.denied) return 'rejected';
  if (part.outputSeen || part.errorText !== null) return 'already_decided';
  return null;
}

/** The chunk's own fields, read without trusting the compile-time shape. */
function fieldsOf(chunk: WireChunk): Record<string, unknown> {
  return chunk as unknown as Record<string, unknown>;
}

/** The four `data-subagent` states, or null when the payload is not one of them. */
function subagentStateOf(value: unknown): ChatSubagentPart['state'] | null {
  return value === 'started' || value === 'completed' || value === 'failed' || value === 'interrupted'
    ? value
    : null;
}

function normalizeMetadata(record: Record<string, unknown>): ChatMessageMetadata {
  const metadata: ChatMessageMetadata = {};
  const runId = textOf(record.runId);
  const conversationId = textOf(record.conversationId);
  if (runId !== null) metadata.runId = runId;
  if (conversationId !== null) metadata.conversationId = conversationId;
  if (typeof record.attempt === 'number' && Number.isFinite(record.attempt)) {
    metadata.attempt = record.attempt;
  }
  if (isChatFinishStatus(record.status)) metadata.status = record.status;
  return metadata;
}

/**
 * The fold. A new instance is a cold answer: no message, cursor at zero.
 */
export class ChatFold {
  #parts: ChatPart[] = [];
  #messageId: string | null = null;
  #metadata: ChatMessageMetadata | null = null;
  #cursor = 0;
  #stepOpen = false;
  #degraded = false;
  #partial = false;
  #finishStatus: ChatFinishStatus | null = null;
  #errorText: string | null = null;
  #malformedStreak = 0;
  #shouldReconnect = false;
  #texts = new Map<string, ChatTextPart>();
  #reasonings = new Map<string, ChatReasoningPart>();
  #tools = new Map<string, ChatToolPart>();
  #subagents = new Map<string, ChatSubagentPart>();
  #activeSpecialist: { specialist: string; namespace: string } | null = null;

  /** The highest frame `id:` applied. Never a count. */
  get lastAppliedSeq(): number {
    return this.#cursor;
  }

  /** Whether the fold holds an answer to render. */
  get hasMessage(): boolean {
    return this.#messageId !== null || this.#parts.length > 0;
  }

  /** Whether the answer carries a gap the surface must admit. */
  get degraded(): boolean {
    return this.#degraded;
  }

  /** Whether the stream should be re-read rather than trusted. */
  get shouldReconnect(): boolean {
    return this.#shouldReconnect;
  }

  /**
   * Clears the malformed-frame signal after a chunk parsed and applied, so a
   * later storm can arm the reconnect again. The streak resets itself on the
   * same event; this clears the sticky part.
   */
  clearReconnectSignal(): void {
    this.#shouldReconnect = false;
  }

  /**
   * Empties the fold and resets the cursor to zero, for a rebuild that starts
   * from the run's own replay. The cursor and the parts are cleared together:
   * a cursor without its parts has nothing to append to.
   */
  resetForRebuild(): void {
    this.#parts = [];
    this.#messageId = null;
    this.#metadata = null;
    this.#cursor = 0;
    this.#stepOpen = false;
    this.#degraded = false;
    this.#partial = false;
    this.#finishStatus = null;
    this.#errorText = null;
    this.#malformedStreak = 0;
    this.#shouldReconnect = false;
    this.#texts.clear();
    this.#reasonings.clear();
    this.#tools.clear();
    this.#subagents.clear();
    this.#activeSpecialist = null;
  }

  /** The renderable state, as a fresh object so a React consumer re-renders. */
  snapshot(): ChatFoldSnapshot {
    return {
      messageId: this.#messageId,
      metadata: this.#metadata === null ? null : { ...this.#metadata },
      parts: [...this.#parts],
      degraded: this.#degraded,
      partial: this.#partial,
      finishStatus: this.#finishStatus,
      errorText: this.#errorText,
      stepOpen: this.#stepOpen,
      lastAppliedSeq: this.#cursor,
      pendingApprovalIds: this.#parts
        .filter((part): part is ChatToolPart => part.kind === 'tool')
        .filter((part) => part.approvalId !== null && approvalSettledFrom(part) === null)
        .map((part) => part.approvalId as string),
    };
  }

  /**
   * Applies one frame.
   *
   * Order matters: the missing id is checked before the cursor (a frame with no
   * id names no sequence), the cursor before the payload (a stale frame is
   * dropped without parsing, so a replayed malformed byte cannot count against
   * the answer), and the payload before the cursor advances.
   */
  apply(frame: SseFrame): FoldOutcome {
    if (frame.event === 'heartbeat') return { applied: false, reason: 'heartbeat' };

    const seq = frame.id;
    if (seq === undefined) {
      this.#degraded = true;
      return { applied: false, reason: 'missing-id' };
    }
    if (seq <= this.#cursor) return { applied: false, reason: 'stale' };

    let parsed: unknown;
    try {
      parsed = JSON.parse(frame.data);
    } catch {
      this.#malformedStreak += 1;
      if (this.#malformedStreak >= MALFORMED_FRAME_LIMIT) this.#shouldReconnect = true;
      return { applied: false, reason: 'malformed' };
    }

    if (!isWireChunk(parsed)) {
      // The frame named a sequence, so the replay can move past it; the part it
      // would have added is lost, and the surface says so.
      this.#cursor = seq;
      this.#degraded = true;
      return { applied: false, reason: 'unknown-type' };
    }

    this.#malformedStreak = 0;
    this.#cursor = seq;
    this.#applyChunk(parsed);
    return { applied: true, type: parsed.type, seq };
  }

  /**
   * Every wire kind has a home here. The `never` default is the contract: a kind
   * added to `WireChunk` fails the type check at this switch until it is
   * handled, and a kind removed from it fails at its own `case`.
   */
  #applyChunk(chunk: WireChunk): void {
    switch (chunk.type) {
      case 'start':
        this.#applyStart(fieldsOf(chunk));
        return;
      case 'start-step':
        this.#stepOpen = true;
        return;
      case 'finish-step':
        this.#stepOpen = false;
        return;
      case 'text-start':
      case 'text-delta':
      case 'text-end':
        this.#applyTextChunk(chunk);
        return;
      case 'reasoning-start':
      case 'reasoning-delta':
      case 'reasoning-end':
        this.#applyReasoningChunk(chunk);
        return;
      case 'tool-input-start':
        this.#applyToolInputStart(fieldsOf(chunk));
        return;
      case 'tool-input-delta':
        this.#applyToolInputDelta(fieldsOf(chunk));
        return;
      case 'tool-input-available':
        this.#applyToolInputAvailable(fieldsOf(chunk));
        return;
      case 'tool-input-error':
        this.#applyToolInputError(fieldsOf(chunk));
        return;
      case 'tool-approval-request':
        this.#applyApprovalRequest(fieldsOf(chunk));
        return;
      case 'tool-output-available':
        this.#applyToolOutputAvailable(fieldsOf(chunk));
        return;
      case 'tool-output-error':
        this.#applyToolOutputError(fieldsOf(chunk));
        return;
      case 'tool-output-denied':
        this.#applyToolOutputDenied(fieldsOf(chunk));
        return;
      case 'data-subagent':
        this.#applySubagent(fieldsOf(chunk));
        return;
      case 'data-grant-required':
        this.#applyGrantRequired(fieldsOf(chunk));
        return;
      case 'data-outfit':
        // Reserved vocabulary: acknowledged, and deliberately nothing else. No
        // surface depends on it, so it creates no part.
        return;
      case 'finish':
        this.#applyFinish(fieldsOf(chunk));
        return;
      case 'error':
        this.#applyError(fieldsOf(chunk));
        return;
      default: {
        const exhaustive: never = chunk;
        throw new Error(`Unhandled chat chunk: ${JSON.stringify(exhaustive)}`);
      }
    }
  }

  /** Clears the parts of a replay that names a different message. */
  #resetParts(): void {
    this.#parts = [];
    this.#texts.clear();
    this.#reasonings.clear();
    this.#tools.clear();
    this.#subagents.clear();
    this.#activeSpecialist = null;
    this.#stepOpen = false;
    this.#finishStatus = null;
    this.#errorText = null;
    this.#partial = false;
  }

  #applyStart(source: Record<string, unknown>): void {
    const messageId = textOf(source.messageId);
    if (messageId !== null) {
      if (this.#messageId !== null && this.#messageId !== messageId) this.#resetParts();
      this.#messageId = messageId;
    }
    const metadata = isRecord(source.messageMetadata) ? normalizeMetadata(source.messageMetadata) : null;
    if (metadata !== null) this.#metadata = { ...(this.#metadata ?? {}), ...metadata };
  }

  #applyTextChunk(
    chunk: Extract<WireChunk, { type: 'text-start' | 'text-delta' | 'text-end' }>,
  ): void {
    const source = fieldsOf(chunk);
    const id = textOf(source.id);
    if (id === null) {
      this.#degraded = true;
      return;
    }
    if (chunk.type === 'text-start') {
      this.#openText(id);
      return;
    }
    if (chunk.type === 'text-end') {
      const part = this.#texts.get(id);
      if (part !== undefined) part.open = false;
      return;
    }
    this.#appendText(id, textOf(source.delta) ?? '');
  }

  #applyReasoningChunk(
    chunk: Extract<WireChunk, { type: 'reasoning-start' | 'reasoning-delta' | 'reasoning-end' }>,
  ): void {
    const source = fieldsOf(chunk);
    const id = textOf(source.id);
    if (id === null) {
      this.#degraded = true;
      return;
    }
    if (chunk.type === 'reasoning-start') {
      this.#openReasoning(id);
      return;
    }
    if (chunk.type === 'reasoning-end') {
      const part = this.#reasonings.get(id);
      if (part !== undefined) part.open = false;
      return;
    }
    this.#appendReasoning(id, textOf(source.delta) ?? '');
  }

  #openText(id: string): ChatTextPart {
    let part = this.#texts.get(id);
    if (part === undefined) {
      part = { kind: 'text', id, text: '', open: true };
      this.#texts.set(id, part);
      this.#parts.push(part);
    }
    part.open = true;
    return part;
  }

  /** A delta for a part the stream never opened: open it lazily, and admit the gap. */
  #appendText(id: string, delta: string): void {
    const known = this.#texts.has(id);
    const part = this.#openText(id);
    if (!known) this.#degraded = true;
    part.text += delta;
  }

  #openReasoning(id: string): ChatReasoningPart {
    let part = this.#reasonings.get(id);
    if (part === undefined) {
      part = { kind: 'reasoning', id, text: '', open: true };
      this.#reasonings.set(id, part);
      this.#parts.push(part);
    }
    part.open = true;
    return part;
  }

  #appendReasoning(id: string, delta: string): void {
    const known = this.#reasonings.has(id);
    const part = this.#openReasoning(id);
    if (!known) this.#degraded = true;
    part.text += delta;
  }

  /** The tool part for a call, opened on first mention and attributed when it opens. */
  #ensureTool(toolCallId: string, toolName: string | null): ChatToolPart {
    const existing = this.#tools.get(toolCallId);
    if (existing !== undefined) {
      if (toolName !== null && existing.toolName === '') existing.toolName = toolName;
      return existing;
    }
    const part: ChatToolPart = {
      kind: 'tool',
      toolCallId,
      toolName: toolName ?? '',
      inputText: '',
      input: undefined,
      inputAvailable: false,
      inputUnavailable: false,
      inputErrorText: null,
      approvalId: null,
      output: undefined,
      outputSeen: false,
      preliminary: false,
      errorText: null,
      denied: false,
      outcomeUnknown: false,
      specialist: this.#activeSpecialist?.specialist ?? null,
      namespace: this.#activeSpecialist?.namespace ?? null,
      open: true,
    };
    this.#tools.set(toolCallId, part);
    this.#parts.push(part);
    return part;
  }

  #applyToolInputStart(source: Record<string, unknown>): void {
    const toolCallId = textOf(source.toolCallId);
    if (toolCallId === null) {
      this.#degraded = true;
      return;
    }
    const part = this.#ensureTool(toolCallId, textOf(source.toolName));
    part.open = true;
  }

  #applyToolInputDelta(source: Record<string, unknown>): void {
    const toolCallId = textOf(source.toolCallId);
    if (toolCallId === null) {
      this.#degraded = true;
      return;
    }
    const known = this.#tools.has(toolCallId);
    const part = this.#ensureTool(toolCallId, textOf(source.toolName));
    if (!known) this.#degraded = true;
    part.inputText += textOf(source.inputTextDelta) ?? '';
  }

  #applyToolInputAvailable(source: Record<string, unknown>): void {
    const toolCallId = textOf(source.toolCallId);
    if (toolCallId === null) {
      this.#degraded = true;
      return;
    }
    const part = this.#ensureTool(toolCallId, textOf(source.toolName));
    part.input = source.input;
    part.inputAvailable = true;
    part.inputUnavailable = false;
    part.open = true;
  }

  #applyToolInputError(source: Record<string, unknown>): void {
    const toolCallId = textOf(source.toolCallId);
    if (toolCallId === null) {
      this.#degraded = true;
      return;
    }
    const part = this.#ensureTool(toolCallId, textOf(source.toolName));
    part.inputErrorText = textOf(source.errorText) ?? 'The tool input was not valid.';
    part.open = true;
  }

  #applyApprovalRequest(source: Record<string, unknown>): void {
    const toolCallId = textOf(source.toolCallId);
    const approvalId = textOf(source.approvalId);
    if (toolCallId === null || approvalId === null) {
      this.#degraded = true;
      return;
    }
    const part = this.#ensureTool(toolCallId, null);
    if (part.approvalId !== null) {
      // One tool part owns one approval: a replayed request, or a second one for
      // the same call, must not paint a second card.
      return;
    }
    part.approvalId = approvalId;
  }

  #applyToolOutputAvailable(source: Record<string, unknown>): void {
    const toolCallId = textOf(source.toolCallId);
    if (toolCallId === null) {
      this.#degraded = true;
      return;
    }
    const known = this.#tools.has(toolCallId);
    const part = this.#ensureTool(toolCallId, textOf(source.toolName));
    if (!known) {
      // An output before the input never arrived: the card must say the input is
      // unavailable rather than invent one.
      part.inputUnavailable = true;
      this.#degraded = true;
    }
    part.output = source.output;
    part.outputSeen = true;
    part.preliminary = source.preliminary === true;
    part.open = part.preliminary;
    part.errorText = null;
  }

  #applyToolOutputError(source: Record<string, unknown>): void {
    const toolCallId = textOf(source.toolCallId);
    if (toolCallId === null) {
      this.#degraded = true;
      return;
    }
    const known = this.#tools.has(toolCallId);
    const part = this.#ensureTool(toolCallId, textOf(source.toolName));
    if (!known) {
      part.inputUnavailable = true;
      this.#degraded = true;
    }
    part.errorText = textOf(source.errorText) ?? 'The tool failed.';
    // An approved tool that then errored has no receipt: the effect may have
    // happened, so the card never claims it did not.
    if (part.approvalId !== null) part.outcomeUnknown = true;
    part.open = false;
  }

  #applyToolOutputDenied(source: Record<string, unknown>): void {
    const toolCallId = textOf(source.toolCallId);
    if (toolCallId === null) {
      this.#degraded = true;
      return;
    }
    const known = this.#tools.has(toolCallId);
    const part = this.#ensureTool(toolCallId, textOf(source.toolName));
    if (!known) {
      part.inputUnavailable = true;
      this.#degraded = true;
    }
    part.denied = true;
    part.open = false;
  }

  #applySubagent(source: Record<string, unknown>): void {
    const data = isRecord(source.data) ? source.data : null;
    const specialist = data === null ? null : textOf(data.specialist);
    const namespace = data === null ? null : textOf(data.namespace);
    const state = data === null ? null : subagentStateOf(data.state);
    if (specialist === null || namespace === null || state === null) {
      this.#degraded = true;
      return;
    }

    const existing = this.#subagents.get(namespace);
    if (existing === undefined) {
      const part: ChatSubagentPart = { kind: 'subagent', namespace, specialist, state };
      this.#subagents.set(namespace, part);
      this.#parts.push(part);
    } else {
      existing.specialist = specialist;
      existing.state = state;
    }

    if (state === 'started') {
      this.#activeSpecialist = { specialist, namespace };
    } else if (this.#activeSpecialist?.namespace === namespace) {
      this.#activeSpecialist = null;
    }
  }

  #applyGrantRequired(source: Record<string, unknown>): void {
    const data = isRecord(source.data) ? source.data : null;
    const reason = data === null ? null : textOf(data.reason);
    const tool = data === null ? null : textOf(data.tool);
    this.#parts.push({ kind: 'grant-required', reason: reason ?? '', tool });
  }

  #applyFinish(source: Record<string, unknown>): void {
    this.#closeOpenParts();
    const metadata = isRecord(source.messageMetadata) ? normalizeMetadata(source.messageMetadata) : null;
    if (metadata !== null) this.#metadata = { ...(this.#metadata ?? {}), ...metadata };
    const status = metadata?.status ?? null;
    this.#finishStatus = status;
    if (status === 'succeeded_with_tool_errors') this.#partial = true;
  }

  #applyError(source: Record<string, unknown>): void {
    this.#closeOpenParts();
    this.#errorText = textOf(source.errorText) ?? 'The run failed.';
  }

  #closeOpenParts(): void {
    for (const part of this.#parts) {
      if (part.kind === 'text' || part.kind === 'reasoning' || part.kind === 'tool') part.open = false;
    }
    this.#stepOpen = false;
  }
}

/** A fold with no answer in it. */
export function createChatFold(): ChatFold {
  return new ChatFold();
}
