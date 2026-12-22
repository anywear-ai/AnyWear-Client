import type { ChatThreadSummary } from '../../lib/chat/chat-session-api';

/** The truthful row status derived from `latest_run` only. */
export function runStatusLabel(status: string | null | undefined): string | null {
  switch (status) {
    case 'running':
    case 'waiting_children':
      return 'Working';
    case 'waiting_approval':
      return 'Waiting for your approval';
    case 'awaiting_grant':
      return 'Sign in again to continue';
    case 'failed':
      return 'The last reply failed';
    case 'cancelled':
      return 'Stopped';
    default:
      return null;
  }
}

export function threadStatusLabel(thread: ChatThreadSummary | null): string | null {
  return thread?.latest_run ? runStatusLabel(thread.latest_run.status) : null;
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
