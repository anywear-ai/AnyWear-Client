import { createContext, useContext } from 'react';

/**
 * Answers one original child approval gate by its existing approval id.
 *
 * The task card renders the unchanged official ToolFallback for the original
 * nested gated call in its action area, outside the read-only transcript; this
 * binding reaches the same AG-UI approval responder (`respondToToolApproval`)
 * the root gate uses.
 */
export type ChildGateResponder = (
  approvalId: string,
  response: { approved: boolean; reason?: string; text?: string },
) => Promise<void>;

export const ChildGateApprovalContext = createContext<ChildGateResponder | null>(null);

export function useChildGateApproval(): ChildGateResponder | null {
  return useContext(ChildGateApprovalContext);
}
