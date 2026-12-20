import { useSyncExternalStore } from 'react';

import type { PostVtoGenerationsBody } from '../api/model/postVtoGenerationsBody';

export type WizardStepNumber = 1 | 2 | 3 | 4 | 5;

/**
 * The room-bound wizard draft. Resetting it (room change/create/delete) returns
 * it to Step 1 with no ticks, the default base photo, no prompt and try-on on.
 */
export interface FittingRoomWizardDraft {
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

export interface FittingRoomSessionState {
  selectedRoomId: string | null;
  draft: FittingRoomWizardDraft | null;
  accepted: AcceptedGeneration | null;
}

function initialDraft(roomId: string | null): FittingRoomWizardDraft {
  return {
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
  };
}

function initialState(): FittingRoomSessionState {
  return { selectedRoomId: null, draft: null, accepted: null };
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
    publish({ ...state, draft: initialDraft(roomId), selectedRoomId: roomId ?? state.selectedRoomId });
    return 1;
  }
  if (state.draft.roomId !== roomId && roomId !== null) {
    publish({ ...state, draft: { ...initialDraft(roomId) }, selectedRoomId: roomId });
    return 1;
  }
  return state.draft.step;
}

export function setSelectedRoom(roomId: string | null): void {
  publish({ ...state, selectedRoomId: roomId });
}

/** Room switch/create/delete resets only the room-bound draft. */
export function resetDraftForRoom(roomId: string | null): void {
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
  });
}

/** A Retry from the terminal step replaces the accepted outcome with the new 202. */
export function replaceAcceptedGeneration(generationId: string, body: PostVtoGenerationsBody): void {
  publish({
    ...state,
    draft: state.draft === null ? null : { ...state.draft, starting: false, startError: null },
    accepted: { generationId, body, viewed: false },
  });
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
}
