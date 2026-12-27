/* eslint-disable react-refresh/only-export-components -- this is a Playwright harness page, not an HMR module. */
// Browser regression harness for the #559 Stylist scroll behaviour.
//
// It mounts the real StylistConversation / SessionThread / pinned
// useExternalStoreRuntime with only the HTTP boundary mocked in-page. Multi-turn
// accepted history is deliberately long enough to scroll. Sending one message
// produces HTTP admissions, history re-reads and a timed SSE reply so the
// browser can observe the real scroll anchoring state.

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
import type { StylistConversationClients } from '../src/pages/stylist/stylistAgent';

const THREAD = '11111111-1111-4111-8111-111111111111';
const encoder = new TextEncoder();
const TS = '2026-12-22T11:00:00.000Z';
const TASK_SCENARIO = new URLSearchParams(window.location.search).has('task');
const VTO_SCENARIO = new URLSearchParams(window.location.search).has('vto');
const VTO_EFFECT_ID = '77777777-7777-4777-8777-777777777777';
const VTO_ACTION_ID = '55555555-5555-4555-8555-555555555555';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function text(part: string): ChatMessagePart[] {
  return [{ type: 'text', text: part }];
}

let seq = 6;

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

const answerSentence =
  'This is a historical answer with enough words to make the conversation comfortably taller than the viewport. ' +
  'The earlier turns must stay rendered above the newest turn after a message is sent. ';

const initialMessages: ChatMessageView[] = [];
let parentId: string | null = null;
for (let turn = 1; turn <= 6; turn += 1) {
  const userId = `u-${turn}`;
  const assistantId = `a-${turn}`;
  initialMessages.push(view(
    userId,
    'user',
    `Question ${turn}: What should I wear for a long rainy-day walk in the city?`,
    parentId,
  ));
  initialMessages.push(view(
    assistantId,
    'assistant',
    `Answer ${turn}: ${answerSentence.repeat(3)}`,
    userId,
    {
      created_at: TS,
      terminal_at: '2026-12-22T11:00:01.000Z',
      ...(TASK_SCENARIO && turn === 6
        ? {
            parts: [
              { type: 'text' as const, text: `Answer 6: ${answerSentence.repeat(3)}` },
              { type: 'tool_call' as const, tool_call_id: 'call-weather', name: 'get_weather', args: { city: 'Shanghai' }, args_truncated: false as const },
              { type: 'tool_result' as const, tool_call_id: 'call-weather', name: 'get_weather', text: '18 degrees', state: 'done' as const },
              { type: 'task_card' as const, task_id: 'call-task', title: 'Find wardrobe facts', subagent_type: 'wardrobe_scout', state: 'done' as const, children: [{ role: 'assistant' as const, text: 'Wardrobe has three jackets.', state: 'done' as const }] },
            ],
          }
        : {}),
      ...(VTO_SCENARIO && turn === 6
        ? {
            parts: [
              { type: 'text' as const, text: `Answer 6: ${answerSentence.repeat(3)}` },
              {
                type: 'action' as const,
                action_id: VTO_ACTION_ID,
                kind: 'vto.start' as const,
                state: 'submitted' as const,
                disclosed_cost: { credits: 1, label: 'one daily AI credit' },
                summary: 'Try on the rainy-day outfit.',
                legacy: false as const,
                effect_id: VTO_EFFECT_ID,
              },
            ],
          }
        : {}),
    },
  ));
  parentId = assistantId;
}

interface PendingTurn {
  readonly replyId: string;
  readonly assistantId: string;
  readonly userId: string;
}

const state = {
  checkpoint: 1,
  viewCheckpointId: 'cp-1',
  defaultHeadId: 'a-6',
  messages: initialMessages,
  pending: null as PendingTurn | null,
  requests: [] as string[],
};

function bump(): void {
  state.checkpoint += 1;
  state.viewCheckpointId = `cp-${state.checkpoint}`;
}

function pendingAssistant(): ChatMessageView | undefined {
  if (state.pending === null) return undefined;
  return state.messages.find((message) => message.message_id === state.pending?.assistantId);
}

function takePending(): PendingTurn | null {
  // A fresh mutation is issued per onNew; the in-page fake supports one active reply.
  return state.pending;
}

function sendEvent(
  controller: ReadableStreamDefaultController<Uint8Array>,
  event: string,
  data: unknown,
): void {
  try {
    controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  } catch {
    // The reader aborted; the accepted snapshot remains the authority.
  }
}

function streamReply(replyId: string, signal: AbortSignal | null): Response {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(next) { controller = next; },
  });
  const pending = takePending();
  const assistant = pendingAssistant();
  if (pending === null || assistant === undefined || pending.replyId !== replyId) {
    controller.close();
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  sendEvent(controller, 'snapshot', {
    reply_id: replyId,
    conversation_id: THREAD,
    message: assistant,
  });
  sendEvent(controller, 'status', { reply_id: replyId, status: 'running', terminal: false });
  sendEvent(controller, 'delta', { reply_id: replyId, text: 'Checking your wardrobe…' });

  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    const finalText = `Answer 7: Here is the new recommendation. ${answerSentence.repeat(3)}`;
    state.messages = state.messages.map((message) => (
      message.message_id === pending.assistantId
        ? {
            ...message,
            status: 'complete',
            parts: text(finalText),
            terminal_at: '2026-12-22T11:00:05.000Z',
            version: message.version + 1,
          }
        : message
    ));
    bump();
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
  };
  const timer = window.setTimeout(finish, 650);
  signal?.addEventListener('abort', () => {
    window.clearTimeout(timer);
    finished = true;
    try {
      controller.close();
    } catch {
      // Already closed.
    }
  }, { once: true });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function fakeFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const url = new URL(String(input), 'http://agent.test');
  const path = url.pathname;
  const method = (init.method ?? 'GET').toUpperCase();
  state.requests.push(`${method} ${path}`);

  if (method === 'GET' && path === '/chat/capabilities') {
    return Promise.resolve(json({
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
    }));
  }
  if (method === 'GET' && path === `/chat/threads/${THREAD}/history`) {
    return Promise.resolve(json({
      conversation_id: THREAD,
      view_checkpoint_id: state.viewCheckpointId,
      default_head_id: state.defaultHeadId,
      messages: state.messages,
      next_cursor: null,
    }));
  }
  if (method === 'POST' && path === `/chat/threads/${THREAD}/messages`) {
    const body = JSON.parse(String(init.body ?? '{}')) as {
      readonly parent_id?: string | null;
      readonly parts?: ChatMessagePart[];
    };
    seq += 1;
    const userId = `u-${seq}`;
    const assistantId = `a-${seq}`;
    state.messages = [
      ...state.messages,
      view(userId, 'user', '', body.parent_id ?? null, { parts: body.parts ?? [] }),
      view(assistantId, 'assistant', '', userId, { status: 'pending', reply_id: assistantId }),
    ];
    state.defaultHeadId = assistantId;
    state.pending = { replyId: assistantId, assistantId, userId };
    bump();
    return Promise.resolve(json({
      conversation_id: THREAD,
      turn_id: `turn-${seq}`,
      user_message_id: userId,
      assistant_message_id: assistantId,
      reply_id: assistantId,
      duplicate: false,
    }, 201));
  }
  const streamMatch = /^\/chat\/replies\/([^/]+)\/stream$/.exec(path);
  if (method === 'GET' && streamMatch !== null) {
    return Promise.resolve(streamReply(
      decodeURIComponent(streamMatch[1] ?? ''),
      init.signal ?? null,
    ));
  }
  return Promise.resolve(json({ error: 'not_found' }, 404));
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
    __stylistHarness: { readonly state: typeof state };
  }
}
window.__stylistHarness = { state };

function Harness() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100vw' }}>
      <StylistConversation threadId={THREAD} isDraft={false} clients={clients} />
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(<Harness />);
