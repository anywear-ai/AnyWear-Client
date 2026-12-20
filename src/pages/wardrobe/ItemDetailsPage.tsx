import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { Spinner } from '@/components/ui/spinner';
import { AppDialog } from '@/mobile/ResponsiveOverlay';
import { useGetWardrobeItemsId } from '@/api/endpoints/wardrobe/wardrobe';
import { getErrorMessage, getHttpStatus } from '@/lib/errors';
import type { SseConnectionState } from '@/lib/sse';
import { useWardrobeTaggingStream } from '@/hooks/useWardrobeTaggingStream';
import { observedRoutePredecessor, popObservedRoute, useRouteHistoryVersion } from '@/mobile/routeHistory';
import { isPhoneSurface } from '@/mobile/phoneOwnedPresentation';
import { useAppMode } from '@/mobile/widthPolicy';
import ItemDetailsModal, { ItemDetailsEditor } from './ItemDetailsModal';
import WardrobePage from './WardrobePage';

function PageFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <div>
        <p className="text-sm font-medium text-primary">Wardrobe</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Item Details</h1>
      </div>
      {children}
    </div>
  );
}

/**
 * Phone-owned route entry. Phone opens the full page; desktop cold/direct URLs
 * resolve the record and open the existing Dialog over Wardrobe, with the list
 * as the explicit fallback on close. The presentation is latched at entry.
 */
export default function ItemDetailsPage() {
  const appMode = useAppMode();
  const { pathname } = useLocation();
  useRouteHistoryVersion();
  if (isPhoneSurface(pathname, appMode)) return <PhoneItemDetailsPage />;
  return <DesktopItemDetailsPage />;
}

/**
 * Phone full-page Item Details. The record is resolved by id through the
 * existing generated read, never from a selected-object router snapshot, so a
 * refresh or direct load keeps the same loading / error / not-found states as a
 * card-opened view. Desktop card activation still uses the local Dialog.
 */
function PhoneItemDetailsPage() {
  const { itemId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [retagNotice, setRetagNotice] = useState(false);
  const query = useGetWardrobeItemsId(itemId, { query: { enabled: itemId.length > 0, retry: false } });
  const detailRefetchRef = useRef(query.refetch);
  useEffect(() => {
    detailRefetchRef.current = query.refetch;
  });
  const streamState = useRef({ opened: false, reconnecting: false });
  const notifyStreamState = useCallback((state: SseConnectionState) => {
    if (state === 'reconnecting') {
      streamState.current.reconnecting = true;
      return;
    }
    if (state === 'open') {
      const recovered = streamState.current.reconnecting;
      streamState.current.reconnecting = false;
      if (recovered || streamState.current.opened) void detailRefetchRef.current();
      streamState.current.opened = true;
      return;
    }
    if (state === 'closed') {
      streamState.current.opened = false;
      streamState.current.reconnecting = false;
    }
  }, []);
  // Phone Item Details keeps the desktop live tagging authority: the aggregate
  // stream advances this detail query through processing -> ready without reload.
  useWardrobeTaggingStream({
    items: query.data ? [query.data] : [],
    refetch: query.refetch,
    notifyStreamState,
  });

  const leave = () => {
    if (observedRoutePredecessor() !== null && popObservedRoute()) return;
    navigate('/wardrobe', { replace: true });
  };

  const item = query.data;
  if (query.isLoading && !item) {
    return (
      <PageFrame>
        <div className="py-12 text-center">
          <Spinner aria-label="Loading item" />
        </div>
      </PageFrame>
    );
  }

  if (!item) {
    const status = getHttpStatus(query.error);
    const notFound = status === 404;
    return (
      <PageFrame>
        {notFound ? (
          <Alert>
            <AlertDescription>This item no longer exists in your wardrobe.</AlertDescription>
          </Alert>
        ) : (
          <Alert variant="destructive">
            <AlertDescription>
              {getErrorMessage(query.error, 'The item could not be loaded. Try again.')}
            </AlertDescription>
            <Button type="button" variant="outline" onClick={() => { void query.refetch(); }}>
              Retry
            </Button>
          </Alert>
        )}
      </PageFrame>
    );
  }

  return (
    <>
      {retagNotice && (
        <div className="mx-auto mb-4 w-full max-w-3xl">
          <Alert role="status">
            <AlertDescription>Re-tagging started. Check back shortly.</AlertDescription>
          </Alert>
        </div>
      )}
      <ItemDetailsEditor
        key={item.id}
        item={item}
        isOpen
        surface="page"
        onClose={leave}
        onSuccess={() => {
          void queryClient.invalidateQueries({ queryKey: ['/wardrobe'] });
          void query.refetch();
        }}
        onDeleted={() => {
          void queryClient.invalidateQueries({ queryKey: ['/wardrobe'] });
          leave();
        }}
        onRetagStarted={() => {
          setRetagNotice(true);
          void queryClient.invalidateQueries({ queryKey: ['/wardrobe'] });
          void query.refetch();
        }}
      />
    </>
  );
}

/**
 * Desktop cold/direct Item Details: the existing Wardrobe list stays mounted in
 * the page region and the existing Item Details Dialog opens over it as soon as
 * the record resolves by id. Closing replaces to the list (no pushed entry, no
 * predecessor and therefore no fabricated Back history).
 */
function DesktopItemDetailsPage() {
  const { itemId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const query = useGetWardrobeItemsId(itemId, { query: { enabled: itemId.length > 0, retry: false } });
  const close = () => navigate('/wardrobe', { replace: true });
  const item = query.data;

  return (
    <>
      <WardrobePage />
      {!item && query.isLoading && (
        <AppDialog
          open
          onOpenChange={(open) => { if (!open) close(); }}
          title="Item Details"
        >
          <div className="py-8 text-center">
            <Spinner aria-label="Loading item" />
          </div>
        </AppDialog>
      )}
      {item && (
        <ItemDetailsModal
          key={item.id}
          item={item}
          isOpen
          onClose={close}
          onSuccess={() => {
            void queryClient.invalidateQueries({ queryKey: ['/wardrobe'] });
            close();
          }}
          onDeleted={() => {
            void queryClient.invalidateQueries({ queryKey: ['/wardrobe'] });
            close();
          }}
          onRetagStarted={() => {
            void queryClient.invalidateQueries({ queryKey: ['/wardrobe'] });
            close();
          }}
        />
      )}
      {!item && !query.isLoading && (
        <AppDialog
          open
          onOpenChange={(open) => { if (!open) close(); }}
          title="Item Details"
          footer={(
            <>
              <Button type="button" variant="outline" onClick={() => { void query.refetch(); }}>
                Retry
              </Button>
              <Button type="button" onClick={close}>Back to Wardrobe</Button>
            </>
          )}
        >
          <Alert variant={getHttpStatus(query.error) === 404 ? undefined : 'destructive'}>
            <AlertDescription>
              {getHttpStatus(query.error) === 404
                ? 'This item no longer exists in your wardrobe.'
                : getErrorMessage(query.error, 'The item could not be loaded. Try again.')}
            </AlertDescription>
          </Alert>
        </AppDialog>
      )}
    </>
  );
}
