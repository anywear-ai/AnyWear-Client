import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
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
}

export default function BasePhotoSelector({ selectedPhotoId, onSelect, onUploaded }: BasePhotoSelectorProps) {
  const queryClient = useQueryClient();
  const libraryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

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

    setIsUploading(true);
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
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {[1, 2, 3].map((i) => (
          <div key={i} className="animate-pulse bg-muted rounded-lg aspect-[3/4]" />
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
                onClick={() => libraryInputRef.current?.click()}
                disabled={isUploading}
                className="inline-flex items-center px-3 py-1.5 border border-border text-sm font-medium rounded-md text-muted-foreground bg-background hover:bg-muted focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-ring disabled:opacity-50"
              >
                <svg className="w-4 h-4 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
                {isUploading ? 'Uploading...' : 'Choose from library'}
              </Button>
              <Button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                disabled={isUploading}
                className="inline-flex items-center px-3 py-1.5 border border-border text-sm font-medium rounded-md text-muted-foreground bg-background hover:bg-muted focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-ring disabled:opacity-50"
              >
                <svg className="w-4 h-4 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h.93a2 2 0 001.66-.9l.82-1.2A2 2 0 0110.07 4h3.86a2 2 0 011.66.9l.82 1.2a2 2 0 001.66.9H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                Take photo
              </Button>
            </div>
            <Input
              ref={libraryInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={handleFileChange}
            />
            <Input
              ref={cameraInputRef}
              type="file"
              // `image/*` is the branch wry sends to ACTION_IMAGE_CAPTURE; with only
              // JPEG/PNG/WebP listed it opens the system file picker instead.
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={handleFileChange}
            />
          </>
        ) : (
          <>
            <Button
              type="button"
              onClick={() => libraryInputRef.current?.click()}
              disabled={isUploading}
              className="inline-flex items-center px-3 py-1.5 border border-border text-sm font-medium rounded-md text-muted-foreground bg-background hover:bg-muted focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-ring disabled:opacity-50"
            >
              <svg className="w-4 h-4 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              {isUploading ? 'Uploading...' : 'Upload'}
            </Button>
            <Input
              ref={libraryInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              onChange={handleFileChange}
            />
          </>
        )}
        {photoList.length > 0 && (
          <span className="text-xs text-muted-foreground">{photoList.length} photo{photoList.length !== 1 ? 's' : ''}</span>
        )}
      </div>
      {uploadError && (
        <p className="mb-3 text-sm text-destructive" role="alert">{uploadError}</p>
      )}

      {photoList.length === 0 ? (
        <div className="bg-muted rounded-lg border-2 border-dashed border-border p-6 text-center">
          <svg className="mx-auto h-10 w-10 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          <p className="mt-2 text-sm text-muted-foreground">Upload your first mannequin photo to get started</p>
        </div>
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
              className={`relative group overflow-hidden rounded-xl border transition-colors ${
                selectedPhotoId === photo.id
                  ? 'border-primary ring-1 ring-ring'
                  : 'border-border hover:border-border'
              }`}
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
                <Button
                  type="button"
                  aria-pressed={selectedPhotoId === photo.id}
                  aria-label={`${selectedPhotoId === photo.id ? 'Selected' : 'Select'} base photo ${index + 1}${photo.isDefault ? ', default' : ''}${isSystemPhoto ? ', shared system photo' : ''}`}
                  onClick={() => onSelect(photo.id)}
                  disabled={deletingId === photo.id}
                  className="block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed"
                >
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
                  <span className="absolute left-2 top-2 rounded-full bg-background/95 px-2 py-1 text-xs font-medium text-muted-foreground shadow-sm">
                    {kindLabel}{selectedPhotoId === photo.id ? ' · Selected' : ''}
                  </span>
                </Button>
                {photo.isDefault && (
                  <span className="sr-only">Default photo</span>
                )}
                <div
                  data-testid="base-photo-actions"
                  className={`absolute inset-x-0 bottom-0 p-2 transition-opacity ${
                    confirming
                      ? 'bg-foreground/60 opacity-100'
                      : 'bg-gradient-to-t from-foreground/60 to-transparent opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100'
                  }`}
                >
                  {confirming ? (
                    <div className="flex flex-col gap-1">
                      <p className="text-center text-xs font-medium text-primary-foreground">Delete this base photo?</p>
                      <Button
                        type="button"
                        onClick={() => handleConfirmDelete(photo.id)}
                        disabled={deletePending}
                        className="w-full rounded bg-destructive px-2 py-1 text-xs text-primary-foreground hover:bg-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-background disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {deletingId === photo.id ? 'Removing…' : 'Yes, Delete'}
                      </Button>
                      <Button
                        type="button"
                        ref={cancelButtonRef}
                        onClick={() => handleCancelConfirm(photo.id)}
                        disabled={deletePending}
                        className="w-full rounded bg-background px-2 py-1 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <div className="flex justify-center gap-1">
                      {!photo.isDefault && (
                        <Button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); handleSetDefault(photo.id); }}
                          disabled={deletingId === photo.id}
                          aria-label="Set this photo as default"
                          className="rounded bg-background px-2 py-1 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          Set Default
                        </Button>
                      )}
                      {!isSystemPhoto && (
                        <Button
                          type="button"
                          ref={(node) => {
                            if (node) deleteButtonRefs.current.set(photo.id, node);
                            else deleteButtonRefs.current.delete(photo.id);
                          }}
                          onClick={(e) => { e.stopPropagation(); handleStartConfirm(photo.id); }}
                          disabled={deletePending}
                          aria-label="Delete this base photo"
                          className="rounded bg-destructive px-2 py-1 text-xs text-primary-foreground hover:bg-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-background disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          <svg className="w-3 h-3 inline mr-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                          </svg>
                          Delete
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {deleteFailure?.photoId === photo.id && (
                <p role="alert" className="px-2 py-1.5 text-xs text-destructive">{deleteFailure.message}</p>
              )}
            </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
