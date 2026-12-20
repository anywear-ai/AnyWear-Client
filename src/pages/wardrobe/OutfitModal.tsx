import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import { DialogClose } from '@/components/ui/dialog';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Item, ItemContent, ItemTitle } from '@/components/ui/item';
import { useEffect, useRef, useState } from 'react';
import { AppDialog } from '@/mobile/ResponsiveOverlay';
import { useProtectedRouteLeave } from '@/mobile/navigationGuard';
import CachedImage from '../../components/CachedImage';
import OutfitCoverPlaceholder from '../../components/OutfitCoverPlaceholder';
import OutfitLookBadge from '../../components/OutfitLookBadge';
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
  classifyOutfitLookAction,
  deriveOutfitLookMedia,
  LOOK_MEDIA_CAPTIONS,
  type LocalLookState,
} from '../../lib/outfit-look';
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

/**
 * The truthful status sentence for the Look section. The approved action label is
 * decided separately by `classifyOutfitLookAction`.
 */
function lookStatusText(state: string, lookStatusUnavailable: boolean): string | null {
  switch (state) {
    case 'submitting':
      return 'Starting the look…';
    case 'accepted':
      return lookStatusUnavailable
        ? 'Look started; status unavailable'
        : 'Look started — checking status…';
    case 'unresolved':
      return 'Look request not confirmed — checking status.';
    case 'unknown':
      return 'Look status unavailable. Refresh to check again.';
    case 'active':
      return 'Generating…';
    default:
      return null;
  }
}

interface OutfitModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  /** A delete the Service completed. */
  onNotice?: (notice: { deletedOutfit: true }) => void;
  outfit?: GetOutfits200OutfitsItem;
  /** Page-owned request state for this outfit's look. */
  lookState?: LocalLookState;
  /** True once an accepted look's authoritative status read has failed. */
  lookStatusUnavailable?: boolean;
  /** Hand-off to the standalone 1-credit confirmation; closes this editor first. */
  onRequestLook?: (outfit: GetOutfits200OutfitsItem) => void;
  /** Reopen the same unresolved confirmation (same request key) for recovery. */
  onRecoverLook?: (outfitId: string) => void;
  /** Bumped when an idle confirmation is dismissed and this editor reopens. */
  returnFocusToken?: number;
  /** The desktop Dialog, or the phone full-page route surface reusing the same editor. */
  surface?: 'dialog' | 'page';
}

/**
 * Issue 313/510 — the saved-outfit dialog.
 *
 * The creation mode is gone: an outfit is composed in the Fitting Room. What is
 * left is rename/delete over a read-only member list, plus the Look section that
 * now owns the single Wardrobe look-generation entry (`New look`, `Generate look`
 * or `Retry`, decided by the pure classifier from the live row). The patch body is
 * `{ name }` alone, and a successful rename never opens the confirmation.
 */
export default function OutfitModal({
  isOpen,
  onClose,
  onSuccess,
  onNotice,
  outfit,
  lookState = 'idle',
  lookStatusUnavailable = false,
  onRequestLook,
  onRecoverLook,
  returnFocusToken = 0,
  surface = 'dialog',
}: OutfitModalProps) {
  const [name, setName] = useState(outfit?.name ?? '');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleteFailure, setDeleteFailure] = useState<string | null>(null);
  const [saveFailure, setSaveFailure] = useState<string | null>(null);
  // The resolved src+generation whose real image failed to load. Comparing it to
  // the current key resets the failure when either source or generation changes.
  const [imageFailedKey, setImageFailedKey] = useState<string | null>(null);
  const lookActionRef = useRef<HTMLButtonElement | null>(null);
  const lookHeadingRef = useRef<HTMLHeadingElement | null>(null);

  const { mutate: updateOutfit, isPending: isUpdating } = usePatchOutfitsId();
  const { mutate: deleteOutfit, isPending: isDeleting } = useDeleteOutfitsId();
  const isPending = isUpdating || isDeleting;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Full-page phone saves/deletes refuse Top Back/links/Android Back until they
  // settle; desktop Dialog keeps its existing close guard only.
  useProtectedRouteLeave(surface === 'page' && isPending, 'outfit-page-pending');

  // A dismissed confirmation asks the reopened editor to put focus back on the
  // Look action, or on the Look heading when the refreshed state no longer offers
  // that action.
  useEffect(() => {
    if (!isOpen || returnFocusToken === 0) return;
    const timer = window.setTimeout(() => {
      const action = lookActionRef.current;
      if (action && !action.disabled) action.focus();
      else lookHeadingRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [isOpen, returnFocusToken]);

  const handleSubmit = () => {
    if (!outfit) return;
    setSaveFailure(null);
    updateOutfit(
      { id: outfit.id, data: { name: name.trim() || undefined } },
      {
        onSuccess: () => {
          // A rename is only a name save: refresh the row and close. It never
          // opens the look confirmation.
          if (!mountedRef.current) return;
          onSuccess();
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
          if (!mountedRef.current) return;
          onNotice?.({ deletedOutfit: true });
          onSuccess();
          onClose();
        },
        onError: (error: unknown) => {
          const status = getHttpStatus(error);
          // A 404 is already deleted; that is a removal, not a failure.
          if (status === 404) {
            void forgetOutfitLookImage(lookGenerationId);
            if (!mountedRef.current) return;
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

  if (!outfit) return null;

  const submitLabel = isUpdating ? 'Saving...' : 'Save Changes';
  const tryOnIsRunning = outfitHasActiveGeneration(outfit);
  const confirmationCopy = deleteConfirmationCopy(outfit);
  // Issue 350 — the disabled control's sentence names the outfit and the running
  // attempt, so the person knows which try-on to wait for.
  const tryOnBlocker = tryOnIsRunning
    ? `${runningTryOnClause(runningTryOnOf(outfit), 'This outfit')}. Wait for it to finish, then delete the outfit.`
    : '';
  const members = outfit.wearableItems ?? [];

  const decision = classifyOutfitLookAction(outfit, lookState);
  const media = deriveOutfitLookMedia(outfit, lookState);
  const imageKey = media.image ? `${media.image.cacheKey}|${media.image.src}` : null;
  const imageLoadFailed = imageKey !== null && imageFailedKey === imageKey;
  const showImage = media.image !== null && !imageLoadFailed;
  // An older signed look keeps its explicit "Last completed look" label; a
  // runtime load failure replaces it with the truthful unavailable context.
  const mediaCaption = imageLoadFailed
    ? LOOK_MEDIA_CAPTIONS.imageUnavailable
    : media.caption;
  const statusText = lookStatusText(decision.state, lookStatusUnavailable);
  const displayName = outfit.name || 'Untitled Outfit';
  const draftDirty = name.trim() !== (outfit.name ?? '').trim();
  const lookDisabled = draftDirty || isPending || showDeleteConfirm;
  const showFailedBadge = decision.state === 'failed';
  const showActiveBadge = decision.state === 'active'
    && (decision.latestStatus === 'Pending' || decision.latestStatus === 'Processing');

  const footer = (
        <div className="flex w-full flex-wrap items-start justify-between gap-3">
          {showDeleteConfirm ? (
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-sm text-destructive break-words [overflow-wrap:anywhere]">{confirmationCopy}</span>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="destructive"
                  onClick={handleDelete}
                  disabled={isPending || tryOnIsRunning}
                >
                  {isDeleting ? 'Deleting...' : 'Confirm'}
                </Button>
                <Button
                  variant="outline"
                  disabled={isPending}
                  onClick={() => setShowDeleteConfirm(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button
              variant="destructive"
              disabled={isPending}
              onClick={() => {
                setDeleteFailure(null);
                setShowDeleteConfirm(true);
              }}
            >
              Delete Outfit
            </Button>
          )}
          <div className="flex shrink-0 flex-wrap gap-3">
            {surface === 'page' ? (
              <Button variant="outline" disabled={isPending} onClick={() => { if (!isPending) onClose(); }}>
                Cancel
              </Button>
            ) : (
              <DialogClose disabled={isPending} render={<Button variant="outline" />}>
                Cancel
              </DialogClose>
            )}
            <Button
              onClick={handleSubmit}
              disabled={isPending}
            >
              {submitLabel}
            </Button>
          </div>
        </div>
  );

  const body = (
    <>
          <Field>
            <FieldLabel htmlFor="outfit-dialog-name">Outfit Name (optional)</FieldLabel>
            <Input
              type="text"
              id="outfit-dialog-name"
              maxLength={200}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Weekend Casual"
            />
          </Field>

          <section
            aria-labelledby="outfit-dialog-look-heading"
            data-testid="outfit-look-section"
            className="mt-4 min-w-0"
          >
            <h3
              id="outfit-dialog-look-heading"
              ref={lookHeadingRef}
              tabIndex={-1}
              className="text-sm font-medium outline-none"
            >
              Look
            </h3>
            <div className="mt-2 flex min-w-0 items-start gap-3">
              <div
                data-testid="outfit-look-preview"
                className="h-20 w-16 shrink-0 overflow-hidden rounded-md border bg-muted"
              >
                {showImage && media.image ? (
                  <CachedImage
                    src={media.image.src}
                    cacheKey={media.image.cacheKey}
                    alt={media.current
                      ? `Look for ${displayName}`
                      : `Last completed look for ${displayName}`}
                    data-testid="outfit-look-thumbnail"
                    className="h-full w-full object-cover"
                    onError={() => setImageFailedKey(imageKey)}
                  />
                ) : (
                  <OutfitCoverPlaceholder compact />
                )}
              </div>
              <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                {mediaCaption && (
                  <p
                    data-testid="outfit-look-caption"
                    className="min-w-0 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]"
                  >
                    {mediaCaption}
                  </p>
                )}
                <div className="flex min-w-0 flex-wrap items-center gap-1">
                  {showFailedBadge && <OutfitLookBadge status="Failed" />}
                  {showActiveBadge && <OutfitLookBadge status={decision.latestStatus} />}
                  {statusText && (
                    <p
                      data-testid="outfit-look-status"
                      className="min-w-0 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]"
                    >
                      {statusText}
                    </p>
                  )}
                </div>
                {decision.action && (
                  <Button
                    ref={lookActionRef}
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="outfit-look-action"
                    disabled={lookDisabled}
                    onClick={() => onRequestLook?.(outfit)}
                  >
                    {decision.action}
                  </Button>
                )}
                {decision.action && draftDirty && (
                  <p
                    data-testid="outfit-look-draft-guidance"
                    className="min-w-0 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]"
                  >
                    Save or discard your name change before generating a look.
                  </p>
                )}
                {lookState === 'unresolved' && onRecoverLook && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="outfit-look-recovery"
                    disabled={isPending || showDeleteConfirm}
                    onClick={() => onRecoverLook(outfit.id)}
                  >
                    Review look request
                  </Button>
                )}
              </div>
            </div>
          </section>

          {showDeleteConfirm && (tryOnIsRunning || deleteFailure) && (
            <div className="mt-4 min-w-0 space-y-2" data-testid="outfit-delete-copy">
              {tryOnIsRunning && (
                <p
                  data-testid="outfit-delete-blocker"
                  className="min-w-0 break-words text-sm text-destructive [overflow-wrap:anywhere]"
                >
                  {tryOnBlocker}
                </p>
              )}
              {deleteFailure && (
                <Alert variant="destructive">
                  <AlertDescription className="break-words [overflow-wrap:anywhere]">{deleteFailure}</AlertDescription>
                </Alert>
              )}
            </div>
          )}

          <div className="mt-4 min-w-0">
            <div id="outfit-dialog-members-label" className="text-sm font-medium">
              Items in this outfit ({members.length})
            </div>
            <p className="mb-2 text-xs text-muted-foreground">
              An outfit's items are fixed when it is created. Start a new try-on to use a different set.
            </p>
            <ul
              aria-labelledby="outfit-dialog-members-label"
              className="max-h-64 space-y-1 overflow-y-auto"
            >
              {members.length === 0 ? (
                <li className="py-4 text-center text-sm text-muted-foreground">This outfit has no items.</li>
              ) : (
                members.map((item) => (
                  <li key={item.id} data-testid="outfit-member">
                    <Item variant="outline">
                      <ItemContent className="min-w-0">
                        <div data-bounded-title className="min-w-0 flex-1">
                          <ItemTitle className="w-full min-w-0">
                            <span className="block w-full min-w-0 truncate">
                              {item.name || item.category || 'Unknown'}
                            </span>
                          </ItemTitle>
                        </div>
                      </ItemContent>
                      {item.archivedAt && (
                        <span data-testid="outfit-member-archived" className="shrink-0">
                          <Badge variant="secondary">Archived</Badge>
                        </span>
                      )}
                    </Item>
                  </li>
                ))
              )}
            </ul>
          </div>

          {saveFailure && (
            <Alert variant="destructive">
              <AlertDescription>{saveFailure}</AlertDescription>
            </Alert>
          )}
    </>
  );

  if (surface === 'page') {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        <div>
          <p className="text-sm font-medium text-primary">Wardrobe</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Edit Outfit</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Rename this outfit, review its items, or delete it.
          </p>
        </div>
        {body}
        <div className="border-t pt-4">{footer}</div>
      </div>
    );
  }

  return (
    <AppDialog
      open={isOpen}
      onOpenChange={(open) => { if (!open && !isPending) onClose(); }}
      title="Edit Outfit"
      description="Rename this outfit, review its items, or delete it."
      footer={footer}
    >
      {body}
    </AppDialog>
  );
}
