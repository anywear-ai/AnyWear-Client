import { describe, expect, it } from 'vitest';

import type { ChatMessageView } from './chat-session-api';
import {
  ANYWEAR_ACTION_TOOL_NAME,
  ANYWEAR_IMAGE_DATA_PART,
  ANYWEAR_SELECTION_DATA_PART,
  actionReferences,
  applyReplyView,
  chatMessageStatus,
  findActiveReply,
  toBranchableItems,
  toThreadMessageLike,
} from './messages';

const MESSAGE = '11111111-1111-4111-8111-111111111111';
const REPLY = '22222222-2222-4222-8222-222222222222';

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

describe('#554 message → ThreadMessageLike pure conversion', () => {
  it('maps every assistant status per §2.5', () => {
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

  it('maps task_card to the official task tool-call composition with nested child states', () => {
    const like = toThreadMessageLike(base({
      parts: [{
        type: 'task_card',
        task_id: 'task-1',
        title: 'Wardrobe scout',
        state: 'done',
        children: [
          { role: 'assistant', text: 'Checked your wardrobe.', state: 'done' },
          { role: 'tool', text: 'query_wardrobe', state: 'failed' },
        ],
      }],
    }));
    const part = (like.content as readonly Record<string, unknown>[])[0]!;
    expect(part.type).toBe('tool-call');
    expect(part.toolName).toBe('task');
    expect(part.toolCallId).toBe('task-1');
    expect(part.args).toEqual({ title: 'Wardrobe scout', task_id: 'task-1' });
    const messages = part.messages as readonly { role: string; content: unknown; status: { type: string; reason?: string } }[];
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'Checked your wardrobe.' }],
      status: { type: 'complete', reason: 'stop' },
    });
    expect(messages[1]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'query_wardrobe' }],
      status: { type: 'incomplete', reason: 'error' },
    });
  });

  it('maps a failed/cancelled empty task to a nested incomplete state the TaskCard understands', () => {
    const failed = toThreadMessageLike(base({
      parts: [{ type: 'task_card', task_id: 't2', title: 'Lookup', state: 'failed', children: [] }],
    }));
    const failedPart = (failed.content as readonly Record<string, unknown>[])[0]!;
    const failedMessages = failedPart.messages as readonly { status: { type: string; reason?: string } }[];
    expect(failedMessages.some((child) => child.status.type === 'incomplete' && child.status.reason === 'error')).toBe(true);
    const cancelled = toThreadMessageLike(base({
      parts: [{ type: 'task_card', task_id: 't3', title: 'Lookup', state: 'cancelled', children: [] }],
    }));
    const cancelledPart = (cancelled.content as readonly Record<string, unknown>[])[0]!;
    const cancelledMessages = cancelledPart.messages as readonly { status: { type: string; reason?: string } }[];
    expect(cancelledMessages.some((child) => child.status.type === 'incomplete' && child.status.reason === 'cancelled')).toBe(true);
  });

  it('maps an action reference to a tool-call keyed by approval_id with NO runtime approval object', () => {
    const like = toThreadMessageLike(base({
      parts: [{
        type: 'action',
        action_id: '55555555-5555-4555-8555-555555555555',
        approval_id: '66666666-6666-4666-8666-666666666666',
        kind: 'vto.start',
      }],
    }));
    const part = (like.content as readonly Record<string, unknown>[])[0]!;
    expect(part).toEqual({
      type: 'tool-call',
      toolCallId: '66666666-6666-4666-8666-666666666666',
      toolName: ANYWEAR_ACTION_TOOL_NAME,
      args: {
        action_id: '55555555-5555-4555-8555-555555555555',
        approval_id: '66666666-6666-4666-8666-666666666666',
        kind: 'vto.start',
        source_message_id: MESSAGE,
      },
      argsText: JSON.stringify({
        action_id: '55555555-5555-4555-8555-555555555555',
        approval_id: '66666666-6666-4666-8666-666666666666',
        kind: 'vto.start',
        source_message_id: MESSAGE,
      }),
    });
    expect('approval' in part).toBe(false);
    expect('respondToApproval' in part).toBe(false);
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

  it('applies a streamed ReplyView only when its version is strictly newer', () => {
    const messages = [base({ message_id: 'm1', version: 4, status: 'running' })];
    const stale = applyReplyView(messages, {
      reply_id: REPLY,
      conversation_id: MESSAGE,
      message: base({ message_id: 'm1', version: 4, status: 'complete' }),
    });
    expect(stale.applied).toBe(false);
    expect(stale.messages).toBe(messages);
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
    expect((newer.messages[0] as ChatMessageView).status).toBe('complete');
    // A message not in the loaded tree is not appended by a stale/foreign view.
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
        action_id: '55555555-5555-4555-8555-555555555555',
        approval_id: '66666666-6666-4666-8666-666666666666',
        kind: 'vto.start',
      }],
    });
    expect(actionReferences([user, active, withAction])).toEqual([{
      actionId: '55555555-5555-4555-8555-555555555555',
      approvalId: '66666666-6666-4666-8666-666666666666',
      kind: 'vto.start',
      messageId: 'a3',
    }]);
  });
});
