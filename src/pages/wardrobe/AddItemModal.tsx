import { useState, useRef, useMemo, useEffect } from 'react';
import { Camera, ImagePlus, X } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import { Empty } from '@/components/ui/empty';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress';
import { Input } from '@/components/ui/input';
import { ResponsiveOverlay } from '@/mobile/ResponsiveOverlay';
import { COARSE_TARGET } from '@/mobile/touch';
import { usePostWardrobeUploadUrl, usePostWardrobeUpload } from '../../api/endpoints/wardrobe/wardrobe';
import { uploadImageWithSignedPost, resolveImageContentType } from '../../lib/imageUpload';
import {
  createBatchPhotos,
  planBatch,
  runBatch,
  type BatchPhoto,
  type BatchPhotoStatus,
  type BatchUploadDeps,
  type BatchRun,
} from '../../lib/batchUpload';
import { isAndroidApp } from '../../lib/platform';
import { isClientVersionRefused } from '../../store/clientVersionRefusalStore';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  /**
   * The page's live wardrobe items. A created row reads its item's tagging status
   * from here, so the batch rides the page's existing polling and status stream
   * instead of adding an endpoint or a polling interval of its own.
   */
  items?: Array<{ id: string; taggingStatus: string; taggingErrorCode?: string | null }>;
  /** Called after each confirmation so the page can refresh its list. */
  onItemsCreated?: () => void;
}

function statusBadgeVariant(status: BatchPhotoStatus): 'default' | 'secondary' | 'destructive' {
  switch (status) {
    case 'queued':
      return 'default';
    case 'preparing':
    case 'reserving':
    case 'uploading':
    case 'confirming':
      return 'secondary';
    case 'created':
      return 'secondary';
    case 'failed':
      return 'destructive';
  }
}

function statusLabel(status: BatchPhotoStatus): string {
  switch (status) {
    case 'queued':
      return 'Queued';
    case 'preparing':
      return 'Preparing';
    case 'reserving':
      return 'Reserving';
    case 'uploading':
      return 'Uploading';
    case 'confirming':
      return 'Confirming';
    case 'created':
      return 'Created';
    case 'failed':
      return 'Failed';
  }
}

/** A created row states its item's live tagging status, code included when it failed. */
function taggingLabel(
  fallback: string | undefined,
  item: { taggingStatus: string; taggingErrorCode?: string | null } | undefined,
): string | null {
  const status = item?.taggingStatus ?? fallback;
  if (!status) return null;
  if (status === 'failed') {
    return item?.taggingErrorCode ? `Tagging failed (${item.taggingErrorCode})` : 'Tagging failed';
  }
  return `Tagging ${status}`;
}

export default function AddItemModal({ isOpen, onClose, onSuccess, items, onItemsCreated }: Props) {
  const [photos, setPhotos] = useState<BatchPhoto[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [boundMessage, setBoundMessage] = useState<string | null>(null);
  const [duplicateMessage, setDuplicateMessage] = useState<string | null>(null);
  // The single-photo upload's own failure sentence, rendered beside the summary
  // rather than raised as a host script dialog the shells differ on.
  const [uploadFailure, setUploadFailure] = useState<string | null>(null);
  const runRef = useRef<BatchRun | null>(null);
  const onItemsCreatedRef = useRef(onItemsCreated);
  const libraryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const { mutateAsync: getUploadUrl } = usePostWardrobeUploadUrl();
  const { mutateAsync: confirmUpload } = usePostWardrobeUpload();

  function handleClose() {
    runRef.current?.cancel();
    onClose();
  }

  useEffect(() => {
    onItemsCreatedRef.current = onItemsCreated;
  });

  // Closing the dialog stops photos that have not started and lets the in-flight
  // ones settle; unmounting must never leave an unhandled rejection behind.
  useEffect(() => () => {
    runRef.current?.cancel();
  }, []);

  const itemStatusById = useMemo(() => {
    const map = new Map<string, { taggingStatus: string; taggingErrorCode?: string | null }>();
    for (const item of items ?? []) map.set(item.id, item);
    return map;
  }, [items]);

  // The platform, never the window width, decides whether the dialog offers the
  // Android pair or the web build's one upload entry.
  const android = isAndroidApp();

  const deps: BatchUploadDeps = {
    reserve: async (file) => {
      const reservation = await getUploadUrl({ data: { contentType: resolveImageContentType(file) } });
      return { reservationId: reservation.reservationId, upload: reservation.upload };
    },
    postBytes: (upload, file) => uploadImageWithSignedPost(upload, file),
    confirm: async (reservationId) => {
      const confirmation = await confirmUpload({ data: { reservationId } });
      return { itemId: confirmation.itemId, taggingStatus: confirmation.taggingStatus };
    },
  };

  const addFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const incoming = Array.from(files);
    // The bound and the duplicate collapse run over the whole list, not just the
    // files this activation added: the camera appends one shot at a time.
    const plan = planBatch([...photos.map((photo) => photo.file), ...incoming]);
    const kept = new Set(plan.files);
    setPhotos((previous) => [
      ...previous.filter((photo) => kept.has(photo.file)),
      ...createBatchPhotos(incoming.filter((file) => kept.has(file))),
    ]);
    setBoundMessage(plan.message);
    setDuplicateMessage(plan.duplicateMessage);
  };

  const runPhotos = async (targets: BatchPhoto[]) => {
    if (targets.length === 0) return;
    const latest = new Map(targets.map((photo) => [photo.id, photo]));
    setIsRunning(true);
    // A new run replaces the previous one's sentence, so an old failure never
    // outlives the retry that answered it.
    setUploadFailure(null);
    const run = runBatch(targets, deps, (updated) => {
      latest.set(updated.id, updated);
      setPhotos((previous) => previous.map((photo) => (photo.id === updated.id ? updated : photo)));
      if (updated.status === 'created') onItemsCreatedRef.current?.();
    });
    runRef.current = run;
    try {
      await run.settled;
    } finally {
      runRef.current = null;
      setIsRunning(false);
    }
    if (run.cancelled) return;

    // One photo keeps the single-photo contract, on Retry as well: success closes
    // the dialog through onSuccess, a failure states its sentence in the dialog
    // and the dialog stays open.
    if (photos.length === 1 && targets.length === 1) {
      const settledPhoto = latest.get(targets[0].id);
      if (settledPhoto?.status === 'created') {
        onSuccess();
      } else if (settledPhoto?.status === 'failed') {
        // The batch can settle after the shell unmounted; a sentence written then
        // would paint over the blocking refusal screen, so the refusal guard
        // suppresses it.
        if (isClientVersionRefused()) return;
        setUploadFailure(`Failed to upload image: ${settledPhoto.error ?? 'Unknown error'}`);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isRunning || photos.length === 0) return;

    // Applied again at submit, not only at selection.
    const plan = planBatch(photos.map((photo) => photo.file));
    const kept = new Set(plan.files);
    const targets = photos.filter((photo) => kept.has(photo.file));
    if (targets.length !== photos.length) setPhotos(targets);
    setBoundMessage(plan.message);
    setDuplicateMessage(plan.duplicateMessage);
    await runPhotos(targets);
  };

  const handleRetryFailed = () => {
    if (isRunning) return;
    const targets = photos.filter((photo) => photo.status === 'failed');
    if (targets.length === 0) return;
    void runPhotos(targets);
  };

  const removePhoto = (id: string) => {
    const remaining = photos.filter((photo) => photo.id !== id);
    // The bound and duplicate messages describe the selection that produced the
    // list, so they are recomputed from the rows that remain; a message that no
    // longer applies is cleared instead of describing a photo the user removed.
    const plan = planBatch(remaining.map((photo) => photo.file));
    setPhotos(remaining);
    setBoundMessage(plan.message);
    setDuplicateMessage(plan.duplicateMessage);
  };

  const settled = photos.length > 0
    && photos.every((photo) => photo.status === 'created' || photo.status === 'failed');
  const createdCount = photos.filter((photo) => photo.status === 'created').length;
  const failedCount = photos.filter((photo) => photo.status === 'failed').length;
  const completedCount = createdCount + failedCount;
  const progressValue = settled ? 100 : photos.length > 0 ? (completedCount / photos.length) * 100 : 0;
  const summary = settled && photos.length > 1
    ? `${createdCount} item${createdCount === 1 ? '' : 's'} added, ${failedCount} failed`
    : null;
  const showRetry = settled && failedCount > 0;
  const primaryLabel = isRunning && photos.length === 1
    ? 'Uploading...'
      : photos.length > 1
        ? `Add ${photos.length} items`
        : 'Upload & Auto-Tag';
  const formId = 'add-wardrobe-item-form';
  return (
    <ResponsiveOverlay
      open={isOpen}
      onOpenChange={(open) => { if (!open) handleClose(); }}
      title="Add Wardrobe Item"
      description="Upload a photo and AI will automatically tag the item with category, color, material, and more."
      footer={(
        <>
          <Button
            type="button"
            variant="outline"
            onClick={handleClose}
            className={COARSE_TARGET}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={isRunning || photos.length === 0}
            className={COARSE_TARGET}
          >
            {primaryLabel}
          </Button>
        </>
      )}
    >
        <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div>
            <div className="text-sm font-medium">Image</div>
            <Empty>
              <div className="flex flex-col items-center gap-2 text-center">
                <ImagePlus aria-hidden="true" className="size-12 text-muted-foreground" />
                <div className="flex flex-wrap justify-center gap-2">
                  {android ? (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isRunning}
                        onClick={() => libraryInputRef.current?.click()}
                      >
                        <ImagePlus data-icon="inline-start" />
                        <span>Choose from library</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isRunning}
                        onClick={() => cameraInputRef.current?.click()}
                      >
                        <Camera data-icon="inline-start" />
                        <span>Take photo</span>
                      </Button>
                      <div className="hidden">
                        <Input
                          ref={libraryInputRef}
                          id="add-item-image"
                          type="file"
                          multiple
                          disabled={isRunning}
                          accept="image/jpeg,image/png,image/webp"
                          onChange={(e) => {
                            addFiles(e.target.files);
                            e.target.value = '';
                          }}
                        />
                      </div>
                      <div className="hidden">
                        <Input
                          ref={cameraInputRef}
                          id="add-item-camera"
                          type="file"
                          disabled={isRunning}
                          // `image/*` is what makes wry take the camera branch:
                          // with only JPEG/PNG/WebP listed it opens the file picker.
                          accept="image/*"
                          capture="environment"
                          onChange={(e) => {
                            addFiles(e.target.files);
                            e.target.value = '';
                          }}
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isRunning}
                        onClick={() => libraryInputRef.current?.click()}
                      >
                        <ImagePlus data-icon="inline-start" />
                        <span>Upload a file or take a photo</span>
                      </Button>
                      <div className="hidden">
                        <Input
                          ref={libraryInputRef}
                          id="add-item-image"
                          type="file"
                          multiple
                          disabled={isRunning}
                          accept="image/jpeg,image/png,image/webp"
                          onChange={(e) => {
                            addFiles(e.target.files);
                            e.target.value = '';
                          }}
                        />
                      </div>
                    </>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">PNG, JPG or WebP up to 30MB</p>
              </div>
            </Empty>

            {boundMessage && <p className="mt-2 text-sm text-muted-foreground">{boundMessage}</p>}
            {duplicateMessage && <p className="mt-1 text-sm text-muted-foreground">{duplicateMessage}</p>}

            {photos.length > 0 && (
              <ul aria-label="Added photos" className="mt-4 flex flex-col gap-2">
                {photos.map((photo) => {
                  const liveItem = photo.itemId ? itemStatusById.get(photo.itemId) : undefined;
                  const tagStatus = photo.status === 'created'
                    ? taggingLabel(photo.taggingStatus, liveItem)
                    : null;
                  return (
                    <li key={photo.id} data-status={photo.status}>
                      <Item variant="outline">
                        <ItemContent className="min-w-0">
                          <div data-bounded-title className="min-w-0 flex-1">
                            <ItemTitle className="w-full min-w-0">
                              <span className="block w-full min-w-0 truncate">
                                {photo.file.name}
                              </span>
                            </ItemTitle>
                          </div>
                          <ItemDescription>
                            <span className="flex flex-wrap items-center gap-2">
                              <Badge variant={statusBadgeVariant(photo.status)}>{statusLabel(photo.status)}</Badge>
                              {photo.status === 'created' && photo.itemId && (
                                <span>Item {photo.itemId}</span>
                              )}
                              {tagStatus && <span>{tagStatus}</span>}
                            </span>
                            {photo.status === 'failed' && photo.error && (
                              <span className="block text-destructive">{photo.error}</span>
                            )}
                          </ItemDescription>
                        </ItemContent>
                        <ItemActions className="shrink-0">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => removePhoto(photo.id)}
                            // While the batch runs, every row is one of the run's
                            // targets; removing it would leave the run uploading a
                            // photo the list no longer shows.
                            disabled={isRunning || photo.status === 'created'}
                            aria-label={`Remove ${photo.file.name}`}
                          >
                            <X aria-hidden="true" />
                          </Button>
                        </ItemActions>
                      </Item>
                    </li>
                  );
                })}
              </ul>
            )}

            {photos.length > 1 && (
              <Progress value={progressValue} aria-label="Photo processing progress">
                <ProgressLabel>{settled ? 'Photo processing complete' : 'Photos completed'}</ProgressLabel>
                <ProgressValue>{() => `${completedCount} of ${photos.length}`}</ProgressValue>
              </Progress>
            )}

            {summary && <p role="status" className="mt-2 text-sm text-muted-foreground">{summary}</p>}

            {uploadFailure && (
              <Alert variant="destructive">
                <AlertDescription>{uploadFailure}</AlertDescription>
              </Alert>
            )}

            {showRetry && (
              <Button
                type="button"
                variant="outline"
                onClick={handleRetryFailed}
              >
                Retry failed
              </Button>
            )}
          </div>

        </form>
    </ResponsiveOverlay>
  );
}
