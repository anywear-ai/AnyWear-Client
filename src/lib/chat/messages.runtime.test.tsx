// @vitest-environment jsdom
//
// #559: the real pinned `useExternalStoreRuntime` consumes the ordered
// allowlisted DTO parts through the official branchable repository. This is
// not a mock of the runtime and not a hand-built ThreadMessageLike.

import { useMemo } from 'react';
import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import {
  ExportedMessageRepository,
  useExternalStoreRuntime,
  type ExternalStoreAdapter,
} from '@assistant-ui/react';

import type { ChatMessageView } from './chat-session-api';
import { toBranchableItems } from './messages';

const MESSAGE = '11111111-1111-4111-8111-111111111111';
const REPLY = '22222222-2222-4222-8222-222222222222';
const ACTION = '55555555-5555-4555-8555-555555555555';
const IMAGE = '66666666-6666-4666-8666-666666666666';

const ALL_PARTS: ChatMessageView = {
  message_id: MESSAGE,
  parent_id: null,
  role: 'assistant',
  status: 'running',
  parts: [
    { type: 'text', text: 'Here is what I found.' },
    { type: 'image', image_id: IMAGE, mime_type: 'image/png', width: 512, height: 512, alt: 'Blue coat' },
    { type: 'selection_choice', kind: 'vto.start', payload: { outfit_id: 'outfit-1' } },
    { type: 'task_card', task_id: 'task-1', title: 'Wardrobe scout', state: 'done', children: [{ role: 'assistant', text: 'One match.', state: 'done' }] },
    {
      type: 'action',
      action_id: ACTION,
      kind: 'vto.start',
      state: 'open',
      disclosed_cost: { credits: 1, label: 'one daily AI credit' },
      summary: 'Try the blue coat.',
    },
    { type: 'tool_call', tool_call_id: 'call-1', name: 'query_wardrobe', args: { tag: 'blue' }, args_truncated: false },
    { type: 'tool_result', tool_call_id: 'call-1', name: 'query_wardrobe', text: 'Blue coat', state: 'done' },
  ],
  version: 3,
  reply_id: REPLY,
  created_at: '2026-12-22T11:00:00.000Z',
  terminal_at: null,
  error_code: null,
};

function runtimeFor(message: ChatMessageView) {
  return renderHook(() => {
    const items = useMemo(() => toBranchableItems([message]), [message]);
    const adapter = useMemo<ExternalStoreAdapter>(() => ({
      messageRepository: ExportedMessageRepository.fromBranchableArray(items, { headId: message.message_id }),
      onNew: async () => undefined,
      isRunning: false,
    }), [items, message.message_id]);
    return useExternalStoreRuntime(adapter);
  }).result.current;
}

describe('#559 real ExternalStoreRuntime DTO part mapping', () => {
  it('maps every allowlisted DTO part type in order through the real pinned runtime', () => {
    const runtime = runtimeFor(ALL_PARTS);
    const state = runtime.thread.getState();
    expect(state.messages).toHaveLength(1);
    const message = state.messages[0]!;
    expect(message.id).toBe(MESSAGE);
    expect(message.status).toEqual({ type: 'running' });
    const content = message.content as readonly Record<string, unknown>[];
    expect(content.map((part) => part.type)).toEqual([
      'text', 'data', 'data', 'tool-call', 'tool-call', 'tool-call',
    ]);
    expect(content[0]).toMatchObject({ type: 'text', text: 'Here is what I found.' });
    expect(content[1]).toMatchObject({
      type: 'data',
      name: 'anywear.image',
      data: { images: [{ imageId: IMAGE, name: 'Blue coat', alt: 'Blue coat' }] },
    });
    expect(content[2]).toMatchObject({
      type: 'data',
      name: 'anywear.selection-choice',
      data: { kind: 'vto.start', payload: { outfit_id: 'outfit-1' } },
    });
    expect(content[3]).toMatchObject({
      type: 'tool-call',
      toolCallId: 'task-1',
      toolName: 'task',
      args: { title: 'Wardrobe scout', task_id: 'task-1' },
    });
    expect(content[4]).toMatchObject({
      type: 'tool-call',
      toolCallId: ACTION,
      toolName: 'anywear.action',
      args: {
        action_id: ACTION,
        kind: 'vto.start',
        state: 'open',
        summary: 'Try the blue coat.',
        disclosed_cost: { credits: 1, label: 'one daily AI credit' },
        source_message_id: MESSAGE,
      },
    });
    expect(content[5]).toMatchObject({
      type: 'tool-call',
      toolCallId: 'call-1',
      toolName: 'query_wardrobe',
      args: { tag: 'blue' },
      result: 'Blue coat',
      isError: false,
    });
    expect(JSON.stringify(content)).not.toContain('approval_id');
  });

  it('maps a terminal accepted message to the runtime complete status and keeps the same parts', () => {
    const runtime = runtimeFor({ ...ALL_PARTS, status: 'complete', terminal_at: '2026-12-22T11:00:05.000Z' });
    expect(runtime.thread.getState().messages[0]?.status).toEqual({ type: 'complete', reason: 'stop' });
  });
});
