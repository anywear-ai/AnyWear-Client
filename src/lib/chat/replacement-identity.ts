// Server-authoritative replacement identity for the one-slot pending view (I+B).
//
// The descriptor is a read-only projection of the immutable admission record
// on the JSON run-events read. It is never persisted and is only used for the
// rendered pending presentation while a run is nonterminal. Absence, a wrong
// version or any malformed shape is the safe `unknown` fallback; it is never
// interpreted as an ordinary turn.

export interface ReplacementTarget {
  readonly anchor: string;
  readonly reply_run_id: string;
  readonly withhold_through_reply_run_id: string;
}

export type ReplacementDescriptor =
  | { readonly version: 1; readonly kind: 'ordinary'; readonly target: null }
  | { readonly version: 1; readonly kind: 'replacement'; readonly target: ReplacementTarget }
  | { readonly version: 1; readonly kind: 'unknown'; readonly target: null };

export const UNKNOWN_REPLACEMENT_DESCRIPTOR: ReplacementDescriptor = Object.freeze({
  version: 1,
  kind: 'unknown',
  target: null,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyText(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

const HISTORY_ANCHOR = /^history:([^:]+):([0-9]+)$/;

/**
 * Parses the wire `replacement` member defensively.
 *
 * Resolved replacement targets must be structurally consistent: the anchor is
 * the public deterministic id of a root step of the same run that owns the
 * whole visible reply, and both reply ids are non-empty. Active-branch
 * resolution is a separate validation against the canonical history.
 */
export function parseReplacementDescriptor(value: unknown): ReplacementDescriptor {
  if (!isRecord(value) || value.version !== 1) return UNKNOWN_REPLACEMENT_DESCRIPTOR;
  if (value.kind === 'ordinary' || value.kind === 'unknown') {
    return value.target === null
      ? { version: 1, kind: value.kind, target: null }
      : UNKNOWN_REPLACEMENT_DESCRIPTOR;
  }
  if (value.kind !== 'replacement' || !isRecord(value.target)) return UNKNOWN_REPLACEMENT_DESCRIPTOR;
  const anchor = nonEmptyText(value.target.anchor);
  const replyRunId = nonEmptyText(value.target.reply_run_id);
  const withholdThrough = nonEmptyText(value.target.withhold_through_reply_run_id);
  if (anchor === null || replyRunId === null || withholdThrough === null) {
    return UNKNOWN_REPLACEMENT_DESCRIPTOR;
  }
  const match = HISTORY_ANCHOR.exec(anchor);
  if (match === null || match[1] !== replyRunId) return UNKNOWN_REPLACEMENT_DESCRIPTOR;
  return {
    version: 1,
    kind: 'replacement',
    target: {
      anchor,
      reply_run_id: replyRunId,
      withhold_through_reply_run_id: withholdThrough,
    },
  };
}

/** A literal or structurally valid descriptor only; unresolved active targets become unknown below. */
export function isResolvedReplacement(
  descriptor: ReplacementDescriptor,
): descriptor is Extract<ReplacementDescriptor, { kind: 'replacement' }> {
  return descriptor.kind === 'replacement';
}

export interface ReplacementHistoryEntry {
  readonly runId: string;
  readonly message: { readonly id?: unknown; readonly role?: unknown };
}

export interface ReplacementWithheldRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Locates the old-branch canonical slice withheld from the rendered view for
 * an active replacement. The retained parent user (even when its CUSTOM row
 * shares the target reply's run id) precedes the first non-user target-reply
 * entry. The range runs through the last non-user entry of the declared
 * withhold boundary, including interleaved old-tail user rows. A retired tail
 * can also end in user-only rows: a later ordinary run may have admitted an
 * image-bearing CUSTOM user and then failed or been cancelled without a
 * visible reply, so its users still appear after the declared reply boundary.
 * When every entry after that boundary is a user row, those trailing old-tail
 * users are part of the withheld slice too. Any non-user row after the
 * boundary belongs to a newer visible run and leaves its surrounding rows
 * retained.
 */
export function replacementWithheldRange<Entry extends ReplacementHistoryEntry>(
  entries: readonly Entry[],
  target: ReplacementTarget,
): ReplacementWithheldRange | null {
  const targetFirst = entries.findIndex((entry) => (
    entry.runId === target.reply_run_id && entry.message.role !== 'user'
  ));
  if (targetFirst < 0) return null;
  const anchorIndex = entries.findIndex((entry, index) => (
    index >= targetFirst
    && entry.runId === target.reply_run_id
    && entry.message.role === 'assistant'
    && entry.message.id === target.anchor
  ));
  if (anchorIndex < 0) return null;
  let boundaryLast = -1;
  for (let index = targetFirst; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry.runId === target.withhold_through_reply_run_id && entry.message.role !== 'user') {
      boundaryLast = index;
    }
  }
  if (boundaryLast < targetFirst) return null;
  // A boundary that has only a user occurrence or no assistant reply is not a
  // visible reply run (activity-only steps cannot be the declared boundary).
  if (!entries.some((entry, index) => (
    index >= targetFirst
    && index <= boundaryLast
    && entry.runId === target.withhold_through_reply_run_id
    && entry.message.role === 'assistant'
  ))) return null;
  const trailingUsersOnly = entries.slice(boundaryLast + 1).every((entry) => (
    entry.message.role === 'user'
  ));
  return { start: targetFirst, end: trailingUsersOnly ? entries.length - 1 : boundaryLast };
}

/**
 * Active/nonterminal validation against the canonical active branch. Terminal
 * reads settle from immutable admission data and are deliberately ignored for
 * presentation before this validation is applied.
 */
export function resolveActiveReplacementDescriptor<Entry extends ReplacementHistoryEntry>(
  descriptor: ReplacementDescriptor,
  entries: readonly Entry[],
): ReplacementDescriptor {
  if (descriptor.kind !== 'replacement') return descriptor;
  return replacementWithheldRange(entries, descriptor.target) === null
    ? UNKNOWN_REPLACEMENT_DESCRIPTOR
    : descriptor;
}

/** The canonical non-user entries in the old-branch slice to withhold from view. */
export function replacementWithheldEntries<Entry extends ReplacementHistoryEntry>(
  entries: readonly Entry[],
  range: ReplacementWithheldRange,
): readonly Entry[] {
  return entries.slice(range.start, range.end + 1);
}
