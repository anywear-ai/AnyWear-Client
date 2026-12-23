import { refreshChatCapabilities, useChatCapabilityStore } from '@/store/chatCapabilityStore';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { COARSE_TARGET } from '@/mobile/touch';

/**
 * The non-chat capability notice shown inside every signed-in Workbench route.
 *
 * `GET /chat/capabilities` is the required enablement gate for the Stylist
 * layer. Before the read settles (or while a re-read is in flight) the shell
 * shows a compact checking status. An absent, false, unsupported, failed or
 * lost capability shows the unavailable notice with an official Refresh
 * button that re-reads the capability. Workbench pages render and remain usable
 * alongside the notice; no launcher, layer, Thread, composer or legacy chat
 * page is mounted before the capability is enabled.
 */
export default function ChatCapabilityNotice() {
  const loaded = useChatCapabilityStore((state) => state.loaded);
  const loading = useChatCapabilityStore((state) => state.loading);
  const conversationsEnabled = useChatCapabilityStore((state) => state.conversationsEnabled);

  if (conversationsEnabled) return null;

  if (!loaded || loading) {
    return (
      <div
        data-slot="chat-capability-notice"
        data-state="checking"
        role="status"
        aria-live="polite"
        className="bg-muted/40 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-4 py-2 text-sm"
      >
        <Spinner aria-hidden="true" className="size-4" />
        <span className="font-medium">Checking Stylist…</span>
        <span className="text-muted-foreground">Checking whether Stylist is available for this account.</span>
      </div>
    );
  }

  return (
    <section
      data-slot="chat-capability-notice"
      data-state="unavailable"
      aria-label="Stylist availability"
      className="bg-muted/40 flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b px-4 py-2 text-sm"
    >
      <div role="status" aria-live="polite" className="flex min-w-0 flex-col">
        <p className="font-medium">Stylist is unavailable</p>
        <p className="text-muted-foreground">Stylist isn&apos;t available right now. Refresh to check again.</p>
      </div>
      <Button
        type="button"
        variant="outline"
        className={`shrink-0 ${COARSE_TARGET}`}
        onClick={() => { void refreshChatCapabilities(); }}
      >
        Refresh
      </Button>
    </section>
  );
}
