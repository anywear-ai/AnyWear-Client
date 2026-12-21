import { useState, useCallback, useMemo, useLayoutEffect, useRef, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Navigate, useInRouterContext, useLocation } from 'react-router-dom';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/mobile/TouchButton';
import FittingRoomErrorBoundary from '../../components/fitting-room/FittingRoomErrorBoundary';
import CreditDisplay from '../../components/fitting-room/CreditDisplay';
import BasePhotoSelector from '../../components/fitting-room/BasePhotoSelector';
import StylePromptInput from '../../components/fitting-room/StylePromptInput';
import ResultArea from '../../components/fitting-room/ResultArea';
import OutfitLookupNotice from '../../components/fitting-room/OutfitLookupNotice';
import VtoHistorySection from '../../components/fitting-room/VtoHistorySection';
import AddFromOutfitChooser from '../../components/fitting-room/AddFromOutfitChooser';
import RoomSwitcher from '../../components/fitting-room/RoomSwitcher';
import RoomWardrobeList from '../../components/fitting-room/RoomWardrobeList';
import ToTryOnList, { MAX_TICKED_ITEMS } from '../../components/fitting-room/ToTryOnList';
import TryItOnSwitch from '../../components/fitting-room/TryItOnSwitch';
import ComposeActionButton from '../../components/fitting-room/ComposeActionButton';
import RoomNameDialog, { DEFAULT_ROOM_NAME, UNNAMED_ROOM_NAME } from '../../components/fitting-room/RoomNameDialog';
import RoomDeleteDialog from '../../components/fitting-room/RoomDeleteDialog';
import useVtoGeneration from '../../hooks/useVtoGeneration';
import useVtoRating from '../../hooks/useVtoRating';
import { useGetUsersMe } from '../../api/endpoints/users/users';
import { useGetVtoBasePhotos } from '../../api/endpoints/vto/vto';
import { useGetOutfitsLookup, usePostOutfits } from '../../api/endpoints/outfits/outfits';
import {
  getGetFittingRoomsFittingRoomIdQueryKey,
  useDeleteFittingRoomsFittingRoomId,
  useDeleteFittingRoomsFittingRoomIdItemsWearableItemId,
  useGetFittingRooms,
  useGetFittingRoomsFittingRoomId,
  usePatchFittingRoomsFittingRoomId,
  usePostFittingRooms,
  usePostFittingRoomsFittingRoomIdItems,
} from '../../api/endpoints/fitting-rooms/fitting-rooms';
import { resolveBasePhotoSelection } from '../../lib/basePhotoSelection';
import { describeSelectionRefusal } from '../../lib/fittingRoomRefusal';
import { describeSavedOutfitNotice } from '../../lib/outfitCover';
import { getErrorMessage, getHttpStatus } from '../../lib/errors';
import { addFromOutfitRefusalMessage } from '../../lib/addFromOutfit';
import { isClientVersionRefused } from '../../store/clientVersionRefusalStore';
import type { PostVtoGenerationsBody } from '../../api/model/postVtoGenerationsBody';
import { useAppMode } from '../../mobile/widthPolicy';
import { useRouteHistoryVersion } from '../../mobile/routeHistory';
import { isPhoneSurface } from '../../mobile/phoneOwnedPresentation';
import { normalizePathname } from '@/mobile/pathname';
import {
  ADD_FROM_OUTFIT_PATH,
  PhoneAddFromOutfitPage,
  PhoneFittingRoomHub,
  PhoneFittingRoomWizardRoute,
} from './PhoneFittingRoom';
import { AppDialog } from '@/mobile/ResponsiveOverlay';
import {
  claimAddFromOutfit,
  isAddFromOutfitClaimActive,
  releaseAddFromOutfitClaim,
} from '@/mobile/fittingRoomSession';
import type { GetOutfits200OutfitsItem } from '@/api/model/getOutfits200OutfitsItem';

/** The sentence a sixth tick shows: refused on the Client, before any request. */
const TOO_MANY_SELECTED = `You can try on up to ${MAX_TICKED_ITEMS} at a time. Unselect one to add another.`;

/**
 * Issue 313 — the Fitting Room, the only place an outfit is composed.
 *
 * The page opens the caller's default room (`GET /fitting-rooms` creates it on the
 * first read), lists that room's `Wardrobe` and `To try on` areas, and composes one
 * outfit from the ticked subset: render it (default, 1 credit) or save it without a
 * look (no credit). The staged set is the room's server state; which of those rows
 * is ticked is this page's view state and is never persisted.
 *
 * Issue 351 — a `Wardrobe` tile stages or unstages the piece it shows, and a
 * `To try on` tile ticks it. The page numbers the whole path in the order it is
 * taken: `Wardrobe` is Step 1, `To try on` Step 2, then the base photo, the
 * compose panel and the result. `Style Prompt` and `History` carry no number.
 *
 * Both write paths and the lookup share one refusal handler: the Service names the
 * refused ids in `details`, the page unticks exactly those, re-reads the room and
 * asks the user to try again. It never shrinks the request behind the user's back,
 * because a smaller set would compose a different outfit than the one selected.
 */
export function FittingRoomDesktopPage() {
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [tickedIds, setTickedIds] = useState<string[]>([]);
  const [tryItOnNow, setTryItOnNow] = useState(true);
  const [chosenBasePhotoId, setChosenBasePhotoId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [isNameDialogOpen, setIsNameDialogOpen] = useState(false);
  const [nameDialogMode, setNameDialogMode] = useState<'create' | 'rename'>('create');
  const [roomActionError, setRoomActionError] = useState<string | null>(null);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isAddFromOutfitOpen, setIsAddFromOutfitOpen] = useState(false);
  const [addFromOutfitCommitting, setAddFromOutfitCommitting] = useState(false);
  const [addFromOutfitError, setAddFromOutfitError] = useState<string | null>(null);
  const addFromOutfitButtonRef = useRef<HTMLButtonElement | null>(null);
  const addFromOutfitFocusAfterClose = useRef(false);
  const addFromOutfitOwnerRef = useRef(0);
  const addFromOutfitOpenRef = useRef(false);
  const desktopMountedRef = useRef(true);
  useEffect(() => {
    desktopMountedRef.current = true;
    return () => {
      desktopMountedRef.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    addFromOutfitOpenRef.current = isAddFromOutfitOpen;
  }, [isAddFromOutfitOpen]);

  const queryClient = useQueryClient();
  const { generate, result, isTerminal, errorMessage, isPolling, isStarting, vtoId } = useVtoGeneration();
  const { save: saveRating, failures: ratingFailures, echoResetTokens: ratingEchoResetTokens } = useVtoRating();
  const { data: user } = useGetUsersMe();
  // The same `['/vto/base-photos']` query the selector runs: one request and two
  // subscribers, so the preselect reads the list it already fetched.
  const { data: basePhotos, isLoading: isLoadingBasePhotos } = useGetVtoBasePhotos();

  // ── The open room ─────────────────────────────────────────────────────────
  // The list read is creating: a caller with no room gets a default one in this
  // same response, so the page never asks the user to create a room first.
  const { data: roomsResponse, isError: isRoomsError } = useGetFittingRooms();
  const rooms = useMemo(() => roomsResponse?.fittingRooms ?? [], [roomsResponse]);
  // The default room is first in the Service's order. A selection that no longer
  // exists (a deleted room) falls back to it without an effect writing state.
  const activeRoomId = selectedRoomId && rooms.some((room) => room.id === selectedRoomId)
    ? selectedRoomId
    : rooms[0]?.id ?? null;

  // A→B→A counts as two selection changes even though the id returns to A.
  const selectionEpochRef = useRef<{ roomId: string | null; revision: number }>({
    roomId: activeRoomId,
    revision: 0,
  });
  useLayoutEffect(() => {
    if (selectionEpochRef.current.roomId !== activeRoomId) {
      selectionEpochRef.current = {
        roomId: activeRoomId,
        revision: selectionEpochRef.current.revision + 1,
      };
    }
  }, [activeRoomId]);

  const roomQuery = useGetFittingRoomsFittingRoomId(activeRoomId ?? '', {
    query: { enabled: activeRoomId !== null, retry: false },
  });
  const room = activeRoomId ? roomQuery.data ?? null : null;
  const stagedItems = useMemo(() => room?.items ?? [], [room]);
  /** The open room's staged ids: what a `Wardrobe` tile reads its own state from. */
  const stagedIds = useMemo(() => stagedItems.map((item) => item.id), [stagedItems]);
  const refetchRoom = roomQuery.refetch;

  const { mutateAsync: stageItems, isPending: isStaging } = usePostFittingRoomsFittingRoomIdItems();
  const { mutateAsync: removeStagedItem, isPending: isRemoving } = useDeleteFittingRoomsFittingRoomIdItemsWearableItemId();
  const { mutateAsync: createRoom, isPending: isCreatingRoom } = usePostFittingRooms();
  const { mutateAsync: renameRoom, isPending: isRenamingRoom } = usePatchFittingRoomsFittingRoomId();
  const { mutateAsync: deleteRoom, isPending: isDeletingRoom } = useDeleteFittingRoomsFittingRoomId();
  const { mutateAsync: saveOutfit } = usePostOutfits();

  // Ticks are the user's intent; the effective selection is derived from it and
  // the room on every render, so a removed row cannot leave a phantom tick behind.
  const tickedInRoom = useMemo(
    () => tickedIds.filter((id) => stagedItems.some((item) => item.id === id)),
    [tickedIds, stagedItems],
  );
  const tickableSelectedCount = useMemo(
    () => stagedItems.filter((item) => item.archivedAt === null && tickedInRoom.includes(item.id)).length,
    [stagedItems, tickedInRoom],
  );

  // A tick edit counts even if the same set returns later; the claim compares it.
  const tickRevisionRef = useRef(0);
  const lastTickedIdsRef = useRef<string[]>(tickedIds);
  const activeRoomIdRef = useRef<string | null>(activeRoomId);
  const acceptedGenerationIdRef = useRef(vtoId);
  useLayoutEffect(() => {
    if (lastTickedIdsRef.current !== tickedIds) {
      lastTickedIdsRef.current = tickedIds;
      tickRevisionRef.current += 1;
    }
  }, [tickedIds]);
  useLayoutEffect(() => {
    activeRoomIdRef.current = activeRoomId;
  }, [activeRoomId]);
  useLayoutEffect(() => {
    acceptedGenerationIdRef.current = vtoId;
  }, [vtoId]);

  useEffect(() => {
    if (isAddFromOutfitOpen) return;
    if (!addFromOutfitFocusAfterClose.current) return;
    addFromOutfitFocusAfterClose.current = false;
    const button = addFromOutfitButtonRef.current;
    button?.scrollIntoView({ block: 'nearest' });
    button?.focus();
  }, [isAddFromOutfitOpen]);

  // ── Base photo ────────────────────────────────────────────────────────────
  const basePhotoSelection = resolveBasePhotoSelection(basePhotos, chosenBasePhotoId);
  const selectedBasePhotoId = basePhotoSelection.photoId;

  const handleSelectBasePhoto = useCallback((id: string | null) => {
    setChosenBasePhotoId(id);
  }, []);

  // The upload confirmation resolves after several awaits, so its adoption
  // decision must read the selection source that is current when it resolves,
  // not the one captured by the render that created the file-change handler.
  const selectionSourceRef = useRef(basePhotoSelection.source);
  useLayoutEffect(() => {
    selectionSourceRef.current = basePhotoSelection.source;
  });

  const handleUploadedBasePhoto = useCallback((id: string) => {
    if (selectionSourceRef.current !== 'chosen') {
      setChosenBasePhotoId(id);
    }
  }, []);

  // `undefined` means no profile has arrived: the balance is unknown, never 0.
  const credits = user?.dailyCredits ?? undefined;

  /**
   * Issue 335 — the ticked set may already be a saved outfit.
   *
   * The lookup is read-only and charges nothing, so the page shows the existing
   * outfit before the primary button spends a credit, and a hit decides the
   * generation body: pressing the button appends a record to that outfit instead
   * of creating a second one for the same combination. It runs only on the render
   * path, because a saved outfit is not a decision `Save outfit` needs to make.
   */
  const lookupIds = useMemo(
    () => (tryItOnNow ? [...tickedInRoom].sort() : []),
    [tryItOnNow, tickedInRoom],
  );
  const lookupQuery = useGetOutfitsLookup(
    { wearable_item_ids: lookupIds.join(',') },
    { query: { enabled: lookupIds.length > 0, retry: false } },
  );
  const matchedOutfit = lookupIds.length > 0 ? lookupQuery.data?.outfit ?? null : null;
  const isLookingUpOutfit = lookupIds.length > 0 && lookupQuery.isLoading;
  /**
   * A lookup that is actually running for the current ticked set.
   *
   * Pressing the button in this window would send Mode B and charge a credit
   * without the matched-outfit confirmation ever rendering, which is the one thing
   * the pre-charge lookup exists to prevent. Both flags are read: `isLoading`
   * covers the first read, `isFetching` the moment a re-read of the same key is in
   * flight. With the switch off the lookup is disabled, so `Save outfit` is never
   * held by this.
   */
  const isLookupInFlight = tryItOnNow
    && lookupIds.length > 0
    && (lookupQuery.isLoading || lookupQuery.isFetching === true);
  const lookupError = lookupQuery.error;

  /**
   * The one refusal handler: untick exactly the named ids, re-read the room, and
   * state what happened. A refusal that names nothing keeps the Service's message.
   *
   * `GET /outfits/lookup` runs the same ownership and Storage-Box validation as the
   * write paths, so it can refuse first; the generate path below sends its error
   * through this handler too, which is what keeps one behaviour instead of two.
   */
  const handleRefusal = useCallback((error: unknown) => {
    if (isClientVersionRefused()) return;
    const { untickIds, message } = describeSelectionRefusal(error);
    if (untickIds.length > 0) {
      setTickedIds((current) => current.filter((id) => !untickIds.includes(id)));
      void refetchRoom();
    }
    setNotice(message);
  }, [refetchRoom]);

  // ── Ticks ─────────────────────────────────────────────────────────────────
  const toggleTicked = useCallback((itemId: string) => {
    const item = stagedItems.find((entry) => entry.id === itemId);
    if (!item || item.archivedAt !== null) return;
    setNotice(null);
    if (tickedInRoom.includes(itemId)) {
      setTickedIds(tickedInRoom.filter((id) => id !== itemId));
      return;
    }
    if (tickableSelectedCount >= MAX_TICKED_ITEMS) {
      // The sixth tick is refused here rather than by a request that would 400.
      setNotice(TOO_MANY_SELECTED);
      return;
    }
    setTickedIds([...tickedInRoom, itemId]);
  }, [stagedItems, tickedInRoom, tickableSelectedCount]);

  // ── Room actions ──────────────────────────────────────────────────────────
  const openCreateRoom = () => {
    setRoomActionError(null);
    setNameDialogMode('create');
    setIsNameDialogOpen(true);
  };

  const openRenameRoom = () => {
    setRoomActionError(null);
    setNameDialogMode('rename');
    setIsNameDialogOpen(true);
  };

  const submitRoomName = async (name: string) => {
    const trimmed = name.trim();
    setRoomActionError(null);
    try {
      if (nameDialogMode === 'create') {
        // A blank name is a valid create: the Service stores the name the dialog's
        // hint states (the default label when this room is the caller's first, the
        // unnamed label otherwise), so the body simply omits it.
        const created = await createRoom({ data: trimmed ? { name: trimmed } : {} });
        setSelectedRoomId(created.id);
        setTickedIds([]);
      } else if (activeRoomId) {
        await renameRoom({ fittingRoomId: activeRoomId, data: { name: trimmed } });
      }
      setIsNameDialogOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
      if (activeRoomId) await refetchRoom();
    } catch (error) {
      if (isClientVersionRefused()) return;
      setRoomActionError(getErrorMessage(error, 'The room could not be saved. Try again.'));
    }
  };

  const confirmDeleteRoom = async () => {
    if (!activeRoomId) return;
    setRoomActionError(null);
    try {
      await deleteRoom({ fittingRoomId: activeRoomId });
      // The deleted room is no longer a selection; the derived active room falls
      // back to the first surviving one. When the last room was deleted, this
      // list read is the one that creates a fresh default room.
      setSelectedRoomId(null);
      setTickedIds([]);
      setIsDeleteDialogOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
    } catch (error) {
      if (isClientVersionRefused()) return;
      setRoomActionError(getErrorMessage(error, 'The room could not be deleted. Try again.'));
    }
  };

  // ── Staging ───────────────────────────────────────────────────────────────
  const handleAddToTryOn = async (itemId: string) => {
    if (!activeRoomId) return;
    setNotice(null);
    try {
      const updated = await stageItems({ fittingRoomId: activeRoomId, data: { wearable_item_ids: [itemId] } });
      queryClient.setQueryData(getGetFittingRoomsFittingRoomIdQueryKey(activeRoomId), updated);
      await queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
    } catch (error) {
      handleRefusal(error);
    }
  };

  const handleRemoveFromTryOn = async (itemId: string) => {
    if (!activeRoomId) return;
    setNotice(null);
    try {
      await removeStagedItem({ fittingRoomId: activeRoomId, wearableItemId: itemId });
      setTickedIds((current) => current.filter((id) => id !== itemId));
      await refetchRoom();
      await queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
    } catch (error) {
      handleRefusal(error);
    }
  };

  /**
   * Issue 351 — one `Wardrobe` tile press, one delivered write.
   *
   * The tile states membership, so the press needs no separate add and remove
   * buttons: an id already staged in the open room is removed with the same
   * `DELETE …/items/{wearable_item_id}` the `To try on` row's `Remove` sends, and
   * an id that is not staged is added with `POST …/items`. Staging never ticks
   * the piece, so the 1–5 bound stays on the `To try on` choice.
   */
  const handleToggleStaged = async (itemId: string) => {
    if (!activeRoomId) return;
    if (stagedItems.some((item) => item.id === itemId)) {
      await handleRemoveFromTryOn(itemId);
      return;
    }
    await handleAddToTryOn(itemId);
  };

  const closeAddFromOutfit = () => {
    if (addFromOutfitCommitting) return;
    addFromOutfitOwnerRef.current += 1;
    setIsAddFromOutfitOpen(false);
    setAddFromOutfitError(null);
  };

  const openAddFromOutfit = () => {
    addFromOutfitOwnerRef.current += 1;
    setAddFromOutfitError(null);
    setAddFromOutfitCommitting(false);
    setIsAddFromOutfitOpen(true);
  };

  /**
   * Step-2 `Add from Outfit` commit: one atomic whole-batch staging POST with
   * the chosen outfit's complete original member-ID set. Ticks change to exactly
   * those ids only after acknowledged success on the still-current context; no
   * look, base photo, prompt, switch, outfit binding, generation or save is copied.
   */
  const handleAddFromOutfit = async (outfit: GetOutfits200OutfitsItem, memberIds: string[]) => {
    if (addFromOutfitCommitting || activeRoomId === null || memberIds.length === 0) return;
    const claim = claimAddFromOutfit();
    if (claim === null) return;
    const capturedRoomId = activeRoomId;
    const capturedSelectionRevision = selectionEpochRef.current.revision;
    const capturedTickRevision = tickRevisionRef.current;
    const capturedAcceptedId = vtoId;
    const capturedOwner = addFromOutfitOwnerRef.current;
    const capturedStep2 = addFromOutfitOpenRef.current;
    const memberSnapshot = [...memberIds];
    const outfitName = typeof outfit.name === 'string' && outfit.name.trim().length > 0
      ? outfit.name
      : 'Untitled Outfit';
    setAddFromOutfitCommitting(true);
    setAddFromOutfitError(null);

    const stillCurrent = () => desktopMountedRef.current
      && isAddFromOutfitClaimActive(claim)
      && activeRoomIdRef.current === capturedRoomId
      && selectionEpochRef.current.revision === capturedSelectionRevision
      && tickRevisionRef.current === capturedTickRevision
      && acceptedGenerationIdRef.current === capturedAcceptedId
      && addFromOutfitOwnerRef.current === capturedOwner
      && addFromOutfitOpenRef.current === capturedStep2
      && addFromOutfitOpenRef.current;

    try {
      const updated = await stageItems({
        fittingRoomId: capturedRoomId,
        data: { wearable_item_ids: memberSnapshot },
      });
      queryClient.setQueryData(getGetFittingRoomsFittingRoomIdQueryKey(capturedRoomId), updated);
      if (!stillCurrent()) {
        void queryClient.invalidateQueries({
          queryKey: getGetFittingRoomsFittingRoomIdQueryKey(capturedRoomId),
        });
        return;
      }
      setTickedIds(memberSnapshot);
      const count = memberSnapshot.length;
      setNotice(`Added ${count} ${count === 1 ? 'item' : 'items'} from “${outfitName}” to To try on.`);
      addFromOutfitOwnerRef.current += 1;
      addFromOutfitFocusAfterClose.current = true;
      setIsAddFromOutfitOpen(false);
      setAddFromOutfitError(null);
      void queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
      void queryClient.invalidateQueries({ queryKey: ['/outfits'] as const });
    } catch (error) {
      if (isClientVersionRefused()) return;
      const status = getHttpStatus(error);
      const definitive = typeof status === 'number' && status >= 400 && status < 500;
      if (definitive) {
        if (stillCurrent()) {
          setAddFromOutfitError(addFromOutfitRefusalMessage(
            error,
            'This outfit could not be added. Your staged pieces and current selection are unchanged.',
          ));
        }
        void queryClient.invalidateQueries({
          queryKey: getGetFittingRoomsFittingRoomIdQueryKey(capturedRoomId),
        });
        void queryClient.invalidateQueries({ queryKey: ['/outfits'] as const });
        return;
      }
      // Unknown/lost outcome: keep the claim and the Adding…/disabled state
      // until the captured-room and outfits reconciliation settles, then let a
      // deliberate retry through the finally release.
      if (stillCurrent()) {
        setAddFromOutfitError('We could not confirm whether this outfit was added. Check your staged pieces before trying again.');
      }
      try {
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: getGetFittingRoomsFittingRoomIdQueryKey(capturedRoomId),
          }),
          queryClient.invalidateQueries({ queryKey: ['/outfits'] as const }),
        ]);
      } catch {
        // The reconciliation attempt has settled; the claim still releases in
        // finally and the uncertainty feedback stays readable.
      }
    } finally {
      releaseAddFromOutfitClaim(claim);
      if (desktopMountedRef.current) setAddFromOutfitCommitting(false);
    }
  };

  // ── Compose ───────────────────────────────────────────────────────────────
  const handleGenerate = useCallback(async () => {
    if (!selectedBasePhotoId || tickedInRoom.length === 0) return;
    // Hold the click until the lookup settles: a hit has to reach the confirmation
    // and go out as Mode A, never as a Mode B that spends the credit first.
    if (lookupQuery.isFetching) return;
    // The lookup is the first request of this path, so its refusal is handled
    // here before anything is charged: the same untick, re-read and retry sentence
    // the write paths produce.
    if (lookupError) {
      handleRefusal(lookupError);
      return;
    }
    setNotice(null);
    try {
      // A hit appends a record to the existing outfit (Mode A); a miss lets the
      // Service find-or-create the set from the ids (Mode B). Neither sends an
      // outfit name: the Service derives one, which is the recorded contract.
      if (matchedOutfit) {
        await generate({
          base_photo_id: selectedBasePhotoId,
          outfit_id: matchedOutfit.id,
          prompt: prompt.trim() || undefined,
        });
      } else {
        await generate({
          base_photo_id: selectedBasePhotoId,
          wearable_item_ids: tickedInRoom,
          prompt: prompt.trim() || undefined,
        });
      }
    } catch (error) {
      handleRefusal(error);
    }
  }, [selectedBasePhotoId, tickedInRoom, lookupQuery.isFetching, lookupError, handleRefusal, matchedOutfit, generate, prompt]);

  const handleSaveOutfit = useCallback(async () => {
    if (tickedInRoom.length === 0) return;
    setNotice(null);
    setIsSaving(true);
    try {
      // The save path sends the member list and nothing else: no base photo, no
      // prompt, no name, no Idempotency-Key. `201` and `200` are both success —
      // `customInstance` resolves any 2xx to the body, so there is nothing to branch on.
      const saved = await saveOutfit({ data: { wearable_item_ids: tickedInRoom } });
      await queryClient.invalidateQueries({ queryKey: ['/outfits'] as const });
      // A `200` returns the outfit that already holds this set, and it may already
      // have a rendered look; the notice follows the look the response carries
      // rather than assuming the set is new.
      setNotice(describeSavedOutfitNotice(saved));
    } catch (error) {
      handleRefusal(error);
    } finally {
      setIsSaving(false);
    }
  }, [tickedInRoom, saveOutfit, queryClient, handleRefusal]);

  // The history section builds the retry body from the failed row and the page's
  // current effective base photo; the page only runs it through the one
  // generation pipeline, so `vtoId`, `isStarting` and `isPolling` keep a single
  // owner and the history invalidation stays in one place.
  const handleRetryGeneration = useCallback(
    (body: PostVtoGenerationsBody) => generate(body),
    [generate],
  );

  const hasTicks = tickedInRoom.length > 0;
  const isBusy = isStarting || isPolling || isSaving;
  // The lookup is part of the generate path, so the control is held while it is
  // in flight. `Save outfit` looks nothing up, so switching off releases it.
  const canCompose = hasTicks && !isBusy && !isLookupInFlight && (tryItOnNow ? !!selectedBasePhotoId : true);

  return (
    <FittingRoomErrorBoundary>
      <div className="space-y-6 sm:space-y-8">
        <div>
          <p className="text-sm font-medium text-primary">Your fitting room</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Fitting Room</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Pick pieces into To try on, then try them on with a base photo or save them as an outfit.
          </p>
        </div>

        <RoomSwitcher
          rooms={rooms}
          selectedRoomId={activeRoomId}
          onSelect={setSelectedRoomId}
          onCreate={openCreateRoom}
          onRename={openRenameRoom}
          onDelete={() => { setRoomActionError(null); setIsDeleteDialogOpen(true); }}
          isBusy={isCreatingRoom || isRenamingRoom || isDeletingRoom}
        />

        {isRoomsError && (
          <Alert variant="destructive">
            <AlertDescription>
              Your fitting rooms could not be loaded. Reload the app to try again.
            </AlertDescription>
          </Alert>
        )}

        <section aria-labelledby="fitting-room-wardrobe-heading">
          <Card>
            <CardContent>
              <p data-testid="step-label" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Step 1</p>
              <h2 id="fitting-room-wardrobe-heading" className="mt-1 text-lg font-semibold text-foreground">Wardrobe</h2>
              <p className="mb-4 mt-1 text-sm text-muted-foreground">
                Every piece you own. Click a piece's tile to stage it in To try on; click the tile again to take it out. Staging adds a piece — it does not try it on.
              </p>
              <RoomWardrobeList
                onToggle={(itemId) => { void handleToggleStaged(itemId); }}
                stagedIds={stagedIds}
                isMutating={isStaging || isRemoving}
              />
            </CardContent>
          </Card>
        </section>

        <section aria-labelledby="fitting-room-to-try-on-heading">
          <Card>
            <CardContent>
              <p data-testid="step-label" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Step 2</p>
              <h2 id="fitting-room-to-try-on-heading" className="mt-1 text-lg font-semibold text-foreground">To try on</h2>
              <p className="mb-4 mt-1 text-sm text-muted-foreground">
                The pieces staged in this room. Click the tiles to choose up to {MAX_TICKED_ITEMS} for this try-on — the list itself can hold as many as you like. Remove takes a piece out of this room.
              </p>
              <Button
                ref={addFromOutfitButtonRef}
                type="button"
                variant="outline"
                data-testid="add-from-outfit"
                className="mb-4"
                onClick={openAddFromOutfit}
              >
                Add from Outfit
              </Button>
              <ToTryOnList
                items={stagedItems}
                selectedIds={tickedInRoom}
                onToggle={toggleTicked}
                onRemove={(itemId) => { void handleRemoveFromTryOn(itemId); }}
                isRemoving={isRemoving}
              />
            </CardContent>
          </Card>
        </section>

        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <Card>
            <CardContent>
              <div className="mb-4">
                <p data-testid="step-label" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Step 3</p>
                <h2 className="mt-1 text-lg font-semibold text-foreground">Choose a base photo</h2>
              </div>
              <BasePhotoSelector
                selectedPhotoId={selectedBasePhotoId}
                onSelect={handleSelectBasePhoto}
                onUploaded={handleUploadedBasePhoto}
              />
            </CardContent>
          </Card>

          <Card>
            <CardContent>
              <h2 className="mb-4 text-lg font-semibold text-foreground">
                Style Prompt <span className="text-sm font-normal text-muted-foreground">(optional)</span>
              </h2>
              <StylePromptInput value={prompt} onChange={setPrompt} />
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardContent>
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <p data-testid="step-label" className="text-xs font-semibold uppercase tracking-wide text-primary">Step 4</p>
              <h2 className="mt-1 text-lg font-semibold text-foreground">Compose your outfit</h2>
            </div>
            <CreditDisplay />
          </div>
          <div className="space-y-3">
            <TryItOnSwitch checked={tryItOnNow} onChange={setTryItOnNow} disabled={isBusy} />
            <ComposeActionButton
              tryItOnNow={tryItOnNow}
              onClick={() => { void (tryItOnNow ? handleGenerate() : handleSaveOutfit()); }}
              disabled={!canCompose}
              isLoading={isBusy}
              credits={credits ?? null}
            />
            {!hasTicks && (
              <p className="text-center text-xs text-muted-foreground">Add pieces to To try on, then select at least one.</p>
            )}
            {hasTicks && tryItOnNow && !selectedBasePhotoId && !isLoadingBasePhotos && (
              <p className="text-center text-xs text-muted-foreground">Select a base photo to start</p>
            )}
            {credits === undefined && tryItOnNow && (
              <p className="text-center text-xs text-muted-foreground">
                Your credit balance is unavailable. Try-on is disabled until your profile loads.
              </p>
            )}
            {hasTicks && tryItOnNow && credits === 0 && (
              <p className="text-center text-xs text-destructive">Out of daily credits. Credits reset at midnight.</p>
            )}
            {notice && (
              <Alert role="status">
                <AlertDescription className="break-words [overflow-wrap:anywhere]">{notice}</AlertDescription>
              </Alert>
            )}
            {errorMessage && (
              <Alert variant="destructive">
                <AlertDescription>{errorMessage}</AlertDescription>
              </Alert>
            )}
          </div>
          </CardContent>
        </Card>

        <section aria-labelledby="fitting-room-result-heading">
          <Card>
            <CardContent>
              <p data-testid="step-label" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Step 5</p>
              <h2 id="fitting-room-result-heading" className="mb-4 mt-1 text-lg font-semibold text-foreground">Your try-on result</h2>
          {/* Issue 350 — the lookup's answer is the result area's, not the compose
              card's: it belongs beside the try-on that would spend the credit, not
              above the control that starts it. */}
          {tryItOnNow && (
            <div className="mb-4">
              <OutfitLookupNotice outfit={matchedOutfit} isLoading={isLookingUpOutfit} />
            </div>
          )}
              <ResultArea
                vtoId={vtoId}
                result={result}
                onRetry={handleGenerate}
                onRate={(rating) => saveRating(vtoId, rating)}
                ratingError={vtoId ? ratingFailures[vtoId] ?? null : null}
                ratingEchoResetToken={vtoId ? ratingEchoResetTokens[vtoId] ?? 0 : 0}
              />
            </CardContent>
          </Card>
        </section>

        <Card>
          <CardContent>
            <h2 className="mb-4 text-lg font-semibold text-foreground">History</h2>
            <VtoHistorySection
              onRetryGeneration={handleRetryGeneration}
              basePhotoId={selectedBasePhotoId}
              credits={credits ?? null}
              isGenerating={isStarting || isPolling}
              settledStatus={isTerminal ? result : null}
            />
          </CardContent>
        </Card>

        <RoomNameDialog
          key={`${nameDialogMode}-${activeRoomId ?? 'none'}-${isNameDialogOpen ? 'open' : 'closed'}`}
          isOpen={isNameDialogOpen}
          mode={nameDialogMode}
          initialName={nameDialogMode === 'rename' ? room?.name ?? '' : ''}
          blankRoomName={rooms.length === 0 ? DEFAULT_ROOM_NAME : UNNAMED_ROOM_NAME}
          isSubmitting={isCreatingRoom || isRenamingRoom}
          errorMessage={roomActionError}
          onSubmit={(name) => { void submitRoomName(name); }}
          onCancel={() => { setIsNameDialogOpen(false); setRoomActionError(null); }}
        />

        <RoomDeleteDialog
          isOpen={isDeleteDialogOpen}
          roomName={room?.name ?? null}
          isSubmitting={isDeletingRoom}
          errorMessage={roomActionError}
          onCancel={() => { setIsDeleteDialogOpen(false); setRoomActionError(null); }}
          onConfirm={() => { void confirmDeleteRoom(); }}
        />

        {isAddFromOutfitOpen && (
          <AppDialog
            open
            onOpenChange={(open) => {
              if (open) return;
              closeAddFromOutfit();
            }}
            title="Add from Outfit"
            description="Choose one saved outfit to stage its pieces and replace your current selection."
            maxWidthClassName="sm:max-w-xl"
            bodyClassName="flex min-h-0 flex-col overflow-hidden p-0"
          >
            <div className="flex min-h-0 flex-1 flex-col px-4 py-4">
              <AddFromOutfitChooser
                committing={addFromOutfitCommitting}
                errorMessage={addFromOutfitError}
                onAdd={(outfit, ids) => { void handleAddFromOutfit(outfit, ids); }}
                onCancel={closeAddFromOutfit}
              />
            </div>
          </AppDialog>
        )}
      </div>
    </FittingRoomErrorBoundary>
  );
}

function FittingRoomRoute() {
  const location = useLocation();
  const appMode = useAppMode();
  useRouteHistoryVersion();
  const isPhone = isPhoneSurface(location.pathname, appMode);
  const pathnameKey = normalizePathname(location.pathname).toLowerCase();
  if (pathnameKey.startsWith('/fitting-room/wizard/')) {
    if (!isPhone) return <Navigate to="/fitting-room" replace />;
    if (pathnameKey === ADD_FROM_OUTFIT_PATH) return <PhoneAddFromOutfitPage />;
    return <PhoneFittingRoomWizardRoute />;
  }
  if (isPhone) return <PhoneFittingRoomHub />;
  return <FittingRoomDesktopPage />;
}

/**
 * Desktop keeps the existing stacked Fitting Room page. Phone `/fitting-room`
 * is the hub and `/fitting-room/wizard/1..5` are the five pushed full pages.
 * A router-less unit mount keeps the desktop page, as before.
 */
export default function FittingRoomPage() {
  const inRouter = useInRouterContext();
  if (!inRouter) return <FittingRoomDesktopPage />;
  return <FittingRoomRoute />;
}
