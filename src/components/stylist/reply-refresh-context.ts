import { createContext, useContext } from 'react';

// The app-owned seam the official `Thread` composition prop
// `<Thread components={{ AssistantMessage }}>` uses to reach the whole-reply
// Refresh orchestrator without editing any vendored assistant-ui file.

export interface ReplyRefreshControls {
  /**
   * Snapshot the visible branch and reload `targetAssistantId` through the
   * public `message.reload({ runConfig })` seam. Returns whether a refresh
   * started.
   */
  readonly beginVerifiedRefresh: (
    targetAssistantId: string,
    reload: (targetAssistantId: string) => void,
  ) => boolean;
}

export const ReplyRefreshContext = createContext<ReplyRefreshControls | null>(null);

/** The controls, or `null` outside the summoned layer's session conversation composition. */
export function useReplyRefreshControls(): ReplyRefreshControls | null {
  return useContext(ReplyRefreshContext);
}
