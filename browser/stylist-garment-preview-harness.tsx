/* eslint-disable react-refresh/only-export-components -- this is a Playwright harness page, not an HMR module. */
// Browser harness for #563 proposed garment previews. Service image URL
// resolution is mocked in-memory; the outcome GET is mocked by Playwright.

import { createRoot } from 'react-dom/client';

import '../src/lib/amplify';
import '../src/index.css';
import '../src/mobile/mobile.css';

import { StylistConversation } from '../src/pages/stylist/StylistPage';
import {
  ChatMessagesClient,
  type ChatActionPreviewItem,
  type ChatMessagePart,
  type ChatMessageView,
} from '../src/lib/chat/chat-session-api';
import { AgentActionsClient } from '../src/lib/chat/actions-api';
import { ChatImageService } from '../src/lib/chat/image-service';
import { AllowServiceExecutor } from '../src/lib/chat/service-allow';
import type { StylistConversationClients } from '../src/pages/stylist/stylistAgent';

const THREAD = '11111111-1111-4111-8111-111111111111';
const EFFECT = '77777777-7777-4777-8777-777777777777';
const ACTION = '55555555-5555-4555-8555-555555555555';
const TS = '2026-12-27T10:00:00.000Z';
const QUERY = new URLSearchParams(window.location.search);
const MODE = QUERY.get('mode') ?? 'open';
const PREVIEW_MODE = QUERY.get('preview') ?? 'partial';
const HOLD_PREVIEW = QUERY.has('hold');
const ITEM_COUNT = Math.max(1, Math.min(5, Number(QUERY.get('items') ?? '5') || 5));

const ALL_ITEMS: readonly ChatActionPreviewItem[] = [
  {
    item_id: '11111111-1111-4111-8111-111111111111',
    name: 'Navy jacket',
    image_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  },
  {
    item_id: '22222222-2222-4222-8222-222222222222',
    name: 'White shirt',
    image_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  },
  {
    item_id: '33333333-3333-4333-8333-333333333333',
    name: 'A very long proposer garment name that wraps over two calm lines without overflow',
    image_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  },
  {
    item_id: '44444444-4444-4444-8444-444444444444',
    name: 'Rain coat',
    image_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  },
  {
    item_id: '55555555-5555-4555-8555-555555555555',
    name: 'Brown boots',
    image_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  },
];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function previewItems(): ChatActionPreviewItem[] {
  return ALL_ITEMS.slice(0, ITEM_COUNT);
}

function acceptedParts(): ChatMessagePart[] {
  const state = MODE === 'submitted' ? 'submitted' : MODE === 'declined' ? 'declined' : 'open';
  return [
    { type: 'text', text: 'I found a look for you.' },
    {
      type: 'action',
      action_id: ACTION,
      kind: 'vto.start',
      state,
      disclosed_cost: { credits: 1, label: 'one daily AI credit' },
      summary: 'Try on Navy jacket, White shirt and the rest of this look.',
      legacy: false,
      effect_id: state === 'submitted' ? EFFECT : null,
      preview: { items: previewItems() },
    },
  ];
}

function view(
  id: string,
  role: 'user' | 'assistant',
  text: string,
  parentId: string | null,
  parts?: ChatMessagePart[],
): ChatMessageView {
  const assistant = role === 'assistant';
  return {
    message_id: id,
    parent_id: parentId,
    role,
    status: 'complete',
    parts: parts ?? [{ type: 'text', text }],
    version: 1,
    reply_id: assistant ? id : null,
    created_at: TS,
    terminal_at: assistant ? TS : null,
    error_code: null,
  };
}

const state = {
  messages: [
    view('u1', 'user', 'What should I wear?', null),
    view('a1', 'assistant', '', 'u1', acceptedParts()),
  ] as ChatMessageView[],
  defaultHeadId: 'a1',
  checkpoint: 1,
  requests: [] as string[],
  previewRequests: [] as string[][],
  previewAttempt: 0,
};

let previewRelease: (() => void) | null = null;
let previewReleaseResolved = false;

async function waitForPreviewRelease(): Promise<void> {
  if (!HOLD_PREVIEW || previewReleaseResolved) return;
  await new Promise<void>((resolve) => {
    previewRelease = () => {
      previewReleaseResolved = true;
      resolve();
    };
  });
}

function previewResponse(imageIds: readonly string[]): Response {
  const attempt = state.previewAttempt;
  const items = imageIds.map((imageId, index) => {
    const unavailable = PREVIEW_MODE === 'partial' && attempt === 0 && index === 3;
    if (unavailable) return { imageId, status: 'unavailable' };
    const base = `https://signed.example.test/preview/${imageId}/attempt-${attempt}`;
    if (index === 1) return { imageId, status: 'ok', urls: { thumb: '', display: `${base}-display`, original: `${base}-original` } };
    if (index === 2) return { imageId, status: 'ok', urls: { original: `${base}-original` } };
    return { imageId, status: 'ok', urls: { thumb: `${base}-thumb`, display: `${base}-display`, original: `${base}-original` } };
  });
  return json({ items });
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
      image_input: {
        available: false, types: [], max_bytes: 10485760, min_side_px: 64,
        max_side_px: 8192, max_pixels: 50000000, max_images_per_message: 4,
        vision_model_configured: false,
      },
      image_output: { max_images_per_message: 4 },
    });
  }
  if (method === 'GET' && path === `/chat/threads/${THREAD}/history`) {
    return json({
      conversation_id: THREAD,
      view_checkpoint_id: `cp-${state.checkpoint}`,
      default_head_id: state.defaultHeadId,
      messages: state.messages,
      next_cursor: null,
    });
  }
  if (method === 'POST' && path === '/images/urls') {
    const body = JSON.parse(String(init.body ?? '{}')) as { readonly imageIds?: string[] };
    const ids = Array.isArray(body.imageIds) ? body.imageIds : [];
    state.previewRequests.push([...ids]);
    await waitForPreviewRelease();
    const response = previewResponse(ids);
    state.previewAttempt += 1;
    return response;
  }
  if (method === 'GET' && path.startsWith('/vto/generations/')) {
    return json({ error: 'not_found' }, 404);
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
    __garmentPreviewHarness: {
      readonly state: typeof state;
      waitingForPreview: () => boolean;
      releasePreview: () => boolean;
    };
  }
}

window.__garmentPreviewHarness = {
  state,
  waitingForPreview: () => previewRelease !== null,
  releasePreview: () => {
    const release = previewRelease;
    if (release === null) return false;
    previewRelease = null;
    release();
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
