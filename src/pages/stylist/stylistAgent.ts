import {
  AnyWearChatAgent,
  amplifyAccessToken,
  chatBaseUrl,
} from '../../lib/chat/agent-adapter';
import { ChatImageService } from '../../lib/chat/image-service';
import { useChatStore } from '../../store/chatStore';

// The page's agent, built outside the component so the module has one job and the
// page exports one component (the fast-refresh rule the repository lints with).
//
// The pointer fields are read from `chatStore` at call time rather than captured
// at construction: the store is the persisted record, and a closure captured on
// one mount would send the previous conversation after a reload.

/** The base URL the chat ingress is reached at, from this build's environment. */
export function stylistBaseUrl(): string {
  return chatBaseUrl();
}

/** The one agent this surface talks to. */
export function createStylistAgent(
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
): AnyWearChatAgent {
  return new AnyWearChatAgent({
    baseUrl: stylistBaseUrl(),
    clientVersion: __CLIENT_VERSION__,
    getAuthToken: amplifyAccessToken,
    getDurableRunId: () => useChatStore.getState().durableRunId,
    getThreadId: () => useChatStore.getState().ensureThreadId(),
    getTurnId: () => useChatStore.getState().turnId,
    startTurn: () => {
      useChatStore.getState().setTurnId(crypto.randomUUID().toLowerCase());
    },
    onDurableRunId: (id) => {
      useChatStore.getState().setDurableRunId(id);
    },
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
}

/** The Service image client the attachment adapter, history hydration and data renderer share. */
export function createStylistImageService(
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
): ChatImageService {
  return new ChatImageService({
    baseUrl: stylistBaseUrl(),
    clientVersion: __CLIENT_VERSION__,
    getAuthToken: amplifyAccessToken,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
}
