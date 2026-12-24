import { describe, expect, it } from 'vitest';
import { fromAgUiSnapshotMessages } from '@assistant-ui/react-ag-ui';
import type { AssistantMessage, Message } from '@ag-ui/client';

import {
  applyJournalEvent,
  EMPTY_JOURNAL_MESSAGES,
  foldJournalMessages,
  isParkedPage,
  isTerminator,
  type JournalEventLike,
  type JournalMessageState,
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

  it('keeps a reasoning block as the scoped reasoning message the snapshot converter reads (#528)', () => {
    const reasoning = (messageId: string, delta: string, extra: Record<string, unknown> = {}): JournalEventLike => ({
      payload: { type: 'REASONING_MESSAGE_CONTENT', messageId, delta, ...extra },
    });
    const rows: JournalEventLike[] = [
      { payload: { type: 'REASONING_START', messageId: 'r1' } },
      { payload: { type: 'REASONING_MESSAGE_START', messageId: 'r1', role: 'reasoning' } },
      reasoning('r1', 'Check '),
      reasoning('r1', 'the forecast.'),
      { payload: { type: 'REASONING_MESSAGE_END', messageId: 'r1' } },
      { payload: { type: 'REASONING_END', messageId: 'r1' } },
      ...block('m1', 'A warm coat.'),
    ];
    expect(foldJournalMessages(rows)).toEqual([
      { id: 'r1', role: 'reasoning', content: 'Check the forecast.' },
      { id: 'm1', role: 'assistant', content: 'A warm coat.' },
    ]);
    expect(foldJournalMessages([reasoning('child-r', 'Child thought.', { subagentRunId: 'child-1' })])).toEqual([
      { id: 'child-r', role: 'reasoning', content: 'Child thought.', subagentRunId: 'child-1' },
    ]);
    // No row appears before its first non-empty delta; lifecycle rows add nothing.
    expect(applyJournalEvent(EMPTY_JOURNAL_MESSAGES, reasoning('r1', ''))).toBe(EMPTY_JOURNAL_MESSAGES);
    expect(applyJournalEvent(EMPTY_JOURNAL_MESSAGES, {
      payload: { type: 'REASONING_MESSAGE_START', messageId: 'r1', role: 'reasoning' },
    })).toBe(EMPTY_JOURNAL_MESSAGES);
    expect(applyJournalEvent(EMPTY_JOURNAL_MESSAGES, {
      payload: { type: 'REASONING_MESSAGE_CONTENT', messageId: 'r1', delta: 7 },
    })).toBe(EMPTY_JOURNAL_MESSAGES);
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

// The warm-reconnect extension (#473): tool calls routed by id, text and tool
// rows continuing a state seeded at any journal position, and the
// identical-reference guarantee a paint receipt is measured with.
describe('journal messages: the tool call and seeded-state extension', () => {
  const row = (payload: unknown) => ({ payload });
  const text = (messageId: string, delta: string) => row({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta });
  const start = row({ type: 'TOOL_CALL_START', toolCallId: 'c', toolCallName: 'lookup' });
  const args = (delta: string) => row({ type: 'TOOL_CALL_ARGS', toolCallId: 'c', delta });
  const end = row({ type: 'TOOL_CALL_END', toolCallId: 'c' });
  const result = row({ type: 'TOOL_CALL_RESULT', toolCallId: 'c', content: '{"found":true}' });
  const parkRow = row({ type: 'RUN_FINISHED', outcome: { type: 'interrupt' } });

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
    for (const entry of [...rows, text('', 'x'), text('a', ''), args('x'), end, result, parkRow]) {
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
    expect(isParkedPage([text('a', 'Look'), parkRow])).toBe(true);
    expect(isParkedPage([])).toBe(false);
    for (const tail of [null, { type: 'RUN_STARTED' }, { type: 'RUN_ERROR' }, { type: 'RUN_FINISHED' },
      { type: 'RUN_FINISHED', outcome: { type: 'success' } }]) {
      expect(isParkedPage([parkRow, row(tail)])).toBe(false);
    }
  });
});

// #528: the terminal canonical rebuild folds the journal into AG-UI messages
// and hands them to the official converter. A parentless root call must stay a
// root message even when the last assistant the journal painted is a child's.
describe('journal messages: scoped tool-call ownership (#528)', () => {
  const rootReasoningId = '321c01db-0c95-4b5e-9a7a-000000000000:0';
  const childRunId = '0e6cb1e5-62d7-444b-af35-b9252dac2304';
  const child = { subagentRunId: childRunId };
  const row = (payload: unknown): JournalEventLike => ({ payload });

  /** The gate 51548754333 turn: root task call, child text/tool, root reasoning, parentless root call. */
  function delegatedTurn(): JournalEventLike[] {
    return [
      row({ type: 'TEXT_MESSAGE_START', messageId: 'root-preamble:0', role: 'assistant' }),
      row({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'root-preamble:0', delta: 'Let me check your wardrobe.' }),
      row({ type: 'TEXT_MESSAGE_END', messageId: 'root-preamble:0' }),
      row({ type: 'REASONING_MESSAGE_CONTENT', messageId: rootReasoningId, delta: 'I need the wardrobe scout. ', role: 'reasoning' }),
      row({ type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: rootReasoningId }),
      row({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
      row({ type: 'TOOL_CALL_END', toolCallId: 'tc-task' }),
      row({ type: 'SUBAGENT_STARTED', subagentRunId: childRunId, name: 'wardrobe_scout', parentToolCallId: 'tc-task', parentMessageId: rootReasoningId }),
      row({ type: 'TEXT_MESSAGE_START', messageId: 'child-text-a:0', role: 'assistant', ...child }),
      row({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'child-text-a:0', delta: 'Looking in the wardrobe.', ...child }),
      row({ type: 'TEXT_MESSAGE_END', messageId: 'child-text-a:0', ...child }),
      row({ type: 'TEXT_MESSAGE_START', messageId: 'child-text-b:0', role: 'assistant', ...child }),
      row({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'child-text-b:0', delta: 'Checking the catalog.', ...child }),
      row({ type: 'TEXT_MESSAGE_END', messageId: 'child-text-b:0', ...child }),
      row({ type: 'TOOL_CALL_START', toolCallId: 'tc-child-query', toolCallName: 'query_wardrobe', parentMessageId: 'child-text-b:0', ...child }),
      row({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc-child-query', delta: '{"query":"coat"}', ...child }),
      row({ type: 'TOOL_CALL_END', toolCallId: 'tc-child-query', ...child }),
      row({ type: 'TOOL_CALL_RESULT', toolCallId: 'tc-child-query', role: 'tool', messageId: 'tc-child-query:result', content: '{"items":[{"id":"item-1"}]}', ...child }),
      row({ type: 'SUBAGENT_FINISHED', subagentRunId: childRunId }),
      row({ type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', role: 'tool', messageId: 'tc-task:result', content: 'null' }),
      row({ type: 'REASONING_MESSAGE_CONTENT', messageId: rootReasoningId, delta: 'The scout found a coat.', role: 'reasoning' }),
      row({ type: 'TOOL_CALL_START', toolCallId: 'tc-show-images', toolCallName: 'show_wardrobe_images' }),
      row({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc-show-images', delta: '{"itemIds":["item-1"]}' }),
      row({ type: 'TOOL_CALL_END', toolCallId: 'tc-show-images' }),
      row({ type: 'TOOL_CALL_RESULT', toolCallId: 'tc-show-images', role: 'tool', messageId: 'tc-show-images:result', content: '{"images":[{"itemId":"item-1"}]}' }),
      row({ type: 'TEXT_MESSAGE_START', messageId: 'root-final:0', role: 'assistant' }),
      row({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'root-final:0', delta: 'Here is the coat.' }),
      row({ type: 'TEXT_MESSAGE_END', messageId: 'root-final:0' }),
    ];
  }

  type ConvertedPart = { readonly type?: unknown; readonly toolCallId?: unknown; readonly toolName?: unknown; readonly messages?: unknown };
  function toolCallPartsOf(messages: readonly unknown[]): ConvertedPart[] {
    const parts: ConvertedPart[] = [];
    for (const message of messages) {
      const content = (message as { readonly content?: unknown } | null)?.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (part === null || typeof part !== 'object') continue;
        const candidate = part as ConvertedPart;
        if (candidate.type === 'tool-call') parts.push(candidate);
      }
    }
    return parts;
  }
  const toolCallIdsOf = (messages: readonly unknown[]) => toolCallPartsOf(messages).map((part) => part.toolCallId);
  const assistantsOf = (messages: readonly Message[]) => messages.filter(
    (message): message is AssistantMessage => message.role === 'assistant',
  );

  it('keeps a parentless root call on a root assistant and out of the child task transcript', () => {
    const events = delegatedTurn();
    const folded = foldJournalMessages(events);
    const owners = assistantsOf(folded).filter((message) => (
      message.toolCalls?.some((call) => call.id === 'tc-show-images')
    ));
    expect(owners).toHaveLength(1);
    expect(owners[0]?.subagentRunId).toBeUndefined();
    expect(owners[0]?.id).toBe(rootReasoningId);
    const childAssistant = assistantsOf(folded).find((message) => (
      message.id === 'child-text-b:0' && message.subagentRunId === childRunId
    ));
    expect(childAssistant?.toolCalls?.map((call) => call.id)).toEqual(['tc-child-query']);

    const thread = fromAgUiSnapshotMessages(folded, {
      showThinking: true,
      joinAdjacentAssistantMessages: true,
    }, new Map([[childRunId, 'tc-task']]));
    const rootParts = toolCallPartsOf(thread);
    expect(toolCallIdsOf(thread)).toEqual(expect.arrayContaining(['tc-task', 'tc-show-images']));
    const task = rootParts.find((part) => part.toolCallId === 'tc-task');
    expect(task).toBeDefined();
    const nested = Array.isArray(task?.messages) ? task.messages : [];
    expect(toolCallIdsOf(nested)).toEqual(['tc-child-query']);
    expect(rootParts.find((part) => part.toolCallId === 'tc-show-images')).toMatchObject({
      toolName: 'show_wardrobe_images',
    });
  });

  it('opens a child-scoped message for a child call with no same-scope parent', () => {
    const folded = foldJournalMessages([
      row({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'root-reply', delta: 'Root reply.' }),
      row({ type: 'TOOL_CALL_START', toolCallId: 'tc-child', toolCallName: 'query_wardrobe', ...child }),
      row({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc-child', delta: '{}', ...child }),
      row({ type: 'TOOL_CALL_END', toolCallId: 'tc-child', ...child }),
      row({ type: 'TOOL_CALL_RESULT', toolCallId: 'tc-child', role: 'tool', messageId: 'tc-child:result', content: '{"items":[]}', ...child }),
    ]);
    expect(folded).toEqual([
      { id: 'root-reply', role: 'assistant', content: 'Root reply.' },
      {
        id: 'call:tc-child', role: 'assistant', subagentRunId: childRunId,
        toolCalls: [{ id: 'tc-child', type: 'function', function: { name: 'query_wardrobe', arguments: '{}' } }],
      },
      { id: 'tc-child:result', role: 'tool', toolCallId: 'tc-child', content: '{"items":[]}', subagentRunId: childRunId },
    ]);
    expect(folded[0]).not.toHaveProperty('toolCalls');
  });

  it('does not reuse another scope owner for a scoped call with the same toolCallId', () => {
    const seed: JournalMessageState = { messages: [{
      id: 'root-owner', role: 'assistant', content: 'Root text.',
      toolCalls: [{ id: 'tc-shared', type: 'function', function: { name: 'root_tool', arguments: '{}' } }],
    }] };
    const next = applyJournalEvent(seed, row({
      type: 'TOOL_CALL_START', toolCallId: 'tc-shared', toolCallName: 'child_tool', ...child,
    }));
    expect(next.messages).toEqual([
      seed.messages[0],
      {
        id: 'call:tc-shared', role: 'assistant', subagentRunId: childRunId,
        toolCalls: [{ id: 'tc-shared', type: 'function', function: { name: 'child_tool', arguments: '' } }],
      },
    ]);
  });
});
