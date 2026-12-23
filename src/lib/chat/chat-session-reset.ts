import { queryClient } from '../queryClient';
import { clearChatImageUrlCache } from './image-url-cache';
import {
  CHAT_V4_STORAGE_PREFIX,
  CHAT_V5_STORAGE_PREFIX,
  chatStorageKeyFor,
  parseAccessTokenSubject,
} from './auth-subject';
import { useChatCapabilityStore, resetChatCapabilityRead } from '../../store/chatCapabilityStore';
import { useChatLayerStore } from '../../store/chatLayerStore';
import { clearChatSessionStorage, useChatSessionStore } from '../../store/chatSessionStore';
import { useChatStore } from '../../store/chatStore';

/** The root of every TanStack Query key the conversation UI owns. */
export const CHAT_QUERY_ROOT = 'chat-session';

function isChatQuery(query: { readonly queryKey: readonly unknown[] }): boolean {
  return query.queryKey[0] === CHAT_QUERY_ROOT;
}

/**
 * The single auth-reset boundary for chat session state (ADR-0053 §9).
 *
 * Invoked from logout() (success and failure), clearLocalAuth(),
 * endDeletedSession(), a signedOut/token-failure Hub event and a confirmed
 * session end. It removes the per-subject records, the legacy pointer fields,
 * in-memory drafts, the layer state, the image URL cache and the chat query
 * cache. It never sends a durable Stop and never cancels a server run.
 */
export function resetChatSessionState(): void {
  // The delivered single-thread surface reads its pointer from this store; the
  // reset boundary clears it too so a new account never resumes the old thread.
  // It runs BEFORE the storage removal because the persist middleware writes
  // the cleared record back to `anywear-chat`, which the removal then deletes.
  try {
    useChatStore.setState({ threadId: null, durableRunId: null, turnId: null });
  } catch {
    // The legacy store is always available; this is defensive only.
  }
  clearChatSessionStorage();
  useChatSessionStore.getState().resetInMemory();
  useChatLayerStore.getState().reset();
  useChatCapabilityStore.getState().reset();
  resetChatCapabilityRead();
  clearChatImageUrlCache();
  queryClient.removeQueries({ predicate: isChatQuery });
  void queryClient.cancelQueries({ predicate: isChatQuery }).catch(() => undefined);
}

/**
 * Resolves the signed-in subject from the access token's `iss` + `sub` and
 * activates that subject's record. Auth/selection epoch: a subject change
 * is an account change and runs the single reset boundary — removing the
 * previous subject's v4 record and legacy pointer fields, resetting the layer
 * (which disposes the old conversation runtime), drafts, image URL cache and
 * chat queries — before the new subject's record is loaded. The initial
 * signed-in mount (`previous === null`) keeps that subject's persisted record.
 */
export async function activateChatSubjectFromSession(): Promise<void> {
  let key: string | null;
  try {
    const { fetchAuthSession } = await import('aws-amplify/auth');
    const session = await fetchAuthSession();
    const token = session.tokens?.accessToken?.toString();
    const subject = parseAccessTokenSubject(token);
    key = subject === null ? null : chatStorageKeyFor(subject);
  } catch {
    key = null;
  }
  const previous = useChatSessionStore.getState().subjectKey;
  if (key === previous) return;
  if (previous !== null) {
    // Account change: the same boundary logout uses, not only transient state.
    resetChatSessionState();
  }
  useChatSessionStore.getState().activateSubject(key);
}

/** Test helper: forget every chat record without invoking the auth store. */
export function clearChatRecordsForTests(): void {
  clearChatSessionStorage();
  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);
    if (key !== null && (key.startsWith(CHAT_V5_STORAGE_PREFIX) || key.startsWith(CHAT_V4_STORAGE_PREFIX))) {
      localStorage.removeItem(key);
    }
  }
  useChatSessionStore.getState().resetInMemory();
  useChatLayerStore.getState().reset();
  useChatCapabilityStore.getState().reset();
  resetChatCapabilityRead();
  clearChatImageUrlCache();
  queryClient.removeQueries({ predicate: isChatQuery });
}
