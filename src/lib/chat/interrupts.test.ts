import { describe, expect, it } from 'vitest';

import {
  AUTHORIZATION_INTERRUPT_REASON,
  isAuthorizationInterrupt,
  isExpired,
  openInterrupt,
  openInterrupts,
} from './interrupts';

describe('credential-park interrupts (Path A keeps the app-owned grant only)', () => {
  it('recognises the authorization reason and no tool_call approval', () => {
    const grant = openInterrupt({ id: 'grant-1', reason: AUTHORIZATION_INTERRUPT_REASON });
    expect(isAuthorizationInterrupt(grant)).toBe(true);
    const gate = openInterrupt({ id: 'gate-1', reason: 'tool_call', toolCallId: 'call-1' });
    expect(isAuthorizationInterrupt(gate)).toBe(false);
  });

  it('flattens listed interrupts, drops entries without an id, and dedupes ids', () => {
    const interrupts = openInterrupts([
      { id: 'grant-1', reason: AUTHORIZATION_INTERRUPT_REASON, message: 'sign in', expiresAt: '2030-01-01T00:00:00Z' },
      { id: '', reason: AUTHORIZATION_INTERRUPT_REASON },
      { id: 'grant-1', reason: AUTHORIZATION_INTERRUPT_REASON, message: 'duplicate' },
      { id: 'grant-2', reason: AUTHORIZATION_INTERRUPT_REASON, subagentRunId: 'child-1' },
    ]);
    expect(interrupts).toHaveLength(2);
    expect(interrupts[0]).toMatchObject({
      id: 'grant-1',
      reason: AUTHORIZATION_INTERRUPT_REASON,
      message: 'sign in',
      expiresAt: '2030-01-01T00:00:00Z',
      subagentRunId: null,
    });
    expect(interrupts[1]).toMatchObject({ id: 'grant-2', subagentRunId: 'child-1' });
  });

  it('recognises an expired expiresAt and tolerates absent or malformed values', () => {
    const interrupt = openInterrupt({ id: 'grant-1', reason: AUTHORIZATION_INTERRUPT_REASON });
    expect(isExpired({ ...interrupt, expiresAt: null }, 0)).toBe(false);
    expect(isExpired({ ...interrupt, expiresAt: 'not-a-date' }, Date.parse('2030-01-01T00:00:00Z'))).toBe(false);
    expect(isExpired({ ...interrupt, expiresAt: '2000-01-01T00:00:00Z' }, Date.parse('2030-01-01T00:00:00Z'))).toBe(true);
    expect(isExpired({ ...interrupt, expiresAt: '2030-01-01T00:00:00Z' }, Date.parse('2000-01-01T00:00:00Z'))).toBe(false);
  });
});
