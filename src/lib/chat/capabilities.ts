// The #554 clean-room capability gates, out of `GET /chat/capabilities`.
//
// - `conversations: {version: 1, enabled: true}` is the app-shell layer gate;
// - `durable_messages: {version: 1, min_client_version: N}` is the new message
//   runtime gate. Missing/malformed/wrong-version or a compiled Client below the
//   minimum keeps the honest unavailable/update state — never an old transcript
//   reader;
// - `try_on_selection: {version: 1, min_client_version: N}` gates the #529
//   StartVtoSelectionDialog chooser.
//
// The existing `image_input` / `image_output` members are parsed by
// `parseChatCapabilities` in image-service.ts and remain required there.

/** The only contract version this Client understands. */
export const TRY_ON_SELECTION_VERSION = 1;
export const DURABLE_MESSAGES_VERSION = 1;
export const CHAT_PROTOCOL = 'durable-messages-v1';
export const CHAT_MIN_CLIENT_VERSION = 26;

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

function minimumClientVersion(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

/**
 * Parses the `try_on_selection` member out of the whole capabilities body.
 * Unknown extra members are ignored; the two contract fields must be exact.
 */
export function parseTryOnSelectionCapability(body: unknown): TryOnSelectionCapability | null {
  if (!isRecord(body)) return null;
  const raw = body.try_on_selection;
  if (!isRecord(raw)) return null;
  if (raw.version !== TRY_ON_SELECTION_VERSION) return null;
  const min = minimumClientVersion(raw.min_client_version);
  if (min === null) return null;
  return { version: TRY_ON_SELECTION_VERSION, minClientVersion: min };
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

/** Parses `durable_messages: {version, min_client_version}` out of the body. */
export function parseDurableMessagesCapability(body: unknown): DurableMessagesCapability | null {
  if (!isRecord(body)) return null;
  const raw = body.durable_messages;
  if (!isRecord(raw)) return null;
  if (raw.version !== DURABLE_MESSAGES_VERSION) return null;
  const min = minimumClientVersion(raw.min_client_version);
  if (min === null) return null;
  return { version: DURABLE_MESSAGES_VERSION, minClientVersion: min };
}

/**
 * The honest tri-state for the new message runtime: enabled, update-required
 * (the compiled Client is below the advertised minimum) or unavailable.
 */
export function durableMessagesGate(body: unknown, clientVersion: number): CapabilityGate {
  const capability = parseDurableMessagesCapability(body);
  if (capability === null) return 'unavailable';
  if (!Number.isSafeInteger(clientVersion) || clientVersion < 0) return 'unavailable';
  return clientVersion >= capability.minClientVersion ? 'enabled' : 'update-required';
}

/** The protocol and minimum-client fields the exact JSON also carries. */
export function isDurableChatProtocol(body: unknown): boolean {
  return isRecord(body)
    && body.chat_protocol === CHAT_PROTOCOL
    && body.min_client_version === CHAT_MIN_CLIENT_VERSION;
}
