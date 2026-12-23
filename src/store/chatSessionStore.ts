import { create } from 'zustand';

import {
  CHAT_LEGACY_STORAGE_KEY,
  CHAT_V4_STORAGE_PREFIX,
  CHAT_V5_STORAGE_PREFIX,
  legacyChatStorageKeyFor,
} from '../lib/chat/auth-subject';

export { CHAT_LEGACY_STORAGE_KEY, CHAT_V4_STORAGE_PREFIX, CHAT_V5_STORAGE_PREFIX };

// The #517 per-subject chat-session record (ADR-0053 §9, stylist_chat_frontend
// §5.1). One key per Cognito access-token issuer + subject:
//
//   anywear-chat:v5:<url-safe-iss>:<sub>
//
// #528 bumped the record to v5 as the upgrade build: a v4 record's pointers,
// selection and recovery state are dropped (the Beta cutover cleared every
// server conversation), while `thinkingVisible` is carried over and the old
// record is removed. Authentication is a separate Amplify store and untouched.
//
// The persisted value carries ONLY the reasoning preference, the last
// list-backed selection and at most 20 per-thread recovery pointers. There is
// no conversation list, title cache, transcript, replacement descriptor,
// approval outcome, image URL or draft in it. Drafts and the summoned-layer
// state live in memory only (`chatLayerStore.ts`).

/** At most 20 per-thread recovery-pointer entries. */
export const MAX_CHAT_POINTERS = 20;

/** The conversation id shape the Agent accepts (lowercase UUID). */
export const THREAD_ID_PATTERN = /^[0-9a-f-]{36}$/;

export interface ChatThreadPointer {
  durableRunId: string | null;
  turnId: string | null;
}

export type ChatPointerMap = Record<string, ChatThreadPointer>;

export interface ChatSessionPersisted {
  thinkingVisible: boolean;
  selectedThreadId: string | null;
  pointers: ChatPointerMap;
}

export interface ChatSessionStoreState extends ChatSessionPersisted {
  /** The storage key currently loaded (null when no resolvable subject). */
  subjectKey: string | null;
  /** Bumped on every subject activation and reset; late writers carry the old epoch. */
  subjectEpoch: number;
  activateSubject: (key: string | null) => void;
  selectThread: (id: string | null) => void;
  /** Writes one thread's recovery pointer, touching its recency and bounding the map. */
  setThreadPointer: (id: string, patch: Partial<ChatThreadPointer>) => void;
  /** Removes one thread's pointer entry (a deleted or missing conversation). */
  removeThread: (id: string) => void;
  toggleThinking: () => void;
  /** Clears the in-memory subject state without touching storage. */
  resetInMemory: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isThreadId(value: unknown): value is string {
  return typeof value === 'string' && THREAD_ID_PATTERN.test(value);
}

function pointerText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Reads a persisted entry defensively; unknown or malformed fields are dropped. */
export function sanitizeChatSessionPersisted(value: unknown): ChatSessionPersisted {
  const source = isRecord(value) ? value : {};
  const selectedThreadId = isThreadId(source.selectedThreadId) ? source.selectedThreadId : null;
  const pointers: ChatPointerMap = {};
  if (isRecord(source.pointers)) {
    for (const [id, entry] of Object.entries(source.pointers)) {
      if (!isThreadId(id) || !isRecord(entry)) continue;
      pointers[id] = {
        durableRunId: pointerText(entry.durableRunId),
        turnId: pointerText(entry.turnId),
      };
    }
  }
  return {
    thinkingVisible: typeof source.thinkingVisible === 'boolean' ? source.thinkingVisible : true,
    selectedThreadId,
    pointers: boundPointerMap(pointers, selectedThreadId),
  };
}

/**
 * Keeps at most 20 entries in insertion (recency) order. The selected thread is
 * never evicted; the least-recently-used entry other than the selection goes
 * first when the map is over the bound.
 */
export function boundPointerMap(pointers: ChatPointerMap, selectedThreadId: string | null): ChatPointerMap {
  const entries = Object.entries(pointers);
  if (entries.length <= MAX_CHAT_POINTERS) return Object.fromEntries(entries);
  const kept = [...entries];
  while (kept.length > MAX_CHAT_POINTERS) {
    const evictAt = kept.findIndex(([id]) => id !== selectedThreadId);
    if (evictAt < 0) break;
    kept.splice(evictAt, 1);
  }
  return Object.fromEntries(kept);
}

/** Moves (or inserts) one thread entry to the newest end of the recency order. */
export function touchPointerEntry(pointers: ChatPointerMap, id: string): ChatPointerMap {
  const existing = pointers[id] ?? { durableRunId: null, turnId: null };
  const rest: ChatPointerMap = {};
  for (const [key, value] of Object.entries(pointers)) {
    if (key !== id) rest[key] = value;
  }
  return { ...rest, [id]: existing };
}

function readStoredSession(key: string): ChatSessionPersisted {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return sanitizeChatSessionPersisted(undefined);
    return sanitizeChatSessionPersisted(JSON.parse(raw));
  } catch {
    return sanitizeChatSessionPersisted(undefined);
  }
}

/**
 * #528 one-time upgrade for one subject: keep ONLY the `thinkingVisible`
 * preference from the v4 record (and the legacy unkeyed pointer), drop every
 * chat pointer/selection/recovery state, and remove the old records.
 */
function upgradeFromV4(key: string): ChatSessionPersisted | null {
  const legacyKey = legacyChatStorageKeyFor(key);
  if (legacyKey === null) return null;
  let thinkingVisible: boolean | null = null;
  try {
    const raw = localStorage.getItem(legacyKey);
    if (raw !== null) thinkingVisible = sanitizeChatSessionPersisted(JSON.parse(raw)).thinkingVisible;
  } catch {
    thinkingVisible = null;
  }
  const legacyPointer = readLegacyChatPointer();
  if (thinkingVisible === null && legacyPointer !== null) thinkingVisible = legacyPointer.thinkingVisible;
  try {
    localStorage.removeItem(legacyKey);
    localStorage.removeItem(CHAT_LEGACY_STORAGE_KEY);
  } catch {
    // Storage may be unavailable; nothing was adopted either.
  }
  if (thinkingVisible === null) return null;
  return {
    thinkingVisible,
    selectedThreadId: null,
    pointers: {},
  };
}

function writeStoredSession(key: string | null, state: ChatSessionPersisted): void {
  if (key === null) return;
  try {
    localStorage.setItem(key, JSON.stringify({
      thinkingVisible: state.thinkingVisible,
      selectedThreadId: state.selectedThreadId,
      pointers: state.pointers,
    }));
  } catch {
    // Storage may be unavailable or full; the in-memory state stays correct.
  }
}

function persistedOf(state: ChatSessionStoreState): ChatSessionPersisted {
  return {
    thinkingVisible: state.thinkingVisible,
    selectedThreadId: state.selectedThreadId,
    pointers: state.pointers,
  };
}

function writeNow(get: () => ChatSessionStoreState, patch: Partial<ChatSessionPersisted>): void {
  const state = { ...persistedOf(get()), ...patch };
  writeStoredSession(get().subjectKey, state);
}

const EMPTY_SESSION: ChatSessionPersisted = sanitizeChatSessionPersisted(undefined);

export const useChatSessionStore = create<ChatSessionStoreState>((set, get) => ({
  ...EMPTY_SESSION,
  subjectKey: null,
  subjectEpoch: 0,

  activateSubject: (key) => {
    const current = get();
    if (current.subjectKey === key && key !== null) return;
    if (current.subjectKey === null && key === null) return;
    let loaded = key === null ? sanitizeChatSessionPersisted(undefined) : readStoredSession(key);
    if (key !== null) {
      const hasRecord = (() => {
        try {
          return localStorage.getItem(key) !== null;
        } catch {
          return false;
        }
      })();
      if (!hasRecord) {
        const upgraded = upgradeFromV4(key);
        if (upgraded !== null) {
          loaded = upgraded;
          writeStoredSession(key, upgraded);
        }
      }
    }
    set({
      ...loaded,
      subjectKey: key,
      subjectEpoch: current.subjectEpoch + 1,
    });
  },

  selectThread: (id) => {
    const valid = isThreadId(id) ? id : null;
    const current = get();
    const pointers = valid === null ? current.pointers : touchPointerEntry(current.pointers, valid);
    const bounded = boundPointerMap(pointers, valid);
    set({ selectedThreadId: valid, pointers: bounded });
    writeNow(get, { selectedThreadId: valid, pointers: bounded });
  },

  setThreadPointer: (id, patch) => {
    if (!isThreadId(id)) return;
    const current = get();
    const base = touchPointerEntry(current.pointers, id);
    const existing = base[id] ?? { durableRunId: null, turnId: null };
    const next = {
      durableRunId: patch.durableRunId === undefined ? existing.durableRunId : patch.durableRunId,
      turnId: patch.turnId === undefined ? existing.turnId : patch.turnId,
    };
    base[id] = next;
    const pointers = boundPointerMap(base, current.selectedThreadId);
    set({ pointers });
    writeNow(get, { pointers });
  },

  removeThread: (id) => {
    const current = get();
    if (!(id in current.pointers) && current.selectedThreadId !== id) return;
    const pointers = { ...current.pointers };
    delete pointers[id];
    const selectedThreadId = current.selectedThreadId === id ? null : current.selectedThreadId;
    set({ pointers, selectedThreadId });
    writeNow(get, { pointers, selectedThreadId });
  },

  toggleThinking: () => {
    const thinkingVisible = !get().thinkingVisible;
    set({ thinkingVisible });
    writeNow(get, { thinkingVisible });
  },

  resetInMemory: () => {
    set({
      ...sanitizeChatSessionPersisted(undefined),
      subjectKey: null,
      subjectEpoch: get().subjectEpoch + 1,
    });
  },
}));

/** The legacy unkeyed pointer, read defensively (persist envelope or flat shape). */
export interface LegacyChatPointer {
  threadId: string | null;
  durableRunId: string | null;
  turnId: string | null;
  thinkingVisible: boolean | null;
}

export function readLegacyChatPointer(): LegacyChatPointer | null {
  try {
    const raw = localStorage.getItem(CHAT_LEGACY_STORAGE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const source = isRecord(parsed.state) ? parsed.state : parsed;
    return {
      threadId: pointerText(source.threadId ?? source.conversationId),
      durableRunId: pointerText(source.durableRunId ?? source.runId),
      turnId: pointerText(source.turnId ?? source.requestId),
      thinkingVisible: typeof source.thinkingVisible === 'boolean' ? source.thinkingVisible : null,
    };
  } catch {
    return null;
  }
}

/** Removes the legacy pointer fields (adoption verified 200/404 or reset). */
export function removeLegacyChatPointer(): void {
  try {
    localStorage.removeItem(CHAT_LEGACY_STORAGE_KEY);
  } catch {
    // Ignore unavailable storage.
  }
}

/** Removes every per-subject chat record and the legacy pointer. */
export function clearChatSessionStorage(): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key === null) continue;
      if (key.startsWith(CHAT_V5_STORAGE_PREFIX) || key.startsWith(CHAT_V4_STORAGE_PREFIX)
        || key === CHAT_LEGACY_STORAGE_KEY) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // Ignore unavailable storage.
  }
}
