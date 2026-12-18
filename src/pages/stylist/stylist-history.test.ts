import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@ag-ui/client';
import { fromAgUiMessages } from '@assistant-ui/react-ag-ui';

import { foldJournalMessages } from '../../lib/chat/journal-page';
import { clearChatImageUrlCache } from '../../lib/chat/image-url-cache';
import type { ThreadHistoryEntry } from '../../lib/chat/history';
import type { ChatImageUrlLookup } from '../../lib/chat/image-service';
import {
  buildConversationHistory,
  buildPendingConversationView,
  buildPriorHistory,
  coalesceActivityOnlyRunMessages,
  mergeThreadMessages,
  unresolvedUserImageIds,
  withUnavailableUserImages,
} from './stylistHistory';

const RUN_1 = '11111111-1111-4111-8111-111111111111';
const RUN_2 = '22222222-2222-4222-8222-222222222222';
const CHAT_1 = 'a1111111-1111-4111-8111-111111111111';
const WARDROBE_1 = 'b1111111-1111-4111-8111-111111111111';
const CHAT_2 = 'a2222222-2222-4222-8222-222222222222';
const WARDROBE_2 = 'b2222222-2222-4222-8222-222222222222';
const URLS: Record<string, string> = {
  [CHAT_1]: 'https://signed.test/chat-1.webp',
  [WARDROBE_1]: 'https://signed.test/wardrobe-1.webp',
  [CHAT_2]: 'https://signed.test/chat-2.webp',
  [WARDROBE_2]: 'https://signed.test/wardrobe-2.webp',
};

function resolve(ids: readonly string[]): Promise<ChatImageUrlLookup> {
  return Promise.resolve(new Map(ids.map((id) => [
    id, URLS[id] === undefined ? { status: 'unavailable' as const } : { status: 'ok' as const, url: URLS[id] },
  ] as const)));
}

function user(id: string, text: string, imageId: string): Message {
  return {
    id,
    role: 'user',
    content: [
      { type: 'text', text },
      {
        type: 'image',
        source: { type: 'url', value: `anywear-image:${imageId}`, mimeType: 'image/jpeg' },
        metadata: { anywear: { imageId } },
      },
    ],
  } as unknown as Message;
}

function activity(id: string, imageId: string, name: string): Message {
  return { id, role: 'activity', activityType: 'anywear.image', content: { version: 1, images: [{ imageId, name, itemId: `item-${imageId}` }] } } as unknown as Message;
}

function assistant(id: string, text: string): Message {
  return { id, role: 'assistant', content: text };
}

function entries(): ThreadHistoryEntry[] {
  return [
    { runId: RUN_1, message: user('u1', 'Show me my coat', CHAT_1) },
    { runId: RUN_1, message: assistant('history:r1:0', 'Here is your coat.') },
    { runId: RUN_1, message: activity('history:r1:0:image', WARDROBE_1, 'Wool Coat') },
    { runId: RUN_2, message: user('u2', 'Show me the boots', CHAT_2) },
    { runId: RUN_2, message: assistant('history:r2:0', 'These are your boots.') },
    { runId: RUN_2, message: activity('history:r2:0:image', WARDROBE_2, 'Leather Boots') },
  ];
}

describe('conversation-wide history assembly (#500)', () => {
  it('restores two runs with sender, order and item association across a reload', async () => {
    const current = foldJournalMessages([
      { payload: { type: 'CUSTOM', name: 'anywear.user_message', value: { message: user('u2', 'Show me the boots', CHAT_2) } } },
      { payload: { type: 'TEXT_MESSAGE_CONTENT', messageId: 'live:r2:0', delta: 'These are your boots.' } },
      { payload: { type: 'ACTIVITY_SNAPSHOT', messageId: 'live:r2:0:image', activityType: 'anywear.image', content: { version: 1, images: [{ imageId: WARDROBE_2, name: 'Leather Boots' }] }, replace: true } },
    ]);
    const input = {
      historyEntries: entries(),
      currentRunId: RUN_2,
      currentMessages: current,
      showThinking: true,
      resolveImages: resolve,
    };
    const thread = await buildConversationHistory(input);

    expect(thread.map((message) => `${message.role}:${message.id}`)).toEqual([
      `user:u1`,
      `assistant:history:r1:0`,
      `user:u2`,
      `assistant:live:r2:0`,
    ]);

    const priorUser = thread[0] as { attachments?: Array<{ content?: Array<{ image?: string; providerMetadata?: unknown }> }> };
    expect(priorUser.attachments?.[0]?.content?.[0]?.image).toBe(URLS[CHAT_1]);
    expect(priorUser.attachments?.[0]?.content?.[0]?.providerMetadata).toEqual({ agui: { anywear: { imageId: CHAT_1 } } });
    const currentUser = thread[2] as { attachments?: Array<{ content?: Array<{ image?: string }> }> };
    expect(currentUser.attachments?.[0]?.content?.[0]?.image).toBe(URLS[CHAT_2]);

    const priorAssistant = thread[1] as unknown as { content: Array<{ type: string; name?: string; data?: { images: Array<{ name: string }> } }> };
    const priorData = priorAssistant.content.find((part) => part.type === 'data');
    expect(priorData?.name).toBe('agui-activity/anywear.image');
    expect(priorData?.data?.images[0].name).toBe('Wool Coat');
    const currentAssistant = thread[3] as unknown as { content: Array<{ type: string; name?: string; data?: { images: Array<{ name: string }> } }> };
    expect(currentAssistant.content.find((part) => part.type === 'data')?.data?.images[0].name).toBe('Leather Boots');

    // A reload rebuilds the same ids, senders and order deterministically.
    const reloaded = await buildConversationHistory(input);
    expect(reloaded.map((message) => `${message.role}:${message.id}`)).toEqual(
      thread.map((message) => `${message.role}:${message.id}`),
    );
  });

  it('excludes every entry of the current durable run and dedupes history entries by (run_id, message.id)', async () => {
    const duplicated = [...entries(), ...entries()];
    const prior = await buildPriorHistory(duplicated, RUN_2, true, resolve);
    expect(prior.map((message) => `${message.role}:${message.id}`)).toEqual([
      'user:u1', 'assistant:history:r1:0',
    ]);
    const thread = await buildConversationHistory({
      historyEntries: duplicated,
      currentRunId: RUN_2,
      currentMessages: [],
      showThinking: true,
      resolveImages: resolve,
    });
    expect(thread.map((message) => `${message.role}:${message.id}`)).toEqual(['user:u1', 'assistant:history:r1:0']);
  });

  it('keeps assistant-only pre-#500 history without inventing a user message', async () => {
    const legacy: ThreadHistoryEntry[] = [
      { runId: RUN_1, message: assistant('history:r1:0', 'Wear a warm coat.') },
    ];
    const thread = await buildConversationHistory({
      historyEntries: legacy,
      currentRunId: RUN_2,
      currentMessages: [],
      showThinking: true,
      resolveImages: resolve,
    });
    expect(thread.map((message) => `${message.role}:${message.id}`)).toEqual(['assistant:history:r1:0']);
    expect(JSON.stringify((thread[0] as { content: unknown }).content)).toContain('Wear a warm coat.');
  });

  it('makes no image request for text-only history and current messages', async () => {
    const resolveImages = vi.fn(resolve);
    const thread = await buildConversationHistory({
      historyEntries: [{ runId: RUN_1, message: assistant('history:r1:0', 'Just text.') }],
      currentRunId: RUN_2,
      currentMessages: [assistant('a2', 'More text.')],
      showThinking: true,
      resolveImages,
    });
    expect(resolveImages).not.toHaveBeenCalled();
    expect(thread).toHaveLength(2);
  });

  it('merges a repaint by message id and keeps the user messages and earlier runs', () => {
    const existing = [
      { id: 'u1', role: 'user', content: 'first' },
      { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'old reply' }] },
      { id: 'u2', role: 'user', content: 'just sent' },
      { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'partial' }] },
    ];
    const incoming = [
      { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'partial and more' }, { type: 'data', name: 'agui-activity/anywear.image', data: { version: 1, images: [{ imageId: WARDROBE_2, name: 'Boots' }] } }] },
    ];
    const merged = mergeThreadMessages(existing as never[], incoming as never[]) as Array<{ id: string; role: string; content?: unknown }>;
    expect(merged.map((message) => `${message.role}:${message.id}`)).toEqual(['user:u1', 'assistant:a1', 'user:u2', 'assistant:a2']);
    expect(merged[3].content).toEqual(incoming[0].content);
    // The input is never mutated.
    expect((existing[3] as { content: unknown }).content).toEqual([{ type: 'text', text: 'partial' }]);
  });

  it('keeps a just-sent user message that a cold rebuild has not yet journaled', async () => {
    const thread = await buildConversationHistory({
      historyEntries: [],
      currentRunId: RUN_2,
      currentMessages: [assistant('a2', 'reply')],
      showThinking: true,
      resolveImages: resolve,
    });
    const justSent = { id: 'u2', role: 'user', content: 'typed just now' };
    const merged = mergeThreadMessages([justSent] as never[], thread as never[]) as Array<{ id: string; role: string }>;
    expect(merged.map((message) => `${message.role}:${message.id}`)).toEqual(['user:u2', 'assistant:a2']);
  });
});

describe('canonical per-step activity images stay on one run root (#509)', () => {
  type ConvertedHistoryMessage = Parameters<typeof coalesceActivityOnlyRunMessages>[0][number];
  const dataPart = (name: string) => ({
    type: 'data',
    name: 'agui-activity/anywear.image',
    data: { version: 1, images: [{ imageId: CHAT_1, name }] },
  });
  const textPart = (text: string) => ({ type: 'text', text });
  const convertedAssistant = (
    id: string,
    content: readonly unknown[],
    fields: Record<string, unknown> = {},
  ): ConvertedHistoryMessage => ({
    id, role: 'assistant', content, ...fields,
  }) as unknown as ConvertedHistoryMessage;

  it('folds an empty image-carrier step into its following text root and returns exactly two replies', async () => {
    const firstRun = 'e075b4a9-ecd8-4334-817a-4da485189b35';
    const secondRun = 'c9d95c17-9f77-4300-9cf4-73a504208237';
    const firstText = "Here's what's in your wardrobe so far — just one item:\n\n- **Prada Argyle Short-sleeve Knit Top** (Top) — shown above.\n\nWant me to suggest outfits to pair it with, or add more pieces?";
    const secondText = "Happy to help — just say the word if you'd like outfit ideas or want to add more pieces.";
    const thread = await buildConversationHistory({
      historyEntries: [
        { runId: firstRun, message: assistant(`history:${firstRun}:4`, '') },
        { runId: firstRun, message: activity(`history:${firstRun}:4:image`, WARDROBE_1, 'Wool Coat') },
        { runId: firstRun, message: assistant(`history:${firstRun}:5`, firstText) },
        { runId: secondRun, message: assistant(`history:${secondRun}:1`, secondText) },
      ],
      currentRunId: secondRun,
      currentMessages: [assistant('d5232dcd-7209-4e9b-a2f6-33812f25afaa:1', secondText)],
      showThinking: true,
      resolveImages: resolve,
    });

    expect(thread.map((message) => `${message.role}:${message.id}`)).toEqual([
      `assistant:history:${firstRun}:5`,
      'assistant:d5232dcd-7209-4e9b-a2f6-33812f25afaa:1',
    ]);
    const first = thread[0] as unknown as {
      content: Array<{ type: string; text?: string; name?: string; data?: { images: Array<{ imageId: string; name: string }> } }>;
    };
    expect(first.content.map((part) => part.type)).toEqual(['data', 'text']);
    expect(first.content[0]?.name).toBe('agui-activity/anywear.image');
    expect(first.content[0]?.data?.images).toEqual([
      { imageId: WARDROBE_1, name: 'Wool Coat', itemId: `item-${WARDROBE_1}` },
    ]);
    expect(first.content[1]?.text).toBe(firstText);
    expect(thread.some((message) => message.id === `history:${firstRun}:4`)).toBe(false);
  });

  it('coalesces multiple activity-only steps in order into one text-bearing root', async () => {
    const thread = await buildConversationHistory({
      historyEntries: [
        { runId: RUN_1, message: assistant(`history:${RUN_1}:4`, '') },
        { runId: RUN_1, message: activity(`history:${RUN_1}:4:image`, WARDROBE_1, 'Wool Coat') },
        { runId: RUN_1, message: assistant(`history:${RUN_1}:5`, '') },
        { runId: RUN_1, message: activity(`history:${RUN_1}:5:image`, WARDROBE_2, 'Leather Boots') },
        { runId: RUN_1, message: assistant(`history:${RUN_1}:6`, 'Both pieces are shown.') },
      ],
      currentRunId: RUN_2,
      currentMessages: [],
      showThinking: true,
      resolveImages: resolve,
    });

    expect(thread.map((message) => `${message.role}:${message.id}`)).toEqual([
      `assistant:history:${RUN_1}:6`,
    ]);
    const parts = (thread[0] as unknown as {
      content: Array<{ type: string; text?: string; data?: { images: Array<{ imageId: string }> } }>;
    }).content;
    expect(parts.map((part) => part.type)).toEqual(['data', 'data', 'text']);
    expect(parts.slice(0, 2).map((part) => part.data?.images[0]?.imageId))
      .toEqual([WARDROBE_1, WARDROBE_2]);
    expect(parts[2]?.text).toBe('Both pieces are shown.');
  });

  it('keeps a trailing activity-only run visible and never merges across run boundaries', async () => {
    const thread = await buildConversationHistory({
      historyEntries: [
        { runId: RUN_1, message: assistant(`history:${RUN_1}:4`, '') },
        { runId: RUN_1, message: activity(`history:${RUN_1}:4:image`, WARDROBE_1, 'Wool Coat') },
        { runId: RUN_2, message: assistant(`history:${RUN_2}:1`, 'Second run text.') },
      ],
      currentRunId: CHAT_1,
      currentMessages: [],
      showThinking: true,
      resolveImages: resolve,
    });

    expect(thread.map((message) => `${message.role}:${message.id}`)).toEqual([
      `assistant:history:${RUN_1}:4`,
      `assistant:history:${RUN_2}:1`,
    ]);
    const first = thread[0] as unknown as { content: Array<{ type: string; text?: string }> };
    expect(first.content.map((part) => part.type)).toEqual(['data']);
    expect(first.content.some((part) => part.text === 'Second run text.')).toBe(false);
    expect(JSON.stringify(thread[1])).toContain('Second run text.');
  });

  it.each([
    {
      name: 'multiple adjacent activity-only messages before text',
      messages: [
        convertedAssistant('activity-1', [dataPart('first')]),
        convertedAssistant('activity-2', [dataPart('second')]),
        convertedAssistant('reply', [textPart('Final text.')]),
      ],
      ids: ['reply'],
      types: ['data', 'data', 'text'],
    },
    {
      name: 'an activity-only tail with no following text',
      messages: [
        convertedAssistant('reply', [textPart('Final text.')]),
        convertedAssistant('activity', [dataPart('tail')]),
      ],
      ids: ['reply', 'activity'],
      types: ['text', 'data'],
    },
    {
      name: 'a non-assistant boundary',
      messages: [
        convertedAssistant('activity', [dataPart('before boundary')]),
        { id: 'user', role: 'user', content: 'Question' } as unknown as ConvertedHistoryMessage,
        convertedAssistant('reply', [textPart('After boundary.')]),
      ],
      ids: ['activity', 'user', 'reply'],
      types: ['data', 'string', 'text'],
    },
    {
      name: 'reasoning mixed into the preceding data message',
      messages: [
        convertedAssistant('reasoning-and-data', [dataPart('first'), { type: 'reasoning', text: 'why' }]),
        convertedAssistant('reply', [textPart('Final text.')]),
      ],
      ids: ['reasoning-and-data', 'reply'],
      types: ['data', 'reasoning', 'text'],
    },
    {
      name: 'a tool-only assistant between the activity and the text',
      messages: [
        convertedAssistant('activity', [dataPart('first')]),
        convertedAssistant('tool', [{ type: 'tool-call', toolCallId: 'call-1', toolName: 'task', args: {} }]),
        convertedAssistant('reply', [textPart('Final text.')]),
      ],
      ids: ['activity', 'tool', 'reply'],
      types: ['data', 'tool-call', 'text'],
    },
  ])('preserves adjacent boundaries: $name', ({ messages, ids, types }) => {
    const result = coalesceActivityOnlyRunMessages(messages);
    expect(result.map((message) => message.id)).toEqual(ids);
    expect(result.flatMap((message) => (
      typeof message.content === 'string'
        ? ['string']
        : message.content.map((part) => String((part as { type?: unknown }).type))
    ))).toEqual(types);
  });

  it('preserves activity metadata and status and gives the text-bearing message precedence', () => {
    const activityStatus = { type: 'complete', reason: 'unknown' };
    const replyStatus = { type: 'complete', reason: 'stop' };
    const result = coalesceActivityOnlyRunMessages([
      convertedAssistant('activity', [dataPart('first')], {
        metadata: { custom: { activityMarker: 'kept', shared: 'activity' } },
        status: activityStatus,
      }),
      convertedAssistant('reply', [textPart('Final text.')], {
        metadata: { custom: { replyMarker: 'kept', shared: 'reply' } },
        status: replyStatus,
      }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 'reply',
      metadata: {
        custom: { activityMarker: 'kept', replyMarker: 'kept', shared: 'reply' },
      },
      status: replyStatus,
    });

    const inherited = coalesceActivityOnlyRunMessages([
      convertedAssistant('activity', [dataPart('first')], { status: activityStatus }),
      convertedAssistant('reply', [textPart('Final text.')]),
    ]);
    expect(inherited[0]).toMatchObject({ id: 'reply', status: activityStatus });
  });

  it('keeps actual converter opaqueReasoning beside target messageMetadata', async () => {
    const raw = [
      { id: 'hidden-reasoning', role: 'reasoning', content: '', encryptedValue: 'encrypted-reasoning' },
      assistant('carrier', ''),
      activity('activity', WARDROBE_1, 'Wool Coat'),
      { ...assistant('history:reply', 'Visible final text.'), metadata: {} },
    ] as unknown as Message[];
    const converted = fromAgUiMessages(raw, {
      showThinking: true,
      joinAdjacentAssistantMessages: true,
    }) as unknown as ConvertedHistoryMessage[];
    // Prove this is the real nested metadata shape, not a flat handcrafted mock.
    expect(converted).toHaveLength(2);
    expect(converted[0]?.metadata).toEqual({
      custom: {
        agui: {
          opaqueReasoning: [{ id: 'hidden-reasoning', encryptedValue: 'encrypted-reasoning' }],
        },
      },
    });
    expect(converted[1]?.metadata).toEqual({ custom: { agui: { messageMetadata: {} } } });

    const result = coalesceActivityOnlyRunMessages(converted);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 'history:reply',
      metadata: {
        custom: {
          agui: {
            opaqueReasoning: [{ id: 'hidden-reasoning', encryptedValue: 'encrypted-reasoning' }],
            messageMetadata: {},
          },
        },
      },
    });
    expect(result[0]?.content).toEqual([
      expect.objectContaining({ type: 'data', name: 'agui-activity/anywear.image' }),
      { type: 'text', text: 'Visible final text.' },
    ]);

    // The canonical builder runs the same actual converter path end to end.
    const built = await buildConversationHistory({
      historyEntries: raw.map((message) => ({ runId: RUN_1, message })),
      currentRunId: RUN_2,
      currentMessages: [],
      showThinking: true,
      resolveImages: resolve,
    });
    expect(built).toHaveLength(1);
    expect(built[0]?.id).toBe('history:reply');
    expect(built[0]).toMatchObject({
      metadata: {
        custom: {
          agui: {
            opaqueReasoning: [{ id: 'hidden-reasoning', encryptedValue: 'encrypted-reasoning' }],
            messageMetadata: {},
          },
        },
      },
    });
  });

  it('merges actual nested interrupts, pending ids and reasoning offsets in order', () => {
    const raw = [
      { id: 'hidden-before-carrier1', role: 'reasoning', content: '', encryptedValue: 'enc-a' },
      {
        id: 'carrier1', role: 'assistant', content: '',
        metadata: {
          custom: {
            agui: {
              interrupts: [{ id: 'gate-1', reason: 'tool_call', toolCallId: 'call-1' }],
              pendingToolCallIds: ['call-1'],
            },
          },
        },
      },
      activity('activity1', WARDROBE_1, 'Wool Coat'),
      { id: 'hidden-before-carrier2', role: 'reasoning', content: '', encryptedValue: 'enc-b' },
      {
        id: 'carrier2', role: 'assistant', content: '',
        metadata: {
          custom: {
            agui: {
              interrupts: [{ id: 'gate-2', reason: 'tool_call', toolCallId: 'call-2' }],
              pendingToolCallIds: ['call-2'],
            },
          },
        },
      },
      activity('activity2', WARDROBE_2, 'Leather Boots'),
      { id: 'hidden-before-target', role: 'reasoning', content: '', encryptedValue: 'enc-c' },
      {
        id: 'reply', role: 'assistant', content: 'Final.',
        metadata: {
          custom: {
            agui: {
              interrupts: [{ id: 'gate-target', reason: 'tool_call', toolCallId: 'call-target' }],
              pendingToolCallIds: ['call-target'],
              messageId: 'wire-target-id',
            },
          },
        },
      },
      { id: 'hidden-after-target', role: 'reasoning', content: '', encryptedValue: 'enc-d' },
    ] as unknown as Message[];
    const converted = fromAgUiMessages(raw, {
      showThinking: true,
      joinAdjacentAssistantMessages: true,
    }) as unknown as ConvertedHistoryMessage[];
    expect(converted).toHaveLength(3);
    expect(converted[0]?.metadata).toMatchObject({
      custom: { agui: { opaqueReasoning: [{ id: 'hidden-before-carrier1', encryptedValue: 'enc-a' }] } },
    });
    expect(converted[1]?.metadata).toMatchObject({
      custom: { agui: { opaqueReasoning: [{ id: 'hidden-before-carrier2', encryptedValue: 'enc-b' }] } },
    });
    expect(converted[2]?.metadata).toMatchObject({
      custom: {
        agui: {
          opaqueReasoning: [
            { id: 'hidden-before-target', encryptedValue: 'enc-c' },
            { id: 'hidden-after-target', encryptedValue: 'enc-d', after: true },
          ],
        },
      },
    });

    const result = coalesceActivityOnlyRunMessages(converted);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 'reply',
      metadata: {
        custom: {
          agui: {
            interrupts: [
              { id: 'gate-1', reason: 'tool_call', toolCallId: 'call-1' },
              { id: 'gate-2', reason: 'tool_call', toolCallId: 'call-2' },
              { id: 'gate-target', reason: 'tool_call', toolCallId: 'call-target' },
            ],
            pendingToolCallIds: ['call-1', 'call-2', 'call-target'],
            messageId: 'wire-target-id',
            opaqueReasoning: [
              { id: 'hidden-before-carrier1', encryptedValue: 'enc-a' },
              { id: 'hidden-before-carrier2', encryptedValue: 'enc-b', index: 1 },
              { id: 'hidden-before-target', encryptedValue: 'enc-c', index: 2 },
              { id: 'hidden-after-target', encryptedValue: 'enc-d', after: true },
            ],
          },
        },
      },
    });
    expect(result[0]?.content).toEqual([
      expect.objectContaining({ type: 'data', name: 'agui-activity/anywear.image' }),
      expect.objectContaining({ type: 'data', name: 'agui-activity/anywear.image' }),
      { type: 'text', text: 'Final.' },
    ]);
  });
});

describe('unavailable user-message images become the app-owned placeholder part (#500 review round 2)', () => {
  it('replaces only the failed attachment with an anywear.user-image data part, keeping text and other images', async () => {
    clearChatImageUrlCache();
    const thread = await buildConversationHistory({
      historyEntries: entries(),
      currentRunId: RUN_2,
      currentMessages: [],
      showThinking: true,
      resolveImages: async (ids) => new Map(ids.map((id) => [
        id,
        id === WARDROBE_1
          ? { status: 'ok' as const, url: URLS[WARDROBE_1] }
          : { status: 'unavailable' as const },
      ] as const)),
    });

    const user = thread[0] as unknown as {
      role: string;
      content: Array<{ type: string; name?: string; data?: unknown; text?: string }>;
      attachments?: unknown[];
    };
    expect(user.role).toBe('user');
    expect(user.attachments ?? []).toHaveLength(0);
    expect(JSON.stringify(user.content)).toContain('Show me my coat');
    const dataPart = user.content.find((part) => part.type === 'data');
    expect(dataPart?.name).toBe('anywear.user-image');
    expect(dataPart?.data).toEqual({ imageId: CHAT_1 });
    expect(JSON.stringify(user)).not.toContain(`anywear-image:${CHAT_1}`);

    // The other, signable image (the assistant activity) is untouched.
    const assistant = thread[1] as unknown as { content: Array<{ type: string; name?: string; data?: { images: Array<{ name: string }> } }> };
    const activity = assistant.content.find((part) => part.type === 'data');
    expect(activity?.name).toBe('agui-activity/anywear.image');
    expect(activity?.data?.images[0].name).toBe('Wool Coat');
    expect(JSON.stringify(assistant)).toContain(WARDROBE_1);
    expect(JSON.stringify(assistant)).not.toContain('https://signed.test/');
  });

  it('leaves an available user attachment as the official attachment tile', () => {
    const message = {
      id: 'u1',
      role: 'user',
      content: 'hello',
      attachments: [{
        id: 'a1',
        type: 'image',
        name: 'coat.jpg',
        status: { type: 'complete' },
        content: [{
          type: 'image',
          image: 'https://signed.test/ok.webp',
          providerMetadata: { agui: { anywear: { imageId: CHAT_1 } } },
        }],
      }],
    };
    const out = withUnavailableUserImages([message] as never[], new Set(['some-other-id']));
    expect(out[0]).toBe(message);
  });

  it('leaves a message with no failed attachment by reference', () => {
    const message = { id: 'u1', role: 'user', content: 'plain text' };
    const out = withUnavailableUserImages([message] as never[], new Set([CHAT_1]));
    expect(out[0]).toBe(message);
  });
});

describe('live thread unresolved user-image detection (#500 round 3)', () => {
  it('finds only stable anywear-image refs in user attachments or user content parts', () => {
    const messages = [
      { id: 'u1', role: 'user', content: 'text', attachments: [{ type: 'image', content: [{ type: 'image', image: `anywear-image:${CHAT_1}` }] }] },
      { id: 'u2', role: 'user', content: [{ type: 'image', image: `anywear-image:${CHAT_1}` }] },
      { id: 'a1', role: 'assistant', content: 'reply' },
      { id: 'u3', role: 'user', content: 'ok', attachments: [{ type: 'image', content: [{ type: 'image', image: 'https://signed.test/a.webp' }] }] },
    ];
    expect([...unresolvedUserImageIds(messages)]).toEqual([CHAT_1]);
    expect(unresolvedUserImageIds([{ id: 'u3', role: 'user', content: 'text', attachments: [] }]).size).toBe(0);
  });
});

describe('one-slot pending conversation projection (I+B)', () => {
  const parent = { runId: RUN_1, message: assistant('history:r1:0', 'Earlier reply.') };

  it('ordinary drops every current-run canonical item and keeps exactly one snapshot pending slot', async () => {
    const entries: ThreadHistoryEntry[] = [
      { runId: RUN_1, message: user('u1', 'First question', CHAT_1) },
      parent,
      { runId: RUN_2, message: user('u2', 'Admitted current question', CHAT_2) },
      { runId: RUN_2, message: assistant('history:r2:0', 'Committed preamble.') },
      { runId: RUN_2, message: activity('history:r2:0:image', WARDROBE_2, 'Wool Coat') },
      { runId: RUN_2, message: user('u2-duplicate', 'Admitted current question', CHAT_2) },
    ];
    const before = entries.map((entry) => entry.message.id);
    const view = await buildPendingConversationView({
      historyEntries: entries,
      currentRunId: RUN_2,
      read: {
        replacement: { version: 1, kind: 'ordinary', target: null },
        messages: [assistant('live-current', 'Pending answer.')],
        status: 'waiting_approval',
        interrupts: [],
        approvals: [],
        events: [],
      },
      showThinking: true,
      resolveImages: resolve,
    });

    expect(view.identity.kind).toBe('ordinary');
    expect(view.recovery).toBe(false);
    expect(view.messages.map((message) => `${message.role}:${message.id}`)).toEqual([
      `user:u1`,
      `assistant:history:r1:0`,
      `user:u2`,
      `assistant:live-current`,
    ]);
    expect(view.committedAssistantIds).toEqual(['history:r1:0']);
    expect(view.committedAssistantIds).not.toContain('live-current');
    expect(view.messages.some((message) => message.id === 'history:r2:0')).toBe(false);
    expect(view.messages.some((message) => message.id === 'u2-duplicate')).toBe(false);
    // Projection is view-only: the canonical read it was given is untouched.
    expect(entries.map((entry) => entry.message.id)).toEqual(before);
  });

  it('ordinary keeps the admitted user once when the snapshot has no user row', async () => {
    const view = await buildPendingConversationView({
      historyEntries: [
        { runId: RUN_1, message: parent.message },
        { runId: RUN_2, message: user('u2', 'Admitted current question', CHAT_2) },
      ],
      currentRunId: RUN_2,
      read: {
        replacement: { version: 1, kind: 'ordinary', target: null },
        messages: [assistant('live-current', 'Pending answer.')],
        status: 'running',
        interrupts: [],
        approvals: [],
        events: [],
      },
      showThinking: true,
      resolveImages: resolve,
    });
    expect(view.messages.map((message) => `${message.role}:${message.id}`)).toEqual([
      'assistant:history:r1:0', 'user:u2', 'assistant:live-current',
    ]);
  });

  it('replacement keeps the prefix through its retained parent user, withholds target and tail, and puts the pending slot at the target', async () => {
    const TAIL = '33333333-3333-4333-8333-333333333333';
    const BOUNDARY = '44444444-4444-4444-8444-444444444444';
    const entries: ThreadHistoryEntry[] = [
      { runId: RUN_1, message: user('u1', 'Earlier question', CHAT_1) },
      parent,
      { runId: RUN_2, message: user('u2', 'Parent question', CHAT_2) },
      { runId: RUN_2, message: assistant('history:r2:0', 'Target reply.') },
      { runId: RUN_2, message: assistant('history:r2:1', 'Target tail.') },
      { runId: TAIL, message: user('u3', 'Interleaved old-tail question', CHAT_2) },
      { runId: TAIL, message: assistant('history:r3:0', 'Old tail reply.') },
      { runId: BOUNDARY, message: assistant('history:r4:0', 'Last affected reply.') },
    ];
    const view = await buildPendingConversationView({
      historyEntries: entries,
      currentRunId: BOUNDARY,
      read: {
        replacement: {
          version: 1,
          kind: 'replacement',
          target: {
            anchor: 'history:r2:0',
            reply_run_id: RUN_2,
            withhold_through_reply_run_id: BOUNDARY,
          },
        },
        messages: [assistant('live-new', 'Replacement pending.')],
        status: 'waiting_approval',
        interrupts: [],
        approvals: [],
        events: [],
      },
      showThinking: true,
      resolveImages: resolve,
    });
    expect(view.identity.kind).toBe('replacement');
    expect(view.recovery).toBe(false);
    expect(view.messages.map((message) => `${message.role}:${message.id}`)).toEqual([
      'user:u1', 'assistant:history:r1:0', 'user:u2', 'assistant:live-new',
    ]);
    for (const hidden of ['history:r2:0', 'history:r2:1', 'u3', 'history:r3:0', 'history:r4:0']) {
      expect(view.messages.some((message) => message.id === hidden)).toBe(false);
    }
    expect(view.committedAssistantIds).not.toContain('live-new');
    expect(entries.some((entry) => entry.message.id === 'history:r2:0')).toBe(true);
  });

  it('replacement withholds a trailing retired user-only image tail and keeps the admitted current image user', async () => {
    const RETIRED = '33333333-3333-4333-8333-333333333333';
    const CURRENT = '55555555-5555-4555-8555-555555555555';
    const entries: ThreadHistoryEntry[] = [
      { runId: RUN_1, message: user('u0', 'Root question', CHAT_1) },
      { runId: RUN_1, message: assistant('history:r1:0', 'Earlier committed reply.') },
      { runId: RUN_2, message: user('u1', 'Parent question', CHAT_2) },
      { runId: RUN_2, message: assistant('history:r2:1', 'Target reply.') },
      { runId: RETIRED, message: user('u2-image', 'Retired image-only tail question', CHAT_2) },
    ];
    const canonicalBefore = structuredClone(entries);
    const currentUser = user('current-image-user', 'Current image question', CHAT_1);
    const view = await buildPendingConversationView({
      historyEntries: entries,
      currentRunId: CURRENT,
      read: {
        replacement: {
          version: 1,
          kind: 'replacement',
          target: {
            anchor: 'history:r2:1',
            reply_run_id: RUN_2,
            withhold_through_reply_run_id: RUN_2,
          },
        },
        messages: [currentUser, assistant('live-pending', 'Replacement pending.')],
        status: 'waiting_approval',
        interrupts: [],
        approvals: [],
        events: [],
      },
      showThinking: true,
      resolveImages: resolve,
    });

    expect(view.identity.kind).toBe('replacement');
    expect(view.recovery).toBe(false);
    expect(view.messages.map((message) => `${message.role}:${message.id}`)).toEqual([
      'user:u0',
      'assistant:history:r1:0',
      'user:u1',
      'user:current-image-user',
      'assistant:live-pending',
    ]);
    expect(view.messages.some((message) => message.id === 'history:r2:1')).toBe(false);
    expect(view.messages.some((message) => message.id === 'u2-image')).toBe(false);
    expect(view.committedAssistantIds).toEqual(['history:r1:0']);
    expect(view.committedAssistantIds).not.toContain('live-pending');
    // Withholding is view-only; the authoritative history and its image refs
    // stay byte-for-byte untouched.
    expect(entries).toEqual(canonicalBefore);
  });

  it('leaves canonical history unchanged and guesses no pending slot when the active target is invalid', async () => {
    const entries: ThreadHistoryEntry[] = [
      { runId: RUN_2, message: user('u2', 'Parent question', CHAT_2) },
      { runId: RUN_2, message: assistant('history:r2:0', 'Canonical target.') },
    ];
    const view = await buildPendingConversationView({
      historyEntries: entries,
      currentRunId: '33333333-3333-4333-8333-333333333333',
      read: {
        replacement: {
          version: 1,
          kind: 'replacement',
          target: {
            anchor: 'history:other:0',
            reply_run_id: RUN_2,
            withhold_through_reply_run_id: RUN_2,
          },
        },
        messages: [assistant('live-new', 'Must not be shown.')],
        status: 'waiting_approval',
        interrupts: [],
        approvals: [],
        events: [],
      },
      showThinking: true,
      resolveImages: resolve,
    });
    expect(view.identity.kind).toBe('unknown');
    expect(view.recovery).toBe(true);
    expect(view.messages.map((message) => `${message.role}:${message.id}`)).toEqual([
      'user:u2', 'assistant:history:r2:0',
    ]);
    expect(view.messages.some((message) => message.id === 'live-new')).toBe(false);
  });
});
