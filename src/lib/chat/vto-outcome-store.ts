// #559 §6.1 read-time VTO outcome projection.
//
// The Agent owns the immutable card decision state; the Service owns the VTO
// outcome. This module is a memory-only, shared projector keyed by generation
// id: one read/timer per effect across every mounted card. It never persists,
// never logs a signed URL, and never calls a mutating endpoint. The shared
// generated client adds the current in-memory bearer and Client version.

import { getVtoGenerationsGenerationId } from '../../api/endpoints/vto/vto';
import { decideStatusVersion } from '../status-arbitration';

export const VTO_OUTCOME_POLL_MS = 10_000;
export const VTO_OUTCOME_TIMEOUT_MS = 15_000;

export type VtoOutcomePhase =
  | 'loading'
  | 'pending'
  | 'processing'
  | 'complete'
  | 'failed'
  | 'unavailable'
  | 'not_found';

export interface VtoOutcomeSnapshot {
  readonly effectId: string;
  readonly phase: VtoOutcomePhase;
  /** Highest Service state_version accepted for this effect; 0 before the first response. */
  readonly stateVersion: number;
  /** Stable Service image record id; memory-only, never persisted. */
  readonly imageId: string | null;
  /** Fresh signed URL; memory-only, never persisted or logged. */
  readonly imageUrl: string | null;
}

type KnownVtoStatus = 'Pending' | 'Processing' | 'Complete' | 'Failed';

interface VtoRead {
  readonly stateVersion: number;
  readonly status: KnownVtoStatus | null;
  readonly imageId: string | null;
  readonly imageUrl: string | null;
}

interface InFlight {
  readonly controller: AbortController;
  readonly requestId: number;
  promise: Promise<void>;
}

interface Entry {
  readonly effectId: string;
  snapshot: VtoOutcomeSnapshot;
  readonly listeners: Set<() => void>;
  inFlight: InFlight | null;
  timer: ReturnType<typeof setTimeout> | null;
  stateVersion: number;
  /** Last known Service status accepted at `stateVersion`; transport errors do not clear it. */
  lastStatus: KnownVtoStatus | null;
}

const entries = new Map<string, Entry>();
let nextRequestId = 0;
let globalListenersAttached = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function isTerminal(phase: VtoOutcomePhase): boolean {
  return phase === 'complete' || phase === 'failed' || phase === 'not_found';
}

function documentIsVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function initialSnapshot(effectId: string): VtoOutcomeSnapshot {
  return { effectId, phase: 'loading', stateVersion: 0, imageId: null, imageUrl: null };
}

function getOrCreateEntry(effectId: string): Entry {
  let entry = entries.get(effectId);
  if (entry === undefined) {
    entry = {
      effectId,
      snapshot: initialSnapshot(effectId),
      listeners: new Set(),
      inFlight: null,
      timer: null,
      stateVersion: 0,
      lastStatus: null,
    };
    entries.set(effectId, entry);
  }
  return entry;
}

function publish(entry: Entry, next: VtoOutcomeSnapshot): void {
  const previous = entry.snapshot;
  if (previous.phase === next.phase
    && previous.stateVersion === next.stateVersion
    && previous.imageId === next.imageId
    && previous.imageUrl === next.imageUrl) return;
  entry.snapshot = next;
  for (const listener of [...entry.listeners]) listener();
}

function selectImageUrl(raw: Record<string, unknown>): string | null {
  const urls = raw.urls;
  if (isRecord(urls)) {
    const display = nonEmptyString(urls.display);
    if (display !== null) return display;
    const original = nonEmptyString(urls.original);
    if (original !== null) return original;
  }
  // `url` is the Service's signed download URL and the documented fallback
  // when no display/original rendition is present in this response.
  return nonEmptyString(raw.url);
}

function parseRead(raw: unknown): VtoRead | null {
  if (!isRecord(raw)) return null;
  const version = raw.state_version;
  if (typeof version !== 'number' || !Number.isFinite(version) || version < 0) return null;
  const status = raw.status;
  if (status !== 'Pending' && status !== 'Processing' && status !== 'Complete' && status !== 'Failed') {
    return { stateVersion: version, status: null, imageId: null, imageUrl: null };
  }
  if (status === 'Complete') {
    return {
      stateVersion: version,
      status,
      imageId: nonEmptyString(raw.imageId),
      imageUrl: selectImageUrl(raw),
    };
  }
  // The Service error_message may contain provider detail: it is deliberately
  // dropped here and never rendered. Failure copy is a static safe sentence.
  return { stateVersion: version, status, imageId: null, imageUrl: null };
}

function acceptRead(entry: Entry, raw: unknown): void {
  const read = parseRead(raw);
  if (read === null) {
    acceptTransient(entry);
    return;
  }
  // The shared status-arbitration rule: a newer version is authoritative, an
  // older one is ignored, and an equal version never changes status fields.
  // At equal version only a Complete outcome's image identity and fresh signed
  // URL may refresh (the Service can re-sign without bumping state_version).
  const heldVersion = entry.stateVersion === 0 && entry.lastStatus === null ? null : entry.stateVersion;
  const decision = decideStatusVersion(read.stateVersion, heldVersion);
  if (decision === 'older') return;
  if (read.status === null) {
    if (decision === 'newer') entry.stateVersion = read.stateVersion;
    publish(entry, {
      effectId: entry.effectId,
      phase: 'unavailable',
      stateVersion: entry.stateVersion,
      imageId: null,
      imageUrl: null,
    });
    return;
  }
  if (decision === 'equal' && entry.lastStatus !== null && entry.lastStatus !== read.status) {
    // Equal-version Pending/Processing/Failed must not replace Complete (nor
    // Complete replace Failed); the status fields and their image stay held.
    return;
  }
  if (decision === 'newer' || entry.lastStatus === null) entry.stateVersion = read.stateVersion;
  entry.lastStatus = read.status;
  if (read.status === 'Pending' || read.status === 'Processing') {
    publish(entry, {
      effectId: entry.effectId,
      phase: read.status === 'Pending' ? 'pending' : 'processing',
      stateVersion: entry.stateVersion,
      imageId: null,
      imageUrl: null,
    });
    return;
  }
  if (read.status === 'Failed') {
    publish(entry, {
      effectId: entry.effectId,
      phase: 'failed',
      stateVersion: entry.stateVersion,
      imageId: null,
      imageUrl: null,
    });
    return;
  }
  // Complete is the only status whose equal-version read may replace the image
  // identity and signed URL; Pending/Processing/Failed have no image data.
  publish(entry, {
    effectId: entry.effectId,
    phase: 'complete',
    stateVersion: entry.stateVersion,
    imageId: read.imageId,
    imageUrl: read.imageUrl,
  });
}

function acceptTransient(entry: Entry): void {
  // A transient refresh failure does not erase a terminal outcome the Service
  // already returned. Nonterminal reads become temporary-unavailable until a
  // later successful read restores the current state.
  if (isTerminal(entry.snapshot.phase)) return;
  publish(entry, {
    effectId: entry.effectId,
    phase: 'unavailable',
    stateVersion: entry.stateVersion,
    imageId: null,
    imageUrl: null,
  });
}

function acceptNotFound(entry: Entry): void {
  publish(entry, {
    effectId: entry.effectId,
    phase: 'not_found',
    stateVersion: entry.stateVersion,
    imageId: null,
    imageUrl: null,
  });
}

function errorStatus(error: unknown): number | null {
  if (!isRecord(error)) return null;
  const response = error.response;
  if (!isRecord(response)) return null;
  return typeof response.status === 'number' ? response.status : null;
}

function clearTimer(entry: Entry): void {
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
}

function schedule(entry: Entry): void {
  clearTimer(entry);
  if (entries.get(entry.effectId) !== entry) return;
  if (entry.listeners.size === 0 || entry.inFlight !== null) return;
  if (!documentIsVisible() || isTerminal(entry.snapshot.phase)) return;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    if (entries.get(entry.effectId) === entry && documentIsVisible()) void refreshEntry(entry);
  }, VTO_OUTCOME_POLL_MS);
}

function refreshEntry(entry: Entry): Promise<void> {
  if (entry.inFlight !== null) return entry.inFlight.promise;
  if (entries.get(entry.effectId) !== entry) return Promise.resolve();
  clearTimer(entry);
  const controller = new AbortController();
  let timedOut = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const requestId = ++nextRequestId;
  const inFlight: InFlight = { controller, requestId, promise: Promise.resolve() };
  entry.inFlight = inFlight;

  inFlight.promise = (async () => {
    try {
      const request = getVtoGenerationsGenerationId(entry.effectId, undefined, controller.signal);
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          timedOut = true;
          controller.abort();
          reject(new Error('VTO outcome read timed out'));
        }, VTO_OUTCOME_TIMEOUT_MS);
      });
      const response = await Promise.race([request, timeoutPromise]);
      if (entries.get(entry.effectId) !== entry || entry.inFlight !== inFlight) return;
      acceptRead(entry, response);
    } catch (error) {
      if (entries.get(entry.effectId) !== entry || entry.inFlight !== inFlight) return;
      if (!timedOut && errorStatus(error) === 404) acceptNotFound(entry);
      else acceptTransient(entry);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
      if (entry.inFlight === inFlight) {
        entry.inFlight = null;
        schedule(entry);
      }
    }
  })();
  return inFlight.promise;
}

function refreshAllVisible(): void {
  if (!documentIsVisible()) return;
  for (const entry of [...entries.values()]) void refreshEntry(entry);
}

function stopAllTimers(): void {
  for (const entry of entries.values()) clearTimer(entry);
}

function onVisibilityChange(): void {
  if (documentIsVisible()) refreshAllVisible();
  else stopAllTimers();
}

function attachGlobalListeners(): void {
  if (globalListenersAttached || typeof window === 'undefined' || typeof document === 'undefined') return;
  window.addEventListener('focus', refreshAllVisible);
  window.addEventListener('online', refreshAllVisible);
  document.addEventListener('visibilitychange', onVisibilityChange);
  globalListenersAttached = true;
}

function detachGlobalListeners(): void {
  if (!globalListenersAttached || typeof window === 'undefined' || typeof document === 'undefined') return;
  window.removeEventListener('focus', refreshAllVisible);
  window.removeEventListener('online', refreshAllVisible);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  globalListenersAttached = false;
}

function disposeEntry(entry: Entry): void {
  clearTimer(entry);
  const inFlight = entry.inFlight;
  entry.inFlight = null;
  if (inFlight !== null) inFlight.controller.abort();
  entry.listeners.clear();
  entries.delete(entry.effectId);
  if (entries.size === 0) detachGlobalListeners();
}

/** Stable, cached snapshot for useSyncExternalStore. */
export function getVtoOutcomeSnapshot(effectId: string): VtoOutcomeSnapshot {
  return getOrCreateEntry(effectId).snapshot;
}

/**
 * Subscribe a card to one effect's shared outcome. The first subscriber starts
 * a read on mount; the last unsubscribe aborts an in-flight read, clears the
 * timer and forgets the memory-only snapshot.
 */
export function subscribeVtoOutcome(effectId: string, listener: () => void): () => void {
  const entry = getOrCreateEntry(effectId);
  entry.listeners.add(listener);
  attachGlobalListeners();
  if (entry.listeners.size === 1) {
    // Defer the mount read by one microtask so React StrictMode's
    // setup → cleanup → setup cycle leaves one live entry and one read.
    queueMicrotask(() => {
      if (entries.get(effectId) === entry && entry.listeners.size > 0 && entry.inFlight === null) {
        void refreshEntry(entry);
      }
    });
  }
  return () => {
    if (!entry.listeners.delete(listener)) return;
    if (entry.listeners.size === 0 && entries.get(effectId) === entry) disposeEntry(entry);
  };
}

/** Explicit read trigger (also used by a check-again control); dedupes in-flight reads. */
export function refreshVtoOutcome(effectId: string): Promise<void> {
  const entry = entries.get(effectId);
  return entry === undefined ? Promise.resolve() : refreshEntry(entry);
}

/** Test-only lifecycle reset. Never called by application code. */
export function resetVtoOutcomeStoreForTests(): void {
  for (const entry of [...entries.values()]) {
    clearTimer(entry);
    const inFlight = entry.inFlight;
    entry.inFlight = null;
    if (inFlight !== null) inFlight.controller.abort();
    entry.listeners.clear();
  }
  entries.clear();
  detachGlobalListeners();
}
