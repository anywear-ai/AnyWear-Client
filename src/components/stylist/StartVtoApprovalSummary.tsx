"use client";

import { useEffect, useId, useRef, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/mobile/TouchButton';
import type { VtoSelectionRequest } from '../../lib/chat/vto-selection';
import StartVtoSelectionDialog from './StartVtoSelectionDialog';
import { useVtoSelection } from './vto-selection-context';

export interface StartVtoApprovalSummaryProps {
  /** The current public approval id from the authoritative projection. */
  readonly approvalId: string;
  /**
   * The Agent's server-derived summary for this gate: the exact saved Outfit
   * name/members or garment names/count in the approved order, the truthful
   * reuse wording, the fixed one-credit estimate and the #527 decision copy.
   */
  readonly message: string;
}

/**
 * The #529 app-owned summary beside the unmodified official `ToolFallback`.
 *
 * The current gate's interrupt message is the only projection-backed display
 * fact; this component adds no name, count, price or option of its own. It is
 * additive: without the parsed capability and the matching compiled Client
 * version, without a current pending gate, or once the gate expired, it renders
 * nothing and the official Allow/Deny seam stays as it was.
 */
export default function StartVtoApprovalSummary({
  approvalId,
  message,
}: StartVtoApprovalSummaryProps) {
  const vto = useVtoSelection();
  const gate = vto.currentGates.get(approvalId);
  const expiresAt = gate?.expiresAt ?? null;
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const changeRef = useRef<HTMLButtonElement | null>(null);
  const restoreFocusRef = useRef(false);
  const messageId = useId();

  const expiresAtMs = expiresAt === null ? Number.NaN : Date.parse(expiresAt);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (!Number.isFinite(expiresAtMs)) return undefined;
    const delay = expiresAtMs - Date.now();
    if (delay <= 0) return undefined;
    const timer = window.setTimeout(
      () => setClock(Date.now()),
      Math.min(delay + 1, 2_147_483_647),
    );
    return () => window.clearTimeout(timer);
  }, [approvalId, expiresAtMs]);

  // A missing/unreadable expiry fails closed: no app-owned action on a gate
  // whose liveness cannot be established from its interrupt.
  const expired = !Number.isFinite(expiresAtMs) || expiresAtMs <= clock;
  const active = vto.enabled && gate !== undefined && !expired;

  // Focus lands on the summary the page asked for after a projection re-read.
  useEffect(() => {
    const request = vto.focusRequest;
    if (request === null || request.kind !== 'gate' || request.approvalId !== approvalId) return;
    if (!active) return;
    rootRef.current?.focus({ preventScroll: true });
    vto.consumeFocus(request.token);
  }, [active, approvalId, vto]);

  // Escape/Cancel/Close restores focus to the Change selection control after
  // the dialog has unmounted. A revision that supersedes the gate never does:
  // that repaint's focus request owns the new summary or the status line.
  useEffect(() => {
    if (open || !restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    changeRef.current?.focus({ preventScroll: true });
  }, [open]);

  if (!active) return null;

  const handleOpenChange = (next: boolean): void => {
    if (submitting && !next) return;
    if (!next) {
      restoreFocusRef.current = true;
      setError(null);
    }
    setOpen(next);
  };

  const submit = async (selection: VtoSelectionRequest): Promise<void> => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    const outcome = await vto.revise(approvalId, selection);
    setSubmitting(false);
    if (outcome.kind === 'invalid') {
      setError(outcome.message);
      return;
    }
    setOpen(false);
  };

  return (
    <>
      <Card
        ref={rootRef}
        role="group"
        aria-label="Try-on selection summary"
        aria-describedby={messageId}
        tabIndex={-1}
        size="sm"
        data-vto-approval-id={approvalId}
        className="min-w-0 scroll-mt-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        <CardHeader className="gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">Try-on selection</h3>
            <Badge variant="secondary">Waiting for your decision</Badge>
          </div>
        </CardHeader>
        <CardContent className="flex min-w-0 flex-col gap-3">
          <p
            id={messageId}
            data-slot="stylist-vto-summary-message"
            className="min-w-0 text-sm leading-relaxed break-words [overflow-wrap:anywhere]"
          >
            {message}
          </p>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button
              ref={changeRef}
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              aria-expanded={open}
              onClick={() => {
                setError(null);
                setOpen(true);
              }}
            >
              Change selection
            </Button>
          </div>
        </CardContent>
      </Card>

      {open ? (
        <StartVtoSelectionDialog
          open
          onOpenChange={handleOpenChange}
          submitting={submitting}
          error={error}
          onSubmit={(selection) => { void submit(selection); }}
          onDirty={() => setError(null)}
        />
      ) : null}
    </>
  );
}
