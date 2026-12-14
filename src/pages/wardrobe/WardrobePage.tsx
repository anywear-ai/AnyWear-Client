import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  useDeleteWardrobeItemsItemId,
  useGetWardrobeCategories,
  usePostWardrobeItemsItemIdArchive,
  usePostWardrobeItemsItemIdRestore,
} from '../../api/endpoints/wardrobe/wardrobe';
import { useGetOutfits } from '../../api/endpoints/outfits/outfits';
import { usePostVtoGenerations } from '../../api/endpoints/vto/vto';
import AddItemModal from './AddItemModal';
import OutfitModal from './OutfitModal';
import ItemDetailsModal from './ItemDetailsModal';
import GenerateLookDialog from './GenerateLookDialog';
import DeleteItemDialog from './DeleteItemDialog';
import CachedImage from '../../components/CachedImage';
import OutfitCoverPlaceholder from '../../components/OutfitCoverPlaceholder';
import OutfitLookBadge from '../../components/OutfitLookBadge';
import { getImageRendition, getOutfitLookImage } from '../../lib/image-utils';
import { outfitCoverState, coverPlaceholder, outfitActionLabel } from '../../lib/outfitCover';
import { outfitHasActiveGeneration, outfitLookRefetchInterval, type OutfitLookState } from '../../lib/outfit-look';
import { getErrorMessage } from '../../lib/errors';
import {
  fenceUnknownDelete,
  forgetWardrobeItemImages,
  imageDeleteOutcome,
  reconcileAfterServerRead,
  sweepOrphanedOutfitLooks,
  wardrobeItemCacheKeys,
} from '../../lib/imageCacheCleanup';
import {
  describeWardrobeItemDeleteFailure,
  describeWardrobeItemLifecycleFailure,
  ITEM_ALREADY_GONE_MESSAGE,
  ITEM_CLEANUP_PENDING_MESSAGE,
} from '../../lib/wardrobeItemDeleteFailure';
import { connectSse } from '../../lib/sse';
import { mergeWardrobeStatus } from '../../lib/status-arbitration';
import { useWardrobeList } from '../../hooks/useWardrobeList';
import { useDependentOutfitPreview } from '../../hooks/useDependentOutfitPreview';
import { isClientVersionRefused } from '../../store/clientVersionRefusalStore';
import { GetWardrobe200Item } from '../../api/model/getWardrobe200Item';
import { GetWardrobeParams } from '../../api/model/getWardrobeParams';
import { GetOutfits200OutfitsItem } from '../../api/model/getOutfits200OutfitsItem';
import { TaggingStatusResponse } from '../../api/model/taggingStatusResponse';
import { useQueryClient } from '@tanstack/react-query';

/** Whether the item still has a tagging task the aggregate stream can advance. */
function isInFlightItem(item: GetWardrobe200Item): boolean {
  return item.taggingStatus === 'processing' || item.taggingStatus === 'uploading';
}

/** Whether a tagging lifecycle ended; a newer `processing` is a new one (a re-tag). */
function isTerminalTaggingStatus(status: string): boolean {
  return status === 'ready' || status === 'failed';
}

function getTagStatusBadge(status: string | undefined) {
  switch (status) {
    case 'processing':
      return <Badge variant="secondary">Analyzing...</Badge>;
    case 'ready':
      return null;
    case 'failed':
      return <Badge variant="destructive">Failed</Badge>;
    case 'uploading':
      return <Badge variant="outline" className="border-transparent bg-accent text-primary">Uploading...</Badge>;
    default:
      return null;
  }
}

function getColorFromAttributes(styleAttributes: unknown): string | null {
  if (!styleAttributes || typeof styleAttributes !== 'object') return null;
  const sa = styleAttributes as Record<string, unknown>;
  return typeof sa.color === 'string' ? sa.color : null;
}

function getMaterialFromAttributes(styleAttributes: unknown): string | null {
  if (!styleAttributes || typeof styleAttributes !== 'object') return null;
  const sa = styleAttributes as Record<string, unknown>;
  return typeof sa.material === 'string' ? sa.material : null;
}

/** The message a started re-tag leaves in the page notice after its dialog closes. */
const RETAG_STARTED_TEXT = 'Re-tagging started. Check back shortly.';

/**
 * Everything the page states in its one `role="status"` notice: a re-tag that
 * outlives the dialog that started it, and a delete whose row was already gone.
 * Issue 350 — no outfit delete owes image cleanup since #332 shrank it to removing
 * the outfit alone, so the page states no cleanup outcome for one.
 */
type PageNotice =
  | { kind: 'retag-started' }
  | { kind: 'item-already-gone' }
  | { kind: 'item-cleanup-pending' };

function noticeText(notice: PageNotice): string {
  switch (notice.kind) {
    case 'retag-started':
      return RETAG_STARTED_TEXT;
    case 'item-already-gone':
      return ITEM_ALREADY_GONE_MESSAGE;
    case 'item-cleanup-pending':
      return ITEM_CLEANUP_PENDING_MESSAGE;
  }
}

/** The item a grid card asked about, held from the click until the delete settles. */
interface DeleteTarget {
  id: string;
  name?: string | null;
  category?: string | null;
  /**
   * The `imageId` of every gallery image, read from the row before the request
   * is sent: the delete response does not name them, and after the row is gone
   * nothing else does either.
   */
  imageIds: string[];
}

/**
 * Issue 332 — the wardrobe lists two lifecycle layers, never both at once.
 *
 * `active` is the items in use; `storage` is the Storage Box, the only place from
 * which an item can be deleted permanently. The archived flag travels to the
 * Service as `archive_status`, so the list read is one query either way.
 */
type WardrobeView = 'active' | 'storage';

export default function WardrobePage() {
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isOutfitModalOpen, setIsOutfitModalOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<GetWardrobe200Item | null>(null);
  const [selectedOutfit, setSelectedOutfit] = useState<GetOutfits200OutfitsItem | null>(null);
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [filters, setFilters] = useState<GetWardrobeParams>({});
  // Issue 332 — the Active / Storage Box switch. The Storage Box is the only view
  // that offers a permanent delete; the active view offers Archive instead.
  const [view, setView] = useState<WardrobeView>('active');
  const [lifecycleFailure, setLifecycleFailure] = useState<string | null>(null);
  const [lookTarget, setLookTarget] = useState<{ id: string; name?: string | null } | null>(null);
  const [lookError, setLookError] = useState<string | null>(null);
  // Held from the confirm click until the request and its refreshes settle, so
  // the confirmation cannot start a second charge while the first one starts.
  const [isStartingLook, setIsStartingLook] = useState(false);
  // The grid card's whole delete path: the item the panel asks about, the
  // sentence a refused delete leaves beside its control, and where focus lands
  // once the panel has closed.
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleteFailure, setDeleteFailure] = useState<string | null>(null);
  // Set by a delete that took the card with it; the effect below moves focus to
  // the grid region once the panel has actually left the document.
  const restoreFocusToList = useRef(false);
  // The page's one notice, outside every dialog: a re-tag that outlives the dialog
  // that started it, and a row that was already gone (or whose images are still
  // being cleaned up).
  const [notice, setNotice] = useState<PageNotice | null>(null);

  const listRegionRef = useRef<HTMLDivElement>(null);

  const queryClient = useQueryClient();

  // One merged list read on mount and on each recovery trigger; no interval.
  // The view's `archive_status` is part of the filters the Service filters on, and
  // the object identity is memoised because the list hook derives its query key
  // from it.
  const listFilters: GetWardrobeParams = useMemo(
    () => (view === 'storage' ? { ...filters, archive_status: 'archived' } : filters),
    [view, filters],
  );
  const {
    items: wardrobeData,
    isLoading,
    refetch,
    notifyStreamState,
  } = useWardrobeList(listFilters);

  const { data: categoriesResponse } = useGetWardrobeCategories();
  // The delete is awaited in the panel's handler: the outcome has to be known to
  // decide whether the card leaves and where the sentence goes.
  const { mutateAsync: deleteItem, isPending: isDeleting } = useDeleteWardrobeItemsItemId();
  const { mutateAsync: archiveItem, isPending: isArchiving } = usePostWardrobeItemsItemIdArchive();
  const { mutateAsync: restoreItem, isPending: isRestoring } = usePostWardrobeItemsItemIdRestore();
  // Issue 332/350 — the delete confirmation renders from this preview. The dialog
  // enables confirmation only when the page holds every entry the Service counts,
  // so the hook sweeps the paged endpoint to the Service's exact `total`; nothing
  // renders until that sweep resolves, and reopening the panel re-reads it.
  const deletePreview = useDependentOutfitPreview(deleteTarget?.id);
  const outfitsQuery = useGetOutfits({
    query: {
      // Poll only while an outfit has a Pending or Processing generation; the
      // terminal statuses (and a page with no generations) return false.
      refetchInterval: (query) => outfitLookRefetchInterval(
        query.state.data as { outfits?: OutfitLookState[] } | undefined,
      ),
    },
  });
  const outfitsResponse = outfitsQuery.data;
  const { mutateAsync: generateLook, isPending: isGeneratingLook } = usePostVtoGenerations();

  const categories = categoriesResponse?.categories ?? [];

  /**
   * The terminal frame emits at the same version that wrote the generated name
   * and category, so it schedules one merged list read. The read runs through
   * `useWardrobeList`'s loop: it coalesces with an in-flight read and gets the
   * trailing read rather than one request per frame. This map is the per-item
   * guard: a replayed or out-of-order terminal frame at a version already
   * handled schedules nothing, while a newer terminal version (a re-tag that
   * finished) may schedule one.
   */
  const lastTerminalReadVersion = useRef(new Map<string, number>());

  /**
   * The aggregate stream's cache-write boundary: one frame advances one item in
   * every cached list that already holds it, and only when its version is newer.
   * A filtered list is never given an item it does not contain. A non-terminal
   * frame merges in place; a terminal frame additionally schedules the one list
   * read that brings the fields the frame does not carry.
   */
  const applyStatusFrame = useCallback((frame: TaggingStatusResponse) => {
    let advanced = false;

    queryClient.setQueriesData<GetWardrobe200Item[]>({ queryKey: ['/wardrobe'] }, (cached) => {
      if (!Array.isArray(cached)) return cached;
      let changed = false;
      const next = cached.map((item) => {
        if (item.id !== frame.item_id) return item;
        // A frame at (or below) the cached version cannot be the transition that
        // wrote a newer name: the item already held that version.
        if (frame.state_version > item.taggingStateVersion) advanced = true;
        const merged = mergeWardrobeStatus(item, frame);
        if (merged !== item) changed = true;
        return merged;
      });
      return changed ? next : cached;
    });

    if (!advanced || !isTerminalTaggingStatus(frame.tagging_status)) return;
    const scheduled = lastTerminalReadVersion.current.get(frame.item_id);
    if (scheduled !== undefined && frame.state_version <= scheduled) return;
    lastTerminalReadVersion.current.set(frame.item_id, frame.state_version);
    void refetch();
  }, [queryClient, refetch]);

  const hasInFlightItem = wardrobeData.some(isInFlightItem);

  useEffect(() => {
    if (!hasInFlightItem) return;

    // One caller-scoped stream per open tab, independent of the batch size. It
    // stays open across a terminal frame and closes only when nothing is in
    // flight; a reconnect reports `open` again, which re-reads the list once.
    const connection = connectSse<TaggingStatusResponse>(
      '/wardrobe/status/stream',
      applyStatusFrame,
      {
        eventName: 'status',
        onStateChange: notifyStreamState,
      },
    );

    return () => {
      connection.close();
    };
  }, [hasInFlightItem, applyStatusFrame, notifyStreamState]);

  /**
   * Every cached wardrobe list drops the row in the same commit as the panel
   * closing, so the card leaves before the refresh lands. A filtered list is
   * trimmed the same way; the categories response is not a list and is left as
   * it is.
   */
  const removeItemFromLists = useCallback((id: string) => {
    queryClient.setQueriesData<GetWardrobe200Item[]>({ queryKey: ['/wardrobe'] }, (cached) => {
      if (!Array.isArray(cached)) return cached;
      const next = cached.filter((item) => item.id !== id);
      return next.length === cached.length ? cached : next;
    });
  }, [queryClient]);

  /**
   * Closes the panel after a delete that took the row with it and asks the focus
   * effect to move focus to the grid region, because the card that opened the
   * confirmation is gone.
   */
  const settleDeletedItem = (id: string, nextNotice?: PageNotice) => {
    if (selectedItem?.id === id) setSelectedItem(null);
    restoreFocusToList.current = true;
    setDeleteTarget(null);
    setDeleteFailure(null);
    if (nextNotice) setNotice(nextNotice);
  };

  const openDeleteConfirmation = (item: GetWardrobe200Item, event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    // The opener is the panel's focus-return target after a decline, so it is
    // focused here rather than left to the engine's click-focus behaviour, which
    // differs between the shells.
    event.currentTarget.focus();
    setDeleteFailure(null);
    setDeleteTarget({
      id: item.id,
      name: item.name,
      category: item.category,
      // The row is still in hand here; the DELETE response carries only a count
      // of the outfits it cascaded, never the gallery ids.
      imageIds: item.images.map((image) => image.imageId).filter((id) => typeof id === 'string' && id.length > 0),
    });
  };

  const cancelDeleteConfirmation = () => {
    setDeleteTarget(null);
    setDeleteFailure(null);
  };

  /**
   * Issue 366 - the local cleanup one removed item owes.
   *
   * Its gallery entries are forgotten at once. The outfits the cascade removed
   * cannot be named by the delete response, so the cache closes that gap with
   * the orphan sweep: the look entries of generation ids absent from a fresh
   * `/outfits` read are forgotten, and a failed read forgets nothing.
   */
  const runItemDeleteCleanup = async (imageIds: readonly string[]) => {
    await forgetWardrobeItemImages(imageIds);
    await sweepOrphanedOutfitLooks(async () => {
      const fresh = await outfitsQuery.refetch();
      if (fresh.isError) return null;
      // A read the Service answered is also what lets a fenced delete
      // reconcile: only a successful read proves the rows are gone.
      await reconcileAfterServerRead();
      return (fresh.data?.outfits ?? [])
        .map((saved) => saved.look?.generationId)
        .filter((generationId): generationId is string => typeof generationId === 'string' && generationId.length > 0);
    });
  };

  const confirmDeleteItem = async () => {
    if (!deleteTarget || isDeleting) return;
    const { id, imageIds } = deleteTarget;
    setDeleteFailure(null);

    try {
      await deleteItem({ itemId: id });
    } catch (error) {
      console.error('Failed to delete item:', error);
      // The terminal refusal owns the whole screen; nothing is written over it.
      if (isClientVersionRefused()) return;
      const failure = describeWardrobeItemDeleteFailure(error);
      if (!failure.gone && !failure.cleanupPending) {
        // A delete with no response at all is not a refusal: it may have
        // committed, so the keys are fenced against reuse and a late commit
        // instead of being cleaned up as deleted.
        if (imageDeleteOutcome(error) === 'unknown') {
          void fenceUnknownDelete(wardrobeItemCacheKeys(imageIds));
        }
        // The item stays and its own sentence sits beside the control that sent
        // the request, so the person can retry or cancel.
        setDeleteFailure(failure.message);
        void refetch();
        return;
      }
      // A 404 means the row is already gone: it is a removal, not a failure. A
      // 502 means every row went and only background object cleanup is owed, so
      // the delete completed from the user's point of view.
      removeItemFromLists(id);
      void runItemDeleteCleanup(imageIds);
      if (failure.cleanupPending) {
        settleDeletedItem(id, { kind: 'item-cleanup-pending' });
      } else {
        settleDeletedItem(id, { kind: 'item-already-gone' });
      }
      void refetch();
      return;
    }

    removeItemFromLists(id);
    void runItemDeleteCleanup(imageIds);
    settleDeletedItem(id);
    void refetch();
  };

  /**
   * Issue 332 — the two Storage Box transitions. Both are one request and one row
   * write, and the list is re-read afterwards because the item leaves the view it
   * was in: an archived item is not in the active list, and a restored one is not
   * in the Storage Box.
   */
  const runLifecycle = async (id: string, action: 'archive' | 'restore') => {
    setLifecycleFailure(null);
    try {
      if (action === 'archive') await archiveItem({ itemId: id });
      else await restoreItem({ itemId: id });
    } catch (error) {
      if (isClientVersionRefused()) return;
      setLifecycleFailure(describeWardrobeItemLifecycleFailure(error, action));
      return;
    }
    removeItemFromLists(id);
    if (selectedItem?.id === id) setSelectedItem(null);
    await refetch();
  };

  // A confirmed delete takes the card that opened the confirmation with it — and
  // the details dialog when that surface asked — so focus moves to the grid
  // region that now holds the remaining cards instead of falling back to the
  // body. The flag is a ref because it records only that one of those surfaces
  // closed under a settled delete; it is not rendered state.
  useEffect(() => {
    if (!restoreFocusToList.current) return;
    restoreFocusToList.current = false;
    listRegionRef.current?.focus();
  }, [deleteTarget, selectedItem]);

  const handleCategoryFilter = (category: string) => {
    if (category === 'all') {
      setActiveCategory('all');
      setFilters({});
    } else {
      setActiveCategory(category);
      setFilters({ category });
    }
  };

  const handleRefresh = () => {
    setIsAddModalOpen(false);
    refetch();
  };

  const outfits = outfitsResponse?.outfits ?? [];

  const handleOutfitClick = (outfit: GetOutfits200OutfitsItem) => {
    setSelectedOutfit(outfit);
    setIsOutfitModalOpen(true);
  };

  const handleOutfitModalClose = () => {
    setIsOutfitModalOpen(false);
    setSelectedOutfit(null);
  };

  /**
   * Issue 366 - re-reads the outfits and reconciles the fenced image deletes.
   * The read is the server's answer: `refetch()` resolves normally with
   * `isError` set when the request failed, and a failed read proves nothing, so
   * it reconciles nothing.
   */
  const refreshOutfits = useCallback(async () => {
    const fresh = await outfitsQuery.refetch();
    if (fresh.isError) return;
    await reconcileAfterServerRead();
  }, [outfitsQuery]);

  const openGenerateLook = (outfit: { id: string; name?: string | null }) => {
    setLookError(null);
    setLookTarget({ id: outfit.id, name: outfit.name ?? null });
  };

  const cancelGenerateLook = () => {
    // Cancelling starts nothing and spends nothing; the request is only made by
    // the confirm handler below.
    setLookTarget(null);
    setLookError(null);
  };

  const confirmGenerateLook = async () => {
    if (!lookTarget || isStartingLook) return;
    setIsStartingLook(true);
    setLookError(null);
    try {
      // The card omits base_photo_id: the Service resolves the caller's pointer,
      // then the shared system default.
      await generateLook({ data: { outfit_id: lookTarget.id } });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['/outfits'] as const }),
        queryClient.invalidateQueries({ queryKey: ['/users/me'] as const }),
      ]);
      setLookTarget(null);
    } catch (error) {
      // A drained balance arrives as the Service's 429 body, so its message is
      // shown unchanged; any other failure keeps the dialog open with its cause.
      setLookError(getErrorMessage(error, 'Failed to start the look generation'));
    } finally {
      setIsStartingLook(false);
    }
  };

  return (
    <div>
      <div className="flex justify-between items-center gap-4 mb-6">
        <div>
          <p className="text-sm font-medium text-primary">Your collection</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Wardrobe</h1>
        </div>
        <Button
          onClick={() => setIsAddModalOpen(true)}
          className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-lg shadow-sm text-primary-foreground bg-primary hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-ring"
        >
          Add Item
        </Button>
      </div>

      {/* Issue 332 — the two lifecycle layers. The Storage Box is the only view
          that offers a permanent delete; the active view offers Archive. */}
      <Tabs
        value={view}
        onValueChange={(nextView) => {
          if (nextView === 'active' || nextView === 'storage') {
            setView(nextView);
            setLifecycleFailure(null);
          }
        }}
        className="mb-5"
      >
        <TabsList className="h-auto gap-2 rounded-full bg-transparent p-0">
          <TabsTrigger value="active" className="h-auto rounded-full px-3 py-1 text-sm data-active:bg-primary data-active:text-primary-foreground">
            Active
          </TabsTrigger>
          <TabsTrigger value="storage" className="h-auto rounded-full px-3 py-1 text-sm data-active:bg-primary data-active:text-primary-foreground">
            Storage Box
          </TabsTrigger>
        </TabsList>

        <TabsContent value={view}>
          {lifecycleFailure && (
            <p role="alert" className="mb-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{lifecycleFailure}</p>
          )}

          {view === 'active' && categories.length > 0 && (
            <ToggleGroup
              multiple={false}
              value={[activeCategory]}
              onValueChange={(selectedCategories) => {
                const [category] = selectedCategories;
                if (category) handleCategoryFilter(category);
              }}
              aria-label="Filter wardrobe by category"
              className="mb-5 flex flex-wrap gap-2"
            >
              <ToggleGroupItem value="all" className="rounded-full px-3 py-1 text-sm data-pressed:bg-primary data-pressed:text-primary-foreground">
                All
              </ToggleGroupItem>
              {categories.map((cat) => (
                <ToggleGroupItem key={cat} value={cat} className="rounded-full px-3 py-1 text-sm data-pressed:bg-primary data-pressed:text-primary-foreground">
                  {cat}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}

          {/* The focus target a confirmed delete moves to: the region that holds
              whatever cards remain, including the empty state. It is programmatically
              focusable only, so it adds no tab stop. */}
          <div
            ref={listRegionRef}
            tabIndex={-1}
            aria-label="Wardrobe items"
            role="region"
            className="focus:outline-none"
          >
            {isLoading ? (
              <div className="py-12 text-center">Loading...</div>
            ) : wardrobeData.length === 0 ? (
              <div className="rounded-xl border border-border bg-background px-6 py-16 text-center">
                <p className="text-muted-foreground">
                  {view === 'storage'
                    ? 'The Storage Box is empty. Archived items wait here until you restore or delete them.'
                    : 'Your wardrobe is empty. Tap "Add Item" to get started.'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5">
                {(wardrobeData as GetWardrobe200Item[]).map((item) => {
                  const color = getColorFromAttributes(item.styleAttributes);
                  const material = getMaterialFromAttributes(item.styleAttributes);
                  const statusBadge = getTagStatusBadge(item.taggingStatus);
                  const isProcessing = isInFlightItem(item);
                  const primaryImage = item.images.find((image) => image.isPrimary) ?? item.images[0];
                  // The grid is a list-sized surface: the thumb rendition, or the
                  // retained original URL under the original's cache key when the
                  // derivative is absent or failed to sign.
                  const gridImage = primaryImage
                    ? getImageRendition(primaryImage, primaryImage.imageId, 'thumb')
                    : null;

                  return (
                    <article
                      key={item.id}
                      className="group relative overflow-hidden rounded-xl bg-background ring-1 ring-border transition-shadow hover:shadow-md"
                    >
                      <Button
                        variant="ghost"
                        type="button"
                        disabled={isProcessing}
                        aria-label={`View ${item.name || item.category || 'wardrobe item'} details`}
                        onClick={() => setSelectedItem(item)}
                        className="block h-auto w-full rounded-none border-0 p-0 text-left whitespace-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
                      >
                        <div className="aspect-[4/5] bg-muted">
                          {gridImage ? (
                            <CachedImage
                              src={gridImage.src}
                              cacheKey={gridImage.cacheKey}
                              alt={item.category || 'Wardrobe item'}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center text-sm text-muted-foreground">
                              No Image
                            </div>
                          )}
                        </div>
                        <div className="min-h-20 p-3">
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="min-w-0 truncate text-sm font-medium text-foreground">
                              {item.name || item.category || 'Unknown'}
                            </h3>
                            {statusBadge}
                          </div>
                          {(color || material) && (
                            <p className="mt-1 text-xs text-muted-foreground">
                              {[color, material].filter(Boolean).join(' • ')}
                            </p>
                          )}
                        </div>
                      </Button>
                      {view === 'storage' ? (
                        <div className="absolute right-2 top-2 flex gap-1">
                          <Button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void runLifecycle(item.id, 'restore');
                            }}
                            disabled={isRestoring || isArchiving}
                            aria-label={`Restore ${item.name || item.category || 'wardrobe item'}`}
                            className="rounded-full bg-background/95 px-2 py-1 text-xs font-medium text-primary shadow-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                          >
                            Restore
                          </Button>
                          <Button
                            type="button"
                            onClick={(e) => openDeleteConfirmation(item, e)}
                            disabled={isDeleting}
                            aria-label={`Delete ${item.name || item.category || 'wardrobe item'} permanently`}
                            className="rounded-full bg-background/95 px-2 py-1 text-xs font-medium text-destructive shadow-sm hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive disabled:opacity-50"
                          >
                            Delete
                          </Button>
                        </div>
                      ) : (
                        <Button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void runLifecycle(item.id, 'archive');
                          }}
                          disabled={isArchiving || isRestoring}
                          aria-label={`Archive ${item.name || item.category || 'wardrobe item'}`}
                          className="absolute right-2 top-2 rounded-full bg-background/95 px-2 py-1 text-xs font-medium text-muted-foreground shadow-sm opacity-100 transition-opacity hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
                        >
                          Archive
                        </Button>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </TabsContent>
      </Tabs>

      {notice && (
        <div
          role="status"
          className="mt-8 flex items-center justify-between gap-4 rounded-xl border border-border bg-secondary px-4 py-3"
        >
          <p className="text-sm text-secondary-foreground">{noticeText(notice)}</p>
          <Button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded-lg px-2 py-1 text-sm font-medium text-secondary-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Dismiss
          </Button>
        </div>
      )}

      {outfits.length > 0 && (
        <div className="mt-8">
          <div className="mb-4 flex justify-between items-center">
            <h2 className="text-xl font-semibold tracking-tight text-foreground">My Outfits</h2>
          </div>
          {/* Issue 313 — `+ Create Outfit` is gone. An outfit is composed in the
              Fitting Room, and the Wardrobe only views, renames, deletes and
              re-renders the ones that exist, so this heading has one child. */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 sm:gap-4">
            {outfits.map((outfit) => {
              const coverState = outfitCoverState(outfit);
              const placeholder = coverPlaceholder(coverState);
              const lookImage = getOutfitLookImage(outfit.look);
              const latestStatus = outfit.latestGeneration?.status ?? null;
              const isGenerating = outfitHasActiveGeneration(outfit);
              const actionLabel = outfitActionLabel(outfit);
              return (
                <article
                  key={outfit.id}
                  className="overflow-hidden rounded-xl bg-background ring-1 ring-border transition-shadow hover:shadow-md"
                >
                  <Button
                    variant="ghost"
                    type="button"
                    onClick={() => handleOutfitClick(outfit)}
                    aria-label={`Edit ${outfit.name || 'outfit'}`}
                    className="block h-auto w-full rounded-none border-0 p-0 text-left whitespace-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <div className="aspect-[4/5] bg-muted">
                      {coverState === 'look' && lookImage ? (
                        <CachedImage
                          src={lookImage.src}
                          cacheKey={lookImage.cacheKey}
                          alt={outfit.name || 'Outfit'}
                          data-testid={`outfit-thumbnail-${outfit.id}`}
                          className="h-full w-full object-cover"
                        />
                      ) : coverState === 'never-generated' ? (
                        // The bundled placeholder: `latestGeneration` and `look` are
                        // both null, so this outfit has never been rendered. It is a
                        // graphic plus `Generate look`, never the image-unavailable
                        // state, and it makes no image request.
                        <OutfitCoverPlaceholder caption={placeholder!} />
                      ) : placeholder ? (
                        <div className="flex h-full flex-col items-center justify-center gap-1 px-2 text-center text-sm text-muted-foreground">
                          <span>{placeholder}</span>
                        </div>
                      ) : (
                        <div
                          data-testid={`outfit-cover-skeleton-${outfit.id}`}
                          aria-busy="true"
                          className="h-full w-full animate-pulse bg-muted"
                        />
                      )}
                    </div>
                    <div className="p-3">
                      <h3 className="truncate text-sm font-medium text-foreground">{outfit.name || 'Untitled Outfit'}</h3>
                      <p className="mt-1 text-xs text-muted-foreground">{outfit.wearableItems?.length ?? 0} items</p>
                    </div>
                  </Button>
                  {/* Sibling of the edit button: a button cannot be nested inside another. */}
                  <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2">
                    <OutfitLookBadge status={latestStatus} />
                    {isGenerating ? (
                      <span className="text-xs text-muted-foreground">Generating…</span>
                    ) : (
                      <Button
                        type="button"
                        onClick={() => openGenerateLook(outfit)}
                        aria-label={`${actionLabel} for ${outfit.name || 'outfit'}`}
                        className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-primary hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {actionLabel}
                      </Button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {outfits.length === 0 && (
        <div className="mt-8 bg-background shadow sm:rounded-lg p-6">
          {/* Issue 313 — the empty state names where outfits come from instead of
              offering a second creation path beside the Fitting Room. */}
          <p className="text-sm font-medium text-muted-foreground">No outfits yet</p>
          <p className="text-xs text-muted-foreground">
            Outfits are composed in the Fitting Room: stage pieces in a room, select up to five, then
            try them on or save them as an outfit.
          </p>
        </div>
      )}

      {isAddModalOpen && (
        <AddItemModal
          isOpen={isAddModalOpen}
          onClose={() => setIsAddModalOpen(false)}
          onSuccess={handleRefresh}
          // A confirmed photo is an ordinary item: refreshing puts it in front of
          // the page's aggregate status stream, and the live list lets each created
          // row show that item's tagging status without a new endpoint.
          items={wardrobeData}
          onItemsCreated={() => {
            // The Service creates the item with category 'pending', which an active
            // category filter excludes; clearing it keeps the new item in front of
            // the page's status stream so the dialog's row can leave processing.
            // No endpoint, interval or query is added.
            if (activeCategory !== 'all') {
              setActiveCategory('all');
              setFilters({});
            }
            void refetch();
          }}
        />
      )}

      {isOutfitModalOpen && (
        <OutfitModal
          isOpen={isOutfitModalOpen}
          onClose={handleOutfitModalClose}
          onSuccess={() => { void refreshOutfits(); }}
          onSaved={openGenerateLook}
          onNotice={() => { void refreshOutfits(); }}
          outfit={selectedOutfit ?? undefined}
        />
      )}

      <DeleteItemDialog
        isOpen={deleteTarget !== null}
        itemName={deleteTarget?.name}
        itemCategory={deleteTarget?.category}
        dependentOutfits={deletePreview.outfits}
        dependentTotal={deletePreview.total}
        previewFailed={deletePreview.isError}
        isSubmitting={isDeleting}
        failureMessage={deleteFailure}
        onCancel={cancelDeleteConfirmation}
        onConfirm={confirmDeleteItem}
        onRetryPreview={deletePreview.refetch}
      />

      {selectedItem && (
        <ItemDetailsModal
          item={selectedItem}
          isOpen={!!selectedItem}
          onClose={() => setSelectedItem(null)}
          onSuccess={() => {
            setSelectedItem(null);
            refetch();
          }}
          onDeleted={(outcome) => {
            // The dialog's own delete removed the row: it leaves every cached
            // list here, the dialog closes, and focus moves to what remains.
            removeItemFromLists(selectedItem.id);
            setSelectedItem(null);
            restoreFocusToList.current = true;
            if (outcome === 'already-gone') setNotice({ kind: 'item-already-gone' });
            void refetch();
          }}
          onRetagStarted={() => {
            // The message now outlives the dialog that asked for the re-tag; the
            // card picks up `Analyzing...` from the refreshed list.
            setSelectedItem(null);
            setNotice({ kind: 'retag-started' });
            void refetch();
          }}
        />
      )}

      <GenerateLookDialog
        isOpen={!!lookTarget}
        outfitName={lookTarget?.name ?? null}
        isSubmitting={isGeneratingLook || isStartingLook}
        errorMessage={lookError}
        onCancel={cancelGenerateLook}
        onConfirm={confirmGenerateLook}
      />
    </div>
  );
}
