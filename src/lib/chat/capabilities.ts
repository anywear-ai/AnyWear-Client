// The #559 durable-checkpoint capability gates, read out of
// `GET /chat/capabilities`.
//
// - `conversations: {version: 1, enabled: true}` is the app-shell layer gate;
// - `chat_protocol: "durable-checkpoint-v1"`, its top-level
//   `min_client_version` and the `durable_checkpoint` member advertise the
//   message protocol;
// - `checkpoint_memory: {version: 1, min_client_version: N}` is the durable
//   memory capability gate.
//
// A missing/malformed/wrong-protocol or wrong-version member, or a compiled
// Client below any advertised minimum, keeps the honest update/unavailable
// state. There is no old transcript reader and no `durable_messages` fallback.
//
// The existing `image_input` / `image_output` members are parsed by
// `parseChatCapabilities` in image-service.ts and remain required there.

/** The only contract versions this Client understands. */
export const TRY_ON_SELECTION_VERSION = 1;
export const DURABLE_CHECKPOINT_VERSION = 1;
export const CHECKPOINT_MEMORY_VERSION = 1;

/** The wire protocol name the Agent advertises for accepted-checkpoint history. */
export const DURABLE_CHECKPOINT_PROTOCOL = 'durable-checkpoint-v1';

export interface TryOnSelectionCapability {
  readonly version: typeof TRY_ON_SELECTION_VERSION;
  readonly minClientVersion: number;
}

export interface DurableCheckpointCapability {
  readonly version: typeof DURABLE_CHECKPOINT_VERSION;
  readonly minClientVersion: number;
}

export interface CheckpointMemoryCapability {
  readonly version: typeof CHECKPOINT_MEMORY_VERSION;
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

function parseVersionedCapability<T extends number>(
  member: unknown,
  version: T,
): { readonly version: T; readonly minClientVersion: number } | null {
  if (!isRecord(member)) return null;
  if (member.version !== version) return null;
  const min = minimumClientVersion(member.min_client_version);
  if (min === null) return null;
  return { version, minClientVersion: min };
}

/** Parses `durable_checkpoint: {version: 1, min_client_version}` out of the body. */
export function parseDurableCheckpointCapability(body: unknown): DurableCheckpointCapability | null {
  if (!isRecord(body)) return null;
  return parseVersionedCapability(body.durable_checkpoint, DURABLE_CHECKPOINT_VERSION);
}

/** Parses `checkpoint_memory: {version: 1, min_client_version}` out of the body. */
export function parseCheckpointMemoryCapability(body: unknown): CheckpointMemoryCapability | null {
  if (!isRecord(body)) return null;
  return parseVersionedCapability(body.checkpoint_memory, CHECKPOINT_MEMORY_VERSION);
}

export interface AdvertisedProtocol {
  readonly protocol: typeof DURABLE_CHECKPOINT_PROTOCOL;
  readonly minClientVersion: number;
}

/** Parses the top-level protocol name and its compiled-client floor. */
export function parseDurableCheckpointProtocol(body: unknown): AdvertisedProtocol | null {
  if (!isRecord(body)) return null;
  if (body.chat_protocol !== DURABLE_CHECKPOINT_PROTOCOL) return null;
  const min = minimumClientVersion(body.min_client_version);
  if (min === null) return null;
  return { protocol: DURABLE_CHECKPOINT_PROTOCOL, minClientVersion: min };
}

/**
 * The honest tri-state for the durable-checkpoint message runtime: enabled,
 * update-required (the compiled Client is below an advertised minimum) or
 * unavailable (protocol or capability missing / malformed / wrong version).
 */
export function checkpointMemoryGate(body: unknown, clientVersion: number): CapabilityGate {
  const protocol = parseDurableCheckpointProtocol(body);
  if (protocol === null) return 'unavailable';
  const durable = parseDurableCheckpointCapability(body);
  const memory = parseCheckpointMemoryCapability(body);
  if (durable === null || memory === null) return 'unavailable';
  if (!Number.isSafeInteger(clientVersion) || clientVersion < 0) return 'unavailable';
  const required = Math.max(protocol.minClientVersion, durable.minClientVersion, memory.minClientVersion);
  return clientVersion >= required ? 'enabled' : 'update-required';
}
