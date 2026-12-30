import { create } from 'zustand';

import {
  CHAT_LEGACY_STORAGE_KEY,
  CHAT_V4_STORAGE_PREFIX,
  CHAT_V5_STORAGE_PREFIX,
  legacyChatStorageKeyFor,
} from '../lib/chat/auth-subject';

export { CHAT_LEGACY_STORAGE_KEY, CHAT_V4_STORAGE_PREFIX, CHAT_V5_STORAGE_PREFIX };

// The #517 per-subject chat-session preference record: one key per Cognito
// access-token issuer + subject. It persists ONLY the reasoning preference,
// the last list-backed selection, and the active unsaved draft's conversation
// UUID. There is no message/composer text, transcript, branch, run pointer,
// action state, image URL, credential or request key in this record: the
// request key is bounded separately by `request-key-store.ts`, keyed by this
// same subject. The draft UUID lets a reload re-open and re-select the same
// draft after a lost first-send response; that store entry already holds the
// pending key for the same `conversation_id`.
// Stored value at `chatStorageKeyFor(subject)`:
//   { thinkingVisible: boolean, selectedThreadId: UUID|null, draftThreadId: UUID|null }

/** The conversation id shape the Agent accepts (lowercase UUID). */
export const THREAD_ID_PATTERN = /^[0-9a-f-]{36}$/;

export interface ChatSessionPersisted {
  thinkingVisible: boolean;
  selectedThreadId: string | null;
  /** The active unsaved draft's conversation UUID; null when a list-backed thread is active. */
  draftThreadId: string | null;
}

export interface ChatSessionStoreState extends ChatSessionPersisted {
  /** The storage key currently loaded (null when no resolvable subject). */
  subjectKey: string | null;
  /** Bumped on every subject activation and reset; late writers carry the old epoch. */
  subjectEpoch: number;
  activateSubject: (key: string | null) => void;
  selectThread: (id: string | null) => void;
  /** Persists the active draft conversation UUID (never message text or the request key). */
  selectDraft: (id: string | null) => void;
  /**
   * Ends a UI session atomically: clears the list-backed selection and writes
   * the fresh unsaved draft UUID in the same three-field v5 record.
   */
  selectFreshDraft: (id: string) => void;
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

/** Reads a persisted entry defensively; unknown or malformed fields are dropped. */
export function sanitizeChatSessionPersisted(value: unknown): ChatSessionPersisted {
  const source = isRecord(value) ? value : {};
  return {
    thinkingVisible: typeof source.thinkingVisible === 'boolean' ? source.thinkingVisible : true,
    selectedThreadId: isThreadId(source.selectedThreadId) ? source.selectedThreadId : null,
    draftThreadId: isThreadId(source.draftThreadId) ? source.draftThreadId : null,
  };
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

/** Keeps ONLY the reasoning preference from an earlier record; selection is server-verified. */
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
  try {
    localStorage.removeItem(legacyKey);
    localStorage.removeItem(CHAT_LEGACY_STORAGE_KEY);
  } catch {
    // Storage may be unavailable; nothing was adopted either.
  }
  if (thinkingVisible === null) return null;
  return { thinkingVisible, selectedThreadId: null, draftThreadId: null };
}

function writeStoredSession(key: string | null, state: ChatSessionPersisted): void {
  if (key === null) return;
  try {
    localStorage.setItem(key, JSON.stringify({
      thinkingVisible: state.thinkingVisible,
      selectedThreadId: state.selectedThreadId,
      draftThreadId: state.draftThreadId,
    }));
  } catch {
    // Storage may be unavailable or full; the in-memory state stays correct.
  }
}

function writeNow(get: () => ChatSessionStoreState, patch: Partial<ChatSessionPersisted>): void {
  writeStoredSession(get().subjectKey, { ...get(), ...patch });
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
    set({ selectedThreadId: valid, draftThreadId: null });
    writeNow(get, { selectedThreadId: valid, draftThreadId: null });
  },

  selectDraft: (id) => {
    const valid = isThreadId(id) ? id : null;
    set({ draftThreadId: valid });
    writeNow(get, { draftThreadId: valid });
  },

  selectFreshDraft: (id) => {
    const valid = isThreadId(id) ? id : null;
    set({ selectedThreadId: null, draftThreadId: valid });
    writeNow(get, { selectedThreadId: null, draftThreadId: valid });
  },

  removeThread: (id) => {
    if (get().selectedThreadId !== id) return;
    set({ selectedThreadId: null });
    writeNow(get, { selectedThreadId: null });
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
