import { createContext, useContext } from 'react';

import type { ActionEffectsClient } from '../../lib/chat/action-effects-api';
import type { ChatActionStateInput, ChatMessageView } from '../../lib/chat/chat-session-api';
import type { VtoSelectionRequest } from '../../lib/chat/vto-selection';

/**
 * The conversation's execution seam for Agent-owned cards.
 *
 * Action parts and their local state are read from the pinned runtime's
 * message view. `saveActionState` persists only chat-local state through the
 * Agent message route; `effects` confirms/cancels/reads through the existing
 * Service execution endpoints. No runtime approval object is involved.
 */
export interface StylistActionContextValue {
  readonly effects: ActionEffectsClient;
  readonly selectionEnabled: boolean;
  readonly saveActionState: (
    assistantMessageId: string,
    input: ChatActionStateInput,
  ) => Promise<ChatMessageView>;
  readonly refreshHistory: () => Promise<void>;
  readonly sendSelectionChoice: (
    selection: VtoSelectionRequest,
    parentMessageId: string,
  ) => Promise<void>;
}

export const StylistActionContext = createContext<StylistActionContextValue | null>(null);

export function useStylistAction(): StylistActionContextValue {
  const value = useContext(StylistActionContext);
  if (value === null) throw new Error('The action card is missing its conversation provider');
  return value;
}
