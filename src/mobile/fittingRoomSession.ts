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
  /** The just-confirmed phone upload remains chosen while a gallery read omits it. */
  confirmedBasePhotoId: string | null;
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

export type PhoneGenerationKind = 'compose' | 'retry';

/**
 * The controller's active generation attempt, shared by Compose, the terminal
 * Retry and hub History Retry. There is exactly one `submitting` attempt (the
 * single-flight latch). Ambiguous failures move their original key/body into
 * the per-scope unresolved map so no later scope can overwrite them.
 */
export interface PhoneGenerationAttempt {
  idempotencyKey: string;
  body: PostVtoGenerationsBody;
  phase: 'submitting' | 'unresolved';
  kind: PhoneGenerationKind;
  /** `compose:<draftEpoch>` or `retry:<acceptedGenerationId>`. */
  scopeKey: string;
  draftEpoch: number | null;
  retriedGenerationId: string | null;
  errorMessage: string | null;
}

export interface FittingRoomSessionState {
  selectedRoomId: string | null;
  draft: FittingRoomWizardDraft | null;
  accepted: AcceptedGeneration | null;
  acceptedRetry: AcceptedGenerationRetryState;
  /** The one active (`submitting`) attempt; null when no POST is in flight. */
  generationAttempt: PhoneGenerationAttempt | null;
  /** Ambiguous attempts kept per scope until that same scope resolves them. */
  unresolvedGenerationAttempts: Record<string, PhoneGenerationAttempt>;
}

function initialDraft(roomId: string | null): FittingRoomWizardDraft {
  return {
    epoch: nextDraftEpoch(),
    roomId,
    tickedIds: [],
    chosenBasePhotoId: null,
    confirmedBasePhotoId: null,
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
let sessionEpoch = 0;
let reuseClaimSequence = 0;
let reuseClaim: number | null = null;

function nextDraftEpoch(): number {
  draftEpochSequence += 1;
  return draftEpochSequence;
}

/** Indicates room selection / draft reset changes without counting draft edits. */
export function getFittingRoomSessionRevision(): number {
  return selectionRevision;
}

/** Increments only at the identity/session boundary and in test teardown. */
export function getFittingRoomSessionEpoch(): number {
  return sessionEpoch;
}

/** Synchronous claim for the hub's History Reuse flow; one in flight at a time. */
export function claimPhoneHistoryReuse(): number | null {
  if (reuseClaim !== null) return null;
  reuseClaimSequence += 1;
  reuseClaim = reuseClaimSequence;
  return reuseClaim;
}

export function isPhoneHistoryReuseClaimActive(claim: number): boolean {
  return reuseClaim === claim;
}

export function releasePhoneHistoryReuse(claim: number): void {
  if (reuseClaim === claim) reuseClaim = null;
}

function initialState(): FittingRoomSessionState {
  return {
    selectedRoomId: null,
    draft: null,
    accepted: null,
    acceptedRetry: { pending: false, error: null },
    generationAttempt: null,
    unresolvedGenerationAttempts: {},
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

/** One shared single-flight latch across ordinary start and both Retry paths. */
export function isPhoneGenerationInFlight(session: FittingRoomSessionState = state): boolean {
  return session.generationAttempt?.phase === 'submitting';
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

export interface BeginPhoneGenerationInput {
  kind: PhoneGenerationKind;
  body: PostVtoGenerationsBody;
  draftEpoch: number | null;
  retriedGenerationId: string | null;
  scopeKey: string;
}

export function beginPhoneGenerationAttempt(input: BeginPhoneGenerationInput): PhoneGenerationAttempt | null {
  if (state.generationAttempt?.phase === 'submitting') return null;
  const reuse = state.unresolvedGenerationAttempts[input.scopeKey] ?? null;
  const unresolvedAfterStart = { ...state.unresolvedGenerationAttempts };
  delete unresolvedAfterStart[input.scopeKey];
  const attempt: PhoneGenerationAttempt = reuse === null
    ? {
      idempotencyKey: crypto.randomUUID(),
      body: input.body,
      phase: 'submitting',
      kind: input.kind,
      scopeKey: input.scopeKey,
      draftEpoch: input.draftEpoch,
      retriedGenerationId: input.retriedGenerationId,
      errorMessage: null,
    }
    : {
      ...reuse,
      phase: 'submitting',
      kind: input.kind,
      draftEpoch: input.draftEpoch,
      retriedGenerationId: input.retriedGenerationId,
      errorMessage: null,
    };
  const draft = state.draft;
  const draftBound = draft !== null && input.draftEpoch !== null && draft.epoch === input.draftEpoch;
  publish({
    ...state,
    draft: draftBound
      ? { ...draft, starting: true, startError: null }
      : draft,
    acceptedRetry: input.draftEpoch === null
      ? { pending: true, error: null }
      : { pending: false, error: null },
    generationAttempt: attempt,
    unresolvedGenerationAttempts: unresolvedAfterStart,
  });
  return attempt;
}

export function finishPhoneGenerationAttempt(
  idempotencyKey: string,
  generationId: string,
): boolean {
  const attempt = state.generationAttempt;
  if (attempt === null || attempt.phase !== 'submitting' || attempt.idempotencyKey !== idempotencyKey) {
    return false;
  }
  const draft = state.draft;
  const draftBound = draft !== null && attempt.draftEpoch !== null && draft.epoch === attempt.draftEpoch;
  publish({
    ...state,
    draft: draftBound
      ? attempt.kind === 'compose'
        ? { ...draft, step: 5, starting: false, startError: null, notice: null }
        : { ...draft, starting: false, startError: null }
      : draft,
    accepted: { generationId, body: attempt.body, viewed: false },
    acceptedRetry: { pending: false, error: null },
    generationAttempt: null,
    unresolvedGenerationAttempts: (() => {
      if (state.unresolvedGenerationAttempts[attempt.scopeKey] === undefined) {
        return state.unresolvedGenerationAttempts;
      }
      const next = { ...state.unresolvedGenerationAttempts };
      delete next[attempt.scopeKey];
      return next;
    })(),
  });
  return true;
}

export function failPhoneGenerationAttempt(
  idempotencyKey: string,
  failure: { definitive: boolean; errorMessage: string },
): boolean {
  const attempt = state.generationAttempt;
  if (attempt === null || attempt.phase !== 'submitting' || attempt.idempotencyKey !== idempotencyKey) {
    return false;
  }
  const draft = state.draft;
  const draftBound = draft !== null && attempt.draftEpoch !== null && draft.epoch === attempt.draftEpoch;
  const unresolvedAttempt: PhoneGenerationAttempt = {
    ...attempt,
    phase: 'unresolved',
    errorMessage: failure.errorMessage,
  };
  const unresolvedGenerationAttempts: Record<string, PhoneGenerationAttempt> = failure.definitive
    ? (() => {
      if (state.unresolvedGenerationAttempts[attempt.scopeKey] === undefined) {
        return state.unresolvedGenerationAttempts;
      }
      const next = { ...state.unresolvedGenerationAttempts };
      delete next[attempt.scopeKey];
      return next;
    })()
    : {
      ...state.unresolvedGenerationAttempts,
      [attempt.scopeKey]: unresolvedAttempt,
    };
  publish({
    ...state,
    draft: draftBound
      ? { ...draft, starting: false, startError: failure.errorMessage }
      : draft,
    acceptedRetry: attempt.draftEpoch === null
      ? { pending: false, error: failure.errorMessage }
      : { pending: false, error: null },
    generationAttempt: null,
    unresolvedGenerationAttempts,
  });
  return true;
}

export function markAcceptedViewed(): void {
  if (state.accepted === null || state.accepted.viewed) return;
  publish({ ...state, accepted: { ...state.accepted, viewed: true } });
}

/** Identity/session boundary or test teardown: nothing survives. */
export function resetFittingRoomSession(): void {
  sessionEpoch += 1;
  reuseClaim = null;
  publish(initialState());
}

export function resetFittingRoomSessionForTests(): void {
  sessionEpoch += 1;
  reuseClaimSequence = 0;
  reuseClaim = null;
  state = initialState();
  listeners.clear();
  draftEpochSequence = 0;
  selectionRevision = 0;
}
