import type { Interrupt } from '@ag-ui/client';

// The application-owned interrupt helpers that remain after Path A.
//
// Tool approvals belong to the official assistant-ui/AG-UI seam: the official
// `ToolFallback` renders `Allow`/`Deny` and submits the `{approved}` resume,
// and `local-history.ts` attaches the pending-only metadata the seam reads. The
// application only owns the credential park (`anywear:authorization_required`),
// which is not an approval gate: its banner and Continue action are app
// behaviour, and its resume is the empty-object acknowledgement.

/** The reason a credential park carries on the wire. */
export const AUTHORIZATION_INTERRUPT_REASON = 'anywear:authorization_required';

/** The reason an ordinary tool-approval gate carries on the wire. */
export const TOOL_APPROVAL_REASON = 'tool_call';

/** One open interrupt, flattened to the fields the credential banner reads. */
export interface OpenInterrupt {
  /** The public interrupt id. */
  readonly id: string;
  /** `anywear:authorization_required`, or another producer value. */
  readonly reason: string;
  /** The producer's own sentence about what is waiting. */
  readonly message: string;
  /** When the interrupt stops being answerable, ISO-8601, when it stated one. */
  readonly expiresAt: string | null;
  /** The specialist child run the interrupt belongs to, when it named one. */
  readonly subagentRunId: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** Flattens one protocol interrupt into the shape the credential banner reads. */
export function openInterrupt(interrupt: Interrupt): OpenInterrupt {
  return {
    id: interrupt.id,
    reason: textOf(interrupt.reason) ?? '',
    message: textOf(interrupt.message) ?? '',
    expiresAt: textOf(interrupt.expiresAt),
    subagentRunId: textOf(interrupt.subagentRunId),
  };
}

/** Flattens a list, dropping entries without an id and repeated ids. */
export function openInterrupts(interrupts: readonly Interrupt[] | undefined): readonly OpenInterrupt[] {
  if (interrupts === undefined || interrupts.length === 0) return [];
  const open: OpenInterrupt[] = [];
  const seen = new Set<string>();
  for (const interrupt of interrupts) {
    if (!isRecord(interrupt) || typeof interrupt.id !== 'string' || interrupt.id === '') continue;
    if (seen.has(interrupt.id)) continue;
    seen.add(interrupt.id);
    open.push(openInterrupt(interrupt));
  }
  return open;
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
