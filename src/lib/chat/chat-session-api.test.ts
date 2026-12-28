import { describe, expect, it, vi } from 'vitest';

import {
  ChatMessagesClient,
  ChatSessionClient,
  ChatSessionError,
  clipGarmentPreviewName,
  parseAdmissionReceipt,
  parseHistoryPage,
  parseImageActivityImages,
  parseMessageView,
  parseReplyView,
  parseStopReceipt,
  parseThreadSummary,
  isTerminalAssistantStatus,
  conversationsEnabledFromCapabilities,
} from './chat-session-api';
import { RESERVED_PROPOSAL_TOOL_NAMES } from './structured-proposals';

const THREAD = '11111111-1111-4111-8111-111111111111';
const REPLY = '22222222-2222-4222-8222-222222222222';
const MESSAGE = '33333333-3333-4333-8333-333333333333';
const SUMMARY = {
  thread_id: THREAD,
  title: 'A rainy weekend outfit',
  title_source: 'auto',
  title_version: 3,
  created_at: '2026-12-22T10:00:00.000Z',
  last_activity_at: '2026-12-22T11:00:00.000Z',
  default_head_id: MESSAGE,
  latest_reply: { reply_id: REPLY, assistant_message_id: MESSAGE, status: 'running', terminal: false },
};

const MESSAGE_VIEW = {
  message_id: MESSAGE,
  parent_id: null,
  role: 'assistant',
  status: 'running',
  parts: [
    { type: 'text', text: 'Hello' },
    { type: 'image', image_id: '44444444-4444-4444-8444-444444444444', mime_type: 'image/webp', width: 1024, height: 1024, alt: null },
    { type: 'task_card', task_id: 'task-1', title: 'Wardrobe scout', subagent_type: 'wardrobe_scout', state: 'done', children: [{ role: 'assistant', text: 'One match', state: 'done' }] },
    { type: 'action', action_id: '55555555-5555-4555-8555-555555555555', kind: 'vto.start', state: 'open', disclosed_cost: { credits: 1, label: 'one daily AI credit' }, summary: 'Try on the weekend outfit.' },
    { type: 'tool_call', tool_call_id: 'call-1', name: 'query_wardrobe', args: { tag: 'rain' } },
    { type: 'tool_result', tool_call_id: 'call-1', name: 'query_wardrobe', text: 'Two coats', state: 'done' },
    { type: 'tool_call', tool_call_id: 'call-2', name: 'get_weather', args: null, args_truncated: true },
    { type: 'unknown-from-a-later-version', whatever: true },
  ],
  version: 4,
  reply_id: REPLY,
  created_at: '2026-12-22T11:00:00.000Z',
  terminal_at: null,
  error_code: null,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function messagesClient(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  return new ChatMessagesClient({
    baseUrl: 'http://agent.test/',
    clientVersion: 28,
    getAuthToken: async () => 'token',
    fetch: fetchImpl,
  });
}

describe('#559 checkpoint DTO parsing', () => {
  it('parses the ThreadSummary and rejects an incomplete one', () => {
    expect(parseThreadSummary(SUMMARY)).toMatchObject({
      thread_id: THREAD,
      title: 'A rainy weekend outfit',
      default_head_id: MESSAGE,
      latest_reply: { reply_id: REPLY, assistant_message_id: MESSAGE, status: 'running', terminal: false },
    });
    expect(parseThreadSummary({ thread_id: THREAD })).toBeNull();
    const noReply = parseThreadSummary({ ...SUMMARY, latest_reply: null });
    expect(noReply?.latest_reply).toBeNull();
    expect(parseThreadSummary({ ...SUMMARY, latest_reply: { reply_id: REPLY } })?.latest_reply).toBeNull();
    expect(parseThreadSummary({ ...SUMMARY, title: null })?.title).toBe('New chat');
  });

  it('parses every allowlisted part, drops unknown parts and keeps the server version', () => {
    const view = parseMessageView(MESSAGE_VIEW);
    expect(view).not.toBeNull();
    expect(view?.version).toBe(4);
    expect(view?.reply_id).toBe(REPLY);
    expect(view?.parts.map((part) => part.type)).toEqual([
      'text', 'image', 'task_card', 'action', 'tool_call', 'tool_result', 'tool_call',
    ]);
    expect(view?.parts[3]).toEqual({
      type: 'action',
      action_id: '55555555-5555-4555-8555-555555555555',
      kind: 'vto.start',
      state: 'open',
      disclosed_cost: { credits: 1, label: 'one daily AI credit' },
      summary: 'Try on the weekend outfit.',
      legacy: false,
      effect_id: null,
    });
    expect(view?.parts[4]).toEqual({
      type: 'tool_call', tool_call_id: 'call-1', name: 'query_wardrobe', args: { tag: 'rain' }, args_truncated: false,
    });
    expect(view?.parts[5]).toEqual({
      type: 'tool_result', tool_call_id: 'call-1', name: 'query_wardrobe', text: 'Two coats', state: 'done',
    });
    // A bounded task card has at most one assistant-only child.
    const taskCard = view?.parts[2] as { children?: unknown[] } | undefined;
    expect(taskCard?.children).toHaveLength(1);
    expect(view?.parts[2]).toMatchObject({ type: 'task_card', subagent_type: 'wardrobe_scout' });
    expect(parseMessageView({ ...MESSAGE_VIEW, role: 'system' })).toBeNull();
    expect(parseMessageView({ ...MESSAGE_VIEW, version: undefined })).toBeNull();
    // The optional bounded subagent type is preserved when valid and absent
    // fields never make a task card.
    const withoutSubagent = parseMessageView({
      ...MESSAGE_VIEW,
      parts: [{
        type: 'task_card', task_id: 't', title: 'Check', state: 'done', children: [],
      }],
    });
    expect(withoutSubagent?.parts[0]).toMatchObject({ type: 'task_card', subagent_type: null });
    const overlongSubagent = parseMessageView({
      ...MESSAGE_VIEW,
      parts: [{
        type: 'task_card', task_id: 't', title: 'Check', subagent_type: `a${'x'.repeat(64)}`, state: 'done', children: [],
      }],
    });
    expect(overlongSubagent?.parts[0]).toMatchObject({ type: 'task_card', subagent_type: null });
    const freeTextSubagent = parseMessageView({
      ...MESSAGE_VIEW,
      parts: [{
        type: 'task_card', task_id: 't', title: 'Check', subagent_type: 'Wardrobe Scout', state: 'done', children: [],
      }],
    });
    expect(freeTextSubagent?.parts[0]).toMatchObject({ type: 'task_card', subagent_type: null });
    // Old Service-owned action fields no longer make a card.
    const legacy = parseMessageView({
      ...MESSAGE_VIEW,
      parts: [{ type: 'action', action_id: 'x', approval_id: 'y', kind: 'vto.start' }],
    });
    expect(legacy?.parts).toEqual([]);
    // A migrated v7 card keeps its optional `legacy:true` marker through the DTO.
    const migrated = parseMessageView({
      ...MESSAGE_VIEW,
      parts: [{
        type: 'action',
        action_id: 'x',
        kind: 'wardrobe.add_item',
        state: 'declined',
        disclosed_cost: null,
        summary: 'History only; no decision was recorded.',
        legacy: true,
      }],
    });
    expect(migrated?.parts).toEqual([{
      type: 'action',
      action_id: 'x',
      kind: 'wardrobe.add_item',
      state: 'declined',
      disclosed_cost: null,
      summary: 'History only; no decision was recorded.',
      legacy: true,
      effect_id: null,
    }]);
    // A retired user-message part is ignored by the allowlist: safe, no render/send path.
    const retiredType = ['selection', 'choice'].join('_');
    const retired = parseMessageView({
      ...MESSAGE_VIEW,
      parts: [
        { type: retiredType, kind: 'vto.start', payload: { outfit_id: 'outfit-1' } },
      ],
    });
    expect(retired?.parts).toEqual([]);
  });

  it('parses image_activity as a strict 1..4 owner-scoped reference descriptor', () => {
    const image = {
      image_id: '77777777-7777-4777-8777-777777777777',
      item_id: '88888888-8888-4888-8888-888888888888',
      name: 'Wool coat',
    };
    const parsed = (part: Record<string, unknown>) => parseMessageView({ ...MESSAGE_VIEW, parts: [part] })?.parts[0];
    expect(parsed({ type: 'image_activity', images: [image] })).toEqual({
      type: 'image_activity',
      images: [image],
    });
    expect(parsed({
      type: 'image_activity',
      images: [
        { ...image, image_id: '11111111-1111-4111-8111-111111111111' },
        { ...image, image_id: '22222222-2222-4222-8222-222222222222' },
        { ...image, image_id: '33333333-3333-4333-8333-333333333333' },
        { ...image, image_id: '44444444-4444-4444-8444-444444444444' },
      ],
    })?.type).toBe('image_activity');
    // Only the allowlisted three fields are copied; URLs/bytes never survive.
    expect(parsed({
      type: 'image_activity',
      images: [{ ...image, name: 'x'.repeat(200), url: 'https://signed.test/secret', base64: 'AAAA' }],
    })).toEqual({
      type: 'image_activity',
      images: [{ ...image, name: 'x'.repeat(200) }],
    });

    expect(parsed({ type: 'image_activity' })).toBeUndefined();
    expect(parsed({ type: 'image_activity', images: [] })).toBeUndefined();
    expect(parsed({ type: 'image_activity', images: [image, image, image, image, image] })).toBeUndefined();
    expect(parsed({ type: 'image_activity', images: [{ ...image, image_id: 'not-a-uuid' }] })).toBeUndefined();
    expect(parsed({
      type: 'image_activity',
      images: [{ ...image, item_id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }],
    })).toBeUndefined();
    expect(parsed({ type: 'image_activity', images: [{ ...image, name: '' }] })).toBeUndefined();
    expect(parsed({ type: 'image_activity', images: [{ ...image, name: 'x'.repeat(201) }] })).toBeUndefined();
    // One malformed entry rejects the whole array; no partial fabrication.
    expect(parseImageActivityImages([image, { ...image, name: 4 }])).toBeNull();
    expect(parseImageActivityImages([image, null])).toBeNull();
    expect(parseImageActivityImages('not-an-array')).toBeNull();
  });

  it('reads optional image refs only from successful show_wardrobe_images end tool frames', async () => {
    const image = {
      image_id: '77777777-7777-4777-8777-777777777777',
      item_id: '88888888-8888-4888-8888-888888888888',
      name: 'Wool coat',
    };
    const frame = (data: Record<string, unknown>): string => `event: tool\ndata: ${JSON.stringify({
      reply_id: REPLY,
      ...data,
    })}\n\n`;
    const frames = [
      frame({ phase: 'start', tool_call_id: 'call-1', name: 'show_wardrobe_images', ok: null, images: [image] }),
      frame({ phase: 'end', tool_call_id: 'call-1', name: 'show_wardrobe_images', ok: true, images: [{ ...image, url: 'https://signed.test/secret' }] }),
      frame({ phase: 'end', tool_call_id: 'call-2', name: 'show_wardrobe_images', ok: false, images: [image] }),
      frame({ phase: 'end', tool_call_id: 'call-3', name: 'query_wardrobe', ok: true, images: [image] }),
      frame({ phase: 'end', tool_call_id: 'call-4', name: 'show_wardrobe_images', ok: true, images: [{ ...image, image_id: 'bad' }] }),
      frame({ phase: 'end', tool_call_id: 'call-5', name: 'show_wardrobe_images', ok: true }),
    ];
    const encoder = new TextEncoder();
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        for (const event of frames) controller.enqueue(encoder.encode(event));
        controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify({
          reply_id: REPLY,
          conversation_id: THREAD,
          status: 'complete',
          terminal: true,
          view_checkpoint_id: 'cp-1',
        })}\n\n`));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const tools: unknown[] = [];
    await messagesClient(fetchImpl).streamReply(REPLY, {
      onSnapshot: () => undefined,
      onStatus: () => undefined,
      onDelta: () => undefined,
      onTool: (event) => tools.push(event),
      onDone: () => undefined,
    });
    expect(tools).toEqual([
      { reply_id: REPLY, phase: 'start', tool_call_id: 'call-1', name: 'show_wardrobe_images', ok: null },
      { reply_id: REPLY, phase: 'end', tool_call_id: 'call-1', name: 'show_wardrobe_images', ok: true, images: [image] },
      { reply_id: REPLY, phase: 'end', tool_call_id: 'call-2', name: 'show_wardrobe_images', ok: false },
      { reply_id: REPLY, phase: 'end', tool_call_id: 'call-3', name: 'query_wardrobe', ok: true },
      { reply_id: REPLY, phase: 'end', tool_call_id: 'call-4', name: 'show_wardrobe_images', ok: true },
      { reply_id: REPLY, phase: 'end', tool_call_id: 'call-5', name: 'show_wardrobe_images', ok: true },
    ]);
  });

  it('reads bounded task start hints only from task start frames', async () => {
    const frame = (data: Record<string, unknown>): string => `event: tool\ndata: ${JSON.stringify({
      reply_id: REPLY,
      ...data,
    })}\n\n`;
    const encoder = new TextEncoder();
    const frames = [
      frame({
        phase: 'start',
        tool_call_id: 'task-1',
        name: 'task',
        ok: null,
        subagent_type: 'wardrobe_scout',
        description: 'Find wardrobe facts',
      }),
      frame({
        phase: 'start',
        tool_call_id: 'task-2',
        name: 'task',
        ok: null,
        subagent_type: 'Not Allowed!',
        description: 'x'.repeat(201),
      }),
      frame({
        phase: 'end',
        tool_call_id: 'task-1',
        name: 'task',
        ok: true,
        subagent_type: 'wardrobe_scout',
        description: 'Find wardrobe facts',
      }),
      frame({
        phase: 'start',
        tool_call_id: 'tool-1',
        name: 'query_wardrobe',
        ok: null,
        subagent_type: 'wardrobe_scout',
        description: 'Not a task',
      }),
    ];
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        for (const event of frames) controller.enqueue(encoder.encode(event));
        controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify({
          reply_id: REPLY,
          conversation_id: THREAD,
          status: 'complete',
          terminal: true,
          view_checkpoint_id: 'cp-1',
        })}\n\n`));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const tools: unknown[] = [];
    await messagesClient(fetchImpl).streamReply(REPLY, {
      onSnapshot: () => undefined,
      onStatus: () => undefined,
      onDelta: () => undefined,
      onTool: (event) => tools.push(event),
      onDone: () => undefined,
    });
    expect(tools).toEqual([
      {
        reply_id: REPLY,
        phase: 'start',
        tool_call_id: 'task-1',
        name: 'task',
        ok: null,
        subagent_type: 'wardrobe_scout',
        description: 'Find wardrobe facts',
      },
      { reply_id: REPLY, phase: 'start', tool_call_id: 'task-2', name: 'task', ok: null },
      { reply_id: REPLY, phase: 'end', tool_call_id: 'task-1', name: 'task', ok: true },
      { reply_id: REPLY, phase: 'start', tool_call_id: 'tool-1', name: 'query_wardrobe', ok: null },
    ]);
  });

  it('parses O7 task_card tool_activity strictly with ordered terminal rows and safe fallback', () => {
    const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
    const entry = (n: number, extra: Record<string, unknown> = {}) => ({
      activity_id: uuid(n),
      tool_name: 'query_wardrobe' as const,
      state: 'done' as const,
      ...extra,
    });
    const card = (toolActivity: unknown) => ({
      ...MESSAGE_VIEW,
      parts: [{
        type: 'task_card',
        task_id: 'task-1',
        title: 'Find wardrobe facts',
        subagent_type: 'wardrobe_scout',
        state: 'done',
        children: [{ role: 'assistant', text: 'Summary', state: 'done' }],
        tool_activity: toolActivity,
      }],
    });
    const valid = parseMessageView(card({
      version: 1,
      entries: [
        entry(1, { args: { secret: 'never-copy' }, result: 'never-copy' }),
        entry(2, { tool_name: 'get_weather', state: 'failed', reasoning: 'never-copy' }),
      ],
      truncated: true,
      incomplete: true,
    }));
    expect(valid?.parts[0]).toMatchObject({
      type: 'task_card',
      tool_activity: {
        version: 1,
        entries: [
          { activity_id: uuid(1), tool_name: 'query_wardrobe', state: 'done' },
          { activity_id: uuid(2), tool_name: 'get_weather', state: 'failed' },
        ],
        truncated: true,
        incomplete: true,
      },
    });
    expect(JSON.stringify(valid?.parts[0])).not.toContain('never-copy');

    const invalidValues: unknown[] = [
      undefined,
      {},
      { version: 2, entries: [entry(1)], truncated: false },
      { version: 1, entries: [entry(1)], truncated: 'false' },
      { version: 1, entries: [entry(1)], truncated: false, incomplete: 'yes' },
      { version: 1, truncated: false },
      { version: 1, entries: Array.from({ length: 17 }, (_, index) => entry(index + 1)), truncated: false },
      { version: 1, entries: [entry(1), entry(1)], truncated: false },
      { version: 1, entries: [entry(1, { tool_name: 'task' })], truncated: false },
      { version: 1, entries: [entry(1, { state: 'running' })], truncated: false },
      { version: 1, entries: [entry(1, { activity_id: 'not-a-uuid' })], truncated: false },
      { version: 1, entries: [entry(1, { activity_id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' })], truncated: false },
      { version: 1, entries: [entry(1, { blob: 'x'.repeat(9000) })], truncated: false },
      { version: 1, entries: [null], truncated: false },
    ];
    for (const value of invalidValues) {
      const parsed = parseMessageView(card(value));
      expect(parsed?.parts[0]?.type).toBe('task_card');
      expect('tool_activity' in (parsed?.parts[0] ?? {})).toBe(false);
    }

    const fiveTasks = Array.from({ length: 5 }, (_, task) => ({
      type: 'task_card',
      task_id: `task-${task}`,
      title: 'Many facts',
      state: 'done',
      children: [],
      tool_activity: {
        version: 1,
        entries: Array.from({ length: 16 }, (_, offset) => entry(task * 16 + offset + 1)),
        truncated: false,
      },
    }));
    const capped = parseMessageView({ ...MESSAGE_VIEW, parts: fiveTasks });
    expect(capped?.parts.map((part) => (
      part.type === 'task_card' ? part.tool_activity?.entries.length ?? 0 : -1
    ))).toEqual([16, 16, 16, 16, 0]);
    const duplicateAcross = parseMessageView({
      ...MESSAGE_VIEW,
      parts: [
        { ...fiveTasks[0], task_id: 'task-a' },
        { ...fiveTasks[0], task_id: 'task-b' },
      ],
    });
    expect(duplicateAcross?.parts[1]?.type === 'task_card'
      && duplicateAcross.parts[1].tool_activity === undefined).toBe(true);
  });

  it('defense-filters the exact reserved proposal tool call/ack pairs from accepted parts', () => {
    const parts: Record<string, unknown>[] = [];
    for (const [index, name] of RESERVED_PROPOSAL_TOOL_NAMES.entries()) {
      const id = `reserved-${index}`;
      parts.push({ type: 'tool_call', tool_call_id: id, name, args: { secret: 'never-visible' }, args_truncated: false });
      parts.push({ type: 'tool_result', tool_call_id: id, name, text: '{accepted_for_validation:true,executed:false}', state: 'done' });
    }
    parts.push({ type: 'tool_call', tool_call_id: 'ordinary', name: 'query_wardrobe', args: {}, args_truncated: false });
    parts.push({ type: 'tool_result', tool_call_id: 'ordinary', name: 'query_wardrobe', text: 'Two coats', state: 'done' });
    const parsed = parseMessageView({ ...MESSAGE_VIEW, parts });
    expect(parsed?.parts.map((part) => part.type)).toEqual(['tool_call', 'tool_result']);
    expect(parsed?.parts[0]).toMatchObject({ name: 'query_wardrobe', tool_call_id: 'ordinary' });
    expect(JSON.stringify(parsed)).not.toContain('never-visible');
    expect(JSON.stringify(parsed)).not.toContain('accepted_for_validation');
  });

  it('parses additive O7 task_activity live events and suppresses reserved proposal tool frames only', async () => {
    const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
    const frame = (data: Record<string, unknown>): string => `event: ${String(data.__event)}\ndata: ${JSON.stringify(
      Object.fromEntries(Object.entries(data).filter(([key]) => key !== '__event')),
    )}\n\n`;
    const encoder = new TextEncoder();
    const frames = [
      frame({
        __event: 'task_activity', reply_id: REPLY, task_id: 'task-1', activity_id: uuid(1),
        tool_name: 'query_wardrobe', state: 'running', order: 0,
        subagent_type: 'wardrobe_scout', description: 'Find wardrobe facts',
      }),
      frame({
        __event: 'task_activity', reply_id: REPLY, task_id: 'task-1', activity_id: uuid(1),
        tool_name: 'query_wardrobe', state: 'done', order: 0,
      }),
      frame({
        __event: 'task_activity', reply_id: REPLY, task_id: 'task-1', activity_id: uuid(2),
        tool_name: 'get_weather', state: 'failed', order: 1,
        subagent_type: 'Not Allowed!', description: 'x'.repeat(201),
      }),
      frame({
        __event: 'task_activity', reply_id: REPLY, task_id: 'task-1', activity_id: 'bad',
        tool_name: 'query_wardrobe', state: 'running', order: 0,
      }),
      frame({
        __event: 'task_activity', reply_id: REPLY, task_id: 'task-1', activity_id: uuid(3),
        tool_name: 'query_wardrobe', state: 'complete', order: 0,
      }),
      frame({
        __event: 'task_activity', reply_id: REPLY, task_id: 'task-1', activity_id: uuid(4),
        tool_name: 'query_wardrobe', state: 'running', order: -1,
      }),
      frame({ __event: 'tool', reply_id: REPLY, phase: 'start', tool_call_id: 'r1', name: 'anywear_propose_vto_outfit', ok: null, args: { secret: 'x' } }),
      frame({ __event: 'tool', reply_id: REPLY, phase: 'end', tool_call_id: 'r1', name: 'anywear_propose_vto_outfit', ok: true }),
      frame({ __event: 'tool', reply_id: REPLY, phase: 'end', tool_call_id: 'r1', name: 'ordinary_ack', ok: true }),
      frame({ __event: 'tool', reply_id: REPLY, phase: 'start', tool_call_id: 'ordinary', name: 'query_wardrobe', ok: null }),
    ];
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        for (const event of frames) controller.enqueue(encoder.encode(event));
        controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify({
          reply_id: REPLY, conversation_id: THREAD, status: 'complete', terminal: true, view_checkpoint_id: 'cp-1',
        })}\n\n`));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const activities: unknown[] = [];
    const tools: unknown[] = [];
    await messagesClient(fetchImpl).streamReply(REPLY, {
      onSnapshot: () => undefined,
      onStatus: () => undefined,
      onDelta: () => undefined,
      onTool: (event) => tools.push(event),
      onTaskActivity: (event) => activities.push(event),
      onDone: () => undefined,
    });
    expect(activities).toEqual([
      {
        reply_id: REPLY, task_id: 'task-1', activity_id: uuid(1),
        tool_name: 'query_wardrobe', state: 'running', order: 0,
        subagent_type: 'wardrobe_scout', description: 'Find wardrobe facts',
      },
      { reply_id: REPLY, task_id: 'task-1', activity_id: uuid(1), tool_name: 'query_wardrobe', state: 'done', order: 0 },
      { reply_id: REPLY, task_id: 'task-1', activity_id: uuid(2), tool_name: 'get_weather', state: 'failed', order: 1 },
    ]);
    expect(tools).toEqual([{
      reply_id: REPLY, phase: 'start', tool_call_id: 'ordinary', name: 'query_wardrobe', ok: null,
    }]);
  });

  it('parses the typed VTO effect_id only for submitted non-legacy VTO actions', () => {
    const effectId = '77777777-7777-4777-8777-777777777777';
    const submittedVto = {
      type: 'action',
      action_id: 'x',
      kind: 'vto.start',
      state: 'submitted',
      disclosed_cost: { credits: 1, label: 'one daily AI credit' },
      summary: 'Try on the saved outfit.',
      legacy: false,
      effect_id: effectId,
    };
    const parsed = (part: Record<string, unknown>) => parseMessageView({ ...MESSAGE_VIEW, parts: [part] })?.parts[0];
    expect(parsed(submittedVto)).toMatchObject({ type: 'action', state: 'submitted', effect_id: effectId });
    // Non-submitted, non-VTO, legacy and malformed references never claim an effect id.
    expect(parsed({ ...submittedVto, state: 'allow_intent' })).toMatchObject({ effect_id: null });
    expect(parsed({ ...submittedVto, state: 'unknown' })).toMatchObject({ effect_id: null });
    expect(parsed({ ...submittedVto, kind: 'wardrobe.add_item' })).toMatchObject({ effect_id: null });
    expect(parsed({ ...submittedVto, legacy: true })).toMatchObject({ effect_id: null });
    expect(parsed({ ...submittedVto, effect_id: 'generation-9' })).toMatchObject({ effect_id: null });
    expect(parsed({ ...submittedVto, effect_id: null })).toMatchObject({ effect_id: null });
    // An absent optional field on old cards is null, not a parse failure.
    const withoutEffect: Record<string, unknown> = { ...submittedVto };
    delete withoutEffect.effect_id;
    expect(parsed(withoutEffect)).toMatchObject({ type: 'action', effect_id: null });
  });

  it('parses #563 optional garment preview strictly, tolerantly drops only malformed previews and ignores ineligible kinds', () => {
    const item = (n: number, image = n) => ({
      item_id: `11111111-1111-4111-8111-${n.toString(16).padStart(12, '0')}`,
      name: `Garment ${n}`,
      image_id: `77777777-7777-4777-8777-${image.toString(16).padStart(12, '0')}`,
    });
    const vto = {
      type: 'action',
      action_id: 'action-preview',
      kind: 'vto.start',
      state: 'open',
      disclosed_cost: { credits: 1, label: 'one daily AI credit' },
      summary: 'Try on these pieces.',
      legacy: false,
      effect_id: null,
    };
    const parsed = (part: Record<string, unknown>) => (
      parseMessageView({ ...MESSAGE_VIEW, parts: [part] })?.parts[0] as
        | (Record<string, unknown> & { preview?: unknown })
        | undefined
    );
    const preview = { items: [item(1), item(2, 3), item(3, 3)] };
    expect(parsed({ ...vto, preview })?.preview).toEqual(preview);
    const five = { items: Array.from({ length: 5 }, (_, index) => item(index + 1)) };
    expect(parsed({ ...vto, preview: five })?.preview).toHaveProperty('items');
    // 120 Unicode code points are allowed; 121 are not.
    const longName = { items: [{ ...item(1), name: '🧥'.repeat(120) }] };
    expect(parsed({ ...vto, preview: longName })?.preview).toHaveProperty('items');
    expect(parsed({ ...vto, preview: { items: [{ ...item(1), name: '🧥'.repeat(121) }] } }))
      .not.toHaveProperty('preview');
    // Absence is normal old-card shape.
    expect(parsed(vto)).not.toHaveProperty('preview');
    // Every malformed/over-bound/unsupported preview drops only the preview.
    const invalidPreviews: unknown[] = [
      null,
      'not-an-object',
      [],
      { items: [] },
      { items: Array.from({ length: 6 }, (_, index) => item(index + 1)) },
      { items: [item(1), item(1)] },
      { items: [{ ...item(1), item_id: 'NOT-A-UUID' }] },
      { items: [{ ...item(1), image_id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }] },
      { items: [{ ...item(1), name: '' }] },
      { items: [{ ...item(1), name: '   ' }] },
      { items: [{ ...item(1), name: 5 }] },
      { items: [{ ...item(1), url: 'https://signed.example/secret' }] },
      { items: [item(1)], url: 'https://signed.example/secret' },
      { items: [item(1)], version: 1 },
      { items: [{ ...item(1), mime: 'image/png' }] },
      { items: [null] },
      { items: [item(1)], state: 'open' },
      { items: [{ ...item(1), item_id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA' }] },
    ];
    for (const candidate of invalidPreviews) {
      const action = parsed({ ...vto, preview: candidate });
      expect(action?.type).toBe('action');
      expect(action).not.toHaveProperty('preview');
      expect(action).toMatchObject({ state: 'open', kind: 'vto.start', effect_id: null });
    }
    // Only new nonlegacy vto.start may carry the field.
    expect(parsed({ ...vto, kind: 'wardrobe.add_item', preview })).not.toHaveProperty('preview');
    expect(parsed({ ...vto, legacy: true, preview })).not.toHaveProperty('preview');
    expect(parsed({ ...vto, state: 'submitted', effect_id: '77777777-7777-4777-8777-777777777777', preview })?.preview)
      .toEqual(preview);
  });

  it('mirrors Agent garmentDisplayName cleaning, fallback and 120-code-point ellipsis clipping for preview names', () => {
    const vto = {
      type: 'action',
      action_id: 'action-preview-name',
      kind: 'vto.start',
      state: 'open',
      disclosed_cost: { credits: 1, label: 'one daily AI credit' },
      summary: 'Try on these pieces.',
      legacy: false,
      effect_id: null,
    };
    const item = (name: unknown) => ({
      item_id: '11111111-1111-4111-8111-111111111111',
      name,
      image_id: '77777777-7777-4777-8777-777777777777',
    });
    const parsedName = (name: unknown) => {
      const action = parseMessageView({ ...MESSAGE_VIEW, parts: [{ ...vto, preview: { items: [item(name)] } }] })
        ?.parts[0] as (Record<string, unknown> & { preview?: unknown }) | undefined;
      expect(action?.type).toBe('action');
      return action?.preview !== undefined;
    };

    expect(clipGarmentPreviewName(null)).toBe('Wardrobe item');
    expect(clipGarmentPreviewName('')).toBe('Wardrobe item');
    expect(clipGarmentPreviewName(' \t\n ')).toBe('Wardrobe item');
    expect(clipGarmentPreviewName('  Navy\t\tjacket\u0000\nWhite ')).toBe('Navy jacket White');
    expect(clipGarmentPreviewName('🧥'.repeat(121))).toBe(`${'🧥'.repeat(119)}…`);
    expect(Array.from(clipGarmentPreviewName('🧥'.repeat(130)))).toHaveLength(120);

    // Exactly sanitized, canonical fallback and already-clipped names are accepted.
    for (const name of [
      'Navy jacket',
      'Wardrobe item',
      '🧥'.repeat(120),
      `${'🧥'.repeat(119)}…`,
      clipGarmentPreviewName('  Navy\t\tjacket\u0000\nWhite '),
    ]) {
      expect(clipGarmentPreviewName(name)).toBe(name);
      expect(parsedName(name)).toBe(true);
    }

    // Raw whitespace, control/DEL, fallback-only and raw overlong values are not
    // yet sanitized: the whole preview drops (the action stays readable), and
    // the clean/fallback/clipped value is accepted exactly as Agent stores it.
    const unsanitized = [
      '',
      '   ',
      '\n\t',
      '\u0000',
      ' Navy jacket',
      'Navy jacket ',
      'Navy  jacket',
      'Navy\tjacket',
      'Navy\njacket',
      'Navy\u001fjacket',
      'Navy\u007fjacket',
      'Navy\u00a0jacket',
      'Navy\u2003jacket',
      'Navy\u3000jacket',
      'x'.repeat(121),
      '🧥'.repeat(121),
    ];
    for (const name of unsanitized) {
      expect(parsedName(name)).toBe(false);
      const canonical = clipGarmentPreviewName(name);
      expect(canonical).not.toBe(name);
      expect(parsedName(canonical)).toBe(true);
    }

    // One unsanitized name drops the complete optional preview, never just
    // that one item, while retaining the action's state and authority fields.
    const mixed = parseMessageView({
      ...MESSAGE_VIEW,
      parts: [{
        ...vto,
        preview: { items: [item('Navy jacket'), { ...item('  Navy  jacket'), item_id: '11111111-1111-4111-8111-222222222222' }] },
      }],
    })?.parts[0] as (Record<string, unknown> & { preview?: unknown }) | undefined;
    expect(mixed?.type).toBe('action');
    expect(mixed).not.toHaveProperty('preview');
    expect(mixed).toMatchObject({ state: 'open', kind: 'vto.start', effect_id: null });
  });

  it('parses a history page only with the accepted snapshot revision', () => {
    const page = parseHistoryPage({
      conversation_id: THREAD,
      view_checkpoint_id: 'checkpoint-accepted-9',
      default_head_id: MESSAGE,
      messages: [MESSAGE_VIEW, { nope: true }],
      next_cursor: 'cursor-2',
    });
    expect(page.conversation_id).toBe(THREAD);
    expect(page.view_checkpoint_id).toBe('checkpoint-accepted-9');
    expect(page.default_head_id).toBe(MESSAGE);
    expect(page.messages).toHaveLength(1);
    expect(page.next_cursor).toBe('cursor-2');
    // No fallback to the removed v7 snapshot_seq/thread_id shapes.
    expect(() => parseHistoryPage({ thread_id: THREAD, snapshot_seq: '9', messages: [] })).toThrow();
    expect(() => parseHistoryPage({ conversation_id: THREAD, messages: [] })).toThrow();
    expect(() => parseHistoryPage({})).toThrow();
  });

  it('parses a ReplyView, a StopReceipt and an AdmissionReceipt', () => {
    expect(parseReplyView({ reply_id: REPLY, conversation_id: THREAD, message: MESSAGE_VIEW })?.message.message_id).toBe(MESSAGE);
    expect(parseReplyView({ reply_id: REPLY, message: MESSAGE_VIEW })).toBeNull();
    expect(parseStopReceipt({
      reply_id: REPLY,
      conversation_id: THREAD,
      status: 'cancelled',
      terminal: true,
      cancelled: true,
      message: { ...MESSAGE_VIEW, status: 'cancelled' },
    })).toMatchObject({ status: 'cancelled', terminal: true, cancelled: true });
    expect(parseStopReceipt({ reply_id: REPLY, status: 'cancelled' })).toBeNull();
    expect(parseAdmissionReceipt({
      conversation_id: THREAD,
      turn_id: 'turn-1',
      user_message_id: MESSAGE,
      reply_id: REPLY,
      assistant_message_id: MESSAGE,
      duplicate: false,
    })).toEqual({
      conversation_id: THREAD,
      turn_id: 'turn-1',
      user_message_id: MESSAGE,
      reply_id: REPLY,
      assistant_message_id: MESSAGE,
      duplicate: false,
    });
    expect(() => parseAdmissionReceipt({ duplicate: false })).toThrow();
  });

  it('classifies the six assistant statuses as terminal or not', () => {
    for (const status of ['pending', 'running']) expect(isTerminalAssistantStatus(status)).toBe(false);
    for (const status of ['complete', 'failed', 'cancelled', 'expired']) expect(isTerminalAssistantStatus(status)).toBe(true);
  });
});

describe('#559 checkpoint REST requests', () => {
  it('pages accepted history with bearer + client version and the snapshot-bound cursor', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`http://agent.test/chat/threads/${THREAD}/history?limit=100&cursor=cursor-1`);
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe('Bearer token');
      expect(headers.get('X-AnyWear-Client-Version')).toBe('28');
      return jsonResponse({ conversation_id: THREAD, view_checkpoint_id: 'cp-9', default_head_id: null, messages: [], next_cursor: null });
    });
    const page = await messagesClient(fetchImpl).listHistoryPage(THREAD, { cursor: 'cursor-1' });
    expect(page.view_checkpoint_id).toBe('cp-9');
  });

  it('sends an admission with the owner-wide key only in the Idempotency-Key header and the accepted parent', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`http://agent.test/chat/threads/${THREAD}/messages`);
      expect(init.method).toBe('POST');
      const headers = new Headers(init.headers);
      expect(headers.get('Idempotency-Key')).toBe('key-1');
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      expect(body).toEqual({
        parent_id: MESSAGE,
        parts: [{ type: 'text', text: 'hello' }],
      });
      expect(body.request_key).toBeUndefined();
      return jsonResponse({
        conversation_id: THREAD,
        turn_id: 'turn-1',
        user_message_id: MESSAGE,
        reply_id: REPLY,
        assistant_message_id: MESSAGE,
        duplicate: false,
      }, 201);
    });
    const receipt = await messagesClient(fetchImpl).postMessage(
      THREAD,
      { parentId: MESSAGE, parts: [{ type: 'text', text: 'hello' }] },
      'key-1',
    );
    expect(receipt.reply_id).toBe(REPLY);
    expect(receipt.turn_id).toBe('turn-1');
  });

  it('routes edit by accepted user message and reload with no body, both carrying their own request key', async () => {
    const calls: Array<{ url: string; body: unknown; key: string | null }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({
        url,
        body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
        key: new Headers(init.headers).get('Idempotency-Key'),
      });
      return jsonResponse({
        conversation_id: THREAD,
        turn_id: 'turn-2',
        user_message_id: MESSAGE,
        reply_id: REPLY,
        assistant_message_id: MESSAGE,
        duplicate: false,
      });
    });
    const client = messagesClient(fetchImpl);
    await client.editMessage(THREAD, MESSAGE, [{ type: 'text', text: 'edited' }], 'key-edit');
    await client.reloadMessage(THREAD, MESSAGE, 'key-reload');
    expect(calls[0]).toEqual({
      url: `http://agent.test/chat/threads/${THREAD}/messages/${MESSAGE}/edit`,
      body: { parts: [{ type: 'text', text: 'edited' }] },
      key: 'key-edit',
    });
    expect(calls[1]).toEqual({
      url: `http://agent.test/chat/threads/${THREAD}/messages/${MESSAGE}/reload`,
      body: undefined,
      key: 'key-reload',
    });
  });

  it('posts Stop and reads the terminal stop receipt with its committed message', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`http://agent.test/chat/replies/${REPLY}/stop`);
      expect(init.method).toBe('POST');
      expect(init.body).toBeUndefined();
      return jsonResponse({
        reply_id: REPLY,
        conversation_id: THREAD,
        status: 'cancelled',
        terminal: true,
        cancelled: true,
        message: { ...MESSAGE_VIEW, status: 'cancelled', version: 5 },
      });
    });
    const view = await messagesClient(fetchImpl).stopReply(REPLY);
    expect(view.status).toBe('cancelled');
    expect(view.cancelled).toBe(true);
    expect(view.message.status).toBe('cancelled');
  });

  it('reads the multiplexed ephemeral SSE frames and completes only on done', async () => {
    const encoder = new TextEncoder();
    const snapshot = { reply_id: REPLY, conversation_id: THREAD, message: { ...MESSAGE_VIEW, version: 5 } };
    const done = { reply_id: REPLY, conversation_id: THREAD, status: 'complete', terminal: true, view_checkpoint_id: 'cp-10' };
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`http://agent.test/chat/replies/${REPLY}/stream`);
      expect(new Headers(init.headers).get('Accept')).toBe('text/event-stream');
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`));
          controller.enqueue(encoder.encode(`event: status\ndata: ${JSON.stringify({ reply_id: REPLY, status: 'running', terminal: false })}\n\n`));
          controller.enqueue(encoder.encode(`event: delta\ndata: ${JSON.stringify({ reply_id: REPLY, text: 'Hel' })}\n\n`));
          controller.enqueue(encoder.encode(`event: tool\ndata: ${JSON.stringify({ reply_id: REPLY, phase: 'start', tool_call_id: 'call-1', name: 'query_wardrobe', ok: null })}\n\n`));
          controller.enqueue(encoder.encode(`: keepalive\n\nevent: done\ndata: ${JSON.stringify(done)}\n\n`));
          controller.close();
        },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    const seen: string[] = [];
    const outcome = await messagesClient(fetchImpl).streamReply(REPLY, {
      onSnapshot: (view) => seen.push(`snapshot:${view.message.version}`),
      onStatus: (event) => seen.push(`status:${event.status}`),
      onDelta: (event) => seen.push(`delta:${event.text}`),
      onTool: (event) => seen.push(`tool:${event.name}:${event.phase}`),
      onDone: (event) => seen.push(`done:${event.view_checkpoint_id}`),
    });
    expect(outcome).toBe('done');
    expect(seen).toEqual(['snapshot:5', 'status:running', 'delta:Hel', 'tool:query_wardrobe:start', 'done:cp-10']);
  });

  it('reports an SSE stream that ends without done as ended (no durable terminal)', async () => {
    const encoder = new TextEncoder();
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`event: status\ndata: ${JSON.stringify({ reply_id: REPLY, status: 'running', terminal: false })}\n\n`));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    let done = false;
    const outcome = await messagesClient(fetchImpl).streamReply(REPLY, {
      onSnapshot: () => undefined,
      onStatus: () => undefined,
      onDelta: () => undefined,
      onTool: () => undefined,
      onDone: () => { done = true; },
    });
    expect(outcome).toBe('ended');
    expect(done).toBe(false);
  });

  it('surfaces a typed ChatSessionError with status, error code and body', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'idempotency_conflict' }, 409));
    await expect(messagesClient(fetchImpl).postMessage(
      THREAD,
      { parentId: null, parts: [{ type: 'text', text: 'x' }] },
      'key',
    )).rejects.toMatchObject({
      name: 'ChatSessionError',
      status: 409,
      code: 'idempotency_conflict',
    });
    await expect(messagesClient(fetchImpl).postMessage(
      THREAD,
      { parentId: null, parts: [{ type: 'text', text: 'x' }] },
      'key',
    )).rejects.toBeInstanceOf(ChatSessionError);
  });

  it('surfaces snapshot_changed 409 with its error code for the caller to reload page 1', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'snapshot_changed' }, 409));
    await expect(messagesClient(fetchImpl).listHistoryPage(THREAD, { cursor: 'cursor-2' })).rejects.toMatchObject({
      status: 409,
      code: 'snapshot_changed',
    });
  });
});

describe('the conversations capability gate', () => {
  it('is enabled only for version 1 with enabled === true', () => {
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 1, enabled: true } })).toBe(true);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 1, enabled: false } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 2, enabled: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { enabled: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ image_input: { available: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities(null)).toBe(false);
  });
});

describe('ChatSessionClient thread requests', () => {
  it('reads the keyset list with bearer + client version and the cursor parameter', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      void init;
      expect(url).toContain('/chat/threads?limit=50&cursor=cursor-1');
      return jsonResponse({ threads: [SUMMARY], next_cursor: null });
    });
    const client = new ChatSessionClient({
      baseUrl: 'http://agent.test',
      clientVersion: 28,
      getAuthToken: async () => 'token',
      fetch: fetchImpl,
    });
    const page = await client.listThreads({ cursor: 'cursor-1' });
    expect(page.threads[0]?.thread_id).toBe(THREAD);
    const headers = new Headers(fetchImpl.mock.calls[0]?.[1].headers);
    expect(headers.get('Authorization')).toBe('Bearer token');
    expect(headers.get('X-AnyWear-Client-Version')).toBe('28');
  });

  it('calls onUnauthorized before raising a 401', async () => {
    const onUnauthorized = vi.fn(async () => undefined);
    const client = new ChatSessionClient({
      baseUrl: 'http://agent.test',
      clientVersion: 28,
      getAuthToken: async () => 'token',
      fetch: async () => jsonResponse({ error: 'unauthorized' }, 401),
      onUnauthorized,
    });
    await expect(client.listThreads()).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
