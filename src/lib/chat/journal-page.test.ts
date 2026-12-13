import { describe, expect, it } from 'vitest';

import {
  applyJournalEvent,
  EMPTY_JOURNAL_MESSAGES,
  foldJournalMessages,
  isParkedPage,
  isTerminator,
  type JournalMessageState,
} from './journal-page';

const row = (payload: unknown) => ({ payload });
const text = (messageId: string, delta: string) => row({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta });
const start = row({ type: 'TOOL_CALL_START', toolCallId: 'c', toolCallName: 'lookup' });
const args = (delta: string) => row({ type: 'TOOL_CALL_ARGS', toolCallId: 'c', delta });
const end = row({ type: 'TOOL_CALL_END', toolCallId: 'c' });
const result = row({ type: 'TOOL_CALL_RESULT', toolCallId: 'c', content: '{"found":true}' });
const park = row({ type: 'RUN_FINISHED', outcome: { type: 'interrupt' } });

describe('journal messages', () => {
  it('joins deltas by id in first-content order, without empty blocks or snapshots', () => {
    const rows = [
      row({ type: 'TEXT_MESSAGE_START', messageId: 'empty' }), row({ type: 'TEXT_MESSAGE_END', messageId: 'empty' }),
      text('b', 'A '), text('a', 'Scarf'), text('b', 'coat'),
      row({ type: 'MESSAGES_SNAPSHOT', messages: [{ role: 'assistant', id: 'old', content: 'older' }] }),
    ];
    expect(foldJournalMessages(rows)).toEqual([
      { role: 'assistant', id: 'b', content: 'A coat' }, { role: 'assistant', id: 'a', content: 'Scarf' },
    ]);
    expect(foldJournalMessages(rows)).toEqual(rows.reduce(applyJournalEvent, EMPTY_JOURNAL_MESSAGES).messages);
    expect(foldJournalMessages([])).toEqual([]);
  });

  it('keeps the identical seed for malformed, empty, lifecycle and unrelated rows', () => {
    const seed = applyJournalEvent(EMPTY_JOURNAL_MESSAGES, text('a', 'kept'));
    const rows = [
      null, true, [], {}, { type: 'TEXT_MESSAGE_CONTENT', messageId: 1, delta: 'x' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a', delta: 1 }, { type: 'TOOL_CALL_START', toolCallId: 'c' },
      { type: 'STATE_DELTA' }, { type: 'STATE_SNAPSHOT' }, { type: 'STEP_STARTED' }, { type: 'RUN_ERROR' },
      { type: 'TEXT_MESSAGE_START' }, { type: 'TEXT_MESSAGE_END' }, { type: 'unknown' },
    ].map(row);
    for (const entry of [...rows, text('', 'x'), text('a', ''), args('x'), end, result, park]) {
      expect(applyJournalEvent(seed, entry)).toBe(seed);
    }
  });

  it('keeps split arguments raw on the named parent and closes without inventing a result', () => {
    const rows = [text('a', 'Look'), text('b', 'Next'), row({ ...start.payload as object, parentMessageId: 'a' }),
      args('{ "item": "co'), args('at" }')];
    const state = rows.reduce(applyJournalEvent, EMPTY_JOURNAL_MESSAGES);
    expect(applyJournalEvent(state, end)).toBe(state);
    expect(state.messages).toEqual([
      { id: 'a', role: 'assistant', content: 'Look', toolCalls: [
        { id: 'c', type: 'function', function: { name: 'lookup', arguments: '{ "item": "coat" }' } },
      ] },
      { id: 'b', role: 'assistant', content: 'Next' },
    ]);
    const settled = applyJournalEvent(state, result);
    expect(settled.messages).toEqual([...state.messages, { role: 'tool', id: 'c:result', toolCallId: 'c', content: '{"found":true}' }]);
    expect(applyJournalEvent(settled, result)).toBe(settled);
  });

  it('continues seeded calls by id, even when results arrive in reverse order', () => {
    const seed: JournalMessageState = { messages: [
      { id: 'a', role: 'assistant', toolCalls: [{ id: 'c', type: 'function', function: { name: 'lookup', arguments: '{' } }] },
      { id: 'b', role: 'assistant', toolCalls: [{ id: 'd', type: 'function', function: { name: 'other', arguments: '' } }] },
    ] };
    const other = row({ type: 'TOOL_CALL_RESULT', toolCallId: 'd', messageId: 'r', content: 'first' });
    expect(applyJournalEvent(seed, start)).toBe(seed);
    const state = [other, args('}'), result].reduce(applyJournalEvent, seed);
    expect(state.messages).toMatchObject([
      { id: 'a', toolCalls: [{ id: 'c', function: { arguments: '{}' } }] }, seed.messages[1],
      { role: 'tool', id: 'r', toolCallId: 'd' }, { role: 'tool', toolCallId: 'c' },
    ]);
    expect(seed.messages[0]).toMatchObject({ toolCalls: [{ function: { arguments: '{' } }] });
  });

  it('accepts parentless custom calls without arguments, with or without a trailing assistant', () => {
    for (const prefix of [[], [text('a', 'Look')]]) {
      expect(foldJournalMessages([...prefix, start, end, result])).toMatchObject([
        { role: 'assistant', toolCalls: [{ id: 'c', function: { name: 'lookup', arguments: '' } }] },
        { role: 'tool', toolCallId: 'c' },
      ]);
    }
  });

  it('distinguishes a final park from a resumed, failed, successful or empty page', () => {
    expect(isTerminator('RUN_FINISHED')).toBe(true);
    expect(isTerminator('RUN_ERROR')).toBe(true);
    expect(isTerminator('STEP_FINISHED')).toBe(false);
    expect(isParkedPage([text('a', 'Look'), park])).toBe(true);
    expect(isParkedPage([])).toBe(false);
    for (const tail of [null, { type: 'RUN_STARTED' }, { type: 'RUN_ERROR' }, { type: 'RUN_FINISHED' },
      { type: 'RUN_FINISHED', outcome: { type: 'success' } }]) {
      expect(isParkedPage([park, row(tail)])).toBe(false);
    }
  });
});
