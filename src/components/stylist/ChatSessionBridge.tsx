"use client";

import { useEffect } from 'react';

import { activateChatSubjectFromSession } from '../../lib/chat/chat-session-reset';
import { refreshChatCapabilities, useChatCapabilityStore } from '../../store/chatCapabilityStore';
import { useAuthStore } from '../../store/authStore';

/**
 * Signed-in chat-session bootstrapping: resolves the access-token subject (the
 * per-subject v4 store boundary) and reads the additive conversations
 * capability that decides between the delivered `/stylist` surface and the
 * #517 summoned layer. Renders nothing.
 */
export default function ChatSessionBridge() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);

  useEffect(() => {
    if (!isAuthenticated) return undefined;
    let cancelled = false;
    void activateChatSubjectFromSession().then(() => {
      if (!cancelled) void refreshChatCapabilities();
    });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  // A capability that was absent/false (or a transient read failure) is retried
  // when the window regains focus; an enabled session is never downgraded.
  useEffect(() => {
    const onFocus = () => {
      const state = useChatCapabilityStore.getState();
      if (state.loaded && !state.conversationsEnabled) void refreshChatCapabilities();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  return null;
}
