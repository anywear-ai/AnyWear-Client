import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogTitle } from '@/components/ui/dialog';
import MutedDialogContent from '@/components/wardrobe/MutedDialogContent';
import { useState } from 'react';
import { usePatchOutfitsId, useDeleteOutfitsId } from '../../api/endpoints/outfits/outfits';
import type { GetOutfits200OutfitsItem } from '../../api/model/getOutfits200OutfitsItem';
import { getHttpStatus } from '../../lib/errors';
import {
  fenceUnknownDelete,
  forgetOutfitLookImage,
  imageDeleteOutcome,
  outfitLookCacheKeys,
} from '../../lib/imageCacheCleanup';
import { outfitHasActiveGeneration } from '../../lib/outfit-look';
import {
  generationInProgressRefusal,
  runningTryOnClause,
  type RunningGeneration,
} from '../../lib/generationInProgress';

/**
 * Issue 334 — deleting an outfit removes the outfit, and nothing else.
 *
 * The copy says what actually happens: the card goes, the looks stay. It no
 * longer claims records or images are deleted, and it states how many try-on
 * records the outfit already has because that is the fact the user is weighing.
 * A true zero needs no number; a count the Service could not resolve keeps the
 * wording without inventing one.
 */
function deleteConfirmationCopy(outfit: GetOutfits200OutfitsItem): string {
  const count = outfit.generationCount;
  if (typeof count === 'number' && count > 0) {
    const records = count === 1 ? '1 try-on record' : `${count} try-on records`;
    return `Delete this outfit? It has ${records}. Its looks stay in your history. This cannot be undone.`;
  }
  if (count === 0) return 'Delete this outfit? Its looks stay in your history. This cannot be undone.';
  return 'Delete this outfit? Its looks stay in your history. This cannot be undone.';
}

/**
 * Issue 332/350 — the delete refuses while a try-on is running. The control is
 * disabled rather than offering a "delete anyway": the refusal costs nothing and
 * succeeds once the attempt settles, so forcing it is never the answer. The
 * sentence names the outfit and the attempt's status, read from the outfit's own
 * `latestGeneration`, so the person knows which attempt to wait for.
 */
function runningTryOnOf(outfit: GetOutfits200OutfitsItem): RunningGeneration {
  return {
    outfitName: outfit.name ?? null,
    status: outfit.latestGeneration?.status ?? null,
  };
}

/**
 * Issue 332 — a rename the Service refuses must be shown, not swallowed.
 *
 * The one refusal this delivery adds is the frozen-membership `400`: a build that
 * still sends `wearable_item_ids` gets `VALIDATION_ERROR` with the key named in
 * `details[].message`. The sentence states that the members cannot be changed, so
 * the user learns the rule rather than seeing "save failed".
 */
function describeOutfitSaveFailure(error: unknown): string {
  const status = getHttpStatus(error);
  if (status === 400) {
    return 'This outfit\'s items cannot be changed after it is created. Only the name can be saved; start a new try-on to use a different set of items.';
  }
  if (status === 404) return 'This outfit no longer exists.';
  if (typeof status === 'number') return `Save failed with status ${status}.`;
  return 'Save failed.';
}

/** The sentence a refused delete leaves beside its control. */
function describeOutfitDeleteFailure(error: unknown): string {
  const status = getHttpStatus(error);
  if (status === 409) {
    return generationInProgressRefusal(error, { fallbackName: 'This outfit', target: 'outfit' });
  }
  if (status === 404) return 'This outfit no longer exists.';
  if (typeof status === 'number') return `Delete failed with status ${status}.`;
  return 'Delete failed.';
}

interface OutfitModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  /** The saved outfit, so the page can offer the confirmed look action right after a save. */
  onSaved?: (outfit: { id: string; name?: string | null }) => void;
  /** A delete the Service completed. */
  onNotice?: (notice: { deletedOutfit: true }) => void;
  outfit?: GetOutfits200OutfitsItem;
}

/**
 * Issue 313 — the saved-outfit dialog, and only that.
 *
 * The creation mode is gone: an outfit is composed in the Fitting Room, where the
 * staged set and the base photo live. What is left is the pair of actions the
 * Wardrobe keeps — rename and delete — over a read-only member list that marks the
 * pieces now in the Storage Box. The patch body is `{ name }` alone, so the frozen
 * membership is the Service's rule enforced by this client's shape.
 */
export default function OutfitModal({ isOpen, onClose, onSuccess, onSaved, onNotice, outfit }: OutfitModalProps) {
  const [name, setName] = useState(outfit?.name ?? '');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteFailure, setDeleteFailure] = useState<string | null>(null);
  const [saveFailure, setSaveFailure] = useState<string | null>(null);

  const { mutate: updateOutfit, isPending: isUpdating } = usePatchOutfitsId();
  const { mutate: deleteOutfit, isPending: isDeleting } = useDeleteOutfitsId();

  const handleSubmit = () => {
    if (!outfit) return;
    setSaveFailure(null);
    updateOutfit(
      { id: outfit.id, data: { name: name.trim() || undefined } },
      {
        onSuccess: (saved) => {
          onSuccess();
          onSaved?.(saved);
          onClose();
        },
        onError: (error: unknown) => setSaveFailure(describeOutfitSaveFailure(error)),
      },
    );
  };

  const handleDelete = () => {
    if (!outfit) return;
    setDeleteFailure(null);
    // The look's cache entry is keyed by the generation that produced it, and
    // the deleted outfit is the only thing that names that key.
    const lookGenerationId = outfit.look?.generationId ?? null;
    deleteOutfit(
      { id: outfit.id },
      {
        onSuccess: () => {
          void forgetOutfitLookImage(lookGenerationId);
          onNotice?.({ deletedOutfit: true });
          onSuccess();
          onClose();
        },
        onError: (error: unknown) => {
          const status = getHttpStatus(error);
          // A 404 is already deleted; that is a removal, not a failure.
          if (status === 404) {
            void forgetOutfitLookImage(lookGenerationId);
            onNotice?.({ deletedOutfit: true });
            onSuccess();
            onClose();
            return;
          }
          // No response at all may still have committed: fence the look's key
          // rather than leaving a copy a late download could revive.
          if (imageDeleteOutcome(error) === 'unknown') {
            void fenceUnknownDelete(outfitLookCacheKeys(lookGenerationId));
          }
          setDeleteFailure(describeOutfitDeleteFailure(error));
        },
      },
    );
  };

  const isPending = isUpdating || isDeleting;
  const submitLabel = isUpdating ? 'Saving...' : 'Save Changes';
  const tryOnIsRunning = !!outfit && outfitHasActiveGeneration(outfit);
  const confirmationCopy = outfit ? deleteConfirmationCopy(outfit) : '';
  // Issue 350 — the disabled control's sentence names the outfit and the running
  // attempt, so the person knows which try-on to wait for.
  const tryOnBlocker = outfit && tryOnIsRunning
    ? `${runningTryOnClause(runningTryOnOf(outfit), 'This outfit')}. Wait for it to finish, then delete the outfit.`
    : '';
  const members = outfit?.wearableItems ?? [];

  if (!outfit) return null;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !isPending) onClose(); }}>
      <MutedDialogContent
        className="max-h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] overflow-y-auto bg-background p-5 sm:max-w-lg sm:p-6"
        showCloseButton={false}
      >
          <div className="flex items-center justify-between mb-4">
            <DialogTitle className="text-lg font-semibold text-foreground">
              Edit Outfit
            </DialogTitle>
            <DialogClose disabled={isPending} render={<Button type="button" className="text-muted-foreground hover:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring" />}>
              <span className="sr-only">Close</span>
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </DialogClose>
          </div>

          <div className="mb-4">
            <label htmlFor="outfit-dialog-name" className="block text-sm font-medium text-muted-foreground mb-1">Outfit Name (optional)</label>
            <Input
              type="text"
              id="outfit-dialog-name"
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Weekend Casual"
              className="w-full px-3 py-2 border border-border rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-ring focus:border-primary"
            />
          </div>

          <div className="mb-4">
            <div id="outfit-dialog-members-label" className="block text-sm font-medium text-muted-foreground mb-2">
              Items in this outfit ({members.length})
            </div>
            <p className="mb-2 text-xs text-muted-foreground">
              An outfit's items are fixed when it is created. Start a new try-on to use a different set.
            </p>
            <ul
              aria-labelledby="outfit-dialog-members-label"
              className="max-h-64 overflow-y-auto space-y-1 border border-border rounded-lg p-2"
            >
              {members.length === 0 ? (
                <li className="py-4 text-center text-sm text-muted-foreground">This outfit has no items.</li>
              ) : (
                members.map((item) => (
                  <li key={item.id} data-testid="outfit-member" className="flex items-center gap-3 rounded-lg p-2 text-sm">
                    <span className="min-w-0 flex-1 truncate">{item.name || item.category || 'Unknown'}</span>
                    {item.archivedAt && (
                      <span
                        data-testid="outfit-member-archived"
                        className="inline-flex flex-shrink-0 items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
                      >
                        Archived
                      </span>
                    )}
                  </li>
                ))
              )}
            </ul>
          </div>

          {saveFailure && (
            <p role="alert" className="mb-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{saveFailure}</p>
          )}

          <div className="flex justify-between items-center">
            {showDeleteConfirm ? (
              <div className="flex flex-col gap-1">
                <span className="text-sm text-destructive">{confirmationCopy}</span>
                {tryOnIsRunning && (
                  <span className="text-sm text-destructive">{tryOnBlocker}</span>
                )}
                <div className="flex items-center gap-2">
                  <Button
                    onClick={handleDelete}
                    disabled={isPending || tryOnIsRunning}
                    className="px-3 py-1.5 text-sm font-medium text-primary-foreground bg-destructive rounded-lg hover:bg-destructive focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isDeleting ? 'Deleting...' : 'Confirm'}
                  </Button>
                  <Button
                    disabled={isPending}
                    onClick={() => setShowDeleteConfirm(false)}
                    className="px-3 py-1.5 text-sm font-medium text-muted-foreground bg-muted rounded-lg hover:bg-muted focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring"
                  >
                    Cancel
                  </Button>
                </div>
                {deleteFailure && (
                  <p role="alert" className="text-sm text-destructive">{deleteFailure}</p>
                )}
              </div>
            ) : (
              <Button
                disabled={isPending}
                onClick={() => {
                  setDeleteFailure(null);
                  setShowDeleteConfirm(true);
                }}
                className="px-3 py-1.5 text-sm font-medium text-destructive bg-destructive/10 rounded-lg hover:bg-destructive/15 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring"
              >
                Delete Outfit
              </Button>
            )}
            <div className="flex gap-3">
              <DialogClose disabled={isPending} render={<Button type="button" className="px-4 py-2 text-sm font-medium text-muted-foreground bg-muted rounded-lg hover:bg-muted focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring" />}>
                Cancel
              </DialogClose>
              <Button
                onClick={handleSubmit}
                disabled={isPending}
                className="px-4 py-2 text-sm font-medium text-primary-foreground bg-primary rounded-lg hover:bg-primary/90 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {submitLabel}
              </Button>
            </div>
          </div>
      </MutedDialogContent>
    </Dialog>
  );
}
