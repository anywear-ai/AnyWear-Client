import { useId, useMemo, useState } from 'react';
import { Check, TriangleAlert } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import CachedImage from '../CachedImage';
import OutfitCoverPlaceholder from '../OutfitCoverPlaceholder';
import { useGetOutfits } from '@/api/endpoints/outfits/outfits';
import {
  addFromOutfitRows,
  addFromOutfitSelection,
  reviewAddFromOutfitSelection,
  type AddFromOutfitSelection,
  type AddFromOutfitSubmission,
} from '@/lib/addFromOutfit';
import { getOutfitLookImage } from '@/lib/image-utils';
import { outfitCoverState } from '@/lib/outfitCover';
import { cn } from '@/lib/utils';

const STAGING_COPY =
  'Adds the selected pieces to this room. Your current try-on choices stay unchanged and added pieces remain unticked.';

export interface AddFromOutfitChooserProps {
  /** Called only by an eligible, reviewed selection's Add; never before Add. */
  onAdd: (submission: AddFromOutfitSubmission) => void;
  onCancel: () => void;
  /** The bounded commit is in flight: rows, removal, Add, Cancel and retry are disabled. */
  committing: boolean;
  /** Definitive refusal or unknown-outcome feedback, shown in context. */
  errorMessage: string | null;
}

function wordedMembers(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

function selectionLabel(
  name: string,
  countLabel: string,
  available: boolean,
  selected: boolean,
  ordinalLabel: string | null,
): string {
  return [
    ...(ordinalLabel === null ? [] : [ordinalLabel]),
    name,
    countLabel,
    available ? 'available' : 'unavailable',
    selected ? 'selected' : 'not selected',
  ].join(', ');
}

function summaryLabel(checkedCount: number, uniquePieceCount: number): string {
  return `${checkedCount} ${checkedCount === 1 ? 'outfit' : 'outfits'} checked · ${uniquePieceCount} unique ${uniquePieceCount === 1 ? 'piece' : 'pieces'}`;
}

/**
 * Read-only saved-outfit chooser for Fitting Room Step 1. It reads only the
 * existing `GET /outfits` query, writes nothing until Add, keeps every row
 * visible (unavailable ones disabled with a reason), and exposes official
 * Base UI `Checkbox` rows in one group. Checked outfits retain the member-set
 * snapshot and display label the person reviewed until explicitly removed.
 */
export default function AddFromOutfitChooser({
  onAdd,
  onCancel,
  committing,
  errorMessage,
}: AddFromOutfitChooserProps) {
  // A failed read is shown immediately with its own Try again; do not hide the
  // failure behind automatic retry backoff.
  const { data, isLoading, isError, isFetching, refetch } = useGetOutfits({ query: { retry: false } });
  const [selections, setSelections] = useState<AddFromOutfitSelection[]>([]);
  const idPrefix = useId();
  const hasData = data !== undefined;
  const outfits = useMemo(() => data?.outfits ?? [], [data]);
  const loading = isLoading || (isFetching && !hasData);
  const refreshing = isFetching && hasData;
  const rows = useMemo(() => addFromOutfitRows(outfits), [outfits]);
  const review = useMemo(
    () => reviewAddFromOutfitSelection(outfits, selections),
    [outfits, selections],
  );
  const resolvedById = useMemo(
    () => new Map(review.entries.map((entry) => [entry.selection.id, entry])),
    [review.entries],
  );
  const selectionById = useMemo(
    () => new Map(review.entries.map((entry) => [entry.selection.id, entry.selection])),
    [review.entries],
  );
  const tombstones = review.entries.filter((entry) => entry.status === 'missing');
  const canAdd = hasData && review.ready && !committing;

  const toggle = (outfitId: string, checked: boolean) => {
    if (committing) return;
    if (!checked) {
      setSelections((current) => current.filter((selection) => selection.id !== outfitId));
      return;
    }
    const next = addFromOutfitSelection(outfits, outfitId);
    if (next === null) return;
    setSelections((current) => (
      current.some((selection) => selection.id === outfitId) ? current : [...current, next]
    ));
  };

  const remove = (outfitId: string) => {
    if (committing) return;
    setSelections((current) => current.filter((selection) => selection.id !== outfitId));
  };

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-col">
      <div
        className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain pr-0.5"
        aria-busy={loading || refreshing || undefined}
      >
        {loading && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">Loading outfits…</p>
            {[1, 2, 3].map((index) => (
              <Skeleton key={index} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        )}

        {!hasData && !loading && isError && (
          <Alert variant="destructive" className="mb-3">
            <AlertDescription>
              <span className="flex min-w-0 items-start gap-2">
                <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                  We could not load your outfits.
                </span>
              </span>
            </AlertDescription>
          </Alert>
        )}

        {hasData && isError && (
          <Alert variant="destructive" className="mb-3">
            <AlertDescription>
              <span className="flex min-w-0 items-start gap-2">
                <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                  We could not refresh your outfits. Showing the last loaded list.
                </span>
              </span>
            </AlertDescription>
          </Alert>
        )}

        {refreshing && (
          <p role="status" className="mb-2 text-xs text-muted-foreground">Refreshing outfits…</p>
        )}

        {(!hasData || isError) && (
          <div className="mb-3">
            <Button
              type="button"
              variant="outline"
              disabled={committing}
              onClick={() => {
                if (!committing) void refetch();
              }}
            >
              Try again
            </Button>
          </div>
        )}

        {hasData && outfits.length === 0 && (
          <div role="status" className="rounded-lg border p-3 text-sm">
            <p className="font-medium">No outfits yet.</p>
            <p className="mt-1 text-muted-foreground">
              Outfits are saved in Fitting Room Compose with Save outfit. Save a combination there, then return here.
            </p>
          </div>
        )}

        {hasData && (rows.length > 0 || tombstones.length > 0) && (
          <div role="group" aria-label="Saved outfits" className="grid w-full min-w-0 gap-2">
            {rows.map(({ outfit, info, ordinalLabel }, index) => {
              const resolved = resolvedById.get(outfit.id);
              const selection = selectionById.get(outfit.id);
              const checked = selection !== undefined;
              const reviewedUnavailable = checked && resolved?.status !== 'eligible';
              const unavailable = !info.eligible || reviewedUnavailable;
              const disabled = committing || unavailable;
              const displayName = selection?.displayName ?? info.name;
              const displayOrdinal = selection ? selection.ordinalLabel : ordinalLabel;
              const countLabel = wordedMembers(selection ? selection.memberIds.length : info.count);
              const reason = checked ? resolved?.reason ?? null : info.reason;
              const reasonId = reason === null ? undefined : `${idPrefix}-reason-${index}`;
              const ariaLabel = selectionLabel(
                displayName,
                countLabel,
                !unavailable,
                checked,
                displayOrdinal,
              );
              const coverState = outfitCoverState(outfit);
              const lookImage = getOutfitLookImage(outfit.look);
              const selectionName = displayOrdinal === null
                ? displayName
                : `${displayOrdinal}, ${displayName}`;
              return (
                <div
                  key={outfit.id}
                  data-testid={`add-from-outfit-option-${outfit.id}`}
                  data-selected={checked || undefined}
                  className={cn(
                    'min-w-0 rounded-lg border bg-transparent text-left text-sm font-normal',
                    checked ? 'border-primary bg-muted/40' : 'border-input',
                  )}
                >
                  <label
                    className={cn(
                      'flex min-h-14 w-full min-w-0 max-w-full items-center gap-3 p-2',
                      disabled ? 'cursor-not-allowed' : 'cursor-pointer',
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={(next) => toggle(outfit.id, next)}
                      disabled={disabled}
                      aria-disabled={disabled || undefined}
                      aria-label={ariaLabel}
                      aria-describedby={reasonId}
                      className={cn(
                        'size-11 min-h-11 min-w-11 shrink-0 rounded-md',
                        'disabled:cursor-not-allowed disabled:opacity-70',
                      )}
                    />
                    <span className="flex h-16 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
                      {coverState === 'look' && lookImage ? (
                        <CachedImage
                          src={lookImage.src}
                          cacheKey={lookImage.cacheKey}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : coverState === 'generating' ? (
                        <span aria-hidden="true" className="h-full w-full animate-pulse bg-muted" />
                      ) : (
                        <OutfitCoverPlaceholder compact />
                      )}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      {displayOrdinal !== null && (
                        <span className="text-xs font-medium text-muted-foreground">{displayOrdinal}</span>
                      )}
                      <span
                        data-bounded-title
                        className="line-clamp-2 min-w-0 break-words text-sm font-medium leading-5 [overflow-wrap:anywhere]"
                      >
                        {displayName}
                      </span>
                      <span className="text-xs text-muted-foreground">{countLabel}</span>
                      {checked && (
                        <span className="flex">
                          <Badge variant="secondary">
                            <Check aria-hidden="true" />
                            Selected
                          </Badge>
                        </span>
                      )}
                      {reason !== null && (
                        <span
                          id={reasonId}
                          className="text-xs font-medium text-destructive [overflow-wrap:anywhere]"
                        >
                          {reason}
                        </span>
                      )}
                    </span>
                  </label>
                  {checked && (
                    <div className="flex justify-end px-2 pb-2">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={committing}
                        aria-label={`Remove ${selectionName} from selection`}
                        aria-describedby={reasonId}
                        onClick={() => remove(outfit.id)}
                      >
                        Remove
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
            {tombstones.map(({ selection }, index) => {
              const reasonId = `${idPrefix}-removed-reason-${index}`;
              const nameWithOrdinal = selection.ordinalLabel === null
                ? selection.displayName
                : `${selection.ordinalLabel}, ${selection.displayName}`;
              return (
                <div
                  key={`missing-${selection.id}`}
                  data-testid={`add-from-outfit-removed-${selection.id}`}
                  data-selected="true"
                  className="min-w-0 rounded-lg border border-dashed border-destructive/40 bg-muted/20 text-left text-sm"
                >
                  <div className="flex min-h-14 min-w-0 items-center gap-3 p-2">
                    <span
                      aria-hidden="true"
                      className="flex size-11 shrink-0 items-center justify-center rounded-md border"
                    >
                      <TriangleAlert className="size-5" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      {selection.ordinalLabel !== null && (
                        <span className="text-xs font-medium text-muted-foreground">
                          {selection.ordinalLabel}
                        </span>
                      )}
                      <span
                        data-bounded-title
                        className="line-clamp-2 min-w-0 break-words text-sm font-medium leading-5 [overflow-wrap:anywhere]"
                      >
                        {selection.displayName}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {wordedMembers(selection.memberIds.length)}
                      </span>
                      <span className="flex">
                        <Badge variant="secondary">
                          <Check aria-hidden="true" />
                          Selected
                        </Badge>
                      </span>
                      <span
                        id={reasonId}
                        className="text-xs font-medium text-destructive [overflow-wrap:anywhere]"
                      >
                        This outfit is no longer in your saved outfits.
                      </span>
                    </span>
                  </div>
                  <div className="flex justify-end px-2 pb-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={committing}
                      aria-label={`Remove ${nameWithOrdinal} from selection`}
                      aria-describedby={reasonId}
                      onClick={() => remove(selection.id)}
                    >
                      Remove
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="sticky bottom-0 z-10 mt-2 shrink-0 border-t bg-background pt-3">
        <p className="text-xs text-muted-foreground">
          {STAGING_COPY}
        </p>
        <p
          role="status"
          aria-live="polite"
          data-testid="add-from-outfit-summary"
          className="mt-2 text-xs font-medium text-foreground"
        >
          {summaryLabel(review.checkedCount, review.uniquePieceCount)}
        </p>
        {errorMessage && (
          <Alert variant="destructive" className="mt-2">
            <AlertDescription>
              <span className="flex min-w-0 items-start gap-2">
                <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">{errorMessage}</span>
              </span>
            </AlertDescription>
          </Alert>
        )}
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={committing}
            onClick={() => { if (!committing) onCancel(); }}
          >
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!canAdd}
            onClick={() => {
              if (!canAdd || review.submission === null) return;
              onAdd({
                memberIds: [...review.submission.memberIds],
                outfits: review.submission.outfits.map((outfit) => ({
                  ...outfit,
                  memberIds: [...outfit.memberIds],
                })),
              });
            }}
          >
            {committing ? 'Adding…' : 'Add'}
          </Button>
        </div>
      </div>
    </div>
  );
}
