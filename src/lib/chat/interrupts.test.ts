// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { Interrupt } from '@ag-ui/client';

import {
  APPROVAL_INTERRUPT_REASON,
  AUTHORIZATION_INTERRUPT_REASON,
  isApprovalInterrupt,
  isAuthorizationInterrupt,
  isDeniedResult,
  isExpired,
  openInterrupt,
  openInterrupts,
  outcomeForDecision,
  outcomeForRefusal,
  resumeEntries,
  resumeEntryFor,
  settledFromReplay,
  toolInputFor,
  toolResultFor,
  uncoveredInterrupts,
  UncoveredInterruptError,
} from './interrupts';

// The one application-owned interrupt helper: it reads a protocol interrupt,
// assembles a covered `resume[]`, and maps a recorded or refused decision to the
// sentence a card shows. No component does any of this.

const APPROVAL = {
  id: 'approval-1',
  reason: APPROVAL_INTERRUPT_REASON,
  message: 'approval required for generate_vto',
  toolCallId: 'call-1',
  expiresAt: '2030-01-01T00:00:00.000Z',
  responseSchema: { type: 'object' },
  subagentRunId: 'child-1',
};

describe('reading an interrupt', () => {
  it('flattens the fields a card renders', () => {
    expect(openInterrupt(APPROVAL)).toEqual({
      id: 'approval-1',
      reason: 'anywear:approval_required',
      message: 'approval required for generate_vto',
      toolCallId: 'call-1',
      expiresAt: '2030-01-01T00:00:00.000Z',
      responseSchema: { type: 'object' },
      subagentRunId: 'child-1',
    });
  });

  it('keeps one card per id, so a repeated interrupt cannot duplicate a decision', () => {
    const open = openInterrupts([APPROVAL, { ...APPROVAL, message: 'again' }]);
    expect(open).toHaveLength(1);
    expect(open[0].message).toBe('approval required for generate_vto');
  });

  it('drops an interrupt with no id and tolerates an empty list', () => {
    expect(openInterrupts([{ reason: APPROVAL_INTERRUPT_REASON }] as unknown as Interrupt[])).toEqual([]);
    expect(openInterrupts(undefined)).toEqual([]);
    expect(openInterrupts([])).toEqual([]);
  });

  it('tells the two parks apart', () => {
    const approval = openInterrupt(APPROVAL);
    const grant = openInterrupt({ id: 'grant-1', reason: AUTHORIZATION_INTERRUPT_REASON });
    expect(isApprovalInterrupt(approval)).toBe(true);
    expect(isAuthorizationInterrupt(approval)).toBe(false);
    expect(isAuthorizationInterrupt(grant)).toBe(true);
    expect(isApprovalInterrupt(grant)).toBe(false);
  });

  it('judges an expiry against the clock it is given', () => {
    const interrupt = openInterrupt(APPROVAL);
    expect(isExpired(interrupt, Date.parse('2029-01-01T00:00:00.000Z'))).toBe(false);
    expect(isExpired(interrupt, Date.parse('2031-01-01T00:00:00.000Z'))).toBe(true);
    expect(isExpired(openInterrupt({ id: 'x', reason: 'other' }))).toBe(false);
  });
});

describe('assembling resume[]', () => {
  it('approves with the answer the interrupt schema publishes', () => {
    expect(resumeEntryFor(openInterrupt(APPROVAL), 'approve')).toEqual({
      interruptId: 'approval-1',
      status: 'resolved',
      payload: { decision: 'approve' },
    });
  });

  it('denies by cancelling, which the agent records as a rejection', () => {
    expect(resumeEntryFor(openInterrupt(APPROVAL), 'deny')).toEqual({
      interruptId: 'approval-1',
      status: 'cancelled',
    });
  });

  it('answers a credential park with an empty object', () => {
    const grant = openInterrupt({ id: 'grant-1', reason: AUTHORIZATION_INTERRUPT_REASON });
    expect(resumeEntryFor(grant, 'approve')).toEqual({
      interruptId: 'grant-1',
      status: 'resolved',
      payload: {},
    });
  });

  it('names every open interrupt and refuses a partial list', () => {
    const open = openInterrupts([
      { id: 'a', reason: APPROVAL_INTERRUPT_REASON },
      { id: 'b', reason: APPROVAL_INTERRUPT_REASON },
    ]);

    expect(uncoveredInterrupts(open, new Map([['a', 'approve']]))).toEqual(['b']);
    expect(() => resumeEntries(open, new Map([['a', 'approve']]))).toThrow(UncoveredInterruptError);
    expect(resumeEntries(open, new Map([['a', 'approve'], ['b', 'deny'] as const]))).toEqual([
      { interruptId: 'a', status: 'resolved', payload: { decision: 'approve' } },
      { interruptId: 'b', status: 'cancelled' },
    ]);
  });

  it('builds an empty list for an empty open set', () => {
    expect(resumeEntries([], new Map())).toEqual([]);
  });
});

describe('settling a decision', () => {
  it('records the decision a press expressed', () => {
    expect(outcomeForDecision('approve')).toBe('approved');
    expect(outcomeForDecision('deny')).toBe('rejected');
  });

  it('settles a refused resume into the sentence the refusal proved', () => {
    expect(outcomeForRefusal(new Error('the approval expired'))).toBe('expired');
    expect(outcomeForRefusal(new Error('approval_already_decided'))).toBe('already_decided');
    expect(outcomeForRefusal(new Error('unknown interrupt approval-1'))).toBe('not_found');
    expect(outcomeForRefusal(new Error('something else entirely'))).toBe('already_decided');
    expect(outcomeForRefusal('a string')).toBe('already_decided');
  });
});

describe('finding the input a card shows', () => {
  const messages = [{
    content: [
      { type: 'text', text: 'Let me check' },
      { type: 'tool-call', toolCallId: 'call-1', toolName: 'generate_vto', args: { outfit: 'rainy' } },
    ],
  }];

  it('finds the args the stream delivered for that call', () => {
    expect(toolInputFor(messages, 'call-1')).toEqual({ found: true, input: { outfit: 'rainy' } });
  });

  it('falls back to the streamed args text', () => {
    expect(toolInputFor([{ content: [{ type: 'tool-call', toolCallId: 'c', argsText: '{"a":1}' }] }], 'c'))
      .toEqual({ found: true, input: '{"a":1}' });
  });

  it('reports a call it never saw, and one it was not given', () => {
    expect(toolInputFor(messages, 'call-9')).toEqual({ found: false, input: undefined });
    expect(toolInputFor(messages, null)).toEqual({ found: false, input: undefined });
    expect(toolInputFor([{ content: 'not-an-array' }], 'call-1')).toEqual({ found: false, input: undefined });
  });
});

describe('a denial the replay carries', () => {
  const denied = [{ content: [{ type: 'tool-call', toolCallId: 'call-1', result: '{"denied":true}' }] }];
  const done = [{ content: [{ type: 'tool-call', toolCallId: 'call-1', result: '{"items":3}' }] }];

  it('recognises the agent\'s denial marker in either shape', () => {
    // The bridge emits `TOOL_CALL_RESULT` content `JSON.stringify({denied:true})`,
    // so the marker arrives as a JSON string; a runtime that parsed it hands over
    // the object instead, and a wrapped `ToolResponse` carries it in `content`.
    expect(isDeniedResult('{"denied":true}')).toBe(true);
    expect(isDeniedResult({ denied: true })).toBe(true);
    expect(isDeniedResult({ content: '{"denied":true}' })).toBe(true);
    expect(isDeniedResult('{"denied":false}')).toBe(false);
    expect(isDeniedResult('{"items":3}')).toBe(false);
    expect(isDeniedResult('not json')).toBe(false);
    expect(isDeniedResult(undefined)).toBe(false);
  });

  it('settles a rebuilt card from the replay: a denial is Rejected', () => {
    expect(settledFromReplay(denied, 'call-1')).toBe('rejected');
    // Any other final result means the call ran: the question is gone.
    expect(settledFromReplay(done, 'call-1')).toBe('already_decided');
    // No result yet, or no call: the card stays open.
    expect(settledFromReplay([{ content: [{ type: 'text', text: 'hi' }] }], 'call-1')).toBeNull();
    expect(settledFromReplay(denied, null)).toBeNull();
  });

  it('reports the result it found, and absence, without inventing one', () => {
    expect(toolResultFor(denied, 'call-1')).toEqual({ found: true, result: '{"denied":true}' });
    expect(toolResultFor([{ content: [{ type: 'tool-call', toolCallId: 'call-1' }] }], 'call-1'))
      .toEqual({ found: false, result: undefined });
    expect(toolResultFor(denied, 'call-9')).toEqual({ found: false, result: undefined });
  });
});
