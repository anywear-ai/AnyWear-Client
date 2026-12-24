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

/**
 * The one inline picker currently revealed by the current gate's
 * `Change selection` trigger.
 *
 * The summoned layer owns the Escape order and listens in the capture phase,
 * before the picker's React handler can run. Registering the closer here lets
 * the layer make "collapse the open try-on selection picker and return focus
 * to Change selection" its first Escape step without a Dialog or a second
 * global listener.
 */
let activePickerClose: (() => void) | null = null;

/** Returns the cleanup that clears the registration only if it is still this picker. */
export function registerActiveVtoSelectionPicker(close: () => void): () => void {
  activePickerClose = close;
  return () => {
    if (activePickerClose === close) activePickerClose = null;
  };
}

/** Collapses the open inline picker (if any); true when it handled the step. */
export function closeActiveVtoSelectionPicker(): boolean {
  const close = activePickerClose;
  if (close === null) return false;
  close();
  return true;
}
