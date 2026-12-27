/* eslint-disable react-refresh/only-export-components -- this is a Playwright harness page, not an HMR module. */
// Browser harness for #559 show_wardrobe_images image activities.
//
// Default mode serves a real accepted assistant message with text, a
// show_wardrobe_images root tool call/result and its image_activity (4 refs).
// `?stream` starts from an earlier accepted turn and emits a live SSE tool end
// frame carrying the same refs before done, then commits the accepted snapshot.

import { createRoot } from 'react-dom/client';

import '../src/lib/amplify';
import '../src/index.css';
import '../src/mobile/mobile.css';

import { StylistConversation } from '../src/pages/stylist/StylistPage';
import {
  ChatMessagesClient,
  type ChatImageActivityImage,
  type ChatMessagePart,
  type ChatMessageView,
} from '../src/lib/chat/chat-session-api';
import { AgentActionsClient } from '../src/lib/chat/actions-api';
import { ChatImageService } from '../src/lib/chat/image-service';
import { AllowServiceExecutor } from '../src/lib/chat/service-allow';
import type { StylistConversationClients } from '../src/pages/stylist/stylistAgent';

const THREAD = '11111111-1111-4111-8111-111111111111';
const TS = '2026-12-22T11:00:00.000Z';
const QUERY = new URLSearchParams(window.location.search);
const STREAM_MODE = QUERY.has('stream');
const TOOL_FIRST = QUERY.get('order') === 'tool-first';
const GATED_INITIAL = QUERY.has('gated');
const TEXT = 'Here are four pieces from your wardrobe.';
const TRAILING_TEXT = 'Choose any piece to style.';
const IMAGE_REFS: readonly ChatImageActivityImage[] = [
  { image_id: '77777777-7777-4777-8777-777777777777', item_id: '11111111-1111-4111-8111-111111111111', name: 'Wool coat' },
  { image_id: '88888888-8888-4888-8888-888888888888', item_id: '22222222-2222-4222-8222-222222222222', name: 'Leather boots' },
  { image_id: '99999999-9999-4999-8999-999999999999', item_id: '33333333-3333-4333-8333-333333333333', name: 'Silk scarf' },
  { image_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', item_id: '44444444-4444-4444-8444-444444444444', name: 'Cotton shirt' },
];
const TOOL_CALL_ID = 'call-images';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function text(part: string): ChatMessagePart[] {
  return [{ type: 'text', text: part }];
}

function acceptedParts(firstText = TEXT): ChatMessagePart[] {
  return [
    { type: 'text', text: firstText },
    {
      type: 'tool_call',
      tool_call_id: TOOL_CALL_ID,
      name: 'show_wardrobe_images',
      args: { limit: 4 },
      args_truncated: false,
    },
    {
      type: 'tool_result',
      tool_call_id: TOOL_CALL_ID,
      name: 'show_wardrobe_images',
      text: '{"ok":true,"value":{"images":[]}}',
      state: 'done',
    },
    { type: 'image_activity', images: IMAGE_REFS },
    { type: 'text', text: TRAILING_TEXT },
  ];
}

function view(
  id: string,
  role: 'user' | 'assistant',
  body: string,
  parentId: string | null,
  extra: Partial<ChatMessageView> = {},
): ChatMessageView {
  const assistant = role === 'assistant';
  return {
    message_id: id,
    parent_id: parentId,
    role,
    status: 'complete',
    parts: text(body),
    version: 1,
    reply_id: assistant ? id : null,
    created_at: TS,
    terminal_at: assistant ? '2026-12-22T11:00:01.000Z' : null,
    error_code: null,
    ...extra,
  };
}

interface PendingTurn {
  readonly replyId: string;
  readonly assistantId: string;
  readonly userId: string;
}

let sequence = 1;
const state = {
  checkpoint: 1,
  viewCheckpointId: 'cp-1',
  defaultHeadId: null as string | null,
  messages: [] as ChatMessageView[],
  pending: null as PendingTurn | null,
  requests: [] as string[],
  imageUrlRequests: [] as string[][],
  deltaCount: 0,
  toolEndSent: false,
  doneSent: false,
  awaitingFinish: false,
};

state.messages = STREAM_MODE
  ? [
      view('u1', 'user', 'Earlier question', null),
      view('a1', 'assistant', 'Earlier accepted answer.', 'u1'),
    ]
  : [
      view('u1', 'user', 'Show me some wardrobe images.', null),
      view('a1', 'assistant', '', 'u1', { parts: acceptedParts(), reply_id: 'a1' }),
    ];
state.defaultHeadId = STREAM_MODE ? 'a1' : 'a1';

let finishResolver: (() => void) | null = null;
let initialHistoryResolver: (() => void) | null = null;
let initialHistoryReleased = false;

function bump(): void {
  state.checkpoint += 1;
  state.viewCheckpointId = `cp-${state.checkpoint}`;
}

function sendEvent(
  controller: ReadableStreamDefaultController<Uint8Array>,
  event: string,
  data: unknown,
): void {
  try {
    controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  } catch {
    // The reader aborted; the accepted snapshot remains the authority.
  }
}

async function wait(ms: number): Promise<void> {
  await new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

function streamReply(replyId: string, signal: AbortSignal | null): Response {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(next) { controller = next; },
  });
  const pending = state.pending;
  const assistant = state.messages.find((message) => message.message_id === pending?.assistantId);
  if (pending === null || assistant === undefined || pending.replyId !== replyId) {
    controller.close();
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  let aborted = false;
  signal?.addEventListener('abort', () => {
    aborted = true;
    finishResolver?.();
  }, { once: true });
  sendEvent(controller, 'snapshot', { reply_id: replyId, conversation_id: THREAD, message: assistant });
  sendEvent(controller, 'status', { reply_id: replyId, status: 'running', terminal: false });

  void (async () => {
    if (TOOL_FIRST) {
      await wait(80);
      if (aborted) return;
      sendEvent(controller, 'tool', {
        reply_id: replyId,
        phase: 'start',
        tool_call_id: TOOL_CALL_ID,
        name: 'show_wardrobe_images',
        ok: null,
      });
      await wait(80);
      if (aborted) return;
      sendEvent(controller, 'delta', { reply_id: replyId, text: TEXT });
      state.deltaCount = 1;
    } else {
      await wait(80);
      if (aborted) return;
      sendEvent(controller, 'delta', { reply_id: replyId, text: TEXT });
      state.deltaCount = 1;
      await wait(80);
      if (aborted) return;
      sendEvent(controller, 'tool', {
        reply_id: replyId,
        phase: 'start',
        tool_call_id: TOOL_CALL_ID,
        name: 'show_wardrobe_images',
        ok: null,
      });
    }
    await wait(80);
    if (aborted) return;
    sendEvent(controller, 'tool', {
      reply_id: replyId,
      phase: 'end',
      tool_call_id: TOOL_CALL_ID,
      name: 'show_wardrobe_images',
      ok: true,
      images: IMAGE_REFS,
    });
    state.toolEndSent = true;
    state.awaitingFinish = true;
    await new Promise<void>((resolve) => { finishResolver = resolve; });
    finishResolver = null;
    state.awaitingFinish = false;
    if (aborted) return;
    state.messages = state.messages.map((message) => (
      message.message_id === pending.assistantId
        ? {
            ...message,
            status: 'complete',
            parts: acceptedParts(),
            terminal_at: '2026-12-22T11:00:05.000Z',
            version: message.version + 1,
          }
        : message
    ));
    state.pending = null;
    bump();
    state.doneSent = true;
    sendEvent(controller, 'done', {
      reply_id: replyId,
      conversation_id: THREAD,
      status: 'complete',
      terminal: true,
      view_checkpoint_id: state.viewCheckpointId,
    });
    try {
      controller.close();
    } catch {
      // Already closed.
    }
  })();

  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function fakeFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input), 'http://agent.test');
  const path = url.pathname;
  const method = (init.method ?? 'GET').toUpperCase();
  state.requests.push(`${method} ${path}`);
  if (method === 'GET' && path === '/chat/capabilities') {
    return json({
      chat_protocol: 'durable-checkpoint-v1',
      min_client_version: 28,
      durable_checkpoint: { version: 1, min_client_version: 28 },
      checkpoint_memory: { version: 1, min_client_version: 28 },
      structured_proposals: { version: 1, min_client_version: 28 },
      task_activity: { version: 1, min_client_version: 28 },
      conversations: { version: 1, enabled: true },
      try_on_selection: { version: 1, min_client_version: 28 },
      image_input: {
        available: false,
        types: ['image/jpeg', 'image/png', 'image/webp'],
        max_bytes: 10485760,
        min_side_px: 64,
        max_side_px: 8192,
        max_pixels: 50000000,
        max_images_per_message: 4,
        vision_model_configured: false,
      },
      image_output: { max_images_per_message: 4 },
    });
  }
  if (method === 'POST' && path === '/images/urls') {
    const body = JSON.parse(String(init.body ?? '{}')) as { readonly imageIds?: string[] };
    const ids = Array.isArray(body.imageIds) ? body.imageIds : [];
    state.imageUrlRequests.push([...ids]);
    return json({
      items: ids.map((imageId) => ({
        imageId,
        status: 'ok',
        urls: { display: `https://signed.example.test/display/${imageId}.svg` },
      })),
    });
  }
  if (method === 'GET' && path === `/chat/threads/${THREAD}/history`) {
    if (GATED_INITIAL && !initialHistoryReleased) {
      await new Promise<void>((resolve) => { initialHistoryResolver = resolve; });
    }
    return json({
      conversation_id: THREAD,
      view_checkpoint_id: state.viewCheckpointId,
      default_head_id: state.defaultHeadId,
      messages: state.messages,
      next_cursor: null,
    });
  }
  if (method === 'POST' && path === `/chat/threads/${THREAD}/messages`) {
    const body = JSON.parse(String(init.body ?? '{}')) as {
      readonly parent_id?: string | null;
      readonly parts?: ChatMessagePart[];
    };
    sequence += 1;
    const userId = `u-${sequence}`;
    const assistantId = `a-${sequence}`;
    state.messages = [
      ...state.messages,
      view(userId, 'user', '', body.parent_id ?? null, { parts: body.parts ?? [] }),
      view(assistantId, 'assistant', '', userId, { status: 'pending', reply_id: assistantId, parts: [] }),
    ];
    state.defaultHeadId = assistantId;
    state.pending = { replyId: assistantId, assistantId, userId };
    bump();
    return json({
      conversation_id: THREAD,
      turn_id: `turn-${sequence}`,
      user_message_id: userId,
      assistant_message_id: assistantId,
      reply_id: assistantId,
      duplicate: false,
    }, 201);
  }
  const streamMatch = /^\/chat\/replies\/([^/]+)\/stream$/.exec(path);
  if (method === 'GET' && streamMatch !== null) {
    return streamReply(decodeURIComponent(streamMatch[1] ?? ''), init.signal ?? null);
  }
  return json({ error: 'not_found' }, 404);
}

const clients: StylistConversationClients = {
  messages: new ChatMessagesClient({
    baseUrl: 'http://agent.test',
    clientVersion: 28,
    getAuthToken: async () => 'harness-owner-bearer',
    fetch: fakeFetch,
  }),
  actions: new AgentActionsClient({
    baseUrl: 'http://agent.test',
    clientVersion: 28,
    getAuthToken: async () => 'harness-owner-bearer',
    fetch: fakeFetch,
  }),
  images: new ChatImageService({
    baseUrl: 'http://agent.test',
    clientVersion: 28,
    getAuthToken: async () => 'harness-owner-bearer',
    fetch: fakeFetch,
  }),
  serviceAllow: new AllowServiceExecutor(),
};

declare global {
  interface Window {
    __imageActivityHarness: {
      readonly state: typeof state;
      waitingForFinish: () => boolean;
      releaseFinish: () => boolean;
      waitingForInitialHistory: () => boolean;
      releaseInitialHistory: () => void;
    };
  }
}

window.__imageActivityHarness = {
  state,
  waitingForFinish: () => state.awaitingFinish,
  releaseFinish: () => {
    const resolve = finishResolver;
    if (resolve === null) return false;
    resolve();
    return true;
  },
  waitingForInitialHistory: () => initialHistoryResolver !== null,
  releaseInitialHistory: () => {
    initialHistoryReleased = true;
    const resolve = initialHistoryResolver;
    initialHistoryResolver = null;
    resolve?.();
  },
};

function Harness() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100vw' }}>
      <StylistConversation threadId={THREAD} isDraft={false} clients={clients} />
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Harness />);
