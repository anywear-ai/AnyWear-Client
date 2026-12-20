import { Camera, Image as ImageIcon, Plus, Trash2 } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { Card, CardContent } from '@/components/ui/card';
import { Collapsible, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Item } from '@/components/ui/item';
import { Skeleton } from '@/components/ui/skeleton';
import { COARSE_TARGET } from '@/mobile/touch';
import { useAppMode } from '@/mobile/widthPolicy';
import { cn } from '@/lib/utils';
import { useState, useRef, useLayoutEffect, useEffect } from 'react';
import {
  useGetVtoBasePhotos,
  usePostVtoBasePhotosUpload,
  usePostVtoBasePhotosUploadUrl,
  usePatchVtoBasePhotosId,
  useDeleteVtoBasePhotosId,
} from '../../api/endpoints/vto/vto';
import CachedImage from '../CachedImage';
import { useQueryClient } from '@tanstack/react-query';
import { resolveImageContentType, uploadImageWithSignedPost, validateImageFile } from '../../lib/imageUpload';
import { prepareImageForUpload } from '../../lib/imagePreparation';
import { describeBasePhotoDeleteFailure } from '../../lib/basePhotoDeleteFailure';
import {
  basePhotoCacheKeys,
  fenceUnknownDelete,
  forgetBasePhotoImage,
  imageDeleteOutcome,
  reconcileDeletedResource,
} from '../../lib/imageCacheCleanup';
import { isAndroidApp } from '../../lib/platform';
import type { GetVtoBasePhotos200Item } from '../../api/model/getVtoBasePhotos200Item';

interface BasePhotoSelectorProps {
  selectedPhotoId: string | null;
  onSelect: (id: string | null) => void;
  onUploaded: (id: string) => void;
  /** True while a base-photo upload is unresolved; Step 3 keeps Next disabled until it settles. */
  onUploadingChange?: (uploading: boolean) => void;
  /** Phone Step 3 delegates the whole upload lifecycle to the session controller. */
  onUploadFile?: (file: File) => void;
  externalUploading?: boolean;
  externalUploadError?: string | null;
}

export default function BasePhotoSelector({
  selectedPhotoId,
  onSelect,
  onUploaded,
  onUploadingChange,
  onUploadFile,
  externalUploading,
  externalUploadError,
}: BasePhotoSelectorProps) {
  const isPhone = useAppMode() === 'phone';
  const queryClient = useQueryClient();
  const libraryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const uploading = externalUploading ?? isUploading;
  const errorText = externalUploadError ?? uploadError;

  // The delete confirmation is the card's own control, not a browser dialog: a
  // native dialog is never presented on the macOS desktop build and is not part
  // of the page's focus order anywhere.
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  // What the card is doing now, set before the request and cleared when it
  // settles. It is local state rather than `isPending && variables?.id` so the
  // same commit that disables the controls also names the card.
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteFailure, setDeleteFailure] = useState<{ photoId: string; message: string } | null>(null);

  const groupRef = useRef<HTMLDivElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const deleteButtonRefs = useRef(new Map<string, HTMLButtonElement>());
  const restoreDeleteFocusId = useRef<string | null>(null);
  const focusGroupOnClose = useRef(false);

  const { data: photos, isLoading } = useGetVtoBasePhotos();
  const { mutateAsync: reservePhotoUpload } = usePostVtoBasePhotosUploadUrl();
  const { mutateAsync: confirmPhotoUpload } = usePostVtoBasePhotosUpload();
  const { mutate: setDefault } = usePatchVtoBasePhotosId();
  const { mutate: deletePhoto } = useDeleteVtoBasePhotosId();

  // The delete confirmation replaces the action set, so it owns focus: Cancel on
  // open, and that card's Delete control again when the question closes. A
  // confirmed delete removes that control, so its card hands focus to the
  // selector's own group container instead of leaving it on the removed button.
  // The target is only focused once the request has settled, because the control
  // is disabled while it runs.
  useEffect(() => {
    if (confirmingId) {
      cancelButtonRef.current?.focus();
      return;
    }
    if (deletingId) return;
    if (focusGroupOnClose.current) {
      focusGroupOnClose.current = false;
      restoreDeleteFocusId.current = null;
      groupRef.current?.focus();
      return;
    }
    const restoreId = restoreDeleteFocusId.current;
    restoreDeleteFocusId.current = null;
    if (!restoreId) return;
    const control = deleteButtonRefs.current.get(restoreId);
    if (control) control.focus();
    else groupRef.current?.focus();
  }, [confirmingId, deletingId]);

  // The DELETE settles after the round trip, so the clear must compare against
  // the last committed selection, not the one captured when the request
  // started: a card clicked while the delete is in flight stays selected. This
  // ref is refreshed after every commit.
  const selectedPhotoIdRef = useRef(selectedPhotoId);
  useLayoutEffect(() => {
    selectedPhotoIdRef.current = selectedPhotoId;
  });

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    // The system camera returns no file when the user cancels, and the WebView
    // does not fire `change` at all: a chooser that produced nothing leaves the
    // page exactly as it was, with no hint to dismiss.
    if (!file) return;
    if (onUploadFile) {
      onUploadFile(file);
      input.value = '';
      return;
    }

    setIsUploading(true);
    onUploadingChange?.(true);
    setUploadError(null);
    try {
      validateImageFile(file);
      // Orientation, scale and JPEG encoding happen before the reservation, so
      // the declared content type and the posted bytes are the prepared file's.
      const prepared = await prepareImageForUpload(file);

      // Reserve, upload through the signed policy, then confirm. The photo only
      // exists after the confirmation has read the stored object, so it cannot
      // appear in the list before its bytes are there.
      const reservation = await reservePhotoUpload({
        data: { contentType: resolveImageContentType(prepared) },
      });

      if (!reservation.upload?.url) throw new Error('Failed to reserve the upload');
      await uploadImageWithSignedPost(reservation.upload, prepared);

      const photo = await confirmPhotoUpload({
        data: { reservationId: reservation.reservationId },
      });

      queryClient.invalidateQueries({ queryKey: ['/vto/base-photos'] as const });
      // The page decides whether the confirmed photo is adopted: it keeps the
      // provenance of the current selection, which this selector cannot see.
      if (photo.id) onUploaded(photo.id);
    } catch (err) {
      console.error('Failed to upload base photo:', err);
      setUploadError(err instanceof Error ? err.message : 'Failed to upload base photo');
    } finally {
      setIsUploading(false);
      onUploadingChange?.(false);
      input.value = '';
    }
  };

  const handleSetDefault = (id: string) => {
    setDefault({ id, data: { is_default: true } }, {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: ['/vto/base-photos'] as const });
      },
    });
  };

  // The row leaves the grid without a page reload: the page derives its
  // selection from this list, so trimming it keeps what renders and what can be
  // selected in agreement at the next commit, before the refetch lands.
  const removeDeletedRow = (id: string) => {
    if (selectedPhotoIdRef.current === id) onSelect(null);
    queryClient.setQueryData<GetVtoBasePhotos200Item[]>(
      ['/vto/base-photos'],
      (cached) => (Array.isArray(cached) ? cached.filter((photo) => photo.id !== id) : cached),
    );
    queryClient.invalidateQueries({ queryKey: ['/vto/base-photos'] as const });
    focusGroupOnClose.current = true;
    setConfirmingId(null);
  };

  const handleStartConfirm = (id: string) => {
    if (deletingId) return;
    restoreDeleteFocusId.current = null;
    // A new question replaces any sentence its card is still showing.
    setDeleteFailure((current) => (current?.photoId === id ? null : current));
    setConfirmingId(id);
  };

  const handleCancelConfirm = (id: string) => {
    if (deletingId) return;
    restoreDeleteFocusId.current = id;
    setConfirmingId(null);
  };

  const handleConfirmDelete = (id: string) => {
    // One confirmation issues exactly one DELETE, and nothing starts a second
    // while the first is in flight.
    if (deletingId) return;
    setDeleteFailure(null);
    setDeletingId(id);
    // The row names the image the card paints; the delete response does not.
    const imageId = (Array.isArray(photos) ? photos : []).find((photo) => photo.id === id)?.imageId ?? null;
    deletePhoto({ id }, {
      onSuccess: () => {
        void forgetBasePhotoImage(imageId);
        removeDeletedRow(id);
        // A successful DELETE is proof about this photo only, so only this
        // photo's fenced keys are reconciled; another resource's fence stays.
        void reconcileDeletedResource(basePhotoCacheKeys(imageId));
      },
      onError: (error) => {
        const failure = describeBasePhotoDeleteFailure(error);
        if (failure.refresh) {
          // A 404 is the row already being gone: the requested end state holds,
          // so the card leaves with the refreshed list and shows no sentence.
          void forgetBasePhotoImage(imageId);
          removeDeletedRow(id);
          return;
        }
        // No response at all may still have committed: fence the photo's key
        // instead of leaving a copy a late download could revive.
        if (imageDeleteOutcome(error) === 'unknown') {
          void fenceUnknownDelete(basePhotoCacheKeys(imageId));
        }
        if (failure.message) setDeleteFailure({ photoId: id, message: failure.message });
        restoreDeleteFocusId.current = id;
        setConfirmingId(null);
      },
      onSettled: () => setDeletingId(null),
    });
  };

  const photoList = Array.isArray(photos) ? photos : [];
  // The platform decides the entry set, once per render: the web build and the
  // desktop client offer one upload, and only the Android app offers the camera.
  const android = isAndroidApp();

  if (isLoading) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i}><span className="block aspect-[3/4]" /></Skeleton>
        ))}
      </div>
    );
  }

  // One DELETE is in flight at a time for the whole selector: it disables every
  // card's Delete and the open question's two answers. The deleting card also
  // loses its select and Set Default controls; other cards stay selectable.
  const deletePending = deletingId !== null;

  return (
    <div ref={groupRef} role="group" aria-label="Base photos" tabIndex={-1}>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        {android ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    className={COARSE_TARGET}
                onClick={() => libraryInputRef.current?.click()}
                disabled={uploading}
              >
                <Plus data-icon="inline-start" />
                {uploading ? 'Uploading...' : 'Choose from library'}
              </Button>
              <Button
                type="button"
                className={COARSE_TARGET}
                onClick={() => cameraInputRef.current?.click()}
                disabled={uploading}
              >
                <Camera data-icon="inline-start" />
                Take photo
              </Button>
            </div>
            <div className="hidden">
              <Input
                ref={libraryInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleFileChange}
              />
            </div>
            <div className="hidden">
              <Input
                ref={cameraInputRef}
                type="file"
                // `image/*` is the branch wry sends to ACTION_IMAGE_CAPTURE; with only
                // JPEG/PNG/WebP listed it opens the system file picker instead.
                accept="image/*"
                capture="environment"
                onChange={handleFileChange}
              />
            </div>
          </>
        ) : (
          <>
            <Button
              type="button"
              className={COARSE_TARGET}
              onClick={() => libraryInputRef.current?.click()}
              disabled={uploading}
            >
              <Plus data-icon="inline-start" />
              {uploading ? 'Uploading...' : 'Upload'}
            </Button>
            <div className="hidden">
              <Input
                ref={libraryInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={handleFileChange}
              />
            </div>
          </>
        )}
        {photoList.length > 0 && (
          <span className="text-xs text-muted-foreground">{photoList.length} photo{photoList.length !== 1 ? 's' : ''}</span>
        )}
      </div>
      {errorText && (
        <Alert variant="destructive">
          <AlertDescription>{errorText}</AlertDescription>
        </Alert>
      )}

      {photoList.length === 0 ? (
        <Card>
          <CardContent>
            <div className="flex flex-col items-center gap-2 text-center">
              <ImageIcon aria-hidden="true" className="text-muted-foreground" />
              <p className="text-sm text-muted-foreground">Upload your first mannequin photo to get started</p>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {photoList.map((photo, index) => {
            // `userId` is null exactly for the shared system photo. It can be the
            // effective default (the API flags the caller's pointer), so it renders
            // like any other photo except that it cannot be deleted.
            const isSystemPhoto = photo.userId === null;
            const kindLabel = photo.isDefault ? 'Default photo' : isSystemPhoto ? 'System photo' : 'Base photo';
            const confirming = confirmingId === photo.id;
            return (
            <article
              key={photo.id}
              className="relative overflow-hidden"
            >
              {/* The image and its action overlay share one positioned wrapper, so
                  the overlay's box ends with the image. The refusal sentence is a
                  sibling after this wrapper and never sits under that box. */}
              <div
                data-testid="base-photo-media"
                className="relative"
                onKeyDown={(event) => {
                  // Closing on Escape is new for this card: the focus convention is
                  // the history card's, but its confirmation has no key handling.
                  if (event.key !== 'Escape' || !confirming || deletePending) return;
                  event.stopPropagation();
                  restoreDeleteFocusId.current = photo.id;
                  setConfirmingId(null);
                }}
              >
                <Collapsible>
                  <CollapsibleTrigger
                    nativeButton={false}
                    disabled={deletingId === photo.id}
                    render={(
                      <Item
                        variant="outline"
                        aria-pressed={selectedPhotoId === photo.id}
                        aria-label={`${selectedPhotoId === photo.id ? 'Selected' : 'Select'} base photo ${index + 1}${photo.isDefault ? ', default' : ''}${isSystemPhoto ? ', shared system photo' : ''}`}
                        onClick={() => {
                          if (deletingId !== photo.id) onSelect(photo.id);
                        }}
                      />
                    )}
                  >
                    <div className="relative w-full">
                      {photo.url ? (
                        <CachedImage
                          src={photo.url}
                          cacheKey={`vto-base-${photo.imageId}`}
                          alt=""
                          className="aspect-[4/5] w-full object-cover"
                        />
                      ) : (
                        <div className="aspect-[4/5] w-full bg-muted" aria-hidden="true" />
                      )}
                      <span className="absolute left-2 top-2">
                        {kindLabel}{selectedPhotoId === photo.id ? ' · Selected' : ''}
                      </span>
                    </div>
                  </CollapsibleTrigger>
                </Collapsible>
                {photo.isDefault && (
                  <span className="sr-only">Default photo</span>
                )}
                <div
                  data-testid="base-photo-actions"
                  className={cn(
                    'flex flex-col gap-1 p-2',
                    isPhone ? 'static border-t' : 'absolute inset-x-0 bottom-0',
                  )}
                >
                  {confirming ? (
                    <div className="flex flex-col gap-1">
                      <p className={cn('text-center text-xs font-medium', isPhone ? 'text-foreground' : 'text-primary-foreground')}>Delete this base photo?</p>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className={COARSE_TARGET}
                        onClick={() => handleConfirmDelete(photo.id)}
                        disabled={deletePending}
                      >
                        {deletingId === photo.id ? 'Removing…' : 'Yes, Delete'}
                      </Button>
                      <Button
                        type="button"
                        ref={cancelButtonRef}
                        variant="outline"
                        size="sm"
                        className={COARSE_TARGET}
                        onClick={() => handleCancelConfirm(photo.id)}
                        disabled={deletePending}
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap justify-center gap-1">
                      {!photo.isDefault && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className={COARSE_TARGET}
                          onClick={(e) => { e.stopPropagation(); handleSetDefault(photo.id); }}
                          disabled={deletingId === photo.id}
                          aria-label="Set this photo as default"
                        >
                          Set Default
                        </Button>
                      )}
                      {!isSystemPhoto && (
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          className={COARSE_TARGET}
                          ref={(node) => {
                            if (node) deleteButtonRefs.current.set(photo.id, node);
                            else deleteButtonRefs.current.delete(photo.id);
                          }}
                          onClick={(e) => { e.stopPropagation(); handleStartConfirm(photo.id); }}
                          disabled={deletePending}
                          aria-label="Delete this base photo"
                        >
                          <Trash2 data-icon="inline-start" />
                          Delete
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {deleteFailure?.photoId === photo.id && (
                <Alert variant="destructive">
                  <AlertDescription>{deleteFailure.message}</AlertDescription>
                </Alert>
              )}
            </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
