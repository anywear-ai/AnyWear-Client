import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Collapsible, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from '@/components/ui/item';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  useInRouterContext,
  useLocation,
  useNavigate,
  type Location,
  type NavigateFunction,
} from 'react-router-dom';
import {
  useDeleteWardrobeItemsItemId,
  useGetWardrobeCategories,
  usePostWardrobeItemsItemIdRestore,
} from '../../api/endpoints/wardrobe/wardrobe';
import { useGetOutfits } from '../../api/endpoints/outfits/outfits';
import { postVtoGenerations } from '../../api/endpoints/vto/vto';
import { useGetUsersMe } from '../../api/endpoints/users/users';
import AddItemModal from './AddItemModal';
import OutfitModal from './OutfitModal';
import ItemDetailsModal from './ItemDetailsModal';
import GenerateLookDialog from './GenerateLookDialog';
import DeleteItemDialog from './DeleteItemDialog';
import CachedImage from '../../components/CachedImage';
import OutfitCoverPlaceholder from '../../components/OutfitCoverPlaceholder';
import OutfitLookBadge from '../../components/OutfitLookBadge';
import { getImageRendition, getOutfitLookImage } from '../../lib/image-utils';
import { outfitCoverState, coverPlaceholder } from '../../lib/outfitCover';
import {
  OUTFIT_LOOK_POLL_INTERVAL_MS,
  RECOGNIZED_LOOK_STATUSES,
  classifyOutfitLookAction,
  outfitLookLatestStatus,
  outfitLookRefetchInterval,
  type LocalLookState,
  type OutfitLookState,
} from '../../lib/outfit-look';
import { getErrorMessage, getHttpStatus } from '../../lib/errors';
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
import { connectSse, type SseConnectionState } from '../../lib/sse';
import { mergeWardrobeStatus } from '../../lib/status-arbitration';
import { useWardrobeList } from '../../hooks/useWardrobeList';
import { useDependentOutfitPreview } from '../../hooks/useDependentOutfitPreview';
import { isClientVersionRefused } from '../../store/clientVersionRefusalStore';
import { GetWardrobe200Item } from '../../api/model/getWardrobe200Item';
import { GetWardrobeParams } from '../../api/model/getWardrobeParams';
import { GetOutfits200OutfitsItem } from '../../api/model/getOutfits200OutfitsItem';
import { TaggingStatusResponse } from '../../api/model/taggingStatusResponse';
import { useQueryClient } from '@tanstack/react-query';
import { useAppMode } from '@/mobile/widthPolicy';
import {
  clearMyOutfitsArrivalIntent,
  readMyOutfitsArrivalIntent,
} from '@/mobile/screenReturn';
import {
  catchUpAcceptedOutfitLookHandoffs,
  clearAcceptedOutfitLookHandoff,
  peekAcceptedOutfitLookHandoffs,
} from '@/mobile/outfitLookHandoff';
import { consumeOutfitReturnFocus, peekOutfitReturnFocus } from '@/mobile/outfitReturnFocus';
import { normalizePathname } from '@/mobile/pathname';
import { usePhoneTopRowOutletElement } from '@/mobile/phoneTopRowOutlet';
import { updateOutfitLookAttempts, useOutfitLookAttempts } from '@/mobile/outfitLookAttemptStore';

function findOutfitCard(region: HTMLElement | null, outfitId: string): HTMLElement | null {
  if (region === null) return null;
  return Array.from(region.querySelectorAll<HTMLElement>('[data-outfit-opener]'))
    .find((element) => element.getAttribute('data-outfit-opener') === outfitId) ?? null;
}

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
      return <Badge variant="outline">Uploading...</Badge>;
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
type WardrobeView = 'active' | 'storage' | 'outfits';

/**
 * The page-owned, in-session attempt for one outfit's look request. It keeps the
 * original `Idempotency-Key` and the exact request body so a manual retry of the
 * same unresolved confirmation is a replay instead of a fresh UUID.
 */
interface LookAttempt {
  outfitId: string;
  idempotencyKey: string;
  body: { outfit_id: string };
  phase: 'submitting' | 'unresolved';
  baselineLatestGenerationId: string | null;
  errorMessage?: string | null;
}

/** Installed from a `202` before cache invalidation and cleared only by an authoritative read. */
interface AcceptedLookLatch {
  generationId: string;
  baselineLatestGenerationId: string | null;
}

/** The recognized latest-generation id of a structurally sound row, if any. */
function recognizedGenerationId(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const generation = value as { id?: unknown; status?: unknown };
  if (
    typeof generation.id !== 'string'
    || generation.id.length === 0
    || typeof generation.status !== 'string'
    || !RECOGNIZED_LOOK_STATUSES.includes(generation.status)
  ) {
    return null;
  }
  return generation.id;
}

function WardrobePageWithRouter() {
  const navigate = useNavigate();
  const location = useLocation();
  return <WardrobePageContent navigate={navigate} location={location} />;
}

export default function WardrobePage() {
  const inRouter = useInRouterContext();
  if (!inRouter) return <WardrobePageContent />;
  return <WardrobePageWithRouter />;
}

function WardrobePageContent({
  navigate,
  location,
}: {
  navigate?: NavigateFunction;
  location?: Location;
}) {
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isOutfitModalOpen, setIsOutfitModalOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState<GetWardrobe200Item | null>(null);
  // The page keeps the selected outfit's ID, never a copied row: the dialog reads
  // the live `/outfits` row on every render so polling updates its look state.
  const [selectedOutfitId, setSelectedOutfitId] = useState<string | null>(null);
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [filters, setFilters] = useState<GetWardrobeParams>({});
  // Issue 332 — the Active / Storage Box switch. The Storage Box is the only view
  // that offers a permanent delete; the active view exposes no lifecycle action on
  // its cards (archiving lives inside Item Details).
  const [view, setView] = useState<WardrobeView>('active');
  // The Storage Box list query starts only after the first Storage Box visit.
  // Once mounted it stays mounted beside Active and Outfits, so switching away
  // hides rather than unmounts the panel's real subtree and its last list state.
  const [hasVisitedStorage, setHasVisitedStorage] = useState(false);
  const [lifecycleFailure, setLifecycleFailure] = useState<string | null>(null);
  const [lookTarget, setLookTarget] = useState<{ id: string; name?: string | null } | null>(null);
  const [lookError, setLookError] = useState<string | null>(null);
  // Held from the confirm click until the request and its refreshes settle, so
  // the confirmation cannot start a second charge while the first one starts.
  const [isStartingLook, setIsStartingLook] = useState(false);
  // The module store is the single shared look-attempt table for both the
  // phone full page and these desktop/phone card dialogs: a held submitting
  // attempt from the other surface is visible here immediately.
  const lookAttempts = useOutfitLookAttempts();
  const updateLookAttempts = useCallback(
    (update: (previous: Record<string, LookAttempt>) => Record<string, LookAttempt>) => {
      updateOutfitLookAttempts(update);
    },
    [],
  );
  const [acceptedLooks, setAcceptedLooks] = useState<Record<string, AcceptedLookLatch>>(
    () => ({ ...peekAcceptedOutfitLookHandoffs() }),
  );
  const lookInFlightRef = useRef<string | null>(null);
  // Dismissing an idle confirmation reopens the editor and asks it to put focus
  // back on the Look action (or its heading when the refreshed state omits it).
  const [returnFocusToken, setReturnFocusToken] = useState(0);
  // A `202` closes both dialogs; this asks the page to return focus to the card
  // that originated the request (or the list region when the card is gone).
  const pendingCardFocusRef = useRef<string | null>(null);
  const outfitsRegionRef = useRef<HTMLDivElement>(null);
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
  const isPhone = useAppMode() === 'phone';
  const topRowOutletElement = usePhoneTopRowOutletElement();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pendingMyOutfitsFocus = useRef<string | null>(null);
  const consumedArrivalNonce = useRef<string | null>(null);

  const activeListRegionRef = useRef<HTMLDivElement>(null);
  const storageListRegionRef = useRef<HTMLDivElement>(null);

  // A look accepted from the phone Edit Outfit page (or a desktop direct-ID
  // Dialog) hands its latch off so Wardrobe's polling and authoritative-read
  // clearing keep running without a gap across the return.
  const wardrobeLocationPathname = location ? normalizePathname(location.pathname).toLowerCase() : undefined;
  // Subscribe before merging the pending snapshot: a 202 that lands after the
  // render snapshot but before this passive effect cannot fall through the gap
  // and be erased. Only the entries merged here are cleared; later events stay
  // pending for a future mount and still land in this mounted page.
  useEffect(() => catchUpAcceptedOutfitLookHandoffs((outfitId, latch) => {
    setAcceptedLooks((previous) => {
      const existing = previous[outfitId];
      if (existing
        && existing.generationId === latch.generationId
        && existing.baselineLatestGenerationId === latch.baselineLatestGenerationId) {
        return previous;
      }
      return { ...previous, [outfitId]: latch };
    });
  }), []);

  const queryClient = useQueryClient();

  // Active always reads the live list; Storage Box has its own `archive_status`
  // query so both peer panels keep their own mounted rows while the other is
  // hidden. The object identities are memoised because the list hook derives
  // its query key from them.
  const activeListFilters: GetWardrobeParams = useMemo(() => filters, [filters]);
  const storageListFilters: GetWardrobeParams = useMemo(
    () => ({ ...filters, archive_status: 'archived' }),
    [filters],
  );
  const {
    items: activeWardrobeData,
    isLoading: isActiveListLoading,
    refetch: refetchActiveList,
    notifyStreamState: notifyActiveStreamState,
  } = useWardrobeList(activeListFilters);
  const {
    items: storageWardrobeData,
    isLoading: isStorageListLoading,
    refetch: refetchStorageList,
    notifyStreamState: notifyStorageStreamState,
  } = useWardrobeList(storageListFilters, {
    enabled: hasVisitedStorage || view === 'storage',
  });
  const refetch = useCallback(async () => {
    const reads: Promise<unknown>[] = [refetchActiveList()];
    if (hasVisitedStorage) reads.push(refetchStorageList());
    await Promise.all(reads);
  }, [hasVisitedStorage, refetchActiveList, refetchStorageList]);
  const notifyStreamState = useCallback((state: SseConnectionState) => {
    notifyActiveStreamState(state);
    if (hasVisitedStorage) notifyStorageStreamState(state);
  }, [hasVisitedStorage, notifyActiveStreamState, notifyStorageStreamState]);

  const { data: categoriesResponse } = useGetWardrobeCategories();
  // The delete is awaited in the panel's handler: the outcome has to be known to
  // decide whether the card leaves and where the sentence goes.
  const { mutateAsync: deleteItem, isPending: isDeleting } = useDeleteWardrobeItemsItemId();
  const { mutateAsync: restoreItem, isPending: isRestoring } = usePostWardrobeItemsItemIdRestore();
  // Issue 332/350 — the delete confirmation renders from this preview. The dialog
  // enables confirmation only when the page holds every entry the Service counts,
  // so the hook sweeps the paged endpoint to the Service's exact `total`; nothing
  // renders until that sweep resolves, and reopening the panel re-reads it.
  const deletePreview = useDependentOutfitPreview(deleteTarget?.id);
  // A page-owned accepted latch or unresolved attempt keeps polling even while
  // the cached rows still show no active generation.
  const hasOutstandingLook = Object.keys(acceptedLooks).length > 0
    || Object.values(lookAttempts).some((attempt) => attempt.phase === 'unresolved');
  const outfitsQuery = useGetOutfits({
    query: {
      // Poll while an outfit has a Pending or Processing generation, and also
      // while this page holds an accepted generation latch or an unresolved
      // request — a stale cached row with no active status must not stop it.
      refetchInterval: (query) => (hasOutstandingLook
        ? OUTFIT_LOOK_POLL_INTERVAL_MS
        : outfitLookRefetchInterval(
          query.state.data as { outfits?: OutfitLookState[] } | undefined,
        )),
    },
  });
  const outfitsResponse = outfitsQuery.data;
  // Credits poll alongside the outfits while an accepted/unresolved latch exists.
  useGetUsersMe({
    query: {
      enabled: hasOutstandingLook,
      refetchInterval: hasOutstandingLook ? OUTFIT_LOOK_POLL_INTERVAL_MS : false,
    },
  });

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

  const hasInFlightItem = activeWardrobeData.some(isInFlightItem)
    || storageWardrobeData.some(isInFlightItem);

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
   * Issue 332 — returning a Storage Box item to the active view is one request
   * and one row write, and the list is re-read afterwards because the restored
   * item leaves the archived list it was in.
   */
  const runRestore = async (id: string) => {
    setLifecycleFailure(null);
    try {
      await restoreItem({ itemId: id });
    } catch (error) {
      if (isClientVersionRefused()) return;
      setLifecycleFailure(describeWardrobeItemLifecycleFailure(error, 'restore'));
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
    const region = view === 'storage' ? storageListRegionRef.current : activeListRegionRef.current;
    region?.focus();
  }, [deleteTarget, selectedItem, view]);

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

  const outfits = useMemo(() => outfitsResponse?.outfits ?? [], [outfitsResponse]);

  // Cold Edit Outfit fallback brings the existing My Outfits section into view
  // and moves focus to its heading/list region. The one-shot router state is
  // consumed (cleared by a state-only replace) so a later independent Wardrobe
  // visit never replays it; no new route, query or hash exists.
  useEffect(() => {
    if (!location || !navigate) return;
    const intent = readMyOutfitsArrivalIntent(location.state);
    if (intent === null || consumedArrivalNonce.current === intent.nonce) return;
    consumedArrivalNonce.current = intent.nonce;
    pendingMyOutfitsFocus.current = intent.nonce;
    setView('outfits');
    navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: clearMyOutfitsArrivalIntent(location.state) },
    );
  }, [location, navigate]);

  useEffect(() => {
    if (pendingMyOutfitsFocus.current === null) return;
    if (view !== 'outfits') return;
    const region = outfitsRegionRef.current;
    if (region !== null) {
      const focus = peekOutfitReturnFocus();
      const card = focus === null ? null : findOutfitCard(region, focus.outfitId);
      if (focus !== null && card !== null) {
        card.scrollIntoView({ block: 'nearest' });
        card.focus();
        consumeOutfitReturnFocus(focus.nonce);
        pendingMyOutfitsFocus.current = null;
        return;
      }
      region.scrollIntoView({ block: 'start' });
      region.focus();
      pendingMyOutfitsFocus.current = null;
      return;
    }
    if (!outfitsQuery.isLoading) {
      headingRef.current?.focus();
      pendingMyOutfitsFocus.current = null;
    }
  }, [outfits, outfitsQuery.isLoading, view]);

  useEffect(() => {
    if (pendingMyOutfitsFocus.current !== null) return;
    const focus = peekOutfitReturnFocus();
    if (focus === null) return;
    if (wardrobeLocationPathname && wardrobeLocationPathname !== '/wardrobe') return;
    if (view !== 'outfits') {
      // Select the outfits panel in a task, then this effect focuses the card.
      const timer = window.setTimeout(() => setView('outfits'), 0);
      return () => window.clearTimeout(timer);
    }
    if (outfitsQuery.isLoading) return;
    const region = outfitsRegionRef.current;
    const card = findOutfitCard(region, focus.outfitId);
    if (card !== null) {
      card.scrollIntoView({ block: 'nearest' });
      card.focus();
    } else {
      const target = region ?? headingRef.current;
      target?.scrollIntoView?.({ block: 'start' });
      target?.focus();
    }
    consumeOutfitReturnFocus(focus.nonce);
  }, [outfits, outfitsQuery.isLoading, wardrobeLocationPathname, view]);

  const selectedOutfit = selectedOutfitId === null
    ? null
    : outfits.find((candidate) => candidate.id === selectedOutfitId) ?? null;

  const localLookState = (outfitId: string): LocalLookState => {
    if (acceptedLooks[outfitId]) return 'accepted';
    const attempt = lookAttempts[outfitId];
    if (attempt?.phase === 'submitting') return 'submitting';
    if (attempt?.phase === 'unresolved') return 'unresolved';
    return 'idle';
  };

  /**
   * The authoritative `/outfits` read is the only thing that clears an accepted
   * latch or an unresolved attempt: either it reflects the accepted generation in
   * a recognized state, or a newer latest generation has superseded it. A stale
   * or failed read leaves the latch and its polling in place.
   */
  useEffect(() => {
    const rows = outfitsResponse?.outfits;
    if (!Array.isArray(rows)) return;
    // Reconcile the page-owned latches in a task rather than synchronously in
    // the effect body: the authoritative rows are already in hand when it runs.
    const timer = window.setTimeout(() => {
      setAcceptedLooks((previous) => {
        let changed = false;
        const next: Record<string, AcceptedLookLatch> = {};
        for (const [outfitId, latch] of Object.entries(previous)) {
          const row = rows.find((outfit) => outfit.id === outfitId);
          const latestId = recognizedGenerationId(row?.latestGeneration);
          const reflects = latestId === latch.generationId;
          const superseded = latestId !== null
            && latestId !== latch.generationId
            && latestId !== latch.baselineLatestGenerationId;
          if (reflects || superseded) {
            clearAcceptedOutfitLookHandoff(outfitId);
            changed = true;
            continue;
          }
          next[outfitId] = latch;
        }
        return changed ? next : previous;
      });
      updateLookAttempts((previous) => {
        let changed = false;
        const next: Record<string, LookAttempt> = { ...previous };
        for (const [outfitId, attempt] of Object.entries(previous)) {
          if (attempt.phase !== 'unresolved') continue;
          const row = rows.find((outfit) => outfit.id === outfitId);
          const latestId = recognizedGenerationId(row?.latestGeneration);
          if (latestId !== null && latestId !== attempt.baselineLatestGenerationId) {
            delete next[outfitId];
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [outfitsResponse, updateLookAttempts]);

  // A `202` closes both dialogs; focus returns to the originating card opener,
  // or to the list region when the refreshed list no longer holds that card.
  useEffect(() => {
    const outfitId = pendingCardFocusRef.current;
    if (outfitId === null) return;
    if (lookTarget !== null || isOutfitModalOpen) return;
    const opener = document.querySelector(`[data-outfit-opener="${outfitId}"]`);
    if (opener instanceof HTMLElement) opener.focus();
    else outfitsRegionRef.current?.focus();
    pendingCardFocusRef.current = null;
  }, [lookTarget, isOutfitModalOpen, outfits]);

  const handleOutfitClick = (outfit: GetOutfits200OutfitsItem) => {
    if (isPhone && navigate) {
      navigate(`/wardrobe/outfits/${outfit.id}`);
      return;
    }
    setSelectedOutfitId(outfit.id);
    setIsOutfitModalOpen(true);
  };

  const handleOutfitModalClose = () => {
    if (lookInFlightRef.current !== null) return;
    setIsOutfitModalOpen(false);
    setSelectedOutfitId(null);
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

  const requestLookFromEditor = (outfit: GetOutfits200OutfitsItem) => {
    setLookError(null);
    setLookTarget({ id: outfit.id, name: outfit.name ?? null });
    // Close the editor without clearing the selected ID: the local name draft
    // stays in the mounted editor and returns intact after an idle cancellation.
    setIsOutfitModalOpen(false);
  };

  const recoverLookRequest = (outfitId: string) => {
    const attempt = lookAttempts[outfitId];
    if (!attempt || attempt.phase !== 'unresolved') return;
    setLookError(attempt.errorMessage ?? null);
    setLookTarget({
      id: outfitId,
      name: outfits.find((outfit) => outfit.id === outfitId)?.name ?? null,
    });
    setIsOutfitModalOpen(false);
  };

  const cancelGenerateLook = () => {
    // Idle cancellation starts nothing and spends nothing; an unresolved attempt
    // stays page-owned so reopening can retry it with the same key.
    if (lookInFlightRef.current !== null) return;
    setLookTarget(null);
    setLookError(null);
    if (selectedOutfitId !== null && outfits.some((outfit) => outfit.id === selectedOutfitId)) {
      setIsOutfitModalOpen(true);
      setReturnFocusToken((token) => token + 1);
    } else if (selectedOutfitId !== null) {
      setSelectedOutfitId(null);
      outfitsRegionRef.current?.focus();
    }
  };

  const confirmGenerateLook = async () => {
    if (!lookTarget || lookInFlightRef.current !== null) return;
    const outfitId = lookTarget.id;
    const existing = lookAttempts[outfitId];
    // A held attempt from another surface is already in the shared table;
    // never mint a fresh UUID while its POST is still unresolved.
    if (existing?.phase === 'submitting') return;
    const reuseAttempt = existing?.phase === 'unresolved' && existing.outfitId === outfitId
      ? existing
      : null;
    const liveRow = outfits.find((outfit) => outfit.id === outfitId);
    if (reuseAttempt === null) {
      // The same single classifier also gates a fresh spend: a live row that no
      // longer offers a normal look action must not be confirmed on stale evidence.
      const gate = classifyOutfitLookAction(liveRow, localLookState(outfitId));
      if (gate.action === null) {
        setLookError('This outfit changed. Close this dialog to check its current look status.');
        return;
      }
    }
    const attempt: LookAttempt = reuseAttempt ?? {
      outfitId,
      idempotencyKey: crypto.randomUUID(),
      // Mode A body: outfit_id alone, never base_photo_id.
      body: { outfit_id: outfitId },
      phase: 'submitting',
      baselineLatestGenerationId: recognizedGenerationId(liveRow?.latestGeneration),
    };
    const submittingAttempt: LookAttempt = { ...attempt, phase: 'submitting' };
    lookInFlightRef.current = outfitId;
    setIsStartingLook(true);
    setLookError(null);
    updateLookAttempts((previous) => ({ ...previous, [outfitId]: submittingAttempt }));
    try {
      const result = await postVtoGenerations(attempt.body, {
        headers: { 'Idempotency-Key': attempt.idempotencyKey },
      });
      const generationId = typeof result?.generation_id === 'string' && result.generation_id.length > 0
        ? result.generation_id
        : null;
      if (generationId === null) {
        throw new Error('The Service did not confirm the look request. Check the status before trying again.');
      }
      // Install the accepted latch BEFORE and independently of invalidation.
      setAcceptedLooks((previous) => ({
        ...previous,
        [outfitId]: {
          generationId,
          baselineLatestGenerationId: attempt.baselineLatestGenerationId,
        },
      }));
      updateLookAttempts((previous) => {
        const next = { ...previous };
        delete next[outfitId];
        return next;
      });
      setLookTarget(null);
      setLookError(null);
      setIsStartingLook(false);
      lookInFlightRef.current = null;
      pendingCardFocusRef.current = outfitId;
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['/outfits'] as const }),
        queryClient.invalidateQueries({ queryKey: ['/users/me'] as const }),
      ]);
    } catch (error) {
      const status = getHttpStatus(error);
      const definitive = typeof status === 'number' && status >= 400 && status < 500;
      lookInFlightRef.current = null;
      setIsStartingLook(false);
      if (definitive) {
        // A documented refusal clears the unaccepted attempt: a later deliberate
        // retry is a new explicit confirmation with a fresh key.
        updateLookAttempts((previous) => {
          const next = { ...previous };
          delete next[outfitId];
          return next;
        });
        setLookError(getErrorMessage(error, 'Failed to start the look generation'));
      } else {
        const message = getErrorMessage(
          error,
          'We could not confirm whether the look started. Check the status before trying again.',
        );
        updateLookAttempts((previous) => ({
          ...previous,
          [outfitId]: { ...attempt, phase: 'unresolved', errorMessage: message },
        }));
        setLookError(message);
      }
    }
  };

  const wardrobeTabTriggerClass = isPhone
    ? 'h-11 min-w-0 flex-1 basis-0 flex-col gap-0 whitespace-normal border-0 rounded-none bg-transparent px-0.5 py-0 text-center text-xs leading-4 font-medium text-muted-foreground shadow-none transition-none after:inset-x-0 after:bottom-0! after:h-[3px]! after:rounded-none! after:bg-foreground motion-reduce:after:transition-none! data-active:bg-transparent data-active:text-foreground data-active:font-bold data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-transparent'
    : 'h-8 flex-none basis-auto whitespace-nowrap border-0 rounded-none bg-transparent px-1.5 py-0 text-sm leading-5 font-medium text-muted-foreground shadow-none transition-none after:inset-x-0 after:bottom-0! after:h-[3px]! after:rounded-none! after:bg-foreground motion-reduce:after:transition-none! data-active:bg-transparent data-active:text-foreground data-active:font-bold data-active:shadow-none dark:data-active:border-transparent dark:data-active:bg-transparent';

  const wardrobeTabList = (
    <TabsList
      variant="line"
      className={isPhone
        ? 'h-11 w-full min-w-0 flex-1 items-stretch gap-0 rounded-none bg-transparent p-0'
        : 'h-8 w-fit flex-none items-center gap-1 rounded-none bg-transparent p-0'}
    >
      <TabsTrigger value="active" className={wardrobeTabTriggerClass}>Active</TabsTrigger>
      <TabsTrigger value="storage" className={wardrobeTabTriggerClass}>Storage Box</TabsTrigger>
      <TabsTrigger value="outfits" className={wardrobeTabTriggerClass}>My Outfits</TabsTrigger>
    </TabsList>
  );

  const renderItemPanel = (
    panelView: 'active' | 'storage',
    items: GetWardrobe200Item[],
    isLoading: boolean,
  ) => (
    <>
          {panelView === 'storage' && lifecycleFailure && (
            <Alert variant="destructive">
              <AlertDescription>{lifecycleFailure}</AlertDescription>
            </Alert>
          )}

          {panelView === 'active' && categories.length > 0 && (
            <div
              role="group"
              aria-label="Filter wardrobe by category"
              className="mb-5 flex flex-wrap gap-2"
            >
              <Button
                type="button"
                size="sm"
                variant={activeCategory === 'all' ? 'default' : 'outline'}
                aria-pressed={activeCategory === 'all'}
                onClick={() => handleCategoryFilter('all')}
              >
                All
              </Button>
              {categories.map((cat) => (
                <Button
                  key={cat}
                  type="button"
                  size="sm"
                  variant={activeCategory === cat ? 'default' : 'outline'}
                  aria-pressed={activeCategory === cat}
                  onClick={() => handleCategoryFilter(cat)}
                >
                  {cat}
                </Button>
              ))}
            </div>
          )}

          {/* The focus target a confirmed delete moves to: the region that holds
              whatever cards remain, including the empty state. It is programmatically
              focusable only, so it adds no tab stop. */}
          <div
            ref={panelView === 'active' ? activeListRegionRef : storageListRegionRef}
            tabIndex={-1}
            aria-label="Wardrobe items"
            role="region"
            className="focus:outline-none"
          >
            {isLoading ? (
              <div className="py-12 text-center">
                <Spinner aria-label="Loading wardrobe" />
              </div>
            ) : items.length === 0 ? (
              <Card>
                <CardContent>
                  <div className="text-center">
                    <p className="text-muted-foreground">
                      {panelView === 'storage'
                        ? 'The Storage Box is empty. Archived items wait here until you restore or delete them.'
                        : 'Your wardrobe is empty. Tap "Add Item" to get started.'}
                    </p>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5">
                {items.map((item) => {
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
                      className="relative"
                    >
                      <Collapsible>
                        <CollapsibleTrigger
                          nativeButton={false}
                          disabled={isProcessing}
                          render={(
                            <Item
                              variant="outline"
                              aria-label={`View ${item.name || item.category || 'wardrobe item'} details`}
                              onClick={() => {
                                if (isProcessing) return;
                                if (isPhone && navigate) {
                                  navigate(`/wardrobe/items/${item.id}`);
                                  return;
                                }
                                setSelectedItem(item);
                              }}
                            />
                          )}
                        >
                          <div className="aspect-[4/5] w-full bg-muted">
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
                          <ItemContent className="min-w-0">
                            <div className="flex w-full min-w-0 items-start justify-between gap-2">
                              <div
                                data-bounded-title
                                data-testid={`wardrobe-item-title-${item.id}`}
                                className="min-w-0 flex-1"
                              >
                                <ItemTitle className="w-full min-w-0">
                                  <h3 className="block w-full min-w-0 truncate">
                                    {item.name || item.category || 'Unknown'}
                                  </h3>
                                </ItemTitle>
                              </div>
                              {statusBadge && <span className="shrink-0">{statusBadge}</span>}
                            </div>
                            {(color || material) && (
                              <ItemDescription>
                                {[color, material].filter(Boolean).join(' • ')}
                              </ItemDescription>
                            )}
                          </ItemContent>
                        </CollapsibleTrigger>
                      </Collapsible>
                      {panelView === 'storage' && (
                        <div className="mt-1 flex justify-end gap-1">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              void runRestore(item.id);
                            }}
                            disabled={isRestoring}
                            aria-label={`Restore ${item.name || item.category || 'wardrobe item'}`}
                          >
                            Restore
                          </Button>
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            onClick={(e) => openDeleteConfirmation(item, e)}
                            disabled={isDeleting}
                            aria-label={`Delete ${item.name || item.category || 'wardrobe item'} permanently`}
                          >
                            Delete
                          </Button>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </div>
    </>
  );

  const outfitsPanel = (
    <div
      ref={outfitsRegionRef}
      tabIndex={-1}
      role="region"
      aria-label="My Outfits"
      className="focus:outline-none"
    >
      <div className="mb-4 flex justify-between items-center">
        <h2 className="text-xl font-semibold tracking-tight text-foreground">My Outfits</h2>
      </div>
      {outfits.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 sm:gap-4">
          {outfits.map((outfit) => {
            const coverState = outfitCoverState(outfit);
            const placeholder = coverPlaceholder(coverState);
            const lookImage = getOutfitLookImage(outfit.look);
            const localState = localLookState(outfit.id);
            const latestStatus = outfitLookLatestStatus(outfit);
            // Locally marked request states own the passive status copy: a stale
            // badge from an older cached row must not read as the live result.
            const badgeStatus = localState === 'idle' ? latestStatus : null;
            const activeCopy = localState === 'accepted'
              ? (outfitsQuery.isError ? 'Look started; status unavailable' : 'Generating…')
              : localState === 'submitting'
                ? 'Generating…'
                : localState === 'unresolved'
                  ? 'Checking look status…'
                  : latestStatus === 'Pending' || latestStatus === 'Processing'
                    ? 'Generating…'
                    : null;
            const showStatusRow = badgeStatus === 'Pending'
              || badgeStatus === 'Processing'
              || badgeStatus === 'Failed'
              || activeCopy !== null;
            return (
              <article
                key={outfit.id}
                // A grid row stretches every card to the tallest sibling. The
                // flex column + `mt-auto` status row keeps a trailing badge at
                // the actual card bottom-right, even beside a taller active row.
                className="relative flex h-full flex-col"
              >
                <Collapsible>
                  <CollapsibleTrigger
                    nativeButton={false}
                    render={(
                      <Item
                        variant="outline"
                        aria-label={`Edit ${outfit.name || 'outfit'}`}
                        data-outfit-opener={outfit.id}
                        onClick={() => handleOutfitClick(outfit)}
                      />
                    )}
                  >
                    <div className="aspect-[4/5] w-full bg-muted">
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
                    <ItemContent className="min-w-0">
                      <div
                        data-bounded-title
                        data-testid={`outfit-title-${outfit.id}`}
                        className="w-full min-w-0"
                      >
                        <ItemTitle className="w-full min-w-0">
                          <h3 className="block w-full min-w-0 truncate">
                            {outfit.name || 'Untitled Outfit'}
                          </h3>
                        </ItemTitle>
                      </div>
                      <ItemDescription>{outfit.wearableItems?.length ?? 0} items</ItemDescription>
                    </ItemContent>
                  </CollapsibleTrigger>
                </Collapsible>
                {/* Issue 510 — the card's only interactive element is the opener.
                    A passive status row sits in normal flow below the title and
                    item count, outside the opener; no look action exists here. */}
                {showStatusRow && (
                  <ItemFooter
                    data-testid={`outfit-status-row-${outfit.id}`}
                    className="mt-auto flex basis-auto flex-wrap items-center justify-end gap-2 pt-1"
                  >
                    <OutfitLookBadge status={badgeStatus} />
                    {activeCopy && (
                      <span className="text-xs text-muted-foreground">{activeCopy}</span>
                    )}
                  </ItemFooter>
                )}
              </article>
            );
          })}
        </div>
      ) : (
        <Card>
          <CardContent>
            {/* Issue 313 — the empty state names where outfits come from instead of
                offering a second creation path beside the Fitting Room. */}
            <p className="text-sm font-medium text-muted-foreground">No outfits yet</p>
            <p className="text-xs text-muted-foreground">
              Outfits are composed in the Fitting Room: stage pieces in a room, select up to five, then
              try them on or save them as an outfit.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );

  return (
    <div>
      <div className="flex justify-between items-center gap-4 mb-6">
        <div>
          <p className="text-sm font-medium text-primary">Your collection</p>
          <h1 ref={headingRef} tabIndex={-1} className="mt-1 text-2xl font-semibold tracking-tight text-foreground outline-none">Wardrobe</h1>
        </div>
        <Button
          onClick={() => {
            if (isPhone && navigate) {
              navigate('/wardrobe/add-photo');
              return;
            }
            setIsAddModalOpen(true);
          }}
        >
          Add Item
        </Button>
      </div>

      {/* Issue 332 — the two lifecycle layers. The Storage Box is the only view
          that offers a permanent delete; active-item Archive lives in Item Details. */}
      <div className="mb-5">
      <Tabs
        value={view}
        onValueChange={(nextView) => {
          if (nextView === 'active' || nextView === 'storage' || nextView === 'outfits') {
            setView(nextView);
            setLifecycleFailure(null);
            if (nextView === 'storage') setHasVisitedStorage(true);
          }
        }}
      >
        {isPhone && topRowOutletElement !== null
          ? createPortal(wardrobeTabList, topRowOutletElement)
          : wardrobeTabList}
        <TabsContent value="active" keepMounted className="min-w-0">
          {renderItemPanel('active', activeWardrobeData, isActiveListLoading)}
        </TabsContent>
        <TabsContent value="storage" keepMounted className="min-w-0">
          {renderItemPanel('storage', storageWardrobeData, isStorageListLoading)}
        </TabsContent>
        <TabsContent value="outfits" keepMounted className="min-w-0">
          {outfitsPanel}
        </TabsContent>
      </Tabs>
      </div>
      {notice && (
        <div
          role="status"
          className="mt-8 flex items-center justify-between gap-4"
        >
          <p className="text-sm text-secondary-foreground">{noticeText(notice)}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setNotice(null)}
          >
            Dismiss
          </Button>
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
          items={activeWardrobeData}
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

      {/* Kept mounted while the standalone confirmation is open (`isOpen` false)
          so the local name draft survives an idle cancellation and returns with
          the reopened editor. */}
      {selectedOutfit && (
        <OutfitModal
          key={selectedOutfit.id}
          isOpen={isOutfitModalOpen}
          onClose={handleOutfitModalClose}
          onSuccess={() => { void refreshOutfits(); }}
          onNotice={() => { void refreshOutfits(); }}
          outfit={selectedOutfit}
          lookState={localLookState(selectedOutfit.id)}
          lookStatusUnavailable={Boolean(outfitsQuery.isError)}
          onRequestLook={requestLookFromEditor}
          onRecoverLook={recoverLookRequest}
          returnFocusToken={returnFocusToken}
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
        outfitName={lookTarget
          ? (outfits.find((outfit) => outfit.id === lookTarget.id)?.name ?? lookTarget.name ?? null)
          : null}
        isSubmitting={isStartingLook
          || (lookTarget !== null && lookAttempts[lookTarget.id]?.phase === 'submitting')}
        errorMessage={lookError}
        isRecovery={!!lookTarget && lookAttempts[lookTarget.id]?.phase === 'unresolved'}
        onCancel={cancelGenerateLook}
        onConfirm={confirmGenerateLook}
      />
    </div>
  );
}
