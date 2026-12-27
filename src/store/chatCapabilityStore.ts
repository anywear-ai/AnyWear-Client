import { create } from 'zustand';

import { CLIENT_VERSION, CLIENT_VERSION_HEADER } from '../lib/client-version';
import { conversationsEnabledFromCapabilities } from '../lib/chat/chat-session-api';
import {
  checkpointMemoryGate as readCheckpointMemoryGate,
  taskActivityEnabled as readTaskActivityEnabled,
  type CapabilityGate,
} from '../lib/chat/capabilities';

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

// `GET /chat/capabilities` is the enablement gate for the app-shell layer
// (`conversations: {version:1, enabled:true}`) and, separately, for the new
// accepted-checkpoint runtime (`durable-checkpoint-v1` protocol plus the
// `durable_checkpoint` / `checkpoint_memory` capabilities). A missing,
// malformed or wrong-version member never selects an old transcript UI.

export interface ChatCapabilityState {
  loaded: boolean;
  loading: boolean;
  conversationsEnabled: boolean;
  checkpointMemoryGate: CapabilityGate;
  taskActivityEnabled: boolean;
  reset: () => void;
}

export const useChatCapabilityStore = create<ChatCapabilityState>(() => ({
  loaded: false,
  loading: false,
  conversationsEnabled: false,
  checkpointMemoryGate: 'unavailable',
  taskActivityEnabled: false,
  reset: () => setCapability({
    loaded: false,
    loading: false,
    conversationsEnabled: false,
    checkpointMemoryGate: 'unavailable',
    taskActivityEnabled: false,
  }),
}));

function setCapability(patch: Partial<ChatCapabilityState>): void {
  useChatCapabilityStore.setState(patch);
}

export interface ChatCapabilityRead {
  readonly conversationsEnabled: boolean;
  readonly checkpointMemoryGate: CapabilityGate;
  readonly taskActivityEnabled: boolean;
}

const UNAVAILABLE: ChatCapabilityRead = {
  conversationsEnabled: false,
  checkpointMemoryGate: 'unavailable',
  taskActivityEnabled: false,
};

let inFlight: Promise<boolean> | null = null;
/** Bumped by every reset/account change; a stale read never repopulates state. */
let capabilityGeneration = 0;

async function readChatCapability(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
): Promise<ChatCapabilityRead> {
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
    if (!response.ok) return UNAVAILABLE;
    const body: unknown = await response.json();
    return {
      conversationsEnabled: conversationsEnabledFromCapabilities(body),
      checkpointMemoryGate: readCheckpointMemoryGate(body, CLIENT_VERSION),
      taskActivityEnabled: readTaskActivityEnabled(body, CLIENT_VERSION),
    };
  } catch {
    return UNAVAILABLE;
  }
}

/**
 * A bearer-only capability read. Any failure is the honest unavailable state,
 * never an enabled empty conversation list or a legacy chat surface.
 */
export async function readConversationsCapability(
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
): Promise<boolean> {
  return (await readChatCapability(fetchImpl)).conversationsEnabled;
}

/** Loads the capability once; concurrent callers share the one request. */
export function refreshChatCapabilities(
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
): Promise<boolean> {
  if (inFlight !== null) return inFlight;
  const generation = capabilityGeneration;
  setCapability({ loading: true });
  inFlight = readChatCapability(fetchImpl).then((read) => {
    if (generation !== capabilityGeneration) return false;
    inFlight = null;
    setCapability({
      loaded: true,
      loading: false,
      conversationsEnabled: read.conversationsEnabled,
      checkpointMemoryGate: read.checkpointMemoryGate,
      taskActivityEnabled: read.taskActivityEnabled,
    });
    return read.conversationsEnabled;
  });
  return inFlight;
}

/** Test seam and reset-boundary helper: forget an in-flight read. */
export function resetChatCapabilityRead(): void {
  capabilityGeneration += 1;
  inFlight = null;
}
