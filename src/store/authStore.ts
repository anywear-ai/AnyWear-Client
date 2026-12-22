import { create } from 'zustand';
import { signOut } from 'aws-amplify/auth';
import { resetChatSessionState } from '../lib/chat/chat-session-reset';

/**
 * Amplify's default token store persists the Cognito session under these keys: they are the durable
 * session boundary, so a document that still finds them can re-authenticate.
 */
const AMPLIFY_AUTH_STORAGE_PREFIX = 'CognitoIdentityServiceProvider.';

interface AuthState {
  isAuthenticated: boolean;
  isSigningOut: boolean;
  logoutError: string | null;
  setAuthenticated: (isAuthenticated: boolean) => void;
  clearLocalAuth: () => void;
  endDeletedSession: () => void;
  logout: () => Promise<void>;
}

/**
 * `signOut()` only removes Amplify's persisted tokens after its network revocation settles, so a
 * rejection or a document teardown during sign-out can leave a restorable session behind. Removing
 * the persisted auth keys here makes a completed logout durable regardless of SDK internals.
 */
function clearPersistedAuthStorage(): void {
  if (typeof localStorage === 'undefined') return;

  const persistedKeys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith(AMPLIFY_AUTH_STORAGE_PREFIX)) persistedKeys.push(key);
  }

  for (const key of persistedKeys) {
    localStorage.removeItem(key);
  }
}

function describeLogoutFailure(error: unknown): string {
  return error instanceof Error ? error.message : 'Unknown sign-out error';
}

export const useAuthStore = create<AuthState>((set) => ({
  isAuthenticated: false,
  isSigningOut: false,
  logoutError: null,
  setAuthenticated: (isAuthenticated: boolean) => {
    // A new session makes a previous sign-out failure stale.
    set(isAuthenticated ? { isAuthenticated, logoutError: null } : { isAuthenticated });
  },
  clearLocalAuth: () => {
    resetChatSessionState();
    set({ isAuthenticated: false });
  },
  /**
   * The session behind a completed account deletion. The identity is already gone
   * on the Cognito side, so `signOut()` would fail against it and its rejection
   * would be the only trace of a successful deletion. The persisted keys are
   * removed directly instead, which is the same durable boundary `logout()` uses.
   */
  endDeletedSession: () => {
    resetChatSessionState();
    clearPersistedAuthStorage();
    set({ isAuthenticated: false, isSigningOut: false, logoutError: null });
  },
  logout: async () => {
    // Pending sign-out is still a store change, so a slower startup lookup stays invalidated while
    // the UI keeps the session on screen instead of advertising a logout that is not durable yet.
    // The chat-session reset boundary runs before Amplify clears the tokens: it removes the
    // subject records, drafts, layer state, URL cache and chat queries without cancelling a run.
    resetChatSessionState();
    set({ isSigningOut: true, logoutError: null });

    try {
      await signOut();
    } catch (error) {
      // The SDK did not destroy the session, so do it here before reporting the failure: an
      // in-memory-only sign-out would let the next document restore the user from persisted tokens.
      clearPersistedAuthStorage();
      resetChatSessionState();
      set({
        isAuthenticated: false,
        isSigningOut: false,
        logoutError: describeLogoutFailure(error),
      });
      throw error;
    }

    clearPersistedAuthStorage();
    resetChatSessionState();
    set({ isAuthenticated: false, isSigningOut: false, logoutError: null });
  },
}));
