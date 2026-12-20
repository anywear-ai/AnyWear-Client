import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { Spinner } from '@/components/ui/spinner';
import { AppDialog } from '@/mobile/ResponsiveOverlay';
import { useGetOutfitsId } from '@/api/endpoints/outfits/outfits';
import { postVtoGenerations } from '@/api/endpoints/vto/vto';
import { useGetUsersMe } from '@/api/endpoints/users/users';
import {
  OUTFIT_LOOK_POLL_INTERVAL_MS,
  RECOGNIZED_LOOK_STATUSES,
  classifyOutfitLookAction,
  outfitLookRefetchInterval,
  type LocalLookState,
  type OutfitLookState,
} from '@/lib/outfit-look';
import { getErrorMessage, getHttpStatus } from '@/lib/errors';
import { observedRoutePredecessor, popObservedRoute, useRouteHistoryVersion } from '@/mobile/routeHistory';
import { isPhoneSurface } from '@/mobile/phoneOwnedPresentation';
import { useAppMode } from '@/mobile/widthPolicy';
import {
  handoffAcceptedOutfitLook,
  peekAcceptedOutfitLookHandoff,
  subscribeAcceptedOutfitLook,
} from '@/mobile/outfitLookHandoff';
import { requestOutfitReturnFocus } from '@/mobile/outfitReturnFocus';
import {
  clearOutfitLookAttempt,
  getOutfitLookAttemptEpoch,
  peekOutfitLookAttempt,
  rememberOutfitLookAttempt,
  rememberUnresolvedOutfitLookAttempt,
  subscribeOutfitLookAttempts,
} from '@/mobile/outfitLookAttemptStore';
import { routePathnameKey } from '@/mobile/pathname';
import {
  createMyOutfitsArrivalIntent,
  MY_OUTFITS_ARRIVAL_STATE_KEY,
} from '@/mobile/screenReturn';
import OutfitModal from './OutfitModal';
import GenerateLookDialog from './GenerateLookDialog';
import WardrobePage from './WardrobePage';

interface LookAttempt {
  outfitId: string;
  idempotencyKey: string;
  body: { outfit_id: string };
  phase: 'submitting' | 'unresolved';
  baselineLatestGenerationId: string | null;
  errorMessage?: string | null;
}

interface AcceptedLookLatch {
  generationId: string;
  baselineLatestGenerationId: string | null;
}

function recognizedGenerationId(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const generation = value as { id?: unknown; status?: unknown };
  if (
    typeof generation.id !== 'string'
    || generation.id.length === 0
    || typeof generation.status !== 'string'
    || !RECOGNIZED_LOOK_STATUSES.includes(generation.status as never)
  ) {
    return null;
  }
  return generation.id;
}

function PageFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <div>
        <p className="text-sm font-medium text-primary">Wardrobe</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Edit Outfit</h1>
      </div>
      {children}
    </div>
  );
}

/**
 * Phone full-page Edit Outfit. It resolves the outfit by id through the
 * existing generated read and reuses the same editor content as the desktop
 * Dialog. The paid Generate Look confirmation is a registered phone Dialog
 * overlaying this mounted page; cancelling sends nothing and restores focus.
 */
/**
 * Phone-owned route entry. Phone opens the full page; a desktop cold/direct URL
 * resolves the record and opens the existing Edit Outfit Dialog over Wardrobe,
 * with the list as the explicit fallback on close. The presentation latches at
 * entry so a phone-opened page widened stays the same mounted full page.
 */
export default function OutfitPage() {
  const appMode = useAppMode();
  const { pathname } = useLocation();
  useRouteHistoryVersion();
  if (isPhoneSurface(pathname, appMode)) return <OutfitRouteContent desktop={false} />;
  return <OutfitRouteContent desktop />;
}

function OutfitRouteContent({ desktop }: { desktop: boolean }) {
  const { outfitId = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [lookAttempt, setLookAttempt] = useState<LookAttempt | null>(
    () => peekOutfitLookAttempt(outfitId),
  );
  const [acceptedLook, setAcceptedLook] = useState<AcceptedLookLatch | null>(
    () => peekAcceptedOutfitLookHandoff(outfitId),
  );
  const [lookTarget, setLookTarget] = useState<{ id: string; name?: string | null } | null>(null);
  const [lookError, setLookError] = useState<string | null>(null);
  const [isStartingLook, setIsStartingLook] = useState(false);
  const [returnFocusToken, setReturnFocusToken] = useState(0);
  // Desktop direct-ID flow mirrors the Wardrobe dialog sequence: the editor
  // closes for the one paid confirmation and reopens intact after idle cancel.
  const [isEditorOpen, setIsEditorOpen] = useState(true);
  const lookInFlightRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const currentPathnameRef = useRef(location.pathname);
  useEffect(() => {
    currentPathnameRef.current = location.pathname;
  }, [location.pathname]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const sync = () => setLookAttempt(peekOutfitLookAttempt(outfitId));
    const unsubscribe = subscribeOutfitLookAttempts(sync);
    // Catch an outcome that landed between render and subscription.
    sync();
    return unsubscribe;
  }, [outfitId]);

  useEffect(() => {
    const sync = () => setAcceptedLook(peekAcceptedOutfitLookHandoff(outfitId));
    const unsubscribe = subscribeAcceptedOutfitLook((id, latch) => {
      if (id === outfitId) setAcceptedLook(latch);
    });
    sync();
    return unsubscribe;
  }, [outfitId]);

  const hasOutstandingLook = acceptedLook !== null || lookAttempt?.phase === 'unresolved';
  const query = useGetOutfitsId(outfitId, {
    query: {
      enabled: outfitId.length > 0,
      retry: false,
      refetchInterval: (state) => (hasOutstandingLook
        ? OUTFIT_LOOK_POLL_INTERVAL_MS
        : outfitLookRefetchInterval({
          outfits: state.state.data ? [state.state.data as unknown as OutfitLookState] : [],
        })),
    },
  });
  const outfit = query.data;

  useGetUsersMe({
    query: {
      enabled: hasOutstandingLook,
      refetchInterval: hasOutstandingLook ? OUTFIT_LOOK_POLL_INTERVAL_MS : false,
    },
  });

  useEffect(() => {
    if (!outfit) return;
    const timer = window.setTimeout(() => {
      const latestId = recognizedGenerationId(outfit.latestGeneration);
      setAcceptedLook((previous) => {
        if (previous === null) return previous;
        if (latestId === previous.generationId) return null;
        if (latestId !== null && latestId !== previous.baselineLatestGenerationId) return null;
        return previous;
      });
      setLookAttempt((previous) => {
        if (previous === null || previous.phase !== 'unresolved') return previous;
        if (latestId !== null && latestId !== previous.baselineLatestGenerationId) {
          clearOutfitLookAttempt(previous.outfitId);
          return null;
        }
        return previous;
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [outfit]);

  const leave = () => {
    if (desktop) {
      navigate('/wardrobe', { replace: true });
      return;
    }
    if (observedRoutePredecessor() !== null && popObservedRoute()) return;
    navigate('/wardrobe', {
      replace: true,
      state: { [MY_OUTFITS_ARRIVAL_STATE_KEY]: createMyOutfitsArrivalIntent() },
    });
  };

  const localLookState: LocalLookState = acceptedLook
    ? 'accepted'
    : lookAttempt?.phase === 'submitting'
      ? 'submitting'
      : lookAttempt?.phase === 'unresolved'
        ? 'unresolved'
        : 'idle';

  const requestLookFromEditor = (row: { id: string; name?: string | null }) => {
    setLookError(null);
    if (desktop) setIsEditorOpen(false);
    setLookTarget({ id: row.id, name: row.name ?? null });
  };

  const cancelGenerateLook = () => {
    if (lookInFlightRef.current !== null) return;
    setLookTarget(null);
    setLookError(null);
    if (desktop) setIsEditorOpen(true);
    setReturnFocusToken((token) => token + 1);
  };

  const recoverLookRequest = (id: string) => {
    if (!lookAttempt || lookAttempt.phase !== 'unresolved') return;
    setLookError(lookAttempt.errorMessage ?? null);
    if (desktop) setIsEditorOpen(false);
    setLookTarget({ id, name: outfit?.name ?? null });
  };

  const confirmGenerateLook = async () => {
    if (!outfit || !lookTarget || lookInFlightRef.current !== null) return;
    const liveRow = outfit;
    const existing = lookAttempt;
    const reuseAttempt = existing?.phase === 'unresolved' ? existing : null;
    if (reuseAttempt === null) {
      const gate = classifyOutfitLookAction(liveRow as never, localLookState);
      if (gate.action === null) {
        setLookError('This outfit changed. Close this dialog to check its current look status.');
        return;
      }
    }
    const attempt: LookAttempt = reuseAttempt ?? {
      outfitId: outfit.id,
      idempotencyKey: crypto.randomUUID(),
      body: { outfit_id: outfit.id },
      phase: 'submitting',
      baselineLatestGenerationId: recognizedGenerationId(liveRow.latestGeneration),
    };
    const submittingAttempt: LookAttempt = { ...attempt, phase: 'submitting' };
    lookInFlightRef.current = outfit.id;
    setIsStartingLook(true);
    setLookError(null);
    if (desktop) setIsEditorOpen(false);
    setLookAttempt(submittingAttempt);
    // Persist immediately: leaving while the POST is still held must not
    // discard the original Idempotency-Key before the outcome is known.
    rememberOutfitLookAttempt(submittingAttempt);
    const originEpoch = getOutfitLookAttemptEpoch();
    const originPathKey = routePathnameKey(currentPathnameRef.current);
    const stillOnOrigin = () => mountedRef.current
      && routePathnameKey(currentPathnameRef.current) === originPathKey;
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
      if (getOutfitLookAttemptEpoch() !== originEpoch) return;
      const stillHere = stillOnOrigin();
      // A late 202 always owns the accepted outcome/latch and refreshes its
      // observers, but only the origin page may navigate or land focus.
      clearOutfitLookAttempt(outfit.id);
      handoffAcceptedOutfitLook(outfit.id, {
        generationId,
        baselineLatestGenerationId: attempt.baselineLatestGenerationId,
      });
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['/outfits'] as const }),
        queryClient.invalidateQueries({ queryKey: ['/users/me'] as const }),
      ]);
      if (!stillHere) return;
      setAcceptedLook({
        generationId,
        baselineLatestGenerationId: attempt.baselineLatestGenerationId,
      });
      setLookAttempt(null);
      setLookTarget(null);
      setLookError(null);
      setIsStartingLook(false);
      lookInFlightRef.current = null;
      requestOutfitReturnFocus(outfit.id);
      // Existing post-accept return: phone pops its warm invoker (cold replaces
      // with the My Outfits arrival); desktop direct closes the Dialog and
      // replaces to the Wardrobe list. Wardrobe consumes the handoff latch and
      // card/list focus intent on mount.
      if (desktop) navigate('/wardrobe', { replace: true });
      else leave();
    } catch (error) {
      if (getOutfitLookAttemptEpoch() !== originEpoch) return;
      const status = getHttpStatus(error);
      const definitive = typeof status === 'number' && status >= 400 && status < 500;
      const stillHere = stillOnOrigin();
      if (definitive) {
        clearOutfitLookAttempt(outfit.id);
        if (stillHere) {
          setLookAttempt(null);
          setLookError(getErrorMessage(error, 'Failed to start the look generation'));
        }
      } else {
        const message = getErrorMessage(
          error,
          'We could not confirm whether the look started. Check the status before trying again.',
        );
        const unresolved: LookAttempt = { ...attempt, phase: 'unresolved', errorMessage: message };
        rememberUnresolvedOutfitLookAttempt(unresolved);
        if (stillHere) {
          setLookAttempt(unresolved);
          setLookError(message);
        }
      }
      if (stillHere) {
        lookInFlightRef.current = null;
        setIsStartingLook(false);
      }
    }
  };

  if (query.isLoading && !outfit) {
    if (desktop) {
      return (
        <>
          <WardrobePage />
          <AppDialog open onOpenChange={(open) => { if (!open) leave(); }} title="Edit Outfit">
            <div className="py-8 text-center">
              <Spinner aria-label="Loading outfit" />
            </div>
          </AppDialog>
        </>
      );
    }
    return (
      <PageFrame>
        <div className="py-12 text-center">
          <Spinner aria-label="Loading outfit" />
        </div>
      </PageFrame>
    );
  }

  if (!outfit) {
    const status = getHttpStatus(query.error);
    const notFound = status === 404;
    if (desktop) {
      return (
        <>
          <WardrobePage />
          <AppDialog
            open
            onOpenChange={(open) => { if (!open) leave(); }}
            title="Edit Outfit"
            footer={(
              <>
                <Button type="button" variant="outline" onClick={() => { void query.refetch(); }}>
                  Retry
                </Button>
                <Button type="button" onClick={leave}>Back to My outfits</Button>
              </>
            )}
          >
            <Alert variant={notFound ? undefined : 'destructive'}>
              <AlertDescription>
                {notFound
                  ? 'This outfit no longer exists.'
                  : getErrorMessage(query.error, 'The outfit could not be loaded. Try again.')}
              </AlertDescription>
            </Alert>
          </AppDialog>
        </>
      );
    }
    return (
      <PageFrame>
        {notFound ? (
          <Alert>
            <AlertDescription>This outfit no longer exists.</AlertDescription>
          </Alert>
        ) : (
          <Alert variant="destructive">
            <AlertDescription>
              {getErrorMessage(query.error, 'The outfit could not be loaded. Try again.')}
            </AlertDescription>
            <Button type="button" variant="outline" onClick={() => { void query.refetch(); }}>
              Retry
            </Button>
          </Alert>
        )}
      </PageFrame>
    );
  }

  return (
    <>
      {desktop ? <WardrobePage /> : null}
      <OutfitModal
        key={outfit.id}
        isOpen={desktop ? isEditorOpen : true}
        surface={desktop ? 'dialog' : 'page'}
        onClose={leave}
        onSuccess={() => {
          void queryClient.invalidateQueries({ queryKey: ['/outfits'] as const });
          void query.refetch();
        }}
        onNotice={() => {
          void queryClient.invalidateQueries({ queryKey: ['/outfits'] as const });
        }}
        outfit={outfit as never}
        lookState={localLookState}
        lookStatusUnavailable={query.isError}
        onRequestLook={(row) => requestLookFromEditor(row)}
        onRecoverLook={recoverLookRequest}
        returnFocusToken={returnFocusToken}
      />
      <GenerateLookDialog
        isOpen={lookTarget !== null}
        outfitName={lookTarget?.name ?? outfit.name ?? null}
        isSubmitting={isStartingLook}
        errorMessage={lookError}
        isRecovery={lookAttempt?.phase === 'unresolved'}
        onCancel={cancelGenerateLook}
        onConfirm={() => { void confirmGenerateLook(); }}
      />
    </>
  );
}
