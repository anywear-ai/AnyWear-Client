import { createContext, useContext } from 'react';
import type {
  ChatImagePreviewUrlResolver,
  ChatImageUrlResolver,
} from '../../lib/chat/image-service';

/** The page's chat-image Service client, shared by history hydration and the renderer. */
export const ChatImageServiceContext = createContext<
  ChatImageUrlResolver & Partial<ChatImagePreviewUrlResolver> | null
>(null);

export function useChatImageResolver(): ChatImageUrlResolver {
  const resolver = useContext(ChatImageServiceContext);
  if (resolver === null) throw new Error('The chat image renderer is missing its image Service provider');
  return resolver;
}

/** The preview-only rendition resolver on the same authenticated image client. */
export function useChatImagePreviewResolver(): ChatImagePreviewUrlResolver | null {
  const resolver = useContext(ChatImageServiceContext);
  if (resolver === null || typeof resolver.resolvePreviewUrls !== 'function') return null;
  return resolver as ChatImagePreviewUrlResolver;
}

/** The page-owned composer status the official `ComposerExtra` slot renders. */
export interface StylistComposerStatusValue {
  /** Whether the capability read has settled (successfully or not). */
  readonly capabilitiesLoaded: boolean;
  /** The `GET /chat/capabilities` answer, or null when it could not be read. */
  readonly capabilities: { readonly imageInput: { readonly available: boolean } } | null;
  /** The inline validation or upload message naming the broken bound. */
  readonly issue: string | null;
  /** Dismisses the inline validation message. */
  readonly dismissIssue: () => void;
  /** Reports an inline attachment message (including the official pre-accept refusal). */
  readonly reportIssue: (message: string) => void;
  /** Whether a failed attachment currently blocks the official Send control. */
  readonly onBlockingChange: (blocked: boolean) => void;
}

export const StylistComposerStatusContext = createContext<StylistComposerStatusValue | null>(null);

export function useStylistComposerStatus(): StylistComposerStatusValue {
  const status = useContext(StylistComposerStatusContext);
  if (status === null) throw new Error('The composer status is missing its page provider');
  return status;
}
