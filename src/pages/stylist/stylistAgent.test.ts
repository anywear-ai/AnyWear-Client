import { describe, expect, it } from 'vitest';
import { MessageNotSentError, isMessageNotSentError } from '@assistant-ui/react';

import { blocksSend, failureFor } from '../../lib/chat/failure';
import { messageNotSentForAdmissionRefusal } from './stylistAgent';

function httpError(status: number, payload: unknown): Error & { status: number; payload: unknown } {
  return Object.assign(new Error(`HTTP ${status}: ${JSON.stringify(payload)}`), { status, payload });
}

describe('image admission refusals (#500 AC8)', () => {
  it.each([
    [422, 'image_reference_invalid'],
    [422, 'image_unavailable'],
    [422, 'image_input_unavailable'],
    [503, 'image_service_unavailable'],
  ] as const)('wraps %i %s as the official MessageNotSentError and maps the image failure', (status, code) => {
    const raw = httpError(status, { error: code, detail: 'named by the Agent' });
    const wrapped = messageNotSentForAdmissionRefusal(raw);

    expect(wrapped).toBeInstanceOf(MessageNotSentError);
    expect(isMessageNotSentError(wrapped)).toBe(true);
    expect((wrapped as { status?: number }).status).toBe(status);
    expect((wrapped as { payload?: unknown }).payload).toEqual({ error: code, detail: 'named by the Agent' });

    const failure = failureFor(wrapped);
    if (code === 'image_service_unavailable') {
      expect(failure).toEqual({ kind: 'image_service_unavailable' });
    } else {
      expect(failure).toEqual({ kind: 'image_refused', code });
    }
    // A mapped image refusal leaves the restored draft editable and Send usable.
    expect(blocksSend(failure)).toBe(false);
    // The mapping itself only needs the HTTP status + payload, wrapped or not.
    expect(failureFor(raw)).toEqual(failure);
  });

  it('keeps the existing generic 422/503 routing and leaves those errors raw', () => {
    const invalid = httpError(422, { error: 'invalid_request' });
    expect(messageNotSentForAdmissionRefusal(invalid)).toBe(invalid);
    expect(failureFor(invalid)).toEqual({ kind: 'invalid' });
    // An ordinary invalid admission keeps the composer usable (#549 native
    // runtime: no transcript revision gate stands in front of a new send).
    expect(blocksSend(failureFor(invalid))).toBe(false);

    const unavailable = httpError(503, { error: 'not_configured' });
    expect(messageNotSentForAdmissionRefusal(unavailable)).toBe(unavailable);
    expect(failureFor(unavailable)).toEqual({ kind: 'unavailable' });
    expect(blocksSend(failureFor(unavailable))).toBe(false);
  });

  it('does not wrap an image code under the wrong HTTP status or a status-less error', () => {
    const wrongStatus = httpError(400, { error: 'image_unavailable' });
    expect(messageNotSentForAdmissionRefusal(wrongStatus)).toBe(wrongStatus);
    const noStatus = new TypeError('network');
    expect(messageNotSentForAdmissionRefusal(noStatus)).toBe(noStatus);
    expect(messageNotSentForAdmissionRefusal('plain')).toBe('plain');
  });

  it('keeps run_active reloading natively and client-version refusals on their existing routes', () => {
    const conflict = httpError(409, { error: 'run_active', run_id: 'run-7', status: 'running' });
    expect(messageNotSentForAdmissionRefusal(conflict)).toBe(conflict);
    expect(failureFor(conflict)).toEqual({ kind: 'none' });
    const refusal = httpError(400, {
      error: 'CLIENT_VERSION_UNSUPPORTED', minimum_client_version: 22, received_client_version: 21,
    });
    expect(messageNotSentForAdmissionRefusal(refusal)).toBe(refusal);
    expect(failureFor(refusal).kind).toBe('refusal');
  });

  it('wraps invalid_branch_command / invalid_branch_path so the draft is kept, and maps them honestly', () => {
    for (const code of ['invalid_branch_command', 'invalid_branch_path'] as const) {
      const refusal = httpError(422, { error: code });
      const wrapped = messageNotSentForAdmissionRefusal(refusal);
      expect(wrapped).toBeInstanceOf(MessageNotSentError);
      expect(failureFor(wrapped)).toEqual({ kind: 'branch_invalid' });
      expect(blocksSend(failureFor(wrapped))).toBe(false);
    }
    const conflict = httpError(409, { error: 'idempotency_conflict' });
    expect(messageNotSentForAdmissionRefusal(conflict)).toBe(conflict);
    expect(failureFor(conflict)).toEqual({ kind: 'idempotency_conflict' });
  });
});

describe('terminal RUN_ERROR mapping (#508)', () => {
  it.each([
    'authorization_expired',
    'approval_expired',
    'model_error',
    'storage_error',
    'max_steps',
    'child_failed',
    'internal_error',
  ])('maps the known terminal code %s to generic failed before transport-like message heuristics', (code) => {
    const error = Object.assign(
      new Error('provider stream connection fetch failed while streaming'),
      { code },
    );
    const failure = failureFor(error);
    expect(failure).toEqual({ kind: 'failed' });
    expect(blocksSend(failure)).toBe(false);
  });

  it('keeps the transport-message heuristics for an unknown error code and for a code-less network error', () => {
    expect(failureFor(Object.assign(new TypeError('fetch failed'), { code: 'ECONNRESET' })))
      .toEqual({ kind: 'disconnected' });
    expect(failureFor(new TypeError('network connection lost'))).toEqual({ kind: 'disconnected' });
    expect(failureFor(Object.assign(new Error('provider rejected'), { code: 'not_a_run_code' })))
      .toEqual({ kind: 'failed' });
  });
});
