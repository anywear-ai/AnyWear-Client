import { create } from 'zustand';

import { CLIENT_VERSION, CLIENT_VERSION_HEADER } from '../lib/client-version';
import { conversationsEnabledFromCapabilities } from '../lib/chat/chat-session-api';

const DEFAULT_BASE_URL = 'http://localhost:3000';

function capabilityBaseUrl(): string {
  const configured = import.meta.env?.VITE_API_BASE_URL as string | undefined;
  return (configured === undefined || configured === '' ? DEFAULT_BASE_URL : configured).replace(/\/$/, '');
}

async function capabilityToken(): Promise<string> {
  const { fetchAuthSession } = await import('aws-amplify/auth');
  const session = await fetchAuthSession();
  const token = session.tokens?.accessToken?.toString();
  if (token === undefined || token === '') throw new Error('No access token is available for chat');
  return token;
}

// `GET /chat/capabilities` is the required enablement gate for the app-shell
// launcher and summoned layer. Those exist only when `conversations: {version:
// 1, enabled: true}` is actually served; an absent, false, unsupported or
// failed read shows the non-chat unavailable notice on Workbench routes (there
// is no legacy single-thread page or top-row entry). The result is in-memory
// session state and is cleared by the chat reset boundary.

export interface ChatCapabilityState {
  loaded: boolean;
  loading: boolean;
  conversationsEnabled: boolean;
  reset: () => void;
}

export const useChatCapabilityStore = create<ChatCapabilityState>(() => ({
  loaded: false,
  loading: false,
  conversationsEnabled: false,
  reset: () => setCapability({ loaded: false, loading: false, conversationsEnabled: false }),
}));

function setCapability(patch: Partial<ChatCapabilityState>): void {
  useChatCapabilityStore.setState(patch);
}

let inFlight: Promise<boolean> | null = null;
/** Bumped by every reset/account change; a stale read never repopulates state. */
let capabilityGeneration = 0;

/**
 * A bearer-only capability read. Any failure is the honest unavailable state,
 * never an enabled empty conversation list or a legacy chat surface.
 */
export async function readConversationsCapability(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
): Promise<boolean> {
  try {
    const token = await capabilityToken();
    const response = await fetchImpl(`${capabilityBaseUrl()}/chat/capabilities`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        [CLIENT_VERSION_HEADER]: String(CLIENT_VERSION),
        Accept: 'application/json',
      },
    });
    if (!response.ok) return false;
    return conversationsEnabledFromCapabilities(await response.json());
  } catch {
    return false;
  }
}

/** Loads the capability once; concurrent callers share the one request. */
export function refreshChatCapabilities(
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
): Promise<boolean> {
  if (inFlight !== null) return inFlight;
  const generation = capabilityGeneration;
  setCapability({ loading: true });
  inFlight = readConversationsCapability(fetchImpl).then((enabled) => {
    if (generation !== capabilityGeneration) return false;
    inFlight = null;
    setCapability({ loaded: true, loading: false, conversationsEnabled: enabled });
    return enabled;
  });
  return inFlight;
}

/** Test seam and reset-boundary helper: forget an in-flight read. */
export function resetChatCapabilityRead(): void {
  capabilityGeneration += 1;
  inFlight = null;
}
