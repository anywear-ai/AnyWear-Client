// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';

import {
  STOPPING_COPY,
  STOP_RETRY_LABEL,
  STOP_UNCONFIRMED_COPY,
  cancelRunPath,
  cancelledDurableRunIdOfEvent,
  durableRunIdOfProtocolRunId,
  isCancelledCancelResult,
  isCancelledRunFinishedEvent,
  isFailedTerminalCancelResult,
  isStopActivationKey,
  isSuccessfulTerminalCancelResult,
  parseCancelRunResult,
  stopControlForTarget,
} from './durable-stop';

const RUN = '22222222-2222-4222-8222-222222222222';

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    run_id: RUN,
    status: 'cancelled',
    terminal: true,
    outcome: 'cancelled',
    stop_reason: 'client_cancel',
    error_code: null,
    last_seq: 12,
    ...overrides,
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('durable Stop vocabulary and cancel response parser', () => {
  it('parses the reconciled cancel result and exposes exact user copy', () => {
    expect(parseCancelRunResult(body(), RUN)).toEqual({
      runId: RUN,
      status: 'cancelled',
      terminal: true,
      outcome: 'cancelled',
      stopReason: 'client_cancel',
      errorCode: null,
      lastSeq: 12,
    });
    expect(parseCancelRunResult(body({
      status: 'succeeded', outcome: 'already_terminal', stop_reason: null,
    }), RUN)).toMatchObject({ runId: RUN, status: 'succeeded', outcome: 'already_terminal', stopReason: null });
    expect(parseCancelRunResult(body({
      status: 'failed', outcome: 'already_terminal', error_code: 'model_error', stop_reason: null,
    }), RUN)).toMatchObject({ status: 'failed', errorCode: 'model_error' });
    expect(STOPPING_COPY).toBe('Stopping…');
    expect(STOP_UNCONFIRMED_COPY).toBe('Can’t confirm the stop yet; the reply may still be continuing.');
    expect(STOP_RETRY_LABEL).toBe('Try stopping again');
    expect(cancelRunPath(RUN)).toBe(`/chat/runs/${RUN}/cancel`);
  });

  it('rejects anything that is not a terminal 200 result for this run', () => {
    for (const invalid of [
      null,
      {},
      body({ run_id: 'another-run' }),
      body({ terminal: false }),
      body({ terminal: 'true' }),
      body({ status: 'unknown' }),
      body({ outcome: 'cancelled_later' }),
      body({ last_seq: -1 }),
      body({ last_seq: 1.5 }),
      body({ last_seq: '12' }),
    ]) {
      expect(parseCancelRunResult(invalid, RUN), JSON.stringify(invalid)).toBeNull();
    }
  });

  it('classifies cancelled, lost-race success and lost-race failure outcomes without a new failure kind', () => {
    const cancelled = parseCancelRunResult(body(), RUN)!;
    const alreadyCancelled = parseCancelRunResult(body({ outcome: 'already_cancelled' }), RUN)!;
    const success = parseCancelRunResult(body({
      status: 'succeeded', outcome: 'already_terminal', stop_reason: null,
    }), RUN)!;
    const toolErrorSuccess = parseCancelRunResult(body({
      status: 'succeeded_with_tool_errors', outcome: 'already_terminal', stop_reason: null,
    }), RUN)!;
    const failed = parseCancelRunResult(body({
      status: 'failed', outcome: 'already_terminal', error_code: 'model_error', stop_reason: null,
    }), RUN)!;

    expect(isCancelledCancelResult(cancelled)).toBe(true);
    expect(isCancelledCancelResult(alreadyCancelled)).toBe(true);
    expect(isCancelledCancelResult(success)).toBe(false);
    expect(isSuccessfulTerminalCancelResult(success)).toBe(true);
    expect(isSuccessfulTerminalCancelResult(toolErrorSuccess)).toBe(true);
    expect(isFailedTerminalCancelResult(failed)).toBe(true);
    expect(isFailedTerminalCancelResult(success)).toBe(false);
    expect(isCancelledCancelResult(failed)).toBe(false);
  });

  it('recognises only a RUN_FINISHED cancelled outcome and splits the durable run id from its attempt suffix', () => {
    const cancelled = { type: 'RUN_FINISHED', runId: `${RUN}#1`, outcome: { type: 'cancelled' } };
    expect(isCancelledRunFinishedEvent(cancelled)).toBe(true);
    expect(cancelledDurableRunIdOfEvent(cancelled)).toBe(RUN);
    expect(durableRunIdOfProtocolRunId(`${RUN}#2`)).toBe(RUN);
    expect(durableRunIdOfProtocolRunId(RUN)).toBeNull();
    expect(durableRunIdOfProtocolRunId(undefined)).toBeNull();
    expect(isCancelledRunFinishedEvent({ ...cancelled, type: 'RUN_ERROR' })).toBe(false);
    expect(isCancelledRunFinishedEvent({ ...cancelled, outcome: { type: 'success' } })).toBe(false);
    expect(isCancelledRunFinishedEvent({ ...cancelled, outcome: { type: 'interrupt' } })).toBe(false);
  });
});

describe('official Stop control and activation helpers', () => {
  it('matches the exact .aui-composer-cancel button including nested SVG targets', () => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'aui-composer-cancel size-7 rounded-full';
    button.setAttribute('aria-label', 'Stop generating');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const label = document.createElement('span');
    label.textContent = 'Stop';
    svg.appendChild(path);
    button.appendChild(svg);
    button.appendChild(label);
    document.body.appendChild(button);

    expect(stopControlForTarget(button)).toBe(button);
    expect(stopControlForTarget(svg)).toBe(button);
    expect(stopControlForTarget(path)).toBe(button);
    expect(stopControlForTarget(label)).toBe(button);
    expect(stopControlForTarget(document.body)).toBeNull();
    expect(stopControlForTarget(null)).toBeNull();
  });

  it('excludes Edit Composer Cancel even if it carries the composer-cancel class', () => {
    const wrapper = document.createElement('div');
    wrapper.setAttribute('data-slot', 'aui_edit-composer-wrapper');
    const root = document.createElement('div');
    root.className = 'aui-edit-composer-root';
    const editCancel = document.createElement('button');
    editCancel.type = 'button';
    editCancel.className = 'aui-composer-cancel';
    editCancel.setAttribute('aria-label', 'Cancel sending');
    root.appendChild(editCancel);
    wrapper.appendChild(root);
    document.body.appendChild(wrapper);

    expect(stopControlForTarget(editCancel)).toBeNull();
    const fakeInner = document.createElement('span');
    editCancel.appendChild(fakeInner);
    expect(stopControlForTarget(fakeInner)).toBeNull();
  });

  it('matches Enter and Space keyboard activation only', () => {
    for (const key of ['Enter', ' ', 'Space', 'Spacebar']) expect(isStopActivationKey(key)).toBe(true);
    for (const key of ['Tab', 'Escape', 'a', 'ArrowDown']) expect(isStopActivationKey(key)).toBe(false);
  });
});
