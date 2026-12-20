import { useEffect, useRef, useState } from 'react';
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
  basePhotoId: string | null,
  credits: number | null,
): string | null {
  if (isGenerating) return 'A generation is already running — wait for it to finish.';
  if (basePhotoId === null) return 'Select a base photo in Step 3 to retry.';
  if (credits === null) return 'Your credit balance is unavailable.';
  if (credits <= 0) return 'Out of daily credits. Credits reset at midnight.';
  return null;
}

interface VtoHistorySectionProps {
  onReuseOutfit: (wearableItemIds: string[]) => void;
  onRetryGeneration: (body: PostVtoGenerationsBody, sourceGenerationId?: string) => Promise<void>;
  basePhotoId: string | null;
  /** `null` means the profile read has not produced a balance; retry is blocked. */
  credits: number | null;
  isGenerating: boolean;
  /**
   * The terminal status Step 4 is showing for the generation under test, or
   * `null` while the page holds none. The section forwards it to
   * `useVtoHistory`, which derives that generation's row from it.
   */
  settledStatus?: VtoSettledStatus | null;
}

export default function VtoHistorySection({
  onReuseOutfit,
  onRetryGeneration,
  basePhotoId,
  credits,
  isGenerating,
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
    deleteRetainedKeyCount,
    ratingFailures,
    ratingEchoResetTokens,
  } = useVtoHistory(settledStatus);
  const [viewImageUrl, setViewImageUrl] = useState<string | null>(null);
  const isPhone = useAppMode() === 'phone';
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<string | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const deleteButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const restoreDeleteFocusId = useRef<string | null>(null);

  // The confirmation replaces the action set, so it owns focus: Cancel on open,
  // and that card's Delete control again when the confirmation closes.
  useEffect(() => {
    if (confirmDeleteId) {
      cancelButtonRef.current?.focus();
      return;
    }
    const restoreId = restoreDeleteFocusId.current;
    restoreDeleteFocusId.current = null;
    if (restoreId) deleteButtonRefs.current.get(restoreId)?.focus();
  }, [confirmDeleteId]);

  const blockedReason = retryBlockedReason(isGenerating, basePhotoId, credits);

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
    } catch (error) {
      setRetryError(getErrorMessage(error, RETRY_FAILURE_FALLBACK));
    } finally {
      setRetryingId(null);
    }
  };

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

      {blockedReason && (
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

      {retryError && (
        <Alert variant="destructive">
          <AlertDescription>{retryError}</AlertDescription>
        </Alert>
      )}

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
              const wearableItemIds = gen.items?.map((item) => item.id) ?? [];
              // The history grid is list-sized: the generation's thumb rendition,
              // or its retained URL under the original history cache key.
              const historyImage = getImageRendition(gen, `vto-hist-${gen.imageId}`, 'thumb');
              // View Full is a zoom surface: it always opens the original, never
              // the list-sized derivative the card paints.
              const imageUrl = gen.url;
              return (
                <div key={gen.id} className="relative min-w-0">
                  <div
                    data-testid="vto-history-media"
                    className={cn(
                      'group relative min-w-0 bg-muted',
                      isPhone ? 'flex flex-col' : 'aspect-[3/4] overflow-hidden',
                    )}
                  >
                    {historyImage ? (
                      <CachedImage
                        src={historyImage.src}
                        cacheKey={historyImage.cacheKey}
                        alt="Try-on history"
                        className={isPhone ? 'h-auto w-full object-cover' : 'w-full h-full object-cover'}
                      />
                    ) : (
                      <div className={cn('flex items-center justify-center text-muted-foreground text-xs', isPhone ? 'aspect-[3/4]' : 'h-full')}>
                        {gen.status === 'Failed' ? 'Generation failed' : 'No image'}
                      </div>
                    )}
                    {/* The reveal is scoped to the media wrapper, not the card: a
                        focused rating star or a hovered timestamp outside it must
                        not reveal the actions. At rest the overlay is transparent
                        and ignores pointer input, but stays focusable; hover or
                        focus-within reveals it, and an open delete confirmation
                        forces it visible until answered. */}
                    {!isPhone && (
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
                              deleteGeneration(gen.id);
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
                              onClick={() => setViewImageUrl(imageUrl)}
                            >
                              View Full
                            </Button>
                          )}
                          {wearableItemIds.length > 0 && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className={COARSE_TARGET}
                              onClick={() => onReuseOutfit(wearableItemIds)}
                            >
                              Reuse Outfit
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
                    )}
                    {isPhone && (
                      <div
                        data-testid="vto-history-actions"
                        className="flex flex-col gap-2 border-b p-3"
                      >
                        {confirmDeleteId === gen.id ? (
                          <>
                            <p className="text-center text-xs font-medium">Delete this try-on?</p>
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              className={COARSE_TARGET}
                              onClick={() => {
                                restoreDeleteFocusId.current = null;
                                deleteGeneration(gen.id);
                                setConfirmDeleteId(null);
                              }}
                            >
                              Yes, Delete
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className={COARSE_TARGET}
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
                                onClick={() => setViewImageUrl(imageUrl)}
                              >
                                View Full
                              </Button>
                            )}
                            {wearableItemIds.length > 0 && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className={COARSE_TARGET}
                                onClick={() => onReuseOutfit(wearableItemIds)}
                              >
                                Reuse Outfit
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
                    )}
                  </div>
                  <div className="p-2">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs text-muted-foreground">{relativeTime(gen.createdAt)}</span>
                      <Badge variant={
                        gen.status === 'Complete' ? 'secondary' :
                        gen.status === 'Failed' ? 'destructive' :
                        'outline'
                      }>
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

      {viewImageUrl && (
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
