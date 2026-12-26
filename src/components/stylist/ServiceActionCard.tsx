import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { Button } from '@/mobile/TouchButton';
import {
  ActionApiError,
  actionViewFromErrorBody,
  type ActionView,
} from '../../lib/chat/actions-api';
import type { VtoSelectionRequest } from '../../lib/chat/vto-selection';
import StartVtoSelectionDialog from './StartVtoSelectionDialog';
import { useStylistAction } from './service-action-context';

export interface ServiceActionCardProps {
  readonly actionId: string;
  readonly approvalId: string;
  readonly kind: string;
  /** The assistant message that carries the action reference (the selection parent). */
  readonly sourceMessageId: string;
}

const NON_TERMINAL: ReadonlySet<string> = new Set(['registered', 'proposed', 'confirmed', 'processing']);

const STATUS_LABEL: Record<string, string> = {
  registered: 'Preparing',
  proposed: 'Waiting for your decision',
  confirmed: 'Approved',
  processing: 'Working',
  succeeded: 'Done',
  failed: 'Failed',
  declined: 'Declined',
  expired: 'Expired',
  cancelled: 'Cancelled',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

interface SelectionSummary {
  readonly title: string;
  readonly details: readonly string[];
}

/** Reads the frozen Service-derived selection view; never recomputes names. */
function selectionSummary(view: ActionView): SelectionSummary {
  const selection = view.selection;
  if (!isRecord(selection)) {
    return { title: view.kind === 'vto.start' ? 'Try-on proposal' : 'Wardrobe proposal', details: [] };
  }
  if (selection.mode === 'outfit') {
    const name = text(selection.outfit_name) ?? 'Saved Outfit';
    return { title: `Try-on · ${name}`, details: ['1 saved Outfit'] };
  }
  if (selection.mode === 'items' && Array.isArray(selection.items)) {
    const names = selection.items
      .map((item) => (isRecord(item) ? text(item.name) : null))
      .filter((name): name is string => name !== null);
    const count = typeof selection.count === 'number' ? selection.count : names.length;
    return {
      title: `Try-on · ${count} ${count === 1 ? 'garment' : 'garments'}`,
      details: names,
    };
  }
  if ('source_image_id' in selection) {
    const contentType = text(selection.content_type) ?? 'image';
    const byteSize = typeof selection.byte_size === 'number' ? selection.byte_size : null;
    const bytes = byteSize === null ? '' : ` · ${Math.max(1, Math.round(byteSize / 1024))} KB`;
    return {
      title: 'Add to wardrobe',
      details: [`Photo upload · ${contentType}${bytes}`],
    };
  }
  return { title: view.kind === 'vto.start' ? 'Try-on proposal' : 'Wardrobe proposal', details: [] };
}

function costText(cost: number): string {
  if (cost <= 0) return 'No credit cost';
  return `${cost} daily AI ${cost === 1 ? 'credit' : 'credits'}`;
}

function closedOutcome(view: ActionView): string {
  if (view.status === 'declined') return 'You denied this proposal.';
  if (view.status === 'expired') {
    return view.error_code === 'activation_expired'
      ? 'This proposal expired before it could be prepared.'
      : 'This proposal expired.';
  }
  if (view.status === 'failed') {
    return view.error_code === 'selection_unavailable'
      ? 'The selection is no longer available. No credit was charged.'
      : 'The action did not finish.';
  }
  if (view.status === 'cancelled') {
    switch (view.error_code) {
      case 'cancelled_by_owner':
        return 'You cancelled this proposal.';
      case 'superseded_by_new_proposal':
      case 'superseded_by_newer_activation':
        return 'A newer proposal replaced this one.';
      case 'superseded_by_selection_change':
        return 'Your selection change replaced this proposal.';
      case 'conversation_deleted':
        return 'This conversation was deleted.';
      default:
        return 'This proposal was closed.';
    }
  }
  return '';
}

function receiptText(view: ActionView): string | null {
  if (view.status !== 'succeeded' || view.receipt === null) return null;
  if (view.kind === 'wardrobe.add_item') return 'Added to your wardrobe.';
  if (view.kind === 'vto.start') return 'Your try-on image is ready.';
  return 'Done.';
}

/**
 * One Service-owned action card. It only reads `GET /chat/actions/{id}` and
 * calls Service `decision` / `cancel`; Allow and Deny never invoke the Agent
 * model or a runtime approval callback. `Change selection` sends a NEW user
 * message with the visible `selection_choice` part; it never revises this row.
 */
export default function ServiceActionCard({
  actionId,
  approvalId,
  kind,
  sourceMessageId,
}: ServiceActionCardProps) {
  const context = useStylistAction();
  const [view, setView] = useState<ActionView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState<'allow' | 'deny' | 'cancel' | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [submittingSelection, setSubmittingSelection] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const previousStatus = useRef<string | null>(null);

  const refresh = useCallback(async (signal?: AbortSignal): Promise<void> => {
    try {
      const next = await context.actions.getAction(actionId, signal === undefined ? {} : { signal });
      setView(next);
      setLoadError(null);
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      setLoadError('Couldn’t read this proposal.');
    }
  }, [actionId, context.actions]);

  // Initial read plus every conversation reload / decision refresh signal.
  useEffect(() => {
    const controller = new AbortController();
    // The initial read settles asynchronously; it is the external Service read
    // this effect synchronises with.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh(controller.signal);
    return () => controller.abort();
  }, [context.refreshKey, refresh]);

  // A status transition (registered → proposed, decision, expiry discovered by
  // the poll) refreshes the conversation-list open-summary labels too.
  useEffect(() => {
    const current = view?.status ?? null;
    const previous = previousStatus.current;
    previousStatus.current = current;
    if (previous !== null && current !== null && previous !== current) context.refresh();
  }, [context, view?.status]);

  // Refresh while a Service status is nonterminal. `registered` is the
  // non-actionable preparing state until activation turns it proposed.
  useEffect(() => {
    if (view === null || !NON_TERMINAL.has(view.status)) return undefined;
    const interval = window.setInterval(() => {
      void refresh();
    }, view.status === 'registered' ? 1_000 : 1_500);
    return () => window.clearInterval(interval);
  }, [refresh, view]);

  // Refresh when the proposal expiry passes (Service lazily expires on GET).
  useEffect(() => {
    if (view === null || view.status !== 'proposed') return undefined;
    const expiresAt = Date.parse(view.expires_at);
    if (!Number.isFinite(expiresAt)) return undefined;
    const delay = expiresAt - Date.now();
    if (delay <= 0) {
      const timer = window.setTimeout(() => {
        void refresh();
      }, 0);
      return () => window.clearTimeout(timer);
    }
    const timer = window.setTimeout(() => {
      void refresh();
    }, Math.min(delay + 50, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [refresh, view]);

  const decide = async (decision: 'allow' | 'deny'): Promise<void> => {
    if (pending !== null) return;
    setPending(decision);
    setActionError(null);
    try {
      const next = await context.actions.decide(actionId, approvalId, decision);
      setView(next);
      context.refresh();
    } catch (error) {
      if (error instanceof ActionApiError) {
        const current = actionViewFromErrorBody(error.body);
        if (current !== null) setView(current);
        if (error.code === 'daily_credits_exhausted' || error.status === 429) {
          setActionError('You have used today’s AI credits. Try again after your daily refill.');
        } else if (error.status === 409) {
          // The current outcome replaces the controls; no retry of the old action.
          context.refresh();
          void refresh();
        } else {
          setActionError('We couldn’t update this proposal. Try again.');
        }
      } else {
        setActionError('We couldn’t update this proposal. Try again.');
      }
    } finally {
      setPending(null);
    }
  };

  const cancel = async (): Promise<void> => {
    if (pending !== null) return;
    setPending('cancel');
    setActionError(null);
    try {
      const next = await context.actions.cancel(actionId);
      setView(next);
      context.refresh();
    } catch (error) {
      if (error instanceof ActionApiError) {
        const current = actionViewFromErrorBody(error.body);
        if (current !== null) setView(current);
        if (error.status === 409) {
          context.refresh();
          void refresh();
        } else {
          setActionError('We couldn’t cancel this proposal. Try again.');
        }
      } else {
        setActionError('We couldn’t cancel this proposal. Try again.');
      }
    } finally {
      setPending(null);
    }
  };

  const submitSelection = async (selection: VtoSelectionRequest): Promise<void> => {
    if (submittingSelection) return;
    setSubmittingSelection(true);
    setSelectionError(null);
    try {
      await context.sendSelectionChoice(selection, sourceMessageId);
      setDialogOpen(false);
      context.refresh();
      void refresh();
    } catch {
      setSelectionError('That selection could not be sent. Try again.');
    } finally {
      setSubmittingSelection(false);
    }
  };

  const summary = useMemo(() => (view === null ? null : selectionSummary(view)), [view]);
  if (view === null) {
    return (
      <Card size="sm" data-slot="stylist-service-action" data-action-id={actionId} data-action-status="loading" className="min-w-0">
        <CardContent className="flex items-center gap-2 py-3 text-sm">
          <Spinner aria-hidden="true" className="size-4" />
          <span role="status">{loadError ?? 'Loading proposal…'}</span>
          {loadError === null ? null : (
            <Button type="button" variant="outline" size="sm" onClick={() => { void refresh(); }}>
              Retry
            </Button>
          )}
        </CardContent>
      </Card>
    );
  }

  // The Service GET lazily expires a proposal; the expiry timer above refreshes
  // at expires_at, and a 409 decision replaces the controls with the outcome.
  const status = view.status;
  const label = STATUS_LABEL[status] ?? status;
  const nonTerminal = NON_TERMINAL.has(status);
  const canDecide = status === 'proposed' && pending === null;
  const canCancel = (status === 'proposed' || status === 'confirmed' || status === 'processing') && pending === null;
  const outcome = closedOutcome(view);
  const receipt = receiptText(view);

  return (
    <>
      <Card
        size="sm"
        role="group"
        aria-label="Service action proposal"
        data-slot="stylist-service-action"
        data-action-id={view.action_id}
        data-action-status={status}
        data-approval-id={view.approval_id}
        className="min-w-0"
      >
        <CardHeader className="gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{summary?.title}</h3>
            <Badge variant="secondary">{label}</Badge>
          </div>
          {summary !== null && summary.details.length > 0 ? (
            <ul className="text-muted-foreground flex flex-col gap-0.5 text-xs">
              {summary.details.map((detail, index) => (
                <li key={`${detail}-${index}`}>{detail}</li>
              ))}
            </ul>
          ) : null}
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-3">
          <p className="text-sm" data-slot="stylist-service-action-cost">{costText(view.credit_cost)}</p>

          {status === 'registered' ? (
            <p role="status" className="text-muted-foreground flex items-center gap-2 text-sm">
              <Spinner aria-hidden="true" className="size-4" />
              Preparing your proposal…
            </p>
          ) : null}

          {outcome !== '' ? (
            <p role="status" data-slot="stylist-service-action-outcome" className="text-sm">{outcome}</p>
          ) : null}
          {receipt !== null ? (
            <p role="status" data-slot="stylist-service-action-receipt" className="text-sm">{receipt}</p>
          ) : null}
          {view.refund !== null ? (
            <p className="text-muted-foreground text-xs" data-slot="stylist-service-action-refund">
              {view.refund.amount} credit{view.refund.amount === 1 ? '' : 's'} refunded.
            </p>
          ) : null}

          {nonTerminal ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {canDecide ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    disabled={pending !== null}
                    onClick={() => { void decide('allow'); }}
                  >
                    {pending === 'allow' ? 'Allowing…' : 'Allow'}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={pending !== null}
                    onClick={() => { void decide('deny'); }}
                  >
                    {pending === 'deny' ? 'Denying…' : 'Deny'}
                  </Button>
                </>
              ) : null}
              {kind === 'vto.start' && status === 'proposed' && context.selectionEnabled ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending !== null}
                  aria-expanded={dialogOpen}
                  onClick={() => {
                    setSelectionError(null);
                    setDialogOpen(true);
                  }}
                >
                  Change selection
                </Button>
              ) : null}
              {canCancel ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={pending !== null}
                  onClick={() => { void cancel(); }}
                >
                  {pending === 'cancel' ? 'Cancelling…' : 'Cancel'}
                </Button>
              ) : null}
            </div>
          ) : null}

          {actionError === null ? null : (
            <p role="alert" className="text-destructive text-sm">{actionError}</p>
          )}
          {loadError === null ? null : (
            <p role="alert" className="text-destructive text-xs">{loadError}</p>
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
