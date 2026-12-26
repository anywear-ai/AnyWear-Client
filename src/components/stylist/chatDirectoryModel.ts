import type { ChatThreadSummary } from '../../lib/chat/chat-session-api';

/**
 * The truthful row label from `ThreadSummary.latest_reply` alone.
 * `pending` and `running` are one Working state; `failed` and `expired` are
 * "The last reply failed"; `cancelled` is Stopped; complete/no reply is none.
 * Card open/declined/submitted state belongs to the in-thread Agent messages;
 * the directory never reads or infers a Service approval summary.
 */
export function runStatusLabel(status: string | null | undefined): string | null {
  switch (status) {
    case 'pending':
    case 'running':
      return 'Working';
    case 'failed':
    case 'expired':
      return 'The last reply failed';
    case 'cancelled':
      return 'Stopped';
    default:
      return null;
  }
}

export function threadStatusLabel(thread: ChatThreadSummary | null): string | null {
  return thread?.latest_reply ? runStatusLabel(thread.latest_reply.status) : null;
}

/** The row label derives only from the Agent's newest-assistant summary. */
export function conversationRowLabel(thread: ChatThreadSummary): string | null {
  return threadStatusLabel(thread);
}

export type ChatDayGroup = 'Today' | 'Yesterday' | 'Earlier';

export function dayGroupOf(iso: string, now: Date = new Date()): ChatDayGroup {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Earlier';
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(start.getFullYear(), start.getMonth(), start.getDate() - 1);
  if (date.getTime() >= start.getTime()) return 'Today';
  if (date.getTime() >= yesterday.getTime()) return 'Yesterday';
  return 'Earlier';
}

/** Control characters: C0, DEL and C1. Server rename rejects these too. */
export function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** The scalar count (Unicode code points, not UTF-16 units) the server counts. */
export function scalarCount(value: string): number {
  return [...value].length;
}

/**
 * The non-restorable cleanup receipt label. `Cleanup scheduled` is a pending
 * cleanup with a future retry time; the retired `waiting_retention` state is
 * never produced and only maps to the same pending wording defensively.
 */
export function cleanupStateLabel(state: string, nextRetryAt: string | null): string {
  if (state === 'failed') return 'Cleanup failed';
  if (state === 'pending_cleanup' && nextRetryAt !== null) {
    const next = Date.parse(nextRetryAt);
    if (Number.isFinite(next) && next > Date.now()) return 'Cleanup scheduled';
  }
  return 'Cleanup pending';
}
