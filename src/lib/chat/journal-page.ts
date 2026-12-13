import { EventType, type AssistantMessage } from '@ag-ui/client';

/** The fold needs only the payload of each row, in journal order. */
export interface JournalEventLike {
  readonly payload: unknown;
}

export interface JournalMessageState {
  readonly messages: readonly AssistantMessage[];
}

export const EMPTY_JOURNAL_MESSAGES: JournalMessageState = { messages: [] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Only the first non-empty delta gives a block its place in the transcript.
 * A park's snapshot repeats text already in the journal, so it adds nothing.
 */
export function applyJournalEvent(state: JournalMessageState, row: JournalEventLike): JournalMessageState {
  const { payload } = row;
  if (!isRecord(payload) || payload.type !== EventType.TEXT_MESSAGE_CONTENT) return state;
  const { messageId, delta } = payload;
  if (typeof messageId !== 'string' || messageId === '' || typeof delta !== 'string' || delta === '') return state;

  const index = state.messages.findIndex((message) => message.id === messageId);
  if (index === -1) {
    return { messages: [...state.messages, { id: messageId, role: 'assistant', content: delta }] };
  }
  const messages = [...state.messages];
  const previous = messages[index];
  messages[index] = { ...previous, content: (previous.content ?? '') + delta };
  return { messages };
}

export function foldJournalMessages(rows: readonly JournalEventLike[]): readonly AssistantMessage[] {
  return rows.reduce(applyJournalEvent, EMPTY_JOURNAL_MESSAGES).messages;
}

/** The protocol events that end an attempt, including one that parks. */
export function isTerminator(type: unknown): boolean {
  return type === EventType.RUN_FINISHED || type === EventType.RUN_ERROR;
}

/** A resume appends to the same run, so only the last row can still name a park. */
export function isParkedPage(rows: readonly JournalEventLike[]): boolean {
  const last = rows[rows.length - 1]?.payload;
  return isRecord(last) && last.type === EventType.RUN_FINISHED
    && isRecord(last.outcome) && last.outcome.type === 'interrupt';
}
