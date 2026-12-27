// The #559 durable-checkpoint capability gates, read out of
// `GET /chat/capabilities`.
//
// - `conversations: {version: 1, enabled: true}` is the app-shell layer gate;
// - `chat_protocol: "durable-checkpoint-v1"`, its top-level
//   `min_client_version` and the `durable_checkpoint` member advertise the
//   message protocol;
// - `checkpoint_memory: {version: 1, min_client_version: N}` is the durable
//   memory capability gate.
// - `structured_proposals: {version: 1, min_client_version: N}` is required:
//   a new Client refuses an old fence-producing Agent instead of accepting
//   fenced-JSON behavior.
// - `task_activity: {version: 1, min_client_version: N}` is additive for the
//   compact O7 child tool-activity rows; absence falls back to summary-only.
//
// A missing/malformed/wrong-protocol or wrong-version member, or a compiled
// Client below any advertised minimum, keeps the honest update/unavailable
// state. There is no old transcript reader and no `durable_messages` fallback.
//
// The existing `image_input` / `image_output` members are parsed by
// `parseChatCapabilities` in image-service.ts and remain required there.

/** The only contract versions this Client understands. */
export const DURABLE_CHECKPOINT_VERSION = 1;
export const CHECKPOINT_MEMORY_VERSION = 1;
export const STRUCTURED_PROPOSALS_VERSION = 1;
export const TASK_ACTIVITY_VERSION = 1;

/** The wire protocol name the Agent advertises for accepted-checkpoint history. */
export const DURABLE_CHECKPOINT_PROTOCOL = 'durable-checkpoint-v1';

export interface DurableCheckpointCapability {
  readonly version: typeof DURABLE_CHECKPOINT_VERSION;
  readonly minClientVersion: number;
}

export interface CheckpointMemoryCapability {
  readonly version: typeof CHECKPOINT_MEMORY_VERSION;
  readonly minClientVersion: number;
}
export interface StructuredProposalsCapability {
  readonly version: typeof STRUCTURED_PROPOSALS_VERSION;
  readonly minClientVersion: number;
}
export interface TaskActivityCapability {
  readonly version: typeof TASK_ACTIVITY_VERSION;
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

/** Parses `structured_proposals: {version: 1, min_client_version}` out of the body. */
export function parseStructuredProposalsCapability(body: unknown): StructuredProposalsCapability | null {
  if (!isRecord(body)) return null;
  return parseVersionedCapability(body.structured_proposals, STRUCTURED_PROPOSALS_VERSION);
}

/** Parses the additive `task_activity: {version: 1, min_client_version}` capability. */
export function parseTaskActivityCapability(body: unknown): TaskActivityCapability | null {
  if (!isRecord(body)) return null;
  return parseVersionedCapability(body.task_activity, TASK_ACTIVITY_VERSION);
}

function versionedCapabilityEnabled(
  capability: { readonly minClientVersion: number } | null,
  clientVersion: number,
): boolean {
  return capability !== null
    && Number.isSafeInteger(clientVersion)
    && clientVersion >= 0
    && clientVersion >= capability.minClientVersion;
}

/** Positive structured_proposals capability, usable by this compiled Client. */
export function structuredProposalsEnabled(body: unknown, clientVersion: number): boolean {
  return versionedCapabilityEnabled(parseStructuredProposalsCapability(body), clientVersion);
}

/** Positive task_activity capability; absence means summary-only TaskCard fallback. */
export function taskActivityEnabled(body: unknown, clientVersion: number): boolean {
  return versionedCapabilityEnabled(parseTaskActivityCapability(body), clientVersion);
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
  const proposals = parseStructuredProposalsCapability(body);
  if (durable === null || memory === null || proposals === null) return 'unavailable';
  if (!Number.isSafeInteger(clientVersion) || clientVersion < 0) return 'unavailable';
  const required = Math.max(
    protocol.minClientVersion,
    durable.minClientVersion,
    memory.minClientVersion,
    proposals.minClientVersion,
  );
  return clientVersion >= required ? 'enabled' : 'update-required';
}
