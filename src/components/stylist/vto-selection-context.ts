import { createContext, useContext } from 'react';

import type { VtoSelectionRequest } from '../../lib/chat/vto-selection';

/** What the page did after a revision attempt (the dialog only needs the kind). */
export type VtoSelectionReviseOutcome =
  | { readonly kind: 'revised' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'lost' }
  | { readonly kind: 'invalid'; readonly message: string };

export interface VtoSelectionGate {
  readonly expiresAt: string | null;
}

/** A post-repaint focus request: the new/current gate's summary or the status line. */
export type VtoSelectionFocusRequest =
  | { readonly kind: 'gate'; readonly approvalId: string; readonly token: number }
  | { readonly kind: 'status'; readonly token: number };

export interface VtoSelectionContextValue {
  /** The parsed capability and the compiled Client version both allow the UI. */
  readonly enabled: boolean;
  /** The current pending tool-approval interrupts of the authoritative projection. */
  readonly currentGates: ReadonlyMap<string, VtoSelectionGate>;
  /**
   * Issue one non-decision selection revision and then re-read the current
   * journal/projection. It never decides, dispatches or paints optimistically.
   */
  readonly revise: (
    approvalId: string,
    selection: VtoSelectionRequest,
  ) => Promise<VtoSelectionReviseOutcome>;
  /** Set only after a 200/409/lost response has re-read the current projection. */
  readonly focusRequest: VtoSelectionFocusRequest | null;
  readonly consumeFocus: (token: number) => void;
  /** Announces a projection outcome through the page's live region. */
  readonly announce: (text: string) => void;
}

const DISABLED_VTO_SELECTION: VtoSelectionContextValue = {
  enabled: false,
  currentGates: new Map(),
  revise: async () => ({ kind: 'invalid', message: 'Selection changes are unavailable in this app version.' }),
  focusRequest: null,
  consumeFocus: () => undefined,
  announce: () => undefined,
};

export const VtoSelectionContext = createContext<VtoSelectionContextValue>(DISABLED_VTO_SELECTION);

export function useVtoSelection(): VtoSelectionContextValue {
  return useContext(VtoSelectionContext);
}
