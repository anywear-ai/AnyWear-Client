import { createContext, useContext } from 'react';

// The app-owned seam the session Thread composition uses to reach the
// newest-leaf Retry orchestrator and the destructive Edit confirmation
// without editing any vendored assistant-ui file. #528 removed the arbitrary
// whole-reply Refresh; `beginVerifiedRetry` only accepts the newest committed
// assistant reply and sends `retryTarget`.

export interface EditRequestInput {
  /** The thread message id of the user message being edited. */
  readonly messageId: string;
  /** The edit composer's current text. */
  readonly text: string;
}

export interface ReplyRefreshControls {
  /** Snapshot and start a Retry of `targetAssistantId` (newest leaf only). */
  readonly beginVerifiedRetry: (targetAssistantId: string) => boolean;
  /** Whether `targetAssistantId` is the newest committed assistant reply now. */
  readonly canRetry: (targetAssistantId: string) => boolean;
  /** Whether the user message may currently be edited. */
  readonly canEdit: (messageId: string) => boolean;
  /** Open the destructive confirmation for one canonical user occurrence. */
  readonly requestEdit: (input: EditRequestInput) => void;
}

export const ReplyRefreshContext = createContext<ReplyRefreshControls | null>(null);

/** The controls, or `null` outside the summoned layer's session conversation composition. */
export function useReplyRefreshControls(): ReplyRefreshControls | null {
  return useContext(ReplyRefreshContext);
}
