import { describe, expect, it } from 'vitest';

import {
  applyJournalEvent,
  EMPTY_JOURNAL_MESSAGES,
  foldJournalMessages,
  isParkedPage,
  isTerminator,
  type JournalEventLike,
} from './journal-page';

function content(messageId: string, delta: string): JournalEventLike {
  return { payload: { type: 'TEXT_MESSAGE_CONTENT', messageId, delta } };
}

function block(messageId: string, ...deltas: string[]): JournalEventLike[] {
  return [
    { payload: { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' } },
    ...deltas.map((delta) => content(messageId, delta)),
    { payload: { type: 'TEXT_MESSAGE_END', messageId } },
  ];
}

describe('journal messages', () => {
  it('creates an assistant message from a single content event', () => {
    expect(foldJournalMessages([content('m:0', 'A coat.')])).toEqual([
      { id: 'm:0', role: 'assistant', content: 'A coat.' },
    ]);
  });

  it('keeps three blocks in journal order, not message id order', () => {
    const rows = [...block('z:0', 'A coat.'), ...block('z:1', 'Boots.'), ...block('a:0', 'A scarf.')];
    expect(foldJournalMessages(rows)).toEqual([
      { id: 'z:0', role: 'assistant', content: 'A coat.' },
      { id: 'z:1', role: 'assistant', content: 'Boots.' },
      { id: 'a:0', role: 'assistant', content: 'A scarf.' },
    ]);
  });

  it('appends to the same id without changing the previous state', () => {
    const first = applyJournalEvent(EMPTY_JOURNAL_MESSAGES, content('m', 'A'));
    const next = applyJournalEvent(first, content('m', ' coat.'));
    expect(next.messages).toEqual([{ id: 'm', role: 'assistant', content: 'A coat.' }]);
    expect(first.messages[0].content).toBe('A');
    expect(EMPTY_JOURNAL_MESSAGES.messages).toEqual([]);
  });

  it('gives a block no position until its first non-empty delta', () => {
    expect(foldJournalMessages([content('a', ''), content('b', 'First'), content('a', 'Second')])
      .map((message) => message.id)).toEqual(['b', 'a']);
  });

  it('creates no bubble for a start/end pair without text', () => {
    expect(foldJournalMessages(block('empty'))).toEqual([]);
  });

  it('ignores empty or malformed content and non-record payloads', () => {
    for (const row of [
      content('m', ''), content('', 'text'),
      { payload: { type: 'TEXT_MESSAGE_CONTENT', messageId: 1, delta: 'text' } },
      { payload: { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm', delta: null } },
      { payload: null }, { payload: [] }, { payload: 'text' },
    ]) {
      expect(applyJournalEvent(EMPTY_JOURNAL_MESSAGES, row)).toBe(EMPTY_JOURNAL_MESSAGES);
    }
  });

  it('leaves the state unchanged for snapshots, block boundaries, tools and unknown events', () => {
    const state = applyJournalEvent(EMPTY_JOURNAL_MESSAGES, content('m', 'Text'));
    for (const payload of [
      { type: 'MESSAGES_SNAPSHOT', messages: state.messages }, { type: 'STATE_SNAPSHOT', snapshot: {} },
      { type: 'TEXT_MESSAGE_START', messageId: 'm' }, { type: 'TEXT_MESSAGE_END', messageId: 'm' },
      { type: 'TOOL_CALL_START' }, { type: 'TOOL_CALL_ARGS', delta: '{}' },
      { type: 'TOOL_CALL_END' }, { type: 'TOOL_CALL_RESULT' },
      { type: 'FUTURE_EVENT', messageId: 'm', delta: 'Text' },
    ]) {
      expect(applyJournalEvent(state, { payload })).toBe(state);
    }
  });

  it('produces the same messages incrementally and over the whole page', () => {
    const rows = [content('a', 'A'), content('b', 'Boots.'), content('a', ' coat.')];
    const incremental = rows.reduce(applyJournalEvent, EMPTY_JOURNAL_MESSAGES).messages;
    expect(incremental).toEqual(foldJournalMessages(rows));
    expect(incremental.map((message) => message.content)).toEqual(['A coat.', 'Boots.']);
  });
});

describe('the last journal row', () => {
  const park = { payload: { type: 'RUN_FINISHED', outcome: { type: 'interrupt' } } };

  it('recognises both protocol terminators', () => {
    expect(isTerminator('RUN_FINISHED')).toBe(true);
    expect(isTerminator('RUN_ERROR')).toBe(true);
    expect(isTerminator('RUN_STARTED')).toBe(false);
  });

  it('is parked only when the last row is an interrupting finish', () => {
    expect(isParkedPage([])).toBe(false);
    expect(isParkedPage([content('m', 'Text'), park])).toBe(true);
    for (const payload of [
      { type: 'RUN_FINISHED', outcome: { type: 'success' } },
      { type: 'RUN_ERROR' }, { type: 'RUN_STARTED' }, content('m', 'More').payload,
      { type: 'RUN_FINISHED' }, null,
    ]) {
      expect(isParkedPage([park, { payload }])).toBe(false);
    }
  });
});
