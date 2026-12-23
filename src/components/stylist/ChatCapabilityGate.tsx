import { Navigate } from 'react-router-dom';

import { refreshChatCapabilities, useChatCapabilityStore } from '@/store/chatCapabilityStore';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { COARSE_TARGET } from '@/mobile/touch';

/**
 * The signed-in capability gate for the Stylist layer.
 *
 * `GET /chat/capabilities` is the required enablement gate. There is no legacy
 * single-thread page or route fallback: before the read settles the shell
 * shows a non-chat checking state, and an absent, false, unsupported or failed
 * capability shows an honest non-chat unavailable state whose Refresh re-reads
 * the capability. No launcher, layer, Thread or chat query is mounted here.
 */
export default function ChatCapabilityGate() {
  const loaded = useChatCapabilityStore((state) => state.loaded);
  const loading = useChatCapabilityStore((state) => state.loading);
  const conversationsEnabled = useChatCapabilityStore((state) => state.conversationsEnabled);

  if (loaded && conversationsEnabled) return <Navigate to="/dashboard" replace />;

  if (!loaded) {
    return (
      <div
        data-slot="chat-capability-gate"
        data-state="checking"
        className="flex min-h-0 flex-1 items-center justify-center p-4"
      >
        <div role="status" aria-live="polite" className="flex flex-col items-center gap-2 text-center">
          <Spinner aria-hidden="true" />
          <h1 className="text-lg font-semibold">Checking Stylist…</h1>
          <p className="text-muted-foreground text-sm">Checking whether Stylist is available for this account.</p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-slot="chat-capability-gate"
      data-state="unavailable"
      className="flex min-h-0 flex-1 items-center justify-center p-4"
    >
      <div role="group" aria-labelledby="chat-capability-unavailable-title" className="flex max-w-md flex-col items-start gap-2">
        <h1 id="chat-capability-unavailable-title" className="text-lg font-semibold">Stylist is unavailable</h1>
        <p className="text-muted-foreground text-sm">
          Stylist isn&apos;t available right now. Refresh to check again.
        </p>
        <Button
          type="button"
          variant="outline"
          className={COARSE_TARGET}
          disabled={loading}
          onClick={() => { void refreshChatCapabilities(); }}
        >
          Refresh
        </Button>
      </div>
    </div>
  );
}
