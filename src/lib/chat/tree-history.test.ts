import { describe, expect, it, vi } from 'vitest';

import {
  convertTreeNode,
  createTreeHistoryAdapter,
  loadThreadTree,
  TREE_EPOCH,
  type TreeHistoryDependencies,
} from './tree-history';
import { parseThreadTreePage, threadTreePath, TreeReadError, type ThreadTreeNode } from './tree';
import { ANYWEAR_USER_IMAGE_DATA_PART, withUnavailableUserImages } from './history';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function node(overrides: Partial<ThreadTreeNode> & { nodeId: string }): Record<string, unknown> {
  return {
    node_id: overrides.nodeId,
    parent_id: overrides.parentId ?? null,
    ordinal: overrides.ordinal ?? '1',
    kind: overrides.kind ?? 'user',
    run_id: overrides.runId ?? RUN,
    payload: overrides.payload ?? { version: 1, messages: [] },
    created_at: overrides.createdAt === undefined ? '2026-12-25T00:00:00.000Z' : overrides.createdAt,
  };
}

const USER_NODE = node({
  nodeId: 'U1',
  ordinal: '1',
  kind: 'user',
  payload: {
    version: 1,
    messages: [{
      id: 'U1',
      role: 'user',
      content: [
        { type: 'text', text: 'What should I wear?' },
        {
          type: 'image',
          source: { type: 'url', value: 'anywear-image:img-1' },
          metadata: { anywear: { imageId: 'img-1' } },
        },
      ],
    }],
  },
  createdAt: '2026-12-25T01:02:03.456Z',
});

const ASSISTANT_NODE = node({
  nodeId: 'A1',
  parentId: 'U1',
  ordinal: '2',
  kind: 'assistant',
  payload: {
    version: 1,
    messages: [
      { id: 'r1', role: 'reasoning', content: 'I should check the wardrobe.' },
      {
        id: 'A1',
        role: 'assistant',
        content: 'Wear the warm coat.',
        toolCalls: [{
          id: 'call-1', type: 'function',
          function: { name: 'start_vto', arguments: '{"outfit_id":"outfit-1"}' },
        }],
        metadata: {
          custom: {
            agui: {
              interrupts: [{
                id: 'approval-1', reason: 'tool_call', toolCallId: 'call-1',
                message: 'Run try-on?', expiresAt: '2026-12-25T01:10:00.000Z',
              }],
            },
          },
        },
      },
      { id: 'call-1:result', role: 'tool', toolCallId: 'call-1', content: '{"ok":true}' },
      {
        id: 'img-activity', role: 'activity', activityType: 'anywear.image',
        content: { images: [{ imageId: 'img-1' }] },
      },
    ],
    status: { type: 'complete', reason: 'unknown' },
  },
  createdAt: '2026-12-25T01:02:04.000Z',
});

/** The fixtures are raw HTTP JSON; conversion runs on the parsed camelCase node. */
function parsed(raw: Record<string, unknown>): ThreadTreeNode {
  return parseThreadTreePage({
    thread_id: THREAD, snapshot_ordinal: '1', head_id: null,
    nodes: [raw], next_cursor: null, resume: null,
  }).nodes[0];
}

const U1 = parsed(USER_NODE);
const A1 = parsed(ASSISTANT_NODE);

function deps(responseFor: (url: string, init: RequestInit) => Promise<Response> | Response, extras: Partial<TreeHistoryDependencies> = {}): TreeHistoryDependencies {
  return {
    baseUrl: 'http://localhost:3000',
    clientVersion: 25,
    getThreadId: () => THREAD,
    getAuthToken: async () => 'token',
    getShowThinking: () => true,
    fetch: async (url, init) => responseFor(url, init),
    ...extras,
  };
}

describe('TREE-PAYLOAD-01 pinned conversion of stored nodes', () => {
  it('restores user text/image and assistant reasoning, text, tool call/result, image activity and approvals', () => {
    const user = convertTreeNode(U1, { showThinking: true });
    expect(user.role).toBe('user');
    expect(user.id).toBe('U1');
    expect(user.createdAt).toEqual(new Date('2026-12-25T01:02:03.456Z'));
    expect(user.createdAt).toBeInstanceOf(Date);
    expect(JSON.stringify(user.content)).toContain('What should I wear?');
    const attachments = (user as unknown as { attachments?: unknown[] }).attachments;
    expect(attachments).toHaveLength(1);
    expect(JSON.stringify(attachments)).toContain('img-1');

    const assistant = convertTreeNode(A1, { showThinking: true });
    expect(assistant.role).toBe('assistant');
    expect(assistant.id).toBe('A1');
    expect(assistant.createdAt).toEqual(new Date('2026-12-25T01:02:04.000Z'));
    expect(assistant.status).toEqual({ type: 'complete', reason: 'unknown' });
    const parts = assistant.content as unknown as Array<Record<string, unknown>>;
    expect(parts.some((part) => part.type === 'reasoning' && part.text === 'I should check the wardrobe.')).toBe(true);
    expect(parts.some((part) => part.type === 'text' && part.text === 'Wear the warm coat.')).toBe(true);
    const call = parts.find((part) => part.type === 'tool-call');
    expect(call).toMatchObject({ toolCallId: 'call-1', toolName: 'start_vto', result: { ok: true } });
    expect(call?.approval).toEqual({ id: 'approval-1', prompt: 'Run try-on?' });
    const activity = parts.find((part) => part.type === 'data' && part.name === 'agui-activity/anywear.image');
    expect(activity).toBeDefined();
  });

  it('restores a root #509 task tool call and its result', () => {
    const task = convertTreeNode({
      nodeId: 'A-task', parentId: 'U1', ordinal: '2', kind: 'assistant', runId: RUN,
      payload: {
        version: 1,
        status: { type: 'complete', reason: 'unknown' },
        messages: [
          {
            id: 'A-task', role: 'assistant', content: '',
            toolCalls: [{ id: 'tc-task', type: 'function', function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' } }],
          },
          { id: 'tc-task:result', role: 'tool', toolCallId: 'tc-task', content: 'null' },
        ],
      },
      createdAt: '2026-12-25T00:00:00.000Z',
    }, { showThinking: true });
    const call = (task.content as unknown as Array<Record<string, unknown>>).find((part) => part.type === 'tool-call');
    expect(call).toMatchObject({ toolName: 'task', toolCallId: 'tc-task' });
    expect(call).toHaveProperty('result');
  });

  it('restores a delegated #509 task card with child transcript, reasoning, tool calls, images and a root tool fallback', () => {
    const delegatedMessages: unknown[] = [
      { id: 'root-reasoning', role: 'reasoning', content: 'I will inspect the wardrobe.' },
      { id: 'A-delegated', role: 'assistant', content: 'Let me check your wardrobe.' },
      {
        id: 'task-call-record', role: 'assistant', content: '',
        toolCalls: [{
          id: 'call-task', type: 'function',
          function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' },
        }],
        metadata: { custom: { agui: { subagentParentToolCallIds: { 'child-1': 'call-task' } } } },
      },
      { id: 'child-reasoning', role: 'reasoning', content: 'Search the coat first.', subagentRunId: 'child-1' },
      { id: 'child-text', role: 'assistant', content: 'Found a warm coat.', subagentRunId: 'child-1' },
      {
        id: 'child-tool-record', role: 'assistant', content: '', subagentRunId: 'child-1',
        toolCalls: [{
          id: 'child-tool', type: 'function',
          function: { name: 'query_wardrobe', arguments: '{"query":"coat"}' },
        }],
      },
      {
        id: 'child-tool-result', role: 'tool', toolCallId: 'child-tool',
        content: '{"items":["coat"]}', subagentRunId: 'child-1',
      },
      {
        id: 'child-activity', role: 'activity', activityType: 'anywear.image',
        content: { images: [{ imageId: 'img-child' }] }, subagentRunId: 'child-1',
      },
      { id: 'call-task:result', role: 'tool', toolCallId: 'call-task', content: 'null' },
      {
        id: 'root-images-record', role: 'assistant', content: '',
        toolCalls: [{
          id: 'call-images', type: 'function',
          function: { name: 'show_wardrobe_images', arguments: '{}' },
        }],
      },
      { id: 'call-images:result', role: 'tool', toolCallId: 'call-images', content: '{"images":[]}' },
      {
        id: 'root-activity', role: 'activity', activityType: 'anywear.image',
        content: { images: [{ imageId: 'img-root' }] },
      },
    ];
    const delegatedNode: ThreadTreeNode = {
      nodeId: 'A-delegated', parentId: 'U1', ordinal: '2', kind: 'assistant', runId: RUN,
      payload: {
        version: 1,
        messages: delegatedMessages,
        status: { type: 'complete', reason: 'unknown' },
      },
      createdAt: '2026-12-25T00:00:00.000Z',
    };

    const converted = convertTreeNode(delegatedNode, { showThinking: true });
    expect(converted.role).toBe('assistant');
    expect(converted.id).toBe('A-delegated');
    expect(converted.status).toEqual({ type: 'complete', reason: 'unknown' });
    const parts = converted.content as unknown as Array<Record<string, unknown>>;
    // Root records survive: text, reasoning, a generic tool fallback and the
    // root image activity.
    expect(parts.some((part) => part.type === 'text' && part.text === 'Let me check your wardrobe.')).toBe(true);
    expect(parts.some((part) => part.type === 'reasoning')).toBe(true);
    const fallback = parts.find((part) => part.type === 'tool-call' && part.toolName === 'show_wardrobe_images');
    expect(fallback).toBeDefined();
    expect(fallback).toHaveProperty('result');
    expect(parts.some(
      (part) => part.type === 'data' && part.name === 'agui-activity/anywear.image'
        && JSON.stringify(part).includes('img-root'),
    )).toBe(true);

    // The task tool-call part carries the nested child transcript, so the
    // official TaskCard (which requires part.messages) composes after reload.
    const task = parts.find((part) => part.type === 'tool-call' && part.toolName === 'task');
    expect(task).toBeDefined();
    expect(task).toHaveProperty('result');
    const children = task!.messages as Array<Record<string, unknown>> | undefined;
    expect(Array.isArray(children)).toBe(true);
    expect(children!.length).toBeGreaterThan(0);
    const childAssistant = children!.find((message) => message.role === 'assistant');
    expect(childAssistant).toBeDefined();
    const childParts = childAssistant!.content as unknown as Array<Record<string, unknown>>;
    expect(childParts.some((part) => part.type === 'text' && part.text === 'Found a warm coat.')).toBe(true);
    const childTool = childParts.find((part) => part.type === 'tool-call' && part.toolName === 'query_wardrobe');
    expect(childTool).toBeDefined();
    expect(childTool).toHaveProperty('result');
    expect(childParts.some((part) => part.type === 'reasoning')).toBe(true);
    expect(childParts.some(
      (part) => part.type === 'data' && part.name === 'agui-activity/anywear.image'
        && JSON.stringify(part).includes('img-child'),
    )).toBe(true);

    // showThinking=false hides the reasoning records on both levels while the
    // task card's transcript and tool calls remain.
    const withoutThinking = convertTreeNode(delegatedNode, { showThinking: false });
    const noThinkParts = withoutThinking.content as unknown as Array<Record<string, unknown>>;
    expect(noThinkParts.some((part) => part.type === 'reasoning')).toBe(false);
    const noThinkTask = noThinkParts.find((part) => part.type === 'tool-call' && part.toolName === 'task');
    expect(JSON.stringify(noThinkTask)).not.toContain('"type":"reasoning"');
    expect(JSON.stringify(noThinkTask)).toContain('Found a warm coat.');

    // Without the stored parent-link metadata the same mixed records still
    // convert to exactly one root message (fromAgUiMessages path), but the
    // child-scoped records are quarantined and the task part has no transcript.
    const withoutLinks = delegatedMessages.map((record) => {
      const entry = record as Record<string, unknown>;
      return entry.id === 'task-call-record' ? { ...entry, metadata: undefined } : record;
    });
    const plain = convertTreeNode({
      ...delegatedNode,
      payload: { ...delegatedNode.payload, messages: withoutLinks },
    }, { showThinking: true });
    const plainParts = plain.content as unknown as Array<Record<string, unknown>>;
    const plainTask = plainParts.find((part) => part.type === 'tool-call' && part.toolName === 'task');
    expect(plainTask).toBeDefined();
    expect(plainTask!.messages).toBeUndefined();
    expect(JSON.stringify(plain.content)).not.toContain('Found a warm coat.');
  });

  it('TREE-PAYLOAD-ORDER-01 preserves the interleaved wire order around the task card on reload', () => {
    const orderedMessages: unknown[] = [
      { id: 'root-reasoning-order', role: 'reasoning', content: 'I will inspect the wardrobe.' },
      {
        id: 'A-order', role: 'assistant', content: '',
        toolCalls: [{
          id: 'call-task', type: 'function',
          function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' },
        }],
        metadata: { custom: { agui: { subagentParentToolCallIds: { 'child-1': 'call-task' } } } },
      },
      {
        id: 'A-order-task-result', role: 'tool', toolCallId: 'call-task', content: 'null',
      },
      { id: 'A-order-text-a', role: 'assistant', content: 'Let me check your wardrobe.' },
      {
        id: 'root-image-order', role: 'activity', activityType: 'anywear.image',
        content: { images: [{ imageId: 'img-root' }] },
      },
      { id: 'A-order-text-b', role: 'assistant', content: 'Wear the warm coat with the boots.' },
      // Child-scoped groups follow the root records (the Agent payload shape),
      // each internally in the same wire interleaving.
      { id: 'child-reasoning-order', role: 'reasoning', content: 'Search the coat first.', subagentRunId: 'child-1' },
      { id: 'child-text-order', role: 'assistant', content: 'Found a warm coat.', subagentRunId: 'child-1' },
      {
        id: 'child-tool-order', role: 'assistant', content: '', subagentRunId: 'child-1',
        toolCalls: [{
          id: 'child-tool', type: 'function',
          function: { name: 'query_wardrobe', arguments: '{"query":"coat"}' },
        }],
      },
      {
        id: 'child-tool-result-order', role: 'tool', toolCallId: 'child-tool',
        content: '{"items":["coat"]}', subagentRunId: 'child-1',
      },
      {
        id: 'child-image-order', role: 'activity', activityType: 'anywear.image',
        content: { images: [{ imageId: 'img-child' }] }, subagentRunId: 'child-1',
      },
      {
        id: 'child-trailing-order', role: 'assistant',
        content: 'The warm coat is ready to style.', subagentRunId: 'child-1',
      },
    ];
    const converted = convertTreeNode({
      nodeId: 'A-order', parentId: 'U1', ordinal: '2', kind: 'assistant', runId: RUN,
      payload: {
        version: 1,
        messages: orderedMessages,
        status: { type: 'complete', reason: 'unknown' },
      },
      createdAt: '2026-12-25T00:00:00.000Z',
    }, { showThinking: true });
    expect(converted.role).toBe('assistant');
    expect(converted.id).toBe('A-order');
    const shapeOf = (content: unknown): string[] =>
      (content as Array<Record<string, unknown>>).map((part) => {
        if (part.type === 'tool-call') return `tool:${String(part.toolName)}`;
        if (part.type === 'text') return `text:${String(part.text)}`;
        if (part.type === 'data') return `data:${String(part.name)}`;
        return String(part.type);
      });
    const parts = converted.content as unknown as Array<Record<string, unknown>>;
    // The pinned converter folds adjacent assistant records in payload order
    // and appends an activity at its wire position; no local reordering.
    expect(shapeOf(converted.content)).toEqual([
      'reasoning',
      'tool:task',
      'text:Let me check your wardrobe.',
      'data:agui-activity/anywear.image',
      'text:Wear the warm coat with the boots.',
    ]);
    const task = parts.find((part) => part.type === 'tool-call' && part.toolName === 'task');
    expect(task).toBeDefined();
    expect(task).toHaveProperty('result');
    const children = task!.messages as Array<Record<string, unknown>> | undefined;
    expect(children).toHaveLength(1);
    expect(children![0]!.role).toBe('assistant');
    // Child records keep their own wire order: text, image, trailing text
    // (with the child reasoning and tool call/result at their positions).
    expect(shapeOf(children![0]!.content)).toEqual([
      'reasoning',
      'text:Found a warm coat.',
      'tool:query_wardrobe',
      'data:agui-activity/anywear.image',
      'text:The warm coat is ready to style.',
    ]);
    expect(JSON.stringify(children![0])).toContain('img-child');
    expect(JSON.stringify(children![0])).toContain('coat');
  });

  it('ignores malformed subagent parent-link metadata and keeps the plain pinned conversion', () => {
    const links = {
      'child-bad-1': 123,
      'child-bad-2': '',
      '': 'call-task',
    };
    const converted = convertTreeNode({
      nodeId: 'A-malformed-links', parentId: 'U1', ordinal: '2', kind: 'assistant', runId: RUN,
      payload: {
        version: 1,
        status: { type: 'complete', reason: 'unknown' },
        messages: [
          {
            id: 'A-malformed-links', role: 'assistant', content: 'Root answer.',
            toolCalls: [{
              id: 'call-task', type: 'function',
              function: { name: 'task', arguments: '{}' },
            }],
            metadata: { custom: { agui: { subagentParentToolCallIds: links } } },
          },
          { id: 'child-text', role: 'assistant', content: 'Child secret.', subagentRunId: 'child-1' },
        ],
      },
      createdAt: '2026-12-25T00:00:00.000Z',
    }, { showThinking: true });
    const parts = converted.content as unknown as Array<Record<string, unknown>>;
    const task = parts.find((part) => part.type === 'tool-call' && part.toolName === 'task');
    expect(task).toBeDefined();
    expect(task!.messages).toBeUndefined();
    expect(JSON.stringify(converted.content)).not.toContain('Child secret.');
  });

  it.each([
    [{ type: 'complete', reason: 'unknown' }, { type: 'complete', reason: 'unknown' }],
    [{ type: 'incomplete', reason: 'cancelled' }, { type: 'incomplete', reason: 'cancelled' }],
    [{ type: 'incomplete', reason: 'error' }, { type: 'incomplete', reason: 'error' }],
    [{ type: 'incomplete', reason: 'error', error: 'timeout' }, { type: 'incomplete', reason: 'error', error: 'timeout' }],
  ])('sets the assistant terminal status explicitly from the payload (%o)', (status, expected) => {
    const converted = convertTreeNode({
      ...A1,
      payload: { version: 1, messages: [{ id: 'A1', role: 'assistant', content: 'Partial' }], status: status as never },
    }, { showThinking: true });
    expect(converted.status).toEqual(expected);
  });

  it('uses a real Date from created_at and the fixed epoch for an absent or invalid timestamp', () => {
    const valid = convertTreeNode(A1, { showThinking: true });
    expect(valid.createdAt).toBeInstanceOf(Date);
    for (const createdAt of [null, 'not-a-date']) {
      const converted = convertTreeNode({
        ...A1, createdAt,
      }, { showThinking: true });
      expect(converted.createdAt).toEqual(TREE_EPOCH);
    }
  });

  it('throws concretely when one node does not convert to exactly one native message', () => {
    const twoMessages = {
      ...U1,
      payload: {
        version: 1,
        messages: [
          { id: 'u', role: 'user', content: 'one' },
          { id: 'a', role: 'assistant', content: 'two' },
        ],
      },
    };
    expect(() => convertTreeNode(twoMessages as unknown as ThreadTreeNode, { showThinking: true }))
      .toThrow(/converted to 2 native messages/);
  });

  it('honours showThinking=false like the live runtime while still binding identity and status', () => {
    const converted = convertTreeNode(A1, { showThinking: false });
    const parts = converted.content as unknown as Array<Record<string, unknown>>;
    expect(parts.some((part) => part.type === 'reasoning')).toBe(false);
    expect(parts.some((part) => part.type === 'text')).toBe(true);
    expect(converted.id).toBe('A1');
    expect(converted.status).toEqual({ type: 'complete', reason: 'unknown' });
  });
});

describe('the real history adapter reads the tree', () => {
  it('pages until next_cursor is null, preserves ascending ordinal and sends the client version', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const tree = await loadThreadTree(deps((url, init) => {
      calls.push({ url, init });
      const after = new URL(url).searchParams.get('after');
      if (after === null) {
        return json({
          thread_id: THREAD, snapshot_ordinal: '3', head_id: 'A1',
          nodes: [ASSISTANT_NODE, USER_NODE],
          next_cursor: 'cursor-2', resume: null,
        });
      }
      expect(after).toBe('cursor-2');
      return json({
        thread_id: THREAD, snapshot_ordinal: '3', head_id: 'A1',
        nodes: [node({
          nodeId: 'A2', parentId: 'U1', ordinal: '3', kind: 'assistant',
          payload: { version: 1, messages: [{ id: 'A2', role: 'assistant', content: 'Alternative.' }], status: { type: 'incomplete', reason: 'cancelled' } },
        })],
        next_cursor: null, resume: null,
      });
    }));

    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe(`http://localhost:3000${threadTreePath(THREAD, null)}`);
    expect(calls[1].url).toBe(`http://localhost:3000${threadTreePath(THREAD, 'cursor-2')}`);
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get('x-anywear-client-version')).toBe('25');
    expect(headers.get('authorization')).toBe('Bearer token');

    expect(tree.headId).toBe('A1');
    expect(tree.resume).toBeNull();
    expect(tree.repository.headId).toBe('A1');
    expect(tree.repository.messages.map(({ message }) => message.id)).toEqual(['U1', 'A1', 'A2']);
    expect(tree.repository.messages.map(({ parentId }) => parentId)).toEqual([null, 'U1', 'U1']);
    expect(tree.repository.messages[2].message.status).toEqual({ type: 'incomplete', reason: 'cancelled' });
  });

  it('returns unstable_resume only when the first page names an active run, and the writers are no-ops', async () => {
    const fetch = vi.fn(async () => json({
      thread_id: THREAD, snapshot_ordinal: '1', head_id: 'U1',
      nodes: [USER_NODE], next_cursor: null,
      resume: { run_id: RUN, status: 'waiting_approval', last_event_seq: 17 },
    }));
    const adapter = createTreeHistoryAdapter(deps(() => fetch()));
    const loaded = await adapter.load();
    expect(loaded.unstable_resume).toBe(true);
    expect(loaded.headId).toBe('U1');
    expect(loaded.messages).toHaveLength(1);

    const callsAfterLoad = fetch.mock.calls.length;
    await adapter.append({ parentId: null, message: loaded.messages[0].message });
    await adapter.update?.({ parentId: null, message: loaded.messages[0].message });
    await adapter.delete?.([{ parentId: null, message: loaded.messages[0].message }]);
    expect(fetch.mock.calls.length).toBe(callsAfterLoad);
  });

  it('discards an invalid tree cursor and starts exactly one fresh load', async () => {
    const afters: Array<string | null> = [];
    let fresh = 0;
    const tree = await loadThreadTree(deps((url) => {
      const after = new URL(url).searchParams.get('after');
      afters.push(after);
      if (after === null) {
        fresh += 1;
        if (fresh === 2) {
          return json({
            thread_id: THREAD, snapshot_ordinal: '1', head_id: 'A1',
            nodes: [ASSISTANT_NODE], next_cursor: null, resume: null,
          });
        }
        return json({
          thread_id: THREAD, snapshot_ordinal: '2', head_id: 'U1',
          nodes: [USER_NODE], next_cursor: 'stale', resume: null,
        });
      }
      if (after === 'stale') return json({ error: 'invalid_tree_cursor' }, 400);
      return json({
        thread_id: THREAD, snapshot_ordinal: '1', head_id: 'A1',
        nodes: [ASSISTANT_NODE], next_cursor: null, resume: null,
      });
    }));
    expect(afters).toEqual([null, 'stale', null]);
    expect(tree.headId).toBe('A1');
    expect(tree.repository.messages.map(({ message }) => message.id)).toEqual(['A1']);
  });

  it('raises TreeReadError and calls onNotFound for a 404; a second bad cursor is not retried forever', async () => {
    const onNotFound = vi.fn();
    await expect(loadThreadTree(deps(() => json({ error: 'not_found' }, 404), { onNotFound })))
      .rejects.toMatchObject({ name: 'TreeReadError', status: 404, code: 'not_found' });
    expect(onNotFound).toHaveBeenCalledTimes(1);

    let calls = 0;
    await expect(loadThreadTree(deps((url) => {
      calls += 1;
      const after = new URL(url).searchParams.get('after');
      if (after === null) {
        return json({
          thread_id: THREAD, snapshot_ordinal: '2', head_id: 'U1',
          nodes: [USER_NODE], next_cursor: 'stale', resume: null,
        });
      }
      return json({ error: 'invalid_tree_cursor' }, 400);
    }))).rejects.toBeInstanceOf(TreeReadError);
    expect(calls).toBe(4);
  });

  it('returns the empty repository for a draft 404 while a persisted thread 404 still reports missing', async () => {
    const onNotFound = vi.fn();
    let canHaveHistory = false;
    const adapter = createTreeHistoryAdapter(deps(() => json({ error: 'not_found' }, 404), {
      hasConversation: () => canHaveHistory,
      onNotFound,
    }));
    await expect(adapter.load()).resolves.toEqual({ messages: [], headId: null });
    expect(onNotFound).not.toHaveBeenCalled();

    canHaveHistory = true;
    await expect(adapter.load()).rejects.toMatchObject({ name: 'TreeReadError', status: 404 });
    expect(onNotFound).toHaveBeenCalledTimes(1);
  });

  it('parses defensively and refuses malformed node payloads', () => {
    expect(() => parseThreadTreePage({ nodes: [{ node_id: 'x', ordinal: '1', kind: 'user', run_id: RUN, payload: { version: 1, messages: [] }, parent_id: null }] }))
      .not.toThrow();
    expect(() => parseThreadTreePage({ nodes: [{ node_id: 'x', ordinal: '1', kind: 'assistant', run_id: RUN, payload: { version: 1, messages: [] }, parent_id: null }] }))
      .toThrow(/no terminal status/);
    expect(() => parseThreadTreePage({ nodes: [{ node_id: 'x', ordinal: '1', kind: 'activity', run_id: RUN, payload: { version: 1, messages: [] } }] }))
      .toThrow(/identity|kind/);
    expect(() => parseThreadTreePage({ nodes: [{ node_id: 'x', parent_id: 'x', ordinal: '1', kind: 'user', run_id: RUN, payload: { version: 1, messages: [] } }] }))
      .toThrow(/own parent/);
  });
});

describe('the #500 image-placeholder repair is presentation-only', () => {
  it('keeps the message identity and replaces only the failed image attachment with a data part', () => {
    const message = {
      id: 'U1',
      role: 'user',
      content: 'Hi',
      attachments: [{
        id: 'att-1',
        type: 'image',
        content: [{ type: 'image', image: 'anywear-image:img-1' }],
      }],
    };
    const repaired = withUnavailableUserImages([message], new Set(['img-1']));
    expect(repaired).toHaveLength(1);
    const repairedMessage = repaired[0] as unknown as {
      readonly id: string; readonly role: string; readonly content: unknown; readonly attachments?: unknown;
    };
    expect(repairedMessage).toMatchObject({ id: 'U1', role: 'user' });
    expect(repairedMessage.attachments).toBeUndefined();
    expect(repairedMessage.content).toEqual([
      { type: 'text', text: 'Hi' },
      { type: 'data', name: ANYWEAR_USER_IMAGE_DATA_PART, data: { imageId: 'img-1' } },
    ]);
    // No signal/head/parent inputs or outputs: the helper only rewrites parts.
    expect(withUnavailableUserImages([message], new Set())).toEqual([message]);
  });
});
