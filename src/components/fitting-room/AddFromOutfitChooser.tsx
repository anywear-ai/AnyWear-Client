import { useId, useState } from 'react';
import { Check, TriangleAlert } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Skeleton } from '@/components/ui/skeleton';
import CachedImage from '../CachedImage';
import OutfitCoverPlaceholder from '../OutfitCoverPlaceholder';
import { useGetOutfits } from '@/api/endpoints/outfits/outfits';
import type { GetOutfits200OutfitsItem } from '@/api/model/getOutfits200OutfitsItem';
import { addFromOutfitInfo } from '@/lib/addFromOutfit';
import { getOutfitLookImage } from '@/lib/image-utils';
import { outfitCoverState } from '@/lib/outfitCover';
import { cn } from '@/lib/utils';

export interface AddFromOutfitChooserProps {
  /** Called only by an eligible row's Add; never before Add is activated. */
  onAdd: (outfit: GetOutfits200OutfitsItem, memberIds: string[]) => void;
  onCancel: () => void;
  /** The bounded commit is in flight: rows, Add and Cancel are disabled. */
  committing: boolean;
  /** Definitive refusal or unknown-outcome feedback, shown in context. */
  errorMessage: string | null;
}

function wordedMembers(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

/**
 * Read-only saved-outfit chooser for Fitting Room Step 2. It reads only the
 * existing `GET /outfits` query, writes nothing until Add, keeps every row
 * visible (unavailable ones disabled with a reason), and exposes one official
 * `RadioGroup` single choice with no default.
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
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const idPrefix = useId();
  const outfits = data?.outfits ?? [];
  const loading = isLoading || (isFetching && data === undefined);
  const selectedOutfit = selectedId === null
    ? null
    : outfits.find((outfit) => outfit.id === selectedId) ?? null;
  const selectedInfo = selectedOutfit === null ? null : addFromOutfitInfo(selectedOutfit);
  const canAdd = selectedInfo !== null && selectedInfo.eligible && !committing;

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-col">
      <div
        className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain pr-0.5"
        aria-busy={loading || undefined}
      >
        {loading && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">Loading outfits…</p>
            {[1, 2, 3].map((index) => (
              <Skeleton key={index} className="h-16 w-full rounded-lg" />
            ))}
          </div>
        )}

        {!loading && isError && (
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

        {!loading && isError && (
          <div className="mb-3">
            <Button
              type="button"
              variant="outline"
              disabled={committing}
              onClick={() => { void refetch(); }}
            >
              Try again
            </Button>
          </div>
        )}

        {!loading && !isError && outfits.length === 0 && (
          <div role="status" className="rounded-lg border p-3 text-sm">
            <p className="font-medium">No outfits yet.</p>
            <p className="mt-1 text-muted-foreground">
              Outfits are saved in Fitting Room Compose with Save outfit. Save a combination there, then return here.
            </p>
          </div>
        )}

        {!loading && outfits.length > 0 && (
          <RadioGroup
            aria-label="Saved outfits"
            className="grid w-full min-w-0 gap-2"
            value={selectedId}
            onValueChange={(value) => {
              if (committing) return;
              if (typeof value === 'string') setSelectedId(value);
            }}
          >
            {outfits.map((outfit) => {
              const info = addFromOutfitInfo(outfit);
              const countLabel = wordedMembers(info.count);
              const selected = selectedId === outfit.id;
              const reasonId = `${idPrefix}-${outfit.id}-reason`;
              const coverState = outfitCoverState(outfit);
              const lookImage = getOutfitLookImage(outfit.look);
              const ariaLabel = info.eligible
                ? `${info.name}, ${countLabel}${selected ? ', Selected' : ''}`
                : `${info.name}, ${countLabel}, unavailable: ${info.reason}`;
              return (
                <label
                  key={outfit.id}
                  data-testid={`add-from-outfit-option-${outfit.id}`}
                  data-selected={selected || undefined}
                  className={cn(
                    'flex min-h-14 w-full min-w-0 max-w-full cursor-pointer items-center gap-3 rounded-lg border border-input bg-transparent p-2 text-left text-sm font-normal',
                    selected && 'border-primary bg-muted/40',
                    !info.eligible && 'cursor-not-allowed',
                  )}
                >
                  <RadioGroupItem
                    value={outfit.id}
                    disabled={!info.eligible || committing}
                    aria-label={ariaLabel}
                    aria-describedby={!info.eligible && info.reason !== null ? reasonId : undefined}
                    className={cn(
                      'flex size-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border-0 bg-transparent p-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-70 data-checked:border-transparent data-checked:bg-transparent data-checked:text-foreground',
                    )}
                    render={({ children, ...props }) => (
                      <span {...props}>
                      <span
                        aria-hidden="true"
                        className={cn(
                          'flex size-5 shrink-0 items-center justify-center rounded-full border',
                          selected ? 'border-primary bg-primary text-primary-foreground' : 'border-input',
                        )}
                      >
                        {selected && <Check className="size-3.5" />}
                      </span>
                        <span className="sr-only">{children}</span>
                      </span>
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
                        <span
                          data-bounded-title
                          className="line-clamp-2 min-w-0 break-words text-sm font-medium leading-5 [overflow-wrap:anywhere]"
                        >
                          {info.name}
                        </span>
                        <span className="text-xs text-muted-foreground">{countLabel}</span>
                        {selected && (
                          <span className="flex">
                            <Badge variant="secondary">
                              <Check aria-hidden="true" />
                              Selected
                            </Badge>
                          </span>
                        )}
                        {!info.eligible && info.reason !== null && (
                          <span id={reasonId} className="text-xs font-medium text-destructive [overflow-wrap:anywhere]">
                            {info.reason}
                          </span>
                        )}
                      </span>
                </label>
              );
            })}
          </RadioGroup>
        )}
      </div>

      <div className="sticky bottom-0 z-10 mt-2 shrink-0 border-t bg-background pt-3">
        <p className="text-xs text-muted-foreground">
          Keeps staged pieces and replaces your current selection.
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
              if (!canAdd || selectedOutfit === null || selectedInfo === null) return;
              onAdd(selectedOutfit, [...selectedInfo.memberIds]);
            }}
          >
            {committing ? 'Adding…' : 'Add'}
          </Button>
        </div>
      </div>
    </div>
  );
}
