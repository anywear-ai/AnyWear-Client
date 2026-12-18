import { useRef } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import { DialogClose } from '@/components/ui/dialog';
import { Item, ItemActions, ItemContent, ItemTitle } from '@/components/ui/item';
import { AppDialog } from '@/mobile/ResponsiveOverlay';
import type { GetWardrobeItemsItemIdDependentOutfits200OutfitsItem } from '../../api/model/getWardrobeItemsItemIdDependentOutfits200OutfitsItem';

interface DeleteItemDialogProps {
  isOpen: boolean;
  /** The item's generated name, its category, or neither. */
  itemName?: string | null;
  itemCategory?: string | null;
  /**
   * The outfits this delete removes with the item, already paged to the Service's
   * exact `total` (issue 332). Null while the preview is still loading or after it
   * failed: the confirm control stays disabled until the whole list is present,
   * because a truncated page could hide an outfit the user is about to lose.
   */
  dependentOutfits: GetWardrobeItemsItemIdDependentOutfits200OutfitsItem[] | null;
  /** The Service's exact dependency count; confirmation needs every entry. */
  dependentTotal: number | null;
  /** Whether the dependency preview failed to load; the confirm control stays disabled. */
  previewFailed: boolean;
  /** Whether the DELETE is out; the panel stays up and cannot be dismissed. */
  isSubmitting: boolean;
  /** The refused delete's sentence, rendered beside the control that sent it. */
  failureMessage?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
  onRetryPreview: () => void;
}

/** The named thing in the body: the item's own name, then its category, then the neutral word. */
function itemLabel(itemName?: string | null, itemCategory?: string | null): string {
  return itemName || itemCategory || 'This item';
}

/** The one paragraph that states what the delete removes and what it keeps. */
function confirmationCopy(label: string, count: number): string {
  const outfits = count === 1 ? '1 outfit' : `${count} outfits`;
  return `Deleting ${label} also deletes ${outfits}: the saved combinations are removed. Their try-on records and images stay in your history. This cannot be undone.`;
}

/**
 * The Storage Box card's delete confirmation, rendered by the page rather than a
 * host script dialog, so the browser, Windows, macOS and Android builds all ask
 * the same question and all paint the same refusal.
 *
 * Issue 332 — the panel is a preview, not a warning after the fact. It lists every
 * outfit that goes with the item and each one's existing try-on count, it cannot
 * confirm until the preview has paged to the Service's exact `total`, and any
 * outfit with a running try-on disables confirmation outright. There is no
 * "delete anyway": the Service refuses in that case anyway, and the same request
 * succeeds once the attempt settles.
 *
 * Nothing is sent while this is open: `Delete permanently` is the only action that
 * issues the request, and `Cancel`, the backdrop and Escape all close without one.
 */
export default function DeleteItemDialog({
  isOpen,
  itemName,
  itemCategory,
  dependentOutfits,
  dependentTotal,
  previewFailed,
  isSubmitting,
  failureMessage,
  onCancel,
  onConfirm,
  onRetryPreview,
}: DeleteItemDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const label = itemLabel(itemName, itemCategory);
  const outfits = dependentOutfits ?? [];
  const total = dependentTotal ?? 0;
  // The preview is complete only when every dependent outfit the Service counts
  // is present; until then the user cannot have seen what goes.
  const previewComplete = !previewFailed && dependentTotal !== null
    && dependentOutfits !== null && outfits.length === total;
  const runningTryOn = outfits.find((outfit) => outfit.hasActiveGeneration) ?? null;
  const canConfirm = previewComplete && !runningTryOn && !isSubmitting;
  // Variable item names live in bounded wrapping body copy, never in the fixed
  // dialog chrome where a long legacy name could squeeze the close control.
  const detail = previewFailed
    ? `The outfits that use ${label} could not be listed, so this delete cannot continue.`
    : previewComplete
      ? total === 0
        ? `${label} will be removed from the Storage Box. This cannot be undone.`
        : confirmationCopy(label, total)
      : `Reading the outfits that use ${label}...`;

  return (
    <AppDialog
      open={isOpen}
      onOpenChange={(open) => { if (!open && !isSubmitting) onCancel(); }}
      title="Delete this item permanently?"
      description="This removes the item and the outfits saved with it. Their try-on history stays."
      initialFocus={cancelRef}
      footer={(
        <>
          <DialogClose ref={cancelRef} disabled={isSubmitting} render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button type="button" variant="destructive" onClick={onConfirm} disabled={!canConfirm}>
            {isSubmitting ? 'Deleting...' : 'Delete permanently'}
          </Button>
        </>
      )}
    >
        <p
          data-testid="delete-item-detail"
          className="min-w-0 break-words text-sm text-muted-foreground [overflow-wrap:anywhere]"
        >
          {detail}
        </p>

        {previewFailed && (
          <Alert variant="destructive">
            <AlertDescription>
              The affected outfits could not be read, so nothing can be deleted yet.
            </AlertDescription>
            <Button
              type="button"
              onClick={onRetryPreview}
              variant="outline"
              size="sm"
              disabled={isSubmitting}
            >
              Try again
            </Button>
          </Alert>
        )}

        {previewComplete && outfits.length > 0 && (
          <ul data-testid="dependent-outfits" className="max-h-56 space-y-1 overflow-y-auto">
            {outfits.map((outfit) => (
              <li key={outfit.id} data-testid="dependent-outfit">
                <Item variant="outline">
                  <ItemContent className="min-w-0">
                    <div data-bounded-title className="min-w-0 flex-1">
                      <ItemTitle className="w-full min-w-0">
                        <span className="block w-full min-w-0 truncate">
                          {outfit.name || 'Untitled outfit'}
                        </span>
                      </ItemTitle>
                    </div>
                  </ItemContent>
                  <ItemActions className="shrink-0">
                    <span data-testid="dependent-outfit-record-count">
                      {outfit.generationCount === 1 ? '1 try-on' : `${outfit.generationCount} try-ons`}
                    </span>
                    {outfit.hasActiveGeneration && (
                      <Badge variant="secondary">Running</Badge>
                    )}
                  </ItemActions>
                </Item>
              </li>
            ))}
          </ul>
        )}

        {runningTryOn && (
          <Alert data-testid="running-try-on-notice" role="status">
            <AlertDescription className="break-words [overflow-wrap:anywhere]">
              {runningTryOn.name || 'An outfit in this list'} has a try-on still running. Wait for it to
              finish, then delete this item. There is no way to delete it now.
            </AlertDescription>
          </Alert>
        )}

        {failureMessage && (
          <Alert variant="destructive">
            <AlertDescription className="break-words [overflow-wrap:anywhere]">{failureMessage}</AlertDescription>
          </Alert>
        )}

    </AppDialog>
  );
}
