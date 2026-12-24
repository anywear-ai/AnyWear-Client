// The #529 explicit try-on selection capability.
//
// `GET /chat/capabilities` advertises the top-level member
// `try_on_selection: {version: 1, min_client_version: N}`. The app-owned
// summary/picker is additive UI beside the official approval: a missing,
// malformed, wrong-version or below-minimum advertisement fails closed and
// leaves the official ToolFallback Allow/Deny and legacy history untouched.

/** The only contract version this Client understands. */
export const TRY_ON_SELECTION_VERSION = 1;

export interface TryOnSelectionCapability {
  readonly version: typeof TRY_ON_SELECTION_VERSION;
  readonly minClientVersion: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
  const min = raw.min_client_version;
  if (typeof min !== 'number' || !Number.isSafeInteger(min) || min < 0) return null;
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
