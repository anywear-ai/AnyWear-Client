import { createContext, useContext } from 'react';

import type { AgentActionsClient } from '../../lib/chat/actions-api';
import type { AllowServiceExecutor } from '../../lib/chat/service-allow';

/**
 * The conversation's action-card seam. `StylistActionCard` records Deny/Allow
 * intent through the Agent (`actions`), then executes only the frozen Allow
 * request directly against the existing Service (`serviceAllow`) with the
 * owner's current in-memory bearer. No runtime approval object is involved.
 */
export interface StylistActionContextValue {
  readonly conversationId: string;
  readonly actions: AgentActionsClient;
  readonly serviceAllow: AllowServiceExecutor;
  /** Re-reads accepted history after a durable transition; never sends Service requests. */
  readonly refreshHistory: () => void;
  /** Accepted default-branch message ids; cards elsewhere are read-only. */
  readonly actionableMessageIds: ReadonlySet<string>;
}

export const StylistActionContext = createContext<StylistActionContextValue | null>(null);

export function useStylistAction(): StylistActionContextValue {
  const value = useContext(StylistActionContext);
  if (value === null) throw new Error('The stylist action card is missing its conversation provider');
  return value;
}
