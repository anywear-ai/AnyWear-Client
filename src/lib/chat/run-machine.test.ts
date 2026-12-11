import { describe, expect, it } from 'vitest';

import {
  ChatRunError,
  IDLE,
  RUN_EVENTS,
  canStartTurn,
  chatRunErrorFromTransport,
  transition,
  type RunEvent,
  type RunState,
} from './run-machine';
import { ChatTransportError } from './sse';

const STATES: readonly RunState[] = [
  IDLE,
  { status: 'sending' },
  { status: 'streaming' },
  { status: 'reconnecting' },
  { status: 'awaiting_approval', reason: 'approval' },
  { status: 'awaiting_approval', reason: 'grant' },
  { status: 'attaching_active_run' },
  { status: 'error', error: new ChatRunError('failed', 'the run failed') },
];

const EVENTS: Record<RunEvent['type'], RunEvent> = {
  send: { type: 'send' },
  retry: { type: 'retry' },
  'stream-open': { type: 'stream-open' },
  'frame-admitted': { type: 'frame-admitted' },
  'stream-break': { type: 'stream-break' },
  'stream-ended': { type: 'stream-ended' },
  'retries-exhausted': { type: 'retries-exhausted' },
  finish: { type: 'finish', status: 'succeeded' },
  'error-chunk': { type: 'error-chunk', message: 'boom' },
  'http-error': { type: 'http-error', error: new ChatRunError('unavailable', 'not configured') },
  attach: { type: 'attach', cause: 'conflict' },
  'approval-submitted': { type: 'approval-submitted' },
  'approval-settled': { type: 'approval-settled', outcome: 'accepted' },
  'continue-grant': { type: 'continue-grant' },
  'events-terminal': { type: 'events-terminal', status: 'succeeded', terminal: true },
  reset: { type: 'reset' },
};

const STATUSES = ['idle', 'sending', 'streaming', 'reconnecting', 'awaiting_approval', 'attaching_active_run', 'error'];

function transfer(state: RunState, event: RunEvent): RunState {
  const next = transition(state, event);
  expect(STATUSES).toContain(next.status);
  return next;
}

describe('transition totality', () => {
  it('defines every state × event pair the surface can produce', () => {
    expect(RUN_EVENTS).toHaveLength(16);
    for (const state of STATES) {
      for (const event of RUN_EVENTS) {
        expect(() => transfer(state, EVENTS[event]), `${state.status} + ${event}`).not.toThrow();
      }
    }
  });

  it('returns identity for a pair with no rule', () => {
    const state: RunState = { status: 'streaming' };
    expect(transition(state, { type: 'approval-submitted' })).toBe(state);
  });
});

describe('the run lifecycle', () => {
  it('moves from sending to streaming on the first admitted frame', () => {
    expect(transition({ status: 'sending' }, { type: 'frame-admitted' })).toEqual({ status: 'streaming' });
  });

  it.each([
    ['waiting_approval', { status: 'awaiting_approval', reason: 'approval' }],
    ['awaiting_grant', { status: 'awaiting_approval', reason: 'grant' }],
    ['succeeded', { status: 'idle' }],
    ['succeeded_with_tool_errors', { status: 'idle' }],
  ] as const)('maps finish %s to %o', (status, expected) => {
    expect(transition({ status: 'streaming' }, { type: 'finish', status })).toEqual(expected);
  });

  it('maps a failed finish to an error state', () => {
    const next = transition({ status: 'streaming' }, { type: 'finish', status: 'failed' });
    expect(next.status).toBe('error');
    expect(next.status === 'error' ? next.error.kind : null).toBe('failed');
  });

  it('never lets a generic finish erase a specific failure', () => {
    const state: RunState = { status: 'error', error: new ChatRunError('unauthorized', 'gone') };
    expect(transition(state, { type: 'finish', status: 'failed' })).toBe(state);
  });

  it('moves an active run to reconnecting on a break and back on open', () => {
    expect(transition({ status: 'streaming' }, { type: 'stream-break' })).toEqual({ status: 'reconnecting' });
    expect(transition({ status: 'reconnecting' }, { type: 'stream-open' })).toEqual({ status: 'streaming' });
  });

  it('attaches to a named active run on a 409', () => {
    expect(transition({ status: 'sending' }, { type: 'attach', cause: 'conflict' }))
      .toEqual({ status: 'attaching_active_run' });
    expect(transition({ status: 'attaching_active_run' }, { type: 'frame-admitted' }))
      .toEqual({ status: 'streaming' });
  });

  it('settles an attached run from its event page', () => {
    expect(transition({ status: 'attaching_active_run' }, {
      type: 'events-terminal',
      status: 'succeeded',
      terminal: true,
    })).toEqual({ status: 'idle' });
    expect(transition({ status: 'attaching_active_run' }, {
      type: 'events-terminal',
      status: 'failed',
      terminal: true,
    }).status).toBe('error');
    expect(transition({ status: 'attaching_active_run' }, {
      type: 'events-terminal',
      status: 'waiting_approval',
      terminal: false,
    })).toEqual({ status: 'awaiting_approval', reason: 'approval' });
    expect(transition({ status: 'attaching_active_run' }, {
      type: 'events-terminal',
      status: 'awaiting_grant',
      terminal: false,
    })).toEqual({ status: 'awaiting_approval', reason: 'grant' });
  });

  it('offers a new-turn Retry only for a terminal failure or an unconfigured deployment', () => {
    const failed: RunState = { status: 'error', error: new ChatRunError('failed', 'x') };
    const unavailable: RunState = { status: 'error', error: new ChatRunError('unavailable', 'x') };
    const transport: RunState = { status: 'error', error: new ChatRunError('transport', 'x') };

    expect(transition(failed, { type: 'retry' })).toEqual({ status: 'sending' });
    expect(transition(unavailable, { type: 'retry' })).toEqual({ status: 'sending' });
    expect(transition(transport, { type: 'retry' })).toBe(transport);
    // Never while active.
    expect(transition({ status: 'streaming' }, { type: 'retry' })).toEqual({ status: 'streaming' });
  });

  it('reconnects from an error through the transport that failed', () => {
    expect(transition({ status: 'reconnecting' }, { type: 'stream-open' })).toEqual({ status: 'streaming' });
    const exhausted = transition({ status: 'streaming' }, { type: 'retries-exhausted' });
    expect(exhausted.status === 'error' ? exhausted.error.kind : null).toBe('transport');
  });

  it('moves an accepted decision to the attaching state and every refusal to idle', () => {
    const parked: RunState = { status: 'awaiting_approval', reason: 'approval' };
    expect(transition(parked, { type: 'approval-submitted' })).toEqual({ status: 'attaching_active_run' });
    expect(transition(parked, { type: 'approval-settled', outcome: 'accepted' }))
      .toEqual({ status: 'attaching_active_run' });
    expect(transition(parked, { type: 'approval-settled', outcome: 'expired' })).toEqual({ status: 'idle' });
    expect(transition(parked, { type: 'approval-settled', outcome: 'already_decided' })).toEqual({ status: 'idle' });
    expect(transition(parked, { type: 'approval-settled', outcome: 'not_found' })).toEqual({ status: 'idle' });
  });

  it('wakes a grant-parked run with the same request, and only from the grant reason', () => {
    expect(transition({ status: 'awaiting_approval', reason: 'grant' }, { type: 'continue-grant' }))
      .toEqual({ status: 'sending' });
    expect(transition({ status: 'awaiting_approval', reason: 'approval' }, { type: 'continue-grant' }))
      .toEqual({ status: 'awaiting_approval', reason: 'approval' });
  });

  it('resets to idle from every state', () => {
    for (const state of STATES) {
      expect(transition(state, { type: 'reset' })).toEqual({ status: 'idle' });
    }
  });
});

describe('canStartTurn', () => {
  // The page derives the composer's enabled state from this predicate, so the
  // table is the contract: a send starts a turn only from `idle` and `error`.
  it('is true only for idle and error, over every RunState', () => {
    const expected: Array<[string, boolean]> = [
      ['idle', true],
      ['sending', false],
      ['streaming', false],
      ['reconnecting', false],
      ['awaiting_approval:approval', false],
      ['awaiting_approval:grant', false],
      ['attaching_active_run', false],
      ['error', true],
    ];
    const actual = STATES.map((state): [string, boolean] => [
      state.status === 'awaiting_approval' ? `${state.status}:${state.reason}` : state.status,
      canStartTurn(state),
    ]);
    expect(actual).toEqual(expected);
  });
});

describe('chatRunErrorFromTransport', () => {
  const transport = (status: number | null, code: string | null, runId?: string) => new ChatTransportError(
    'failed',
    { status, code, ...(runId === undefined ? {} : { runId }) },
  );

  it.each([
    [transport(400, 'CLIENT_VERSION_UNSUPPORTED'), 'refusal'],
    [transport(400, 'invalid_request'), 'invalid'],
    [transport(401, 'unauthorized'), 'unauthorized'],
    [transport(403, 'forbidden'), 'unauthorized'],
    [transport(409, 'run_active', 'run-1'), 'conflict'],
    [transport(422, 'invalid_request'), 'invalid'],
    [transport(503, 'model_not_configured'), 'unavailable'],
    [transport(null, 'no_session'), 'transport'],
    [transport(502, 'bad_gateway'), 'failed'],
  ] as const)('classifies %o as %s', (error, kind) => {
    expect(chatRunErrorFromTransport(error).kind).toBe(kind);
  });

  it('keeps the named run and the body codes', () => {
    const conflict = chatRunErrorFromTransport(transport(409, 'run_active', 'run-1'));
    expect(conflict.runId).toBe('run-1');

    const unavailable = chatRunErrorFromTransport(new ChatTransportError('x', {
      status: 503,
      code: 'service_not_configured',
      codes: ['service_not_configured'],
    }));
    expect(unavailable.codes).toEqual(['service_not_configured']);
  });
});
