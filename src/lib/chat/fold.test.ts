import { describe, expect, it } from 'vitest';
import { uiMessageChunkSchema } from 'ai';

import { MALFORMED_FRAME_LIMIT, approvalSettledFrom, createChatFold, type ChatToolPart } from './fold';
import { WIRE_EVENT_KINDS, type WireChunk, type WireEventKind } from './types';
import type { SseFrame } from './sse';

// The 22 kinds this Client reads must be exactly the union `ai@6.0.237`
// publishes for them. The alias below is the compile-time half of that claim: a
// kind added to or removed from `WireChunk` makes one side of the equivalence
// false, and `pnpm typecheck` fails here.
type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Expect<T extends true> = T;
export type WireChunkKindsAreExact = Expect<Exact<WireChunk['type'], WireEventKind>>;

/**
 * One minimal frame per wire kind, shaped the way the agent's bridge writes
 * them (`AnyWear-Agent/src/http/chat-stream.ts`). Every one of these is also fed
 * to the package's own `uiMessageChunkSchema`, which proves the client's
 * vocabulary is the producer's rather than a second one.
 */
const AGENT_CHUNKS: Record<WireEventKind, Record<string, unknown>> = {
  start: {
    type: 'start',
    messageId: '3f1a1e0e-6f5a-4a1c-9d8f-6a2b3c4d5e6f',
    messageMetadata: {
      runId: '3f1a1e0e-6f5a-4a1c-9d8f-6a2b3c4d5e6f',
      conversationId: '0b8b1a1c-2d3e-4f50-8a9b-0c1d2e3f4a5b',
      attempt: 0,
    },
  },
  'start-step': { type: 'start-step' },
  'text-start': { type: 'text-start', id: 'message-1:0' },
  'text-delta': { type: 'text-delta', id: 'message-1:0', delta: 'Here is a look.' },
  'text-end': { type: 'text-end', id: 'message-1:0' },
  'reasoning-start': { type: 'reasoning-start', id: 'message-1:1' },
  'reasoning-delta': { type: 'reasoning-delta', id: 'message-1:1', delta: 'Checking the weather.' },
  'reasoning-end': { type: 'reasoning-end', id: 'message-1:1' },
  'tool-input-start': { type: 'tool-input-start', toolCallId: 'call-1', toolName: 'query_wardrobe' },
  'tool-input-delta': { type: 'tool-input-delta', toolCallId: 'call-1', inputTextDelta: '{"color"' },
  'tool-input-available': {
    type: 'tool-input-available',
    toolCallId: 'call-1',
    toolName: 'query_wardrobe',
    input: { color: 'black' },
  },
  'tool-input-error': {
    type: 'tool-input-error',
    toolCallId: 'call-2',
    toolName: 'query_wardrobe',
    input: '{"color":',
    errorText: 'invalid JSON',
  },
  'tool-approval-request': {
    type: 'tool-approval-request',
    approvalId: '9c1f0a3c-5b7d-4e2f-8a1b-2c3d4e5f6a7b',
    toolCallId: 'call-3',
  },
  'tool-output-available': { type: 'tool-output-available', toolCallId: 'call-1', output: { items: [] } },
  'tool-output-error': { type: 'tool-output-error', toolCallId: 'call-2', errorText: 'tool failed' },
  'tool-output-denied': { type: 'tool-output-denied', toolCallId: 'call-3' },
  'data-subagent': {
    type: 'data-subagent',
    data: { specialist: 'stylist', namespace: 'stylist:0', state: 'started' },
  },
  'data-outfit': { type: 'data-outfit', data: { note: 'reserved' } },
  'data-grant-required': {
    type: 'data-grant-required',
    data: { reason: 'authorization_expired', tool: 'generate_vto' },
  },
  'finish-step': { type: 'finish-step' },
  finish: { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } },
  error: { type: 'error', errorText: 'the run failed' },
};

function frame(seq: number, chunk: unknown): SseFrame {
  return { id: seq, data: JSON.stringify(chunk) };
}

function toolPart(part: unknown): ChatToolPart {
  expect(part).toMatchObject({ kind: 'tool' });
  return part as ChatToolPart;
}

describe('ChatFold admission', () => {
  it('drops a stale frame without changing a part or the cursor', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));
    fold.apply(frame(2, AGENT_CHUNKS['text-start']));
    fold.apply(frame(3, { type: 'text-delta', id: 'message-1:0', delta: 'kept' }));

    const before = fold.snapshot();
    const outcome = fold.apply(frame(2, { type: 'text-delta', id: 'message-1:0', delta: 'ignored' }));

    expect(outcome).toEqual({ applied: false, reason: 'stale' });
    expect(fold.snapshot()).toEqual(before);
    expect(fold.lastAppliedSeq).toBe(3);
  });

  it('advances to the frame id across a gap, because seq is not a count', () => {
    const fold = createChatFold();
    fold.apply(frame(3, AGENT_CHUNKS.start));
    expect(fold.lastAppliedSeq).toBe(3);

    fold.apply(frame(7, { type: 'text-start', id: 'message-1:0' }));
    expect(fold.lastAppliedSeq).toBe(7);

    // Everything up to and including 7 is now stale.
    expect(fold.apply(frame(6, { type: 'text-delta', id: 'message-1:0', delta: 'x' })))
      .toEqual({ applied: false, reason: 'stale' });
    expect(fold.snapshot().parts).toHaveLength(1);
  });

  it('drops a frame with no id and marks the answer degraded', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));

    const outcome = fold.apply({ data: JSON.stringify({ type: 'text-start', id: 'message-1:0' }) });

    expect(outcome).toEqual({ applied: false, reason: 'missing-id' });
    expect(fold.degraded).toBe(true);
    expect(fold.lastAppliedSeq).toBe(1);
    expect(fold.snapshot().parts).toHaveLength(0);
  });

  it('drops an unknown type, advances the cursor to its id, and marks the answer degraded', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));

    const outcome = fold.apply(frame(2, { type: 'data-heartbeat', data: {}, transient: true }));

    expect(outcome).toEqual({ applied: false, reason: 'unknown-type' });
    expect(fold.lastAppliedSeq).toBe(2);
    expect(fold.degraded).toBe(true);
  });

  it('does not apply or advance a malformed frame, and asks for a reconnect after three', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));

    for (let strike = 1; strike <= MALFORMED_FRAME_LIMIT; strike += 1) {
      const outcome = fold.apply({ id: 2, data: '{"type":' });
      expect(outcome).toEqual({ applied: false, reason: 'malformed' });
      expect(fold.lastAppliedSeq).toBe(1);
      expect(fold.shouldReconnect).toBe(strike >= MALFORMED_FRAME_LIMIT);
    }

    // A good frame breaks the streak and proves recovery.
    fold.apply(frame(2, { type: 'text-start', id: 'message-1:0' }));
    expect(fold.lastAppliedSeq).toBe(2);
  });

  it('resets the cursor to zero with the parts on a rebuild', () => {
    const fold = createChatFold();
    fold.apply(frame(4, AGENT_CHUNKS.start));
    fold.apply(frame(5, { type: 'text-start', id: 'message-1:0' }));

    fold.resetForRebuild();

    expect(fold.lastAppliedSeq).toBe(0);
    expect(fold.hasMessage).toBe(false);
    expect(fold.snapshot().parts).toEqual([]);
    expect(fold.degraded).toBe(false);
  });
});

describe('ChatFold parts', () => {
  it('opens a text part lazily for a delta the stream never announced, and admits it', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));

    fold.apply(frame(2, { type: 'text-delta', id: 'lost:0', delta: 'recovered' }));

    expect(fold.snapshot().parts).toMatchObject([{ kind: 'text', id: 'lost:0', text: 'recovered' }]);
    expect(fold.degraded).toBe(true);
  });

  it('attaches a tool output that arrives before its input, with the input marked unavailable', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));

    fold.apply(frame(2, { type: 'tool-output-available', toolCallId: 'call-9', output: { ok: true } }));

    const part = toolPart(fold.snapshot().parts[0]);
    expect(part.inputUnavailable).toBe(true);
    expect(part.outputSeen).toBe(true);
    expect(part.output).toEqual({ ok: true });
    expect(fold.degraded).toBe(true);
  });

  it('renders one approval per approvalId and ignores a second request', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));
    fold.apply(frame(2, { type: 'tool-input-start', toolCallId: 'call-3', toolName: 'generate_vto' }));

    fold.apply(frame(3, AGENT_CHUNKS['tool-approval-request']));
    fold.apply(frame(4, AGENT_CHUNKS['tool-approval-request']));
    fold.apply(frame(5, {
      type: 'tool-approval-request',
      approvalId: 'a-different-approval',
      toolCallId: 'call-3',
    }));

    const tools = fold.snapshot().parts.filter((part) => part.kind === 'tool');
    expect(tools).toHaveLength(1);
    expect(toolPart(tools[0]).approvalId).toBe('9c1f0a3c-5b7d-4e2f-8a1b-2c3d4e5f6a7b');
    expect(fold.snapshot().pendingApprovalIds).toEqual(['9c1f0a3c-5b7d-4e2f-8a1b-2c3d4e5f6a7b']);
  });

  it('marks an approved tool that then failed as outcome-unknown, never as not-run', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));
    fold.apply(frame(2, { type: 'tool-input-start', toolCallId: 'call-3', toolName: 'generate_vto' }));
    fold.apply(frame(3, AGENT_CHUNKS['tool-approval-request']));
    fold.apply(frame(4, { type: 'tool-output-error', toolCallId: 'call-3', errorText: 'provider exploded' }));

    const part = toolPart(fold.snapshot().parts[0]);
    expect(part.errorText).toBe('provider exploded');
    expect(part.outcomeUnknown).toBe(true);
  });

  it('attributes a tool part to the specialist that was active when it opened', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));
    fold.apply(frame(2, AGENT_CHUNKS['data-subagent']));
    fold.apply(frame(3, { type: 'tool-input-start', toolCallId: 'call-4', toolName: 'query_wardrobe' }));
    fold.apply(frame(4, {
      type: 'data-subagent',
      data: { specialist: 'stylist', namespace: 'stylist:0', state: 'completed' },
    }));
    fold.apply(frame(5, { type: 'tool-input-start', toolCallId: 'call-5', toolName: 'get_weather' }));

    const tools = fold.snapshot().parts.filter((part) => part.kind === 'tool');
    expect(toolPart(tools[0]).specialist).toBe('stylist');
    expect(toolPart(tools[0]).namespace).toBe('stylist:0');
    expect(toolPart(tools[1]).specialist).toBeNull();
  });

  it('records a grant-required notice and ignores the reserved outfit chunk', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));
    fold.apply(frame(2, { type: 'data-outfit', data: { anything: true } }));
    fold.apply(frame(3, AGENT_CHUNKS['data-grant-required']));

    expect(fold.snapshot().parts).toEqual([
      { kind: 'grant-required', reason: 'authorization_expired', tool: 'generate_vto' },
    ]);
  });

  it('closes open parts on finish and records the status', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));
    fold.apply(frame(2, { type: 'text-start', id: 'message-1:0' }));
    fold.apply(frame(3, { type: 'text-delta', id: 'message-1:0', delta: 'done' }));
    fold.apply(frame(4, { type: 'tool-input-start', toolCallId: 'call-1', toolName: 'query_wardrobe' }));
    fold.apply(frame(5, AGENT_CHUNKS.finish));

    const snapshot = fold.snapshot();
    expect(snapshot.finishStatus).toBe('succeeded');
    expect(snapshot.partial).toBe(false);
    expect(snapshot.parts.every((part) => part.kind === 'text' || part.kind === 'tool' ? !part.open : true)).toBe(true);
  });

  it('closes parts and records the error text on an error chunk', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));
    fold.apply(frame(2, { type: 'text-start', id: 'message-1:0' }));
    fold.apply(frame(3, AGENT_CHUNKS.error));

    const snapshot = fold.snapshot();
    expect(snapshot.errorText).toBe('the run failed');
    expect(snapshot.parts).toMatchObject([{ kind: 'text', open: false }]);
  });

  it('marks succeeded_with_tool_errors as a partial answer', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));
    fold.apply(frame(2, {
      type: 'finish',
      finishReason: 'stop',
      messageMetadata: { status: 'succeeded_with_tool_errors' },
    }));

    expect(fold.snapshot().finishStatus).toBe('succeeded_with_tool_errors');
    expect(fold.snapshot().partial).toBe(true);
  });

  it('keeps an identical start replay idempotent and resets the parts for a different message', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));
    fold.apply(frame(2, { type: 'text-start', id: 'message-1:0' }));
    fold.apply(frame(3, AGENT_CHUNKS.start));
    expect(fold.snapshot().parts).toHaveLength(1);

    fold.apply(frame(4, {
      type: 'start',
      messageId: 'another-message',
      messageMetadata: { runId: 'another-message', conversationId: 'conv-2' },
    }));

    expect(fold.snapshot().parts).toEqual([]);
    expect(fold.snapshot().messageId).toBe('another-message');
    expect(fold.snapshot().metadata).toMatchObject({ runId: 'another-message', conversationId: 'conv-2' });
  });

  it('records the step flag without a visible part', () => {
    const fold = createChatFold();
    fold.apply(frame(1, AGENT_CHUNKS.start));
    fold.apply(frame(2, AGENT_CHUNKS['start-step']));
    expect(fold.snapshot().stepOpen).toBe(true);
    expect(fold.snapshot().parts).toEqual([]);
    fold.apply(frame(3, AGENT_CHUNKS['finish-step']));
    expect(fold.snapshot().stepOpen).toBe(false);
    expect(fold.snapshot().parts).toEqual([]);
  });
});

describe('approvalSettledFrom', () => {
  const REQUESTED = [
    AGENT_CHUNKS.start,
    { type: 'tool-input-start', toolCallId: 'call-3', toolName: 'generate_vto' },
    AGENT_CHUNKS['tool-approval-request'],
  ];

  function partAfter(chunks: readonly unknown[]): ChatToolPart {
    const fold = createChatFold();
    chunks.forEach((chunk, index) => {
      fold.apply(frame(index + 1, chunk));
    });
    const part = fold.snapshot().parts.find((entry) => entry.kind === 'tool');
    expect(part).toBeDefined();
    return toolPart(part);
  }

  it('reports a final output as already decided', () => {
    const part = partAfter([
      ...REQUESTED,
      { type: 'tool-output-available', toolCallId: 'call-3', output: { image: 'vto.png' } },
    ]);

    expect(part.outputSeen).toBe(true);
    expect(approvalSettledFrom(part)).toBe('already_decided');
  });

  it('reports a denial as rejected', () => {
    const part = partAfter([...REQUESTED, { type: 'tool-output-denied', toolCallId: 'call-3' }]);

    expect(part.denied).toBe(true);
    expect(approvalSettledFrom(part)).toBe('rejected');
  });

  it('reports a tool error after the request as already decided', () => {
    const part = partAfter([
      ...REQUESTED,
      { type: 'tool-output-error', toolCallId: 'call-3', errorText: 'provider failed' },
    ]);

    expect(approvalSettledFrom(part)).toBe('already_decided');
  });

  it('reports nothing while the tool has produced nothing', () => {
    const part = partAfter(REQUESTED);

    expect(approvalSettledFrom(part)).toBeNull();
    expect(part.approvalId).not.toBeNull();
  });
});

describe('ChatFold vocabulary', () => {
  it('covers exactly the 22 producer kinds', () => {
    expect(WIRE_EVENT_KINDS).toHaveLength(22);
  });

  it('reports every wire kind to its own fold rule', () => {
    const fold = createChatFold();
    let seq = 0;
    for (const kind of WIRE_EVENT_KINDS) {
      seq += 1;
      const outcome = fold.apply(frame(seq, AGENT_CHUNKS[kind]));
      expect(outcome, `${kind} must be applied`).toEqual({ applied: true, type: kind, seq });
    }
    expect(fold.lastAppliedSeq).toBe(22);
  });

  it('validates every agent fixture chunk with the package chunk schema', async () => {
    const schema = uiMessageChunkSchema();
    for (const kind of WIRE_EVENT_KINDS) {
      const result = await schema.validate?.(AGENT_CHUNKS[kind]);
      expect(result, `${kind} must satisfy uiMessageChunkSchema`).toMatchObject({ success: true });
    }
  });
});
