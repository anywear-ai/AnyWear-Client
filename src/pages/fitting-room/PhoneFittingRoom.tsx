import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, useParams, Navigate } from 'react-router-dom';
import { Check, TriangleAlert } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { Card, CardContent } from '@/components/ui/card';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import BasePhotoSelector from '../../components/fitting-room/BasePhotoSelector';
import AddFromOutfitChooser from '../../components/fitting-room/AddFromOutfitChooser';
import ComposeActionButton from '../../components/fitting-room/ComposeActionButton';
import CreditDisplay from '../../components/fitting-room/CreditDisplay';
import FittingRoomErrorBoundary from '../../components/fitting-room/FittingRoomErrorBoundary';
import OutfitLookupNotice from '../../components/fitting-room/OutfitLookupNotice';
import ResultArea from '../../components/fitting-room/ResultArea';
import RoomDeleteDialog from '../../components/fitting-room/RoomDeleteDialog';
import RoomNameDialog, {
  DEFAULT_ROOM_NAME,
  ROOM_NAME_MAX_LENGTH,
  UNNAMED_ROOM_NAME,
} from '../../components/fitting-room/RoomNameDialog';
import { roomNameRefusal } from '../../components/fitting-room/roomNameRefusal';
import RoomWardrobeList from '../../components/fitting-room/RoomWardrobeList';
import StylePromptInput from '../../components/fitting-room/StylePromptInput';
import ToTryOnList, { MAX_TICKED_ITEMS } from '../../components/fitting-room/ToTryOnList';
import TryItOnSwitch from '../../components/fitting-room/TryItOnSwitch';
import VtoHistorySection from '../../components/fitting-room/VtoHistorySection';
import useVtoRating from '../../hooks/useVtoRating';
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
import { useGetOutfitsLookup, usePostOutfits } from '../../api/endpoints/outfits/outfits';
import { useGetUsersMe } from '../../api/endpoints/users/users';
import {
  useGetVtoBasePhotos,
  useGetVtoGenerationsGenerationId,
} from '../../api/endpoints/vto/vto';
import { resolveBasePhotoSelection } from '../../lib/basePhotoSelection';
import { describeSelectionRefusal } from '../../lib/fittingRoomRefusal';
import { describeSavedOutfitNotice } from '../../lib/outfitCover';
import { getErrorMessage, getHttpStatus } from '../../lib/errors';
import { addFromOutfitRefusalMessage } from '../../lib/addFromOutfit';
import { isClientVersionRefused } from '../../store/clientVersionRefusalStore';
import type { PostVtoGenerationsBody } from '../../api/model/postVtoGenerationsBody';
import {
  claimAddFromOutfit,
  getFittingRoomSession,
  getFittingRoomSessionEpoch,
  getFittingRoomSessionRevision,
  getFittingRoomTickRevision,
  ensureWizardDraft,
  isAddFromOutfitClaimActive,
  isPhoneGenerationInFlight,
  markAcceptedViewed,
  patchWizardDraft,
  patchWizardDraftIfEpoch,
  releaseAddFromOutfitClaim,
  resetDraftForRoom,
  setDraftStep,
  setWizardNotice,
  setWizardTicks,
  useFittingRoomSession,
} from '../../mobile/fittingRoomSession';
import { submitPhoneGeneration } from '../../mobile/fittingRoomGeneration';
import { startPhoneBasePhotoUpload } from '../../mobile/phoneBasePhotoUpload';
import { registerControlledOverlay } from '../../mobile/overlayRegistry';
import { useProtectedRouteLeave, useRouteLeaveGuard } from '../../mobile/navigationGuard';
import {
  consumeAddFromOutfitFocus,
  requestAddFromOutfitFocus,
  requestRouteLandingFocusSkip,
} from '../../mobile/screenReturn';
import type { GetOutfits200OutfitsItem } from '../../api/model/getOutfits200OutfitsItem';

const TOO_MANY_SELECTED = `You can try on up to ${MAX_TICKED_ITEMS} at a time. Unselect one to add another.`;
const NO_DRAFT_NOTICE = 'Start a try-on from the Fitting Room hub to continue.';
const VIEW_CURRENT_RESULT_STATE = 'anywearViewFittingRoomResult';
export const ADD_FROM_OUTFIT_PATH = '/fitting-room/wizard/2/add-from-outfit';
const STEP_TITLES = ['Wardrobe', 'To try on', 'Choose a base photo', 'Compose your outfit', 'Your try-on result'] as const;

const WIZARD_STEPS = [1, 2, 3, 4, 5] as const;
type WizardStep = (typeof WIZARD_STEPS)[number];

function wordedItemCount(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

function ErrorAlertText({ children }: { children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-start gap-2">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">{children}</span>
    </span>
  );
}

function isWizardStep(value: number): value is WizardStep {
  return (WIZARD_STEPS as readonly number[]).includes(value);
}

function StepHeading({ step, title }: { step: WizardStep; title: string }) {
  return (
    <div>
      <p
        data-testid="wizard-step-label"
        className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"
      >
        Step {step} of 5
      </p>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
    </div>
  );
}

/** The phone Fitting Room data both the hub and every wizard step read. */
function usePhoneFittingRoomData() {
  const session = useFittingRoomSession();
  const queryClient = useQueryClient();
  const roomsQuery = useGetFittingRooms();
  const rooms = useMemo(() => roomsQuery.data?.fittingRooms ?? [], [roomsQuery.data]);
  const preferred = session.draft?.roomId ?? session.selectedRoomId;
  const activeRoomId = preferred !== null && rooms.some((room) => room.id === preferred)
    ? preferred
    : rooms[0]?.id ?? null;
  const roomQuery = useGetFittingRoomsFittingRoomId(activeRoomId ?? '', {
    query: { enabled: activeRoomId !== null, retry: false },
  });
  const room = activeRoomId !== null ? roomQuery.data ?? null : null;
  const stagedItems = useMemo(() => room?.items ?? [], [room]);
  const stagedIds = useMemo(() => stagedItems.map((item) => item.id), [stagedItems]);
  const { data: basePhotos, isLoading: isLoadingBasePhotos } = useGetVtoBasePhotos();
  const basePhotoSelection = resolveBasePhotoSelection(
    basePhotos,
    session.draft?.chosenBasePhotoId ?? null,
    session.draft?.confirmedBasePhotoId ?? null,
  );
  const selectedBasePhotoId = basePhotoSelection.photoId;
  const { data: user } = useGetUsersMe();
  const credits = user?.dailyCredits ?? undefined;
  const { mutateAsync: stageItems, isPending: isStaging } = usePostFittingRoomsFittingRoomIdItems();
  const { mutateAsync: removeStagedItem, isPending: isRemoving } = useDeleteFittingRoomsFittingRoomIdItemsWearableItemId();
  const { mutateAsync: createRoom } = usePostFittingRooms();
  const { mutateAsync: renameRoom, isPending: isRenamingRoom } = usePatchFittingRoomsFittingRoomId();
  const { mutateAsync: deleteRoom, isPending: isDeletingRoom } = useDeleteFittingRoomsFittingRoomId();
  const { mutateAsync: saveOutfit } = usePostOutfits();
  const refetchRoom = roomQuery.refetch;
  const validTicks = useMemo(
    () => (session.draft?.tickedIds ?? []).filter(
      (id) => stagedItems.some((item) => item.id === id && item.archivedAt === null),
    ),
    [session.draft?.tickedIds, stagedItems],
  );
  return {
    session,
    queryClient,
    roomsQuery,
    rooms,
    activeRoomId,
    roomQuery,
    room,
    stagedItems,
    stagedIds,
    basePhotos,
    basePhotoSelection,
    selectedBasePhotoId,
    isLoadingBasePhotos,
    credits,
    stageItems,
    isStaging,
    removeStagedItem,
    isRemoving,
    createRoom,
    renameRoom,
    isRenamingRoom,
    deleteRoom,
    isDeletingRoom,
    saveOutfit,
    refetchRoom,
    validTicks,
  };
}

function useWizardRefusal(refetchRoom: () => Promise<unknown>) {
  return useCallback((error: unknown, epoch?: number) => {
    if (isClientVersionRefused()) return;
    const draft = getFittingRoomSession().draft;
    if (epoch !== undefined && draft?.epoch !== epoch) return;
    const { untickIds, message } = describeSelectionRefusal(error);
    if (untickIds.length > 0) {
      const current = draft?.tickedIds ?? [];
      const tickedIds = current.filter((id) => !untickIds.includes(id));
      if (epoch === undefined) setWizardTicks(tickedIds);
      else patchWizardDraftIfEpoch(epoch, { tickedIds });
      void refetchRoom();
    }
    if (epoch === undefined) setWizardNotice(message);
    else patchWizardDraftIfEpoch(epoch, { notice: message });
  }, [refetchRoom]);
}

/**
 * Phone `/fitting-room` hub: RoomSwitcher (inline New room, Rename Drawer,
 * Delete Dialog), global History inline, Start/Continue and the optional
 * View current result. Room management and History sit outside the linear steps.
 */
export function PhoneFittingRoomHub() {
  const navigate = useNavigate();
  const location = useLocation();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const data = usePhoneFittingRoomData();
  const {
    session, queryClient, roomsQuery, rooms, activeRoomId, room,
    selectedBasePhotoId, credits,
    refetchRoom, createRoom, renameRoom, isRenamingRoom, deleteRoom, isDeletingRoom,
  } = data;
  const [notice, setNotice] = useState<string | null>(() => {
    const state = location.state as { anywearFittingRoomNotice?: unknown } | null;
    return typeof state?.anywearFittingRoomNotice === 'string' ? state.anywearFittingRoomNotice : null;
  });
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreatePending, setIsCreatePending] = useState(false);
  const [isRenameOpen, setIsRenameOpen] = useState(false);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [roomActionError, setRoomActionError] = useState<string | null>(null);

  const roomLocked = isPhoneGenerationInFlight(session);
  const blankRoomName = rooms.length === 0 ? DEFAULT_ROOM_NAME : UNNAMED_ROOM_NAME;
  const createRefusal = roomNameRefusal('create', createName);

  // A protected inline create refuses route-leaving and consumes Android Back.
  useRouteLeaveGuard(isCreatePending);
  useEffect(() => {
    if (!isCreatePending) return undefined;
    return registerControlledOverlay({
      id: 'fitting-room-inline-create',
      element: null,
      dismiss: () => undefined,
    });
  }, [isCreatePending]);

  const accepted = session.accepted;
  const acceptedStatusQuery = useGetVtoGenerationsGenerationId(accepted?.generationId ?? '', {
    query: { enabled: !!accepted?.generationId },
  });
  const acceptedStatusData = acceptedStatusQuery.data ?? null;
  const acceptedStatus = acceptedStatusData?.status ?? null;
  const acceptedPending = accepted !== null
    && (acceptedStatus === null || acceptedStatus === 'Pending' || acceptedStatus === 'Processing');
  const showViewResult = accepted !== null && (acceptedPending || !accepted.viewed);

  useEffect(() => {
    const state = location.state as { anywearFittingRoomNotice?: unknown } | null;
    const message = state?.anywearFittingRoomNotice;
    if (typeof message !== 'string') return;
    navigate(location.pathname, { replace: true, state: null });
  }, [location.pathname, location.state, navigate]);

  const selectRoom = (roomId: string) => {
    if (roomLocked || isCreatePending) return;
    if (roomId === activeRoomId) return;
    setNotice(null);
    resetDraftForRoom(roomId);
  };

  const handleCreateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isCreatePending) return;
    const refusal = roomNameRefusal('create', createName);
    if (refusal !== null) {
      setCreateError(refusal);
      return;
    }
    setCreateError(null);
    setIsCreatePending(true);
    try {
      const trimmed = createName.trim();
      const created = await createRoom({ data: trimmed ? { name: trimmed } : {} });
      resetDraftForRoom(created.id);
      setIsCreateOpen(false);
      setCreateName('');
      await queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
    } catch (error) {
      if (isClientVersionRefused()) return;
      setCreateError(getErrorMessage(error, 'The room could not be saved. Try again.'));
    } finally {
      setIsCreatePending(false);
    }
  };

  const submitRename = async (name: string) => {
    if (!activeRoomId || isRenamingRoom) return;
    setRoomActionError(null);
    try {
      await renameRoom({ fittingRoomId: activeRoomId, data: { name: name.trim() } });
      setIsRenameOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
      await refetchRoom();
    } catch (error) {
      if (isClientVersionRefused()) return;
      setRoomActionError(getErrorMessage(error, 'The room could not be saved. Try again.'));
    }
  };

  const confirmDeleteRoom = async () => {
    if (!activeRoomId || isDeletingRoom) return;
    setRoomActionError(null);
    try {
      await deleteRoom({ fittingRoomId: activeRoomId });
      resetDraftForRoom(null);
      setIsDeleteOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
    } catch (error) {
      if (isClientVersionRefused()) return;
      setRoomActionError(getErrorMessage(error, 'The room could not be deleted. Try again.'));
    }
  };

  const handleWizardEntry = () => {
    if (activeRoomId === null || roomLocked || isCreatePending) return;
    const step = ensureWizardDraft(activeRoomId);
    navigate(`/fitting-room/wizard/${step}`);
  };

  const handleRetryGeneration = async (
    body: PostVtoGenerationsBody,
    sourceGenerationId?: string,
  ) => {
    // A callback that resolves means "the Service accepted a generation". A
    // page guard or a skipped attempt must reject so the section never treats
    // it as acceptance (no filter reset, Dialog close, or success path).
    if (isCreatePending) {
      throw new Error('A room is being saved — wait for it to finish before retrying.');
    }
    if (activeRoomId === null) throw new Error('No fitting room is available.');
    if (roomLocked) throw new Error('A generation is already running — wait for it to finish.');
    ensureWizardDraft(activeRoomId);
    const originSessionEpoch = getFittingRoomSessionEpoch();
    const originDraftEpoch = getFittingRoomSession().draft?.epoch;
    const outcome = await submitPhoneGeneration(
      body,
      sourceGenerationId === undefined ? {} : { retrySourceGenerationId: sourceGenerationId },
    );
    if (outcome.status === 'accepted') {
      // Invalidation is background work: the accepted 202 owns the push to the
      // terminal step and must not wait on a slow profile/history refetch.
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['/vto/generations'] as const }),
        queryClient.invalidateQueries({ queryKey: ['/users/me'] as const }),
      ]);
      const current = getFittingRoomSession();
      // Navigate only from the still-mounted hub of the same session and draft.
      if (mountedRef.current
        && getFittingRoomSessionEpoch() === originSessionEpoch
        && current.draft?.epoch === originDraftEpoch
        && current.draft?.step === 5) {
        navigate('/fitting-room/wizard/5');
      }
      return;
    }
    if (outcome.status === 'error') {
      throw outcome.error;
    }
    throw new Error('The try-on request could not be started. Wait for the current action to finish and try again.');
  };

  return (
    <FittingRoomErrorBoundary>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        <div>
          <p className="text-sm font-medium text-primary">Your fitting room</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Fitting Room</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Pick pieces into To try on, then try them on with a base photo or save them as an outfit.
          </p>
        </div>

        <Card data-testid="room-management-card">
          <CardContent>
            <div className="min-w-0" aria-busy={roomLocked || isCreatePending || undefined}>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Active room
              </p>
              <h2
                data-testid="active-room-name"
                className="mt-1 whitespace-normal text-lg font-semibold text-foreground [overflow-wrap:anywhere]"
              >
                {room?.name ?? 'No active room'}
              </h2>
              <p data-testid="active-room-count" className="mt-1 text-sm text-muted-foreground">
                {wordedItemCount(room?.itemCount ?? 0)}
              </p>
              {(roomLocked || isCreatePending) && (
                <p role="status" data-testid="room-busy-line" className="mt-1 text-sm text-muted-foreground">
                  {isCreatePending
                    ? 'Creating room…'
                    : 'Starting your try-on… room changes are paused'}
                </p>
              )}
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setRoomActionError(null);
                  setIsRenameOpen(true);
                }}
                disabled={roomLocked || activeRoomId === null || isCreatePending}
              >
                Rename
              </Button>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => {
                  setRoomActionError(null);
                  setIsDeleteOpen(true);
                }}
                disabled={roomLocked || activeRoomId === null || isCreatePending}
              >
                Delete
              </Button>
            </div>

            <div
              role="group"
              aria-label="Fitting rooms"
              className="mt-4 flex min-w-0 max-w-full flex-col gap-2"
            >
              {rooms.map((entry) => {
                const isSelected = entry.id === activeRoomId;
                const countWord = wordedItemCount(entry.itemCount);
                return (
                  <Button
                    key={entry.id}
                    type="button"
                    variant={isSelected ? 'default' : 'outline'}
                    size="sm"
                    onClick={() => selectRoom(entry.id)}
                    aria-pressed={isSelected}
                    aria-label={`${entry.name}, ${countWord}${isSelected ? ', Current' : ''}`}
                    disabled={roomLocked || isCreatePending}
                    className={`h-auto min-h-11 w-full min-w-11 max-w-full shrink-0 flex-nowrap items-center justify-start gap-2 whitespace-normal py-2 text-left${isSelected ? ' font-semibold' : ''}`}
                  >
                    {isSelected && <Check aria-hidden="true" data-testid="room-current-check" className="size-4 shrink-0" />}
                    <span
                      data-room-name=""
                      className="min-w-0 flex-1 whitespace-normal break-words text-left [overflow-wrap:anywhere]"
                    >
                      {entry.name}
                    </span>
                    {isSelected && (
                      <span
                        data-testid="room-current"
                        className="shrink-0 rounded border border-current px-1.5 py-0.5 text-xs font-semibold"
                      >
                        Current
                      </span>
                    )}
                    <span data-testid="room-item-count" className="shrink-0 text-xs font-medium">
                      {countWord}
                    </span>
                  </Button>
                );
              })}
              {rooms.length === 0 && (
                <p className="text-sm text-muted-foreground">No room yet. The next read creates a default one.</p>
              )}
            </div>

            <div className="mt-3">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setCreateError(null);
                  setIsCreateOpen((open) => !open);
                }}
                disabled={roomLocked || isCreatePending}
              >
                New room
              </Button>
            </div>

            {isCreateOpen && (
              <form onSubmit={(event) => { void handleCreateSubmit(event); }} className="mt-4 flex flex-col gap-3">
                <Field>
                  <FieldLabel htmlFor="phone-room-name">Room name</FieldLabel>
                  <Input
                    id="phone-room-name"
                    type="text"
                    value={createName}
                    disabled={isCreatePending}
                    onChange={(event) => setCreateName(event.target.value)}
                    placeholder={blankRoomName}
                  />
                </Field>
                <p className="text-xs text-muted-foreground">
                  Leave the name blank to store it as “{blankRoomName}”. A name is 1 to {ROOM_NAME_MAX_LENGTH} characters.
                </p>
                {createRefusal !== null && (
                  <Alert variant="destructive">
                    <AlertDescription><ErrorAlertText>{createRefusal}</ErrorAlertText></AlertDescription>
                  </Alert>
                )}
                {createError && (
                  <Alert variant="destructive">
                    <AlertDescription><ErrorAlertText>{createError}</ErrorAlertText></AlertDescription>
                  </Alert>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isCreatePending}
                    onClick={() => {
                      if (isCreatePending) return;
                      setIsCreateOpen(false);
                      setCreateName('');
                      setCreateError(null);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" disabled={isCreatePending || createRefusal !== null}>
                    {isCreatePending ? 'Creating...' : 'Create room'}
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>

        {roomsQuery.isError && (
          <Alert variant="destructive">
            <AlertDescription>
              <ErrorAlertText>Your fitting rooms could not be loaded. Reload the app to try again.</ErrorAlertText>
            </AlertDescription>
          </Alert>
        )}

        {notice && (
          <Alert role="status">
            <AlertDescription className="break-words [overflow-wrap:anywhere]">
              <ErrorAlertText>{notice}</ErrorAlertText>
            </AlertDescription>
          </Alert>
        )}

        <div data-testid="fitting-room-next-action" className="flex min-w-0 flex-col gap-2">
          <Button
            type="button"
            className="w-full"
            onClick={handleWizardEntry}
            disabled={activeRoomId === null || roomLocked || isCreatePending}
          >
            {session.draft === null ? 'Start' : 'Continue'}
          </Button>
          {showViewResult && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={isCreatePending}
              onClick={() => {
                if (isCreatePending) return;
                navigate('/fitting-room/wizard/5', {
                  state: { [VIEW_CURRENT_RESULT_STATE]: true },
                });
              }}
            >
              View current result
            </Button>
          )}
        </div>

        <Card>
          <CardContent>
            <h2 className="mb-4 text-lg font-semibold text-foreground">History</h2>
            <VtoHistorySection
              onRetryGeneration={handleRetryGeneration}
              basePhotoId={selectedBasePhotoId}
              credits={credits ?? null}
              isGenerating={roomLocked || acceptedPending}
              isRoomCreatePending={isCreatePending}
              settledStatus={
                acceptedStatusData !== null && (acceptedStatus === 'Complete' || acceptedStatus === 'Failed')
                  ? acceptedStatusData
                  : null
              }
            />
          </CardContent>
        </Card>

        <RoomNameDialog
          key={`rename-${activeRoomId ?? 'none'}-${isRenameOpen ? 'open' : 'closed'}`}
          isOpen={isRenameOpen}
          mode="rename"
          initialName={room?.name ?? ''}
          blankRoomName={blankRoomName}
          isSubmitting={isRenamingRoom}
          errorMessage={roomActionError}
          onSubmit={(name) => { void submitRename(name); }}
          onCancel={() => {
            if (isRenamingRoom) return;
            setIsRenameOpen(false);
            setRoomActionError(null);
          }}
        />

        <RoomDeleteDialog
          isOpen={isDeleteOpen}
          roomName={room?.name ?? null}
          isSubmitting={isDeletingRoom}
          errorMessage={roomActionError}
          onCancel={() => {
            if (isDeletingRoom) return;
            setIsDeleteOpen(false);
            setRoomActionError(null);
          }}
          onConfirm={() => { void confirmDeleteRoom(); }}
        />
      </div>
    </FittingRoomErrorBoundary>
  );
}

/** Phone wizard route entry: invalid or cold/draft-less steps replace to the hub. */
export function PhoneFittingRoomWizardRoute() {
  const { step: rawStep } = useParams();
  const session = useFittingRoomSession();
  const step = Number(rawStep);
  if (!isWizardStep(step)) return <Navigate to="/fitting-room" replace />;
  if (session.draft === null) {
    return (
      <Navigate
        to="/fitting-room"
        replace
        state={{ anywearFittingRoomNotice: NO_DRAFT_NOTICE }}
      />
    );
  }
  return <PhoneFittingRoomWizard step={step} />;
}

function PhoneFittingRoomWizard({ step }: { step: WizardStep }) {
  const data = usePhoneFittingRoomData();
  const location = useLocation();
  const viewOnly = (location.state as Record<string, unknown> | null)?.[VIEW_CURRENT_RESULT_STATE] === true;
  useEffect(() => {
    // Viewing the accepted result from the hub is outcome viewing, not wizard
    // progress: it must never rewrite the resettable room-bound draft step.
    if (!viewOnly) setDraftStep(step);
  }, [step, viewOnly]);
  if (data.session.draft === null) {
    return (
      <Navigate
        to="/fitting-room"
        replace
        state={{ anywearFittingRoomNotice: NO_DRAFT_NOTICE }}
      />
    );
  }
  return (
    <FittingRoomErrorBoundary>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        {step === 1 && <WizardStep1 {...data} />}
        {step === 2 && <WizardStep2 {...data} />}
        {step === 3 && <WizardStep3 {...data} />}
        {step === 4 && <WizardStep4 {...data} />}
        {step === 5 && <WizardStep5 {...data} viewOnly={viewOnly} />}
      </div>
    </FittingRoomErrorBoundary>
  );
}

/**
 * The unnumbered phone Step-2 `Add from Outfit` chooser page. A valid warm
 * entry keeps `draft.step === 2`; a cold, draft-less or room-less entry replaces
 * to the hub with a passive notice and no fabricated predecessor.
 */
export function PhoneAddFromOutfitPage() {
  const navigate = useNavigate();
  const data = usePhoneFittingRoomData();
  const {
    session, queryClient, roomsQuery, roomQuery, activeRoomId, room, stageItems,
  } = data;
  const draft = session.draft;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [committing, setCommitting] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  useProtectedRouteLeave(committing, 'add-from-outfit-commit');

  if (draft === null) {
    return (
      <Navigate
        to="/fitting-room"
        replace
        state={{ anywearFittingRoomNotice: NO_DRAFT_NOTICE }}
      />
    );
  }
  if (roomsQuery.isLoading || roomQuery.isLoading) {
    return (
      <FittingRoomErrorBoundary>
        <p role="status" className="text-center text-sm text-muted-foreground">Loading outfits…</p>
      </FittingRoomErrorBoundary>
    );
  }
  if (
    roomsQuery.isError
    || roomQuery.isError
    || activeRoomId === null
    || room === null
    || draft.step !== 2
    || draft.roomId !== activeRoomId
  ) {
    return (
      <Navigate
        to="/fitting-room"
        replace
        state={{ anywearFittingRoomNotice: NO_DRAFT_NOTICE }}
      />
    );
  }

  const handleAdd = async (outfit: GetOutfits200OutfitsItem, memberIds: string[]) => {
    if (committing || memberIds.length === 0) return;
    const claim = claimAddFromOutfit();
    if (claim === null) return;
    const sessionEpoch = getFittingRoomSessionEpoch();
    const revision = getFittingRoomSessionRevision();
    const draftEpoch = draft.epoch;
    const tickRevision = getFittingRoomTickRevision();
    const capturedRoomId = activeRoomId;
    const acceptedId = session.accepted?.generationId ?? null;
    const memberSnapshot = [...memberIds];
    setCommitting(true);
    setFeedback(null);

    const stillCurrent = () => mountedRef.current
      && isAddFromOutfitClaimActive(claim)
      && getFittingRoomSessionEpoch() === sessionEpoch
      && getFittingRoomSessionRevision() === revision
      && getFittingRoomSession().draft?.epoch === draftEpoch
      && getFittingRoomSession().draft?.roomId === capturedRoomId
      && getFittingRoomSession().draft?.step === 2
      && getFittingRoomTickRevision() === tickRevision
      && (getFittingRoomSession().accepted?.generationId ?? null) === acceptedId;

    try {
      const updated = await stageItems({
        fittingRoomId: capturedRoomId,
        data: { wearable_item_ids: memberSnapshot },
      });
      // Reconcile the captured room cache even when this completion is stale.
      queryClient.setQueryData(getGetFittingRoomsFittingRoomIdQueryKey(capturedRoomId), updated);
      if (!stillCurrent()) {
        void queryClient.invalidateQueries({
          queryKey: getGetFittingRoomsFittingRoomIdQueryKey(capturedRoomId),
        });
        return;
      }
      const count = memberSnapshot.length;
      const outfitName = typeof outfit.name === 'string' && outfit.name.trim().length > 0
        ? outfit.name
        : 'Untitled Outfit';
      patchWizardDraftIfEpoch(draftEpoch, {
        tickedIds: memberSnapshot,
        notice: `Added ${count} ${count === 1 ? 'item' : 'items'} from “${outfitName}” to To try on.`,
      });
      requestAddFromOutfitFocus();
      requestRouteLandingFocusSkip();
      void queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
      void queryClient.invalidateQueries({ queryKey: ['/outfits'] as const });
      navigate(-1);
    } catch (error) {
      if (isClientVersionRefused()) return;
      const status = getHttpStatus(error);
      const definitive = typeof status === 'number' && status >= 400 && status < 500;
      if (definitive) {
        if (stillCurrent()) {
          setFeedback(addFromOutfitRefusalMessage(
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
      // Unknown/lost outcome: never success and never replace ticks. Keep the
      // claim, Adding… and the disabled controls until the authoritative
      // captured-room and outfits reconciliation has settled; only then may the
      // person deliberately retry.
      if (stillCurrent()) {
        setFeedback('We could not confirm whether this outfit was added. Check your staged pieces before trying again.');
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
      if (mountedRef.current) setCommitting(false);
    }
  };

  return (
    <FittingRoomErrorBoundary>
      <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Add from Outfit</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Choose one saved outfit to stage its pieces in this room and replace your current selection.
          </p>
        </div>
        <AddFromOutfitChooser
          committing={committing}
          errorMessage={feedback}
          onAdd={(outfit, ids) => { void handleAdd(outfit, ids); }}
          onCancel={() => { if (!committing) navigate(-1); }}
        />
      </div>
    </FittingRoomErrorBoundary>
  );
}

type PhoneData = ReturnType<typeof usePhoneFittingRoomData>;

function NoticeAlerts() {
  const draft = useFittingRoomSession().draft;
  if (draft === null) return null;
  return (
    <>
      {draft.notice && (
        <Alert role="status">
          <AlertDescription className="break-words [overflow-wrap:anywhere]">{draft.notice}</AlertDescription>
        </Alert>
      )}
      {draft.startError && (
        <Alert variant="destructive">
          <AlertDescription>{draft.startError}</AlertDescription>
        </Alert>
      )}
    </>
  );
}

function WizardStep1(data: PhoneData) {
  const navigate = useNavigate();
  const {
    session, queryClient, roomsQuery, roomQuery, room, activeRoomId, stagedItems, stagedIds,
    stageItems, removeStagedItem, isStaging, isRemoving, refetchRoom,
  } = data;
  const refusal = useWizardRefusal(refetchRoom);
  // #521: a ready valid room and matching draft may advance with nothing
  // staged, so Step 2's `Add from Outfit` is reachable. Loading, mutations,
  // room errors and a generation submit in flight still block.
  const canContinue = activeRoomId !== null
    && room !== null
    && !roomsQuery.isLoading
    && !roomsQuery.isError
    && !roomQuery.isLoading
    && !roomQuery.isError
    && session.draft !== null
    && session.draft.roomId === activeRoomId
    && !isPhoneGenerationInFlight(session)
    && !isStaging
    && !isRemoving;

  const handleToggle = async (itemId: string) => {
    if (!activeRoomId) return;
    const epoch = getFittingRoomSession().draft?.epoch;
    setWizardNotice(null);
    try {
      if (stagedItems.some((item) => item.id === itemId)) {
        await removeStagedItem({ fittingRoomId: activeRoomId, wearableItemId: itemId });
        const current = getFittingRoomSession().draft?.tickedIds ?? [];
        if (epoch !== undefined) {
          patchWizardDraftIfEpoch(epoch, { tickedIds: current.filter((id) => id !== itemId) });
        }
        await refetchRoom();
        await queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
        return;
      }
      const updated = await stageItems({ fittingRoomId: activeRoomId, data: { wearable_item_ids: [itemId] } });
      queryClient.setQueryData(getGetFittingRoomsFittingRoomIdQueryKey(activeRoomId), updated);
      await queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
    } catch (error) {
      refusal(error, epoch);
    }
  };

  return (
    <>
      <StepHeading step={1} title={STEP_TITLES[0]} />
      <Card>
        <CardContent>
          <p className="mb-4 text-sm text-muted-foreground">
            Every piece you own. Click a piece's tile to stage it in To try on; click the tile again to take it out.
            Staging adds a piece — it does not try it on.
          </p>
          <RoomWardrobeList
            onToggle={(itemId) => { void handleToggle(itemId); }}
            stagedIds={stagedIds}
            isMutating={isStaging || isRemoving}
          />
        </CardContent>
      </Card>
      <NoticeAlerts />
      <p className="text-center text-xs text-muted-foreground">
        Stage pieces here, or choose a saved outfit in the next step.
      </p>
      <Button
        type="button"
        disabled={!canContinue}
        onClick={() => {
          setDraftStep(2);
          navigate('/fitting-room/wizard/2');
        }}
      >
        Next: To try on
      </Button>
    </>
  );
}

function WizardStep2(data: PhoneData) {
  const navigate = useNavigate();
  const {
    queryClient, activeRoomId, stagedItems, validTicks,
    removeStagedItem, isRemoving, refetchRoom,
  } = data;
  const refusal = useWizardRefusal(refetchRoom);
  const addFromOutfitButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!consumeAddFromOutfitFocus()) return;
    const button = addFromOutfitButtonRef.current;
    button?.scrollIntoView({ block: 'nearest' });
    button?.focus();
  }, []);

  const toggleTicked = (itemId: string) => {
    const item = stagedItems.find((entry) => entry.id === itemId);
    if (!item || item.archivedAt !== null) return;
    setWizardNotice(null);
    if (validTicks.includes(itemId)) {
      setWizardTicks(validTicks.filter((id) => id !== itemId));
      return;
    }
    if (validTicks.length >= MAX_TICKED_ITEMS) {
      setWizardNotice(TOO_MANY_SELECTED);
      return;
    }
    setWizardTicks([...validTicks, itemId]);
  };

  const handleRemove = async (itemId: string) => {
    if (!activeRoomId) return;
    const epoch = getFittingRoomSession().draft?.epoch;
    setWizardNotice(null);
    try {
      await removeStagedItem({ fittingRoomId: activeRoomId, wearableItemId: itemId });
      const current = getFittingRoomSession().draft?.tickedIds ?? [];
      if (epoch !== undefined) {
        patchWizardDraftIfEpoch(epoch, { tickedIds: current.filter((id) => id !== itemId) });
      }
      await refetchRoom();
      await queryClient.invalidateQueries({ queryKey: ['/fitting-rooms'] as const });
    } catch (error) {
      refusal(error, epoch);
    }
  };

  const valid = validTicks.length >= 1 && validTicks.length <= MAX_TICKED_ITEMS;

  return (
    <>
      <StepHeading step={2} title={STEP_TITLES[1]} />
      <Card>
        <CardContent>
          <p className="mb-4 text-sm text-muted-foreground">
            The pieces staged in this room. Click the tiles to choose up to {MAX_TICKED_ITEMS} for this try-on — the
            list itself can hold as many as you like. Remove takes a piece out of this room.
          </p>
          <Button
            ref={addFromOutfitButtonRef}
            type="button"
            variant="outline"
            data-testid="add-from-outfit"
            className="mb-4 w-full"
            onClick={() => navigate(ADD_FROM_OUTFIT_PATH)}
          >
            Add from Outfit
          </Button>
          <ToTryOnList
            items={stagedItems}
            selectedIds={validTicks}
            onToggle={toggleTicked}
            onRemove={(itemId) => { void handleRemove(itemId); }}
            isRemoving={isRemoving}
            emptyMessage="Nothing is staged yet. Return to Step 1 to stage pieces, or use Add from Outfit above."
          />
        </CardContent>
      </Card>
      <NoticeAlerts />
      {!valid && (
        <p className="text-center text-xs text-muted-foreground">
          Select 1 to 5 pieces to continue.
        </p>
      )}
      <Button
        type="button"
        disabled={!valid}
        onClick={() => {
          setDraftStep(3);
          navigate('/fitting-room/wizard/3');
        }}
      >
        Next: Choose base photo
      </Button>
    </>
  );
}

function WizardStep3(data: PhoneData) {
  const navigate = useNavigate();
  const {
    session, selectedBasePhotoId, stagedIds,
  } = data;
  const draft = session.draft!;

  const handleSelect = useCallback((id: string | null) => {
    patchWizardDraft({ chosenBasePhotoId: id });
  }, []);

  const handleUploadFile = useCallback((file: File) => {
    void startPhoneBasePhotoUpload(file);
  }, []);

  return (
    <>
      <StepHeading step={3} title={STEP_TITLES[2]} />
      <Card>
        <CardContent>
          <BasePhotoSelector
            selectedPhotoId={selectedBasePhotoId}
            onSelect={handleSelect}
            onUploaded={() => undefined}
            onUploadFile={handleUploadFile}
            externalUploading={draft.basePhotoUploading}
            externalUploadError={draft.basePhotoUploadError}
          />
        </CardContent>
      </Card>
      {stagedIds.length === 0 && (
        <p className="text-center text-xs text-muted-foreground">
          Your room has no staged pieces yet. You can still choose a base photo.
        </p>
      )}
      {draft.basePhotoUploading && (
        <p className="text-center text-xs text-muted-foreground">
          Wait for the base photo upload to finish
        </p>
      )}
      <Button
        type="button"
        disabled={draft.basePhotoUploading}
        onClick={() => {
          setDraftStep(4);
          navigate('/fitting-room/wizard/4');
        }}
      >
        Next: Compose outfit
      </Button>
    </>
  );
}

function WizardStep4(data: PhoneData) {
  const navigate = useNavigate();
  const {
    session, queryClient, activeRoomId, validTicks, selectedBasePhotoId,
    isLoadingBasePhotos, credits, saveOutfit, refetchRoom,
  } = data;
  const draft = session.draft!;
  const refusal = useWizardRefusal(refetchRoom);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const lookupIds = useMemo(
    () => (draft.tryItOn ? [...validTicks].sort() : []),
    [draft.tryItOn, validTicks],
  );
  const lookupQuery = useGetOutfitsLookup(
    { wearable_item_ids: lookupIds.join(',') },
    { query: { enabled: lookupIds.length > 0, retry: false } },
  );
  const matchedOutfit = lookupIds.length > 0 ? lookupQuery.data?.outfit ?? null : null;
  const isLookupInFlight = draft.tryItOn
    && lookupIds.length > 0
    && (lookupQuery.isLoading || lookupQuery.isFetching === true);
  const lookupError = lookupQuery.error;

  const accepted = session.accepted;
  const acceptedStatusQuery = useGetVtoGenerationsGenerationId(accepted?.generationId ?? '', {
    query: { enabled: !!accepted?.generationId },
  });
  const acceptedPending = accepted !== null
    && (acceptedStatusQuery.data === undefined
      || acceptedStatusQuery.data?.status === 'Pending'
      || acceptedStatusQuery.data?.status === 'Processing');

  const hasTicks = validTicks.length >= 1 && validTicks.length <= MAX_TICKED_ITEMS;
  const isBusy = isPhoneGenerationInFlight(session) || draft.saving || acceptedPending;
  const canCompose = hasTicks
    && !isBusy
    && !draft.basePhotoUploading
    && !isLookupInFlight
    && (draft.tryItOn ? !!selectedBasePhotoId : true);

  const handleGenerate = useCallback(async () => {
    if (!selectedBasePhotoId || validTicks.length < 1 || validTicks.length > MAX_TICKED_ITEMS) return;
    // Forward/back can reach Compose while the confirmed photo is still being
    // resolved into the gallery; never fall back to the previous default.
    if (draft.basePhotoUploading) return;
    if (lookupQuery.isFetching) return;
    if (lookupError) {
      refusal(lookupError, draft.epoch);
      return;
    }
    const epoch = draft.epoch;
    setWizardNotice(null);
    const prompt = draft.prompt.trim() || undefined;
    const body: PostVtoGenerationsBody = matchedOutfit
      ? { base_photo_id: selectedBasePhotoId, outfit_id: matchedOutfit.id, prompt }
      : { base_photo_id: selectedBasePhotoId, wearable_item_ids: validTicks, prompt };
    const outcome = await submitPhoneGeneration(body);
    if (outcome.status === 'accepted') {
      // The accepted latch and outcome are already installed by
      // submitPhoneGeneration; invalidations must not delay the Step 5 push.
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['/vto/generations'] as const }),
        queryClient.invalidateQueries({ queryKey: ['/users/me'] as const }),
      ]);
      // If the person already left Compose while the start was in flight, the
      // accepted outcome stays available from the hub/History; do not yank them.
      if (mountedRef.current && getFittingRoomSession().draft?.epoch === epoch) {
        navigate('/fitting-room/wizard/5');
      }
      return;
    }
    if (outcome.status === 'error') {
      refusal(outcome.error, epoch);
      patchWizardDraftIfEpoch(epoch, {
        startError: getErrorMessage(outcome.error, 'Failed to start generation'),
      });
    }
  }, [
    selectedBasePhotoId, validTicks, lookupQuery.isFetching, lookupError, refusal, draft.prompt, draft.epoch,
    draft.basePhotoUploading,
    matchedOutfit, queryClient, navigate,
  ]);

  const handleSave = useCallback(async () => {
    if (validTicks.length === 0) return;
    const epoch = draft.epoch;
    setWizardNotice(null);
    patchWizardDraft({ saving: true });
    try {
      const saved = await saveOutfit({ data: { wearable_item_ids: validTicks } });
      await queryClient.invalidateQueries({ queryKey: ['/outfits'] as const });
      // A room switch/create/delete may have replaced the draft while the free
      // Save was in flight: its notice belongs only to the originating draft.
      patchWizardDraftIfEpoch(epoch, { notice: describeSavedOutfitNotice(saved) });
    } catch (error) {
      refusal(error, epoch);
    } finally {
      patchWizardDraftIfEpoch(epoch, { saving: false });
    }
  }, [validTicks, saveOutfit, queryClient, refusal, draft.epoch]);

  return (
    <>
      <StepHeading step={4} title={STEP_TITLES[3]} />
      <Card>
        <CardContent>
          <div className="mb-4 flex items-start justify-between gap-3">
            <h2 className="text-lg font-semibold text-foreground">Compose</h2>
            <CreditDisplay />
          </div>
          <div className="space-y-3">
            <TryItOnSwitch
              checked={draft.tryItOn}
              onChange={(next) => patchWizardDraft({ tryItOn: next })}
              disabled={isBusy}
            />
            <div>
              <h2 className="mb-2 text-lg font-semibold text-foreground">
                Style Prompt <span className="text-sm font-normal text-muted-foreground">(optional)</span>
              </h2>
              <StylePromptInput
                value={draft.prompt}
                onChange={(value) => patchWizardDraft({ prompt: value })}
              />
            </div>
            {draft.tryItOn && (
              <OutfitLookupNotice outfit={matchedOutfit} isLoading={isLookupInFlight} />
            )}
            <ComposeActionButton
              tryItOnNow={draft.tryItOn}
              onClick={() => { void (draft.tryItOn ? handleGenerate() : handleSave()); }}
              disabled={!canCompose}
              isLoading={isBusy}
              credits={credits ?? null}
            />
            {!hasTicks && (
              <p className="text-center text-xs text-muted-foreground">
                Add pieces to To try on, then select at least one.
              </p>
            )}
            {hasTicks && draft.tryItOn && !selectedBasePhotoId && !isLoadingBasePhotos && (
              <p className="text-center text-xs text-muted-foreground">Select a base photo to start</p>
            )}
            {hasTicks && draft.tryItOn && draft.basePhotoUploading && (
              <p className="text-center text-xs text-muted-foreground">
                Wait for the base photo upload to finish
              </p>
            )}
            {credits === undefined && draft.tryItOn && (
              <p className="text-center text-xs text-muted-foreground">
                Your credit balance is unavailable. Try-on is disabled until your profile loads.
              </p>
            )}
            {hasTicks && draft.tryItOn && credits === 0 && (
              <p className="text-center text-xs text-destructive">Out of daily credits. Credits reset at midnight.</p>
            )}
          </div>
        </CardContent>
      </Card>
      <NoticeAlerts />
      <p className="text-center text-xs text-muted-foreground">
        {activeRoomId === null
          ? 'Your fitting room is loading. Check the hub if this persists.'
          : 'Your progress is kept while this session stays open.'}
      </p>
    </>
  );
}

function WizardStep5(data: PhoneData & { viewOnly?: boolean }) {
  const { session, queryClient, viewOnly = false } = data;
  const accepted = session.accepted;
  const outcomeRetryPending = session.acceptedRetry.pending;
  const outcomeRetryError = session.acceptedRetry.error;
  const { save: saveRating, failures: ratingFailures, echoResetTokens: ratingEchoResetTokens } = useVtoRating();
  const acceptedId = accepted?.generationId ?? null;
  const statusQuery = useGetVtoGenerationsGenerationId(acceptedId ?? '', {
    query: { enabled: acceptedId !== null },
  });

  useEffect(() => {
    if (acceptedId !== null) markAcceptedViewed();
  }, [acceptedId]);

  if (accepted === null) {
    return (
      <>
        <StepHeading step={5} title={STEP_TITLES[4]} />
        <Card>
          <CardContent>
            <p className="text-center text-sm text-muted-foreground">
              No try-on result yet. Compose an outfit and generate a try-on to see it here.
            </p>
          </CardContent>
        </Card>
      </>
    );
  }

  const statusData = statusQuery.data ?? null;
  const handleRetry = async () => {
    const epoch = getFittingRoomSession().draft?.epoch;
    const outcome = await submitPhoneGeneration(
      accepted.body,
      viewOnly ? { retry: true, outcomeOnly: true } : { retry: true },
    );
    if (outcome.status === 'accepted') {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['/vto/generations'] as const }),
        queryClient.invalidateQueries({ queryKey: ['/users/me'] as const }),
      ]);
      return;
    }
    if (outcome.status === 'error' && !viewOnly) {
      if (epoch !== undefined) {
        patchWizardDraftIfEpoch(epoch, {
          startError: getErrorMessage(outcome.error, 'Failed to start generation'),
        });
      }
    }
  };

  return (
    <>
      <StepHeading step={5} title={STEP_TITLES[4]} />
      <ResultArea
        vtoId={accepted.generationId}
        result={statusData}
        onRetry={() => { void handleRetry(); }}
        retryDisabled={isPhoneGenerationInFlight(session)}
        onRate={(rating) => saveRating(accepted.generationId, rating)}
        ratingError={ratingFailures[accepted.generationId] ?? null}
        ratingEchoResetToken={ratingEchoResetTokens[accepted.generationId] ?? 0}
      />
      {statusQuery.isError && (
        <Alert variant="destructive">
          <AlertDescription>We could not read this try-on&apos;s status.</AlertDescription>
          <Button type="button" variant="outline" onClick={() => { void statusQuery.refetch(); }}>
            Retry
          </Button>
        </Alert>
      )}
      {outcomeRetryPending && (
        <p role="status" className="text-center text-sm text-muted-foreground">
          Starting a new look…
        </p>
      )}
      {outcomeRetryError && (
        <Alert variant="destructive" role="alert">
          <AlertDescription className="break-words [overflow-wrap:anywhere]">
            {outcomeRetryError}
          </AlertDescription>
        </Alert>
      )}
      <NoticeAlerts />
    </>
  );
}
