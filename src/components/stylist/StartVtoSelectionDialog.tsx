"use client";

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownIcon, ArrowUpIcon, TriangleAlertIcon, XIcon } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useGetOutfits } from '@/api/endpoints/outfits/outfits';
import { useGetWardrobe } from '@/api/endpoints/wardrobe/wardrobe';
import { Button } from '@/mobile/TouchButton';
import { COARSE_TARGET } from '@/mobile/touch';
import { cn } from '@/lib/utils';
import {
  START_VTO_MAX_GARMENTS,
  vtoGarmentChoices,
  vtoOutfitChoices,
  type VtoGarmentChoice,
  type VtoSelectionRequest,
} from '@/lib/chat/vto-selection';
import { registerActiveVtoSelectionPicker } from './vto-selection-context';

export interface StartVtoSelectionDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The new selection message is in flight: every control is locked. */
  readonly submitting: boolean;
  /** A bounded server refusal (400) for the last submit. */
  readonly error: string | null;
  readonly onSubmit: (selection: VtoSelectionRequest) => void;
  /** Clears a stale refusal as soon as the person edits the selection. */
  readonly onDirty?: () => void;
}

type SelectionMode = 'outfit' | 'items';

function RetryPanel({
  message,
  disabled,
  onRetry,
}: {
  readonly message: string;
  readonly disabled: boolean;
  readonly onRetry: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Alert variant="destructive">
        <AlertDescription>
          <span className="flex min-w-0 items-start gap-2">
            <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">{message}</span>
          </span>
        </AlertDescription>
      </Alert>
      <div>
        <Button type="button" variant="outline" disabled={disabled} onClick={onRetry}>
          Try again
        </Button>
      </div>
    </div>
  );
}

/**
 * The app-owned, accessible inline picker for an explicit-selection try-on
 * gate. It renders in the pending reply beside the summary and official
 * `ToolFallback` — never as a Dialog, Drawer, Sheet, popover or route — and
 * `Change selection` merely reveals or collapses it.
 *
 * It reads the owner-scoped `GET /outfits` and `GET /wardrobe` options through
 * the existing generated hooks only while open. Every read option stays
 * visible; an invalid one is disabled with a reason. The saved-Outfit mode is
 * one official `RadioGroup`; the garment mode is official checkboxes with an
 * ordered 1–5 chosen list that can be reordered and removed. Submitting sends
 * only the typed selector — never a decision, reason, TTL, name or hash.
 */
export default function StartVtoSelectionDialog({
  open,
  onOpenChange,
  submitting,
  error,
  onSubmit,
  onDirty,
}: StartVtoSelectionDialogProps) {
  const idPrefix = useId();
  const errorRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  const [mode, setMode] = useState<SelectionMode>('outfit');
  const [selectedOutfitId, setSelectedOutfitId] = useState<string | null>(null);
  const [selectedGarments, setSelectedGarments] = useState<readonly string[]>([]);

  // Queries run only for an open picker; closing starts the next cycle clean.
  const outfitsQuery = useGetOutfits({
    query: { enabled: open, retry: false, refetchOnWindowFocus: false },
  });
  const activeQuery = useGetWardrobe({}, {
    query: { enabled: open, retry: false, refetchOnWindowFocus: false },
  });
  const archivedQuery = useGetWardrobe({ archive_status: 'archived' }, {
    query: { enabled: open, retry: false, refetchOnWindowFocus: false },
  });

  useEffect(() => {
    if (error !== null) errorRef.current?.focus({ preventScroll: true });
  }, [error]);

  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  });

  // The inline picker is the first step of the summoned layer's Escape order:
  // the layer closes it through this registration before any dismissal step.
  useEffect(() => {
    if (!open) return undefined;
    return registerActiveVtoSelectionPicker(() => onOpenChangeRef.current(false));
  }, [open]);

  useEffect(() => {
    if (open) containerRef.current?.focus({ preventScroll: true });
  }, [open]);

  const outfitChoices = useMemo(
    () => vtoOutfitChoices(outfitsQuery.data?.outfits ?? []),
    [outfitsQuery.data],
  );
  const garmentChoices = useMemo(
    () => vtoGarmentChoices(activeQuery.data ?? [], archivedQuery.data ?? []),
    [activeQuery.data, archivedQuery.data],
  );
  const garmentById = useMemo(
    () => new Map(garmentChoices.map((choice) => [choice.id, choice])),
    [garmentChoices],
  );
  const selectedGarmentChoices: readonly VtoGarmentChoice[] = selectedGarments.map((id) => (
    garmentById.get(id) ?? {
      id,
      name: 'Unavailable garment',
      eligible: false,
      reason: 'This piece is no longer in your wardrobe.',
    }
  ));

  const outfitLoading = outfitsQuery.isLoading === true;
  const garmentsLoading = activeQuery.isLoading === true || archivedQuery.isLoading === true;
  const selectedOutfit = selectedOutfitId === null
    ? null
    : outfitChoices.find((choice) => choice.id === selectedOutfitId) ?? null;
  const outfitValid = selectedOutfit?.eligible === true;
  const garmentsValid = selectedGarments.length >= 1
    && selectedGarments.length <= START_VTO_MAX_GARMENTS
    && selectedGarmentChoices.every((choice) => choice.eligible);
  const canSubmit = !submitting && (mode === 'outfit' ? outfitValid : garmentsValid);

  const dirty = (): void => {
    onDirty?.();
  };

  const moveGarment = (index: number, delta: number): void => {
    if (submitting) return;
    setSelectedGarments((current) => {
      const target = index + delta;
      if (index < 0 || index >= current.length || target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target]!, next[index]!];
      return next;
    });
    dirty();
  };

  const removeGarment = (id: string): void => {
    if (submitting) return;
    setSelectedGarments((current) => current.filter((entry) => entry !== id));
    dirty();
  };

  const toggleGarment = (id: string, checked: boolean): void => {
    if (submitting) return;
    setSelectedGarments((current) => {
      if (checked) {
        if (current.includes(id) || current.length >= START_VTO_MAX_GARMENTS) return current;
        return [...current, id];
      }
      return current.filter((entry) => entry !== id);
    });
    dirty();
  };

  const submit = (): void => {
    if (!canSubmit) return;
    if (mode === 'outfit') {
      if (selectedOutfit === null || !selectedOutfit.eligible) return;
      onSubmit({ mode: 'outfit', outfit_id: selectedOutfit.id });
      return;
    }
    onSubmit({ mode: 'items', wearable_item_ids: [...selectedGarments] });
  };

  if (!open) return null;

  return (
    <div
      ref={containerRef}
      role="group"
      aria-labelledby={`${idPrefix}-heading`}
      aria-describedby={`${idPrefix}-description`}
      tabIndex={-1}
      data-slot="stylist-vto-selection-picker"
      className="min-w-0 scroll-mt-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || submitting) return;
        event.preventDefault();
        event.stopPropagation();
        onOpenChange(false);
      }}
    >
      <Card size="sm" className="min-w-0">
        <CardHeader className="gap-1">
          <h4 id={`${idPrefix}-heading`} className="text-sm font-medium">
            Change try-on selection
          </h4>
          <p id={`${idPrefix}-description`} className="text-sm text-muted-foreground">
          Choose one saved Outfit or 1–5 garments. Confirming sends a new message with your selection; a new proposal appears for you to review. Nothing is generated or charged until you choose Allow.
          </p>
        </CardHeader>
        <CardContent
          className="flex min-w-0 flex-col gap-3"
          data-slot="stylist-vto-selection-picker-body"
        >
        <Tabs
          value={mode}
          onValueChange={(value) => {
            if (submitting) return;
            if (value === 'outfit' || value === 'items') {
              setMode(value);
              dirty();
            }
          }}
          className="min-w-0"
        >
          <TabsList aria-label="Selection kind" className="grid h-auto min-h-11 w-full grid-cols-2">
            <TabsTrigger value="outfit" disabled={submitting} className="min-h-11 whitespace-normal">
              Saved Outfits
            </TabsTrigger>
            <TabsTrigger value="items" disabled={submitting} className="min-h-11 whitespace-normal">
              Garments
            </TabsTrigger>
          </TabsList>

          <TabsContent value="outfit" className="min-w-0 pt-2">
            {outfitLoading ? (
              <div role="status" className="flex flex-col gap-2">
                <p className="text-sm text-muted-foreground">Loading saved Outfits…</p>
                <Skeleton className="h-16 w-full rounded-lg" />
                <Skeleton className="h-16 w-full rounded-lg" />
              </div>
            ) : outfitsQuery.isError === true ? (
              <RetryPanel
                message="We couldn’t load your saved Outfits."
                disabled={submitting}
                onRetry={() => { void outfitsQuery.refetch(); }}
              />
            ) : outfitChoices.length === 0 ? (
              <p role="status" className="rounded-lg border p-3 text-sm">
                No saved Outfits yet. You can choose 1–5 garments instead.
              </p>
            ) : (
              <RadioGroup
                aria-label="Saved Outfits"
                value={selectedOutfitId}
                onValueChange={(value) => {
                  if (submitting) return;
                  if (typeof value === 'string') {
                    setSelectedOutfitId(value);
                    dirty();
                  }
                }}
                className="min-w-0 gap-2"
              >
                {outfitChoices.map((choice) => {
                  const selected = selectedOutfitId === choice.id;
                  const countLabel = `${choice.count} ${choice.count === 1 ? 'garment' : 'garments'}`;
                  const reasonId = `${idPrefix}-outfit-${choice.id}-reason`;
                  const ariaLabel = choice.eligible
                    ? `${choice.name}, ${countLabel}${selected ? ', Selected' : ''}`
                    : `${choice.name}, ${countLabel}, unavailable: ${choice.reason ?? 'not available'}`;
                  return (
                    <label
                      key={choice.id}
                      data-testid={`vto-outfit-option-${choice.id}`}
                      data-selected={selected || undefined}
                      className={cn(
                        'flex min-h-11 w-full min-w-0 max-w-full cursor-pointer items-start gap-3 rounded-lg border border-input p-2.5 text-left text-sm font-normal',
                        selected && 'border-primary bg-muted/40',
                        !choice.eligible && 'cursor-not-allowed',
                      )}
                    >
                      <RadioGroupItem
                        value={choice.id}
                        disabled={!choice.eligible || submitting}
                        aria-label={ariaLabel}
                        aria-describedby={!choice.eligible && choice.reason !== null ? reasonId : undefined}
                        className={cn('mt-0.5', COARSE_TARGET)}
                      />
                      <span
                        className="flex min-w-0 flex-1 flex-col gap-0.5"
                        onClick={() => {
                          if (submitting || !choice.eligible) return;
                          setSelectedOutfitId(choice.id);
                          dirty();
                        }}
                      >
                        <span className="min-w-0 break-words text-sm font-medium leading-5 [overflow-wrap:anywhere]">
                          {choice.name}
                        </span>
                        <span className="text-xs text-muted-foreground">{countLabel}</span>
                        {choice.memberNames.length > 0 ? (
                          <span className="min-w-0 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">
                            {choice.memberNames.join(', ')}
                          </span>
                        ) : null}
                        {!choice.eligible && choice.reason !== null ? (
                          <span id={reasonId} className="text-xs font-medium text-destructive [overflow-wrap:anywhere]">
                            {choice.reason}
                          </span>
                        ) : null}
                      </span>
                    </label>
                  );
                })}
              </RadioGroup>
            )}
          </TabsContent>

          <TabsContent value="items" className="min-w-0 pt-2">
            {garmentsLoading ? (
              <div role="status" className="flex flex-col gap-2">
                <p className="text-sm text-muted-foreground">Loading garments…</p>
                <Skeleton className="h-12 w-full rounded-lg" />
                <Skeleton className="h-12 w-full rounded-lg" />
              </div>
            ) : activeQuery.isError === true || archivedQuery.isError === true ? (
              <RetryPanel
                message="We couldn’t load your garments."
                disabled={submitting}
                onRetry={() => {
                  void activeQuery.refetch();
                  void archivedQuery.refetch();
                }}
              />
            ) : garmentChoices.length === 0 ? (
              <p role="status" className="rounded-lg border p-3 text-sm">
                No garments yet.
              </p>
            ) : (
              <div className="flex min-w-0 flex-col gap-2">
                <p className="text-xs text-muted-foreground">
                  Choose 1–{START_VTO_MAX_GARMENTS} garments in the order you want them.
                </p>
                <div className="flex min-w-0 flex-col gap-1.5">
                  {garmentChoices.map((choice) => {
                    const checked = selectedGarments.includes(choice.id);
                    const atLimit = selectedGarments.length >= START_VTO_MAX_GARMENTS;
                    const limitReason = `You can try on up to ${START_VTO_MAX_GARMENTS} garments at a time.`;
                    const reason = choice.reason ?? (!checked && atLimit ? limitReason : null);
                    const disabled = submitting || (!checked && (!choice.eligible || atLimit));
                    const reasonId = `${idPrefix}-garment-${choice.id}-reason`;
                    return (
                      <label
                        key={choice.id}
                        data-testid={`vto-garment-option-${choice.id}`}
                        className={cn(
                          'flex min-h-11 w-full min-w-0 max-w-full cursor-pointer items-start gap-3 rounded-lg border border-input p-2 text-sm',
                          checked && 'border-primary bg-muted/40',
                          disabled && 'cursor-not-allowed',
                        )}
                      >
                        <Checkbox
                          checked={checked}
                          disabled={disabled}
                          onCheckedChange={(next) => toggleGarment(choice.id, next === true)}
                          aria-label={choice.eligible
                            ? choice.name
                            : `${choice.name}, unavailable: ${choice.reason ?? 'not available'}`}
                          aria-describedby={reason !== null ? reasonId : undefined}
                          className={cn('mt-0.5', COARSE_TARGET)}
                        />
                        <span
                          className="flex min-w-0 flex-1 flex-col gap-0.5"
                          onClick={() => {
                            if (disabled) return;
                            toggleGarment(choice.id, !checked);
                          }}
                        >
                          <span className="min-w-0 break-words text-sm leading-5 [overflow-wrap:anywhere]">
                            {choice.name}
                          </span>
                          {reason !== null ? (
                            <span id={reasonId} className="text-xs font-medium text-destructive [overflow-wrap:anywhere]">
                              {reason}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })}
                </div>

                {selectedGarmentChoices.length > 0 ? (
                  <div className="mt-1 flex min-w-0 flex-col gap-2" data-slot="stylist-vto-selected-garments">
                    <p className="text-sm font-medium">
                      Selected order · {selectedGarmentChoices.length} of {START_VTO_MAX_GARMENTS}
                    </p>
                    <ol aria-label="Selected garment order" className="flex min-w-0 flex-col gap-2">
                      {selectedGarmentChoices.map((choice, index) => (
                        <li
                          key={choice.id}
                          className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border p-2"
                        >
                          <span className="min-w-0 flex-1 break-words text-sm [overflow-wrap:anywhere]">
                            <span aria-hidden="true" className="text-muted-foreground">{index + 1}.</span>{' '}
                            {choice.name}
                          </span>
                          <span className="flex shrink-0 flex-wrap items-center gap-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="icon-sm"
                              aria-label={`Move ${choice.name} up`}
                              disabled={submitting || index === 0}
                              onClick={() => moveGarment(index, -1)}
                            >
                              <ArrowUpIcon aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="icon-sm"
                              aria-label={`Move ${choice.name} down`}
                              disabled={submitting || index === selectedGarmentChoices.length - 1}
                              onClick={() => moveGarment(index, 1)}
                            >
                              <ArrowDownIcon aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="icon-sm"
                              aria-label={`Remove ${choice.name}`}
                              disabled={submitting}
                              onClick={() => removeGarment(choice.id)}
                            >
                              <XIcon aria-hidden="true" />
                            </Button>
                          </span>
                          {!choice.eligible && choice.reason !== null ? (
                            <p className="w-full text-xs font-medium text-destructive [overflow-wrap:anywhere]">
                              {choice.reason}
                            </p>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  </div>
                ) : null}
              </div>
            )}
          </TabsContent>
        </Tabs>

        {error !== null ? (
          <Alert variant="destructive" ref={errorRef} tabIndex={-1} data-slot="stylist-vto-selection-error">
            <AlertDescription>
              <span className="flex min-w-0 items-start gap-2">
                <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">{error}</span>
              </span>
            </AlertDescription>
          </Alert>
        ) : null}
        </CardContent>
        <CardFooter className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!canSubmit}
            aria-busy={submitting}
            onClick={submit}
          >
            {submitting ? 'Updating…' : 'Update selection'}
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
