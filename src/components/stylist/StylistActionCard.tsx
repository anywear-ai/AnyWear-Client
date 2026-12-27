import { useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/mobile/TouchButton';
import {
  ActionApiError,
  type AllowActionResult,
} from '../../lib/chat/actions-api';
import type { ChatActionCost, ChatActionState } from '../../lib/chat/chat-session-api';
import type { AllowServiceOutcome } from '../../lib/chat/service-allow';
import { isCanonicalUuid, type VtoSelectionRequest } from '../../lib/chat/vto-selection';
import StartVtoSelectionDialog from './StartVtoSelectionDialog';
import { useStylistAction } from './stylist-action-context';
import VtoOutcomePanel from './VtoOutcomePanel';

export interface StylistActionCardProps {
  readonly actionId: string;
  readonly kind: string;
  readonly state: ChatActionState;
  /** Server-derived bounded description of what Allow would do. */
  readonly summary: string;
  readonly disclosedCost: ChatActionCost | null;
  /** The accepted assistant message that carries this action reference. */
  readonly sourceMessageId: string;
  /** A migrated v7 card: history only, no decision was recorded, never actionable. */
  readonly legacy: boolean;
  /** The Agent's typed public VTO generation reference; null unless submitted VTO. */
  readonly effectId: string | null;
}

const STATE_LABEL: Record<ChatActionState, string> = {
  open: 'Waiting for your decision',
  declined: 'Declined',
  allow_intent: 'Not confirmed yet',
  unknown: 'Not confirmed yet',
  submitted: 'Accepted by AnyWear',
};

/** The explicit, always-visible ordinary-idempotency warning (7-day window). */
const IDEMPOTENCY_WARNING =
  'AnyWear keeps an idempotency record for this request for its normal 7-day window. Retrying after that window, or after the record is cleaned up, may be treated as a new request and charged again.';

/** After Allow there is no cancellation: the accepted effect waits for completion or failure. */
const STOP_NOTE = 'Stopping the chat reply does not cancel this request. After Allow, wait for it to finish or fail.';

function titleForKind(kind: string): string {
  if (kind === 'vto.start') return 'Try on a look';
  if (kind === 'wardrobe.add_item') return 'Add to wardrobe';
  return 'Action';
}

function serviceOutcomeMessage(outcome: Extract<AllowServiceOutcome, { kind: 'unresolved' }>): string {
  switch (outcome.reason) {
    case 'service_conflict':
      return 'AnyWear reported a conflict for this request. It may still be pending. Retry only resends the same request with the same key.';
    case 'service_response_lost':
      return 'The response from AnyWear was lost. The request may still be accepted. Retry only resends the same request with the same key.';
    case 'service_aborted':
      return 'The request to AnyWear was interrupted. It may still be accepted. Retry only resends the same request with the same key.';
    case 'invalid_frozen_body':
    case 'unexpected_service_response':
    case 'unsupported_service_path':
      return 'AnyWear returned an unexpected response, so this request is still unconfirmed.';
    default:
      if (outcome.reason.startsWith('service_http_')) {
        return `AnyWear did not confirm this request (${outcome.reason.slice('service_http_'.length)}). It may still be pending. Retry only resends the same request with the same key.`;
      }
      return 'AnyWear did not confirm this request. It may still be pending. Retry only resends the same request with the same key.';
  }
}

/**
 * One immutable Agent-owned action card.
 *
 * `open` offers Deny and Allow. Deny records `declined` on the Agent and sends
 * nothing to Service. Allow first records `allow_intent` durably on the Agent:
 * only the frozen Service request returned by that response is then sent
 * directly to the existing Service endpoint with the owner's current in-memory
 * bearer and the frozen ordinary `Idempotency-Key`. A lost/5xx/conflict
 * outcome stays unresolved; the only retry is an explicit click that asks the
 * Agent for the same frozen request again. Reload, branch switch, reconnect and
 * restart never send anything. There is no post-Allow cancel control.
 */
export default function StylistActionCard({
  actionId,
  kind,
  state: durableState,
  summary,
  disclosedCost,
  sourceMessageId,
  legacy,
  effectId: agentEffectId,
}: StylistActionCardProps) {
  const context = useStylistAction();
  const [state, setState] = useState<ChatActionState>(durableState);
  const [localEffectId, setLocalEffectId] = useState<string | null>(null);
  const [busy, setBusy] = useState<'allow' | 'deny' | 'retry' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectionOpen, setSelectionOpen] = useState(false);
  const [selectionBusy, setSelectionBusy] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const actionable = !legacy && context.actionableMessageIds.has(sourceMessageId);
  const acceptedEffectId = agentEffectId ?? localEffectId;
  const vtoEffectId = acceptedEffectId !== null && isCanonicalUuid(acceptedEffectId)
    ? acceptedEffectId
    : null;

  // The accepted snapshot is the state authority; a reload/card transition
  // replaces the local mirror with its state. This is the documented
  // "adjust state when a prop changes" render-time pattern, not an Effect.
  const [previousDurableState, setPreviousDurableState] = useState(durableState);
  if (previousDurableState !== durableState) {
    setPreviousDurableState(durableState);
    setState(durableState);
  }

  const reportActionError = (failure: unknown, phase: 'allow' | 'deny' | 'record'): void => {
    if (failure instanceof ActionApiError) {
      if (failure.status === 409) {
        if (failure.state !== null) setState(failure.state);
        setError('This request changed elsewhere. The card now shows its current state.');
        return;
      }
      if (failure.status === 404) {
        setError('This conversation is no longer available.');
        return;
      }
    }
    if (phase === 'deny') {
      setError('We couldn’t record your decision. Try again.');
    } else if (phase === 'record') {
      setError('AnyWear accepted the request, but the chat couldn’t record that yet. Retry records the accepted request without sending it again.');
    } else {
      setError('We couldn’t confirm whether Allow was recorded. Reload the chat to see its current state.');
    }
  };

  const deny = async (): Promise<void> => {
    if (legacy || busy !== null || selectionBusy) return;
    setBusy('deny');
    setError(null);
    setNotice(null);
    try {
      const receipt = await context.actions.deny(context.conversationId, actionId);
      setState(receipt.state);
    } catch (failure) {
      reportActionError(failure, 'deny');
    } finally {
      setBusy(null);
      context.refreshHistory();
    }
  };

  const allow = async (): Promise<void> => {
    if (legacy || busy !== null || selectionBusy) return;
    setBusy(state === 'open' ? 'allow' : 'retry');
    setError(null);
    setNotice(null);
    if (state !== 'open' && acceptedEffectId !== null) {
      // A Service acceptance already exists (local 202 receipt or the Agent's
      // public effect_id). A local retry only repairs `/submitted`; it never
      // asks for Allow again and never re-POSTs the Service request.
      try {
        const receipt = await context.actions.recordSubmitted(
          context.conversationId,
          actionId,
          acceptedEffectId,
        );
        setLocalEffectId(receipt.effect_id ?? acceptedEffectId);
        setState(receipt.state);
      } catch (failure) {
        reportActionError(failure, 'record');
      }
      setBusy(null);
      context.refreshHistory();
      return;
    }
    let allowed: AllowActionResult;
    try {
      // Durable allow_intent (or the idempotent frozen-request read from
      // allow_intent/unknown). Without this response no Service call is made.
      allowed = await context.actions.allow(context.conversationId, actionId);
    } catch (failure) {
      reportActionError(failure, 'allow');
      setBusy(null);
      context.refreshHistory();
      return;
    }
    setState(allowed.state);

    let outcome: AllowServiceOutcome;
    try {
      // The one direct Service call of this explicit click: frozen body and
      // frozen ordinary Idempotency-Key, current in-memory bearer.
      outcome = await context.serviceAllow.execute(allowed.service_request);
    } catch {
      outcome = { kind: 'unresolved', reason: 'service_response_lost' };
    }

    if (outcome.kind === 'accepted') {
      try {
        const receipt = await context.actions.recordSubmitted(
          context.conversationId,
          actionId,
          outcome.effectId,
        );
        setLocalEffectId(receipt.effect_id ?? outcome.effectId);
        setState(receipt.state);
      } catch (failure) {
        setLocalEffectId(outcome.effectId);
        reportActionError(failure, 'record');
      }
    } else {
      try {
        const receipt = await context.actions.reportUnknown(
          context.conversationId,
          actionId,
          outcome.reason,
        );
        setState(receipt.state);
      } catch {
        // The accepted snapshot still shows allow_intent after reload; the
        // unresolved message below stays truthful either way.
      }
      setError(serviceOutcomeMessage(outcome));
    }
    setBusy(null);
    context.refreshHistory();
  };

  const submitSelection = async (selection: VtoSelectionRequest): Promise<void> => {
    if (selectionBusy || busy !== null) return;
    setSelectionBusy(true);
    setSelectionError(null);
    try {
      await context.sendSelectionChoice(selection, sourceMessageId);
      setSelectionOpen(false);
      context.refreshHistory();
    } catch {
      setSelectionError('That selection could not be sent. Try again.');
    } finally {
      setSelectionBusy(false);
    }
  };

  // A legacy card's `declined` state is only the non-actionable rendering
  // marker; never present it as a real user decision or offer any transition.
  const nonTerminal = !legacy && (state === 'open' || state === 'allow_intent' || state === 'unknown');
  const awaitingConfirmation = !legacy && (state === 'allow_intent' || state === 'unknown');
  const repairOnly = awaitingConfirmation && acceptedEffectId !== null;
  const costLabel = legacy || disclosedCost === null ? null : disclosedCost.label;
  const canChangeSelection = !legacy && actionable && kind === 'vto.start'
    && state === 'open' && context.selectionEnabled;

  return (
    <>
    <Card
      size="sm"
      role="group"
      aria-label="Action card"
      data-slot="stylist-action-card"
      data-action-id={actionId}
      data-action-kind={kind}
      data-action-state={legacy ? 'legacy' : state}
      data-action-legacy={legacy ? 'true' : undefined}
      className="min-w-0"
    >
      <CardHeader className="gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="text-sm font-medium">{titleForKind(kind)}</h3>
          <Badge variant="secondary">{legacy ? 'History only' : STATE_LABEL[state]}</Badge>
        </div>
        {summary === '' ? null : (
          <p data-slot="stylist-action-summary" className="text-muted-foreground text-sm whitespace-pre-wrap">
            {summary}
          </p>
        )}
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        {costLabel === null ? null : (
          <p className="text-sm" data-slot="stylist-action-cost">{costLabel}</p>
        )}

        {legacy ? (
          <p className="text-sm" data-slot="stylist-action-outcome" data-legacy="true">
            History only — no decision was recorded; this card is not actionable.
          </p>
        ) : null}

        {!legacy && state === 'open' ? (
          <p className="text-sm" data-slot="stylist-action-outcome">
            Allow records your decision and sends this request directly to AnyWear. Deny sends nothing.
          </p>
        ) : null}

        {!legacy && state === 'declined' ? (
          <p className="text-sm" data-slot="stylist-action-outcome">
            You declined this request. Nothing was sent.
          </p>
        ) : null}

        {awaitingConfirmation ? (
          <p className="text-sm" data-slot="stylist-action-outcome">
            {acceptedEffectId === null
              ? state === 'allow_intent'
                ? 'Allow was recorded. AnyWear has not confirmed the result yet, so this request is still unresolved.'
                : 'AnyWear has not confirmed whether this request was accepted. It is still unresolved.'
              : `AnyWear accepted this request (effect ID: ${acceptedEffectId}), but the chat hasn’t recorded it yet. Retry records the accepted request without sending it again.`}
          </p>
        ) : null}

        {!legacy && state === 'submitted' ? (
          <p className="text-sm" data-slot="stylist-action-outcome">
            AnyWear accepted this request{acceptedEffectId === null ? '' : ` (effect ID: ${acceptedEffectId})`}. It will finish or fail on its own.
          </p>
        ) : null}

        {!legacy && kind === 'vto.start' && vtoEffectId !== null ? (
          <VtoOutcomePanel effectId={vtoEffectId} />
        ) : null}

        {!legacy && state === 'submitted' && kind === 'wardrobe.add_item' ? (
          <a
            href="/wardrobe"
            data-slot="stylist-action-wardrobe-link"
            className="text-primary self-start text-sm font-medium underline underline-offset-4"
          >
            Check Wardrobe
          </a>
        ) : null}

        {nonTerminal && !actionable ? (
          <p className="text-muted-foreground text-xs" data-slot="stylist-action-readonly">
            This card is on a historical branch. Switch to the latest conversation to act on it.
          </p>
        ) : null}

        {nonTerminal ? (
          <>
            {acceptedEffectId === null ? (
              <p
                className="text-muted-foreground text-xs"
                data-slot="stylist-action-idempotency-warning"
              >
                {IDEMPOTENCY_WARNING}
              </p>
            ) : null}
            <p className="text-muted-foreground text-xs" data-slot="stylist-action-stop-note">
              {STOP_NOTE}
            </p>
          </>
        ) : null}

        {!legacy && state === 'submitted' ? (
          <p className="text-muted-foreground text-xs" data-slot="stylist-action-stop-note">
            {STOP_NOTE}
          </p>
        ) : null}

        {actionable && state === 'open' ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={busy !== null || selectionBusy}
              data-slot="stylist-action-allow"
              onClick={() => { void allow(); }}
            >
              {busy === 'allow' ? 'Allowing…' : 'Allow'}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy !== null || selectionBusy}
              data-slot="stylist-action-deny"
              onClick={() => { void deny(); }}
            >
              {busy === 'deny' ? 'Denying…' : 'Deny'}
            </Button>
            {canChangeSelection ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy !== null || selectionBusy}
                aria-expanded={selectionOpen}
                data-slot="stylist-action-change-selection"
                onClick={() => {
                  if (busy !== null || selectionBusy) return;
                  setSelectionError(null);
                  setSelectionOpen(true);
                }}
              >
                Change selection
              </Button>
            ) : null}
            {busy === 'deny' ? <Spinner aria-hidden="true" className="size-4" /> : null}
          </div>
        ) : null}

        {actionable && awaitingConfirmation ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy !== null || selectionBusy}
              data-slot="stylist-action-retry"
              data-retry-kind={repairOnly ? 'repair-record' : 'same-key-allow'}
              onClick={() => { void allow(); }}
            >
              {repairOnly
                ? busy === 'retry' ? 'Recording the accepted request…' : 'Record the accepted request'
                : busy === 'retry' ? 'Retrying the same request…' : 'Retry the same request'}
            </Button>
          </div>
        ) : null}

        {error === null ? null : (
          <p role="alert" className="text-destructive text-sm" data-slot="stylist-action-error">{error}</p>
        )}
        {notice === null ? null : (
          <p role="status" className="text-muted-foreground text-xs" data-slot="stylist-action-notice">{notice}</p>
        )}
      </CardContent>
    </Card>
    {selectionOpen && canChangeSelection ? (
      <StartVtoSelectionDialog
        open
        onOpenChange={(next) => {
          if ((selectionBusy || busy !== null) && !next) return;
          setSelectionOpen(next);
        }}
        submitting={selectionBusy || busy !== null}
        error={selectionError}
        onSubmit={(selection) => { void submitSelection(selection); }}
        onDirty={() => setSelectionError(null)}
      />
    ) : null}
    </>
  );
}
