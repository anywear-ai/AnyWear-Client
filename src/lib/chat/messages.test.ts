import { describe, expect, it } from 'vitest';

import type { ChatMessageView } from './chat-session-api';
import {
  ANYWEAR_ACTION_TOOL_NAME,
  ANYWEAR_IMAGE_DATA_PART,
  actionReferences,
  applyReplyView,
  chatMessageStatus,
  completedAssistantParent,
  findActiveReply,
  toBranchableItems,
  toThreadMessageLike,
  userMessageTargetForEdit,
  userMessageTargetForReload,
} from './messages';

const MESSAGE = '11111111-1111-4111-8111-111111111111';
const REPLY = '22222222-2222-4222-8222-222222222222';
const ACTION = '55555555-5555-4555-8555-555555555555';

function base(overrides: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    message_id: MESSAGE,
    parent_id: null,
    role: 'assistant',
    status: 'complete',
    parts: [],
    version: 1,
    reply_id: REPLY,
    created_at: '2026-12-22T11:00:00.000Z',
    terminal_at: null,
    error_code: null,
    ...overrides,
  };
}

describe('#559 message → ThreadMessageLike pure conversion', () => {
  it('maps every assistant status', () => {
    expect(chatMessageStatus(base({ status: 'pending' }))).toEqual({ type: 'running' });
    expect(chatMessageStatus(base({ status: 'running' }))).toEqual({ type: 'running' });
    expect(chatMessageStatus(base({ status: 'complete' }))).toEqual({ type: 'complete', reason: 'stop' });
    expect(chatMessageStatus(base({ status: 'failed' }))).toEqual({ type: 'incomplete', reason: 'error' });
    expect(chatMessageStatus(base({ status: 'expired' }))).toEqual({ type: 'incomplete', reason: 'error' });
    expect(chatMessageStatus(base({ status: 'cancelled' }))).toEqual({ type: 'incomplete', reason: 'cancelled' });
    expect(chatMessageStatus(base({ role: 'user', status: 'complete' }))).toEqual({ type: 'complete', reason: 'stop' });
  });

  it('maps text and image parts without inventing a URL or a name', () => {
    const message = base({
      role: 'user',
      parts: [
        { type: 'text', text: 'Please style this' },
        {
          type: 'image',
          image_id: '33333333-3333-4333-8333-333333333333',
          mime_type: 'image/webp',
          width: 1024,
          height: 1024,
          alt: 'Red dress',
        },
      ],
    });
    const like = toThreadMessageLike(message);
    expect(like.id).toBe(MESSAGE);
    expect(like.role).toBe('user');
    expect(like.createdAt).toBeInstanceOf(Date);
    expect('status' in like).toBe(false);
    const content = like.content as readonly Record<string, unknown>[];
    expect(content[0]).toEqual({ type: 'text', text: 'Please style this' });
    expect(content[1]).toEqual({
      type: 'data',
      name: ANYWEAR_IMAGE_DATA_PART,
      data: { images: [{ imageId: '33333333-3333-4333-8333-333333333333', name: 'Red dress', alt: 'Red dress' }] },
    });
    expect(JSON.stringify(content[1])).not.toContain('https://');
  });

  it('does not render a retired user selection part', () => {
    const retiredType = ['selection', 'choice'].join('_');
    const message = base({
      role: 'user',
      parts: [{
        type: retiredType,
        kind: 'vto.start',
        payload: { outfit_id: 'outfit-1' },
      }] as unknown as ChatMessageView['parts'],
    });
    expect(toThreadMessageLike(message).content).toEqual([]);
  });

  it('maps a bounded task_card to the official task composition with its single visible child', () => {
    const like = toThreadMessageLike(base({
      parts: [{
        type: 'task_card',
        task_id: 'task-1',
        title: 'Wardrobe scout',
        subagent_type: null,
        state: 'done',
        children: [{ role: 'assistant', text: 'Checked your wardrobe.', state: 'done' }],
      }],
    }));
    const part = (like.content as readonly Record<string, unknown>[])[0]!;
    expect(part.type).toBe('tool-call');
    expect(part.toolName).toBe('task');
    expect(part.toolCallId).toBe('task-1');
    expect(part.args).toEqual({ title: 'Wardrobe scout', task_id: 'task-1' });
    const messages = part.messages as readonly { role: string; content: unknown; status: { type: string; reason?: string } }[];
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'Checked your wardrobe.' }],
      status: { type: 'complete', reason: 'stop' },
    });
  });

  it('maps an accepted image_activity after its tool_call/tool_result as native anywear.image data', () => {
    const images = [
      { image_id: '77777777-7777-4777-8777-777777777777', item_id: '11111111-1111-4111-8111-111111111111', name: 'Wool coat' },
      { image_id: '88888888-8888-4888-8888-888888888888', item_id: '22222222-2222-4222-8222-222222222222', name: 'Leather boots' },
      { image_id: '99999999-9999-4999-8999-999999999999', item_id: '33333333-3333-4333-8333-333333333333', name: 'Silk scarf' },
      { image_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', item_id: '44444444-4444-4444-8444-444444444444', name: 'Cotton shirt' },
    ];
    const content = toThreadMessageLike(base({
      parts: [
        { type: 'text', text: 'Here are four pieces from your wardrobe.' },
        {
          type: 'tool_call',
          tool_call_id: 'call-images',
          name: 'show_wardrobe_images',
          args: { limit: 4 },
          args_truncated: false,
        },
        {
          type: 'tool_result',
          tool_call_id: 'call-images',
          name: 'show_wardrobe_images',
          text: '{"ok":true,"value":{"images":[]}}',
          state: 'done',
        },
        { type: 'image_activity', images },
        { type: 'text', text: 'Wear them together.' },
      ],
    })).content as readonly Record<string, unknown>[];
    expect(content.map((part) => part.type)).toEqual(['text', 'tool-call', 'data', 'text']);
    expect(content[1]).toMatchObject({
      type: 'tool-call',
      toolName: 'show_wardrobe_images',
      toolCallId: 'call-images',
      result: '{"ok":true,"value":{"images":[]}}',
    });
    expect(content[2]).toEqual({
      type: 'data',
      name: ANYWEAR_IMAGE_DATA_PART,
      data: {
        images: [
          { imageId: images[0]!.image_id, itemId: images[0]!.item_id, name: 'Wool coat' },
          { imageId: images[1]!.image_id, itemId: images[1]!.item_id, name: 'Leather boots' },
          { imageId: images[2]!.image_id, itemId: images[2]!.item_id, name: 'Silk scarf' },
          { imageId: images[3]!.image_id, itemId: images[3]!.item_id, name: 'Cotton shirt' },
        ],
      },
    });
    expect(content[3]).toEqual({ type: 'text', text: 'Wear them together.' });
    expect(JSON.stringify(content)).not.toContain('https://');
  });

  it('passes the optional bounded subagent_type into the task tool-call args', () => {
    const like = toThreadMessageLike(base({
      parts: [{
        type: 'task_card',
        task_id: 'task-2',
        title: 'Find wardrobe facts',
        subagent_type: 'wardrobe_scout',
        state: 'done',
        children: [],
      }],
    }));
    const part = (like.content as readonly Record<string, unknown>[])[0]!;
    expect(part.args).toEqual({
      title: 'Find wardrobe facts',
      task_id: 'task-2',
      subagent_type: 'wardrobe_scout',
    });
  });

  it('maps a failed empty task to a nested incomplete state the TaskCard understands', () => {
    const failed = toThreadMessageLike(base({
      parts: [{ type: 'task_card', task_id: 't2', title: 'Lookup', subagent_type: null, state: 'failed', children: [] }],
    }));
    const failedPart = (failed.content as readonly Record<string, unknown>[])[0]!;
    const failedMessages = failedPart.messages as readonly { status: { type: string; reason?: string } }[];
    expect(failedMessages.some((child) => child.status.type === 'incomplete' && child.status.reason === 'error')).toBe(true);
  });

  it('maps an action card to a tool-call keyed by the immutable action_id with state and disclosure', () => {
    const like = toThreadMessageLike(base({
      parts: [{
        type: 'action',
        action_id: ACTION,
        kind: 'vto.start',
        state: 'open',
        disclosed_cost: { credits: 1, label: 'one daily AI credit' },
        summary: 'Try the saved outfit.',
        legacy: false,
        effect_id: null,
      }],
    }));
    const part = (like.content as readonly Record<string, unknown>[])[0]!;
    const args = {
      action_id: ACTION,
      kind: 'vto.start',
      state: 'open',
      summary: 'Try the saved outfit.',
      disclosed_cost: { credits: 1, label: 'one daily AI credit' },
      source_message_id: MESSAGE,
      legacy: false,
      effect_id: null,
    };
    expect(part).toEqual({
      type: 'tool-call',
      toolCallId: ACTION,
      toolName: ANYWEAR_ACTION_TOOL_NAME,
      args,
      argsText: JSON.stringify(args),
    });
    expect('approval' in part).toBe(false);
    expect('respondToApproval' in part).toBe(false);
    expect(JSON.stringify(part)).not.toContain('approval_id');
  });

  it('preserves the migrated legacy marker through the runtime-facing action args', () => {
    const like = toThreadMessageLike(base({
      parts: [{
        type: 'action',
        action_id: ACTION,
        kind: 'wardrobe.add_item',
        state: 'declined',
        disclosed_cost: null,
        summary: 'History only; no decision was recorded.',
        legacy: true,
        effect_id: null,
      }],
    }));
    const part = (like.content as readonly Record<string, unknown>[])[0]!;
    expect(part.toolCallId).toBe(ACTION);
    expect(part.toolName).toBe(ANYWEAR_ACTION_TOOL_NAME);
    expect(part.args).toMatchObject({
      action_id: ACTION,
      state: 'declined',
      legacy: true,
    });
  });

  it('#563 maps only the accepted frozen preview snapshot into action tool args', () => {
    const preview = {
      items: [
        { item_id: '11111111-1111-4111-8111-111111111111', name: 'Navy jacket', image_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
        { item_id: '22222222-2222-4222-8222-222222222222', name: 'White shirt', image_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
      ],
    };
    const like = toThreadMessageLike(base({
      parts: [{
        type: 'action',
        action_id: ACTION,
        kind: 'vto.start',
        state: 'open',
        disclosed_cost: { credits: 1, label: 'one daily AI credit' },
        summary: 'Try the look.',
        legacy: false,
        effect_id: null,
        preview,
      }],
    }));
    const part = (like.content as readonly Record<string, unknown>[])[0]!;
    expect(part).toMatchObject({ type: 'tool-call', toolName: ANYWEAR_ACTION_TOOL_NAME, args: { preview } });
    expect(JSON.stringify(part)).not.toContain('signed.example');
  });

  it('maps root tool call/results in order and attaches a bounded result to its matching call', () => {
    const like = toThreadMessageLike(base({
      parts: [
        { type: 'text', text: 'Checking.' },
        { type: 'tool_call', tool_call_id: 'c1', name: 'query_wardrobe', args: { tag: 'rain' }, args_truncated: false },
        { type: 'tool_result', tool_call_id: 'c1', name: 'query_wardrobe', text: 'Two coats', state: 'done' },
        { type: 'tool_result', tool_call_id: 'orphan', name: 'get_weather', text: 'nope', state: 'failed' },
        { type: 'tool_call', tool_call_id: 'c2', name: 'get_weather', args: null, args_truncated: true },
        { type: 'text', text: 'Done.' },
      ],
    }));
    const content = like.content as readonly Record<string, unknown>[];
    expect(content.map((part) => part.type)).toEqual(['text', 'tool-call', 'tool-call', 'text']);
    expect(content[1]).toEqual({
      type: 'tool-call',
      toolCallId: 'c1',
      toolName: 'query_wardrobe',
      args: { tag: 'rain' },
      argsText: '{"tag":"rain"}',
      result: 'Two coats',
      isError: false,
    });
    expect(content[2]).toEqual({
      type: 'tool-call',
      toolCallId: 'c2',
      toolName: 'get_weather',
      args: {},
      argsText: '',
      isPreliminary: false,
    });
    // An orphan result is not rendered as raw text.
    expect(JSON.stringify(content)).not.toContain('nope');
  });

  it('maps parentage for the branchable repository and preserves server ids', () => {
    const items = toBranchableItems([
      base({ message_id: 'm1', role: 'user', reply_id: null, parts: [{ type: 'text', text: 'q' }] }),
      base({ message_id: 'm2', parent_id: 'm1', parts: [{ type: 'text', text: 'a' }] }),
      base({ message_id: 'm3', parent_id: 'm1', parts: [{ type: 'text', text: 'b' }] }),
    ]);
    expect(items.map((item) => [item.message.id, item.parentId])).toEqual([
      ['m1', null],
      ['m2', 'm1'],
      ['m3', 'm1'],
    ]);
  });

  it('appends ephemeral stream text/tools only to the active reply and never to accepted history', () => {
    const accepted = [
      base({ message_id: 'u1', role: 'user', reply_id: null, parts: [{ type: 'text', text: 'q' }] }),
      base({ message_id: 'a1', status: 'running', parts: [{ type: 'text', text: 'Committed' }] }),
    ];
    const items = toBranchableItems(accepted, {
      replyId: 'a1',
      text: ' and streaming',
      tools: [{ tool_call_id: 'c1', name: 'query_wardrobe', done: false, ok: null }],
    });
    const assistant = items[1]!.message.content as readonly Record<string, unknown>[];
    expect(assistant.some((part) => part.type === 'text' && part.text === 'Committed')).toBe(true);
    expect(assistant.some((part) => part.type === 'text' && part.text === ' and streaming')).toBe(true);
    expect(assistant.some((part) => part.type === 'tool-call' && part.toolName === 'query_wardrobe'))
      .toBe(true);
    // The repository items are display-only; accepted history is unchanged.
    expect(accepted[1]!.parts).toEqual([{ type: 'text', text: 'Committed' }]);
    const other = toBranchableItems(accepted, { replyId: 'other', text: 'leak', tools: [] });
    expect(JSON.stringify(other[1]!.message.content)).not.toContain('leak');
  });

  it('renders streamed show_wardrobe_images refs after their completed tool-call and replaces them without loss on accepted history', () => {
    const images = [
      { image_id: '77777777-7777-4777-8777-777777777777', item_id: '11111111-1111-4111-8111-111111111111', name: 'Wool coat' },
      { image_id: '88888888-8888-4888-8888-888888888888', item_id: '22222222-2222-4222-8222-222222222222', name: 'Leather boots' },
    ];
    const accepted = base({ message_id: 'a1', status: 'running', parts: [] });
    const items = toBranchableItems([accepted], {
      replyId: 'a1',
      text: '',
      tools: [
        { tool_call_id: 'weather', name: 'get_weather', done: true, ok: true },
        { tool_call_id: 'images', name: 'show_wardrobe_images', done: true, ok: true, images },
        { tool_call_id: 'wardrobe', name: 'query_wardrobe', done: false, ok: null },
      ],
    });
    const streamed = items[0]!.message.content as readonly Record<string, unknown>[];
    expect(streamed.map((part) => part.type)).toEqual(['tool-call', 'tool-call', 'data', 'tool-call']);
    expect(streamed[1]).toMatchObject({
      type: 'tool-call',
      toolName: 'show_wardrobe_images',
      toolCallId: 'stream:images',
      result: 'done',
    });
    expect(streamed[2]).toEqual({
      type: 'data',
      name: ANYWEAR_IMAGE_DATA_PART,
      data: {
        images: [
          { imageId: images[0]!.image_id, itemId: images[0]!.item_id, name: 'Wool coat' },
          { imageId: images[1]!.image_id, itemId: images[1]!.item_id, name: 'Leather boots' },
        ],
      },
    });
    expect(streamed[3]).toMatchObject({
      type: 'tool-call',
      toolName: 'query_wardrobe',
      toolCallId: 'stream:wardrobe',
    });
    expect(JSON.stringify(streamed)).not.toContain('https://');

    const acceptedView = base({
      message_id: 'a1',
      status: 'complete',
      parts: [
        {
          type: 'tool_call',
          tool_call_id: 'images',
          name: 'show_wardrobe_images',
          args: {},
          args_truncated: false,
        },
        {
          type: 'tool_result',
          tool_call_id: 'images',
          name: 'show_wardrobe_images',
          text: '{"ok":true}',
          state: 'done',
        },
        { type: 'image_activity', images },
      ],
    });
    const hydrated = toThreadMessageLike(acceptedView).content as readonly Record<string, unknown>[];
    expect(hydrated.map((part) => part.type)).toEqual(['tool-call', 'data']);
    expect(hydrated.filter((part) => part.type === 'data')).toHaveLength(1);
    expect(hydrated[1]).toMatchObject({
      type: 'data',
      name: ANYWEAR_IMAGE_DATA_PART,
      data: { images: [{ imageId: images[0]!.image_id }, { imageId: images[1]!.image_id }] },
    });
  });

  it('renders ephemeral text and tools in arrival order and uses task start description/subagent hints', () => {
    const accepted = base({ message_id: 'a1', status: 'running', parts: [] });
    const items = toBranchableItems([accepted], {
      replyId: 'a1',
      text: 'Before tool. After tool.',
      tools: [
        { tool_call_id: 'task-1', name: 'task', done: false, ok: null, subagent_type: 'wardrobe_scout', description: 'Find wardrobe facts' },
        { tool_call_id: 'weather', name: 'get_weather', done: false, ok: null },
      ],
      events: [
        { type: 'text', text: 'Before tool.' },
        {
          type: 'tool',
          tool: {
            tool_call_id: 'task-1',
            name: 'task',
            done: false,
            ok: null,
            subagent_type: 'wardrobe_scout',
            description: 'Find wardrobe facts',
          },
        },
        { type: 'text', text: ' After tool.' },
        {
          type: 'tool',
          tool: { tool_call_id: 'weather', name: 'get_weather', done: false, ok: null },
        },
      ],
    });
    const content = items[0]!.message.content as readonly Record<string, unknown>[];
    expect(content.map((part) => part.type)).toEqual(['text', 'tool-call', 'text', 'tool-call']);
    expect(content[0]).toEqual({ type: 'text', text: 'Before tool.' });
    expect(content[1]).toMatchObject({
      type: 'tool-call',
      toolName: 'task',
      toolCallId: 'task-1',
      args: {
        title: 'Find wardrobe facts',
        task_id: 'task-1',
        subagent_type: 'wardrobe_scout',
      },
    });
    expect(content[2]).toEqual({ type: 'text', text: ' After tool.' });
    expect(content[3]).toMatchObject({ type: 'tool-call', toolName: 'get_weather' });
  });

  it('maps accepted and live O7 task activity into the task args, ordered and deduplicated', () => {
    const first = '00000000-0000-4000-8000-000000000001';
    const second = '00000000-0000-4000-8000-000000000002';
    const accepted = toThreadMessageLike(base({
      parts: [{
        type: 'task_card',
        task_id: 'task-1',
        title: 'Find wardrobe facts',
        subagent_type: 'wardrobe_scout',
        state: 'done',
        children: [{ role: 'assistant', text: 'Summary', state: 'done' }],
        tool_activity: {
          version: 1,
          entries: [
            { activity_id: first, tool_name: 'query_wardrobe', state: 'done' },
            { activity_id: second, tool_name: 'get_weather', state: 'failed' },
          ],
          truncated: true,
          incomplete: true,
        },
      }],
    })).content as readonly Record<string, unknown>[];
    expect(accepted[0]).toMatchObject({
      type: 'tool-call',
      toolName: 'task',
      args: {
        title: 'Find wardrobe facts',
        task_id: 'task-1',
        subagent_type: 'wardrobe_scout',
        tool_activity: {
          version: 1,
          entries: [
            { activity_id: first, tool_name: 'query_wardrobe', state: 'done' },
            { activity_id: second, tool_name: 'get_weather', state: 'failed' },
          ],
          truncated: true,
          incomplete: true,
        },
      },
    });

    const streamed = toBranchableItems([base({ message_id: 'a1', status: 'running', parts: [] })], {
      replyId: 'a1',
      text: '',
      tools: [{ tool_call_id: 'task-1', name: 'task', done: false, ok: null }],
      events: [{ type: 'tool', tool: { tool_call_id: 'task-1', name: 'task', done: false, ok: null } }],
      taskActivities: [
        { task_id: 'task-1', activity_id: second, tool_name: 'get_weather', state: 'failed', order: 2, description: 'Find wardrobe facts' },
        { task_id: 'task-1', activity_id: first, tool_name: 'query_wardrobe', state: 'running', order: 1, subagent_type: 'wardrobe_scout' },
        { task_id: 'task-1', activity_id: first, tool_name: 'query_wardrobe', state: 'done', order: 1, subagent_type: 'wardrobe_scout' },
      ],
    })[0]!.message.content as readonly Record<string, unknown>[];
    expect(streamed).toHaveLength(1);
    expect(streamed[0]).toMatchObject({
      type: 'tool-call',
      toolCallId: 'task-1',
      toolName: 'task',
      args: {
        title: 'Find wardrobe facts',
        task_id: 'task-1',
        subagent_type: 'wardrobe_scout',
        tool_activity: {
          version: 1,
          entries: [
            { activity_id: first, tool_name: 'query_wardrobe', state: 'done' },
            { activity_id: second, tool_name: 'get_weather', state: 'failed' },
          ],
          truncated: false,
        },
      },
    });
  });

  it('defense-skips reserved proposal tools and their ack/errors while keeping ordinary tools and order', () => {
    const reserved = 'anywear_propose_vto_outfit';
    const parts: ChatMessageView['parts'][number][] = [
      { type: 'text', text: 'Advice first.' },
      { type: 'tool_call', tool_call_id: 'p1', name: reserved, args: { outfit_id: 'secret-arg' }, args_truncated: false },
      { type: 'tool_result', tool_call_id: 'p1', name: reserved, text: 'secret-ack', state: 'done' },
      { type: 'tool_call', tool_call_id: 'ordinary', name: 'query_wardrobe', args: {}, args_truncated: false },
      { type: 'tool_result', tool_call_id: 'ordinary', name: 'query_wardrobe', text: 'Two coats', state: 'done' },
      { type: 'tool_call', tool_call_id: 'p2', name: 'anywear_propose_vto_items', args: { secret: true }, args_truncated: false },
    ];
    const accepted = toThreadMessageLike(base({ parts })).content as readonly Record<string, unknown>[];
    expect(accepted.map((part) => part.type)).toEqual(['text', 'tool-call']);
    expect(accepted[1]).toMatchObject({ toolName: 'query_wardrobe', result: 'Two coats' });
    expect(JSON.stringify(accepted)).not.toContain('secret');
    expect(JSON.stringify(accepted)).not.toContain(reserved);

    const live = toBranchableItems([base({ message_id: 'a1', status: 'running', parts: [] })], {
      replyId: 'a1',
      text: '',
      tools: [
        { tool_call_id: 'p1', name: reserved, done: true, ok: true },
        { tool_call_id: 'ordinary', name: 'query_wardrobe', done: false, ok: null },
        { tool_call_id: 'p2', name: 'anywear_propose_wardrobe_add_item', done: false, ok: null },
      ],
    })[0]!.message.content as readonly Record<string, unknown>[];
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ type: 'tool-call', toolName: 'query_wardrobe' });
    expect(JSON.stringify(live)).not.toContain('anywear_propose');
  });

  it('applies a committed reply snapshot unless it is older than the loaded one', () => {
    const messages = [base({ message_id: 'm1', version: 4, status: 'running' })];
    const same = applyReplyView(messages, {
      reply_id: REPLY,
      conversation_id: MESSAGE,
      message: base({ message_id: 'm1', version: 4, status: 'complete' }),
    });
    expect(same.applied).toBe(true);
    expect((same.messages[0] as ChatMessageView).status).toBe('complete');
    const older = applyReplyView(messages, {
      reply_id: REPLY,
      conversation_id: MESSAGE,
      message: base({ message_id: 'm1', version: 3, status: 'complete' }),
    });
    expect(older.applied).toBe(false);
    const newer = applyReplyView(messages, {
      reply_id: REPLY,
      conversation_id: MESSAGE,
      message: base({ message_id: 'm1', version: 5, status: 'complete' }),
    });
    expect(newer.applied).toBe(true);
    expect((newer.messages[0] as ChatMessageView).version).toBe(5);
    expect(applyReplyView(messages, {
      reply_id: REPLY,
      conversation_id: MESSAGE,
      message: base({ message_id: 'other', version: 9 }),
    }).applied).toBe(false);
  });

  it('finds the one active reply row and collects action references across branches', () => {
    const user = base({ message_id: 'u1', role: 'user', reply_id: null, status: 'complete' });
    const active = base({ message_id: 'a1', status: 'pending', reply_id: REPLY });
    expect(findActiveReply([user, active])).toEqual({ replyId: REPLY, messageId: 'a1' });
    expect(findActiveReply([user, base({ message_id: 'a2', status: 'complete' })])).toBeNull();
    const withAction = base({
      message_id: 'a3',
      parts: [{
        type: 'action',
        action_id: ACTION,
        kind: 'wardrobe.add_item',
        state: 'allow_intent',
        disclosed_cost: null,
        summary: 'Add the photo.',
        legacy: false,
        effect_id: null,
      }],
    });
    expect(actionReferences([user, active, withAction])).toEqual([{
      actionId: ACTION,
      kind: 'wardrobe.add_item',
      state: 'allow_intent',
      messageId: 'a3',
    }]);
  });

  it('walks to the nearest accepted complete assistant as the only valid send parent', () => {
    const messages = [
      base({ message_id: 'u1', role: 'user', reply_id: null }),
      base({ message_id: 'a1', parent_id: 'u1', status: 'complete' }),
      base({ message_id: 'u2', role: 'user', reply_id: null, parent_id: 'a1' }),
      base({ message_id: 'a2', parent_id: 'u2', status: 'failed' }),
      base({ message_id: 'a3', parent_id: 'u2', status: 'running', reply_id: 'r3' }),
    ];
    expect(completedAssistantParent(messages, 'a2')).toBe('a1');
    expect(completedAssistantParent(messages, 'a3')).toBe('a1');
    expect(completedAssistantParent(messages, 'u2')).toBe('a1');
    expect(completedAssistantParent(messages, 'a1')).toBe('a1');
    expect(completedAssistantParent(messages, 'u1')).toBeNull();
    expect(completedAssistantParent(messages, undefined)).toBeNull();
    expect(completedAssistantParent(messages, 'not-a-message')).toBeNull();
  });

  it('maps edit and reload targets to the accepted user message of the turn', () => {
    const messages = [
      base({ message_id: 'u1', role: 'user', reply_id: null }),
      base({ message_id: 'a1', parent_id: 'u1' }),
      base({ message_id: 'u2', role: 'user', reply_id: null, parent_id: 'a1' }),
      base({ message_id: 'a2', parent_id: 'u2' }),
    ];
    expect(userMessageTargetForEdit(messages, 'u1')).toBe('u1');
    expect(userMessageTargetForEdit(messages, 'a2')).toBe('u2');
    expect(userMessageTargetForReload(messages, 'a1')).toBe('u1');
    expect(userMessageTargetForReload(messages, 'a2')).toBe('u2');
    expect(userMessageTargetForReload(messages, 'missing')).toBeNull();
    expect(userMessageTargetForEdit(messages, 'missing')).toBeNull();
  });
});
