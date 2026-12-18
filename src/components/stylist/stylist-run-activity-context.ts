import { createContext, useContext } from 'react';

/**
 * Whether the latest authoritative read of the current durable run says the run
 * is still active (nonterminal `running` / `waiting_children`) and the visible
 * reply is a rebuilt view of it.
 *
 * A rebuilt journal view cannot prove that a delegated task finished: the
 * unattached-action settlement drops the requires-action state (so no local
 * Allow/Deny is offered for a gate the Agent would refuse) and the journal
 * fold carries no terminal subagent outcome. While this is true a task card
 * whose task call has no result must not read "Done"; it shows the honest
 * reconnecting state until an authoritative state resolves it.
 */
export const StylistRunActivityContext = createContext(false);

export function useStylistActiveRun(): boolean {
  return useContext(StylistRunActivityContext);
}
