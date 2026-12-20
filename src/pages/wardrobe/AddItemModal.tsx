import { useRef } from 'react';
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
import {
  statusBadgeVariant,
  statusLabel,
  taggingLabel,
  useWardrobePhotoUploader,
} from '../../hooks/useWardrobePhotoUploader';
import { isAndroidApp } from '../../lib/platform';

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

export default function AddItemModal({ isOpen, onClose, onSuccess, items, onItemsCreated }: Props) {
  const libraryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const uploader = useWardrobePhotoUploader({
    items,
    onItemsCreated,
    onSingleSuccess: onSuccess,
  });
  const {
    photos,
    isRunning,
    boundMessage,
    duplicateMessage,
    uploadFailure,
    itemStatusById,
    settled,
    completedCount,
    progressValue,
    summary,
    showRetry,
    primaryLabel,
  } = uploader;

  function handleClose() {
    uploader.cancelRun();
    onClose();
  }

  // The platform, never the window width, decides whether the dialog offers the
  // Android pair or the web build's one upload entry.
  const android = isAndroidApp();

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
        <form id={formId} onSubmit={uploader.handleSubmit} className="flex flex-col gap-4">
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
                            uploader.addFiles(e.target.files);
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
                            uploader.addFiles(e.target.files);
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
                            uploader.addFiles(e.target.files);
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
                            onClick={() => uploader.removePhoto(photo.id)}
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
                onClick={uploader.handleRetryFailed}
              >
                Retry failed
              </Button>
            )}
          </div>

        </form>
    </ResponsiveOverlay>
  );
}
