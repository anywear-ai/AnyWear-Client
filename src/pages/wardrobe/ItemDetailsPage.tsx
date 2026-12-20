import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { Spinner } from '@/components/ui/spinner';
import { useGetWardrobeItemsId } from '@/api/endpoints/wardrobe/wardrobe';
import { getErrorMessage, getHttpStatus } from '@/lib/errors';
import { observedRoutePredecessor, popObservedRoute } from '@/mobile/routeHistory';
import { ItemDetailsEditor } from './ItemDetailsModal';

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
 * Phone full-page Item Details. The record is resolved by id through the
 * existing generated read, never from a selected-object router snapshot, so a
 * refresh or direct load keeps the same loading / error / not-found states as a
 * card-opened view. Desktop card activation still uses the local Dialog.
 */
export default function ItemDetailsPage() {
  const { itemId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [retagNotice, setRetagNotice] = useState(false);
  const query = useGetWardrobeItemsId(itemId, { query: { enabled: itemId.length > 0, retry: false } });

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
