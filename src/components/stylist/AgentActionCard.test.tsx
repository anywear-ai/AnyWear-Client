// @vitest-environment jsdom
import { StrictMode, useCallback, useMemo, useState } from 'react';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import AgentActionCard from './AgentActionCard';
import { StylistActionContext, type StylistActionContextValue } from './agent-action-context';
import { ActionEffectsClient, type WardrobeAddView } from '../../lib/chat/action-effects-api';
import { deriveActionConfirmationKey } from '../../lib/chat/action-confirmation';
import {
  ChatMessagesClient,
  type ChatActionPart,
  type ChatActionStatePart,
  type ChatMessageView,
} from '../../lib/chat/chat-session-api';

const THREAD = '11111111-1111-4111-8111-111111111111';
const ASSISTANT = '22222222-2222-4222-8222-222222222222';
const ACTION = '33333333-3333-4333-8333-333333333333';
const OUTFIT = '44444444-4444-4444-8444-444444444444';
const GENERATION = '55555555-5555-4555-8555-555555555555';
const WARDROBE_THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WARDROBE_ASSISTANT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const WARDROBE_ACTION = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SOURCE = '66666666-6666-4666-8666-666666666666';
const ADD = '77777777-7777-4777-8777-777777777777';
const ITEM = '88888888-8888-4888-8888-888888888888';

const VTO_KEY = 'chat-action:v1:7675680511a0f44ae02a5af895565d32e933be324c2b5b2f56f03c97529b63cb';
const WARDROBE_KEY = 'chat-action:v1:7d2a3d66376c2b0d315fe0083f094cd848becfebd372df9d37eca92a49054780';

function vtoAction(overrides: Record<string, unknown> = {}): ChatActionPart {
  return {
    type: 'action',
    version: 1,
    action_id: ACTION,
    kind: 'vto.start',
    request: { outfit_id: OUTFIT },
    selection: { mode: 'outfit', outfit_id: OUTFIT, outfit_name: 'Weekend Casual' },
    credit_cost: 1,
    created_at: '2000-01-01T00:00:00.000Z',
    ...overrides,
  } as ChatActionPart;
}

function wardrobeAction(): ChatActionPart {
  return {
    type: 'action',
    version: 1,
    action_id: WARDROBE_ACTION,
    kind: 'wardrobe.add_item',
    request: { source_image_id: SOURCE },
    selection: { source_image_id: SOURCE, content_type: 'image/jpeg', byte_size: 12_288 },
    credit_cost: 0,
    created_at: '2000-01-01T00:00:00.000Z',
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function partFromBody(action: ChatActionPart, body: Record<string, unknown>): ChatActionStatePart {
  return body.state === 'declined'
    ? { type: 'action_state', version: 1, action_id: action.action_id, state: 'declined', effect_id: null }
    : {
        type: 'action_state',
        version: 1,
        action_id: action.action_id,
        state: 'submitted',
        effect_id: body.effect_id as string,
      };
}

function savedMessage(action: ChatActionPart, assistantId: string, state: ChatActionStatePart): ChatMessageView {
  return {
    message_id: assistantId,
    parent_id: null,
    role: 'assistant',
    status: 'complete',
    parts: [action, state],
    version: state.state === 'submitted' ? 3 : 2,
    created_at: '2026-12-22T11:00:00.000Z',
    terminal_at: '2026-12-22T11:00:01.000Z',
    error_code: null,
  };
}

interface HarnessProps {
  readonly action: ChatActionPart;
  readonly threadId?: string;
  readonly assistantId?: string;
  readonly initialActionState?: ChatActionStatePart | null;
  readonly isCurrent?: boolean;
  readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  readonly refreshHistory?: () => Promise<void>;
  readonly selectionEnabled?: boolean;
}

function Harness({
  action,
  threadId = THREAD,
  assistantId = ASSISTANT,
  initialActionState = null,
  isCurrent = true,
  fetchImpl,
  refreshHistory = async () => undefined,
  selectionEnabled = true,
}: HarnessProps) {
  const [actionState, setActionState] = useState<ChatActionStatePart | null>(initialActionState);
  const clients = useMemo(() => {
    const config = {
      baseUrl: 'http://service.test',
      clientVersion: 27,
      getAuthToken: async () => 'owner-token',
      fetch: fetchImpl,
    };
    return {
      effects: new ActionEffectsClient(config),
      messages: new ChatMessagesClient(config),
    };
  }, [fetchImpl]);
  const saveActionState = useCallback(async (
    assistantMessageId: string,
    input: Parameters<StylistActionContextValue['saveActionState']>[1],
  ): Promise<ChatMessageView> => {
    const view = await clients.messages.postActionState(threadId, assistantMessageId, input);
    const saved = view.parts.find((part): part is ChatActionStatePart => (
      part.type === 'action_state' && part.action_id === action.action_id
    ));
    setActionState(saved ?? null);
    return view;
  }, [action.action_id, clients.messages, threadId]);
  const context = useMemo<StylistActionContextValue>(() => ({
    effects: clients.effects,
    selectionEnabled,
    saveActionState,
    refreshHistory,
    sendSelectionChoice: async () => undefined,
  }), [clients.effects, refreshHistory, saveActionState, selectionEnabled]);
  return (
    <StylistActionContext.Provider value={context}>
      <AgentActionCard
        conversationId={threadId}
        assistantMessageId={assistantId}
        action={action}
        actionState={actionState}
        isCurrent={isCurrent}
      />
    </StylistActionContext.Provider>
  );
}

function card(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[data-slot="stylist-service-action"]');
  if (element === null) throw new Error('the Agent action card is not rendered');
  return element;
}

function vtoStatusResponse(status: 'Pending' | 'Processing' | 'Complete' | 'Failed', errorMessage: string | null = null): Response {
  return json({
    generation_id: GENERATION,
    status,
    state_version: 1,
    imageId: status === 'Complete' ? ITEM : null,
    url: null,
    urls: null,
    error_message: errorMessage,
    created_at: '2026-12-22T11:00:00.000Z',
    rating: null,
  });
}

function defaultHandler(
  action: ChatActionPart,
  assistantId: string,
): Mock<(input: string, init: RequestInit) => Promise<Response>> {
  return vi.fn(async (input: string, init: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const method = init.method ?? 'GET';
    if (url.pathname === '/vto/generations' && method === 'POST') {
      return json({ generation_id: GENERATION, outfit_id: OUTFIT }, 202);
    }
    if (url.pathname === `/vto/generations/${GENERATION}` && method === 'GET') {
      return vtoStatusResponse('Pending');
    }
    if (url.pathname === '/wardrobe/upload' && method === 'POST') {
      return json({ add_id: ADD, state: 'pending', item_id: null, error_code: null }, 202);
    }
    if (url.pathname === `/wardrobe/adds/${ADD}` && method === 'GET') {
      return json({ add_id: ADD, state: 'pending', item_id: null, error_code: null });
    }
    if (url.pathname.endsWith('/action-state') && method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return json(savedMessage(action, assistantId, partFromBody(action, body)));
    }
    return json({ error: 'not_found' }, 404);
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Agent-owned action card: frozen open state', () => {
  it('renders the frozen Agent selection and cost with the stable E2E seam and no expiry/age disabling', async () => {
    const fetchImpl = defaultHandler(vtoAction(), ASSISTANT);
    render(<Harness action={vtoAction()} fetchImpl={fetchImpl} />);
    const allow = await screen.findByRole('button', { name: 'Allow' });
    expect(allow).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Change selection' })).toBeInTheDocument();
    expect(screen.getByText('Try-on · Weekend Casual')).toBeInTheDocument();
    expect(screen.getByText('1 daily AI credit')).toBeInTheDocument();
    expect(card()).toHaveAttribute('data-slot', 'stylist-service-action');
    expect(card()).toHaveAttribute('data-action-id', ACTION);
    expect(card()).toHaveAttribute('data-action-status', 'open');
    expect(card()).toHaveAttribute('data-current', 'true');
    expect(card()).toHaveAttribute('data-action-current', 'true');
    expect(card()).not.toHaveAttribute('data-approval-id');
    expect(document.body.textContent).not.toMatch(/expired|expiry|expires_at|countdown/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps an older open card visible and usable while only the newest open card is current', async () => {
    const fetchImpl = defaultHandler(vtoAction(), ASSISTANT);
    render(<Harness action={vtoAction()} fetchImpl={fetchImpl} isCurrent={false} />);
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(card()).toHaveAttribute('data-current', 'false');
    expect(card()).toHaveAttribute('data-action-current', 'false');
    expect(screen.queryByText('Current')).toBeNull();
  });
});

describe('Agent-owned action card: Deny is chat-local only', () => {
  it('persists declined with null effect_id through the Agent action-state route and makes no Service call', async () => {
    const calls: Array<{ path: string; method: string; body: unknown; key: string | null }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      calls.push({
        path,
        method: init.method ?? 'GET',
        body: init.body === undefined ? null : JSON.parse(String(init.body)),
        key: new Headers(init.headers).get('Idempotency-Key'),
      });
      if (init.method === 'POST' && path.endsWith('/action-state')) {
        return json(savedMessage(vtoAction(), ASSISTANT, {
          type: 'action_state', version: 1, action_id: ACTION, state: 'declined', effect_id: null,
        }));
      }
      return json({ error: 'no_service_call_allowed' }, 500);
    });
    render(<Harness action={vtoAction()} fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    expect(await screen.findByText('You denied this proposal.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(card()).toHaveAttribute('data-action-status', 'declined');
    expect(calls).toEqual([{
      path: `/chat/threads/${THREAD}/messages/${ASSISTANT}/action-state`,
      method: 'POST',
      body: { action_id: ACTION, state: 'declined', effect_id: null },
      key: null,
    }]);
    expect(calls.some((call) => call.path.startsWith('/vto') || call.path.startsWith('/wardrobe') || call.path.includes('/chat/actions'))).toBe(false);
  });

  it('keeps the card open with an error on action_state 404 and does not invent a local decision', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain('/action-state');
      return json({ error: 'not_found' }, 404);
    });
    render(<Harness action={vtoAction()} fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t save your decision. Try again.');
    expect(card()).toHaveAttribute('data-action-status', 'open');
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('locks a conflicting card after refreshHistory so no later decision or Service call can slip through', async () => {
    const refreshHistory = vi.fn(async () => undefined);
    const fetchImpl = vi.fn(async () => json({ error: 'action_state_conflict' }, 409));
    render(<Harness action={vtoAction()} fetchImpl={fetchImpl} refreshHistory={refreshHistory} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('changed on another device');
    expect(refreshHistory).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(card()).toHaveAttribute('data-action-status', 'open');
  });
});

describe('Agent-owned action card: Allow calls the existing Service endpoints', () => {
  it('VTO Allow posts the immutable request with the stable key, then persists submitted effect_id=generation_id', async () => {
    const calls: Array<{ path: string; method: string; body: unknown; key: string | null; version: string | null }> = [];
    const fetchImpl = defaultHandler(vtoAction(), ASSISTANT);
    const original = fetchImpl.getMockImplementation()!;
    fetchImpl.mockImplementation(async (url, init) => {
      calls.push({
        path: new URL(url).pathname,
        method: init.method ?? 'GET',
        body: init.body === undefined ? null : JSON.parse(String(init.body)),
        key: new Headers(init.headers).get('Idempotency-Key'),
        version: new Headers(init.headers).get('X-AnyWear-Client-Version'),
      });
      return original(url, init);
    });
    render(<Harness action={vtoAction()} fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(document.querySelector('[data-effect-state="pending"]')).not.toBeNull());
    expect(card()).toHaveAttribute('data-action-status', 'submitted');
    const allowCall = calls.find((call) => call.path === '/vto/generations');
    expect(allowCall).toEqual({
      path: '/vto/generations',
      method: 'POST',
      body: { outfit_id: OUTFIT },
      key: VTO_KEY,
      version: '27',
    });
    expect(VTO_KEY).toBe(await deriveActionConfirmationKey({
      conversationId: THREAD,
      assistantMessageId: ASSISTANT,
      actionId: ACTION,
      kind: 'vto.start',
    }));
    const stateCall = calls.find((call) => call.path.endsWith('/action-state'));
    expect(stateCall).toEqual({
      path: `/chat/threads/${THREAD}/messages/${ASSISTANT}/action-state`,
      method: 'POST',
      body: { action_id: ACTION, state: 'submitted', effect_id: GENERATION },
      key: null,
      version: '27',
    });
    expect(calls.some((call) => call.path.includes('/chat/actions'))).toBe(false);
    expect(calls.filter((call) => call.path.endsWith('/action-state'))).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('wardrobe Allow posts only source_image_id with the stable key, then persists submitted effect_id=add_id', async () => {
    const calls: Array<{ path: string; method: string; body: unknown; key: string | null }> = [];
    const fetchImpl = defaultHandler(wardrobeAction(), WARDROBE_ASSISTANT);
    const original = fetchImpl.getMockImplementation()!;
    fetchImpl.mockImplementation(async (url, init) => {
      calls.push({
        path: new URL(url).pathname,
        method: init.method ?? 'GET',
        body: init.body === undefined ? null : JSON.parse(String(init.body)),
        key: new Headers(init.headers).get('Idempotency-Key'),
      });
      return original(url, init);
    });
    render(<Harness
      action={wardrobeAction()}
      threadId={WARDROBE_THREAD}
      assistantId={WARDROBE_ASSISTANT}
      fetchImpl={fetchImpl}
    />);
    expect(await screen.findByText('No credit cost')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(document.querySelector('[data-effect-state="pending"]')).not.toBeNull());
    expect(calls.find((call) => call.path === '/wardrobe/upload')).toEqual({
      path: '/wardrobe/upload',
      method: 'POST',
      body: { source_image_id: SOURCE },
      key: WARDROBE_KEY,
    });
    expect(calls.find((call) => call.path.endsWith('/action-state'))).toMatchObject({
      path: `/chat/threads/${WARDROBE_THREAD}/messages/${WARDROBE_ASSISTANT}/action-state`,
      method: 'POST',
      body: { action_id: WARDROBE_ACTION, state: 'submitted', effect_id: ADD },
    });
    expect(calls.some((call) => call.path.startsWith('/vto'))).toBe(false);
    expect(WARDROBE_KEY).toBe(await deriveActionConfirmationKey({
      conversationId: WARDROBE_THREAD,
      assistantMessageId: WARDROBE_ASSISTANT,
      actionId: WARDROBE_ACTION,
      kind: 'wardrobe.add_item',
    }));
  });

  it('keeps the card open, shows a normal validation error, and writes no local state', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      calls.push(`${init.method} ${path}`);
      if (path === '/vto/generations') {
        return json({ error: 'validation_error', message: 'Outfit has no available wearable items' }, 422);
      }
      return json({ error: 'unexpected' }, 500);
    });
    render(<Harness action={vtoAction()} fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Outfit has no available wearable items');
    expect(card()).toHaveAttribute('data-action-status', 'open');
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();
    expect(calls).toEqual(['POST /vto/generations']);
  });

  it('retries the same stable key after a lost Service response and persists only when the real 202 is recovered', async () => {
    let accepted = false;
    let vtoPosts = 0;
    const vtoKeys: Array<string | null> = [];
    const vtoBodies: unknown[] = [];
    const stateBodies: unknown[] = [];
    let holdNextStatus = true;
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === '/vto/generations' && init.method === 'POST') {
        vtoPosts += 1;
        vtoKeys.push(new Headers(init.headers).get('Idempotency-Key'));
        vtoBodies.push(JSON.parse(String(init.body)));
        accepted = true;
        if (vtoPosts === 1) throw new TypeError('network connection lost after acceptance');
        return json({ generation_id: GENERATION, outfit_id: OUTFIT }, 202);
      }
      if (path.endsWith('/action-state') && init.method === 'POST') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        stateBodies.push(body);
        return json(savedMessage(vtoAction(), ASSISTANT, partFromBody(vtoAction(), body)));
      }
      if (path === `/vto/generations/${GENERATION}` && init.method === 'GET' && holdNextStatus) {
        holdNextStatus = false;
        return vtoStatusResponse('Pending');
      }
      return json({ error: 'not_found' }, 404);
    });
    render(<Harness action={vtoAction()} fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t confirm whether the request was accepted');
    expect(accepted).toBe(true);
    expect(stateBodies).toHaveLength(0);
    expect(card()).toHaveAttribute('data-action-status', 'open');
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(document.querySelector('[data-effect-state="pending"]')).not.toBeNull());
    expect(vtoPosts).toBe(2);
    expect(vtoKeys).toEqual([VTO_KEY, VTO_KEY]);
    expect(vtoBodies).toEqual([{ outfit_id: OUTFIT }, { outfit_id: OUTFIT }]);
    expect(stateBodies).toEqual([{ action_id: ACTION, state: 'submitted', effect_id: GENERATION }]);
  });

  it('leaves the card open when Service accepted but the local state write failed; a same-key retry recovers the effect then persists', async () => {
    const vtoKeys: Array<string | null> = [];
    const vtoBodies: unknown[] = [];
    let vtoPosts = 0;
    let statePosts = 0;
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === '/vto/generations' && init.method === 'POST') {
        vtoPosts += 1;
        vtoKeys.push(new Headers(init.headers).get('Idempotency-Key'));
        vtoBodies.push(JSON.parse(String(init.body)));
        return json({ generation_id: GENERATION, outfit_id: OUTFIT }, 202);
      }
      if (path.endsWith('/action-state') && init.method === 'POST') {
        statePosts += 1;
        if (statePosts === 1) return json({ error: 'internal' }, 503);
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return json(savedMessage(vtoAction(), ASSISTANT, partFromBody(vtoAction(), body)));
      }
      if (path === `/vto/generations/${GENERATION}`) return vtoStatusResponse('Processing');
      return json({ error: 'not_found' }, 404);
    });
    render(<Harness action={vtoAction()} fetchImpl={fetchImpl} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The request was accepted, but we couldn’t save this card’s status');
    expect(vtoPosts).toBe(1);
    expect(statePosts).toBe(1);
    expect(card()).toHaveAttribute('data-action-status', 'open');
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(document.querySelector('[data-effect-state="processing"]')).not.toBeNull());
    expect(vtoPosts).toBe(2);
    expect(statePosts).toBe(2);
    expect(vtoKeys).toEqual([VTO_KEY, VTO_KEY]);
    expect(vtoBodies).toEqual([{ outfit_id: OUTFIT }, { outfit_id: OUTFIT }]);
  });
});

describe('Agent-owned action card: per-card Allow/Deny serialization', () => {
  it('disables both decisions during the Allow call and the local state write; Deny never persists while Allow is in flight', async () => {
    let resolveVto!: (response: Response) => void;
    let resolveState!: (response: Response) => void;
    const vtoGate = new Promise<Response>((resolve) => { resolveVto = resolve; });
    const stateGate = new Promise<Response>((resolve) => { resolveState = resolve; });
    let vtoPosts = 0;
    let statePosts = 0;
    const stateBodies: unknown[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === '/vto/generations') {
        vtoPosts += 1;
        return vtoGate;
      }
      if (path.endsWith('/action-state')) {
        statePosts += 1;
        stateBodies.push(JSON.parse(String(init.body)));
        return stateGate;
      }
      if (path === `/vto/generations/${GENERATION}`) return vtoStatusResponse('Pending');
      return json({ error: 'not_found' }, 404);
    });
    render(<Harness action={vtoAction()} fetchImpl={fetchImpl} />);
    const allow = await screen.findByRole('button', { name: 'Allow' });
    const deny = screen.getByRole('button', { name: 'Deny' });
    // Two native clicks in the same batch must still dispatch one Allow only.
    allow.click();
    allow.click();
    await waitFor(() => expect(vtoPosts).toBe(1));
    expect(allow).toBeDisabled();
    expect(deny).toBeDisabled();
    fireEvent.click(deny);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(statePosts).toBe(0);

    resolveVto(json({ generation_id: GENERATION, outfit_id: OUTFIT }, 202));
    await waitFor(() => expect(statePosts).toBe(1));
    expect(statePosts).toBe(1);
    expect(allow).toBeDisabled();
    expect(deny).toBeDisabled();
    fireEvent.click(deny);
    fireEvent.click(allow);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(statePosts).toBe(1);
    expect(vtoPosts).toBe(1);

    const body = stateBodies[0] as Record<string, unknown>;
    resolveState(json(savedMessage(vtoAction(), ASSISTANT, partFromBody(vtoAction(), body))));
    await waitFor(() => expect(document.querySelector('[data-effect-state="pending"]')).not.toBeNull());
    expect(stateBodies).toEqual([{ action_id: ACTION, state: 'submitted', effect_id: GENERATION }]);
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('disables both decisions during Deny and never sends Allow after the declined state is persisted', async () => {
    let resolveState!: (response: Response) => void;
    const stateGate = new Promise<Response>((resolve) => { resolveState = resolve; });
    let stateBody: Record<string, unknown> | null = null;
    let servicePosts = 0;
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/action-state')) {
        stateBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return stateGate;
      }
      if (path === '/vto/generations') servicePosts += 1;
      return json({ error: 'unexpected' }, 500);
    });
    render(<Harness action={vtoAction()} fetchImpl={fetchImpl} />);
    const deny = await screen.findByRole('button', { name: 'Deny' });
    const allow = screen.getByRole('button', { name: 'Allow' });
    fireEvent.click(deny);
    await waitFor(() => expect(stateBody).not.toBeNull());
    expect(allow).toBeDisabled();
    expect(deny).toBeDisabled();
    fireEvent.click(allow);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(servicePosts).toBe(0);
    expect(stateBody).toEqual({ action_id: ACTION, state: 'declined', effect_id: null });

    resolveState(json(savedMessage(vtoAction(), ASSISTANT, {
      type: 'action_state', version: 1, action_id: ACTION, state: 'declined', effect_id: null,
    })));
    expect(await screen.findByText('You denied this proposal.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(servicePosts).toBe(0);
  });
});

describe('Agent-owned action card: submitted effect status, cancel and terminal conflict', () => {
  it('still reads submitted status after the React StrictMode effect replay', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (new URL(url).pathname === `/wardrobe/adds/${ADD}`) {
        return json({ add_id: ADD, state: 'processing', item_id: null, error_code: null });
      }
      return json({ error: 'not_found' }, 404);
    });
    render(
      <StrictMode>
        <Harness
          action={wardrobeAction()}
          threadId={WARDROBE_THREAD}
          assistantId={WARDROBE_ASSISTANT}
          fetchImpl={fetchImpl}
          initialActionState={{
            type: 'action_state', version: 1, action_id: WARDROBE_ACTION, state: 'submitted', effect_id: ADD,
          }}
        />
      </StrictMode>,
    );
    await waitFor(() => expect(document.querySelector('[data-effect-state="processing"]')).not.toBeNull());
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it.each([
    ['pending', 'Pending', { add_id: ADD, state: 'pending', item_id: null, error_code: null }],
    ['processing', 'Processing', { add_id: ADD, state: 'processing', item_id: null, error_code: null }],
    ['succeeded', 'Succeeded', { add_id: ADD, state: 'succeeded', item_id: ITEM, error_code: null }],
    ['failed', 'Failed', { add_id: ADD, state: 'failed', item_id: null, error_code: 'provider_failed' }],
    ['cancelled', 'Cancelled', { add_id: ADD, state: 'cancelled', item_id: null, error_code: 'cancelled_by_owner' }],
  ] as const)('shows submitted effect state %s and offers Cancel only while pending/processing', async (state, label, view) => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (new URL(url).pathname === `/wardrobe/adds/${ADD}`) return json(view);
      return json({ error: 'not_found' }, 404);
    });
    render(
      <Harness
        action={wardrobeAction()}
        threadId={WARDROBE_THREAD}
        assistantId={WARDROBE_ASSISTANT}
        fetchImpl={fetchImpl}
        initialActionState={{
          type: 'action_state', version: 1, action_id: WARDROBE_ACTION, state: 'submitted', effect_id: ADD,
        }}
      />,
    );
    await waitFor(() => expect(document.querySelector('[data-effect-state]')).toHaveAttribute('data-effect-state', state));
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(card()).toHaveAttribute('data-action-status', 'submitted');
    const cancel = screen.queryByRole('button', { name: 'Cancel' });
    if (state === 'pending' || state === 'processing') expect(cancel).toBeEnabled();
    else expect(cancel).toBeNull();
    expect(JSON.stringify(view)).not.toMatch(/expires_at|expiresAt|expired/);
  });

  it('polls a pending effect through processing to succeeded without inferring expiry', async () => {
    const sequence: WardrobeAddView[] = [
      { add_id: ADD, state: 'pending', item_id: null, error_code: null },
      { add_id: ADD, state: 'processing', item_id: null, error_code: null },
      { add_id: ADD, state: 'succeeded', item_id: ITEM, error_code: null },
    ];
    let reads = 0;
    const fetchImpl = vi.fn(async (url: string) => {
      if (new URL(url).pathname === `/wardrobe/adds/${ADD}`) {
        const view = sequence[Math.min(reads, sequence.length - 1)]!;
        reads += 1;
        return json(view);
      }
      return json({ error: 'not_found' }, 404);
    });
    render(
      <Harness
        action={wardrobeAction()}
        threadId={WARDROBE_THREAD}
        assistantId={WARDROBE_ASSISTANT}
        fetchImpl={fetchImpl}
        initialActionState={{
          type: 'action_state', version: 1, action_id: WARDROBE_ACTION, state: 'submitted', effect_id: ADD,
        }}
      />,
    );
    await waitFor(() => expect(document.querySelector('[data-effect-state="pending"]')).not.toBeNull());
    await waitFor(() => expect(document.querySelector('[data-effect-state="processing"]')).not.toBeNull(), { timeout: 3_000 });
    await waitFor(() => expect(document.querySelector('[data-effect-state="succeeded"]')).not.toBeNull(), { timeout: 3_000 });
    expect(await screen.findByText('Added to your wardrobe.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(reads).toBeGreaterThanOrEqual(3);
  });

  it('cancels an accepted pending VTO effect, shows the refund, and never overwrites local action_state=submitted', async () => {
    const calls: Array<{ path: string; method: string; body: unknown }> = [];
    let status: 'Pending' | 'Failed' = 'Pending';
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      const method = init.method ?? 'GET';
      calls.push({ path, method, body: init.body === undefined ? null : JSON.parse(String(init.body)) });
      if (path === `/vto/generations/${GENERATION}`) {
        return status === 'Pending'
          ? vtoStatusResponse('Pending')
          : vtoStatusResponse('Failed', 'Cancelled by owner');
      }
      if (path === `/vto/generations/${GENERATION}/cancel` && method === 'POST') {
        status = 'Failed';
        return json({
          generation_id: GENERATION,
          status: 'Failed',
          error_code: 'cancelled_by_owner',
          credit_refunded: true,
        });
      }
      return json({ error: 'not_found' }, 404);
    });
    render(
      <Harness
        action={vtoAction()}
        fetchImpl={fetchImpl}
        initialActionState={{
          type: 'action_state', version: 1, action_id: ACTION, state: 'submitted', effect_id: GENERATION,
        }}
      />,
    );
    const cancel = await screen.findByRole('button', { name: 'Cancel' });
    expect(document.querySelector('[data-effect-state="pending"]')).not.toBeNull();
    fireEvent.click(cancel);
    expect(await screen.findByText('Cancelled. 1 credit was refunded.')).toBeInTheDocument();
    expect(document.querySelector('[data-effect-state="cancelled"]')).not.toBeNull();
    expect(card()).toHaveAttribute('data-action-status', 'submitted');
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(calls.filter((call) => call.path.endsWith('/action-state'))).toHaveLength(0);
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    expect(calls.find((call) => call.path.endsWith('/cancel'))).toEqual({
      path: `/vto/generations/${GENERATION}/cancel`,
      method: 'POST',
      body: null,
    });
  });

  it('shows terminal success already won by 409 effect_terminal with no undo and no local state rewrite', async () => {
    let reads = 0;
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      calls.push(`${init.method ?? 'GET'} ${path}`);
      if (path === `/vto/generations/${GENERATION}`) {
        reads += 1;
        return reads === 1 ? vtoStatusResponse('Pending') : vtoStatusResponse('Complete');
      }
      if (path === `/vto/generations/${GENERATION}/cancel`) {
        return json({ error: 'effect_terminal', status: 'Complete' }, 409);
      }
      return json({ error: 'not_found' }, 404);
    });
    render(
      <Harness
        action={vtoAction()}
        fetchImpl={fetchImpl}
        initialActionState={{
          type: 'action_state', version: 1, action_id: ACTION, state: 'submitted', effect_id: GENERATION,
        }}
      />,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('This effect already completed and can’t be cancelled.')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('[data-effect-state="succeeded"]')).not.toBeNull());
    expect(screen.getByText('Your try-on image is ready.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(card()).toHaveAttribute('data-action-status', 'submitted');
    expect(document.querySelector('[data-effect-state="cancelled"]')).toBeNull();
    expect(calls.some((call) => call.includes('/action-state') || call.startsWith('DELETE'))).toBe(false);
  });
});
