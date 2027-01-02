/* eslint-disable react-refresh/only-export-components -- this is a Playwright harness page, not an HMR module. */
// Browser regression harness for the #559 draft → list-backed thread handoff.
//
// Mounts the real StylistLayerHost (its real selection resolution, detail
// query and keyed SessionConversation) over the real StylistConversation /
// SessionThread / pinned ExternalStoreRuntime. Only the HTTP boundary is
// mocked in-page. The admission receipt, thread detail read and accepted
// history reads can be gated so the browser can inspect the exact handoff.

import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import '../src/lib/amplify';
import '../src/index.css';
import '../src/mobile/mobile.css';

import StylistLayerHost from '../src/components/stylist/StylistLayer';
import type { ChatMessagePart, ChatMessageView } from '../src/lib/chat/chat-session-api';
import { useChatCapabilityStore } from '../src/store/chatCapabilityStore';
import { useChatLayerStore } from '../src/store/chatLayerStore';
import { useChatSessionStore } from '../src/store/chatSessionStore';

const SUBJECT_KEY = 'anywear-chat:v5:issuer:subject';
const SAVED_SERVER_STATE_KEY = '__anywear_stylist_draft_handoff_server_state';
const TS = '2026-12-22T11:00:00.000Z';
const FINAL_TEXT =
  'Here is the new recommendation for your wardrobe. ' +
  'This draft became a list-backed conversation at the admission receipt, ' +
  'before its accepted history read completed.';

const CAPABILITIES = {
  chat_protocol: 'durable-checkpoint-v1',
  min_client_version: 28,
  durable_checkpoint: { version: 1, min_client_version: 28 },
  checkpoint_memory: { version: 1, min_client_version: 28 },
  structured_proposals: { version: 1, min_client_version: 28 },
  task_activity: { version: 1, min_client_version: 28 },
  conversations: { version: 1, enabled: true },
  image_input: { available: false },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function view(
  id: string,
  role: 'user' | 'assistant',
  text: string,
  parentId: string | null,
  extra: Partial<ChatMessageView> = {},
): ChatMessageView {
  const assistant = role === 'assistant';
  return {
    message_id: id,
    parent_id: parentId,
    role,
    status: 'complete',
    parts: text === '' ? [] : [{ type: 'text', text }],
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

const state = {
  checkpoint: 1,
  viewCheckpointId: 'cp-1',
  defaultHeadId: null as string | null,
  messages: [] as ChatMessageView[],
  pending: null as PendingTurn | null,
  admitted: false,
  requests: [] as string[],
  sequence: 0,
  conversationId: null as string | null,
};

try {
  const saved = sessionStorage.getItem(SAVED_SERVER_STATE_KEY);
  if (saved !== null) {
    const parsed = JSON.parse(saved) as {
      checkpoint?: number;
      viewCheckpointId?: string;
      defaultHeadId?: string | null;
      messages?: ChatMessageView[];
      pending?: PendingTurn | null;
      admitted?: boolean;
      sequence?: number;
      conversationId?: string | null;
    };
    state.checkpoint = parsed.checkpoint ?? 1;
    state.viewCheckpointId = parsed.viewCheckpointId ?? 'cp-1';
    state.defaultHeadId = parsed.defaultHeadId ?? null;
    state.messages = Array.isArray(parsed.messages) ? parsed.messages : [];
    state.pending = parsed.pending ?? null;
    state.admitted = parsed.admitted === true;
    state.sequence = parsed.sequence ?? 0;
    state.conversationId = parsed.conversationId ?? null;
  }
} catch {
  // The first load has no saved fake-server state.
}

function saveServerState(): void {
  try {
    sessionStorage.setItem(SAVED_SERVER_STATE_KEY, JSON.stringify({
      checkpoint: state.checkpoint,
      viewCheckpointId: state.viewCheckpointId,
      defaultHeadId: state.defaultHeadId,
      messages: state.messages,
      pending: state.pending,
      admitted: state.admitted,
      sequence: state.sequence,
      conversationId: state.conversationId,
    }));
  } catch {
    // Storage unavailable; reload assertions fail loudly.
  }
}

function bump(): void {
  state.checkpoint += 1;
  state.viewCheckpointId = `cp-${state.checkpoint}`;
}

function summary(id: string) {
  return {
    thread_id: id,
    title: 'New chat',
    title_source: 'auto',
    title_version: 1,
    created_at: TS,
    last_activity_at: TS,
    default_head_id: state.defaultHeadId,
    latest_reply: null,
  };
}

let holdAdmission = false;
let admissionRelease: (() => void)[] = [];
let holdHistory = false;
let historyRelease: (() => void)[] = [];
let holdDetail = false;
let detailRelease: (() => void)[] = [];
let historyFailureStatus: number | null = null;
let directComplete = false;

function sendEvent(
  controller: ReadableStreamDefaultController<Uint8Array>,
  event: string,
  data: unknown,
): void {
  try {
    controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  } catch {
    // The reader aborted.
  }
}

function streamReply(replyId: string, signal: AbortSignal | null): Response {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(next) { controller = next; },
  });
  const pending = state.pending;
  const assistant = state.messages.find((message) => message.message_id === pending?.assistantId);
  const conversationId = state.conversationId;
  if (pending === null || assistant === undefined || pending.replyId !== replyId || conversationId === null) {
    controller.close();
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  sendEvent(controller, 'snapshot', {
    reply_id: replyId,
    conversation_id: conversationId,
    message: assistant,
  });
  sendEvent(controller, 'status', { reply_id: replyId, status: 'running', terminal: false });

  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    state.messages = state.messages.map((message) => (
      message.message_id === pending.assistantId
        ? {
            ...message,
            status: 'complete',
            parts: [{ type: 'text', text: FINAL_TEXT }],
            terminal_at: '2026-12-22T11:00:05.000Z',
            version: message.version + 1,
          }
        : message
    ));
    state.pending = null;
    bump();
    saveServerState();
    sendEvent(controller, 'done', {
      reply_id: replyId,
      conversation_id: conversationId,
      status: 'complete',
      terminal: true,
      view_checkpoint_id: state.viewCheckpointId,
    });
    try {
      controller.close();
    } catch {
      // Already closed.
    }
  };
  const deltaTimer = window.setTimeout(() => {
    sendEvent(controller, 'delta', { reply_id: replyId, text: FINAL_TEXT });
  }, 140);
  const finishTimer = window.setTimeout(finish, 700);
  signal?.addEventListener('abort', () => {
    window.clearTimeout(deltaTimer);
    window.clearTimeout(finishTimer);
    finished = true;
    try {
      controller.close();
    } catch {
      // Already closed.
    }
  }, { once: true });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function fakeFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input), 'http://agent.test');
  const path = url.pathname;
  const method = (init.method ?? 'GET').toUpperCase();
  state.requests.push(`${method} ${path}`);

  if (method === 'GET' && path === '/chat/capabilities') return json(CAPABILITIES);
  if (method === 'GET' && path === '/chat/threads') {
    return json({
      threads: state.admitted && state.conversationId !== null ? [summary(state.conversationId)] : [],
      next_cursor: null,
    });
  }
  const detailMatch = /^\/chat\/threads\/([^/]+)$/.exec(path);
  if (method === 'GET' && detailMatch !== null) {
    const id = decodeURIComponent(detailMatch[1] ?? '');
    if (!state.admitted || id !== state.conversationId) return json({ error: 'not_found' }, 404);
    if (holdDetail) await new Promise<void>((resolve) => { detailRelease.push(resolve); });
    return json({ thread: summary(id) });
  }
  const historyMatch = /^\/chat\/threads\/([^/]+)\/history$/.exec(path);
  if (method === 'GET' && historyMatch !== null) {
    const id = decodeURIComponent(historyMatch[1] ?? '');
    if (id !== state.conversationId) return json({ error: 'not_found' }, 404);
    if (historyFailureStatus !== null) return json({ error: 'unavailable' }, historyFailureStatus);
    if (holdHistory) await new Promise<void>((resolve) => { historyRelease.push(resolve); });
    return json({
      conversation_id: state.conversationId,
      view_checkpoint_id: state.viewCheckpointId,
      default_head_id: state.defaultHeadId,
      messages: state.messages,
      next_cursor: null,
    });
  }
  const messagesMatch = /^\/chat\/threads\/([^/]+)\/messages$/.exec(path);
  if (method === 'POST' && messagesMatch !== null) {
    const id = decodeURIComponent(messagesMatch[1] ?? '');
    const body = JSON.parse(String(init.body ?? '{}')) as {
      readonly parent_id?: string | null;
      readonly parts?: ChatMessagePart[];
    };
    if (state.conversationId === null) state.conversationId = id;
    if (id !== state.conversationId) return json({ error: 'not_found' }, 404);
    state.sequence += 1;
    const userId = `u-${state.sequence}`;
    const assistantId = `a-${state.sequence}`;
    const replyId = `reply-${state.sequence}`;
    state.messages = [
      ...state.messages,
      view(userId, 'user', '', body.parent_id ?? null, { parts: body.parts ?? [] }),
      view(assistantId, 'assistant', '', userId, { status: 'pending', reply_id: replyId, parts: [] }),
    ];
    state.defaultHeadId = assistantId;
    state.pending = { replyId, assistantId, userId };
    state.admitted = true;
    bump();
    if (directComplete) {
      state.messages = state.messages.map((message) => (
        message.message_id === assistantId
          ? {
              ...message,
              status: 'complete',
              parts: [{ type: 'text', text: FINAL_TEXT }],
              terminal_at: '2026-12-22T11:00:05.000Z',
              version: message.version + 1,
            }
          : message
      ));
      state.pending = null;
      bump();
    }
    saveServerState();
    if (holdAdmission) await new Promise<void>((resolve) => { admissionRelease.push(resolve); });
    return json({
      conversation_id: state.conversationId,
      turn_id: `turn-${state.sequence}`,
      user_message_id: userId,
      assistant_message_id: assistantId,
      reply_id: replyId,
      duplicate: false,
    }, 201);
  }
  const streamMatch = /^\/chat\/replies\/([^/]+)\/stream$/.exec(path);
  if (method === 'GET' && streamMatch !== null) {
    return streamReply(decodeURIComponent(streamMatch[1] ?? ''), init.signal ?? null);
  }
  if (method === 'GET' && path === '/chat/actions/open-summaries') return json({ open: [] });
  return json({ error: 'not_found' }, 404);
}

window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => fakeFetch(input, init ?? {})) as typeof fetch;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

useChatSessionStore.getState().activateSubject(SUBJECT_KEY);
useChatCapabilityStore.setState({
  loaded: true,
  loading: false,
  conversationsEnabled: true,
  checkpointMemoryGate: 'enabled',
});

declare global {
  interface Window {
    __draftRoot?: Element | null;
    __draftHandoffHarness: {
      readonly state: typeof state;
      layerSelection: () => { readonly kind: 'thread' | 'draft'; readonly id: string } | null;
      persisted: () => { readonly selectedThreadId: string | null; readonly draftThreadId: string | null };
      setHoldAdmission: (value: boolean) => void;
      releaseAdmission: () => void;
      admissionPendingCount: () => number;
      setHoldHistory: (value: boolean) => void;
      releaseHistory: () => void;
      historyPendingCount: () => number;
      setHoldDetail: (value: boolean) => void;
      releaseDetail: () => void;
      detailPendingCount: () => number;
      setHistoryFailure: (status: number | null) => void;
      setDirectComplete: (value: boolean) => void;
      queryDataFor: (id: string) => unknown;
    };
  }
}

window.__draftHandoffHarness = {
  state,
  layerSelection: () => useChatLayerStore.getState().selection,
  persisted: () => {
    const session = useChatSessionStore.getState();
    return { selectedThreadId: session.selectedThreadId, draftThreadId: session.draftThreadId };
  },
  setHoldAdmission: (value) => { holdAdmission = value; },
  releaseAdmission: () => {
    const waiters = admissionRelease;
    admissionRelease = [];
    for (const release of waiters) release();
  },
  admissionPendingCount: () => admissionRelease.length,
  setHoldHistory: (value) => { holdHistory = value; },
  releaseHistory: () => {
    const waiters = historyRelease;
    historyRelease = [];
    for (const release of waiters) release();
  },
  historyPendingCount: () => historyRelease.length,
  setHoldDetail: (value) => { holdDetail = value; },
  releaseDetail: () => {
    const waiters = detailRelease;
    detailRelease = [];
    for (const release of waiters) release();
  },
  detailPendingCount: () => detailRelease.length,
  setHistoryFailure: (status) => { historyFailureStatus = status; },
  setDirectComplete: (value) => { directComplete = value; },
  queryDataFor: (id) => queryClient.getQueryData(['chat-session', 'thread', SUBJECT_KEY, id]),
};

function Harness() {
  return (
    <QueryClientProvider client={queryClient}>
      <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100vw' }}>
        <StylistLayerHost />
      </div>
    </QueryClientProvider>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Harness />);
