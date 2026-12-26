import { ChatMessagesClient, ChatSessionClient } from '../../lib/chat/chat-session-api';
import { AgentActionsClient } from '../../lib/chat/actions-api';
import { ChatImageService } from '../../lib/chat/image-service';
import { AllowServiceExecutor } from '../../lib/chat/service-allow';
import {
  amplifyAccessToken,
  chatBaseUrl,
  endUnauthorizedChatSession,
} from '../../lib/chat/chat-access';
import type { StylistConversationClients } from './useStylistConversation';

export type { StylistConversationClients };

// The page's framework-free clients. They carry the owner bearer and the
// compiled Client version; no token or chat view is persisted here.

/** The base URL the chat ingress is reached at, from this build's environment. */
export function stylistBaseUrl(): string {
  return chatBaseUrl();
}

/** The conversation-session HTTP client the summoned layer's directory uses. */
export function createChatSessionClient(
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
): ChatSessionClient {
  return new ChatSessionClient({
    baseUrl: stylistBaseUrl(),
    clientVersion: __CLIENT_VERSION__,
    getAuthToken: amplifyAccessToken,
    onUnauthorized: endUnauthorizedChatSession,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
}

/** The REST messages + fetch SSE reply client. */
export function createChatMessagesClient(
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
): ChatMessagesClient {
  return new ChatMessagesClient({
    baseUrl: stylistBaseUrl(),
    clientVersion: __CLIENT_VERSION__,
    getAuthToken: amplifyAccessToken,
    onUnauthorized: endUnauthorizedChatSession,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
}

/** The Agent action-card transition client (deny/allow/unknown/submitted). */
export function createAgentActionsClient(
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
): AgentActionsClient {
  return new AgentActionsClient({
    baseUrl: stylistBaseUrl(),
    clientVersion: __CLIENT_VERSION__,
    getAuthToken: amplifyAccessToken,
    onUnauthorized: endUnauthorizedChatSession,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
}

/** The Service image client the attachment adapter and renderers share. */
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

/** One conversation's clients; the component creates this once per mount. */
export function createStylistConversationClients(
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
): StylistConversationClients {
  return {
    messages: createChatMessagesClient(fetchImpl),
    actions: createAgentActionsClient(fetchImpl),
    images: createStylistImageService(fetchImpl),
    serviceAllow: new AllowServiceExecutor(),
  };
}
