import { MessageNotSentError } from '@assistant-ui/react';

import {
  AnyWearChatAgent,
  amplifyAccessToken,
  chatBaseUrl,
  endUnauthorizedChatSession,
} from '../../lib/chat/agent-adapter';
import { imageAdmissionCodeFrom } from '../../lib/chat/image-admission';
import { ChatImageService } from '../../lib/chat/image-service';
import { ChatSessionClient } from '../../lib/chat/chat-session-api';
import { VtoSelectionRevisionClient } from '../../lib/chat/vto-selection';
import type { ChatPointerHost } from '../../lib/chat/chat-pointer-host';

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

/**
 * Recasts an Agent image-admission refusal as the official assistant-ui
 * `MessageNotSentError` so the composer hands the just-sent draft (text and the
 * uploaded attachment) back instead of dropping it. Only the Agent's image
 * admission codes are wrapped; every other failure keeps its existing route.
 * The HTTP status and parsed payload ride along so `failureFor` can name the
 * image reason in the banner.
 */
export function messageNotSentForAdmissionRefusal(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return error;
  const record = error as { readonly status?: unknown; readonly payload?: unknown };
  if (typeof record.status !== 'number') return error;
  if (imageAdmissionCodeFrom(record.status, record.payload) === null) return error;
  const notSent = new MessageNotSentError(
    error instanceof Error ? error.message : 'The message could not be sent.',
  );
  return Object.assign(notSent, { status: record.status, payload: record.payload, cause: error });
}

/**
 * The stylist agent. `runAgent` is the runtime adapter's documented `onNew`
 * throw site: rejecting with `MessageNotSentError` is the official seam that
 * restores the composer draft after an admission refusal.
 */
class StylistChatAgent extends AnyWearChatAgent {
  override async runAgent(...args: Parameters<AnyWearChatAgent['runAgent']>) {
    const subscriber = args[1];
    if (subscriber !== undefined) {
      // The AG-UI runtime records `onRunFailed`'s error as the run's pending
      // error and rethrows THAT from append, so the admission refusal must be
      // recast here as well as on the promise rejection below.
      const original = subscriber.onRunFailed;
      args[1] = {
        ...subscriber,
        onRunFailed: (params) => original?.({
          ...params,
          error: messageNotSentForAdmissionRefusal(params.error) as Error,
        }),
      };
    }
    try {
      return await super.runAgent(...args);
    } catch (error) {
      throw messageNotSentForAdmissionRefusal(error);
    }
  }
}

/** The one agent this surface talks to. */
export interface StylistAgentHooks {
  /** Observes each live wire event (used for durable Stop terminal observations). */
  readonly onEvent?: (event: unknown) => void;
}

export function createStylistAgent(
  pointers: ChatPointerHost,
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
  hooks?: StylistAgentHooks,
): AnyWearChatAgent {
  return new StylistChatAgent({
    baseUrl: stylistBaseUrl(),
    clientVersion: __CLIENT_VERSION__,
    getAuthToken: amplifyAccessToken,
    getDurableRunId: () => pointers.getDurableRunId(),
    getThreadId: () => pointers.ensureThreadId(),
    getTurnId: () => pointers.getTurnId(),
    startTurn: () => {
      pointers.setTurnId(crypto.randomUUID().toLowerCase());
    },
    onDurableRunId: (id) => {
      pointers.setDurableRunId(id);
    },
    ...(hooks?.onEvent === undefined ? {} : { onEvent: hooks.onEvent }),
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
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

/** The non-decision #529 selection revision client (`POST .../selection`). */
export function createStylistVtoSelectionClient(
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>,
): VtoSelectionRevisionClient {
  return new VtoSelectionRevisionClient({
    baseUrl: stylistBaseUrl(),
    clientVersion: __CLIENT_VERSION__,
    getAuthToken: amplifyAccessToken,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
}
