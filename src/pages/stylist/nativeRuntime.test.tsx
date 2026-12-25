// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

const vtoApi = vi.hoisted(() => ({ outfits: [] as unknown[], wardrobe: [] as unknown[], archived: [] as unknown[] }));
vi.mock('@/api/endpoints/outfits/outfits', () => ({
  useGetOutfits: () => ({ data: { outfits: vtoApi.outfits }, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() }),
}));
vi.mock('@/api/endpoints/wardrobe/wardrobe', () => ({
  useGetWardrobe: (params?: { archive_status?: string }) => ({
    data: params?.archive_status === 'archived' ? vtoApi.archived : vtoApi.wardrobe,
    isLoading: false, isError: false, isFetching: false, refetch: vi.fn(),
  }),
}));

import StylistConversationHarness from './stylistConversationTestHarness';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';
import { chatImageUrlCache, clearChatImageUrlCache } from '../../lib/chat/image-url-cache';
import { lastStylistRuntime } from './stylistRuntimeTestHook';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const encoder = new TextEncoder();

const CAPABILITIES = {
  image_input: {
    available: false, types: [], max_bytes: 10485760, min_side_px: 64, max_side_px: 8192,
    max_pixels: 50000000, max_images_per_message: 4, vision_model_configured: false,
  },
  image_output: { max_images_per_message: 4 },
  conversations: { version: 1, enabled: true },
  native_thread_tree: { version: 1, min_client_version: 25 },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function event(seq: number, body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, metadata: { ...(body.metadata as object ?? {}), anywear: { seq } } };
}

function sse(events: readonly Record<string, unknown>[]): Response {
  return new Response(new ReadableStream({
    start(controller) {
      for (const payload of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

interface ManualStream {
  readonly response: Response;
  send(payload: Record<string, unknown>): void;
  comment(text?: string): void;
  close(): void;
  error(reason?: unknown): void;
  readonly closed: boolean;
  readonly cancelled: boolean;
}

function manualStream(): ManualStream {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let closed = false;
  let cancelled = false;
  const response = new Response(new ReadableStream<Uint8Array>({
    start(c) { controller = c; },
    cancel() { cancelled = true; },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  return {
    response,
    send: (payload) => controller?.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)),
    comment: (text = 'anywear-keepalive') => controller?.enqueue(encoder.encode(`: ${text}\n\n`)),
    close: () => {
      closed = true;
      controller?.close();
    },
    error: (reason) => controller?.error(reason),
    get closed() { return closed; },
    get cancelled() { return cancelled; },
  };
}

interface TreeFixtureNode {
  readonly nodeId: string;
  readonly parentId: string | null;
  readonly ordinal: string;
  readonly kind: 'user' | 'assistant';
  readonly runId?: string;
  readonly messages: readonly unknown[];
  readonly status?: unknown;
  readonly createdAt?: string;
}

function toWire(node: TreeFixtureNode): Record<string, unknown> {
  return {
    node_id: node.nodeId,
    parent_id: node.parentId,
    ordinal: node.ordinal,
    kind: node.kind,
    run_id: node.runId ?? RUN,
    payload: {
      version: 1,
      messages: node.messages,
      ...(node.kind === 'assistant' ? { status: node.status ?? { type: 'complete', reason: 'unknown' } } : {}),
    },
    created_at: node.createdAt ?? '2026-12-25T00:00:00.000Z',
  };
}

interface MockWorld {
  nodes: readonly TreeFixtureNode[];
  headId: string | null;
  resume: { run_id: string; status: string; last_event_seq: number } | null;
  capabilities: unknown;
  posts: Array<{ body: Record<string, unknown>; headers: Headers; init: RequestInit }>;
  treeCalls: string[];
  eventCalls: Array<{ runId: string; afterSeq: string | null }>;
  cancelCalls: string[];
  selectionCalls: Array<{ runId: string; approvalId: string; body: Record<string, unknown> }>;
  onPost?: (body: Record<string, unknown>, init: RequestInit) => Response | Promise<Response>;
  onEvents?: (runId: string, afterSeq: string | null, init: RequestInit) => Response | Promise<Response>;
  onTree?: (after: string | null, threadId: string) => Response | Promise<Response>;
  onSelection?: (runId: string, approvalId: string, body: Record<string, unknown>) => Response | Promise<Response>;
}

function world(overrides: Partial<MockWorld> = {}): MockWorld {
  return {
    nodes: [], headId: null, resume: null, capabilities: CAPABILITIES,
    posts: [], treeCalls: [], eventCalls: [], cancelCalls: [], selectionCalls: [], ...overrides,
  };
}

let current: MockWorld;

function installFetch(target: MockWorld = current): void {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? 'GET').toUpperCase();
    const path = url.pathname;
    if (url.origin !== 'http://localhost:3000') throw new Error(`unexpected origin ${url.toString()}`);
    if (method === 'GET' && path === '/chat/capabilities') return json(target.capabilities);
    if (method === 'GET' && /\/chat\/threads\/[^/]+\/tree$/.test(path)) {
      const after = url.searchParams.get('after');
      const threadId = decodeURIComponent(path.split('/')[3] ?? '');
      target.treeCalls.push(after ?? '<first>');
      if (target.onTree !== undefined) return target.onTree(after, threadId);
      return json({
        thread_id: threadId,
        snapshot_ordinal: String(target.nodes.length),
        head_id: target.headId,
        nodes: target.nodes.map(toWire),
        next_cursor: null,
        resume: target.resume,
      });
    }
    const eventsMatch = /^\/chat\/runs\/([^/]+)\/events$/.exec(path);
    if (method === 'GET' && eventsMatch !== null) {
      const runId = decodeURIComponent(eventsMatch[1]!);
      const after = url.searchParams.get('after_seq');
      target.eventCalls.push({ runId, afterSeq: after });
      if (target.onEvents !== undefined) return target.onEvents(runId, after, init);
      return sse([]);
    }
    const cancelMatch = /^\/chat\/runs\/([^/]+)\/cancel$/.exec(path);
    if (method === 'POST' && cancelMatch !== null) {
      const runId = decodeURIComponent(cancelMatch[1]!);
      target.cancelCalls.push(runId);
      return json({ run_id: runId, status: 'cancelled', terminal: true, outcome: 'cancelled', last_seq: 2 });
    }
    const selectionMatch = /^\/chat\/runs\/([^/]+)\/approvals\/([^/]+)\/selection$/.exec(path);
    if (method === 'POST' && selectionMatch !== null) {
      const runId = decodeURIComponent(selectionMatch[1]!);
      const approvalId = decodeURIComponent(selectionMatch[2]!);
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      target.selectionCalls.push({ runId, approvalId, body });
      if (target.onSelection !== undefined) return target.onSelection(runId, approvalId, body);
      return json({ error: 'not_found' }, 404);
    }
    if (path === '/chat/approvals') return json({ approvals: [] });
    if (method === 'POST' && path === '/chat') {
      const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
      target.posts.push({ body, headers: new Headers(init.headers), init });
      if (target.onPost !== undefined) return target.onPost(body, init);
      return sse([
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: 'assistant-reply', role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'assistant-reply', delta: 'Reply.' }),
        event(4, { type: 'TEXT_MESSAGE_END', messageId: 'assistant-reply' }),
        event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
      ]);
    }
    throw new Error(`unexpected request ${method} ${url.toString()}`);
  }));
}

const userNode = (id: string, parentId: string | null, ordinal: string, text: string): TreeFixtureNode => ({
  nodeId: id, parentId, ordinal, kind: 'user',
  messages: [{ id, role: 'user', content: text }],
});

const assistantNode = (id: string, parentId: string | null, ordinal: string, text: string, extra: Partial<TreeFixtureNode> = {}): TreeFixtureNode => ({
  nodeId: id, parentId, ordinal, kind: 'assistant',
  messages: [{ id, role: 'assistant', content: text }],
  ...extra,
});

function renderConversation() {
  return render(<StylistConversationHarness />);
}

async function composer(): Promise<HTMLElement> {
  return screen.findByRole('textbox', { name: 'Message input' });
}

async function sendTurn(text: string): Promise<HTMLElement> {
  const input = await composer();
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
  return input;
}

async function hoverEdit(text: string): Promise<void> {
  const roots = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="aui_user-message-root"]'));
  const root = roots.find((candidate) => candidate.textContent?.includes(text));
  if (root === undefined) throw new Error(`no user message containing ${text}`);
  fireEvent.mouseEnter(root);
  await waitFor(() => {
    expect(within(root).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
  });
  fireEvent.click(within(root).getByRole('button', { name: 'Edit' }));
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  clearChatImageUrlCache();
  vtoApi.outfits = [];
  vtoApi.wardrobe = [];
  vtoApi.archived = [];
  useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
  useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
  vi.mocked(fetchAuthSession).mockResolvedValue({
    tokens: { accessToken: { toString: () => 'access-token' } },
  } as never);
  vi.mocked(signOut).mockResolvedValue(undefined);
  current = world();
  installFetch(current);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('NATIVE-BRANCH-01 native Edit creates a sibling branch', () => {
  it('appends an edited user sibling, keeps the old root, and switches between them locally', async () => {
    current = world({
      nodes: [
        userNode('U1', null, '1', 'First question'),
        assistantNode('A1', 'U1', '2', 'First answer'),
      ],
      headId: 'A1',
    });
    current.onPost = () => sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#edit` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'A-edit', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'A-edit', delta: 'Edited answer' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'A-edit' }),
      event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#edit`, outcome: { type: 'success' } }),
    ]);
    installFetch(current);
    renderConversation();
    expect(await screen.findByText('First answer')).toBeInTheDocument();

    await hoverEdit('First question');
    const editInput = await screen.findByRole('textbox', { name: 'Edit message' });
    fireEvent.change(editInput, { target: { value: 'Edited question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() => expect(screen.getByText('Edited answer')).toBeInTheDocument());
    expect(screen.getByText('Edited question')).toBeInTheDocument();
    expect(current.posts).toHaveLength(1);
    const body = current.posts[0]!.body;
    const messages = body.messages as Array<Record<string, unknown>>;
    // The root Edit creates one new root sibling: no new-user target field, and
    // the body ends with the newly edited user message only.
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: 'user', content: 'Edited question' });
    expect(body.forwardedProps).toHaveProperty('turnId');
    expect(JSON.stringify(body)).not.toMatch(/expectedRevision|editTarget|retryTarget|reloadTarget/);
    expect(current.posts[0]!.headers.get('x-anywear-client-version')).toBe('25');

    // Both root branches exist in the runtime repository and the BranchPicker
    // can navigate back to the original root locally (no server write).
    const runtime = lastStylistRuntime()!;
    const repository = runtime.thread.export();
    const roots = repository.messages.filter(({ parentId }) => parentId === null);
    expect(roots.map(({ message }) => message.id)).toEqual(expect.arrayContaining(['U1']));
    expect(roots.length).toBe(2);
    const pickers = document.querySelectorAll('.aui-branch-picker-root');
    expect(pickers.length).toBeGreaterThan(0);
    const postsBefore = current.posts.length;
    const previousRootBranch = screen.getAllByRole('button', { name: 'Previous' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    );
    expect(previousRootBranch).toBeDefined();
    fireEvent.click(previousRootBranch!);
    await waitFor(() => expect(screen.getByText('First answer')).toBeInTheDocument());
    expect(screen.getByText('First question')).toBeInTheDocument();
    expect(current.posts.length).toBe(postsBefore);
  });

  it('restores the edited root branch after reload and sends only that branch on the next turn', async () => {
    current = world({
      nodes: [
        userNode('U1', null, '1', 'First question'),
        assistantNode('A1', 'U1', '2', 'First answer'),
      ],
      headId: 'A1',
    });
    current.onPost = () => sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#edit` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'A-edit', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'A-edit', delta: 'Edited answer' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'A-edit' }),
      event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#edit`, outcome: { type: 'success' } }),
    ]);
    installFetch(current);
    renderConversation();
    expect(await screen.findByText('First answer')).toBeInTheDocument();
    await hoverEdit('First question');
    const editInput = await screen.findByRole('textbox', { name: 'Edit message' });
    fireEvent.change(editInput, { target: { value: 'Edited question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(screen.getByText('Edited answer')).toBeInTheDocument());

    const editedRoot = (lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[])
      .find((entry) => entry.parentId === null && entry.message.id !== 'U1');
    expect(editedRoot).toBeDefined();
    expect(editedRoot!.message.role).toBe('user');
    fireEvent.click(screen.getAllByRole('button', { name: 'Previous' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    )!);
    expect(await screen.findByText('First answer')).toBeInTheDocument();
    expect(current.posts).toHaveLength(1);
    cleanup();

    // The server stored the edited root as the highest-ordinal branch and its
    // head. A fresh mount restores that branch, and the old root is reachable
    // locally without any write.
    current.nodes = [
      userNode('U1', null, '1', 'First question'),
      assistantNode('A1', 'U1', '2', 'First answer'),
      userNode(editedRoot!.message.id, null, '3', 'Edited question'),
      assistantNode('A-edit', editedRoot!.message.id, '4', 'Edited answer'),
    ];
    current.headId = 'A-edit';
    current.onPost = undefined;
    renderConversation();
    expect(await screen.findByText('Edited answer')).toBeInTheDocument();
    expect(screen.getByText('Edited question')).toBeInTheDocument();
    expect(screen.queryByText('First answer')).toBeNull();
    expect(current.posts).toHaveLength(1);

    fireEvent.click(screen.getAllByRole('button', { name: 'Previous' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    )!);
    expect(await screen.findByText('First answer')).toBeInTheDocument();
    expect(screen.getByText('First question')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Next' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    )!);
    expect(await screen.findByText('Edited answer')).toBeInTheDocument();
    expect(screen.queryByText('First answer')).toBeNull();
    expect(current.posts).toHaveLength(1);

    await sendTurn('Next on the edited branch');
    expect(await screen.findByText('Reply.')).toBeInTheDocument();
    expect(current.posts).toHaveLength(2);
    const body = current.posts[1]!.body as {
      messages?: Array<{ role?: string; content?: unknown }>;
    };
    const messages = body.messages ?? [];
    expect(messages.filter((message) => message.role === 'user')).toHaveLength(2);
    expect(JSON.stringify(messages)).toContain('Edited question');
    expect(JSON.stringify(messages)).toContain('Edited answer');
    expect(JSON.stringify(messages)).not.toContain('First question');
    expect(JSON.stringify(messages)).not.toContain('First answer');
    const after = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    expect(after.filter((entry) => entry.parentId === null)).toHaveLength(2);
    expect(after.some((entry) => entry.message.id === 'U1')).toBe(true);
  });
});

describe('NATIVE-REGEN-01 native Reload creates an assistant sibling', () => {
  it('reloads from the parent user path without a new user and keeps the old reply selectable', async () => {
    current = world({
      nodes: [
        userNode('U1', null, '1', 'What should I wear?'),
        assistantNode('A1', 'U1', '2', 'Old reply'),
      ],
      headId: 'A1',
    });
    current.onPost = () => sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#reload` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'A2', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'A2', delta: 'Regenerated reply' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'A2' }),
      event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#reload`, outcome: { type: 'success' } }),
    ]);
    installFetch(current);
    renderConversation();
    expect(await screen.findByText('Old reply')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(screen.getByText('Regenerated reply')).toBeInTheDocument());
    expect(current.posts).toHaveLength(1);
    const body = current.posts[0]!.body;
    const messages = body.messages as Array<Record<string, unknown>>;
    // Reload sends the parent user path and excludes the clicked assistant.
    expect(messages.map((message) => message.role)).toEqual(['user']);
    expect(messages[0]!.id).toBe('U1');
    expect(JSON.stringify(body)).not.toMatch(/retryTarget|reloadTarget|editTarget|expectedRevision/);
    expect(body.forwardedProps).toHaveProperty('turnId');

    // Both assistant siblings exist; switching back shows the old reply.
    await waitFor(() => {
      const previous = screen.getAllByRole('button', { name: 'Previous' }).find(
        (button) => !(button as HTMLButtonElement).disabled,
      );
      expect(previous).toBeDefined();
    });
    const previous = screen.getAllByRole('button', { name: 'Previous' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    )!;
    fireEvent.click(previous);
    await waitFor(() => expect(screen.getByText('Old reply')).toBeInTheDocument());
  });

  it('keeps a partial-visible failed reload as a local branch and leaves the old reply reachable', async () => {
    current = world({
      nodes: [
        userNode('U1', null, '1', 'What should I wear?'),
        assistantNode('A1', 'U1', '2', 'Old reply'),
      ],
      headId: 'A1',
    });
    current.onPost = () => sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#reload-fail` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'A2', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'A2', delta: 'Partial attempt' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'A2' }),
      event(5, { type: 'RUN_ERROR', message: 'The reply failed.', code: 'model_error' }),
    ]);
    installFetch(current);
    renderConversation();
    expect(await screen.findByText('Old reply')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(screen.getByText('Partial attempt')).toBeInTheDocument());
    const runtime = lastStylistRuntime()!;
    const siblings = runtime.thread.export().messages.filter(({ parentId }) => parentId === 'U1');
    expect(siblings.length).toBe(2);
    expect(document.querySelectorAll('.aui-branch-picker-root').length).toBeGreaterThan(0);
  });

  it('reloads an older assistant sibling without a newest-leaf guard and restores the highest-ordinal sibling after reload', async () => {
    current = world({
      nodes: [
        userNode('U1', null, '1', 'What should I wear?'),
        assistantNode('A1', 'U1', '2', 'First old reply'),
        assistantNode('A2', 'U1', '3', 'Second newest reply'),
      ],
      headId: 'A2',
    });
    current.onPost = () => sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#older-reload` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'A-old-regen', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'A-old-regen', delta: 'Older sibling regenerated' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'A-old-regen' }),
      event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#older-reload`, outcome: { type: 'success' } }),
    ]);
    installFetch(current);
    renderConversation();
    expect(await screen.findByText('Second newest reply')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Previous' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    )!);
    expect(await screen.findByText('First old reply')).toBeInTheDocument();

    // Reload is available on an older reply, not only the newest leaf.
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(current.posts).toHaveLength(1));
    const body = current.posts[0]!.body as {
      messages?: Array<{ role?: string; id?: string }>;
      forwardedProps?: Record<string, unknown>;
    };
    expect(body.messages?.map((message) => [message.role, message.id])).toEqual([['user', 'U1']]);
    expect(body.forwardedProps).toHaveProperty('turnId');
    expect(JSON.stringify(body)).not.toMatch(/retryTarget|reloadTarget|editTarget|expectedRevision/);
    expect(await screen.findByText('Older sibling regenerated')).toBeInTheDocument();
    const siblings = lastStylistRuntime()!.thread.export().messages.filter((entry) => entry.parentId === 'U1');
    expect(siblings).toHaveLength(3);
    expect(siblings.some((entry) => JSON.stringify(entry.message.content).includes('First old reply'))).toBe(true);
    expect(siblings.some((entry) => JSON.stringify(entry.message.content).includes('Second newest reply'))).toBe(true);

    // A reload restores the highest-ordinal stored sibling, with both older
    // replies still selectable through BranchPicker.
    cleanup();
    current.nodes = [
      userNode('U1', null, '1', 'What should I wear?'),
      assistantNode('A1', 'U1', '2', 'First old reply'),
      assistantNode('A2', 'U1', '3', 'Second newest reply'),
      assistantNode('A-old-regen', 'U1', '4', 'Older sibling regenerated'),
    ];
    current.headId = 'A-old-regen';
    current.onPost = undefined;
    renderConversation();
    expect(await screen.findByText('Older sibling regenerated')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Previous' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    )!);
    expect(await screen.findByText('Second newest reply')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Previous' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    )!);
    expect(await screen.findByText('First old reply')).toBeInTheDocument();
    expect(current.posts).toHaveLength(1);
  });
});

describe('TREE-HEAD-02 a no-wire reload leaves the stored leaf reachable through BranchPicker', () => {
  it('restores the server default head A1 and exposes the other stored assistant sibling', async () => {
    current = world({
      nodes: [
        userNode('U1', null, '1', 'What should I wear?'),
        assistantNode('A1', 'U1', '2', 'Stored first reply'),
        assistantNode('A2', 'U1', '3', 'Stored second reply'),
      ],
      headId: 'A1',
    });
    installFetch(current);
    renderConversation();
    expect(await screen.findByText('Stored first reply')).toBeInTheDocument();
    // head_id was A1, not the highest-ordinal A2.
    expect(screen.queryByText('Stored second reply')).not.toBeInTheDocument();
    const next = screen.getAllByRole('button', { name: 'Next' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    );
    expect(next).toBeDefined();
    fireEvent.click(next!);
    await waitFor(() => expect(screen.getByText('Stored second reply')).toBeInTheDocument());
    // Local browsing is not a server write.
    expect(current.posts).toHaveLength(0);
    expect(current.eventCalls).toHaveLength(0);
  });
});

describe('NATIVE-STREAM-01 Stop calls the durable cancel route', () => {
  it('aborts the stream and POSTs /chat/runs/{runId}/cancel for the active run', async () => {
    current = world();
    const stream = manualStream();
    current.onPost = () => stream.response;
    installFetch(current);
    renderConversation();
    await sendTurn('Please answer slowly');
    await waitFor(() => expect(current.posts).toHaveLength(1));
    stream.send(event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }));
    stream.send(event(2, { type: 'TEXT_MESSAGE_START', messageId: 'live', role: 'assistant' }));
    stream.send(event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'live', delta: 'Working…' }));
    await waitFor(() => expect(screen.getByText('Working…')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
    await waitFor(() => expect(current.cancelCalls).toEqual([RUN]));
    // A stopped stream produces no assistant ghost after reload: the server
    // tree this Client reloads contains only the stored nodes.
    current.nodes = [];
    current.headId = null;
    cleanup();
    renderConversation();
    await waitFor(() => expect(current.treeCalls.length).toBeGreaterThan(1));
    expect(screen.queryByText('Working…')).not.toBeInTheDocument();
  });
});

describe('NATIVE-NO-ACCIDENTAL-SIBLING-01 ordinary send', () => {
  it('mints a fresh turnId per new-root attempt and sends the standard branch path only', async () => {
    current = world();
    installFetch(current);
    renderConversation();
    await sendTurn('First');
    await waitFor(() => expect(screen.getByText('Reply.')).toBeInTheDocument());
    await sendTurn('Second');
    await waitFor(() => expect(current.posts).toHaveLength(2));
    const first = current.posts[0]!.body as { forwardedProps: { turnId: string }; messages: Array<Record<string, unknown>> };
    const second = current.posts[1]!.body as { forwardedProps: { turnId: string }; messages: Array<Record<string, unknown>> };
    expect(first.forwardedProps.turnId).toBeTruthy();
    expect(second.forwardedProps.turnId).toBeTruthy();
    expect(first.forwardedProps.turnId).not.toBe(second.forwardedProps.turnId);
    // No retired command members are sent on a new-root attempt.
    expect(JSON.stringify(second)).not.toMatch(/expectedRevision|editTarget|retryTarget|nativeTree|reloadTarget/);
    // The second attempt carries the prior turn plus exactly one new user.
    const users = second.messages.filter((message) => message.role === 'user');
    expect(users).toHaveLength(2);
    expect(second.messages.at(-1)).toMatchObject({ role: 'user' });
  });
});

describe('NATIVE-HISTORY-01 a deferred thread A tree read cannot paint thread B', () => {
  it('drops thread A load after switching to thread B', async () => {
    const THREAD_B = '33333333-3333-4333-8333-333333333333';
    let resolveA!: (response: Response) => void;
    const aTree = new Promise<Response>((resolve) => { resolveA = resolve; });
    current = world({
      onTree: (_after, threadId) => {
        if (threadId === THREAD) return aTree;
        return json({
          thread_id: THREAD_B, snapshot_ordinal: '2', head_id: 'B-A1',
          nodes: [
            { node_id: 'B-U1', parent_id: null, ordinal: '1', kind: 'user', run_id: RUN, payload: { version: 1, messages: [{ id: 'B-U1', role: 'user', content: 'B question' }] }, created_at: '2026-12-25T00:00:00.000Z' },
            { node_id: 'B-A1', parent_id: 'B-U1', ordinal: '2', kind: 'assistant', run_id: RUN, payload: { version: 1, messages: [{ id: 'B-A1', role: 'assistant', content: 'B reply' }], status: { type: 'complete', reason: 'unknown' } }, created_at: '2026-12-25T00:00:01.000Z' },
          ],
          next_cursor: null,
          resume: null,
        });
      },
    });
    installFetch(current);
    const first = renderConversation();
    await waitFor(() => expect(current.treeCalls).toHaveLength(1));
    first.unmount();
    useChatStore.setState({ threadId: THREAD_B });
    renderConversation();
    expect(await screen.findByText('B reply')).toBeInTheDocument();

    await act(async () => {
      resolveA(json({
        thread_id: THREAD, snapshot_ordinal: '2', head_id: 'A-A1',
        nodes: [
          { node_id: 'A-U1', parent_id: null, ordinal: '1', kind: 'user', run_id: RUN, payload: { version: 1, messages: [{ id: 'A-U1', role: 'user', content: 'A question' }] }, created_at: '2026-12-25T00:00:00.000Z' },
          { node_id: 'A-A1', parent_id: 'A-U1', ordinal: '2', kind: 'assistant', run_id: RUN, payload: { version: 1, messages: [{ id: 'A-A1', role: 'assistant', content: 'A SECRET' }], status: { type: 'complete', reason: 'unknown' } }, created_at: '2026-12-25T00:00:01.000Z' },
        ],
        next_cursor: null,
        resume: null,
      }));
      await aTree;
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(screen.queryByText('A SECRET')).not.toBeInTheDocument();
    expect(screen.getByText('B reply')).toBeInTheDocument();
  });
});

const GATE = {
  id: 'approval-1', reason: 'tool_call', toolCallId: 'call-1', message: 'Run try-on?',
};

function parkedEvents(interrupt: Record<string, unknown>, runId = RUN): Record<string, unknown>[] {
  return [
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${runId}#1` }),
    event(2, { type: 'TOOL_CALL_START', toolCallId: 'call-1', toolCallName: 'start_vto' }),
    event(3, { type: 'TOOL_CALL_ARGS', toolCallId: 'call-1', delta: '{"outfit_id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}' }),
    event(4, { type: 'TOOL_CALL_END', toolCallId: 'call-1' }),
    event(5, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${runId}#1`,
      outcome: { type: 'interrupt', interrupts: [interrupt] },
    }),
  ];
}

function parkedWorld(interrupt: Record<string, unknown> = GATE, extra: Partial<MockWorld> = {}): MockWorld {
  const target = world({
    nodes: [userNode('U1', null, '1', 'Show me a try-on')],
    headId: 'U1',
    resume: { run_id: RUN, status: 'waiting_approval', last_event_seq: 0 },
    ...extra,
  });
  target.onEvents = (runId, afterSeq, init) => {
    const accept = new Headers(init.headers).get('accept') ?? '';
    if (accept.includes('application/json')) {
      return json({
        run_id: runId, status: 'waiting_approval', terminal: false,
        last_seq: 5, events: [],
      });
    }
    const after = afterSeq === null ? 0 : Number(afterSeq);
    return sse(parkedEvents(interrupt, runId).filter((payload) => {
      const seq = ((payload.metadata as { anywear?: { seq?: number } } | undefined)?.anywear?.seq) ?? 0;
      return seq > after;
    }));
  };
  target.onPost = () => sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#2` }),
    event(2, { type: 'TEXT_MESSAGE_START', messageId: 'A2', role: 'assistant' }),
    event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'A2', delta: 'Approved reply' }),
    event(4, { type: 'TEXT_MESSAGE_END', messageId: 'A2' }),
    event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#2`, outcome: { type: 'success' } }),
  ]);
  return target;
}

describe('NATIVE-RESUME-01 parked approval resumes exactly one run from stored events', () => {
  it('reloads the parked gate from stored events and resumes the same run with one resume entry', async () => {
    current = parkedWorld({
      ...GATE,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    installFetch(current);
    renderConversation();
    const allow = await screen.findByRole('button', { name: 'Allow' });
    expect(allow).toBeInTheDocument();
    expect(current.eventCalls).toEqual([{ runId: RUN, afterSeq: '0' }]);
    expect(current.posts).toHaveLength(0);

    fireEvent.click(allow);
    await waitFor(() => expect(current.posts).toHaveLength(1));
    const body = current.posts[0]!.body as {
      resume?: Array<Record<string, unknown>>;
      forwardedProps?: Record<string, unknown>;
    };
    expect(body.resume).toEqual([{
      interruptId: 'approval-1', status: 'resolved', payload: { approved: true },
    }]);
    expect(body.forwardedProps).not.toHaveProperty('turnId');
    expect(await screen.findByText('Approved reply')).toBeInTheDocument();
    // Replaying the stored events again would be a new run; no duplicate POST
    // and no new user node were created by the resume.
    expect(current.posts).toHaveLength(1);
    const users = (body as unknown as { messages?: Array<{ role?: string }> }).messages?.filter((m) => m.role === 'user') ?? [];
    expect(users).toHaveLength(1);
  });

  it('replays a fresh hydrate from 0 even when resume.last_event_seq is non-zero', async () => {
    current = parkedWorld({ ...GATE, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    // A fresh hydrated runtime has applied no events, so the suffix named by
    // last_event_seq cannot rebuild the parked snapshot; it replays from 0.
    current.resume = { run_id: RUN, status: 'waiting_approval', last_event_seq: 5 };
    installFetch(current);
    renderConversation();
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(current.eventCalls.every((call) => call.runId === RUN)).toBe(true);
    expect(current.eventCalls.filter((call) => call.afterSeq === '0')).toHaveLength(1);
    expect(current.eventCalls.map((call) => call.afterSeq)).toEqual(['0']);
  });
});

describe('NATIVE-APPROVAL-01 decisions stay on the native resume seam', () => {
  it('Deny sends approved:false for the same interrupt and creates no new user message or run', async () => {
    current = parkedWorld({
      ...GATE,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    installFetch(current);
    renderConversation();
    fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(current.posts).toHaveLength(1));
    const body = current.posts[0]!.body as { resume?: Array<Record<string, unknown>> };
    expect(body.resume).toEqual([{
      interruptId: 'approval-1', status: 'resolved', payload: { approved: false },
    }]);
    expect(current.posts).toHaveLength(1);
    await waitFor(() => expect(lastStylistRuntime()!.thread.getState().isRunning).toBe(false));
    expect(lastStylistRuntime()!.thread.export().messages.filter(({ message }) => message.role === 'user'))
      .toHaveLength(1);
  });

  it('does not create a node/branch for an expiry-triggered reload; it reloads the stored terminal tree', async () => {
    current = parkedWorld({
      ...GATE,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    let treeCalls = 0;
    current.onTree = () => {
      treeCalls += 1;
      if (treeCalls === 1) {
        return json({
          thread_id: THREAD, snapshot_ordinal: '1', head_id: 'U1',
          nodes: [toWire(userNode('U1', null, '1', 'Show me a try-on'))],
          next_cursor: null,
          resume: { run_id: RUN, status: 'waiting_approval', last_event_seq: 0 },
        });
      }
      return json({
        thread_id: THREAD, snapshot_ordinal: '2', head_id: 'A-expired',
        nodes: [
          toWire(userNode('U1', null, '1', 'Show me a try-on')),
          toWire(assistantNode('A-expired', 'U1', '2', 'This try-on expired.', {
            messages: [{ id: 'A-expired', role: 'assistant', content: 'This try-on expired.' }],
            status: { type: 'incomplete', reason: 'error' },
          })),
        ],
        next_cursor: null,
        resume: null,
      });
    };
    installFetch(current);
    renderConversation();
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    await waitFor(() => expect(treeCalls).toBeGreaterThanOrEqual(2), { timeout: 2000 });
    expect(await screen.findByText('This try-on expired.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument();
    expect(current.posts).toHaveLength(0);
    expect(current.cancelCalls).toHaveLength(0);
  });

  it('shows the #529 explicit try-on summary beside the official gate and never dispatches a resume by itself', async () => {
    current = parkedWorld({
      ...GATE,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    current.capabilities = {
      ...CAPABILITIES,
      try_on_selection: { version: 1, min_client_version: 24 },
    };
    installFetch(current);
    renderConversation();
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(await screen.findByText('Try-on selection')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change selection' })).toBeInTheDocument();
    expect(current.posts).toHaveLength(0);
  });
});

describe('NATIVE-APPROVAL-02 a parked native Reload restores its gate under the parent user and Deny creates a sibling', () => {
  it('reloads the parked Reload run, denies into a retained sibling branch and restores the highest-ordinal reply', async () => {
    const RELOAD_RUN = '99999999-9999-4999-8999-999999999999';
    const gate = {
      id: 'approval-reload', reason: 'tool_call', toolCallId: 'call-reload',
      message: 'Run try-on?', expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const parked = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RELOAD_RUN}#0` }),
      event(2, { type: 'TOOL_CALL_START', toolCallId: 'call-reload', toolCallName: 'start_vto' }),
      event(3, { type: 'TOOL_CALL_ARGS', toolCallId: 'call-reload', delta: '{"outfit_id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}' }),
      event(4, { type: 'TOOL_CALL_END', toolCallId: 'call-reload' }),
      event(5, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RELOAD_RUN}#0`,
        outcome: { type: 'interrupt', interrupts: [gate] },
      }),
    ];
    current = world({
      nodes: [
        userNode('U1', null, '1', 'Earlier question'),
        assistantNode('A1', 'U1', '2', 'Stored old reply'),
      ],
      headId: 'U1',
      resume: { run_id: RELOAD_RUN, status: 'waiting_approval', last_event_seq: 5 },
    });
    current.onEvents = (runId, afterSeq, init) => {
      const accept = new Headers(init.headers).get('accept') ?? '';
      if (accept.includes('application/json')) {
        return json({
          run_id: runId, status: 'waiting_approval', terminal: false,
          last_seq: 5, events: [],
        });
      }
      const after = afterSeq === null ? 0 : Number(afterSeq);
      return sse(parked.filter((payload) => {
        const seq = ((payload.metadata as { anywear?: { seq?: number } } | undefined)?.anywear?.seq) ?? 0;
        return seq > after;
      }));
    };
    current.onPost = () => sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RELOAD_RUN}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'D-deny', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'D-deny', delta: 'No try-on this time.' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'D-deny' }),
      event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RELOAD_RUN}#1`, outcome: { type: 'success' } }),
    ]);
    installFetch(current);
    renderConversation();
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.getByText('Earlier question')).toBeInTheDocument();
    // While the reload run has no assistant node the server head is its parent
    // user node, so the stored old reply is not the default display.
    expect(screen.queryByText('Stored old reply')).not.toBeInTheDocument();
    expect(current.posts).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(current.posts).toHaveLength(1));
    const body = current.posts[0]!.body as {
      resume?: unknown;
      forwardedProps?: Record<string, unknown>;
      messages?: Array<{ role?: string; id?: string }>;
    };
    expect(body.resume).toEqual([{
      interruptId: 'approval-reload', status: 'resolved', payload: { approved: false },
    }]);
    expect(body.forwardedProps).not.toHaveProperty('turnId');
    expect(body.messages?.filter((message) => message.role === 'user').map((message) => message.id))
      .toEqual(['U1']);
    expect(await screen.findByText('No try-on this time.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByText(/The reply failed\./)).toBeNull();
    const afterDeny = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    const denied = afterDeny.find((entry) => (
      entry.parentId === 'U1'
      && entry.message.role === 'assistant'
      && JSON.stringify(entry.message.content).includes('No try-on this time.')
    ));
    expect(denied).toBeDefined();
    expect(afterDeny.some((entry) => entry.message.id === 'A1')).toBe(true);
    // The Deny was a resume of the parked run: one POST, no new user node.
    expect(current.posts).toHaveLength(1);

    cleanup();
    current.nodes = [
      userNode('U1', null, '1', 'Earlier question'),
      assistantNode('A1', 'U1', '2', 'Stored old reply'),
      assistantNode(denied!.message.id, 'U1', '3', 'No try-on this time.'),
    ];
    current.headId = denied!.message.id;
    current.resume = null;
    current.onPost = undefined;
    renderConversation();
    expect(await screen.findByText('No try-on this time.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: 'Previous' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    )!);
    expect(await screen.findByText('Stored old reply')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(current.posts).toHaveLength(1);
    expect(current.cancelCalls).toEqual([]);
  });
});

describe('NATIVE-PERSIST-01 server head survives reload; local browsing is not persisted', () => {
  it('restores the server default head on remount after local branch browsing', async () => {
    current = world({
      nodes: [
        userNode('U1', null, '1', 'What should I wear?'),
        assistantNode('A1', 'U1', '2', 'Stored first reply'),
        assistantNode('A2', 'U1', '3', 'Stored second reply'),
      ],
      headId: 'A1',
    });
    installFetch(current);
    const first = renderConversation();
    expect(await screen.findByText('Stored first reply')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Next' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    )!);
    await waitFor(() => expect(screen.getByText('Stored second reply')).toBeInTheDocument());
    expect(current.posts).toHaveLength(0);
    expect(current.treeCalls).toHaveLength(1);
    first.unmount();
    renderConversation();
    expect(await screen.findByText('Stored first reply')).toBeInTheDocument();
    expect(screen.queryByText('Stored second reply')).not.toBeInTheDocument();
    expect(JSON.stringify(localStorage)).not.toMatch(/Stored second reply|Stored first reply|headId/);
    expect(current.posts).toHaveLength(0);
  });
});

describe('NATIVE-CONCURRENT-01 a refused 409 run_active reloads the winner tree natively', () => {
  it('loads the stored tree, follows the active run and keeps the refused body unchanged', async () => {
    const WIN = '44444444-4444-4444-8444-444444444444';
    current = world();
    let postCount = 0;
    current.onPost = () => {
      postCount += 1;
      if (postCount === 1) return json({ error: 'run_active', run_id: WIN, status: 'running' }, 409);
      return sse([]);
    };
    current.onTree = () => {
      if (current.treeCalls.length === 1) {
        return json({
          thread_id: THREAD, snapshot_ordinal: '0', head_id: null,
          nodes: [], next_cursor: null, resume: null,
        });
      }
      return json({
        thread_id: THREAD, snapshot_ordinal: '1', head_id: 'U-win',
        nodes: [toWire(userNode('U-win', null, '1', 'Race'))],
        next_cursor: null,
        resume: { run_id: WIN, status: 'waiting_approval', last_event_seq: 0 },
      });
    };
    current.onEvents = (runId) => {
      if (runId !== WIN) return sse([]);
      return sse([
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${WIN}#1` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: 'W', role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'W', delta: 'Winner reply' }),
        event(4, { type: 'TEXT_MESSAGE_END', messageId: 'W' }),
        event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${WIN}#1`, outcome: { type: 'success' } }),
      ]);
    };
    installFetch(current);
    renderConversation();
    await sendTurn('Race');
    expect(await screen.findByText('Winner reply')).toBeInTheDocument();
    expect(current.eventCalls.some((call) => call.runId === WIN)).toBe(true);
    expect(current.treeCalls.length).toBeGreaterThanOrEqual(2);
    // No local resend of the refused admission and no local rollback write.
    expect(current.posts).toHaveLength(1);
    expect(current.cancelCalls).toHaveLength(0);
    expect(screen.getByText('Race')).toBeInTheDocument();
  });
});

describe('the Client error table reloads or presents the server answer', () => {
  it('409 idempotency_conflict presents the error and the next action gets a fresh turnId', async () => {
    current = world();
    current.onPost = () => json({ error: 'idempotency_conflict' }, 409);
    installFetch(current);
    renderConversation();
    await sendTurn('Conflict');
    expect(await screen.findByText(/This message conflicts with an earlier attempt/)).toBeInTheDocument();
    expect(current.posts).toHaveLength(1);
    const firstTurn = (current.posts[0]!.body as { forwardedProps: { turnId: string } }).forwardedProps.turnId;

    await sendTurn('Conflict');
    await waitFor(() => expect(current.posts).toHaveLength(2));
    const secondTurn = (current.posts[1]!.body as { forwardedProps: { turnId: string } }).forwardedProps.turnId;
    expect(secondTurn).not.toBe(firstTurn);
  });

  it('422 invalid_branch reloads the stored tree and keeps the composer draft', async () => {
    current = world();
    current.onPost = () => json({ error: 'invalid_branch_command' }, 422);
    installFetch(current);
    renderConversation();
    await sendTurn('Orphan attempt');
    expect(await screen.findByText(/That message can’t be added to this branch/)).toBeInTheDocument();
    await waitFor(() => expect(current.treeCalls.length).toBeGreaterThanOrEqual(2));
    const input = await composer();
    await waitFor(() => expect(input).toHaveValue('Orphan attempt'));
    expect(lastStylistRuntime()!.thread.getState().messages).toHaveLength(0);
    expect(current.posts).toHaveLength(1);
  });

  it('404 not_found reports the stale conversation through the existing missing-thread seam', async () => {
    current = world();
    current.onTree = () => json({ error: 'not_found' }, 404);
    installFetch(current);
    const onMissingThread = vi.fn();
    render(<StylistConversationHarness onMissingThread={onMissingThread} />);
    await waitFor(() => expect(onMissingThread).toHaveBeenCalled());
    expect(screen.queryByText('A SECRET')).not.toBeInTheDocument();
  });
});

describe('NATIVE-STREAM-01 supersession and incremental reconnect', () => {
  it('a new send supersedes the active run, cancels it durably and leaves no ghost after reload', async () => {
    current = world();
    const firstStream = manualStream();
    let calls = 0;
    current.onPost = () => {
      calls += 1;
      if (calls === 1) return firstStream.response;
      return sse([
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#2` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: 'second-reply', role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'second-reply', delta: 'Second reply' }),
        event(4, { type: 'TEXT_MESSAGE_END', messageId: 'second-reply' }),
        event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#2`, outcome: { type: 'success' } }),
      ]);
    };
    installFetch(current);
    renderConversation();
    await sendTurn('First');
    firstStream.send(event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }));
    firstStream.send(event(2, { type: 'TEXT_MESSAGE_START', messageId: 'ghost', role: 'assistant' }));
    firstStream.send(event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'ghost', delta: 'Ghost partial' }));
    await waitFor(() => expect(screen.getByText('Ghost partial')).toBeInTheDocument());

    // A programmatic append supersedes the active run through the pinned
    // controller (the composer stays disabled while generating).
    await act(async () => {
      await lastStylistRuntime()!.thread.append({
        role: 'user', content: [{ type: 'text', text: 'Second' }],
      });
    });
    await waitFor(() => expect(current.cancelCalls).toContain(RUN));
    await waitFor(() => expect(screen.getByText('Second reply')).toBeInTheDocument());
    expect(current.posts).toHaveLength(2);
    // The superseded run was durably cancelled; after a fresh stored-tree load
    // the ephemeral partial is gone (the server stored no node for it).
    cleanup();
    renderConversation();
    await waitFor(() => expect(current.treeCalls.length).toBeGreaterThan(1));
    expect(screen.queryByText('Ghost partial')).not.toBeInTheDocument();
  });

  it('connect emits stored SSE frames incrementally before the terminal arrives', async () => {
    current = world({
      nodes: [userNode('U1', null, '1', 'Resume me')],
      headId: 'U1',
      resume: { run_id: RUN, status: 'running', last_event_seq: 0 },
    });
    const liveReplay = manualStream();
    current.onEvents = (runId, afterSeq, init) => {
      void afterSeq;
      const accept = new Headers(init.headers).get('accept') ?? '';
      if (accept.includes('application/json')) {
        return json({ run_id: runId, status: 'running', terminal: false, last_seq: 0, events: [] });
      }
      return liveReplay.response;
    };
    installFetch(current);
    renderConversation();
    await waitFor(() => expect(current.eventCalls).toEqual([{ runId: RUN, afterSeq: '0' }]));
    liveReplay.send(event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }));
    liveReplay.send(event(2, { type: 'TEXT_MESSAGE_START', messageId: 'streamed', role: 'assistant' }));
    liveReplay.send(event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'streamed', delta: 'Live partial' }));
    // The stream is still open: the partial must already be visible.
    expect(await screen.findByText('Live partial')).toBeInTheDocument();
    liveReplay.send(event(4, { type: 'TEXT_MESSAGE_END', messageId: 'streamed' }));
    liveReplay.send(event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }));
    liveReplay.close();
    await waitFor(() => expect(lastStylistRuntime()!.thread.getState().isRunning).toBe(false));
    expect(screen.getAllByText('Live partial')).toHaveLength(1);
    expect(current.posts).toHaveLength(0);
  });
});

describe('TREE-HEAD-02 a successful reasoning-only Reload creates no stored node', () => {
  it('keeps the server default head A1 reachable via BranchPicker after a reasoning-only reload', async () => {
    current = world({
      nodes: [
        userNode('U1', null, '1', 'What should I wear?'),
        assistantNode('A1', 'U1', '2', 'Stored reply A1'),
        assistantNode('A2', 'U1', '3', 'Stored reply A2'),
      ],
      headId: 'A1',
    });
    current.onPost = () => sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#reasoning` }),
      event(2, { type: 'REASONING_START', messageId: 'r1' }),
      event(3, { type: 'REASONING_MESSAGE_START', messageId: 'r1', role: 'reasoning' }),
      event(4, { type: 'REASONING_MESSAGE_CONTENT', messageId: 'r1', delta: 'Only thinking, no adopted wire id.' }),
      event(5, { type: 'REASONING_MESSAGE_END', messageId: 'r1' }),
      event(6, { type: 'REASONING_END', messageId: 'r1' }),
      event(7, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#reasoning`, outcome: { type: 'success' } }),
    ]);
    installFetch(current);
    const first = renderConversation();
    expect(await screen.findByText('Stored reply A1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(current.posts).toHaveLength(1));
    await waitFor(() => expect(lastStylistRuntime()!.thread.getState().isRunning).toBe(false));
    // The reload body carried the parent user path only.
    expect((current.posts[0]!.body as { messages: Array<{ role: string }> }).messages.map((m) => m.role))
      .toEqual(['user']);
    // After a reload that adopts no wire identity the tree did not gain a node:
    // a fresh tree read returns the server default head A1 (not U1, not A2).
    first.unmount();
    renderConversation();
    expect(await screen.findByText('Stored reply A1')).toBeInTheDocument();
    expect(screen.queryByText('Stored reply A2')).not.toBeInTheDocument();
    const next = screen.getAllByRole('button', { name: 'Next' }).find(
      (button) => !(button as HTMLButtonElement).disabled,
    );
    expect(next).toBeDefined();
    fireEvent.click(next!);
    await waitFor(() => expect(screen.getByText('Stored reply A2')).toBeInTheDocument());
  });
});

describe('NATIVE-NO-ACCIDENTAL-SIBLING-01 echo snapshot and Deny do not duplicate a user', () => {
  it('a MESSAGES_SNAPSHOT echoing the just-sent user does not create a second user sibling', async () => {
    current = world();
    current.onPost = (body) => {
      const messages = body.messages as Array<Record<string, unknown>>;
      const user = messages[messages.length - 1]!;
      return sse([
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
        event(2, { type: 'MESSAGES_SNAPSHOT', messages: [user, { id: 'echo-assistant', role: 'assistant', content: 'Echo reply' }] }),
        event(3, { type: 'TEXT_MESSAGE_START', messageId: 'echo-assistant', role: 'assistant' }),
        event(4, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'echo-assistant', delta: 'Echo reply' }),
        event(5, { type: 'TEXT_MESSAGE_END', messageId: 'echo-assistant' }),
        event(6, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
      ]);
    };
    installFetch(current);
    renderConversation();
    await sendTurn('Echo me');
    await waitFor(() => expect(current.posts).toHaveLength(1));
    await waitFor(() => {
      const messages = lastStylistRuntime()!.thread.getState().messages;
      expect(JSON.stringify(messages.map((message) => message.content))).toContain('Echo reply');
    });
    const runtime = lastStylistRuntime()!;
    const userNodes = runtime.thread.export().messages.filter(({ message }) => message.role === 'user');
    expect(userNodes).toHaveLength(1);
    expect(screen.getAllByText('Echo me')).toHaveLength(1);
  });
});

describe('NATIVE-STREAM-01 a Stop before RUN_STARTED still reaches the durable cancel route', () => {
  it('holds the admission until RUN_STARTED names the run, then cancels once and stops the stream', async () => {
    current = world();
    const stream = manualStream();
    current.onPost = () => stream.response;
    installFetch(current);
    renderConversation();
    await sendTurn('Stop me early');
    await waitFor(() => expect(current.posts).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    // The admission is still open so it can name its durable run; no cancel
    // can be sent for an unknown id.
    expect(current.cancelCalls).toEqual([]);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop generating' })).toBeNull());

    stream.send(event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }));
    await waitFor(() => expect(current.cancelCalls).toEqual([RUN]));
    expect(current.cancelCalls).toHaveLength(1);
    // The single run has one local status and no assistant ghost.
    expect(screen.queryByText('Ghost')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Stopping…')).toBeNull());
    expect(current.posts).toHaveLength(1);
  });

  it('clears the stop intent when the admission fails before RUN_STARTED and never cancels a later run', async () => {
    current = world();
    const failing = manualStream();
    let posts = 0;
    current.onPost = () => {
      posts += 1;
      if (posts === 1) return failing.response;
      return sse([
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#later` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: 'later', role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'later', delta: 'Later reply' }),
        event(4, { type: 'TEXT_MESSAGE_END', messageId: 'later' }),
        event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#later`, outcome: { type: 'success' } }),
      ]);
    };
    installFetch(current);
    renderConversation();
    await sendTurn('Fails early');
    await waitFor(() => expect(current.posts).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    expect(current.cancelCalls).toEqual([]);
    failing.error(new TypeError('network failed before RUN_STARTED'));
    await waitFor(() => expect(screen.queryByText('Stopping…')).toBeNull());

    await sendTurn('Later attempt');
    await waitFor(() => expect(current.posts).toHaveLength(2));
    expect(await screen.findByText('Later reply')).toBeInTheDocument();
    expect(current.cancelCalls).toEqual([]);
  });

  it('cancels only the old attempt when its late RUN_STARTED arrives after a new attempt started', async () => {
    const RUN_OLD = '66666666-6666-4666-8666-666666666666';
    const RUN_NEW = '77777777-7777-4777-8777-777777777777';
    current = world();
    const oldStream = manualStream();
    const newStream = manualStream();
    let posts = 0;
    current.onPost = () => {
      posts += 1;
      return posts === 1 ? oldStream.response : newStream.response;
    };
    installFetch(current);
    renderConversation();
    await sendTurn('Old attempt');
    await waitFor(() => expect(current.posts).toHaveLength(1));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    await sendTurn('New attempt');
    await waitFor(() => expect(current.posts).toHaveLength(2));

    oldStream.send(event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN_OLD}#1` }));
    await waitFor(() => expect(current.cancelCalls).toEqual([RUN_OLD]));
    // The old attempt's late RUN_STARTED must not clobber the new attempt's
    // pointer or cancel its still-open stream.
    expect(useChatStore.getState().durableRunId).not.toBe(RUN_OLD);
    expect(current.cancelCalls).not.toContain(RUN_NEW);

    newStream.send(event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN_NEW}#1` }));
    await waitFor(() => expect(useChatStore.getState().durableRunId).toBe(RUN_NEW));
    newStream.send(event(2, { type: 'TEXT_MESSAGE_START', messageId: 'new-reply', role: 'assistant' }));
    newStream.send(event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'new-reply', delta: 'New reply' }));
    newStream.send(event(4, { type: 'TEXT_MESSAGE_END', messageId: 'new-reply' }));
    newStream.send(event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN_NEW}#1`, outcome: { type: 'success' } }));
    await waitFor(() => expect(screen.getByText('New reply')).toBeInTheDocument());
    expect(current.cancelCalls).toEqual([RUN_OLD]);
  });
});

describe('the official follow-up suggestions are restored for non-empty threads', () => {
  it('renders the follow-up suggestion row after history loads and not for the empty new chat', async () => {
    current = world({ nodes: [userNode('U1', null, '1', 'What should I wear?'), assistantNode('A1', 'U1', '2', 'Stored reply A1')], headId: 'A1' });
    installFetch(current);
    renderConversation();
    expect(await screen.findByText('Stored reply A1')).toBeInTheDocument();
    const row = document.querySelector('.aui-thread-followup-suggestions');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByRole('button', { name: 'What should I wear for a date night?' }))
      .toBeInTheDocument();
    expect(screen.queryByText('How can I help you today?')).not.toBeInTheDocument();

    cleanup();
    current = world();
    installFetch(current);
    renderConversation();
    expect(await screen.findByText('How can I help you today?')).toBeInTheDocument();
    // The official component hides follow-up chips on an empty thread.
    expect(document.querySelector('.aui-thread-followup-suggestions')).toBeNull();
  });
});

const PARKED_RUN = '88888888-8888-4888-8888-888888888888';
const PARKED_MESSAGE_ID = '1b9550f3-1111-4111-8111-111111111111';
const PARKED_OUTFIT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PRIOR_QUESTION = 'What should I wear for the gallery?';
const PRIOR_REPLY = 'Wear the charcoal coat.';
const TURN2_TEXT = 'Show me a try-on of that coat.';

interface RepoEntryShape {
  readonly parentId: string | null;
  readonly message: { readonly id: string; readonly role: string; readonly content: unknown };
}

/** The ids from the root down to the named message in one exported repository. */
function entryPath(entries: readonly RepoEntryShape[], id: string): string[] {
  const byId = new Map(entries.map((entry) => [entry.message.id, entry]));
  const path: string[] = [];
  let current = byId.get(id);
  while (current !== undefined) {
    path.unshift(current.message.id);
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return path;
}

function parkedGate(id = 'approval-1', toolCallId = 'call-1'): Record<string, unknown> {
  return {
    id,
    reason: 'tool_call',
    toolCallId,
    message: 'Run try-on?',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
}

/** The exact one-message run-scoped park projection from the gate evidence. */
function runScopedParkSnapshot(toolCallId = 'call-1'): Record<string, unknown> {
  return {
    type: 'MESSAGES_SNAPSHOT',
    messages: [{
      id: PARKED_MESSAGE_ID,
      role: 'assistant',
      content: '',
      toolCalls: [{
        id: toolCallId,
        type: 'function',
        function: { name: 'start_vto', arguments: `{"outfit_id":"${PARKED_OUTFIT}"}` },
      }],
    }],
  };
}

function parkAttemptEvents(options: {
  readonly attempt?: number;
  readonly toolCallId?: string;
  readonly approvalId?: string;
  readonly seqStart?: number;
} = {}): Record<string, unknown>[] {
  const attempt = options.attempt ?? 0;
  const toolCallId = options.toolCallId ?? 'call-1';
  const approvalId = options.approvalId ?? 'approval-1';
  let seq = options.seqStart ?? 1;
  const at = (body: Record<string, unknown>): Record<string, unknown> => event(seq++, body);
  return [
    at({ type: 'RUN_STARTED', threadId: THREAD, runId: `${PARKED_RUN}#${attempt}` }),
    at({
      type: 'TOOL_CALL_START', toolCallId, toolCallName: 'start_vto',
      parentMessageId: PARKED_MESSAGE_ID,
    }),
    at({ type: 'TOOL_CALL_ARGS', toolCallId, delta: `{"outfit_id":"${PARKED_OUTFIT}"}` }),
    at({ type: 'TOOL_CALL_END', toolCallId }),
    at({ type: 'STATE_SNAPSHOT', snapshot: { phase: 'awaiting_approval' } }),
    at(runScopedParkSnapshot(toolCallId)),
    at({
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${PARKED_RUN}#${attempt}`,
      outcome: { type: 'interrupt', interrupts: [parkedGate(approvalId, toolCallId)] },
    }),
  ];
}

function eventsAfter(events: readonly Record<string, unknown>[], after: number): Record<string, unknown>[] {
  return events.filter((payload) => {
    const seq = ((payload.metadata as { anywear?: { seq?: number } } | undefined)?.anywear?.seq) ?? 0;
    return seq > after;
  });
}

function priorThreadNodes(): TreeFixtureNode[] {
  return [
    userNode('U1', null, '1', PRIOR_QUESTION),
    assistantNode('A1', 'U1', '2', PRIOR_REPLY),
  ];
}

const resumedReplyEvents = [
  event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${PARKED_RUN}#1` }),
  event(2, { type: 'TEXT_MESSAGE_START', messageId: 'approved-reply', role: 'assistant' }),
  event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'approved-reply', delta: 'Approved reply' }),
  event(4, { type: 'TEXT_MESSAGE_END', messageId: 'approved-reply' }),
  event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${PARKED_RUN}#1`, outcome: { type: 'success' } }),
];

describe('PARK-SNAPSHOT-01 a run-scoped park MESSAGES_SNAPSHOT never replaces the stored tree', () => {
  it('live Turn 2 park keeps the prior stored reply, its path and one root', async () => {
    current = world({ nodes: priorThreadNodes(), headId: 'A1' });
    current.onPost = () => sse(parkAttemptEvents());
    installFetch(current);
    renderConversation();
    expect(await screen.findByText(PRIOR_REPLY)).toBeInTheDocument();

    await sendTurn(TURN2_TEXT);
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    // The prior stored assistant answer survived the run-scoped snapshot.
    expect(screen.getByText(PRIOR_REPLY)).toBeInTheDocument();
    expect(screen.getAllByText(TURN2_TEXT)).toHaveLength(1);

    const runtime = lastStylistRuntime()!;
    const entries = runtime.thread.export().messages as unknown as RepoEntryShape[];
    expect(entries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(entries, 'A1')).toEqual(['U1', 'A1']);
    const users = entries.filter((entry) => entry.message.role === 'user');
    expect(users).toHaveLength(2);
    const u2 = users.find((entry) => entry.message.id !== 'U1')!;
    expect(u2.parentId).toBe('A1');
    const parked = entries.find((entry) => (
      entry.message.role === 'assistant'
      && entry.message.id !== 'A1'
      && JSON.stringify(entry.message.content).includes('start_vto')
    ));
    expect(parked).toBeDefined();
    expect(parked!.parentId).toBe(u2.message.id);
    expect(entryPath(entries, parked!.message.id)).toEqual(['U1', 'A1', u2.message.id, parked!.message.id]);
    // No accidental root sibling from the snapshot, so no branch picker.
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    expect(current.posts).toHaveLength(1);
    expect(current.treeCalls).toHaveLength(1);
  });

  it('reload resumes from stored events containing the snapshot and keeps the prior path; Allow resumes with resume[] and no turnId', async () => {
    const events = parkAttemptEvents();
    current = world({
      nodes: [
        ...priorThreadNodes(),
        userNode('U2', 'A1', '3', TURN2_TEXT),
      ],
      headId: 'U2',
      resume: { run_id: PARKED_RUN, status: 'waiting_approval', last_event_seq: 7 },
    });
    current.onEvents = (runId, afterSeq, init) => {
      const accept = new Headers(init.headers).get('accept') ?? '';
      if (accept.includes('application/json')) {
        return json({ run_id: runId, status: 'waiting_approval', terminal: false, last_seq: 7, events: [] });
      }
      return sse(eventsAfter(events, Number(afterSeq ?? '0')));
    };
    current.onPost = () => sse(resumedReplyEvents);
    installFetch(current);
    renderConversation();
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByText(PRIOR_REPLY)).toBeInTheDocument();
    expect(screen.getByText(TURN2_TEXT)).toBeInTheDocument();

    const runtime = lastStylistRuntime()!;
    const entries = runtime.thread.export().messages as unknown as RepoEntryShape[];
    expect(entries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(entries, 'A1')).toEqual(['U1', 'A1']);
    expect(entryPath(entries, 'U2')).toEqual(['U1', 'A1', 'U2']);
    expect(runtime.thread.getState().messages.slice(0, 3).map((message) => message.id)).toEqual(['U1', 'A1', 'U2']);
    const parked = entries.find((entry) => (
      entry.message.role === 'assistant'
      && entry.message.id !== 'A1'
      && JSON.stringify(entry.message.content).includes('start_vto')
    ));
    expect(parked?.parentId).toBe('U2');
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
    expect(current.posts).toHaveLength(0);
    expect(current.eventCalls.some((call) => call.runId === PARKED_RUN && call.afterSeq === '0')).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(current.posts).toHaveLength(1));
    const body = current.posts[0]!.body as {
      resume?: unknown; forwardedProps?: Record<string, unknown>;
      messages?: Array<{ role?: string }>;
    };
    expect(body.resume).toEqual([{
      interruptId: 'approval-1', status: 'resolved', payload: { approved: true },
    }]);
    expect(body.forwardedProps).not.toHaveProperty('turnId');
    expect(body.messages?.filter((message) => message.role === 'user')).toHaveLength(2);
    expect(await screen.findByText('Approved reply')).toBeInTheDocument();
    expect(screen.getByText(PRIOR_REPLY)).toBeInTheDocument();
    const after = runtime.thread.export().messages as unknown as RepoEntryShape[];
    expect(after.filter((entry) => entry.message.role === 'user')).toHaveLength(2);
    expect(after.filter((entry) => entry.parentId === null)).toHaveLength(1);
  });

  it('a resumed attempt parking again with another run-scoped snapshot keeps the prior reply and path', async () => {
    const events = parkAttemptEvents();
    current = world({
      nodes: [...priorThreadNodes(), userNode('U2', 'A1', '3', TURN2_TEXT)],
      headId: 'U2',
      resume: { run_id: PARKED_RUN, status: 'waiting_approval', last_event_seq: 7 },
    });
    current.onEvents = (runId, afterSeq, init) => {
      const accept = new Headers(init.headers).get('accept') ?? '';
      if (accept.includes('application/json')) {
        return json({ run_id: runId, status: 'waiting_approval', terminal: false, last_seq: 7, events: [] });
      }
      return sse(eventsAfter(events, Number(afterSeq ?? '0')));
    };
    current.onPost = () => sse(parkAttemptEvents({
      attempt: 1, toolCallId: 'call-2', approvalId: 'approval-2', seqStart: 20,
    }));
    installFetch(current);
    renderConversation();
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(current.posts).toHaveLength(1));
    await waitFor(() => expect(
      lastStylistRuntime()!.unstable_getPendingInterrupts().map((interrupt) => interrupt.id),
    ).toEqual(['approval-2']));
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByText(PRIOR_REPLY)).toBeInTheDocument();
    const runtime = lastStylistRuntime()!;
    const entries = runtime.thread.export().messages as unknown as RepoEntryShape[];
    expect(entries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(entries, 'A1')).toEqual(['U1', 'A1']);
    const secondPark = entries.find((entry) => (
      entry.message.role === 'assistant' && JSON.stringify(entry.message.content).includes('call-2')
    ));
    expect(secondPark).toBeDefined();
    expect(entryPath(entries, secondPark!.message.id).slice(0, 3)).toEqual(['U1', 'A1', 'U2']);
    expect(entries.filter((entry) => entry.message.role === 'user')).toHaveLength(2);
    expect(current.posts).toHaveLength(1);
  });

  it('reconnect after a live park replays the snapshot-bearing stored events without losing the prior reply', async () => {
    current = world({ nodes: priorThreadNodes(), headId: 'A1' });
    current.onPost = () => sse(parkAttemptEvents());
    installFetch(current);
    renderConversation();
    expect(await screen.findByText(PRIOR_REPLY)).toBeInTheDocument();
    await sendTurn(TURN2_TEXT);
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    const liveRuntime = lastStylistRuntime()!;
    const liveUser = liveRuntime.thread.export().messages
      .filter((entry) => entry.message.role === 'user' && entry.message.id !== 'U1')[0]!.message.id;
    cleanup();

    // The admitted user node is now persisted; the reload names the same active
    // parked run and its stored events replay from 0 (including the snapshot).
    const events = parkAttemptEvents();
    current.nodes = [...priorThreadNodes(), userNode('U2', 'A1', '3', TURN2_TEXT)];
    current.headId = 'U2';
    current.resume = { run_id: PARKED_RUN, status: 'waiting_approval', last_event_seq: 7 };
    current.onEvents = (runId, afterSeq, init) => {
      const accept = new Headers(init.headers).get('accept') ?? '';
      if (accept.includes('application/json')) {
        return json({ run_id: runId, status: 'waiting_approval', terminal: false, last_seq: 7, events: [] });
      }
      return sse(eventsAfter(events, Number(afterSeq ?? '0')));
    };
    installFetch(current);
    renderConversation();
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByText(PRIOR_REPLY)).toBeInTheDocument();
    const replayRuntime = lastStylistRuntime()!;
    const entries = replayRuntime.thread.export().messages as unknown as RepoEntryShape[];
    expect(entries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(entries, 'A1')).toEqual(['U1', 'A1']);
    expect(entryPath(entries, 'U2')).toEqual(['U1', 'A1', 'U2']);
    const parked = entries.find((entry) => (
      entry.message.role === 'assistant'
      && entry.message.id !== 'A1'
      && JSON.stringify(entry.message.content).includes('start_vto')
    ));
    expect(parked?.parentId).toBe('U2');
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
    expect(liveUser).toBeTruthy();
  });
});

/** A delegated reply node in the Agent's fixed payload shape (root + child records + links). */
function delegatedReplyNode(parentId = 'U1', ordinal = '2'): TreeFixtureNode {
  return {
    nodeId: 'A-delegated',
    parentId,
    ordinal,
    kind: 'assistant',
    messages: [
      { id: 'root-reasoning', role: 'reasoning', content: 'I will inspect the wardrobe.' },
      { id: 'A-delegated', role: 'assistant', content: 'Let me check your wardrobe.' },
      {
        id: 'task-call-record', role: 'assistant', content: '',
        toolCalls: [{
          id: 'call-task', type: 'function',
          function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' },
        }],
        metadata: { custom: { agui: { subagentParentToolCallIds: { 'child-1': 'call-task' } } } },
      },
      { id: 'child-reasoning', role: 'reasoning', content: 'Search the coat first.', subagentRunId: 'child-1' },
      { id: 'child-text', role: 'assistant', content: 'Found a warm coat.', subagentRunId: 'child-1' },
      {
        id: 'child-tool-record', role: 'assistant', content: '', subagentRunId: 'child-1',
        toolCalls: [{
          id: 'child-tool', type: 'function',
          function: { name: 'query_wardrobe', arguments: '{"query":"coat"}' },
        }],
      },
      {
        id: 'child-tool-result', role: 'tool', toolCallId: 'child-tool',
        content: '{"items":["coat"]}', subagentRunId: 'child-1',
      },
      {
        id: 'child-activity', role: 'activity', activityType: 'anywear.image',
        content: { images: [{ imageId: 'img-child' }] }, subagentRunId: 'child-1',
      },
      { id: 'call-task:result', role: 'tool', toolCallId: 'call-task', content: 'null' },
      {
        id: 'root-images-record', role: 'assistant', content: '',
        toolCalls: [{
          id: 'call-images', type: 'function',
          function: { name: 'show_wardrobe_images', arguments: '{}' },
        }],
      },
      { id: 'call-images:result', role: 'tool', toolCallId: 'call-images', content: '{"images":[]}' },
      {
        id: 'root-activity', role: 'activity', activityType: 'anywear.image',
        content: { images: [{ imageId: 'img-root' }] },
      },
    ],
    status: { type: 'complete', reason: 'unknown' },
  };
}

const DELEGATED_QUESTION = 'Show me my wardrobe.';

function seedDelegatedImageUrls(): void {
  chatImageUrlCache.set('img-root', 'https://img.test/root.png');
  chatImageUrlCache.set('img-child', 'https://img.test/child.png');
}

const LIVE_DELEGATED_TURN = 'What warm coat works for the gallery?';

/**
 * One live delegated reply: root reasoning/text, the task call, a parented
 * child transcript (reasoning, text, tool call/result, image activity), the
 * task result, a root fallback tool and the root image activity.
 */
function delegatedLiveEvents(): Record<string, unknown>[] {
  let seq = 0;
  const at = (body: Record<string, unknown>): Record<string, unknown> => event(++seq, body);
  const child = { subagentRunId: 'child-1' };
  return [
    at({ type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    at({ type: 'REASONING_START', messageId: 'root-reason' }),
    at({ type: 'REASONING_MESSAGE_START', messageId: 'root-reason', role: 'reasoning' }),
    at({ type: 'REASONING_MESSAGE_CONTENT', messageId: 'root-reason', delta: 'I will inspect the wardrobe.' }),
    at({ type: 'REASONING_MESSAGE_END', messageId: 'root-reason' }),
    at({ type: 'REASONING_END', messageId: 'root-reason' }),
    at({ type: 'TEXT_MESSAGE_START', messageId: 'A-delegated', role: 'assistant' }),
    at({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'A-delegated', delta: 'Let me check your wardrobe.' }),
    at({ type: 'TEXT_MESSAGE_END', messageId: 'A-delegated' }),
    at({ type: 'TOOL_CALL_START', toolCallId: 'call-task', toolCallName: 'task', parentMessageId: 'A-delegated' }),
    at({ type: 'TOOL_CALL_ARGS', toolCallId: 'call-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
    at({ type: 'TOOL_CALL_END', toolCallId: 'call-task' }),
    at({ type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'call-task' }),
    at({ type: 'REASONING_START', messageId: 'child-reasoning', ...child }),
    at({ type: 'REASONING_MESSAGE_START', messageId: 'child-reasoning', role: 'reasoning', ...child }),
    at({ type: 'REASONING_MESSAGE_CONTENT', messageId: 'child-reasoning', delta: 'Search the coat first.', ...child }),
    at({ type: 'REASONING_MESSAGE_END', messageId: 'child-reasoning', ...child }),
    at({ type: 'REASONING_END', messageId: 'child-reasoning', ...child }),
    at({ type: 'TEXT_MESSAGE_START', messageId: 'child-text', role: 'assistant', ...child }),
    at({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'child-text', delta: 'Found a warm coat.', ...child }),
    at({ type: 'TEXT_MESSAGE_END', messageId: 'child-text', ...child }),
    at({
      type: 'TOOL_CALL_START', toolCallId: 'child-tool', toolCallName: 'query_wardrobe',
      parentMessageId: 'child-text', ...child,
    }),
    at({ type: 'TOOL_CALL_ARGS', toolCallId: 'child-tool', delta: '{"query":"coat"}', ...child }),
    at({ type: 'TOOL_CALL_END', toolCallId: 'child-tool', ...child }),
    at({
      type: 'TOOL_CALL_RESULT', toolCallId: 'child-tool', content: '{"items":["coat"]}',
      role: 'tool', messageId: 'child-tool:result', ...child,
    }),
    at({
      type: 'ACTIVITY_SNAPSHOT', messageId: 'child-activity', activityType: 'anywear.image',
      replace: true, content: { version: 1, images: [{ imageId: 'img-child' }] }, ...child,
    }),
    at({ type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    at({ type: 'TOOL_CALL_RESULT', toolCallId: 'call-task', content: 'null', role: 'tool', messageId: 'call-task:result' }),
    at({ type: 'TOOL_CALL_START', toolCallId: 'call-images', toolCallName: 'show_wardrobe_images' }),
    at({ type: 'TOOL_CALL_ARGS', toolCallId: 'call-images', delta: '{}' }),
    at({ type: 'TOOL_CALL_END', toolCallId: 'call-images' }),
    at({
      type: 'TOOL_CALL_RESULT', toolCallId: 'call-images', content: '{"images":[]}',
      role: 'tool', messageId: 'call-images:result',
    }),
    at({
      type: 'ACTIVITY_SNAPSHOT', messageId: 'root-activity', activityType: 'anywear.image',
      replace: true, content: { version: 1, images: [{ imageId: 'img-root' }] },
    }),
    at({ type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
  ];
}

const ORDER_TEXT_A = 'Let me check your wardrobe.';
const ORDER_TEXT_B = 'Wear the warm coat with the boots.';
const ORDER_CHILD_TRAILING = 'The warm coat is ready to style.';

/**
 * The Agent's fixed terminal delegated node payload in actual wire order: the
 * root activity sits between text A and the trailing text B, and the child
 * group has the same interleaving (text → image → trailing text).
 */
function orderedDelegatedReplyNode(parentId = 'U1', ordinal = '2'): TreeFixtureNode {
  return {
    nodeId: 'A-ordered',
    parentId,
    ordinal,
    kind: 'assistant',
    messages: [
      { id: 'ordered-root-reasoning', role: 'reasoning', content: 'I will inspect the wardrobe.' },
      {
        id: 'A-ordered', role: 'assistant', content: '',
        toolCalls: [{
          id: 'call-task', type: 'function',
          function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' },
        }],
        metadata: { custom: { agui: { subagentParentToolCallIds: { 'child-1': 'call-task' } } } },
      },
      { id: 'ordered-task-result', role: 'tool', toolCallId: 'call-task', content: 'null' },
      { id: 'ordered-text-a', role: 'assistant', content: ORDER_TEXT_A },
      {
        id: 'ordered-root-activity', role: 'activity', activityType: 'anywear.image',
        content: { images: [{ imageId: 'img-root' }] },
      },
      { id: 'ordered-text-b', role: 'assistant', content: ORDER_TEXT_B },
      // Child-scoped groups follow the root records (the Agent payload shape),
      // each internally in the same wire interleaving.
      { id: 'ordered-child-reasoning', role: 'reasoning', content: 'Search the coat first.', subagentRunId: 'child-1' },
      { id: 'ordered-child-text', role: 'assistant', content: 'Found a warm coat.', subagentRunId: 'child-1' },
      {
        id: 'ordered-child-tool-record', role: 'assistant', content: '', subagentRunId: 'child-1',
        toolCalls: [{
          id: 'child-tool', type: 'function',
          function: { name: 'query_wardrobe', arguments: '{"query":"coat"}' },
        }],
      },
      {
        id: 'ordered-child-tool-result', role: 'tool', toolCallId: 'child-tool',
        content: '{"items":["coat"]}', subagentRunId: 'child-1',
      },
      {
        id: 'ordered-child-activity', role: 'activity', activityType: 'anywear.image',
        content: { images: [{ imageId: 'img-child' }] }, subagentRunId: 'child-1',
      },
      {
        id: 'ordered-child-trailing', role: 'assistant',
        content: ORDER_CHILD_TRAILING, subagentRunId: 'child-1',
      },
    ],
    status: { type: 'complete', reason: 'unknown' },
  };
}

/** The live wire for gate 10: task call → text A → image activity → trailing text B. */
function orderedDelegatedLiveEvents(): Record<string, unknown>[] {
  let seq = 0;
  const at = (body: Record<string, unknown>): Record<string, unknown> => event(++seq, body);
  const child = { subagentRunId: 'child-1' };
  return [
    at({ type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    at({ type: 'REASONING_START', messageId: 'ordered-root-reason' }),
    at({ type: 'REASONING_MESSAGE_START', messageId: 'ordered-root-reason', role: 'reasoning' }),
    at({ type: 'REASONING_MESSAGE_CONTENT', messageId: 'ordered-root-reason', delta: 'I will inspect the wardrobe.' }),
    at({ type: 'REASONING_MESSAGE_END', messageId: 'ordered-root-reason' }),
    at({ type: 'REASONING_END', messageId: 'ordered-root-reason' }),
    at({ type: 'TOOL_CALL_START', toolCallId: 'call-task', toolCallName: 'task' }),
    at({ type: 'TOOL_CALL_ARGS', toolCallId: 'call-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
    at({ type: 'TOOL_CALL_END', toolCallId: 'call-task' }),
    at({ type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'call-task' }),
    at({ type: 'REASONING_START', messageId: 'ordered-child-reason', ...child }),
    at({ type: 'REASONING_MESSAGE_START', messageId: 'ordered-child-reason', role: 'reasoning', ...child }),
    at({ type: 'REASONING_MESSAGE_CONTENT', messageId: 'ordered-child-reason', delta: 'Search the coat first.', ...child }),
    at({ type: 'REASONING_MESSAGE_END', messageId: 'ordered-child-reason', ...child }),
    at({ type: 'REASONING_END', messageId: 'ordered-child-reason', ...child }),
    at({ type: 'TEXT_MESSAGE_START', messageId: 'ordered-child-text', role: 'assistant', ...child }),
    at({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'ordered-child-text', delta: 'Found a warm coat.', ...child }),
    at({ type: 'TEXT_MESSAGE_END', messageId: 'ordered-child-text', ...child }),
    at({
      type: 'TOOL_CALL_START', toolCallId: 'child-tool', toolCallName: 'query_wardrobe',
      parentMessageId: 'ordered-child-text', ...child,
    }),
    at({ type: 'TOOL_CALL_ARGS', toolCallId: 'child-tool', delta: '{"query":"coat"}', ...child }),
    at({ type: 'TOOL_CALL_END', toolCallId: 'child-tool', ...child }),
    at({
      type: 'TOOL_CALL_RESULT', toolCallId: 'child-tool', content: '{"items":["coat"]}',
      role: 'tool', messageId: 'child-tool:result', ...child,
    }),
    at({
      type: 'ACTIVITY_SNAPSHOT', messageId: 'ordered-child-activity', activityType: 'anywear.image',
      replace: true, content: { version: 1, images: [{ imageId: 'img-child' }] }, ...child,
    }),
    at({ type: 'TEXT_MESSAGE_START', messageId: 'ordered-child-trailing', role: 'assistant', ...child }),
    at({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'ordered-child-trailing', delta: ORDER_CHILD_TRAILING, ...child }),
    at({ type: 'TEXT_MESSAGE_END', messageId: 'ordered-child-trailing', ...child }),
    at({ type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    at({ type: 'TOOL_CALL_RESULT', toolCallId: 'call-task', content: 'null', role: 'tool', messageId: 'call-task:result' }),
    at({ type: 'TEXT_MESSAGE_START', messageId: 'ordered-text-a', role: 'assistant' }),
    at({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'ordered-text-a', delta: ORDER_TEXT_A }),
    at({ type: 'TEXT_MESSAGE_END', messageId: 'ordered-text-a' }),
    at({
      type: 'ACTIVITY_SNAPSHOT', messageId: 'ordered-root-activity', activityType: 'anywear.image',
      replace: true, content: { version: 1, images: [{ imageId: 'img-root' }] },
    }),
    at({ type: 'TEXT_MESSAGE_START', messageId: 'ordered-text-b', role: 'assistant' }),
    at({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'ordered-text-b', delta: ORDER_TEXT_B }),
    at({ type: 'TEXT_MESSAGE_END', messageId: 'ordered-text-b' }),
    at({ type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
  ];
}

function partSequenceOf(content: unknown): string[] {
  return (content as Array<Record<string, unknown>>).map((part) => {
    if (part.type === 'tool-call') return `tool:${String(part.toolName)}`;
    if (part.type === 'text') return `text:${String(part.text)}`;
    if (part.type === 'data') return `data:${String(part.name)}`;
    return String(part.type);
  });
}

function precedesInDocument(a: Element, b: Element): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

describe('TREE-DELEGATED-RELOAD-01 a delegated #509 TaskCard survives native tree-history reload', () => {
  it('reloads the task card with child transcript, reasoning, images and the generic tool fallback, then keeps them on the next turn', async () => {
    seedDelegatedImageUrls();
    current = world({
      nodes: [
        userNode('U1', null, '1', DELEGATED_QUESTION),
        delegatedReplyNode(),
      ],
      headId: 'A-delegated',
    });
    installFetch(current);
    renderConversation();
    expect(await screen.findByText('Let me check your wardrobe.')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('[data-slot="task-card"]')).not.toBeNull());

    // The real pinned conversion nested the child transcript in the task part:
    // the generic tool group has only the root show_wardrobe_images fallback.
    const runtime = lastStylistRuntime()!;
    const entries = runtime.thread.export().messages as unknown as RepoEntryShape[];
    expect(entries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(entries, 'A-delegated')).toEqual(['U1', 'A-delegated']);
    const assistant = entries.find((entry) => entry.message.id === 'A-delegated')!;
    const rootParts = assistant.message.content as unknown as Array<Record<string, unknown>>;
    const taskPart = rootParts.find((part) => part.type === 'tool-call' && part.toolName === 'task');
    expect(taskPart).toBeDefined();
    expect(taskPart).toHaveProperty('result');
    expect(Array.isArray(taskPart!.messages)).toBe(true);
    expect((taskPart!.messages as unknown[]).length).toBeGreaterThan(0);
    const fallbackPart = rootParts.find((part) => part.type === 'tool-call' && part.toolName === 'show_wardrobe_images');
    expect(fallbackPart).toBeDefined();
    expect(fallbackPart).toHaveProperty('result');
    expect(rootParts.some((part) => part.type === 'reasoning')).toBe(true);
    expect(await screen.findByRole('button', { name: /1 tool call/ })).toBeInTheDocument();
    expect(screen.queryByText('2 tool calls')).toBeNull();

    // Root reasoning, root image and the generic tool fallback are visible.
    expect(document.querySelector('[data-slot="reasoning-root"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="anywear-image-item"][data-image-id="img-root"]')).not.toBeNull();
    expect(document.querySelectorAll('.aui-assistant-action-bar-root').length).toBeGreaterThan(0);
    // Single branch: normal head, no branch picker.
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();

    // Expand the task card: the nested child transcript (text, tool call,
    // reasoning and image activity) renders inside the official TaskCard.
    const card = document.querySelector<HTMLElement>('[data-slot="task-card"]')!;
    const header = card.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    expect(header).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'true');
    const transcript = card.querySelector<HTMLElement>('[data-slot="task-card-transcript"]');
    expect(transcript).not.toBeNull();
    expect(transcript).toHaveTextContent('Found a warm coat.');
    expect(transcript).toHaveTextContent('query_wardrobe');
    expect(transcript!.querySelector('[data-slot="reasoning-root"]')).not.toBeNull();
    expect(transcript!.querySelector('[data-slot="anywear-image-item"][data-image-id="img-child"]')).not.toBeNull();

    // The next turn must keep the reloaded delegated card, root text, root
    // reasoning and both images on the same single-root path.
    await sendTurn('What about shoes?');
    expect(await screen.findByText('Reply.')).toBeInTheDocument();
    expect(screen.getByText('Let me check your wardrobe.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="task-card"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="anywear-image-item"][data-image-id="img-root"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="reasoning-root"]')).not.toBeNull();
    const after = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    expect(after.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(after, 'A-delegated')).toEqual(['U1', 'A-delegated']);
    const taskAfter = (after.find((entry) => entry.message.id === 'A-delegated')!.message.content as unknown as Array<Record<string, unknown>>)
      .find((part) => part.type === 'tool-call' && part.toolName === 'task');
    expect((taskAfter!.messages as unknown[]).length).toBeGreaterThan(0);
  });

  it('keeps a delegated card when a later stored turn follows it in the same reloaded thread', async () => {
    seedDelegatedImageUrls();
    current = world({
      nodes: [
        userNode('U1', null, '1', DELEGATED_QUESTION),
        delegatedReplyNode(),
        userNode('U2', 'A-delegated', '3', 'What about shoes?'),
        assistantNode('A2', 'U2', '4', 'Wear the boots too.'),
      ],
      headId: 'A2',
    });
    installFetch(current);
    renderConversation();
    expect(await screen.findByText('Wear the boots too.')).toBeInTheDocument();
    expect(screen.getByText('Let me check your wardrobe.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="task-card"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="anywear-image-item"][data-image-id="img-root"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="reasoning-root"]')).not.toBeNull();
    const entries = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    expect(entries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(entries, 'A2')).toEqual(['U1', 'A-delegated', 'U2', 'A2']);
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
  });

  it('keeps the delegated TaskCard from a live stream through tree reload and the next turn', async () => {
    seedDelegatedImageUrls();
    current = world({ nodes: [userNode('U1', null, '1', DELEGATED_QUESTION)], headId: 'U1' });
    current.onPost = () => sse(delegatedLiveEvents());
    installFetch(current);
    renderConversation();
    expect(await screen.findByText(DELEGATED_QUESTION)).toBeInTheDocument();
    await sendTurn(LIVE_DELEGATED_TURN);
    await waitFor(() => expect(document.querySelector('[data-slot="task-card"]')).not.toBeNull());

    // Live render: root text/reasoning, the task card, root image and the
    // generic fallback group (the task itself is nested under the card).
    expect(screen.getByText('Let me check your wardrobe.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="reasoning-root"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="anywear-image-item"][data-image-id="img-root"]')).not.toBeNull();
    expect(await screen.findByRole('button', { name: /1 tool call/ })).toBeInTheDocument();
    expect(screen.queryByText('2 tool calls')).toBeNull();
    const liveCard = document.querySelector<HTMLElement>('[data-slot="task-card"]')!;
    const liveHeader = liveCard.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    fireEvent.click(liveHeader);
    const liveTranscript = liveCard.querySelector<HTMLElement>('[data-slot="task-card-transcript"]');
    expect(liveTranscript).not.toBeNull();
    expect(liveTranscript).toHaveTextContent('Found a warm coat.');
    expect(liveTranscript).toHaveTextContent('query_wardrobe');
    expect(liveTranscript!.querySelector('[data-slot="reasoning-root"]')).not.toBeNull();
    expect(liveTranscript!.querySelector('[data-slot="anywear-image-item"][data-image-id="img-child"]')).not.toBeNull();
    const liveEntries = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    expect(liveEntries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    const liveUser = liveEntries.find((entry) => entry.message.role === 'user' && entry.message.id !== 'U1')!;
    expect(liveUser.parentId).toBe('U1');
    const liveAssistant = liveEntries.find((entry) => entry.message.role === 'assistant')!;
    expect(entryPath(liveEntries, liveAssistant.message.id)).toEqual(['U1', liveUser.message.id, liveAssistant.message.id]);
    expect(current.posts).toHaveLength(1);

    // Reload from the terminal tree node shape: the admitted Turn-2 user node
    // (U2) sits between the prior U1 and the stored delegated assistant node.
    cleanup();
    current.nodes = [
      userNode('U1', null, '1', DELEGATED_QUESTION),
      userNode('U2', 'U1', '2', LIVE_DELEGATED_TURN),
      delegatedReplyNode('U2', '3'),
    ];
    current.headId = 'A-delegated';
    // The reload has no active run; the next turn uses the default success reply.
    current.onPost = undefined;
    renderConversation();
    expect(await screen.findByText('Let me check your wardrobe.')).toBeInTheDocument();
    expect(screen.getByText(LIVE_DELEGATED_TURN)).toBeInTheDocument();
    expect(screen.getByText(DELEGATED_QUESTION)).toBeInTheDocument();
    expect(document.querySelector('[data-slot="task-card"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="anywear-image-item"][data-image-id="img-root"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="reasoning-root"]')).not.toBeNull();
    const reloadedCard = document.querySelector<HTMLElement>('[data-slot="task-card"]')!;
    fireEvent.click(reloadedCard.querySelector<HTMLButtonElement>('button[aria-expanded]')!);
    const reloadedTranscript = reloadedCard.querySelector<HTMLElement>('[data-slot="task-card-transcript"]');
    expect(reloadedTranscript).not.toBeNull();
    expect(reloadedTranscript).toHaveTextContent('Found a warm coat.');
    expect(reloadedTranscript).toHaveTextContent('query_wardrobe');
    expect(reloadedTranscript!.querySelector('[data-slot="anywear-image-item"][data-image-id="img-child"]')).not.toBeNull();
    const reloadedEntries = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    expect(reloadedEntries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(reloadedEntries, 'A-delegated')).toEqual(['U1', 'U2', 'A-delegated']);
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();

    // The next turn with the default success reply must keep the prior card,
    // root text, reasoning and root image on the same path.
    await sendTurn('What about shoes?');
    expect(await screen.findByText('Reply.')).toBeInTheDocument();
    expect(screen.getByText('Let me check your wardrobe.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="task-card"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="anywear-image-item"][data-image-id="img-root"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="reasoning-root"]')).not.toBeNull();
    const afterEntries = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    expect(afterEntries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(afterEntries, 'A-delegated')).toEqual(['U1', 'U2', 'A-delegated']);
    expect(current.posts).toHaveLength(2);
    expect(current.posts[1]!.body.messages).not.toHaveLength(0);
  });
});

describe('TREE-PAYLOAD-ORDER-01 gate 10 keeps task → text → image → trailing text order live and after reload', () => {
  it('renders the same root and child content order from the live delegated stream through reload and the next turn', async () => {
    const expectedRoot = [
      'reasoning',
      'tool:task',
      `text:${ORDER_TEXT_A}`,
      'data:agui-activity/anywear.image',
      `text:${ORDER_TEXT_B}`,
    ];
    const expectedChild = [
      'reasoning',
      'text:Found a warm coat.',
      'tool:query_wardrobe',
      'data:agui-activity/anywear.image',
      `text:${ORDER_CHILD_TRAILING}`,
    ];
    seedDelegatedImageUrls();
    current = world({ nodes: [userNode('U1', null, '1', DELEGATED_QUESTION)], headId: 'U1' });
    current.onPost = () => sse(orderedDelegatedLiveEvents());
    installFetch(current);
    renderConversation();
    expect(await screen.findByText(DELEGATED_QUESTION)).toBeInTheDocument();
    await sendTurn(LIVE_DELEGATED_TURN);
    await waitFor(() => expect(document.querySelector('[data-slot="task-card"]')).not.toBeNull());

    // Live: the final root text really is rendered after the root image, both
    // in the exported native message and in the document.
    const liveAssistant = lastStylistRuntime()!.thread.export().messages
      .find((entry) => entry.message.role === 'assistant')!;
    expect(partSequenceOf(liveAssistant.message.content)).toEqual(expectedRoot);
    const liveTask = (liveAssistant.message.content as unknown as Array<Record<string, unknown>>)
      .find((part) => part.type === 'tool-call' && part.toolName === 'task')!;
    const liveChild = (liveTask.messages as Array<Record<string, unknown>>)[0]!;
    expect(partSequenceOf(liveChild.content)).toEqual(expectedChild);
    const liveCard = document.querySelector<HTMLElement>('[data-slot="task-card"]')!;
    const liveTextA = screen.getByText(ORDER_TEXT_A);
    const liveImage = document.querySelector<HTMLElement>('[data-slot="anywear-image-item"][data-image-id="img-root"]')!;
    const liveTextB = screen.getByText(ORDER_TEXT_B);
    expect(precedesInDocument(liveCard, liveTextA)).toBe(true);
    expect(precedesInDocument(liveTextA, liveImage)).toBe(true);
    expect(precedesInDocument(liveImage, liveTextB)).toBe(true);
    // Child transcript order is text → image → trailing text.
    fireEvent.click(liveCard.querySelector<HTMLButtonElement>('button[aria-expanded]')!);
    const liveTranscript = liveCard.querySelector<HTMLElement>('[data-slot="task-card-transcript"]')!;
    expect(liveTranscript).not.toBeNull();
    expect(precedesInDocument(
      within(liveTranscript).getByText('Found a warm coat.'),
      liveTranscript.querySelector<HTMLElement>('[data-slot="anywear-image-item"][data-image-id="img-child"]')!,
    )).toBe(true);
    expect(precedesInDocument(
      liveTranscript.querySelector<HTMLElement>('[data-slot="anywear-image-item"][data-image-id="img-child"]')!,
      within(liveTranscript).getByText(ORDER_CHILD_TRAILING),
    )).toBe(true);
    expect(document.querySelector('[data-slot="reasoning-root"]')).not.toBeNull();

    // Reload from the terminal delegated tree node with the same interleaved
    // wire record order: content order must be identical to the live stream.
    cleanup();
    current.nodes = [
      userNode('U1', null, '1', DELEGATED_QUESTION),
      userNode('U2', 'U1', '2', LIVE_DELEGATED_TURN),
      orderedDelegatedReplyNode('U2', '3'),
    ];
    current.headId = 'A-ordered';
    current.onPost = undefined;
    renderConversation();
    expect(await screen.findByText(ORDER_TEXT_B)).toBeInTheDocument();
    const reloadedEntries = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    expect(reloadedEntries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(reloadedEntries, 'A-ordered')).toEqual(['U1', 'U2', 'A-ordered']);
    const reloadedAssistant = reloadedEntries.find((entry) => entry.message.id === 'A-ordered')!;
    expect(partSequenceOf(reloadedAssistant.message.content)).toEqual(expectedRoot);
    const reloadedTask = (reloadedAssistant.message.content as unknown as Array<Record<string, unknown>>)
      .find((part) => part.type === 'tool-call' && part.toolName === 'task')!;
    expect(partSequenceOf((reloadedTask.messages as Array<Record<string, unknown>>)[0]!.content)).toEqual(expectedChild);
    expect(reloadedTask).toHaveProperty('result');
    const reloadedCard = document.querySelector<HTMLElement>('[data-slot="task-card"]')!;
    const reloadedTextA = screen.getByText(ORDER_TEXT_A);
    const reloadedImage = document.querySelector<HTMLElement>('[data-slot="anywear-image-item"][data-image-id="img-root"]')!;
    const reloadedTextB = screen.getByText(ORDER_TEXT_B);
    expect(precedesInDocument(reloadedCard, reloadedTextA)).toBe(true);
    expect(precedesInDocument(reloadedTextA, reloadedImage)).toBe(true);
    expect(precedesInDocument(reloadedImage, reloadedTextB)).toBe(true);
    expect(document.querySelector('[data-slot="reasoning-root"]')).not.toBeNull();
    fireEvent.click(reloadedCard.querySelector<HTMLButtonElement>('button[aria-expanded]')!);
    const reloadedTranscript = reloadedCard.querySelector<HTMLElement>('[data-slot="task-card-transcript"]')!;
    expect(reloadedTranscript).not.toBeNull();
    expect(reloadedTranscript).toHaveTextContent('Found a warm coat.');
    expect(reloadedTranscript).toHaveTextContent(ORDER_CHILD_TRAILING);
    expect(reloadedTranscript.querySelector('[data-slot="anywear-image-item"][data-image-id="img-child"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();

    // The next turn must not disturb the reloaded content order.
    await sendTurn('What about shoes?');
    expect(await screen.findByText('Reply.')).toBeInTheDocument();
    const afterEntries = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    const afterAssistant = afterEntries.find((entry) => entry.message.id === 'A-ordered')!;
    expect(partSequenceOf(afterAssistant.message.content)).toEqual(expectedRoot);
    const afterCard = document.querySelector<HTMLElement>('[data-slot="task-card"]')!;
    const afterTextA = screen.getByText(ORDER_TEXT_A);
    const afterImage = document.querySelector<HTMLElement>('[data-slot="anywear-image-item"][data-image-id="img-root"]')!;
    const afterTextB = screen.getByText(ORDER_TEXT_B);
    expect(precedesInDocument(afterCard, afterTextA)).toBe(true);
    expect(precedesInDocument(afterTextA, afterImage)).toBe(true);
    expect(precedesInDocument(afterImage, afterTextB)).toBe(true);
    expect(entryPath(afterEntries, 'A-ordered')).toEqual(['U1', 'U2', 'A-ordered']);
  });
});

describe('NATIVE-STREAM-01 Stop on a delegated reply reloads its cancelled TaskCard branch', () => {
  it('cancels the active delegated run once and reloads its incomplete/cancelled node as a Cancelled TaskCard without a failed banner', async () => {
    current = world({
      nodes: [
        userNode('U1', null, '1', 'Earlier wardrobe question'),
        assistantNode('A1', 'U1', '2', 'Stored old wardrobe reply'),
      ],
      headId: 'A1',
    });
    const stream = manualStream();
    current.onPost = () => stream.response;
    installFetch(current);
    renderConversation();
    expect(await screen.findByText('Stored old wardrobe reply')).toBeInTheDocument();
    await sendTurn('Try a coat for me');
    await waitFor(() => expect(current.posts).toHaveLength(1));
    stream.send(event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }));
    stream.send(event(2, {
      type: 'TOOL_CALL_START', toolCallId: 'call-task', toolCallName: 'task',
      parentMessageId: 'A-cancelled',
    }));
    stream.send(event(3, { type: 'TOOL_CALL_ARGS', toolCallId: 'call-task', delta: '{"subagent_type":"wardrobe_scout"}' }));
    stream.send(event(4, { type: 'TOOL_CALL_END', toolCallId: 'call-task' }));
    stream.send(event(5, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'call-task',
    }));
    stream.send(event(6, { type: 'TEXT_MESSAGE_START', messageId: 'child-text', role: 'assistant', subagentRunId: 'child-1' }));
    stream.send(event(7, {
      type: 'TEXT_MESSAGE_CONTENT', messageId: 'child-text',
      delta: 'Looking for a warm coat…', subagentRunId: 'child-1',
    }));
    stream.send(event(8, { type: 'TEXT_MESSAGE_END', messageId: 'child-text', subagentRunId: 'child-1' }));
    await waitFor(() => expect(document.querySelector('[data-slot="task-card"]')).not.toBeNull());
    expect(document.querySelector('[data-slot="task-card"]')).toHaveAttribute('data-state', 'working');

    fireEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    await waitFor(() => expect(current.cancelCalls).toEqual([RUN]));
    expect(current.cancelCalls).toHaveLength(1);
    const liveEntries = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    const newUser = liveEntries.find((entry) => entry.message.role === 'user' && entry.message.id !== 'U1')!;
    expect(newUser.parentId).toBe('A1');

    // Reload the terminal cancelled node the Agent stored for the adopted wire
    // message: one incomplete/cancelled assistant node with the task call, its
    // child transcript and the parent-link metadata.
    cleanup();
    current.nodes = [
      userNode('U1', null, '1', 'Earlier wardrobe question'),
      assistantNode('A1', 'U1', '2', 'Stored old wardrobe reply'),
      userNode(newUser.message.id, 'A1', '3', 'Try a coat for me'),
      {
        nodeId: 'A-cancelled',
        parentId: newUser.message.id,
        ordinal: '4',
        kind: 'assistant',
        messages: [
          {
            id: 'A-cancelled', role: 'assistant', content: '',
            toolCalls: [{
              id: 'call-task', type: 'function',
              function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' },
            }],
            metadata: { custom: { agui: { subagentParentToolCallIds: { 'child-1': 'call-task' } } } },
          },
          {
            id: 'child-text', role: 'assistant', content: 'Looking for a warm coat…', subagentRunId: 'child-1',
          },
        ],
        status: { type: 'incomplete', reason: 'cancelled' },
      },
    ];
    current.headId = 'A-cancelled';
    current.onPost = undefined;
    renderConversation();
    expect(await screen.findByText('Stored old wardrobe reply')).toBeInTheDocument();
    const card = document.querySelector<HTMLElement>('[data-slot="task-card"]');
    expect(card).not.toBeNull();
    expect(card).toHaveAttribute('data-state', 'cancelled');
    expect(card).toHaveTextContent('Cancelled');
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    const entries = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    expect(entries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(entries, 'A-cancelled')).toEqual(['U1', 'A1', newUser.message.id, 'A-cancelled']);
    expect(entries.filter((entry) => entry.message.role === 'assistant')).toHaveLength(2);
    fireEvent.click(card!.querySelector<HTMLButtonElement>('button[aria-expanded]')!);
    const transcript = card!.querySelector<HTMLElement>('[data-slot="task-card-transcript"]');
    expect(transcript).not.toBeNull();
    expect(transcript).toHaveTextContent('Looking for a warm coat…');
    expect(current.cancelCalls).toHaveLength(1);

    // An ordinary turn after the cancelled branch stays linear and keeps the
    // old stored reply and the cancelled TaskCard branch intact.
    await sendTurn('What about shoes?');
    expect(await screen.findByText('Reply.')).toBeInTheDocument();
    expect(screen.getByText('Stored old wardrobe reply')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="task-card"]')).toHaveAttribute('data-state', 'cancelled');
    expect(screen.queryByText('The reply failed.')).toBeNull();
    const after = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    expect(after.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(entryPath(after, 'A-cancelled')).toEqual(['U1', 'A1', newUser.message.id, 'A-cancelled']);
    expect(current.posts).toHaveLength(2);
  });
});

describe('#529 selection revision through the native runtime', () => {
  it('revises the parked gate by reloading the same run and leaves only the revised gate answerable', async () => {
    const OPTION_OUTFIT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const OPTION_TOP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    vtoApi.outfits = [{
      id: OPTION_OUTFIT,
      userId: 'owner',
      name: 'Evening Look',
      createdAt: '2026-01-01T00:00:00.000Z',
      wearableItems: [{
        id: OPTION_TOP,
        name: 'Silk Top',
        category: 'Top',
        images: [{ imageId: 'img-silk', url: 'https://example.test/silk' }],
        archivedAt: null,
      }],
    }];
    vtoApi.wardrobe = [];
    vtoApi.archived = [];
    const oldGate = {
      ...GATE, message: 'Try on saved Outfit "Weekend Casual".',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const newGate = {
      ...GATE, id: 'approval-2', message: 'Try on saved Outfit "Evening Look".',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const originalEvents = parkedEvents(oldGate);
    // Wire seq 6 is the audit row appended after the park (not in the SSE
    // wire events); the revision appends STATE_SNAPSHOT + RUN_FINISHED at 7/8,
    // so the wire-only resume bound is 8.
    const revisedEvents = [
      ...originalEvents,
      event(7, { type: 'STATE_SNAPSHOT', snapshot: { phase: 'waiting_approval' } }),
      event(8, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
        outcome: { type: 'interrupt', interrupts: [newGate] },
      }),
    ];
    let revised = false;
    let revisedStream: ManualStream | null = null;
    current = world({
      nodes: [userNode('U1', null, '1', 'Show me a try-on')],
      headId: 'U1',
      resume: { run_id: RUN, status: 'waiting_approval', last_event_seq: 5 },
      capabilities: { ...CAPABILITIES, try_on_selection: { version: 1, min_client_version: 24 } },
    });
    current.onEvents = (runId, afterSeq, init) => {
      const accept = new Headers(init.headers).get('accept') ?? '';
      if (accept.includes('application/json')) {
        return json({
          run_id: runId, status: 'waiting_approval', terminal: false,
          last_seq: revised ? 8 : 5, events: [],
        });
      }
      if (revised) {
        if (revisedStream === null) throw new Error('the revised stream is not open');
        return revisedStream.response;
      }
      const after = afterSeq === null ? 0 : Number(afterSeq);
      return sse(originalEvents.filter((payload) => {
        const seq = ((payload.metadata as { anywear?: { seq?: number } } | undefined)?.anywear?.seq) ?? 0;
        return seq > after;
      }));
    };
    current.onSelection = () => {
      revised = true;
      revisedStream = manualStream();
      for (const payload of revisedEvents) revisedStream.send(payload);
      revisedStream.comment();
      current.resume = { run_id: RUN, status: 'waiting_approval', last_event_seq: 8 };
      return json({
        approval_id: newGate.id,
        tool_call_id: 'call-1',
        summary: {
          kind: 'outfit',
          outfit_name: 'Evening Look',
          outfit_display_name: 'Evening Look',
          items: [{
            id: OPTION_TOP, name: 'Silk Top', display_name: 'Silk Top',
            category: 'Top', archived: false, has_image: true,
          }],
          item_count: 1,
          reuse: 'saved_outfit',
          credit_cost: 'one daily AI credit',
          message: 'Try on saved Outfit "Evening Look".',
        },
        credit_cost: 'one daily AI credit',
        expires_at: newGate.expiresAt,
        last_seq: 8,
      });
    };
    installFetch(current);
    renderConversation();
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change selection' })).toBeInTheDocument();
    const beforeEntries = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    const beforeAssistant = beforeEntries.filter((entry) => entry.message.role === 'assistant');
    expect(beforeAssistant).toHaveLength(1);
    expect(current.treeCalls).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Change selection' }));
    expect(await screen.findByRole('group', { name: 'Change try-on selection' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Evening Look/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Update selection' }));
    await waitFor(() => expect(current.selectionCalls).toHaveLength(1));
    expect(current.selectionCalls[0]).toEqual({
      runId: RUN,
      approvalId: oldGate.id,
      body: { mode: 'outfit', outfit_id: OPTION_OUTFIT },
    });

    // The successful revision reloads the same run's tree (no POST /chat, no
    // new user node); replay ends with only the revised current gate.
    await waitFor(() => expect(current.treeCalls.length).toBeGreaterThan(1));
    await waitFor(() => expect(
      lastStylistRuntime()!.unstable_getPendingInterrupts().map((interrupt) => interrupt.id),
    ).toEqual([newGate.id]));
    expect(revisedStream).not.toBeNull();
    expect(revisedStream!.closed).toBe(false);
    expect(revisedStream!.cancelled).toBe(true);
    expect(current.posts).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
    const afterEntries = lastStylistRuntime()!.thread.export().messages as unknown as RepoEntryShape[];
    expect(afterEntries.filter((entry) => entry.parentId === null).map((entry) => entry.message.id)).toEqual(['U1']);
    expect(afterEntries.filter((entry) => entry.message.role === 'user')).toHaveLength(1);
    expect(afterEntries.filter((entry) => entry.message.role === 'assistant')).toHaveLength(1);

    // Only the revised gate answers; the superseded approval id is gone.
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(current.posts).toHaveLength(1));
    const allowBody = current.posts[0]!.body as { resume?: unknown; forwardedProps?: Record<string, unknown> };
    expect(allowBody.resume).toEqual([{
      interruptId: newGate.id, status: 'resolved', payload: { approved: true },
    }]);
    expect(allowBody.forwardedProps).not.toHaveProperty('turnId');
    expect(await screen.findByText('Reply.')).toBeInTheDocument();
  });
});

describe('NATIVE-RESUME-01 parked approval on an open SSE tail with the wire-only resume bound', () => {
  it('renders the gate from the on-bound terminal without waiting for the stream to close, then resumes once', async () => {
    const gate = { ...GATE, expiresAt: new Date(Date.now() + 60_000).toISOString() };
    const stream = manualStream();
    for (const payload of parkedEvents(gate)) stream.send(payload);
    stream.comment();
    current = world({
      nodes: [userNode('U1', null, '1', 'Show me a try-on')],
      headId: 'U1',
      // The wire-only bound is the interrupting terminal's seq (5); a trailing
      // unfenced audit row (seq 6) is not in the SSE wire events.
      resume: { run_id: RUN, status: 'waiting_approval', last_event_seq: 5 },
    });
    current.onEvents = (runId, afterSeq, init) => {
      const accept = new Headers(init.headers).get('accept') ?? '';
      if (accept.includes('application/json')) {
        return json({
          run_id: runId, status: 'waiting_approval', terminal: false,
          last_seq: 5, events: [],
        });
      }
      void afterSeq;
      return stream.response;
    };
    current.onPost = () => sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#2` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'A2', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'A2', delta: 'Approved reply' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'A2' }),
      event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#2`, outcome: { type: 'success' } }),
    ]);
    installFetch(current);
    renderConversation();
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    // The server never closed this tail: only a keepalive comment followed the
    // terminal at the wire-only bound.
    expect(stream.closed).toBe(false);
    expect(current.posts).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(current.posts).toHaveLength(1));
    const body = current.posts[0]!.body as {
      resume?: unknown;
      forwardedProps?: Record<string, unknown>;
      messages?: Array<{ role?: string }>;
    };
    expect(body.resume).toEqual([{
      interruptId: 'approval-1', status: 'resolved', payload: { approved: true },
    }]);
    expect(body.forwardedProps).not.toHaveProperty('turnId');
    expect(body.messages?.filter((message) => message.role === 'user')).toHaveLength(1);
    expect(await screen.findByText('Approved reply')).toBeInTheDocument();
    expect(current.posts).toHaveLength(1);
    expect(stream.closed).toBe(false);
  });
});
