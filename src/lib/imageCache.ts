/**
 * The image cache behaviour: one implementation shared by the web build, the
 * desktop shell and the Android app.
 *
 * Everything the cache decides lives here - the key it is asked about, the
 * hit/miss answer, the single in-flight download per key, the ledger, the byte
 * budget, least-recently-used eviction, delete cleanup and the failure policy.
 * The platform supplies only a byte store (see `imageCacheStore.ts`), so there
 * is one policy rather than one per surface (ADR-0003 §1).
 *
 * Load-bearing bounds, all from ADR-0003 §4:
 * - the budget defaults to 128 MiB on the native builds and 64 MiB in the
 *   browser, is clamped to 32-512 MiB natively and 32-128 MiB in the browser,
 *   and is configurable at runtime through `configureImageCache`;
 * - admission reserves at the write - evict unpinned entries in ascending
 *   access order until `used + entrySize <= cap`, then write;
 * - the post-write sweep drains to 90 % of the cap and never selects the entry
 *   it has just written;
 * - a single entry larger than half the cap is painted from the network and
 *   counted in `refusedTooLarge`;
 * - the ledger is flushed at most every two seconds, after 32 accumulated
 *   touches, or when the surface is hidden - a bound on lost recency, not a
 *   durability guarantee;
 * - a download is abandoned after 20 seconds with no bytes received
 *   (`reason=stalled`), and there is no total deadline.
 */

import { imageCacheStore } from './imageCacheStore';
import type { ImageCacheStore } from './imageCacheStore';

/** One mebibyte in bytes; every bound in the record is stated in MiB. */
const MIB = 1024 * 1024;

/** The budget bounds of each platform, from the record. */
export const NATIVE_CAP_BYTES = { default: 128 * MIB, min: 32 * MIB, max: 512 * MIB } as const;
export const WEB_CAP_BYTES = { default: 64 * MIB, min: 32 * MIB, max: 128 * MIB } as const;

/** `localStorage` keys this module owns. */
const CAP_STORAGE_KEY = 'anywear.imageCache.capBytes';
const LEDGER_STORAGE_KEY = 'anywear.imageCache.ledger.v1';

/** The ledger document version; any other value is discarded and rebuilt. */
const LEDGER_VERSION = 1;

/** Ledger flush bounds: at most every two seconds or after 32 touches. */
const FLUSH_INTERVAL_MS = 2000;
const FLUSH_TOUCHES = 32;

/** A download with no bytes for this long is abandoned with `reason=stalled`. */
const IDLE_TIMEOUT_MS = 20_000;

/** The post-write sweep drains to this fraction of the cap. */
const LOW_WATER_RATIO = 0.9;

/** The closed variant set a base key expands into; never a prefix match. */
const VARIANT_SUFFIXES = ['', '-thumb', '-display'] as const;

/** Every outcome `resolveImage` reports, and the counter each one moves. */
export type ImageCacheOutcome = 'cache' | 'network' | 'fallback';

/** Why a resolve fell back to the network URL instead of a cached one. */
export type ImageCacheFallbackReason =
  | 'store-unavailable'
  | 'write-failed'
  | 'refused-too-large'
  | 'no-room'
  | 'stalled'
  | 'fetch-failed'
  | 'forgotten';

/** What one `resolveImage` call produced. */
export interface ResolvedImage {
  /** The URL to paint: a local one on a hit or a stored download, else `src`. */
  url: string;
  outcome: ImageCacheOutcome;
  /** Why the resolve painted `src` instead of a cached URL, when it did. */
  reason?: ImageCacheFallbackReason;
  /** Releases this component's lease on the entry; safe to call once. */
  release: () => void;
}

/** The read-out the Settings page renders. */
export interface ImageCacheStats {
  hits: number;
  misses: number;
  fallbacks: number;
  refusedTooLarge: number;
  entries: number;
  usedBytes: number;
  capBytes: number;
  minCapBytes: number;
  maxCapBytes: number;
  /** True on a store whose bytes and counters survive a page reload. */
  persistent: boolean;
}

/** One ledger record: the file behind a key, its size, its recency and its lease. */
interface CacheEntry {
  fileName: string;
  bytes: number;
  seq: number;
  /** How many mounted components are painting this entry; 0 is evictable. */
  leases: number;
}

/** The persisted shape of one ledger record. */
interface PersistedEntry {
  fileName: string;
  bytes: number;
  seq: number;
  leased: boolean;
}

/** The whole persisted sidecar: entries, counters and the fenced deletes. */
interface LedgerDocument {
  version: number;
  entries: Record<string, CacheEntry>;
  counters: OutcomeCounters;
  pendingForgets: string[];
}

interface OutcomeCounters {
  hits: number;
  misses: number;
  fallbacks: number;
  refusedTooLarge: number;
}

interface PersistedLedgerDocument {
  version?: unknown;
  entries?: unknown;
  counters?: unknown;
  pendingForgets?: unknown;
}

/* ------------------------------------------------------------------ state -- */

let ledger: LedgerDocument | null = null;
let ready: Promise<void> | null = null;
let persistent = false;
let storeUnavailable = false;
let lifecycleInstalled = false;
let nextSeq = 1;
let lastFlushAt = Date.now();
let touchesSinceFlush = 0;

/** The URL each entry was last painted from, for the synchronous first frame. */
const paintables = new Map<string, string>();
/** One in-flight download per cache key. */
const inFlight = new Map<string, Promise<string | null>>();
/**
 * Keys a forget fenced while a download was racing it. The writer checks this
 * before the store write and again after it, and the settle clears it.
 */
const racingFences = new Set<string>();
/**
 * Base keys of deletes whose outcome is unknown. They stay fenced until a
 * successful server read reconciles them; they are persisted so the cleanup is
 * retried on the next start.
 */
const pendingForgets = new Set<string>();

/* --------------------------------------------------------------- helpers -- */

/**
 * The cache file's extension follows the bytes the resolved URL names.
 *
 * The Service signs each derivative from its own WebP object key, so a
 * `thumb` or `display` URL's path ends in `.webp`; an original keeps the
 * extension its key already has. The cache key - not the extension - is what
 * separates the compiled renditions from one another and from the original,
 * and a path with no extension keeps the cache file name the component has
 * always written.
 */
export function cacheFileExtension(src: string): string {
  let path: string;
  try {
    path = new URL(src).pathname;
  } catch {
    // A relative value is still a path; strip any query or fragment it carries.
    path = src.split(/[?#]/, 1)[0];
  }
  const extension = /\.([a-z0-9]+)$/i.exec(path);
  return extension ? extension[1].toLowerCase() : 'jpg';
}

/** The base key behind a variant: the key with one rendition suffix removed. */
function baseKeyOf(cacheKey: string): string {
  for (const suffix of VARIANT_SUFFIXES) {
    if (suffix && cacheKey.endsWith(suffix)) return cacheKey.slice(0, -suffix.length);
  }
  return cacheKey;
}

/** The closed variant set of one base key: itself, `-thumb` and `-display`. */
function variantsOf(baseKey: string): string[] {
  return VARIANT_SUFFIXES.map((suffix) => `${baseKey}${suffix}`);
}

/** Whether a key is fenced: a racing forget, or a delete with no known outcome. */
function isFenced(cacheKey: string): boolean {
  return racingFences.has(cacheKey) || pendingForgets.has(baseKeyOf(cacheKey));
}

/** The entries of the current ledger document. */
function entries(): Record<string, CacheEntry> {
  if (ledger === null) ledger = emptyLedger();
  return ledger.entries;
}

function emptyLedger(): LedgerDocument {
  return {
    version: LEDGER_VERSION,
    entries: {},
    counters: { hits: 0, misses: 0, fallbacks: 0, refusedTooLarge: 0 },
    pendingForgets: [],
  };
}

function usedBytes(): number {
  let total = 0;
  for (const entry of Object.values(entries())) total += entry.bytes;
  return total;
}

function counter(): OutcomeCounters {
  if (ledger === null) ledger = emptyLedger();
  return ledger.counters;
}

/** The platform's budget bounds. */
function capBounds(): { default: number; min: number; max: number } {
  return persistent
    ? { default: NATIVE_CAP_BYTES.default, min: NATIVE_CAP_BYTES.min, max: NATIVE_CAP_BYTES.max }
    : { default: WEB_CAP_BYTES.default, min: WEB_CAP_BYTES.min, max: WEB_CAP_BYTES.max };
}

/** Clamps any requested cap into the platform's range, rounding to whole bytes. */
export function clampImageCacheCap(capBytes: number, isPersistent: boolean = persistent): number {
  const bounds = isPersistent ? NATIVE_CAP_BYTES : WEB_CAP_BYTES;
  if (!Number.isFinite(capBytes)) return bounds.default;
  return Math.min(bounds.max, Math.max(bounds.min, Math.floor(capBytes)));
}

/** The stored cap, clamped on every read so an out-of-range value converges. */
function capBytes(): number {
  const bounds = capBounds();
  const requested = pendingCap ?? readStoredNumber();
  if (requested === null) return bounds.default;
  return clampImageCacheCap(requested, persistent);
}

function readStoredNumber(): number | null {
  const storage = webStorage();
  if (storage === null) return null;
  try {
    const raw = storage.getItem(CAP_STORAGE_KEY);
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

function webStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** One `info` line per outcome: the key, the outcome, the store, never a URL. */
function logOutcome(outcome: ImageCacheOutcome | 'refused-too-large', cacheKey: string, reason?: string): void {
  const source = persistent ? 'native-fs' : 'web-memory';
  const tail = reason ? ` reason=${reason}` : '';
  console.info(`[image-cache] outcome=${outcome} key=${cacheKey} source=${source}${tail}`);
}

/* --------------------------------------------------------------- ledger -- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCounters(value: unknown): OutcomeCounters {
  if (!isRecord(value)) return { hits: 0, misses: 0, fallbacks: 0, refusedTooLarge: 0 };
  const read = (name: keyof OutcomeCounters): number => {
    const field = value[name];
    return typeof field === 'number' && Number.isFinite(field) && field >= 0 ? field : 0;
  };
  return {
    hits: read('hits'),
    misses: read('misses'),
    fallbacks: read('fallbacks'),
    refusedTooLarge: read('refusedTooLarge'),
  };
}

/** The entries of a persisted document, or null when the shape is not v1. */
function readPersistedEntries(value: unknown): Record<string, CacheEntry> | null {
  if (!isRecord(value)) return null;
  const result: Record<string, CacheEntry> = {};
  for (const [cacheKey, raw] of Object.entries(value)) {
    if (!isRecord(raw)) return null;
    const fileName = raw.fileName;
    const bytes = raw.bytes;
    const seq = raw.seq;
    if (typeof fileName !== 'string' || fileName.length === 0) return null;
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null;
    if (typeof seq !== 'number' || !Number.isFinite(seq)) return null;
    result[cacheKey] = { fileName, bytes, seq, leases: 0 };
  }
  return result;
}

function readPersistedDocument(raw: string): PersistedLedgerDocument | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? (parsed as PersistedLedgerDocument) : null;
  } catch {
    return null;
  }
}

/** The persisted body of the current ledger. */
function serializeLedger(): string {
  const persistedEntries: Record<string, PersistedEntry> = {};
  for (const [cacheKey, entry] of Object.entries(entries())) {
    persistedEntries[cacheKey] = {
      fileName: entry.fileName,
      bytes: entry.bytes,
      seq: entry.seq,
      leased: entry.leases > 0,
    };
  }
  const document = {
    version: LEDGER_VERSION,
    entries: persistedEntries,
    counters: counter(),
    pendingForgets: [...pendingForgets].sort(),
  };
  return JSON.stringify(document);
}

/** Writes the ledger now. A store that does not persist keeps it in memory. */
function writeLedger(): void {
  lastFlushAt = Date.now();
  touchesSinceFlush = 0;
  if (!persistent) return;
  const storage = webStorage();
  if (storage === null) return;
  try {
    storage.setItem(LEDGER_STORAGE_KEY, serializeLedger());
  } catch {
    // Quota or a disabled storage area: the cache keeps working from memory.
  }
}

/** A recency update: it flushes only when a bound is reached. */
function noteTouch(): void {
  touchesSinceFlush += 1;
  if (touchesSinceFlush >= FLUSH_TOUCHES || Date.now() - lastFlushAt >= FLUSH_INTERVAL_MS) {
    writeLedger();
  }
}

/* ---------------------------------------------------------------- ready --- */

function ensureReady(): Promise<void> {
  if (ready === null) ready = initialize();
  return ready;
}

/** Resolves once the ledger has loaded (or been rebuilt) and the store is known. */
export function imageCacheReady(): Promise<void> {
  return ensureReady();
}

async function initialize(): Promise<void> {
  const store = imageCacheStore();
  persistent = store.persistent;
  ledger = emptyLedger();
  installLifecycleHooks();

  if (!persistent) {
    // The browser keeps nothing across a page session: no ledger is adopted and
    // nothing is persisted (ADR-0003 §3).
    return;
  }

  const storage = webStorage();
  let adopted = false;
  if (storage !== null) {
    try {
      const raw = storage.getItem(LEDGER_STORAGE_KEY);
      if (raw !== null) {
        const document = readPersistedDocument(raw);
        if (document && document.version === LEDGER_VERSION) {
          const persistedEntries = readPersistedEntries(document.entries);
          if (persistedEntries !== null) {
            ledger.entries = persistedEntries;
            ledger.counters = readCounters(document.counters);
            ledger.pendingForgets = Array.isArray(document.pendingForgets)
              ? document.pendingForgets.filter((value): value is string => typeof value === 'string')
              : [];
            for (const baseKey of ledger.pendingForgets) pendingForgets.add(baseKey);
            adopted = true;
          }
        }
      }
    } catch {
      adopted = false;
    }
  }

  if (!adopted) await rebuildFromStore(store);

  nextSeq = 1;
  for (const entry of Object.values(entries())) {
    if (entry.seq >= nextSeq) nextSeq = entry.seq + 1;
  }

  // A delete whose outcome was unknown last session is retried on every start.
  await retryPendingForgets(store);
  writeLedger();
}
/**
 * Rebuilds the ledger from the store's listing after a lost or unusable
 * document. Each file becomes one entry whose access order is its modification
 * time; a second file for a key the rebuild already claimed is removed, because
 * the cache can name only one file per key.
 */
async function rebuildFromStore(store: ImageCacheStore): Promise<void> {
  let listing;
  try {
    listing = await store.list();
  } catch {
    storeUnavailable = true;
    return;
  }

  const ordered = [...listing].sort((left, right) =>
    left.modifiedAt - right.modifiedAt || (left.fileName < right.fileName ? -1 : left.fileName > right.fileName ? 1 : 0));

  let seq = 1;
  const claimed = new Map<string, string>();
  for (const file of ordered) {
    const cacheKey = cacheKeyOfFile(file.fileName);
    if (cacheKey === null || claimed.has(cacheKey)) {
      if (cacheKey !== null) await removeQuietly(store, file.fileName);
      continue;
    }
    if (pendingForgets.has(baseKeyOf(cacheKey))) {
      await removeQuietly(store, file.fileName);
      continue;
    }
    claimed.set(cacheKey, file.fileName);
    ledger!.entries[cacheKey] = { fileName: file.fileName, bytes: file.bytes, seq, leases: 0 };
    seq += 1;
  }
}

/** The cache key behind one file name: the file name without its extension. */
function cacheKeyOfFile(fileName: string): string | null {
  if (!fileName) return null;
  const at = fileName.lastIndexOf('.');
  const key = at > 0 ? fileName.slice(0, at) : fileName;
  return key.length > 0 ? key : null;
}

/** Removes one file, reporting whether the store performed the removal. */
async function removeQuietly(store: ImageCacheStore, fileName: string): Promise<boolean> {
  try {
    await store.remove(fileName);
    return true;
  } catch {
    storeUnavailable = true;
    return false;
  }
}

/* ------------------------------------------------------------ lifecycle -- */

/**
 * Retries the fenced deletes when the surface comes back to the foreground, and
 * flushes the ledger when it is hidden. Installed once, on first use.
 */
function installLifecycleHooks(): void {
  if (lifecycleInstalled || typeof document === 'undefined') return;
  lifecycleInstalled = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      writeLedger();
      return;
    }
    void retryPendingImageForgets();
  });
  if (typeof window !== 'undefined') {
    window.addEventListener('focus', () => {
      void retryPendingImageForgets();
    });
  }
}

/* ------------------------------------------------------------------ hit --- */

/**
 * The synchronous read of an entry this session already holds: it seeds the
 * component's first frame so a second entrance paints with no placeholder. It
 * changes nothing - no counter, no access order, no lease.
 */
export function peekImage(cacheKey: string): string | null {
  if (ledger === null || isFenced(cacheKey)) return null;
  if (!(cacheKey in entries())) return null;
  return paintables.get(cacheKey) ?? null;
}

/**
 * Leases an entry the component is painting, records the hit and returns the
 * release to call on unmount. Returns null when the session no longer holds the
 * entry, so the caller can resolve it instead.
 */
export function holdImage(cacheKey: string): (() => void) | null {
  if (ledger === null || isFenced(cacheKey)) return null;
  const entry = entries()[cacheKey];
  if (!entry || !paintables.has(cacheKey)) return null;
  entry.leases += 1;
  entry.seq = nextSeq++;
  const counters = counter();
  counters.hits += 1;
  noteTouch();
  return () => releaseLease(cacheKey);
}

function releaseLease(cacheKey: string): void {
  const entry = entries()[cacheKey];
  if (entry && entry.leases > 0) entry.leases -= 1;
}

function lease(cacheKey: string): () => void {
  const entry = entries()[cacheKey];
  if (!entry) return () => {};
  entry.leases += 1;
  return () => releaseLease(cacheKey);
}

/* -------------------------------------------------------------- resolve --- */

/**
 * The cache's one asynchronous entry point: a local URL on a hit, one download
 * per key on a miss, and `src` painted unchanged when the store cannot help.
 * Every call increments exactly one outcome counter and logs one `info` line.
 */
export async function resolveImage(src: string, cacheKey: string): Promise<ResolvedImage> {
  await ensureReady();

  if (!storeUnavailable && !isFenced(cacheKey)) {
    const cached = await readCached(cacheKey);
    if (cached !== null) {
      const counters = counter();
      counters.hits += 1;
      const release = lease(cacheKey);
      touchEntry(cacheKey);
      logOutcome('cache', cacheKey);
      return { url: cached, outcome: 'cache', release };
    }
  } else if (isFenced(cacheKey)) {
    // A fenced key is never reused: the bytes painted come from the network.
    const counters = counter();
    counters.misses += 1;
    counters.fallbacks += 1;
    logOutcome('fallback', cacheKey, 'forgotten');
    return { url: src, outcome: 'fallback', reason: 'forgotten', release: () => {} };
  }

  const counters = counter();
  counters.misses += 1;

  if (storeUnavailable) {
    counters.fallbacks += 1;
    logOutcome('fallback', cacheKey, 'store-unavailable');
    return { url: src, outcome: 'fallback', reason: 'store-unavailable', release: () => {} };
  }

  const stored = await download(cacheKey, src);
  if (stored === null) {
    counters.fallbacks += 1;
    return { url: src, outcome: 'fallback', reason: fallbackReasonOf(cacheKey), release: () => {} };
  }

  const release = lease(cacheKey);
  logOutcome('network', cacheKey);
  return { url: stored, outcome: 'network', release };
}

/** Why the last failed resolve for a key fell back; kept for the one report. */
const lastFallbackReason = new Map<string, ImageCacheFallbackReason>();

function fallbackReasonOf(cacheKey: string): ImageCacheFallbackReason {
  const reason = lastFallbackReason.get(cacheKey) ?? 'write-failed';
  lastFallbackReason.delete(cacheKey);
  return reason;
}

function touchEntry(cacheKey: string): void {
  const entry = entries()[cacheKey];
  if (!entry) return;
  entry.seq = nextSeq++;
  noteTouch();
}

async function readCached(cacheKey: string): Promise<string | null> {
  const store = imageCacheStore();
  try {
    const url = await store.read(cacheKey);
    if (url === null) {
      // The store is the truth for existence: a device wipe leaves the ledger
      // naming a file that is no longer there.
      if (cacheKey in entries()) {
        delete entries()[cacheKey];
        paintables.delete(cacheKey);
      }
      return null;
    }
    paintables.set(cacheKey, url);
    return url;
  } catch {
    storeUnavailable = true;
    return null;
  }
}

/** One download per key; every concurrent caller awaits the same promise. */
function download(cacheKey: string, src: string): Promise<string | null> {
  const running = inFlight.get(cacheKey);
  if (running) return running;
  const task = performDownload(cacheKey, src).finally(() => {
    inFlight.delete(cacheKey);
    racingFences.delete(cacheKey);
  });
  inFlight.set(cacheKey, task);
  return task;
}

async function performDownload(cacheKey: string, src: string): Promise<string | null> {
  const bytes = await fetchBytes(src, cacheKey);
  if (bytes === null) return null;

  const store = imageCacheStore();
  const cap = capBytes();

  if (bytes.byteLength > cap / 2) {
    counter().refusedTooLarge += 1;
    lastFallbackReason.set(cacheKey, 'refused-too-large');
    logOutcome('refused-too-large', cacheKey);
    return null;
  }

  if (isFenced(cacheKey)) {
    lastFallbackReason.set(cacheKey, 'forgotten');
    logOutcome('fallback', cacheKey, 'forgotten');
    return null;
  }

  if (!(await reserveFor(bytes.byteLength, cap))) {
    lastFallbackReason.set(cacheKey, 'no-room');
    logOutcome('fallback', cacheKey, 'no-room');
    return null;
  }

  const fileName = `${cacheKey}.${cacheFileExtension(src)}`;
  let url: string;
  try {
    url = await store.write(cacheKey, fileName, bytes);
  } catch {
    storeUnavailable = true;
    lastFallbackReason.set(cacheKey, 'write-failed');
    logOutcome('fallback', cacheKey, 'write-failed');
    return null;
  }

  entries()[cacheKey] = { fileName, bytes: bytes.byteLength, seq: nextSeq++, leases: 0 };
  paintables.set(cacheKey, url);

  // The tombstone can arrive while the write is in flight; the bytes that just
  // landed are removed rather than left for a deleted resource.
  if (isFenced(cacheKey)) {
    await removeEntry(cacheKey);
    lastFallbackReason.set(cacheKey, 'forgotten');
    logOutcome('fallback', cacheKey, 'forgotten');
    return null;
  }

  writeLedger();
  await sweepToLowWater(cap, cacheKey);
  return url;
}

/**
 * The bytes of one download, or null when it failed or stalled.
 *
 * Every managed download is issued with `cache: 'no-store'`, so the platform's
 * HTTP cache is not asked to keep a copy the application does not manage. The
 * watchdog resets on each chunk: 20 seconds with no bytes received abandons the
 * transfer with `reason=stalled`, and there is no total deadline.
 */
async function fetchBytes(src: string, cacheKey: string): Promise<Uint8Array | null> {
  const controller = typeof AbortController === 'undefined' ? null : new AbortController();
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      controller?.abort();
    }, IDLE_TIMEOUT_MS);
  };
  const disarm = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  try {
    arm();
    const response = await fetch(src, {
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!response.ok) {
      lastFallbackReason.set(cacheKey, 'fetch-failed');
      logOutcome('fallback', cacheKey, 'fetch-failed');
      return null;
    }

    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.byteLength;
          arm();
        }
      }
      disarm();
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return bytes;
    }

    const buffer = await response.arrayBuffer();
    disarm();
    return new Uint8Array(buffer);
  } catch {
    disarm();
    lastFallbackReason.set(cacheKey, stalled ? 'stalled' : 'fetch-failed');
    logOutcome('fallback', cacheKey, stalled ? 'stalled' : 'fetch-failed');
    return null;
  }
}

/* -------------------------------------------------------------- budget --- */

/**
 * The admission pass: evicts unpinned entries in ascending access order until
 * the new entry fits, so a write is never refused while the cache is full.
 * Returns false when every remaining candidate is being painted.
 */
async function reserveFor(entrySize: number, cap: number): Promise<boolean> {
  let used = usedBytes();
  while (used + entrySize > cap) {
    const victim = nextVictim();
    if (victim === null) return false;
    const bytes = entries()[victim].bytes;
    await removeEntry(victim);
    used -= bytes;
  }
  return true;
}

/**
 * The post-write sweep: drains the total to 90 % of the cap so the next write
 * does not evict again immediately, and never selects the entry just written.
 */
async function sweepToLowWater(cap: number, justWritten: string): Promise<void> {
  const target = Math.floor(cap * LOW_WATER_RATIO);
  while (usedBytes() > target) {
    const victim = nextVictim(justWritten);
    if (victim === null) return;
    await removeEntry(victim);
  }
}

/** Drains the cache to its cap after the cap is lowered at runtime. */
async function enforceCap(cap: number): Promise<void> {
  while (usedBytes() > cap) {
    const victim = nextVictim();
    if (victim === null) return;
    await removeEntry(victim);
  }
}

/**
 * The eviction victim: the lowest access sequence among the unpinned entries,
 * ties broken on the file name's byte order, so the order is reproducible.
 */
function nextVictim(exclude?: string): string | null {
  let victim: string | null = null;
  for (const [cacheKey, entry] of Object.entries(entries())) {
    if (entry.leases > 0) continue;
    if (cacheKey === exclude) continue;
    if (isFenced(cacheKey)) continue;
    if (victim === null) {
      victim = cacheKey;
      continue;
    }
    const current = entries()[victim];
    if (entry.seq < current.seq) victim = cacheKey;
    else if (entry.seq === current.seq && entry.fileName < current.fileName) victim = cacheKey;
  }
  return victim;
}

async function removeEntry(cacheKey: string): Promise<void> {
  const entry = entries()[cacheKey];
  if (!entry) return;
  const store = imageCacheStore();
  await removeQuietly(store, entry.fileName);
  delete entries()[cacheKey];
  paintables.delete(cacheKey);
  writeLedger();
}

/* -------------------------------------------------------------- forget --- */

/**
 * Forgets one base key and its closed variant set - the base itself, the base
 * with `-thumb` and the base with `-display`. The expansion is a fixed set, so
 * `image-1` never removes an entry for `image-10`.
 */
export function forgetImage(baseKey: string): Promise<void> {
  return forgetImages([baseKey]);
}

/** Forgets several base keys, each expanded to its closed variant set. */
export async function forgetImages(baseKeys: readonly string[]): Promise<void> {
  await ensureReady();
  const keys: string[] = [];
  for (const baseKey of baseKeys) {
    if (!baseKey) continue;
    keys.push(...variantsOf(baseKey));
  }
  if (keys.length === 0) return;

  // The fence goes up first: a download that settles between the removal and
  // the end of this call must not put the bytes back.
  for (const key of keys) racingFences.add(key);
  for (const key of keys) await removeEntry(key);
  for (const key of keys) if (!inFlight.has(key)) racingFences.delete(key);
  writeLedger();
}

/** Forgets exactly one cache key, variant or not, without expanding. */
export async function forgetImageEntry(cacheKey: string): Promise<void> {
  await ensureReady();
  racingFences.add(cacheKey);
  await removeEntry(cacheKey);
  if (!inFlight.has(cacheKey)) racingFences.delete(cacheKey);
  writeLedger();
}

/**
 * Forgets every `outfit-look-*` entry whose generation id is absent from the
 * live set. The sweep is confined to that namespace, so it can never touch a
 * key it does not own; over-deletion costs one re-download.
 */
export async function forgetOrphanedOutfitLooks(liveGenerationIds: readonly string[]): Promise<void> {
  await ensureReady();
  const live = new Set(liveGenerationIds);
  const names = Object.keys(entries()).filter((cacheKey) => cacheKey.startsWith('outfit-look-'));
  const orphans: string[] = [];
  for (const cacheKey of names) {
    const generationId = generationIdOfLookKey(cacheKey);
    if (generationId === null || !live.has(generationId)) orphans.push(cacheKey);
  }
  if (orphans.length === 0) return;
  for (const cacheKey of orphans) racingFences.add(cacheKey);
  for (const cacheKey of orphans) await removeEntry(cacheKey);
  for (const cacheKey of orphans) if (!inFlight.has(cacheKey)) racingFences.delete(cacheKey);
  writeLedger();
}

/** The generation id inside one `outfit-look-*` key, or null when it has none. */
function generationIdOfLookKey(cacheKey: string): string | null {
  if (!cacheKey.startsWith('outfit-look-')) return null;
  let rest = cacheKey.slice('outfit-look-'.length);
  for (const suffix of VARIANT_SUFFIXES) {
    if (suffix && rest.endsWith(suffix)) {
      rest = rest.slice(0, -suffix.length);
      break;
    }
  }
  return rest.length > 0 ? rest : null;
}

/**
 * Fences the base keys of a delete whose outcome is unknown - a timeout, or a
 * response lost after the Service committed. The keys stay fenced against reuse
 * and against a late commit, the byte removal is retried on the next start or
 * when the surface returns to the foreground, and only a successful server read
 * reconciles them. An unknown outcome is never read as a refusal.
 */
export async function fenceForgottenImages(baseKeys: readonly string[]): Promise<void> {
  await ensureReady();
  const touched: string[] = [];
  for (const baseKey of baseKeys) {
    if (!baseKey) continue;
    pendingForgets.add(baseKey);
    touched.push(...variantsOf(baseKey));
  }
  if (touched.length === 0) return;
  if (ledger !== null) ledger.pendingForgets = [...pendingForgets].sort();
  for (const key of touched) racingFences.add(key);
  writeLedger();
  await retryPendingImageForgets();
}

/** Re-runs the byte removal for every fenced delete, keeping the fence up. */
export async function retryPendingImageForgets(): Promise<void> {
  await ensureReady();
  await retryPendingForgets(imageCacheStore());
}

/**
 * The retry itself. It never awaits readiness, because the start-up pass runs
 * inside the readiness promise.
 */
async function retryPendingForgets(store: ImageCacheStore): Promise<void> {
  if (pendingForgets.size === 0) return;
  for (const baseKey of pendingForgets) {
    for (const cacheKey of variantsOf(baseKey)) {
      const entry = entries()[cacheKey];
      if (entry === undefined) continue;
      // The file name stays in the ledger until the store has actually removed
      // the bytes, so a removal that failed is retried with its name intact
      // rather than left as a file nothing can name.
      const removed = await removeQuietly(store, entry.fileName);
      if (!removed) continue;
      delete entries()[cacheKey];
      paintables.delete(cacheKey);
    }
  }
  writeLedger();
}

/**
 * Reconciles the fenced deletes over the proof one server answer produced: the
 * rows are gone, so the fence can come down. A 409 or a 500 is a refusal or a
 * fault and never proof, so it never reaches this function.
 *
 * With no keys it reconciles every pending fence - a successful read of a
 * complete list is the answer the whole set waits for, which is the reviewed
 * shape of the fence. With keys it reconciles only those, so a proof about one
 * resource can never lift another resource's fence.
 */
export async function reconcileForgottenImages(baseKeys?: readonly string[]): Promise<void> {
  await ensureReady();
  if (pendingForgets.size === 0) return;

  const scope = baseKeys === undefined
    ? [...pendingForgets]
    : baseKeys.filter((baseKey) => pendingForgets.has(baseKey));
  if (scope.length === 0) return;

  for (const baseKey of scope) {
    pendingForgets.delete(baseKey);
    for (const cacheKey of variantsOf(baseKey)) if (!inFlight.has(cacheKey)) racingFences.delete(cacheKey);
  }
  if (ledger !== null) ledger.pendingForgets = [...pendingForgets].sort();
  writeLedger();
}

/** Forgets every entry and removes its bytes; the explicit clear action. */
export async function purgeImageCache(): Promise<void> {
  await ensureReady();
  const store = imageCacheStore();
  for (const [cacheKey, entry] of Object.entries(entries())) {
    await removeQuietly(store, entry.fileName);
    delete entries()[cacheKey];
    paintables.delete(cacheKey);
  }
  for (const cacheKey of inFlight.keys()) racingFences.add(cacheKey);
  writeLedger();
}

/**
 * Drops what this page session holds when authentication ends: the browser's
 * object URLs are revoked so a still-open surface cannot keep painting the
 * signed-out account's images. The native builds keep their files - their
 * bytes are reclaimed by the budget and the delete paths, not by a sign-out.
 */
export function releaseImageSession(): void {
  if (ready === null || persistent) return;
  void purgeImageCache();
}

/* -------------------------------------------------------------- config --- */

/**
 * Applies a runtime budget change. The value is clamped to the platform's range
 * on the way in and on every read, so an out-of-range value converges rather
 * than being rejected; a cap below current usage evicts at once.
 */
export async function configureImageCache(options: { capBytes?: number } = {}): Promise<void> {
  await ensureReady();
  if (typeof options.capBytes === 'number' && Number.isFinite(options.capBytes)) {
    const storage = webStorage();
    if (storage !== null) {
      try {
        storage.setItem(CAP_STORAGE_KEY, String(Math.floor(options.capBytes)));
      } catch {
        // A disabled storage area keeps the in-memory cap only.
      }
    }
    pendingCap = Math.floor(options.capBytes);
  }
  await enforceCap(capBytes());
}

/** A cap requested before the store is known, read back once it is. */
let pendingCap: number | null = null;

/** The read-out the Settings page renders. */
export function getImageCacheStats(): ImageCacheStats {
  void ensureReady();
  const bounds = capBounds();
  const cap = pendingCap === null ? capBytes() : clampImageCacheCap(pendingCap, persistent);
  return {
    hits: counter().hits,
    misses: counter().misses,
    fallbacks: counter().fallbacks,
    refusedTooLarge: counter().refusedTooLarge,
    entries: Object.keys(entries()).length,
    usedBytes: usedBytes(),
    capBytes: cap,
    minCapBytes: bounds.min,
    maxCapBytes: bounds.max,
    persistent,
  };
}

/* ---------------------------------------------------------------- tests -- */

/**
 * Resets every module-level record so a test starts from a known cache. It is
 * the only way a test may reach this state, and production code never calls it.
 */
export function resetImageCacheForTests(): void {
  ledger = null;
  ready = null;
  persistent = false;
  storeUnavailable = false;
  nextSeq = 1;
  lastFlushAt = Date.now();
  touchesSinceFlush = 0;
  pendingCap = null;
  paintables.clear();
  inFlight.clear();
  racingFences.clear();
  pendingForgets.clear();
  lastFallbackReason.clear();
}
