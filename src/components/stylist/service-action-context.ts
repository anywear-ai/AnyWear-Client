import { createContext, useContext } from 'react';

import type { ServiceActionsClient } from '../../lib/chat/actions-api';
import type { VtoSelectionRequest } from '../../lib/chat/vto-selection';

/**
 * The conversation's Service action seam. `ServiceActionCard` reads/decides
 * through `actions` (Service REST), and `sendSelectionChoice` sends a new user
 * message with the visible `selection_choice` part through the normal
 * admission route and key. No runtime approval object is involved.
 */
export interface StylistActionContextValue {
  readonly actions: ServiceActionsClient;
  readonly refreshKey: number;
  readonly refresh: () => void;
  readonly selectionEnabled: boolean;
  readonly sendSelectionChoice: (selection: VtoSelectionRequest, parentMessageId: string) => Promise<void>;
}

export const StylistActionContext = createContext<StylistActionContextValue | null>(null);

export function useStylistAction(): StylistActionContextValue {
  const value = useContext(StylistActionContext);
  if (value === null) throw new Error('The service action card is missing its conversation provider');
  return value;
}
