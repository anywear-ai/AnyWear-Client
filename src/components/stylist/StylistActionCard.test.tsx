// @vitest-environment jsdom
//
// #559 immutable action card: Agent-owned transitions, direct Service Allow
// with the frozen body/ordinary key, honest unknown state, explicit-only retry
// and the 7-day warning. No post-Allow cancel control exists.

import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const selectionApi = vi.hoisted(() => {
  const outfitId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const first = '11111111-1111-4111-8111-111111111111';
  const second = '22222222-2222-4222-8222-222222222222';
  const ok = <T,>(data: T) => ({ data, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() });
  return {
    outfitId,
    outfits: ok({
      outfits: [{
        id: outfitId,
        userId: 'owner',
        name: 'Weekend Casual',
        createdAt: '2026-01-01T00:00:00.000Z',
        wearableItems: [
          {
            id: first,
            name: 'White Shirt',
            category: 'Top',
            images: [{ imageId: 'img-a', url: 'https://example.test/image' }],
            archivedAt: null,
          },
          {
            id: second,
            name: 'Blue Jeans',
            category: 'Bottom',
            images: [{ imageId: 'img-b', url: 'https://example.test/image' }],
            archivedAt: null,
          },
        ],
      }],
    }),
    active: ok([]),
    archived: ok([]),
  };
});
vi.mock('@/api/endpoints/outfits/outfits', () => ({ useGetOutfits: () => selectionApi.outfits }));
vi.mock('@/api/endpoints/wardrobe/wardrobe', () => ({
  useGetWardrobe: (params?: { archive_status?: string }) => (
    params?.archive_status === 'archived' ? selectionApi.archived : selectionApi.active
  ),
}));

import StylistActionCard from './StylistActionCard';
import { StylistActionContext, type StylistActionContextValue } from './stylist-action-context';
import { ActionApiError, type AgentActionsClient, type AllowActionResult } from '../../lib/chat/actions-api';
import type { AllowServiceExecutor, AllowServiceOutcome } from '../../lib/chat/service-allow';
import type { ChatActionState } from '../../lib/chat/chat-session-api';

const THREAD = '11111111-1111-4111-8111-111111111111';
const ASSISTANT = '22222222-2222-4222-8222-222222222222';
const ACTION = '55555555-5555-4555-8555-555555555555';
const FROZEN = {
  method: 'POST' as const,
  path: '/vto/generations' as const,
  idempotency_key: 'ordinary-service-key',
  body: { outfit_id: '66666666-6666-4666-8666-666666666666' },
};
const COST = { credits: 1, label: 'one daily AI credit' };

function allowed(state: AllowActionResult['state'] = 'allow_intent', request = FROZEN): AllowActionResult {
  return {
    action_id: ACTION,
    conversation_id: THREAD,
    state,
    view_checkpoint_id: 'cp-12',
    service_request: request,
    disclosed_cost: COST,
  };
}

function transition(state: ChatActionState) {
  return { action_id: ACTION, conversation_id: THREAD, state, view_checkpoint_id: 'cp-13' };
}

function setup(overrides: {
  state?: ChatActionState;
  actionable?: ReadonlySet<string>;
  legacy?: boolean;
  kind?: string;
  effectId?: string | null;
  selectionEnabled?: boolean;
  sendSelectionChoice?: (selection: unknown, parentMessageId: string) => Promise<void>;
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
    selectionEnabled: overrides.selectionEnabled ?? true,
    sendSelectionChoice: overrides.sendSelectionChoice ?? (async () => undefined),
    actionableMessageIds: overrides.actionable ?? new Set([ASSISTANT]),
  };
  const rendered = render(
    <StylistActionContext.Provider value={context}>
      <StylistActionCard
        actionId={ACTION}
        kind={overrides.kind ?? 'vto.start'}
        state={overrides.state ?? 'open'}
        summary="Try on Weekend Casual."
        disclosedCost={COST}
        sourceMessageId={ASSISTANT}
        legacy={overrides.legacy ?? false}
        effectId={overrides.effectId ?? null}
      />
    </StylistActionContext.Provider>,
  );
  return { rendered, actions, serviceAllow, refreshHistory };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('#559 immutable action card', () => {
  it('open shows the server disclosure, the explicit 7-day warning, Allow/Deny and Change selection — never a cancel control', () => {
    setup();
    expect(screen.getByText('Try on Weekend Casual.')).toBeInTheDocument();
    expect(screen.getByText('one daily AI credit')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change selection' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cancel/i })).toBeNull();
    const warning = document.querySelector('[data-slot="stylist-action-idempotency-warning"]');
    expect(warning?.textContent).toContain('7-day');
    expect(warning?.textContent).toContain('charged again');
    expect(document.querySelector('[data-slot="stylist-action-stop-note"]')?.textContent)
      .toContain('Stopping the chat reply does not cancel');
  });

  it('Change selection opens the inline chooser and submits the typed outfit through sendSelectionChoice', async () => {
    const sendSelectionChoice = vi.fn(async () => undefined);
    const { refreshHistory } = setup({ sendSelectionChoice });
    fireEvent.click(screen.getByRole('button', { name: 'Change selection' }));
    expect(await screen.findByRole('group', { name: 'Change try-on selection' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change selection' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('tab', { name: 'Saved Outfits' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(await screen.findByRole('radio', { name: 'Weekend Casual, 2 garments' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update selection' }));
    await waitFor(() => expect(sendSelectionChoice).toHaveBeenCalledWith(
      { mode: 'outfit', outfit_id: selectionApi.outfitId },
      ASSISTANT,
    ));
    expect(refreshHistory).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Change try-on selection' })).toBeNull());
  });

  it('Change selection locks card and picker controls while sending and keeps a refusal in the picker', async () => {
    let rejectSelection: ((error: unknown) => void) | undefined;
    const sendSelectionChoice = vi.fn(() => new Promise<void>((_, reject) => {
      rejectSelection = reject;
    }));
    setup({ sendSelectionChoice });
    fireEvent.click(screen.getByRole('button', { name: 'Change selection' }));
    await screen.findByRole('group', { name: 'Change try-on selection' });
    fireEvent.click(await screen.findByRole('radio', { name: 'Weekend Casual, 2 garments' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update selection' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Updating…' })).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();

    rejectSelection?.(new Error('refused'));
    await waitFor(() => expect(screen.getByText('That selection could not be sent. Try again.')).toBeInTheDocument());
    expect(screen.getByRole('group', { name: 'Change try-on selection' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update selection' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
  });

  it.each(['allow', 'deny'] as const)(
    'locks an open selection picker while %s is in flight and never starts a selection send',
    async (decision) => {
      let resolveAction: ((value: unknown) => void) | undefined;
      const pending = new Promise((resolve) => { resolveAction = resolve; });
      const sendSelectionChoice = vi.fn(async () => undefined);
      const { actions, serviceAllow, refreshHistory } = setup({ sendSelectionChoice });
      if (decision === 'allow') {
        actions.allow.mockReturnValue(pending);
        serviceAllow.execute.mockResolvedValue({ kind: 'accepted', effectId: 'generation-busy' });
        actions.recordSubmitted.mockResolvedValue({ ...transition('submitted'), effect_id: 'generation-busy' });
      } else {
        actions.deny.mockReturnValue(pending);
      }
      fireEvent.click(screen.getByRole('button', { name: 'Change selection' }));
      await screen.findByRole('group', { name: 'Change try-on selection' });
      fireEvent.click(await screen.findByRole('radio', { name: 'Weekend Casual, 2 garments' }));
      fireEvent.click(screen.getByRole('button', { name: decision === 'allow' ? 'Allow' : 'Deny' }));
      const busyName = decision === 'allow' ? 'Allowing…' : 'Denying…';
      await waitFor(() => expect(screen.getByRole('button', { name: busyName })).toBeDisabled());
      expect(screen.getByRole('button', { name: 'Change selection' })).toBeDisabled();
      const lockedSubmit = screen.getByRole('button', { name: 'Updating…' });
      expect(lockedSubmit).toBeDisabled();
      fireEvent.click(lockedSubmit);
      expect(sendSelectionChoice).not.toHaveBeenCalled();

      resolveAction?.(decision === 'allow' ? allowed() : transition('declined'));
      await waitFor(() => expect(screen.queryByRole('group', { name: 'Change try-on selection' })).toBeNull());
      if (decision === 'allow') {
        await waitFor(() => expect(refreshHistory).toHaveBeenCalled());
        expect(screen.getByText(/generation-busy/)).toBeInTheDocument();
      } else {
        expect(screen.getByText('You declined this request. Nothing was sent.')).toBeInTheDocument();
      }
      expect(sendSelectionChoice).not.toHaveBeenCalled();
    },
  );

  it('offers Change selection only for an actionable open non-legacy VTO card when selection is enabled', () => {
    setup({ selectionEnabled: false });
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
    cleanup();
    setup({ kind: 'wardrobe.add_item' });
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
    cleanup();
    setup({ state: 'allow_intent' });
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
    cleanup();
    setup({ actionable: new Set(['other-message']) });
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
    cleanup();
    setup({ legacy: true });
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
  });

  it('Allow records allow_intent first, calls Service directly with the frozen request, then records the submitted effect id', async () => {
    const { actions, serviceAllow, refreshHistory } = setup();
    actions.allow.mockResolvedValue(allowed());
    serviceAllow.execute.mockResolvedValue({ kind: 'accepted', effectId: 'generation-9' } satisfies AllowServiceOutcome);
    actions.recordSubmitted.mockResolvedValue({ ...transition('submitted'), effect_id: 'generation-9' });

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));

    await waitFor(() => expect(screen.getByText(/generation-9/)).toBeInTheDocument());
    expect(actions.allow).toHaveBeenCalledWith(THREAD, ACTION);
    expect(serviceAllow.execute).toHaveBeenCalledTimes(1);
    expect(serviceAllow.execute).toHaveBeenCalledWith(FROZEN);
    expect(actions.recordSubmitted).toHaveBeenCalledWith(THREAD, ACTION, 'generation-9');
    expect(refreshHistory).toHaveBeenCalled();
    const card = document.querySelector('[data-slot="stylist-action-card"]');
    expect(card?.getAttribute('data-action-state')).toBe('submitted');
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /cancel/i })).toBeNull();
    expect(screen.getByText(/Stopping the chat reply does not cancel/)).toBeInTheDocument();
  });

  it('Deny calls only the Agent deny transition and sends nothing to Service', async () => {
    const { actions, serviceAllow } = setup();
    actions.deny.mockResolvedValue(transition('declined'));
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(screen.getByText('You declined this request. Nothing was sent.')).toBeInTheDocument());
    expect(actions.deny).toHaveBeenCalledWith(THREAD, ACTION);
    expect(actions.allow).not.toHaveBeenCalled();
    expect(serviceAllow.execute).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('a lost/conflict Service outcome stays unresolved, records unknown and offers only an explicit identical retry', async () => {
    const { actions, serviceAllow, refreshHistory } = setup();
    actions.allow.mockResolvedValueOnce(allowed());
    serviceAllow.execute.mockResolvedValueOnce({ kind: 'unresolved', reason: 'service_conflict', status: 409 } satisfies AllowServiceOutcome);
    actions.reportUnknown.mockResolvedValueOnce(transition('unknown'));

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Retry the same request/ })).toBeInTheDocument());
    expect(actions.reportUnknown).toHaveBeenCalledWith(THREAD, ACTION, 'service_conflict');
    expect(serviceAllow.execute).toHaveBeenCalledTimes(1);
    const card = document.querySelector('[data-slot="stylist-action-card"]');
    expect(card?.getAttribute('data-action-state')).toBe('unknown');
    expect(document.querySelector('[data-slot="stylist-action-idempotency-warning"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="stylist-action-error"]')?.textContent).toMatch(/conflict/i);

    // No reload/rerender auto-resends: only the explicit retry click does.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(serviceAllow.execute).toHaveBeenCalledTimes(1);
    expect(actions.allow).toHaveBeenCalledTimes(1);

    // The retry asks the Agent for the same frozen request and resends it identically.
    actions.allow.mockResolvedValueOnce(allowed('unknown'));
    serviceAllow.execute.mockResolvedValueOnce({ kind: 'accepted', effectId: 'generation-9' } satisfies AllowServiceOutcome);
    actions.recordSubmitted.mockResolvedValueOnce({ ...transition('submitted'), effect_id: 'generation-9' });
    fireEvent.click(screen.getByRole('button', { name: /Retry the same request/ }));
    await waitFor(() => expect(screen.getByText(/generation-9/)).toBeInTheDocument());
    expect(actions.allow).toHaveBeenCalledTimes(2);
    expect(serviceAllow.execute).toHaveBeenCalledTimes(2);
    expect(serviceAllow.execute.mock.calls[0]?.[0]).toEqual(serviceAllow.execute.mock.calls[1]?.[0]);
    expect(serviceAllow.execute.mock.calls[1]?.[0]).toEqual(FROZEN);
    expect(refreshHistory).toHaveBeenCalled();
  });

  it('a failed allow-intent POST sends nothing to Service and reloads to discover any durable state', async () => {
    const { actions, serviceAllow, refreshHistory } = setup();
    actions.allow.mockRejectedValue(new TypeError('network lost'));
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(refreshHistory).toHaveBeenCalled());
    expect(serviceAllow.execute).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(/couldn’t confirm whether Allow was recorded/);
  });

  it('an allow_intent card re-rendered after reload offers explicit retry and never auto-sends on mount', async () => {
    const { actions, serviceAllow } = setup({ state: 'allow_intent' });
    expect(await screen.findByRole('button', { name: /Retry the same request/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(actions.allow).not.toHaveBeenCalled();
    expect(serviceAllow.execute).not.toHaveBeenCalled();
    expect(screen.getByText(/Allow was recorded/)).toBeInTheDocument();
    expect(screen.getByText(/Stopping the chat reply does not cancel/)).toBeInTheDocument();
  });

  it('a Service acceptance whose Agent record fails offers a repair-only retry that never re-Allows or re-POSTs Service', async () => {
    const { actions, serviceAllow, refreshHistory } = setup();
    actions.allow.mockResolvedValue(allowed());
    serviceAllow.execute.mockResolvedValue({ kind: 'accepted', effectId: 'generation-9' } satisfies AllowServiceOutcome);
    actions.recordSubmitted.mockRejectedValueOnce(new TypeError('network lost'));
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/couldn’t record that yet/));
    expect(screen.getByRole('button', { name: /Record the accepted request/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retry the same request/ })).toBeNull();
    expect(document.querySelector('[data-slot="stylist-action-idempotency-warning"]')).toBeNull();
    expect(serviceAllow.execute).toHaveBeenCalledTimes(1);
    expect(actions.allow).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/generation-9/)).toBeInTheDocument();

    // The accepted Service reference already exists. Retry only repairs the
    // Agent /submitted record with the same effect id; it does not ask for
    // Allow again or send another Service request.
    actions.recordSubmitted.mockResolvedValueOnce({ ...transition('submitted'), effect_id: 'generation-9' });
    fireEvent.click(screen.getByRole('button', { name: /Record the accepted request/ }));
    await waitFor(() => expect(document.querySelector('[data-slot="stylist-action-card"]')
      ?.getAttribute('data-action-state')).toBe('submitted'));
    expect(actions.recordSubmitted).toHaveBeenCalledTimes(2);
    expect(actions.recordSubmitted).toHaveBeenLastCalledWith(THREAD, ACTION, 'generation-9');
    expect(actions.allow).toHaveBeenCalledTimes(1);
    expect(serviceAllow.execute).toHaveBeenCalledTimes(1);
    expect(refreshHistory).toHaveBeenCalled();
  });

  it('a 409 action_conflict adopts the durable state the Agent reports and stops offering the incompatible action', async () => {
    const { actions, serviceAllow } = setup();
    actions.deny.mockRejectedValue(new ActionApiError(409, 'action_conflict', { error: 'action_conflict', state: 'submitted' }));
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(document.querySelector('[data-slot="stylist-action-card"]')?.getAttribute('data-action-state'))
      .toBe('submitted'));
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(serviceAllow.execute).not.toHaveBeenCalled();
  });

  it('a historical-branch card is read-only and inert: no Allow, Deny or Retry control', async () => {
    setup({ state: 'open', actionable: new Set(['other-message']) });
    expect(await screen.findByText('Try on Weekend Casual.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    expect(document.querySelector('[data-slot="stylist-action-readonly"]')?.textContent)
      .toContain('historical branch');
  });

  it('a submitted or declined card remounted from accepted history stays terminal and sends nothing', async () => {
    for (const state of ['submitted', 'declined'] as const) {
      const { actions, serviceAllow, refreshHistory } = setup({ state });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByRole('button', { name: /Allow|Deny|Retry|cancel/i })).toBeNull();
      expect(actions.allow).not.toHaveBeenCalled();
      expect(actions.deny).not.toHaveBeenCalled();
      expect(serviceAllow.execute).not.toHaveBeenCalled();
      expect(refreshHistory).not.toHaveBeenCalled();
      if (state === 'submitted') expect(screen.getByText(/AnyWear accepted this request/)).toBeInTheDocument();
      if (state === 'declined') expect(screen.getByText('You declined this request. Nothing was sent.')).toBeInTheDocument();
      cleanup();
    }
  });

  it('a migrated legacy card is history only: no decline claim, no decision controls, no transition or Service call', async () => {
    const { actions, serviceAllow, refreshHistory } = setup({
      state: 'declined',
      legacy: true,
      actionable: new Set([ASSISTANT]),
    });
    expect(await screen.findByText(/History only — no decision was recorded; this card is not actionable/))
      .toBeInTheDocument();
    expect(screen.queryByText('Declined')).toBeNull();
    expect(screen.queryByText(/You declined this request/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    const card = document.querySelector('[data-slot="stylist-action-card"]');
    expect(card?.getAttribute('data-action-legacy')).toBe('true');
    expect(card?.getAttribute('data-action-state')).toBe('legacy');
    expect(document.querySelector('[data-slot="stylist-action-idempotency-warning"]')).toBeNull();
    expect(document.querySelector('[data-slot="stylist-action-stop-note"]')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(actions.allow).not.toHaveBeenCalled();
    expect(actions.deny).not.toHaveBeenCalled();
    expect(actions.reportUnknown).not.toHaveBeenCalled();
    expect(actions.recordSubmitted).not.toHaveBeenCalled();
    expect(serviceAllow.execute).not.toHaveBeenCalled();
    expect(refreshHistory).not.toHaveBeenCalled();
  });
});
