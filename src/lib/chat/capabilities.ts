// The #554 v27 / durable-messages-v2 capability gates, out of
// `GET /chat/capabilities`.
//
// - `conversations: {version: 2, enabled: true}` is the app-shell layer gate;
// - the exact v2 chat contract (`chat_protocol: 'durable-messages-v2'`,
//   `min_client_version: 27`, durable_messages/try_on_selection v2 and
//   conversations v2 enabled) gates the external-store message runtime.
//   Missing/malformed/v1/wrong-version or a compiled Client below 27 keeps the
//   honest unavailable/update state — never an old protocol reader;
// - `try_on_selection: {version: 2, min_client_version: 27}` gates the #529
//   StartVtoSelectionDialog chooser.
//
// The existing `image_input` / `image_output` members are parsed unchanged by
// `parseChatCapabilities` in image-service.ts and remain required there.

/** The only contract version this Client understands. */
export const TRY_ON_SELECTION_VERSION = 2;
export const DURABLE_MESSAGES_VERSION = 2;
export const CHAT_PROTOCOL = 'durable-messages-v2';
export const MINIMUM_CHAT_CLIENT_VERSION = 27;

export interface TryOnSelectionCapability {
  readonly version: typeof TRY_ON_SELECTION_VERSION;
  readonly minClientVersion: number;
}

export interface DurableMessagesCapability {
  readonly version: typeof DURABLE_MESSAGES_VERSION;
  readonly minClientVersion: number;
}

export type CapabilityGate = 'enabled' | 'update-required' | 'unavailable';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isExactTryOnSelection(value: unknown): boolean {
  return isRecord(value)
    && value.version === TRY_ON_SELECTION_VERSION
    && value.min_client_version === MINIMUM_CHAT_CLIENT_VERSION;
}

/**
 * Parses the exact v2 `try_on_selection` member out of the whole capabilities
 * body. Unknown extra members are ignored; the two contract fields are exact.
 */
export function parseTryOnSelectionCapability(body: unknown): TryOnSelectionCapability | null {
  if (!isRecord(body) || !isExactTryOnSelection(body.try_on_selection)) return null;
  return { version: TRY_ON_SELECTION_VERSION, minClientVersion: MINIMUM_CHAT_CLIENT_VERSION };
}

/**
 * The compiled Client version must reach the advertised minimum. A capability
 * of another version never enables this UI, even when the version is higher.
 */
export function tryOnSelectionEnabled(
  capability: TryOnSelectionCapability | null | undefined,
  clientVersion: number,
): boolean {
  if (capability === null || capability === undefined) return false;
  if (capability.version !== TRY_ON_SELECTION_VERSION) return false;
  if (!Number.isSafeInteger(clientVersion) || clientVersion < 0) return false;
  return clientVersion >= capability.minClientVersion;
}

/**
 * Parses the exact v27 / durable-messages-v2 chat contract. All protocol gates
 * are required together: a v1 body, a partial body, a missing member or any
 * wrong version is unavailable (never the retired v1 protocol).
 */
export function parseDurableMessagesCapability(body: unknown): DurableMessagesCapability | null {
  if (!isRecord(body)) return null;
  if (body.chat_protocol !== CHAT_PROTOCOL) return null;
  if (body.min_client_version !== MINIMUM_CHAT_CLIENT_VERSION) return null;
  if (!isRecord(body.durable_messages)) return null;
  if (body.durable_messages.version !== DURABLE_MESSAGES_VERSION) return null;
  if (body.durable_messages.min_client_version !== MINIMUM_CHAT_CLIENT_VERSION) return null;
  if (!isRecord(body.conversations)) return null;
  if (body.conversations.version !== DURABLE_MESSAGES_VERSION || body.conversations.enabled !== true) return null;
  if (!isExactTryOnSelection(body.try_on_selection)) return null;
  return { version: DURABLE_MESSAGES_VERSION, minClientVersion: MINIMUM_CHAT_CLIENT_VERSION };
}

/**
 * The honest tri-state for the external-store message runtime: enabled,
 * update-required (the compiled Client is below the v2 minimum) or unavailable.
 */
export function durableMessagesGate(body: unknown, clientVersion: number): CapabilityGate {
  const capability = parseDurableMessagesCapability(body);
  if (capability === null) return 'unavailable';
  if (!Number.isSafeInteger(clientVersion) || clientVersion < 0) return 'unavailable';
  return clientVersion >= capability.minClientVersion ? 'enabled' : 'update-required';
}
