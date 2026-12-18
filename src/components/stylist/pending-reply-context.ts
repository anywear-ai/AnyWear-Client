import { createContext, useContext } from 'react';

/**
 * Transient in-memory classification of the one current pending reply slot.
 * It is rebuilt from each read/event and never persisted or sent as state.
 */
export interface PendingReplyDisplay {
  readonly identity: 'ordinary' | 'replacement' | 'unknown';
  readonly status: string;
  /** Canonical committed assistant ids; every other assistant is the pending slot. */
  readonly committedAssistantIds: ReadonlySet<string>;
}

export const PendingReplyContext = createContext<PendingReplyDisplay | null>(null);

export function usePendingReplyDisplay(): PendingReplyDisplay | null {
  return useContext(PendingReplyContext);
}

/** A known replacement's Deny performs the durable cancel, never a denial resume. */
export const PendingReplacementDenyContext = createContext<(() => void) | null>(null);
