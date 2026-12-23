import { describe, expect, it } from 'vitest';

import {
  settleUnattachedActionState,
  withAuthoritativeInterrupts,
  type AuthoritativeHistoryState,
} from './local-history';

const GATE = {
  id: 'approval-1',
  reason: 'tool_call',
  toolCallId: 'call-1',
  message: 'approve start_vto',
  expiresAt: '2030-01-01T00:00:00.000Z',
};

const GRANT = {
  id: 'grant-1',
  reason: 'anywear:authorization_required',
  message: 'sign in again',
};

const MESSAGES = [
  { id: 'u1', role: 'user', content: 'Try that coat on.' },
  {
    id: 'a1',
    role: 'assistant',
    content: 'Let me check.',
    toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'start_vto', arguments: '{}' } }],
  },
];

function state(overrides: Partial<AuthoritativeHistoryState> = {}): AuthoritativeHistoryState {
  return {
    status: 'waiting_approval',
    interrupts: [GATE],
    approvals: [{ id: 'approval-1' }],
    now: Date.parse('2026-12-15T00:00:00Z'),
    ...overrides,
  };
}

function interruptsOf(messages: readonly unknown[], index: number): unknown {
  const message = messages[index] as { metadata?: { custom?: { agui?: { interrupts?: unknown } } } };
  return message?.metadata?.custom?.agui?.interrupts;
}

describe('withAuthoritativeInterrupts — Client local history metadata (D22)', () => {
  it('attaches the official interrupt metadata only on the owning assistant record, as a copy', () => {
    const input = [...MESSAGES];
    const annotated = withAuthoritativeInterrupts(input, state());

    expect(annotated).not.toBe(input);
    expect(interruptsOf(annotated, 0)).toBeUndefined();
    expect(interruptsOf(annotated, 1)).toEqual([GATE]);
    // The raw journal/snapshot record is never mutated.
    expect((input[1] as { metadata?: unknown }).metadata).toBeUndefined();
    // The nested shape is metadata.custom.agui.interrupts, not a top-level field.
    expect(annotated[1]).not.toHaveProperty('interrupts');
  });

  it('keeps existing metadata and other agui fields while adding interrupts', () => {
    const input = [
      {
        ...MESSAGES[1],
        metadata: { custom: { agui: { messageId: 'wire-a1' }, trace: 'x' }, other: 1 },
      },
    ];
    const annotated = withAuthoritativeInterrupts(input, state());
    const metadata = (annotated[0] as { metadata?: { custom?: { agui?: Record<string, unknown>; trace?: string }; other?: number } }).metadata;
    expect(metadata?.custom?.agui?.interrupts).toEqual([GATE]);
    expect(metadata?.custom?.agui?.messageId).toBe('wire-a1');
    expect(metadata?.custom?.trace).toBe('x');
    expect(metadata?.other).toBe(1);
  });

  it('does not attach a gate the pending-only approvals read no longer lists', () => {
    const annotated = withAuthoritativeInterrupts(MESSAGES, state({ approvals: [] }));
    expect(annotated).toEqual(MESSAGES);
    expect(interruptsOf(annotated, 1)).toBeUndefined();
  });

  it('does not attach a gate for a run the authoritative status does not say is waiting_approval', () => {
    for (const status of ['running', 'succeeded', 'failed', 'awaiting_grant', 'unknown']) {
      const annotated = withAuthoritativeInterrupts(MESSAGES, state({ status }));
      expect(interruptsOf(annotated, 1)).toBeUndefined();
    }
  });

  it('drops an expired gate', () => {
    const annotated = withAuthoritativeInterrupts(MESSAGES, state({
      interrupts: [{ ...GATE, expiresAt: '2000-01-01T00:00:00.000Z' }],
      now: Date.parse('2026-12-15T00:00:00Z'),
    }));
    expect(annotated).toEqual(MESSAGES);
  });

  it('fails closed when a gate names a tool call the local history does not render', () => {
    const annotated = withAuthoritativeInterrupts(
      [{ id: 'a1', role: 'assistant', content: 'No calls', toolCalls: [] }],
      state(),
    );
    expect(interruptsOf(annotated, 0)).toBeUndefined();
  });

  it('fails closed for a mixed gate / non-gate batch', () => {
    const annotated = withAuthoritativeInterrupts(MESSAGES, state({
      interrupts: [GATE, { id: 'grant-1', reason: 'anywear:authorization_required' }],
    }));
    expect(annotated).toEqual(MESSAGES);
  });

  it('attaches each gate to its own owning assistant record in a multi-message batch', () => {
    const second = {
      id: 'a2',
      role: 'assistant',
      content: 'More.',
      toolCalls: [{ id: 'call-2', type: 'function', function: { name: 'start_vto', arguments: '{}' } }],
    };
    const annotated = withAuthoritativeInterrupts([...MESSAGES, second], state({
      interrupts: [GATE, { ...GATE, id: 'approval-2', toolCallId: 'call-2' }],
      approvals: [{ id: 'approval-1' }, { id: 'approval-2' }],
    }));
    expect(interruptsOf(annotated, 1)).toEqual([GATE]);
    expect(interruptsOf(annotated, 2)).toEqual([{ ...GATE, id: 'approval-2', toolCallId: 'call-2' }]);
  });

  it('attaches the credential park to the trailing assistant record for awaiting_grant (not a ToolFallback gate)', () => {
    const annotated = withAuthoritativeInterrupts(MESSAGES, state({
      status: 'awaiting_grant',
      interrupts: [GRANT],
      approvals: [],
    }));
    expect(interruptsOf(annotated, 1)).toEqual([GRANT]);
  });

  it('drops an expired credential grant instead of attaching it for Continue', () => {
    const annotated = withAuthoritativeInterrupts(MESSAGES, state({
      status: 'awaiting_grant',
      interrupts: [{ ...GRANT, expiresAt: '2000-01-01T00:00:00.000Z' }],
      approvals: [],
      now: Date.parse('2026-12-15T00:00:00Z'),
    }));
    expect(annotated).toEqual(MESSAGES);
    expect(interruptsOf(annotated, 1)).toBeUndefined();
  });
});

describe('settleUnattachedActionState — no local approval controls without an authoritative gate', () => {
  it('settles a requires-action message without attached interrupts to complete', () => {
    const messages = [
      { id: 'u1', role: 'user', content: 'x' },
      { id: 'a1', role: 'assistant', content: '', status: { type: 'requires-action', reason: 'tool-calls' } },
    ];
    const settled = settleUnattachedActionState(messages);
    expect(settled[1].status).toEqual({ type: 'complete', reason: 'unknown' });
    expect(messages[1].status?.type).toBe('requires-action');
  });

  it('keeps a requires-action message that carries authoritative interrupt metadata', () => {
    const messages = [
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        status: { type: 'requires-action', reason: 'interrupt' },
        metadata: { custom: { agui: { interrupts: [GATE] } } },
      },
    ];
    expect(settleUnattachedActionState(messages)[0].status).toEqual({ type: 'requires-action', reason: 'interrupt' });
  });

  it('leaves complete and user messages untouched', () => {
    const messages = [
      { id: 'u1', role: 'user', content: 'x' },
      { id: 'a1', role: 'assistant', content: 'hi', status: { type: 'complete', reason: 'stop' } },
    ];
    expect(settleUnattachedActionState(messages)[0]).toBe(messages[0]);
    expect(settleUnattachedActionState(messages)[1]).toBe(messages[1]);
  });
});

describe('#529 selection revision projection — only the current gate is live', () => {
  const REVISED = {
    ...GATE,
    id: 'approval-2',
    message: 'Try on saved Outfit "Weekend Casual" — 2 garments: White Shirt, Blue Jeans. '
      + 'One daily AI credit is the estimated cost when you choose Allow. '
      + 'The virtual try-on starts only when you choose Allow. '
      + 'Nothing is generated or charged without your approval.',
  };

  it('attaches only the current pending approval id when an older interrupt id is no longer pending', () => {
    const annotated = withAuthoritativeInterrupts(MESSAGES, state({
      interrupts: [GATE, REVISED],
      approvals: [{ id: 'approval-2' }],
    }));
    expect(interruptsOf(annotated, 1)).toEqual([REVISED]);
    expect(interruptsOf(annotated, 1)).not.toContainEqual(GATE);
  });

  it('repaints the revised server message on the same wire call owner with no new message record', () => {
    const annotated = withAuthoritativeInterrupts(MESSAGES, state({
      interrupts: [REVISED],
      approvals: [{ id: 'approval-2' }],
    }));
    const attached = interruptsOf(annotated, 1) as Array<{ message: string }>;
    expect(attached[0]?.message).toBe(REVISED.message);
    expect(attached[0]?.message).not.toBe(GATE.message);
    // The revision supersedes the approval metadata only: the canonical
    // transcript (same two records, same wire tool call id) is unchanged.
    expect(annotated).toHaveLength(MESSAGES.length);
    expect((annotated[1] as { toolCalls: Array<{ id: string }> }).toolCalls[0]?.id).toBe('call-1');
  });

  it('keeps a same-run sibling gate attached alongside the revised current gate', () => {
    const second = {
      id: 'a2',
      role: 'assistant',
      content: 'More.',
      toolCalls: [{ id: 'call-2', type: 'function', function: { name: 'add_wardrobe_item', arguments: '{"imageId":"x"}' } }],
    };
    const sibling = {
      ...GATE,
      id: 'approval-sibling',
      toolCallId: 'call-2',
      message: 'approval required for add_wardrobe_item',
    };
    const annotated = withAuthoritativeInterrupts([...MESSAGES, second], state({
      interrupts: [REVISED, sibling],
      approvals: [{ id: 'approval-2' }, { id: 'approval-sibling' }],
    }));
    expect(interruptsOf(annotated, 1)).toEqual([REVISED]);
    expect(interruptsOf(annotated, 2)).toEqual([sibling]);
  });
});
