import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/mobile/TouchButton';
import { cn } from '@/lib/utils';
import {
  ActionEffectError,
  terminalEffectFromConflict,
  type ActionEffectState,
  type ActionEffectsClient,
  type VtoEffectView,
  type WardrobeAddView,
} from '../../lib/chat/action-effects-api';
import { actionStateFor } from '../../lib/chat/action-cards';
import { deriveActionConfirmationKey } from '../../lib/chat/action-confirmation';
import {
  ChatSessionError,
  type ChatActionPart,
  type ChatActionStatePart,
  type ChatMessageView,
} from '../../lib/chat/chat-session-api';
import type { VtoSelectionRequest } from '../../lib/chat/vto-selection';
import StartVtoSelectionDialog from './StartVtoSelectionDialog';
import { useStylistAction } from './agent-action-context';

export interface AgentActionCardProps {
  readonly conversationId: string;
  readonly assistantMessageId: string;
  readonly action: ChatActionPart;
  readonly actionState: ChatActionStatePart | null;
  readonly isCurrent: boolean;
}

/** Poll cadence for a submitted, pending/processing Service effect. */
export const ACTION_EFFECT_POLL_MS = 1_500;

const EFFECT_LABELS: Record<ActionEffectState, string> = {
  pending: 'Pending',
  processing: 'Processing',
  succeeded: 'Succeeded',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

function textOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}

function selectionSummary(action: ChatActionPart): { title: string; details: readonly string[] } {
  if (action.kind === 'wardrobe.add_item') {
    const bytes = Math.max(1, Math.round(action.selection.byte_size / 1024));
    return {
      title: 'Add to wardrobe',
      details: [`Photo upload · ${action.selection.content_type} · ${bytes} KB`],
    };
  }
  if (action.selection.mode === 'outfit') {
    return {
      title: `Try-on · ${textOr(action.selection.outfit_name, 'Saved Outfit')}`,
      details: ['1 saved Outfit'],
    };
  }
  const names = action.selection.items.map((item) => item.name).filter((name) => name !== '');
  const count = action.selection.count;
  return {
    title: `Try-on · ${count} ${count === 1 ? 'garment' : 'garments'}`,
    details: names,
  };
}

function costText(cost: number): string {
  if (cost <= 0) return 'No credit cost';
  return `${cost} daily AI ${cost === 1 ? 'credit' : 'credits'}`;
}

function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function actionStateSignature(state: ChatActionStatePart | null): string {
  return state === null ? 'open' : `${state.state}:${state.effect_id ?? ''}`;
}

function effectErrorMessage(error: ActionEffectError): string {
  if (error.status === 429 || error.code === 'daily_credits_exhausted') {
    return 'You have used today’s AI credits. Try again after your daily refill.';
  }
  if (error.code === 'idempotency_conflict') {
    return 'This request can’t be retried because an earlier effect conflicts with it. No new credit was charged.';
  }
  if (error.status >= 500) {
    return 'We couldn’t confirm whether the request was accepted. Select Allow again to retry safely.';
  }
  if (error.message.startsWith('Service effect request failed')) {
    return 'This proposal can’t be completed with the current selection. No credit was charged.';
  }
  return error.message;
}

function isActionStateConflict(error: unknown): error is ChatSessionError {
  return error instanceof ChatSessionError && error.status === 409 && error.code === 'action_state_conflict';
}

interface SubmittedEffectProps {
  readonly kind: 'vto.start' | 'wardrobe.add_item';
  readonly effectId: string;
  readonly effects: ActionEffectsClient;
}

type EffectView = VtoEffectView | WardrobeAddView;

function effectOutcome(
  kind: 'vto.start' | 'wardrobe.add_item',
  effect: EffectView,
): string | null {
  if (effect.state === 'succeeded') {
    return kind === 'vto.start' ? 'Your try-on image is ready.' : 'Added to your wardrobe.';
  }
  if (effect.state === 'failed') {
    const code = effect.error_code;
    return code === null ? 'The effect failed.' : `The effect failed (${code}).`;
  }
  if (effect.state === 'cancelled') {
    if (kind === 'vto.start' && 'credit_refunded' in effect && effect.credit_refunded === true) {
      return 'Cancelled. 1 credit was refunded.';
    }
    return 'Cancelled.';
  }
  return null;
}

/**
 * A submitted card reads its existing Service effect status and can cancel an
 * accepted pending/processing effect. Cancellation never rewrites this card's
 * local `action_state=submitted` and never infers expiry.
 */
function SubmittedActionEffect({ kind, effectId, effects }: SubmittedEffectProps) {
  const [effect, setEffect] = useState<EffectView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const requestIdRef = useRef(0);
  const cancelRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
    };
  }, []);

  const refresh = useCallback(async (signal?: AbortSignal): Promise<void> => {
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    try {
      const next = kind === 'vto.start'
        ? await effects.getVtoStatus(effectId, signal === undefined ? {} : { signal })
        : await effects.getWardrobeAdd(effectId, signal === undefined ? {} : { signal });
      if (!mountedRef.current || requestId !== requestIdRef.current) return;
      setEffect(next);
      setLoadError(null);
    } catch (error) {
      if (isAbort(error) || signal?.aborted === true) return;
      if (!mountedRef.current || requestId !== requestIdRef.current) return;
      setLoadError('Couldn’t read this effect’s status. Try again.');
    } finally {
      if (mountedRef.current && requestId === requestIdRef.current) setLoading(false);
    }
  }, [effectId, effects, kind]);

  useEffect(() => {
    const controller = new AbortController();
    // This effect synchronizes with the external effect-status read; state is
    // only set when that asynchronous response settles.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  const effectState = effect?.state;
  useEffect(() => {
    if (effectState !== 'pending' && effectState !== 'processing') return undefined;
    const interval = window.setInterval(() => { void refresh(); }, ACTION_EFFECT_POLL_MS);
    return () => window.clearInterval(interval);
  }, [effectState, refresh]);

  const cancel = async (): Promise<void> => {
    if (cancelRef.current || (effectState !== undefined && effectState !== 'pending' && effectState !== 'processing')) return;
    cancelRef.current = true;
    setCancelling(true);
    setCancelError(null);
    setNotice(null);
    try {
      const next = kind === 'vto.start'
        ? await effects.cancelVto(effectId)
        : await effects.cancelWardrobeAdd(effectId);
      requestIdRef.current += 1;
      if (!mountedRef.current) return;
      setEffect(next);
      setLoadError(null);
    } catch (error) {
      if (error instanceof ActionEffectError && error.status === 409 && error.code === 'effect_terminal') {
        requestIdRef.current += 1;
        const terminal = terminalEffectFromConflict(kind, effectId, error.body);
        if (terminal !== null && mountedRef.current) {
          setEffect(terminal);
          setLoadError(null);
        }
        if (mountedRef.current) setNotice('This effect already completed and can’t be cancelled.');
        await refresh();
      } else if (mountedRef.current) {
        setCancelError('We couldn’t cancel this effect. Try again.');
      }
    } finally {
      cancelRef.current = false;
      if (mountedRef.current) setCancelling(false);
    }
  };

  const label = effectState === undefined ? 'Checking status…' : EFFECT_LABELS[effectState];
  const outcome = effect === null ? null : effectOutcome(kind, effect);
  // An accepted effect is cancellable while its status is still loading or
  // pending/processing. If success already committed, the cancel endpoint's
  // 409 effect_terminal is the authority and no undo is shown.
  const canCancel = effectState === undefined || effectState === 'pending' || effectState === 'processing';

  return (
    <div
      data-slot="stylist-action-effect"
      data-effect-id={effectId}
      data-effect-state={effectState ?? 'unknown'}
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        {loading && effect === null ? <Spinner aria-hidden="true" className="size-4" /> : null}
        <Badge variant="outline">{label}</Badge>
        {effect !== null && 'credit_refunded' in effect && effect.credit_refunded === true ? (
          <span className="text-muted-foreground text-xs">Credit refunded</span>
        ) : null}
      </div>
      {outcome === null ? null : (
        <p role="status" data-slot="stylist-action-effect-outcome" className="text-sm">{outcome}</p>
      )}
      {notice === null ? null : (
        <p role="status" data-slot="stylist-action-effect-notice" className="text-sm">{notice}</p>
      )}
      {canCancel ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={cancelling}
            aria-busy={cancelling}
            onClick={() => { void cancel(); }}
          >
            Cancel
          </Button>
          {cancelling ? <span role="status" className="text-muted-foreground ms-2 text-xs">Cancelling…</span> : null}
        </div>
      ) : null}
      {loadError === null ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-destructive text-xs">{loadError}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setLoading(true);
              void refresh();
            }}
          >
            Retry
          </Button>
        </div>
      )}
      {cancelError === null ? null : (
        <p role="alert" className="text-destructive text-sm">{cancelError}</p>
      )}
    </div>
  );
}

/** One immutable Agent-owned action card rendered directly from message parts. */
export default function AgentActionCard({
  conversationId,
  assistantMessageId,
  action,
  actionState,
  isCurrent,
}: AgentActionCardProps) {
  const context = useStylistAction();
  const [localState, setLocalState] = useState<ChatActionStatePart | null>(null);
  const localStateRef = useRef<ChatActionStatePart | null>(null);
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const busyRef = useRef(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [conflictSignature, setConflictSignature] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [submittingSelection, setSubmittingSelection] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const effectiveState = actionState ?? localState;
  const persistedSignature = actionStateSignature(actionState);
  const conflictLocked = conflictSignature === persistedSignature;
  const summary = useMemo(() => selectionSummary(action), [action]);

  const setLocalDecision = (part: ChatActionStatePart | null): void => {
    localStateRef.current = part;
    setLocalState(part);
  };

  const beginDecision = (decision: 'allow' | 'deny'): boolean => {
    if (busyRef.current || actionState !== null || localStateRef.current !== null || conflictLocked) return false;
    busyRef.current = true;
    setBusy(decision);
    setActionError(null);
    return true;
  };

  const endDecision = (): void => {
    busyRef.current = false;
    setBusy(null);
  };

  const noteStateConflict = async (message: string, signature: string): Promise<void> => {
    setConflictSignature(signature);
    setActionError(message);
    try {
      await context.refreshHistory();
    } catch {
      setActionError(`${message} Refresh the chat to see its current status.`);
    }
  };

  const allow = async (): Promise<void> => {
    if (actionState !== null || effectiveState !== null || !beginDecision('allow')) return;
    const signatureAtStart = persistedSignature;
    try {
      const key = await deriveActionConfirmationKey({
        conversationId,
        assistantMessageId,
        actionId: action.action_id,
        kind: action.kind,
      });
      let effectId: string;
      if (action.kind === 'vto.start') {
        const accepted = await context.effects.confirmVto(action.request, key);
        effectId = accepted.generation_id;
      } else {
        const accepted = await context.effects.confirmWardrobe(action.request, key);
        effectId = accepted.add_id;
      }

      let savedView: ChatMessageView;
      try {
        savedView = await context.saveActionState(assistantMessageId, {
          actionId: action.action_id,
          state: 'submitted',
          effectId,
        });
      } catch (error) {
        if (isActionStateConflict(error)) {
          await noteStateConflict(
            'Allow was accepted, but this card changed on another device. Its current state was refreshed.',
            signatureAtStart,
          );
          return;
        }
        setActionError('The request was accepted, but we couldn’t save this card’s status. Select Allow again to recover it safely.');
        return;
      }
      const saved = actionStateFor(savedView, action.action_id);
      if (saved === null || saved.state !== 'submitted' || saved.effect_id !== effectId) {
        setActionError('The request was accepted, but its saved status could not be confirmed. Select Allow again to recover it safely.');
        return;
      }
      setLocalDecision(saved);
    } catch (error) {
      if (error instanceof ActionEffectError) {
        setActionError(effectErrorMessage(error));
      } else if (isActionStateConflict(error)) {
        await noteStateConflict('This card changed on another device. Its current state was refreshed.', signatureAtStart);
      } else if (isAbort(error)) {
        setActionError('The request was interrupted before we could confirm it. Select Allow again to retry safely.');
      } else {
        setActionError('We couldn’t confirm whether the request was accepted. Select Allow again to retry safely.');
      }
    } finally {
      endDecision();
    }
  };

  const deny = async (): Promise<void> => {
    if (actionState !== null || effectiveState !== null || !beginDecision('deny')) return;
    const signatureAtStart = persistedSignature;
    try {
      const savedView = await context.saveActionState(assistantMessageId, {
        actionId: action.action_id,
        state: 'declined',
        effectId: null,
      });
      const saved = actionStateFor(savedView, action.action_id);
      if (saved === null || saved.state !== 'declined' || saved.effect_id !== null) {
        setActionError('We couldn’t confirm your decision. Try again.');
        return;
      }
      setLocalDecision(saved);
    } catch (error) {
      if (isActionStateConflict(error)) {
        await noteStateConflict('This card changed on another device. Its current state was refreshed.', signatureAtStart);
      } else {
        setActionError('We couldn’t save your decision. Try again.');
      }
    } finally {
      endDecision();
    }
  };

  const submitSelection = async (selection: VtoSelectionRequest): Promise<void> => {
    if (submittingSelection) return;
    setSubmittingSelection(true);
    setSelectionError(null);
    try {
      await context.sendSelectionChoice(selection, assistantMessageId);
      setDialogOpen(false);
    } catch {
      setSelectionError('That selection could not be sent. Try again.');
    } finally {
      setSubmittingSelection(false);
    }
  };

  const localStateName = effectiveState?.state ?? 'open';
  const label = localStateName === 'open' ? 'Open' : localStateName === 'declined' ? 'Declined' : 'Submitted';
  const controlsDisabled = busy !== null || conflictLocked;
  const open = effectiveState === null;

  return (
    <>
      <Card
        size="sm"
        role="group"
        aria-label="Stylist action proposal"
        data-slot="stylist-service-action"
        data-action-id={action.action_id}
        data-action-status={localStateName}
        data-current={isCurrent ? 'true' : 'false'}
        data-action-current={isCurrent ? 'true' : 'false'}
        className={cn('min-w-0', isCurrent && 'border-primary/60')}
      >
        <CardHeader className="gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{summary.title}</h3>
            <Badge variant="secondary">{label}</Badge>
            {isCurrent ? <Badge variant="outline">Current</Badge> : null}
          </div>
          {summary.details.length > 0 ? (
            <ul className="text-muted-foreground flex flex-col gap-0.5 text-xs">
              {summary.details.map((detail, index) => (
                <li key={`${detail}-${index}`}>{detail}</li>
              ))}
            </ul>
          ) : null}
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-3">
          <p className="text-sm" data-slot="stylist-service-action-cost">{costText(action.credit_cost)}</p>

          {effectiveState?.state === 'declined' ? (
            <p role="status" data-slot="stylist-service-action-outcome" className="text-sm">You denied this proposal.</p>
          ) : null}
          {effectiveState?.state === 'submitted' ? (
            <SubmittedActionEffect
              kind={action.kind}
              effectId={effectiveState.effect_id}
              effects={context.effects}
            />
          ) : null}

          {open ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={controlsDisabled}
                aria-busy={busy === 'allow'}
                onClick={() => { void allow(); }}
              >
                Allow
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={controlsDisabled}
                aria-busy={busy === 'deny'}
                onClick={() => { void deny(); }}
              >
                Deny
              </Button>
              {action.kind === 'vto.start' && context.selectionEnabled ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={controlsDisabled}
                  aria-expanded={dialogOpen}
                  onClick={() => {
                    setSelectionError(null);
                    setDialogOpen(true);
                  }}
                >
                  Change selection
                </Button>
              ) : null}
            </div>
          ) : null}

          {busy === null ? null : (
            <p role="status" className="text-muted-foreground text-xs">
              {busy === 'allow' ? 'Allowing…' : 'Denying…'}
            </p>
          )}
          {actionError === null ? null : (
            <p role="alert" data-slot="stylist-service-action-error" className="text-destructive text-sm">{actionError}</p>
          )}
        </CardContent>
      </Card>

      {dialogOpen ? (
        <StartVtoSelectionDialog
          open
          onOpenChange={(next) => {
            if (submittingSelection && !next) return;
            setDialogOpen(next);
          }}
          submitting={submittingSelection}
          error={selectionError}
          onSubmit={(selection) => { void submitSelection(selection); }}
          onDirty={() => setSelectionError(null)}
        />
      ) : null}
    </>
  );
}

/** A v7 action without `version` is historical/unavailable content, never actionable. */
export function LegacyActionCard({ actionId, kind }: { readonly actionId: string | null; readonly kind: string | null }) {
  return (
    <Card
      size="sm"
      role="group"
      aria-label="Historical action proposal"
      data-slot="stylist-service-action"
      data-action-id={actionId ?? undefined}
      data-action-status="unavailable"
      className="min-w-0"
    >
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium">
            {kind === 'wardrobe.add_item' ? 'Wardrobe proposal' : 'Try-on proposal'}
          </h3>
          <Badge variant="secondary">Unavailable</Badge>
        </div>
      </CardHeader>
      <CardContent>
        <p role="status" data-slot="stylist-service-action-outcome" className="text-muted-foreground text-sm">
          This earlier proposal is no longer available.
        </p>
      </CardContent>
    </Card>
  );
}
