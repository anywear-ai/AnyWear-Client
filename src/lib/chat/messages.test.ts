import { describe, expect, it } from 'vitest';

import type { ChatActionPart, ChatMessageView } from './chat-session-api';
import {
  ANYWEAR_ACTION_TOOL_NAME,
  ANYWEAR_IMAGE_DATA_PART,
  ANYWEAR_LEGACY_ACTION_TOOL_NAME,
  ANYWEAR_SELECTION_DATA_PART,
  applyMessageView,
  applyReplyView,
  chatMessageStatus,
  findActiveReply,
  toBranchableItems,
  toThreadMessageLike,
} from './messages';

const THREAD = '22222222-2222-4222-8222-222222222222';
const MESSAGE = '11111111-1111-4111-8111-111111111111';
const ACTION = '55555555-5555-4555-8555-555555555555';
const OUTFIT = '77777777-7777-4777-8777-777777777777';

function base(overrides: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    message_id: MESSAGE,
    parent_id: null,
    role: 'assistant',
    status: 'complete',
    parts: [],
    version: 1,
    created_at: '2026-12-22T11:00:00.000Z',
    terminal_at: null,
    error_code: null,
    ...overrides,
  };
}

function action(overrides: Partial<Extract<ChatActionPart, { kind: 'vto.start' }>> = {}): ChatActionPart {
  return {
    type: 'action',
    version: 1,
    action_id: ACTION,
    kind: 'vto.start',
    request: { outfit_id: OUTFIT },
    selection: { mode: 'outfit', outfit_id: OUTFIT, outfit_name: 'Weekend Casual' },
    credit_cost: 1,
    created_at: '2026-12-22T10:00:00.000Z',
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
    expect(like.metadata).toEqual({ custom: { anywear: { status: 'complete', errorCode: null } } });
  });

  it('maps task_card to the official task tool-call composition with its frozen neutral state and children', () => {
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
    expect(part.args).toEqual({ title: 'Wardrobe scout', task_id: 'task-1', state: 'done' });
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
    expect(failedPart.args).toMatchObject({ state: 'failed' });
    expect(failedMessages.some((child) => child.status.type === 'incomplete' && child.status.reason === 'error')).toBe(true);
    const cancelled = toThreadMessageLike(base({
      parts: [{ type: 'task_card', task_id: 't3', title: 'Lookup', state: 'cancelled', children: [] }],
    }));
    const cancelledPart = (cancelled.content as readonly Record<string, unknown>[])[0]!;
    const cancelledMessages = cancelledPart.messages as readonly { status: { type: string; reason?: string } }[];
    expect(cancelledPart.args).toMatchObject({ state: 'cancelled' });
    expect(cancelledMessages.some((child) => child.status.type === 'incomplete' && child.status.reason === 'cancelled')).toBe(true);
  });

  it('maps a v1 Agent action part to a tool-call renderer with frozen action/state/current and NO runtime approval object', () => {
    const messages = [base({
      parts: [
        action(),
        { type: 'action_state', version: 1, action_id: ACTION, state: 'declined', effect_id: null },
      ],
    })];
    const items = toBranchableItems(messages, THREAD);
    const like = items[0]!.message;
    const part = (like.content as readonly Record<string, unknown>[])[0]!;
    expect(part).toEqual({
      type: 'tool-call',
      toolCallId: ACTION,
      toolName: ANYWEAR_ACTION_TOOL_NAME,
      args: {
        conversation_id: THREAD,
        assistant_message_id: MESSAGE,
        action: action(),
        action_state: { type: 'action_state', version: 1, action_id: ACTION, state: 'declined', effect_id: null },
        is_current: false,
      },
      argsText: JSON.stringify({
        conversation_id: THREAD,
        assistant_message_id: MESSAGE,
        action: action(),
        action_state: { type: 'action_state', version: 1, action_id: ACTION, state: 'declined', effect_id: null },
        is_current: false,
      }),
    });
    expect('approval' in part).toBe(false);
    expect('respondToApproval' in part).toBe(false);
    expect(JSON.stringify(part)).not.toMatch(/approval_id|expires_at|expiry/);
  });

  it('renders an old v7 action without version only as inert legacy content, never as a v1 action tool', () => {
    const old = {
      ...base({ parts: [{ type: 'legacy_action', action_id: ACTION, kind: 'vto.start' }] }),
    };
    const like = toThreadMessageLike(old);
    const part = (like.content as readonly Record<string, unknown>[])[0]!;
    expect(part).toEqual({
      type: 'tool-call',
      toolCallId: `legacy-action:${MESSAGE}:0`,
      toolName: ANYWEAR_LEGACY_ACTION_TOOL_NAME,
      args: { action_id: ACTION, kind: 'vto.start', version_available: false },
      argsText: JSON.stringify({ action_id: ACTION, kind: 'vto.start', version_available: false }),
    });
    expect(part.toolName).not.toBe(ANYWEAR_ACTION_TOOL_NAME);
    expect('approval' in part).toBe(false);
  });

  it('maps parentage for the branchable repository and preserves server ids', () => {
    const items = toBranchableItems([
      base({ message_id: 'm1', role: 'user', parts: [{ type: 'text', text: 'q' }] }),
      base({ message_id: 'm2', parent_id: 'm1', parts: [{ type: 'text', text: 'a' }] }),
      base({ message_id: 'm3', parent_id: 'm1', parts: [{ type: 'text', text: 'b' }] }),
    ]);
    expect(items.map((item) => [item.message.id, item.parentId])).toEqual([
      ['m1', null],
      ['m2', 'm1'],
      ['m3', 'm1'],
    ]);
  });

  it('applies a streamed MessageView only when its version is strictly newer', () => {
    const messages = [base({ message_id: 'm1', version: 4, status: 'running' })];
    const stale = applyMessageView(messages, base({ message_id: 'm1', version: 4, status: 'complete' }));
    expect(stale.applied).toBe(false);
    expect(stale.messages).toBe(messages);
    const older = applyMessageView(messages, base({ message_id: 'm1', version: 3, status: 'complete' }));
    expect(older.applied).toBe(false);
    const newer = applyMessageView(messages, base({ message_id: 'm1', version: 5, status: 'complete' }));
    expect(newer.applied).toBe(true);
    expect((newer.messages[0] as ChatMessageView).version).toBe(5);
    expect((newer.messages[0] as ChatMessageView).status).toBe('complete');
    expect(applyMessageView(messages, base({ message_id: 'other', version: 9 })).applied).toBe(false);
  });

  it('applies a GET/stop ReplyView through its message and never carries a duplicate reply id', () => {
    const messages = [base({ message_id: 'm1', version: 4, status: 'running' })];
    const newer = applyReplyView(messages, {
      conversation_id: THREAD,
      message: base({ message_id: 'm1', version: 5, status: 'cancelled' }),
    });
    expect(newer.applied).toBe(true);
    expect(newer.messages[0]?.version).toBe(5);
    expect(newer.messages[0]?.status).toBe('cancelled');
    expect(applyReplyView(messages, {
      conversation_id: THREAD,
      message: base({ message_id: 'm1', version: 4, status: 'cancelled' }),
    }).applied).toBe(false);
    expect(JSON.stringify(newer.messages)).not.toContain('reply_id');
  });

  it('finds the one active reply by assistant message_id, with no duplicate reply identity', () => {
    const user = base({ message_id: 'u1', role: 'user', status: 'complete' });
    const active = base({ message_id: 'a1', status: 'pending' });
    expect(findActiveReply([user, active])).toEqual({ messageId: 'a1' });
    expect(findActiveReply([user, base({ message_id: 'a2', status: 'complete' })])).toBeNull();
    expect(findActiveReply([user, base({ message_id: 'a3', status: 'running' })])).toEqual({ messageId: 'a3' });
  });

  it('does not expose a v1 action for a running assistant message even when its parts contain one', () => {
    const messages = [base({
      message_id: 'running',
      status: 'running',
      parts: [action()],
    })];
    const items = toBranchableItems(messages, THREAD);
    const content = items[0]?.message.content as readonly Record<string, unknown>[];
    expect(content).toEqual([]);
  });
});
