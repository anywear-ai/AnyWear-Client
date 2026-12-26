import { describe, expect, it } from 'vitest';

import type { ChatMessageView } from './chat-session-api';
import {
  ANYWEAR_ACTION_TOOL_NAME,
  ANYWEAR_IMAGE_DATA_PART,
  ANYWEAR_SELECTION_DATA_PART,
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

  it('maps text, image and selection_choice parts without inventing a URL or a name', () => {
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
        {
          type: 'selection_choice',
          kind: 'vto.start',
          payload: { wearable_item_ids: ['44444444-4444-4444-8444-444444444444'] },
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
    expect(content[2]).toEqual({
      type: 'data',
      name: ANYWEAR_SELECTION_DATA_PART,
      data: {
        kind: 'vto.start',
        payload: { wearable_item_ids: ['44444444-4444-4444-8444-444444444444'] },
      },
    });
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
