import { useSyncExternalStore } from 'react';

import type { PostVtoGenerationsBody } from '../api/model/postVtoGenerationsBody';

export type WizardStepNumber = 1 | 2 | 3 | 4 | 5;

/**
 * The room-bound wizard draft. Resetting it (room change/create/delete) returns
 * it to Step 1 with no ticks, the default base photo, no prompt and try-on on.
 */
export interface FittingRoomWizardDraft {
  /** Increments whenever a new draft replaces the previous one (room reset). */
  epoch: number;
  roomId: string | null;
  tickedIds: string[];
  chosenBasePhotoId: string | null;
  prompt: string;
  tryItOn: boolean;
  step: WizardStepNumber;
  notice: string | null;
  startError: string | null;
  saving: boolean;
  starting: boolean;
  basePhotoUploading: boolean;
  basePhotoUploadError: string | null;
}

/**
 * The accepted generation is user-level, outcome-owned state. It lives outside
 * the resettable room draft: room change/create/delete never cancels, modifies
 * or retargets it. After a reload, existing VTO History owns recovery.
 */
export interface AcceptedGeneration {
  generationId: string;
  body: PostVtoGenerationsBody;
  viewed: boolean;
}

/** Outcome-level retry state for the terminal step; never room-draft state. */
export interface AcceptedGenerationRetryState {
  pending: boolean;
  error: string | null;
}

export interface FittingRoomSessionState {
  selectedRoomId: string | null;
  draft: FittingRoomWizardDraft | null;
  accepted: AcceptedGeneration | null;
  acceptedRetry: AcceptedGenerationRetryState;
}

function initialDraft(roomId: string | null): FittingRoomWizardDraft {
  return {
    epoch: nextDraftEpoch(),
    roomId,
    tickedIds: [],
    chosenBasePhotoId: null,
    prompt: '',
    tryItOn: true,
    step: 1,
    notice: null,
    startError: null,
    saving: false,
    starting: false,
    basePhotoUploading: false,
    basePhotoUploadError: null,
  };
}

let draftEpochSequence = 0;
let selectionRevision = 0;

function nextDraftEpoch(): number {
  draftEpochSequence += 1;
  return draftEpochSequence;
}

/** Indicates room selection / draft reset changes without counting draft edits. */
export function getFittingRoomSessionRevision(): number {
  return selectionRevision;
}

function initialState(): FittingRoomSessionState {
  return {
    selectedRoomId: null,
    draft: null,
    accepted: null,
    acceptedRetry: { pending: false, error: null },
  };
}

let state: FittingRoomSessionState = initialState();
const listeners = new Set<() => void>();

function publish(next: FittingRoomSessionState): void {
  state = next;
  for (const listener of [...listeners]) listener();
}

export function subscribeFittingRoomSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFittingRoomSession(): FittingRoomSessionState {
  return state;
}

export function useFittingRoomSession(): FittingRoomSessionState {
  return useSyncExternalStore(subscribeFittingRoomSession, getFittingRoomSession, getFittingRoomSession);
}

function patchDraft(patch: (draft: FittingRoomWizardDraft) => FittingRoomWizardDraft): void {
  if (state.draft === null) return;
  publish({ ...state, draft: patch(state.draft) });
}

/** Start or continue: ensure a draft exists for this room and return its step. */
export function ensureWizardDraft(roomId: string | null): WizardStepNumber {
  if (state.draft === null) {
    selectionRevision += 1;
    publish({ ...state, draft: initialDraft(roomId), selectedRoomId: roomId ?? state.selectedRoomId });
    return 1;
  }
  if (state.draft.roomId !== roomId && roomId !== null) {
    selectionRevision += 1;
    publish({ ...state, draft: { ...initialDraft(roomId) }, selectedRoomId: roomId });
    return 1;
  }
  return state.draft.step;
}

export function setSelectedRoom(roomId: string | null): void {
  selectionRevision += 1;
  publish({ ...state, selectedRoomId: roomId });
}

/** Room switch/create/delete resets only the room-bound draft. */
export function resetDraftForRoom(roomId: string | null): void {
  selectionRevision += 1;
  publish({
    ...state,
    selectedRoomId: roomId,
    draft: state.draft === null ? null : initialDraft(roomId),
  });
}

export function setDraftStep(step: WizardStepNumber): void {
  patchDraft((draft) => (draft.step === step ? draft : { ...draft, step }));
}

export function patchWizardDraft(patch: Partial<FittingRoomWizardDraft>): void {
  patchDraft((draft) => ({ ...draft, ...patch }));
}

/**
 * Async room-bound work updates the draft only when the originating draft
 * epoch is still current: a late result can never write a replacement room.
 */
export function patchWizardDraftIfEpoch(
  epoch: number,
  patch: Partial<FittingRoomWizardDraft>,
): boolean {
  if (state.draft === null || state.draft.epoch !== epoch) return false;
  patchDraft((draft) => ({ ...draft, ...patch }));
  return true;
}

export function setWizardTicks(tickedIds: string[]): void {
  patchDraft((draft) => ({ ...draft, tickedIds }));
}

export function setWizardNotice(notice: string | null): void {
  patchDraft((draft) => (draft.notice === notice ? draft : { ...draft, notice }));
}

/**
 * Install the accepted generation before any invalidation, set the draft to
 * Step 5 and release the start latch. The body is kept for an explicit Retry.
 */
export function acceptWizardGeneration(generationId: string, body: PostVtoGenerationsBody): void {
  publish({
    ...state,
    draft: state.draft === null
      ? null
      : { ...state.draft, step: 5, starting: false, startError: null, notice: null },
    accepted: { generationId, body, viewed: false },
    acceptedRetry: { pending: false, error: null },
  });
}

/** A Retry from the terminal step replaces the accepted outcome with the new 202. */
export function replaceAcceptedGeneration(generationId: string, body: PostVtoGenerationsBody): void {
  publish({
    ...state,
    draft: state.draft === null ? null : { ...state.draft, starting: false, startError: null },
    accepted: { generationId, body, viewed: false },
    acceptedRetry: { pending: false, error: null },
  });
}

/**
 * A Retry from the hub's View current result is outcome work, not room work:
 * it owns its own single-flight latch and error and never touches a draft.
 */
export function beginAcceptedGenerationRetry(expectedGenerationId: string): boolean {
  if (state.accepted?.generationId !== expectedGenerationId || state.acceptedRetry.pending) {
    return false;
  }
  publish({ ...state, acceptedRetry: { pending: true, error: null } });
  return true;
}

export function finishAcceptedGenerationRetry(
  expectedGenerationId: string,
  generationId: string,
  body: PostVtoGenerationsBody,
): boolean {
  if (state.accepted?.generationId !== expectedGenerationId) return false;
  publish({
    ...state,
    accepted: { generationId, body, viewed: false },
    acceptedRetry: { pending: false, error: null },
  });
  return true;
}

export function failAcceptedGenerationRetry(
  expectedGenerationId: string,
  errorMessage: string,
): boolean {
  if (state.accepted?.generationId !== expectedGenerationId) return false;
  publish({ ...state, acceptedRetry: { pending: false, error: errorMessage } });
  return true;
}

export function markAcceptedViewed(): void {
  if (state.accepted === null || state.accepted.viewed) return;
  publish({ ...state, accepted: { ...state.accepted, viewed: true } });
}

/** Identity/session boundary or test teardown: nothing survives. */
export function resetFittingRoomSession(): void {
  publish(initialState());
}

export function resetFittingRoomSessionForTests(): void {
  state = initialState();
  listeners.clear();
  draftEpochSequence = 0;
  selectionRevision = 0;
}
