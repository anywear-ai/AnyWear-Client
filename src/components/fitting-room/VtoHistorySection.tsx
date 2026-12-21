import { useCallback, useEffect, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import { Card, CardContent } from '@/components/ui/card';
import { SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { TrackedSelect as Select } from '@/mobile/TrackedSelect';
import { AppDialog } from '@/mobile/ResponsiveOverlay';
import { useAppMode } from '@/mobile/widthPolicy';
import { COARSE_TARGET } from '@/mobile/touch';
import useVtoHistory from '../../hooks/useVtoHistory';
import CachedImage from '../CachedImage';
import RatingWidget from './RatingWidget';
import { getErrorMessage } from '../../lib/errors';
import { getImageRendition } from '../../lib/image-utils';
import { cn } from '../../lib/utils';
import type { GetVtoGenerationsStatus } from '../../api/model/getVtoGenerationsStatus';
import type { GetVtoGenerations200GenerationsItem } from '../../api/model/getVtoGenerations200GenerationsItem';
import type { PostVtoGenerationsBody } from '../../api/model/postVtoGenerationsBody';
import type { VtoSettledStatus } from '../../lib/vtoHistoryStatus';

const RETRY_BLOCKED_REASON_ID = 'vto-retry-blocked-reason';
const RETRY_FAILURE_FALLBACK = 'Failed to retry this generation';

/** The only advanced settings the Service accepts; any other stored key fails the POST. */
const ADVANCED_SETTING_KEYS = ['size', 'seed'] as const;

function relativeTime(dateStr: string): string {
  const now = Date.now();
  const diff = now - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  const hrs = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  if (hrs < 24) return `${hrs}h ago`;
  if (days < 7) return `${days}d ago`;
  return new Date(dateStr).toLocaleDateString();
}

function wordedItemCount(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

function ErrorAlertText({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex min-w-0 items-start gap-2">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">{children}</span>
    </span>
  );
}

function statusBadgeVariant(status: string): 'secondary' | 'destructive' | 'outline' {
  return status === 'Complete' ? 'secondary' : status === 'Failed' ? 'destructive' : 'outline';
}

// The Service allowlists `size` and `seed` and rejects any other key before
// charging or enqueuing, so the stored object is copied key by key instead of
// forwarded as-is.
function forwardedAdvancedSettings(
  value: unknown,
): PostVtoGenerationsBody['advanced_settings'] | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const stored = value as Record<string, unknown>;
  const forwarded: Record<string, unknown> = {};
  for (const key of ADVANCED_SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(stored, key)) forwarded[key] = stored[key];
  }
  return Object.keys(forwarded).length > 0 ? forwarded : null;
}

/**
 * Rebuilds the POST body from what the failed row recorded.
 *
 * The history record keeps no base photo, so the page's current effective
 * selection supplies `base_photo_id`; it keeps no outfit, so `outfit_id` and
 * `outfit_name` are never sent and the Service snapshots a fresh outfit from
 * the recorded items.
 */
function buildRetryBody(
  generation: GetVtoGenerations200GenerationsItem,
  basePhotoId: string | null,
): PostVtoGenerationsBody {
  const body: PostVtoGenerationsBody = {
    wearable_item_ids: generation.items.map((item) => item.id),
  };
  if (basePhotoId) body.base_photo_id = basePhotoId;
  if (typeof generation.promptUsed === 'string' && generation.promptUsed.length > 0) {
    body.prompt = generation.promptUsed;
  }
  const advancedSettings = forwardedAdvancedSettings(generation.advancedSettings);
  if (advancedSettings) body.advanced_settings = advancedSettings;
  return body;
}

/**
 * The one page-level blocker, in precedence order. While it is set every Retry
 * stays focusable but is `aria-disabled`, and its click is guarded.
 */
function retryBlockedReason(
  isGenerating: boolean,
  isRoomCreatePending: boolean,
  basePhotoId: string | null,
  credits: number | null,
): string | null {
  if (isGenerating) return 'A generation is already running — wait for it to finish.';
  if (isRoomCreatePending) return 'A room is being saved — wait for it to finish before retrying.';
  if (basePhotoId === null) return 'Select a base photo in Step 3 to retry.';
  if (credits === null) return 'Your credit balance is unavailable.';
  if (credits <= 0) return 'Out of daily credits. Credits reset at midnight.';
  return null;
}

interface VtoHistorySectionProps {
  onRetryGeneration: (body: PostVtoGenerationsBody, sourceGenerationId?: string) => Promise<void>;
  basePhotoId: string | null;
  /** `null` means the profile read has not produced a balance; retry is blocked. */
  credits: number | null;
  isGenerating: boolean;
  /** Phone inline room creation is submitting; the page guard also refuses Retry. */
  isRoomCreatePending?: boolean;
  /**
   * The terminal status Step 4 is showing for the generation under test, or
   * `null` while the page holds none. The section forwards it to
   * `useVtoHistory`, which derives that generation's row from it.
   */
  settledStatus?: VtoSettledStatus | null;
}

export default function VtoHistorySection({
  onRetryGeneration,
  basePhotoId,
  credits,
  isGenerating,
  isRoomCreatePending = false,
  settledStatus = null,
}: VtoHistorySectionProps) {
  const {
    generations,
    total,
    page,
    nextPage,
    goToPage,
    isLoading,
    filters,
    setFilters,
    rateGeneration,
    deleteGeneration,
    deleteStates,
    deleteRetainedKeyCount,
    ratingFailures,
    ratingEchoResetTokens,
  } = useVtoHistory(settledStatus);
  const isPhone = useAppMode() === 'phone';
  const [viewImageUrl, setViewImageUrl] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const deleteButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const restoreDeleteFocusId = useRef<string | null>(null);

  // Phone `Try-on details` Dialog: stable generation id plus a mode. The row
  // is always derived live from the list so polling/refetch/settled updates it.
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailMode, setDetailMode] = useState<'details' | 'full'>('details');
  const [dialogConfirmDelete, setDialogConfirmDelete] = useState(false);
  const dialogDeleteRef = useRef<HTMLButtonElement | null>(null);
  const dialogCancelRef = useRef<HTMLButtonElement | null>(null);
  const dialogViewFullRef = useRef<HTMLButtonElement | null>(null);
  const dialogBackRef = useRef<HTMLButtonElement | null>(null);
  const dialogRestoreDeleteFocus = useRef(false);
  const dialogExpectedFocus = useRef<'view-full' | null>(null);
  const pendingDetailFocusRef = useRef<{ id: string; mode: 'origin' | 'deleted' } | null>(null);
  const lastDetailOrderRef = useRef<string[]>([]);
  const mediaButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const sectionRef = useRef<HTMLDivElement | null>(null);

  const detailRow = detailId === null
    ? null
    : generations.find((generation) => generation.id === detailId) ?? null;
  const detailDeleteState = detailRow === null ? undefined : deleteStates[detailRow.id];
  const detailDeleting = detailDeleteState?.phase === 'deleting';
  const detailError = detailDeleteState?.error ?? null;
  const detailRetryPending = detailRow !== null && retryingId === detailRow.id;

  // Desktop inline confirmation replaces the action set, so it owns focus:
  // Cancel on open, and that card's Delete control again when it closes.
  useEffect(() => {
    if (confirmDeleteId) {
      cancelButtonRef.current?.focus();
      return;
    }
    const restoreId = restoreDeleteFocusId.current;
    restoreDeleteFocusId.current = null;
    if (restoreId) deleteButtonRefs.current.get(restoreId)?.focus();
  }, [confirmDeleteId]);

  // Phone in-Dialog confirmation focus: Cancel on open, Delete on cancel.
  useEffect(() => {
    if (!isPhone || detailId === null) return;
    if (dialogConfirmDelete) {
      dialogCancelRef.current?.focus();
      return;
    }
    if (dialogRestoreDeleteFocus.current) {
      dialogRestoreDeleteFocus.current = false;
      dialogDeleteRef.current?.focus();
    }
  }, [dialogConfirmDelete, detailId, isPhone]);

  // `View Full` and `Back to details` hand focus to each other in the same Dialog.
  useEffect(() => {
    if (!isPhone || detailId === null) return;
    if (detailMode === 'full') {
      dialogBackRef.current?.focus();
      return;
    }
    if (dialogExpectedFocus.current === 'view-full') {
      dialogExpectedFocus.current = null;
      (dialogViewFullRef.current ?? dialogDeleteRef.current)?.focus();
    }
  }, [detailMode, detailId, isPhone]);

  // Keep the last order in which the open Dialog's row was still live, so a
  // removed row can still land focus on its next or previous surviving trigger.
  useEffect(() => {
    if (!isPhone || detailId === null) return;
    if (detailRow === null) return;
    lastDetailOrderRef.current = generations.map((generation) => generation.id);
  }, [generations, detailId, detailRow, isPhone]);

  const closeDetails = useCallback((id: string, mode: 'origin' | 'deleted' = 'origin') => {
    pendingDetailFocusRef.current = { id, mode };
    setDetailId((current) => (current === id ? null : current));
    setDialogConfirmDelete(false);
    setDetailMode('details');
    setRetryError(null);
  }, []);

  // A row removed externally (deleted elsewhere, filter/page change) closes the
  // Dialog safely instead of dereferencing a removed row.
  useEffect(() => {
    if (!isPhone || detailId === null) return;
    if (generations.some((generation) => generation.id === detailId)) return;
    // Close in a task rather than synchronously in the effect body.
    const timer = window.setTimeout(() => {
      pendingDetailFocusRef.current = { id: detailId, mode: 'deleted' };
      setDetailId((current) => (current === detailId ? null : current));
      setDialogConfirmDelete(false);
      setDetailMode('details');
      setRetryError(null);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [generations, detailId, isPhone]);

  // Logical focus after the Dialog closes: the origin trigger, then the next
  // live trigger, then the previous one, then the History region itself.
  useEffect(() => {
    if (!isPhone || detailId !== null) return;
    const pending = pendingDetailFocusRef.current;
    if (pending === null) return;
    pendingDetailFocusRef.current = null;
    const order = lastDetailOrderRef.current;
    const index = order.indexOf(pending.id);
    const candidates: string[] = [];
    if (pending.mode === 'origin') candidates.push(pending.id);
    if (index >= 0) {
      if (order[index + 1] !== undefined) candidates.push(order[index + 1]);
      if (order[index - 1] !== undefined) candidates.push(order[index - 1]);
    }
    // Let the official Dialog finish its own unmount/focus cleanup first, then
    // apply the app's logical focus fallback.
    const timer = window.setTimeout(() => {
      for (const candidate of candidates) {
        const trigger = mediaButtonRefs.current.get(candidate);
        if (trigger !== undefined && trigger.isConnected) {
          trigger.focus();
          return;
        }
      }
      sectionRef.current?.focus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [detailId, isPhone]);

  const openDetails = (generationId: string) => {
    setRetryError(null);
    setDialogConfirmDelete(false);
    setDetailMode('details');
    setDetailId(generationId);
  };

  const blockedReason = retryBlockedReason(isGenerating, isRoomCreatePending, basePhotoId, credits);

  const handleRetry = async (generation: GetVtoGenerations200GenerationsItem) => {
    if (blockedReason || retryingId) return;
    setRetryError(null);
    setRetryingId(generation.id);
    try {
      await onRetryGeneration(buildRetryBody(generation, basePhotoId), generation.id);
      // The new Pending row is the newest entry: clear the status filter and
      // return to page 1 so it is on screen when the refetch lands.
      setFilters({ ...filters, status: undefined });
      goToPage(1);
      if (isPhone) closeDetails(generation.id, 'origin');
    } catch (error) {
      setRetryError(getErrorMessage(error, RETRY_FAILURE_FALLBACK));
    } finally {
      setRetryingId(null);
    }
  };

  const handleDialogDeleteConfirmed = async (generationId: string) => {
    const outcome = await deleteGeneration(generationId);
    if (outcome.kind === 'deleted' || outcome.kind === 'cleanup-pending') {
      if (detailId === generationId) closeDetails(generationId, 'deleted');
      return;
    }
    // Refusal or unknown: the Dialog stays open and shows the truthful state.
    // Collapse the inline confirmation so the retry is deliberate and focus
    // returns to Delete.
    if (detailId === generationId) {
      dialogRestoreDeleteFocus.current = true;
      setDialogConfirmDelete(false);
    }
  };

  const detailRetryable = detailRow !== null && detailRow.status === 'Failed' && detailRow.items.length > 0;
  const detailHasFullImage = detailRow !== null && Boolean(detailRow.url);
  const detailHistoryImage = detailRow === null
    ? null
    : getImageRendition(detailRow, `vto-hist-${detailRow.imageId}`, 'thumb');
  const detailPlaceholder = detailRow === null
    ? 'No image'
    : detailRow.status === 'Failed' ? 'Generation failed' : 'No image';

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          value={filters.status ?? 'all'}
          onValueChange={(value) => {
            const status = value === 'all' ? undefined : value as GetVtoGenerationsStatus;
            setFilters({ ...filters, status });
          }}
        >
          <SelectTrigger aria-label="Filter try-on history by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="Complete">Complete</SelectItem>
            <SelectItem value="Failed">Failed</SelectItem>
            <SelectItem value="Pending">Pending</SelectItem>
            <SelectItem value="Processing">Processing</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {blockedReason && !isPhone && (
        <p id={RETRY_BLOCKED_REASON_ID} role="status" className="mb-3 text-sm text-muted-foreground">
          {blockedReason}
        </p>
      )}

      {/* The generation's rows are deleted; the number is how many stored image
          files the Service has not proved gone. It is a sibling of the retry
          blocker, never inside it: that paragraph renders only while a retry is
          blocked, and this state is independent of it. No retry control and no
          dismissal: the objects are owed by the Service's cleanup work, which
          the Client cannot drive, so a retry would answer 404 and a dismiss
          would hide the only statement of what was not confirmed. */}
      {deleteRetainedKeyCount !== null && (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          Try-on deleted. {deleteRetainedKeyCount} image file(s) could not be confirmed deleted.
        </p>
      )}

      {retryError && !isPhone && (
        <Alert variant="destructive">
          <AlertDescription><ErrorAlertText>{retryError}</ErrorAlertText></AlertDescription>
        </Alert>
      )}

      <div
        ref={sectionRef}
        tabIndex={-1}
        role="region"
        aria-label="Try-on history"
        className="outline-none"
      >
        {isLoading ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
            {[1, 2, 3, 4].map((i) => (
              <Skeleton key={i}><span className="block aspect-[3/4]" /></Skeleton>
            ))}
          </div>
        ) : generations.length === 0 ? (
          <Card>
            <CardContent>
              <div className="text-center">
                <p className="text-sm text-muted-foreground">No try-on sessions yet. Select your base photo and wearable items above to get started.</p>
              </div>
            </CardContent>
          </Card>
        ) : (
          <>
            <div className={cn('grid gap-3', isPhone ? 'grid-cols-1' : 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4')}>
              {generations.map((gen: GetVtoGenerations200GenerationsItem) => {
                const historyImage = getImageRendition(gen, `vto-hist-${gen.imageId}`, 'thumb');
                // View Full is a zoom surface: it always opens the original, never
                // the list-sized derivative the card paints.
                const imageUrl = gen.url;
                const deleteState = deleteStates[gen.id];
                const deletePending = deleteState?.phase === 'deleting';
                const mediaContent = historyImage ? (
                  <CachedImage
                    src={historyImage.src}
                    cacheKey={historyImage.cacheKey}
                    alt={isPhone ? '' : 'Try-on history'}
                    className={isPhone ? 'h-auto w-full object-cover' : 'w-full h-full object-cover'}
                  />
                ) : (
                  <div className={cn('flex items-center justify-center text-muted-foreground text-xs', isPhone ? 'aspect-[3/4]' : 'h-full')}>
                    {gen.status === 'Failed' ? 'Generation failed' : 'No image'}
                  </div>
                );
                return (
                  <div key={gen.id} className="relative min-w-0">
                    {isPhone ? (
                      <button
                        ref={(node) => {
                          if (node) mediaButtonRefs.current.set(gen.id, node);
                          else mediaButtonRefs.current.delete(gen.id);
                        }}
                        type="button"
                        data-testid="vto-history-media"
                        aria-haspopup="dialog"
                        aria-label={`Open try-on details — ${gen.status}, ${relativeTime(gen.createdAt)}`}
                        onClick={() => openDetails(gen.id)}
                        className="block min-h-11 min-w-11 w-full cursor-pointer bg-muted text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                      >
                        {mediaContent}
                      </button>
                    ) : (
                      <div
                        data-testid="vto-history-media"
                        className="group relative aspect-[3/4] min-w-0 overflow-hidden bg-muted"
                      >
                        {mediaContent}
                        {/* The reveal is scoped to the media wrapper, not the card:
                            a focused rating star or a hovered timestamp outside it
                            must not reveal the actions. At rest the overlay is
                            transparent and ignores pointer input, but stays
                            focusable; hover or focus-within reveals it, and an
                            open delete confirmation forces it visible until
                            answered. Reuse Outfit was removed in #521. */}
                        <div
                          data-testid="vto-history-actions"
                          className={cn(
                            'absolute inset-0 flex flex-col justify-center gap-2 p-3 transition-opacity',
                            confirmDeleteId === gen.id
                              ? 'opacity-100 pointer-events-auto'
                              : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto',
                          )}
                        >
                          {confirmDeleteId === gen.id ? (
                            <>
                              <p className="text-primary-foreground text-xs font-medium text-center">Delete this try-on?</p>
                              <Button
                                type="button"
                                variant="destructive"
                                size="sm"
                                onClick={() => {
                                  restoreDeleteFocusId.current = null;
                                  void deleteGeneration(gen.id);
                                  setConfirmDeleteId(null);
                                }}
                              >
                                Yes, Delete
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                ref={cancelButtonRef}
                                onClick={() => {
                                  restoreDeleteFocusId.current = gen.id;
                                  setConfirmDeleteId(null);
                                }}
                              >
                                Cancel
                              </Button>
                            </>
                          ) : (
                            <>
                              {imageUrl && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className={COARSE_TARGET}
                                  onClick={() => {
                                    setViewImageUrl(imageUrl);
                                  }}
                                >
                                  View Full
                                </Button>
                              )}
                              {gen.status === 'Failed' && gen.items.length > 0 && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className={COARSE_TARGET}
                                  onClick={() => handleRetry(gen)}
                                  aria-disabled={blockedReason || retryingId === gen.id ? 'true' : undefined}
                                  aria-describedby={blockedReason ? RETRY_BLOCKED_REASON_ID : undefined}
                                >
                                  {retryingId === gen.id ? 'Retrying…' : 'Retry'}
                                </Button>
                              )}
                              <Button
                                type="button"
                                variant="destructive"
                                size="sm"
                                className={COARSE_TARGET}
                                ref={(node) => {
                                  if (node) deleteButtonRefs.current.set(gen.id, node);
                                  else deleteButtonRefs.current.delete(gen.id);
                                }}
                                onClick={() => {
                                  restoreDeleteFocusId.current = null;
                                  setConfirmDeleteId(gen.id);
                                }}
                              >
                                Delete
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                    <div className="p-2">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-xs text-muted-foreground">{relativeTime(gen.createdAt)}</span>
                        <Badge variant={statusBadgeVariant(gen.status)}>
                          {gen.status}
                        </Badge>
                      </div>
                      {gen.items.length > 0 && (
                        <p className="text-xs text-muted-foreground">{gen.items.length} wearable item{gen.items.length !== 1 ? 's' : ''}</p>
                      )}
                      {gen.status === 'Complete' ? (
                        <RatingWidget
                          rating={gen.rating}
                          onChange={(r) => rateGeneration(gen.id, r)}
                          echoResetToken={ratingEchoResetTokens[gen.id] ?? 0}
                        />
                      ) : gen.rating != null && (
                        <RatingWidget rating={gen.rating} onChange={() => {}} readonly />
                      )}
                      {ratingFailures[gen.id] && (
                        <Alert variant="destructive">
                          <AlertDescription>{ratingFailures[gen.id]}</AlertDescription>
                        </Alert>
                      )}
                      {deletePending && (
                        <p role="status" className="mt-1 text-xs text-muted-foreground">Deleting…</p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-4 flex items-center justify-between">
              <span className="text-sm text-muted-foreground">
                Page {page} of {Math.ceil(total / (filters.limit || 12))}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className={COARSE_TARGET}
                  onClick={() => goToPage(page - 1)}
                  disabled={page <= 1}
                >
                  Previous
                </Button>
                {nextPage && (
                  <Button
                    variant="outline"
                    size="sm"
                    className={COARSE_TARGET}
                    onClick={() => goToPage(nextPage)}
                  >
                    Next
                  </Button>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {isPhone && detailId !== null && detailRow !== null && (
        <AppDialog
          open
          onOpenChange={(open) => {
            if (open) return;
            if (detailDeleting || detailRetryPending) return;
            closeDetails(detailRow.id);
          }}
          title="Try-on details"
          maxWidthClassName="sm:max-w-3xl"
          footer={detailMode === 'full' ? (
            <Button
              ref={dialogBackRef}
              type="button"
              variant="outline"
              disabled={detailDeleting}
              onClick={() => {
                dialogExpectedFocus.current = 'view-full';
                setDetailMode('details');
              }}
            >
              Back to details
            </Button>
          ) : dialogConfirmDelete ? (
            <>
              <p className="w-full text-center text-sm font-medium">Delete this try-on?</p>
              <Button
                type="button"
                variant="destructive"
                disabled={detailDeleting}
                onClick={() => { void handleDialogDeleteConfirmed(detailRow.id); }}
              >
                {detailDeleting ? 'Deleting…' : 'Yes, Delete'}
              </Button>
              <Button
                ref={dialogCancelRef}
                type="button"
                variant="outline"
                disabled={detailDeleting}
                onClick={() => {
                  if (detailDeleting) return;
                  dialogRestoreDeleteFocus.current = true;
                  setDialogConfirmDelete(false);
                }}
              >
                Cancel
              </Button>
            </>
          ) : (
            <>
              {detailHasFullImage && (
                <Button
                  ref={dialogViewFullRef}
                  type="button"
                  variant="outline"
                  disabled={detailDeleting}
                  onClick={() => {
                    if (detailDeleting) return;
                    setDetailMode('full');
                  }}
                >
                  View Full
                </Button>
              )}
              {detailRetryable && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={detailDeleting}
                  aria-disabled={blockedReason || retryingId === detailRow.id || detailDeleting ? 'true' : undefined}
                  aria-describedby={blockedReason ? RETRY_BLOCKED_REASON_ID : undefined}
                  onClick={() => { void handleRetry(detailRow); }}
                >
                  {retryingId === detailRow.id ? 'Retrying…' : 'Retry'}
                </Button>
              )}
              <Button
                ref={dialogDeleteRef}
                type="button"
                variant="destructive"
                disabled={detailDeleting}
                onClick={() => {
                  if (detailDeleting) return;
                  dialogRestoreDeleteFocus.current = false;
                  setDialogConfirmDelete(true);
                }}
              >
                Delete
              </Button>
            </>
          )}
        >
          {detailMode === 'full' && detailHasFullImage ? (
            <img
              src={detailRow.url ?? undefined}
              alt="Full view"
              className="max-h-[65dvh] w-full object-contain"
            />
          ) : (
            <div className="flex flex-col gap-3">
              <div className="overflow-hidden rounded-lg bg-muted">
                {detailHistoryImage ? (
                  <CachedImage
                    src={detailHistoryImage.src}
                    cacheKey={detailHistoryImage.cacheKey}
                    alt="Try-on preview"
                    className="max-h-[50dvh] w-full object-contain"
                  />
                ) : (
                  <div className="flex aspect-[3/4] items-center justify-center text-xs text-muted-foreground">
                    {detailPlaceholder}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={statusBadgeVariant(detailRow.status)}>{detailRow.status}</Badge>
                <span className="text-xs text-muted-foreground">{relativeTime(detailRow.createdAt)}</span>
                <span data-testid="try-on-details-count" className="text-xs text-muted-foreground">
                  {wordedItemCount(detailRow.items.length)}
                </span>
              </div>
              {detailRow.items.length > 0 && (
                <p className="min-w-0 text-sm text-muted-foreground break-words [overflow-wrap:anywhere]">
                  {detailRow.items.map((item) => item.name || item.category || 'item').join(', ')}
                </p>
              )}
              {detailRetryable && blockedReason && (
                <p id={RETRY_BLOCKED_REASON_ID} role="status" className="text-sm text-muted-foreground">
                  {blockedReason}
                </p>
              )}
              {retryError && (
                <Alert variant="destructive">
                  <AlertDescription><ErrorAlertText>{retryError}</ErrorAlertText></AlertDescription>
                </Alert>
              )}
              {detailError && (
                <Alert variant="destructive">
                  <AlertDescription><ErrorAlertText>{detailError}</ErrorAlertText></AlertDescription>
                </Alert>
              )}
            </div>
          )}
        </AppDialog>
      )}
      {!isPhone && viewImageUrl && (
        <VtoImageViewer url={viewImageUrl} onClose={() => setViewImageUrl(null)} />
      )}
    </div>
  );
}

interface VtoImageViewerProps {
  url: string;
  onClose: () => void;
}

function VtoImageViewer({ url, onClose }: VtoImageViewerProps) {
  return (
    <AppDialog
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={<span className="sr-only">Try-on full view</span>}
      maxWidthClassName="sm:max-w-3xl"
    >
      <img src={url} alt="Full view" className="max-h-[70dvh] w-full object-contain" />
    </AppDialog>
  );
}
