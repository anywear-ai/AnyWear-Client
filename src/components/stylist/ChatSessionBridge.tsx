"use client";

import { useEffect } from 'react';

import { activateChatSubjectFromSession } from '../../lib/chat/chat-session-reset';
import { refreshChatCapabilities } from '../../store/chatCapabilityStore';
import { useAuthStore } from '../../store/authStore';

/**
 * Signed-in chat-session bootstrapping: resolves the access-token subject (the
 * per-subject v4 store boundary) and reads the additive conversations
 * capability that is the required enablement gate for the #517 summoned layer.
 * Renders nothing.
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

  // The capability is the required gate at every capability state. Re-read on
  // focus and when the document becomes visible so an enabled session can be
  // downgraded (and retried) instead of keeping the launcher/layer exposed on a
  // stale answer. The store's generation guard drops late old-subject reads.
  useEffect(() => {
    const refresh = () => { void refreshChatCapabilities(); };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return null;
}
