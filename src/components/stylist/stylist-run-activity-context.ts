import { createContext, useContext } from 'react';

/**
 * What the Client currently knows about the delegated run's transport and
 * terminal truth (#509). It is app-owned state only: no new event, history
 * field, server status or official TaskCard state.
 *
 *   * `live` — no transport unknown and no authoritative failure; the task
 *     card derives its state from the runtime's own message data.
 *   * `reconnecting` — the transport dropped (the pinned runtime synthesized
 *     RUN_ERROR) or an authoritative read was unreachable / `unknown`. A task
 *     with no result and no pending gate must read `Working` + `Reconnecting…`;
 *     the synthetic runtime error is never shown as a failure.
 *   * `active` — an authoritative read says the run is nonterminal active
 *     (`running` / `waiting_children`) and the visible reply is its rebuilt
 *     view. A no-result task is `Working` + `Reconnecting…`, unless the rebuilt
 *     content itself proves a child failure/cancellation.
 *   * `failed` — an authoritative terminal failed run (terminal RUN_ERROR or
 *     run status `failed`). A no-result task reads `Couldn’t finish`.
 */
export type StylistRunTruth = 'live' | 'reconnecting' | 'active' | 'failed';

export const StylistRunTruthContext = createContext<StylistRunTruth>('live');

export function useStylistRunTruth(): StylistRunTruth {
  return useContext(StylistRunTruthContext);
}

/**
 * The child-run failures the run’s journal’s `SUBAGENT_ERROR` events (or a
 * live `SUBAGENT_ERROR` wire event) authoritatively published, keyed by child
 * run id. A nested `incomplete/error` message whose id+message pair is not in
 * this map is not a child failure: after a dropped stream the pinned runtime
 * marks the child incomplete/error with its *synthetic transport* error text
 * (for example `network connection dropped`), and that must never render as
 * the card’s inline child error.
 *
 * `null` means no provider is mounted (component harness): trust the message
 * statuses as before.
 */
export const StylistChildErrorContext = createContext<ReadonlyMap<string, string | undefined> | null>(null);

export function useStylistAuthoritativeChildErrors(): ReadonlyMap<string, string | undefined> | null {
  return useContext(StylistChildErrorContext);
}
