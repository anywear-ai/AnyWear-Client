// The terminal-success reload path (#509): a delegated run has no
// MESSAGES_SNAPSHOT, so the canonical read is the journal fold. The fold must
// keep the standard optional `subagentRunId` attribution the Agent wire
// already carries so the existing map-aware converter nests the child under
// the root `task` call instead of joining its text into the root reply.
import { describe, expect, it } from 'vitest';
import type { ThreadMessage, ToolCallMessagePart } from '@assistant-ui/react';

import { AnyWearChatAgent } from '../../lib/chat/agent-adapter';
import { foldJournalMessages } from '../../lib/chat/journal-page';
import type { ChatImageUrlLookup } from '../../lib/chat/image-service';
import { buildConversationHistory, subagentParentLinks } from './stylistHistory';

const BASE = 'https://api.example.test';
const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';

function seq(body: Record<string, unknown>, at: number): Record<string, unknown> {
  return { ...body, metadata: { anywear: { seq: at } } };
}

/**
 * The target `deepagents-v1` wire for one terminal-success delegated turn:
 * root preamble, task call, attributed child text/reasoning/tool, child
 * finish, transport-only task result, root final text and a root
 * `anywear.image` activity.
 */
function delegatedTerminalEvents(): Record<string, unknown>[] {
  let at = 0;
  const event = (body: Record<string, unknown>) => seq(body, (at += 1));
  const child = { subagentRunId: 'child-1' };
  return [
    event({ type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    event({ type: 'TEXT_MESSAGE_START', messageId: 'root-1', role: 'assistant' }),
    event({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'root-1', delta: 'Let me check your wardrobe.' }),
    event({ type: 'TEXT_MESSAGE_END', messageId: 'root-1' }),
    event({ type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: 'root-1' }),
    event({
      type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task',
      delta: '{"subagent_type":"wardrobe_scout","description":"look up clothes"}',
    }),
    event({ type: 'TOOL_CALL_END', toolCallId: 'tc-task' }),
    event({
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task', parentMessageId: 'root-1',
    }),
    event({ type: 'REASONING_START', messageId: 'child-reason', ...child }),
    event({ type: 'REASONING_MESSAGE_START', messageId: 'child-reason', ...child }),
    event({ type: 'REASONING_MESSAGE_CONTENT', messageId: 'child-reason', delta: 'Child thought.', ...child }),
    event({ type: 'REASONING_MESSAGE_END', messageId: 'child-reason', ...child }),
    event({ type: 'REASONING_END', messageId: 'child-reason', ...child }),
    event({ type: 'TEXT_MESSAGE_START', messageId: 'child-text', role: 'assistant', ...child }),
    event({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'child-text', delta: 'CHILD CATALOG TEXT', ...child }),
    event({ type: 'TEXT_MESSAGE_END', messageId: 'child-text', ...child }),
    event({
      type: 'TOOL_CALL_START', toolCallId: 'tc-child', toolCallName: 'query_wardrobe',
      parentMessageId: 'child-tool-msg', ...child,
    }),
    event({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc-child', delta: '{}', ...child }),
    event({ type: 'TOOL_CALL_END', toolCallId: 'tc-child', ...child }),
    event({
      type: 'TOOL_CALL_RESULT', toolCallId: 'tc-child', content: '{"items":[]}',
      role: 'tool', messageId: 'tc-child:result', ...child,
    }),
    event({ type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    event({
      type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null',
      role: 'tool', messageId: 'tc-task:result',
    }),
    event({ type: 'TEXT_MESSAGE_START', messageId: 'root-2', role: 'assistant' }),
    event({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'root-2', delta: 'Wear the coat with the boots.' }),
    event({ type: 'TEXT_MESSAGE_END', messageId: 'root-2' }),
    event({
      type: 'ACTIVITY_SNAPSHOT', messageId: 'root-2:image', activityType: 'anywear.image', replace: true,
      content: { version: 1, images: [{ imageId: 'img-1', itemId: 'item-1', name: 'Navy coat' }] },
    }),
    event({ type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
  ];
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function sse(events: readonly Record<string, unknown>[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    status: 200, headers: { 'content-type': 'text/event-stream' },
  });
}

const noImages = (ids: readonly string[]): Promise<ChatImageUrlLookup> => Promise.resolve(
  new Map(ids.map((id) => [id, { status: 'unavailable' as const }] as const)),
);

/** The real adapter's cold rebuild over a transport that serves the real JSON/SSE shapes. */
async function coldRebuild(events: readonly Record<string, unknown>[]) {
  const last = events[events.length - 1] as Record<string, unknown>;
  const lastSeq = (last.metadata as { anywear: { seq: number } }).anywear.seq;
  const agent = new AnyWearChatAgent({
    baseUrl: BASE,
    clientVersion: 21,
    getAuthToken: async () => 'token',
    getDurableRunId: () => RUN,
    getThreadId: () => THREAD,
    getTurnId: () => 'turn-1',
    fetch: async (url, init) => {
      if (url.includes('/events')) {
        if (new Headers(init.headers).get('accept') === 'application/json') {
          return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'succeeded', terminal: true, last_seq: lastSeq, events: [] });
        }
        return sse(events);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    },
  });
  return agent.coldRebuild(RUN);
}

type ConversationMessage = Awaited<ReturnType<typeof buildConversationHistory>>[number];

const assistantMessages = (messages: readonly ConversationMessage[]) =>
  messages.filter((message) => message.role === 'assistant');

const textOf = (message: ConversationMessage): string => {
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap((part) => (part !== null && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
      ? [String((part as { text?: unknown }).text ?? '')]
      : []))
    .join('');
};

function taskPartOf(message: ConversationMessage): ToolCallMessagePart | undefined {
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  return content.find(
    (part): part is ToolCallMessagePart => part !== null && typeof part === 'object'
      && (part as { type?: unknown }).type === 'tool-call'
      && (part as { toolCallId?: unknown }).toolCallId === 'tc-task',
  ) as ToolCallMessagePart | undefined;
}

describe('terminal-success reload of a delegated run (#509)', () => {
  it('keeps the folded child attribution and nests the child under the root task call', async () => {
    const events = delegatedTerminalEvents();
    const read = await coldRebuild(events);

    // The fold keeps the standard optional attribution from the wire payloads.
    const folded = read.messages as unknown as Record<string, unknown>[];
    const childText = folded.find((message) => message.id === 'child-text');
    const childToolOwner = folded.find((message) => (
      Array.isArray(message.toolCalls)
      && (message.toolCalls as Array<{ id: string }>).some((call) => call.id === 'tc-child')
    ));
    const rootText = folded.find((message) => message.id === 'root-1');
    expect(childText?.subagentRunId).toBe('child-1');
    expect(childToolOwner?.subagentRunId).toBe('child-1');
    expect(rootText).not.toHaveProperty('subagentRunId');
    expect(folded.find((message) => message.id === 'tc-child:result')?.subagentRunId).toBe('child-1');
    expect(folded.find((message) => message.id === 'tc-task:result')).not.toHaveProperty('subagentRunId');
    // Same fold over the raw journal rows (no adapter involved).
    expect(foldJournalMessages(events.map((payload) => ({ payload })))).toEqual(read.messages);

    const thread = await buildConversationHistory({
      historyEntries: [],
      currentRunId: RUN,
      currentMessages: read.messages,
      currentParentToolCallIds: subagentParentLinks(read.events),
      showThinking: true,
      resolveImages: noImages,
    });

    const assistants = assistantMessages(thread);
    expect(assistants).toHaveLength(1);
    const root = assistants[0]!;
    // One root reply: preamble + final answer, without the child catalog text
    // or the task's transport-only result.
    expect(textOf(root)).toBe('Let me check your wardrobe.Wear the coat with the boots.');
    expect(textOf(root)).not.toContain('CHILD CATALOG TEXT');
    expect(textOf(root)).not.toContain('null');

    const task = taskPartOf(root);
    expect(task).toBeDefined();
    expect(task!.messages).toHaveLength(1);
    const child = task!.messages![0] as ThreadMessage;
    expect(child.id).toBe('child-1');
    const childContent = (child as unknown as { content: Array<{ type: string; text?: string; toolName?: string; toolCallId?: string; result?: unknown }> }).content;
    expect(childContent.some((part) => part.type === 'text' && part.text === 'CHILD CATALOG TEXT')).toBe(true);
    const childCall = childContent.find((part) => part.type === 'tool-call' && part.toolCallId === 'tc-child');
    expect(childCall).toMatchObject({ toolName: 'query_wardrobe', result: { items: [] } });
    // #528: the settled rebuild keeps the child reasoning as a reasoning part
    // inside the child's own nested message; it is never promoted to the root.
    const childReasoning = childContent.find((part) => part.type === 'reasoning');
    expect(childReasoning).toMatchObject({ text: 'Child thought.' });
    expect(textOf(root)).not.toContain('Child thought.');

    // The root image activity stays on the root reply after the task card.
    // This run's root carries no reasoning row, so the reply is preamble, task
    // call, final text, image.
    const rootContent = (root as unknown as { content: Array<Record<string, any>> }).content;
    const kinds = rootContent.map((part) => (part.type === 'data' ? `data:${part.name}` : part.type));
    expect(kinds).toEqual(['text', 'tool-call', 'text', 'data:agui-activity/anywear.image']);
    const image = rootContent.find((part) => part.type === 'data');
    expect(image).toMatchObject({
      name: 'agui-activity/anywear.image',
      data: { version: 1, images: [{ imageId: 'img-1', itemId: 'item-1', name: 'Navy coat' }] },
    });
  });

  it('does not promote a known child whose parent tool call the fold never saw', async () => {
    // Same wire without the root task call: the known child stays quarantined
    // instead of becoming a second sibling reply.
    const events = delegatedTerminalEvents().filter((event) => (
      !(event.type === 'TOOL_CALL_START' && event.toolCallId === 'tc-task')
      && !(event.type === 'TOOL_CALL_ARGS' && event.toolCallId === 'tc-task')
      && !(event.type === 'TOOL_CALL_END' && event.toolCallId === 'tc-task')
      && !(event.type === 'TOOL_CALL_RESULT' && event.toolCallId === 'tc-task')
    ));
    const read = await coldRebuild(events);
    const thread = await buildConversationHistory({
      historyEntries: [],
      currentRunId: RUN,
      currentMessages: read.messages,
      currentParentToolCallIds: subagentParentLinks(read.events),
      showThinking: true,
      resolveImages: noImages,
    });
    const text = assistantMessages(thread).map(textOf).join('|');
    expect(text).not.toContain('CHILD CATALOG TEXT');
    expect(text).toContain('Let me check your wardrobe.');
    expect(text).toContain('Wear the coat with the boots.');
  });
});
