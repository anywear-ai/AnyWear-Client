// @vitest-environment jsdom
//
// #559 §6.1: the submitted VTO card projects the Service-owned outcome in the
// same immutable card. Only the existing owner-scoped generation GET is read;
// no action transition, Allow/Service POST or new assistant message occurs.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  useExternalStoreRuntime,
  type ExternalStoreAdapter,
} from '@assistant-ui/react';

vi.mock('../../api/endpoints/vto/vto', () => ({
  getVtoGenerationsGenerationId: vi.fn(),
  postVtoGenerations: vi.fn(),
}));
vi.mock('@/api/endpoints/outfits/outfits', () => ({
  useGetOutfits: () => ({ data: { outfits: [] }, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('@/api/endpoints/wardrobe/wardrobe', () => ({
  useGetWardrobe: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));

import { getVtoGenerationsGenerationId } from '../../api/endpoints/vto/vto';
import type { VtoStatusResponse } from '../../api/model';
import StylistActionCard from './StylistActionCard';
import { ChatImageServiceContext } from './chat-image-context';
import { SessionAssistantMessage, SessionThread } from './SessionThread';
import StylistTaskGroup from './StylistTaskCard';
import { StylistActionContext, type StylistActionContextValue } from './stylist-action-context';
import { StylistRunTruthContext } from './stylist-run-activity-context';
import type { AgentActionsClient, AllowActionResult } from '../../lib/chat/actions-api';
import type { AllowServiceExecutor, AllowServiceOutcome } from '../../lib/chat/service-allow';
import type { ChatActionPreview, ChatActionState, ChatMessageView } from '../../lib/chat/chat-session-api';
import { toBranchableItems } from '../../lib/chat/messages';
import { resetVtoOutcomeStoreForTests } from '../../lib/chat/vto-outcome-store';
import { resetChatPreviewImageCacheLifecycleForTests } from '../../lib/chat/preview-image-url-cache';

const THREAD = '11111111-1111-4111-8111-111111111111';
const ASSISTANT = '22222222-2222-4222-8222-222222222222';
const ACTION = '55555555-5555-4555-8555-555555555555';
const EFFECT = '77777777-7777-4777-8777-777777777777';
const IMAGE = 'image-result-1';
const SIGNED_URL = 'https://signed.example.test/vto-result?token=fresh-secret';
const PREVIEW: ChatActionPreview = {
  items: [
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
  ],
};
const COST = { credits: 1, label: 'one daily AI credit' };
const FROZEN = {
  method: 'POST' as const,
  path: '/vto/generations' as const,
  idempotency_key: 'ordinary-service-key',
  body: { outfit_id: '66666666-6666-4666-8666-666666666666' },
};
const read = vi.mocked(getVtoGenerationsGenerationId);

function status(
  value: VtoStatusResponse['status'],
  version: number,
  extra: Partial<VtoStatusResponse> = {},
): VtoStatusResponse {
  return {
    generation_id: EFFECT,
    status: value,
    state_version: version,
    imageId: null,
    url: null,
    urls: null,
    error_message: null,
    created_at: '2026-12-26T15:00:00.000Z',
    prompt_used: null,
    rating: null,
    ...extra,
  };
}

function allowed(): AllowActionResult {
  return {
    action_id: ACTION,
    conversation_id: THREAD,
    state: 'allow_intent',
    view_checkpoint_id: 'cp-12',
    service_request: FROZEN,
    disclosed_cost: COST,
  };
}

function transition(state: ChatActionState) {
  return { action_id: ACTION, conversation_id: THREAD, state, view_checkpoint_id: 'cp-13' };
}

function setup(overrides: {
  state?: ChatActionState;
  kind?: string;
  effectId?: string | null;
  legacy?: boolean;
  actionable?: ReadonlySet<string>;
  preview?: ChatActionPreview | null;
} = {}) {
  const actions = {
    allow: vi.fn(),
    deny: vi.fn(),
    reportUnknown: vi.fn(),
    recordSubmitted: vi.fn(),
  };
  const serviceAllow = { execute: vi.fn() };
  const refreshHistory = vi.fn();
  const context: StylistActionContextValue = {
    conversationId: THREAD,
    actions: actions as unknown as AgentActionsClient,
    serviceAllow: serviceAllow as unknown as AllowServiceExecutor,
    refreshHistory,
    actionableMessageIds: overrides.actionable ?? new Set([ASSISTANT]),
  };
  const previewResolver = vi.fn(async (imageIds: readonly string[]) => new Map(
    imageIds.map((imageId) => [imageId, {
      status: 'ok' as const,
      url: `https://signed.test/preview/${imageId}`,
      rendition: 'thumb' as const,
    }]),
  ));
  render(
    <ChatImageServiceContext.Provider value={{ resolveUrls: vi.fn(), resolvePreviewUrls: previewResolver }}>
      <StylistActionContext.Provider value={context}>
        <StylistActionCard
          actionId={ACTION}
          kind={overrides.kind ?? 'vto.start'}
          state={overrides.state ?? 'submitted'}
          summary="Try on Weekend Casual."
          disclosedCost={COST}
          sourceMessageId={ASSISTANT}
          legacy={overrides.legacy ?? false}
          effectId={overrides.effectId === undefined ? EFFECT : overrides.effectId}
          preview={overrides.preview ?? null}
        />
      </StylistActionContext.Provider>
    </ChatImageServiceContext.Provider>,
  );
  return { actions, serviceAllow, refreshHistory, previewResolver };
}

function outcome() {
  return document.querySelector('[data-slot="stylist-vto-outcome"]');
}

function card() {
  return document.querySelector('[data-slot="stylist-action-card"]');
}

beforeEach(() => {
  resetVtoOutcomeStoreForTests();
  resetChatPreviewImageCacheLifecycleForTests();
  read.mockReset();
});

afterEach(() => {
  cleanup();
  resetVtoOutcomeStoreForTests();
  resetChatPreviewImageCacheLifecycleForTests();
  vi.clearAllMocks();
});

describe('#559 §6.1 submitted VTO outcome in the same card', () => {
  it('shows the loading copy before the first Service read settles, still submitted and without failure', async () => {
    read.mockReturnValue(new Promise(() => undefined));
    setup();
    expect(await screen.findByText('Checking the try-on status…')).toBeInTheDocument();
    expect(outcome()?.getAttribute('data-phase')).toBe('loading');
    expect(card()?.getAttribute('data-action-state')).toBe('submitted');
    expect(screen.queryByText(/could not be completed|refund/i)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('Complete without a signed URL says the image is temporarily unavailable instead of declaring failure', async () => {
    read.mockResolvedValue(status('Complete', 2, { imageId: IMAGE, url: null, urls: null }));
    setup();
    expect(await screen.findByText(/The try-on is complete, but its image is unavailable right now/)).toBeInTheDocument();
    expect(outcome()?.getAttribute('data-phase')).toBe('complete');
    expect(card()?.getAttribute('data-action-state')).toBe('submitted');
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(/could not be completed|refund/i)).toBeNull();
  });

  it('Complete renders the fresh signed image and stable image id inside the card, with no action control and no mutation', async () => {
    read.mockResolvedValue(status('Complete', 2, { imageId: IMAGE, url: SIGNED_URL }));
    const { actions, serviceAllow } = setup();
    const image = await screen.findByRole('img', { name: 'Virtual try-on result' });

    expect(image).toHaveAttribute('src', SIGNED_URL);
    expect(image).toHaveAttribute('data-image-id', IMAGE);
    expect(image.closest('[data-slot="stylist-action-card"]')).toBe(card());
    expect(card()?.getAttribute('data-action-state')).toBe('submitted');
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[0]).toBe(EFFECT);
    expect(screen.queryByRole('button', { name: /Allow|Deny|Retry|Record/ })).toBeNull();
    expect(actions.allow).not.toHaveBeenCalled();
    expect(actions.deny).not.toHaveBeenCalled();
    expect(actions.recordSubmitted).not.toHaveBeenCalled();
    expect(serviceAllow.execute).not.toHaveBeenCalled();
  });

  it('Pending and Processing show in-progress in the same card without declaring failure or refund', async () => {
    read.mockResolvedValue(status('Pending', 1));
    setup();
    expect(await screen.findByText('Waiting for AnyWear to start your try-on…')).toBeInTheDocument();
    expect(outcome()?.getAttribute('data-phase')).toBe('pending');
    expect(card()?.getAttribute('data-action-state')).toBe('submitted');
    expect(screen.queryByText(/could not be completed|refund/i)).toBeNull();
    cleanup();
    resetVtoOutcomeStoreForTests();
    read.mockReset();

    read.mockResolvedValue(status('Processing', 2));
    setup();
    expect(await screen.findByText('AnyWear is creating your try-on image…')).toBeInTheDocument();
    expect(outcome()?.getAttribute('data-phase')).toBe('processing');
    expect(card()?.getAttribute('data-action-state')).toBe('submitted');
    expect(screen.queryByText(/could not be completed|refund/i)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('Failed shows bounded safe copy, never the raw Service error_message and never a refund claim', async () => {
    read.mockResolvedValue(status('Failed', 4, { error_message: 'RAW-PROVIDER-PRIVATE-DETAIL' }));
    setup();
    expect(await screen.findByText('The try-on could not be completed.')).toBeInTheDocument();
    expect(outcome()?.getAttribute('data-phase')).toBe('failed');
    expect(card()?.getAttribute('data-action-state')).toBe('submitted');
    expect(document.body.textContent).not.toContain('RAW-PROVIDER-PRIVATE-DETAIL');
    expect(document.body.textContent).not.toMatch(/refund/i);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a 5xx keeps the card submitted and shows temporary-unavailable, never Failed', async () => {
    read.mockRejectedValue(Object.assign(new Error('unavailable'), { response: { status: 503 } }));
    setup();
    expect(await screen.findByText(/temporarily unavailable/)).toBeInTheDocument();
    expect(outcome()?.getAttribute('data-phase')).toBe('unavailable');
    expect(card()?.getAttribute('data-action-state')).toBe('submitted');
    expect(document.body.textContent).not.toMatch(/could not be completed|refund/i);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a 404 shows no longer available without calling it Failed or re-posting Allow', async () => {
    read.mockRejectedValue(Object.assign(new Error('missing'), { response: { status: 404 } }));
    const { actions, serviceAllow } = setup();
    expect(await screen.findByText('This try-on result is no longer available.')).toBeInTheDocument();
    expect(outcome()?.getAttribute('data-phase')).toBe('not_found');
    expect(card()?.getAttribute('data-action-state')).toBe('submitted');
    expect(document.body.textContent).not.toMatch(/could not be completed|refund/i);
    expect(screen.queryByRole('button')).toBeNull();
    expect(actions.allow).not.toHaveBeenCalled();
    expect(serviceAllow.execute).not.toHaveBeenCalled();
  });

  it('a historical-branch submitted card still reads the current Service outcome read-only and stays non-actionable', async () => {
    read.mockResolvedValue(status('Complete', 3, { imageId: IMAGE, url: SIGNED_URL }));
    const { actions, serviceAllow } = setup({ actionable: new Set(['different-message']) });
    const image = await screen.findByRole('img', { name: 'Virtual try-on result' });
    expect(image).toBeInTheDocument();
    expect(card()?.getAttribute('data-action-state')).toBe('submitted');
    expect(screen.queryByRole('button')).toBeNull();
    expect(actions.allow).not.toHaveBeenCalled();
    expect(actions.deny).not.toHaveBeenCalled();
    expect(serviceAllow.execute).not.toHaveBeenCalled();
  });

  it('an accepted local Service 202 generation id also starts the projection after /submitted succeeds', async () => {
    read.mockResolvedValue(status('Complete', 1, { imageId: IMAGE, url: SIGNED_URL }));
    const { actions, serviceAllow } = setup({ state: 'open', effectId: null });
    actions.allow.mockResolvedValue(allowed());
    serviceAllow.execute.mockResolvedValue({ kind: 'accepted', effectId: EFFECT } satisfies AllowServiceOutcome);
    actions.recordSubmitted.mockResolvedValue({ ...transition('submitted'), effect_id: EFFECT });

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('img', { name: 'Virtual try-on result' })).toBeInTheDocument();
    expect(card()?.getAttribute('data-action-state')).toBe('submitted');
    expect(actions.recordSubmitted).toHaveBeenCalledWith(THREAD, ACTION, EFFECT);
    expect(read).toHaveBeenCalledWith(EFFECT, undefined, expect.any(AbortSignal));
    expect(serviceAllow.execute).toHaveBeenCalledTimes(1);
    expect(actions.allow).toHaveBeenCalledTimes(1);
  });

  it('a submitted wardrobe card is accepted-only: Check Wardrobe link, no polling and no outcome projection', async () => {
    const { actions, serviceAllow } = setup({ kind: 'wardrobe.add_item', effectId: null });
    expect(await screen.findByRole('link', { name: 'Check Wardrobe' })).toHaveAttribute('href', '/wardrobe');
    expect(outcome()).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
    expect(actions.allow).not.toHaveBeenCalled();
    expect(serviceAllow.execute).not.toHaveBeenCalled();
  });

  it('an unresolved allow_intent with no accepted reference keeps its 7-day warning and same-key retry', async () => {
    setup({ state: 'allow_intent', effectId: null });
    expect(screen.getByRole('button', { name: 'Retry the same request' })).toBeInTheDocument();
    expect(document.querySelector('[data-slot="stylist-action-idempotency-warning"]')?.textContent)
      .toContain('7-day');
    expect(outcome()).toBeNull();
    expect(read).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(read).not.toHaveBeenCalled();
  });

  it('the Agent effect_id prop is not used to read a wardrobe effect, and a non-UUID value never becomes a GET', async () => {
    setup({ kind: 'wardrobe.add_item', effectId: EFFECT });
    expect(outcome()).toBeNull();
    expect(read).not.toHaveBeenCalled();
    cleanup();
    resetVtoOutcomeStoreForTests();
    read.mockReset();

    setup({ effectId: 'not-a-uuid' });
    expect(outcome()).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(read).not.toHaveBeenCalled();
  });

  it('renders the outcome inside the existing card without adding another assistant message or any mutation', async () => {
    read.mockResolvedValue(status('Complete', 2, { imageId: IMAGE, url: SIGNED_URL }));
    const user: ChatMessageView = {
      message_id: THREAD,
      parent_id: null,
      role: 'user',
      status: 'complete',
      parts: [{ type: 'text', text: 'Try on this outfit.' }],
      version: 1,
      reply_id: null,
      created_at: '2026-12-26T14:59:00.000Z',
      terminal_at: null,
      error_code: null,
    };
    const assistant: ChatMessageView = {
      message_id: ASSISTANT,
      parent_id: THREAD,
      role: 'assistant',
      status: 'complete',
      parts: [
        { type: 'text', text: 'This proposal is ready for you.' },
        {
          type: 'action',
          action_id: ACTION,
          kind: 'vto.start',
          state: 'submitted',
          disclosed_cost: COST,
          summary: 'Try on Weekend Casual.',
          legacy: false,
          effect_id: EFFECT,
        },
      ],
      version: 2,
      reply_id: ASSISTANT,
      created_at: '2026-12-26T15:00:00.000Z',
      terminal_at: '2026-12-26T15:00:01.000Z',
      error_code: null,
    };
    const actions = { allow: vi.fn(), deny: vi.fn(), reportUnknown: vi.fn(), recordSubmitted: vi.fn() };
    const serviceAllow = { execute: vi.fn() };
    const context: StylistActionContextValue = {
      conversationId: THREAD,
      actions: actions as unknown as AgentActionsClient,
      serviceAllow: serviceAllow as unknown as AllowServiceExecutor,
      refreshHistory: vi.fn(),
      actionableMessageIds: new Set([ASSISTANT]),
    };
    function Harness() {
      const items = toBranchableItems([user, assistant]);
      const adapter: ExternalStoreAdapter = {
        messageRepository: ExportedMessageRepository.fromBranchableArray(items, { headId: ASSISTANT }),
        onNew: async () => undefined,
        isRunning: false,
      };
      const runtime = useExternalStoreRuntime(adapter);
      return (
        <AssistantRuntimeProvider runtime={runtime}>
          <StylistRunTruthContext.Provider value="live">
            <StylistActionContext.Provider value={context}>
              <SessionThread
                autoFocus={false}
                components={{ AssistantMessage: SessionAssistantMessage, TaskGroup: StylistTaskGroup }}
              />
            </StylistActionContext.Provider>
          </StylistRunTruthContext.Provider>
        </AssistantRuntimeProvider>
      );
    }
    render(<Harness />);
    const image = await screen.findByRole('img', { name: 'Virtual try-on result' });
    expect(image.closest('[data-slot="stylist-action-card"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-message-id]')).toHaveLength(2);
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"]')).toHaveLength(1);
    expect(screen.getByText('This proposal is ready for you.')).toBeInTheDocument();
    expect(card()?.getAttribute('data-action-state')).toBe('submitted');
    expect(screen.queryByRole('button', { name: /Allow|Deny|Retry|Record/ })).toBeNull();
    expect(actions.allow).not.toHaveBeenCalled();
    expect(actions.deny).not.toHaveBeenCalled();
    expect(actions.recordSubmitted).not.toHaveBeenCalled();
    expect(serviceAllow.execute).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('shows the frozen #563 preview above cost/state/Allow on a new open VTO card and never on absent, legacy or wardrobe cards', async () => {
    const open = setup({ state: 'open', effectId: null, preview: PREVIEW });
    const preview = document.querySelector('[data-slot="stylist-proposed-garments"]');
    const cost = document.querySelector('[data-slot="stylist-action-cost"]');
    const allow = screen.getByRole('button', { name: 'Allow' });
    expect(preview).not.toBeNull();
    expect(cost).not.toBeNull();
    expect(preview!.compareDocumentPosition(cost!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(preview!.compareDocumentPosition(allow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('Proposed garments')).toBeVisible();
    expect(screen.getByText('Navy jacket')).toBeVisible();
    await waitFor(() => expect(open.previewResolver).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: /cancel|selection/i })).toBeNull();
    cleanup();
    resetVtoOutcomeStoreForTests();
    resetChatPreviewImageCacheLifecycleForTests();

    setup({ state: 'open', effectId: null });
    expect(document.querySelector('[data-slot="stylist-proposed-garments"]')).toBeNull();
    cleanup();
    resetVtoOutcomeStoreForTests();
    setup({ state: 'submitted', effectId: null, kind: 'wardrobe.add_item', preview: PREVIEW });
    expect(document.querySelector('[data-slot="stylist-proposed-garments"]')).toBeNull();
    cleanup();
    resetVtoOutcomeStoreForTests();
    setup({ state: 'declined', effectId: null, legacy: true, preview: PREVIEW });
    expect(document.querySelector('[data-slot="stylist-proposed-garments"]')).toBeNull();
  });

  it('keeps #563 originals expanded until the Complete result <img> actually loads, then defaults collapsed and re-expands from cache', async () => {
    read.mockResolvedValue(status('Complete', 2, { imageId: IMAGE, url: SIGNED_URL }));
    const { previewResolver } = setup({ preview: PREVIEW });
    const resultImage = await screen.findByRole('img', { name: 'Virtual try-on result' });
    expect(screen.getByText('Navy jacket')).toBeVisible();
    expect(screen.queryByRole('button', { name: /proposed garments/i })).toBeNull();
    // The originals are visibly expanded while the result image has not loaded:
    // they resolve immediately even though the Service outcome is Complete.
    await waitFor(() => expect(previewResolver).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('img', { name: 'Proposed garment 1 of 2: Navy jacket' })).toBeVisible();
    fireEvent.load(resultImage);
    expect(await screen.findByRole('button', { name: 'Show proposed garments (2)' })).toBeVisible();
    expect(document.querySelector('[data-slot="stylist-proposed-garments-region"]')).toHaveAttribute('hidden');
    // Collapse decided: no new preview signing occurs while hidden.
    expect(previewResolver).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show proposed garments (2)' }));
    expect(await screen.findByRole('img', { name: 'Proposed garment 1 of 2: Navy jacket' })).toBeVisible();
    expect(previewResolver).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Hide proposed garments (2)' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('uses the cached complete/naturalWidth path on mount and URL change for result collapse', async () => {
    const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
    const naturalWidth = vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(120);
    read.mockResolvedValue(status('Complete', 2, { imageId: IMAGE, url: SIGNED_URL }));
    setup({ preview: PREVIEW });
    expect(await screen.findByRole('button', { name: 'Show proposed garments (2)' })).toBeVisible();
    expect(document.querySelector('[data-slot="stylist-proposed-garments-region"]')).toHaveAttribute('hidden');
    complete.mockRestore();
    naturalWidth.mockRestore();
  });

  it('restores originals on a result image load error with the existing safe Complete wording and collapses again after fresh success', async () => {
    read.mockResolvedValue(status('Complete', 2, { imageId: IMAGE, url: SIGNED_URL }));
    setup({ preview: PREVIEW });
    const resultImage = await screen.findByRole('img', { name: 'Virtual try-on result' });
    fireEvent.load(resultImage);
    fireEvent.click(await screen.findByRole('button', { name: 'Show proposed garments (2)' }));
    expect(await screen.findByRole('img', { name: 'Proposed garment 1 of 2: Navy jacket' })).toBeVisible();
    fireEvent.error(resultImage);
    expect(await screen.findByText(/The try-on is complete, but its image is unavailable right now/)).toBeVisible();
    expect(screen.getByRole('img', { name: 'Proposed garment 1 of 2: Navy jacket' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /proposed garments/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/could not be completed|refund/i);
    const freshUrl = 'https://signed.example.test/vto-result?token=renewed';
    read.mockResolvedValue(status('Complete', 2, { imageId: IMAGE, url: freshUrl }));
    fireEvent.focus(window);
    const fresh = await waitFor(() => {
      const image = screen.getByRole('img', { name: 'Virtual try-on result' });
      expect(image).toHaveAttribute('src', freshUrl);
      return image;
    });
    fireEvent.load(fresh);
    expect(await screen.findByRole('button', { name: 'Show proposed garments (2)' })).toBeVisible();
    expect(document.querySelector('[data-slot="stylist-proposed-garments-region"]')).toHaveAttribute('hidden');
  });

  it('announces exactly once when a live Allow first outcome is already Complete with a loaded result image', async () => {
    read.mockResolvedValue(status('Complete', 2, { imageId: IMAGE, url: SIGNED_URL }));
    const { actions, serviceAllow } = setup({ state: 'open', effectId: null, preview: PREVIEW });
    actions.allow.mockResolvedValue(allowed());
    serviceAllow.execute.mockResolvedValue({ kind: 'accepted', effectId: EFFECT } satisfies AllowServiceOutcome);
    actions.recordSubmitted.mockResolvedValue({ ...transition('submitted'), effect_id: EFFECT });

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    const resultImage = await screen.findByRole('img', { name: 'Virtual try-on result' });
    expect(screen.queryByText(/Try-on result loaded/)).toBeNull();
    fireEvent.load(resultImage);
    expect(await screen.findByRole('button', { name: 'Show proposed garments (2)' })).toBeVisible();
    expect(screen.getAllByText('Try-on result loaded. Proposed garments collapsed.')).toHaveLength(1);
    expect(document.querySelectorAll('[data-slot="stylist-proposed-garments-status"]')).toHaveLength(1);
  });
});
