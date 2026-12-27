/* eslint-disable react-refresh/only-export-components -- this is a Playwright harness page, not an HMR module. */
// Browser harness for #559 O7 compact subagent task activity.
//
// Default mode serves a real accepted task_card with terminal tool_activity.
// `?stream` emits task start + live task_activity running→done/failed rows and
// then commits the accepted artifact with the same ids/order/states.
// `?mode=failed` / `?mode=cancelled` are authoritative terminal snapshots with
// no artifact, proving no activity rows are fabricated.

import { createRoot } from 'react-dom/client';

import '../src/lib/amplify';
import '../src/index.css';
import '../src/mobile/mobile.css';

import { StylistConversation } from '../src/pages/stylist/StylistPage';
import {
  ChatMessagesClient,
  type ChatMessagePart,
  type ChatMessageView,
} from '../src/lib/chat/chat-session-api';
import { AgentActionsClient } from '../src/lib/chat/actions-api';
import { ChatImageService } from '../src/lib/chat/image-service';
import { AllowServiceExecutor } from '../src/lib/chat/service-allow';
import { useChatCapabilityStore } from '../src/store/chatCapabilityStore';
import type { StylistConversationClients } from '../src/pages/stylist/stylistAgent';

const THREAD = '11111111-1111-4111-8111-111111111111';
const TS = '2026-12-22T11:00:00.000Z';
const QUERY = new URLSearchParams(window.location.search);
const MODE = QUERY.get('mode') ?? 'accepted';
const STREAM_MODE = QUERY.has('stream');
const CAPABILITY_MISSING = QUERY.get('capability') === 'missing';
const STORAGE_KEY = 'o7-task-activity-accepted-v1';
const TASK_ID = 'call-task';
const FIRST = '00000000-0000-4000-8000-000000000001';
const SECOND = '00000000-0000-4000-8000-000000000002';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function text(part: string): ChatMessagePart[] {
  return [{ type: 'text', text: part }];
}

function terminalActivity() {
  return {
    version: 1 as const,
    entries: [
      { activity_id: FIRST, tool_name: 'query_wardrobe' as const, state: 'done' as const },
      { activity_id: SECOND, tool_name: 'get_weather' as const, state: 'failed' as const },
    ],
    truncated: false,
  };
}

function acceptedParts(): ChatMessagePart[] {
  if (MODE === 'failed') {
    return [{
      type: 'task_card',
      task_id: TASK_ID,
      title: 'Find wardrobe facts',
      subagent_type: 'wardrobe_scout',
      state: 'failed',
      children: [],
    }];
  }
  if (MODE === 'cancelled') return text('Stopped. No further activity was recorded.');
  if (MODE === 'empty') {
    return [
      { type: 'text', text: 'Here is what I found.' },
      {
        type: 'task_card',
        task_id: TASK_ID,
        title: 'Find wardrobe facts',
        subagent_type: 'wardrobe_scout',
        state: 'done',
        children: [{ role: 'assistant', text: 'Two coats are available.', state: 'done' }],
        tool_activity: { version: 1, entries: [], truncated: true, incomplete: true },
      },
    ];
  }
  return [
    { type: 'text', text: 'Here is what I found.' },
    {
      type: 'task_card',
      task_id: TASK_ID,
      title: 'Find wardrobe facts',
      subagent_type: 'wardrobe_scout',
      state: 'done',
      children: [{ role: 'assistant', text: 'Two coats are available.', state: 'done' }],
      tool_activity: terminalActivity(),
    },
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
    status: MODE === 'cancelled' && assistant ? 'cancelled' : MODE === 'failed' && assistant ? 'failed' : 'complete',
    parts: text(body),
    version: 1,
    reply_id: assistant ? id : null,
    created_at: TS,
    terminal_at: assistant ? '2026-12-22T11:00:01.000Z' : null,
    error_code: MODE === 'cancelled' && assistant ? 'stopped' : null,
    ...extra,
  };
}

interface PendingTurn {
  readonly replyId: string;
  readonly assistantId: string;
  readonly userId: string;
}

interface SavedConversation {
  readonly messages: ChatMessageView[];
  readonly defaultHeadId: string | null;
}

function readSaved(): SavedConversation | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as SavedConversation;
    return Array.isArray(parsed.messages) && parsed.messages.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

let sequence = 1;
const state = {
  checkpoint: 1,
  viewCheckpointId: 'cp-1',
  defaultHeadId: 'a1' as string | null,
  messages: [] as ChatMessageView[],
  pending: null as PendingTurn | null,
  requests: [] as string[],
  awaitingMid: false,
  awaitingFinish: false,
  doneSent: false,
};

const saved = STREAM_MODE ? readSaved() : null;
if (saved !== null) {
  state.messages = saved.messages;
  state.defaultHeadId = saved.defaultHeadId;
} else if (STREAM_MODE) {
  state.messages = [
    view('u1', 'user', 'Earlier question', null),
    view('a1', 'assistant', 'Earlier accepted answer.', 'u1'),
  ];
} else {
  state.messages = [
    view('u1', 'user', 'What should I wear?', null),
    view('a1', 'assistant', '', 'u1', { parts: acceptedParts(), reply_id: 'a1' }),
  ];
}

let midResolver: (() => void) | null = null;
let finishResolver: (() => void) | null = null;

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
  const stream = new ReadableStream<Uint8Array>({ start(next) { controller = next; } });
  const pending = state.pending;
  const assistant = state.messages.find((message) => message.message_id === pending?.assistantId);
  if (pending === null || assistant === undefined || pending.replyId !== replyId) {
    controller.close();
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  let aborted = false;
  signal?.addEventListener('abort', () => {
    aborted = true;
    midResolver?.();
    finishResolver?.();
  }, { once: true });
  sendEvent(controller, 'snapshot', { reply_id: replyId, conversation_id: THREAD, message: assistant });
  sendEvent(controller, 'status', { reply_id: replyId, status: 'running', terminal: false });

  void (async () => {
    await wait(80);
    if (aborted) return;
    sendEvent(controller, 'delta', { reply_id: replyId, text: 'Let me check your wardrobe.' });
    await wait(80);
    if (aborted) return;
    sendEvent(controller, 'tool', {
      reply_id: replyId, phase: 'start', tool_call_id: TASK_ID, name: 'task', ok: null,
      subagent_type: 'wardrobe_scout', description: 'Find wardrobe facts',
    });
    await wait(80);
    if (aborted) return;
    sendEvent(controller, 'task_activity', {
      reply_id: replyId, task_id: TASK_ID, activity_id: FIRST, tool_name: 'query_wardrobe',
      state: 'running', order: 1,
    });
    sendEvent(controller, 'task_activity', {
      reply_id: replyId, task_id: TASK_ID, activity_id: SECOND, tool_name: 'get_weather',
      state: 'running', order: 2,
    });
    state.awaitingMid = true;
    await new Promise<void>((resolve) => { midResolver = resolve; });
    midResolver = null;
    state.awaitingMid = false;
    if (aborted) return;
    sendEvent(controller, 'task_activity', {
      reply_id: replyId, task_id: TASK_ID, activity_id: FIRST, tool_name: 'query_wardrobe',
      state: 'done', order: 1,
    });
    sendEvent(controller, 'task_activity', {
      reply_id: replyId, task_id: TASK_ID, activity_id: SECOND, tool_name: 'get_weather',
      state: 'failed', order: 2,
    });
    // A duplicate late running hint cannot regress a terminal row.
    sendEvent(controller, 'task_activity', {
      reply_id: replyId, task_id: TASK_ID, activity_id: FIRST, tool_name: 'query_wardrobe',
      state: 'running', order: 1,
    });
    await wait(80);
    if (aborted) return;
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
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
      messages: state.messages,
      defaultHeadId: state.defaultHeadId,
    }));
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
      ...(CAPABILITY_MISSING ? {} : { task_activity: { version: 1, min_client_version: 28 } }),
      conversations: { version: 1, enabled: true },
      try_on_selection: { version: 1, min_client_version: 28 },
      image_input: { available: false },
      image_output: { max_images_per_message: 4 },
    });
  }
  if (method === 'GET' && path === `/chat/threads/${THREAD}/history`) {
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

useChatCapabilityStore.setState({
  loaded: true,
  loading: false,
  conversationsEnabled: true,
  checkpointMemoryGate: 'enabled',
  taskActivityEnabled: !CAPABILITY_MISSING,
});

declare global {
  interface Window {
    __taskActivityHarness: {
      readonly state: typeof state;
      waitingForMid: () => boolean;
      releaseMid: () => boolean;
      waitingForFinish: () => boolean;
      releaseFinish: () => boolean;
    };
  }
}

window.__taskActivityHarness = {
  state,
  waitingForMid: () => state.awaitingMid,
  releaseMid: () => {
    const resolve = midResolver;
    if (resolve === null) return false;
    resolve();
    return true;
  },
  waitingForFinish: () => state.awaitingFinish,
  releaseFinish: () => {
    const resolve = finishResolver;
    if (resolve === null) return false;
    resolve();
    return true;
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
