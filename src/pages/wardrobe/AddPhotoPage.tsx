import { useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, X } from 'lucide-react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import { Card, CardContent } from '@/components/ui/card';
import { Empty } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item';
import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress';
import {
  statusBadgeVariant,
  statusLabel,
  taggingLabel,
  useWardrobePhotoUploader,
} from '@/hooks/useWardrobePhotoUploader';
import { useWardrobeList } from '@/hooks/useWardrobeList';
import { useWardrobeTaggingStream } from '@/hooks/useWardrobeTaggingStream';
import { isAndroidApp } from '@/lib/platform';
import { observedRoutePredecessor, popObservedRoute } from '@/mobile/routeHistory';
import { useRouteHistoryVersion } from '@/mobile/routeHistory';
import { isPhoneSurface } from '@/mobile/phoneOwnedPresentation';
import { useAppMode } from '@/mobile/widthPolicy';
import { routePathnameKey } from '@/mobile/pathname';

export const ADD_WARDROBE_PHOTO_PATH = '/wardrobe/add-photo';

const NO_FILE_NOTICE = 'No photo was added. Choose an image to upload to continue.';

/**
 * The dedicated phone Add wardrobe photo page.
 *
 * It reuses the desktop Add dialog's one uploader controller — validation,
 * presigned upload, confirmation, auto-tagging status, progress, failure and
 * retry all run through the same hook and batch runner. The platform chooses
 * the capture entry: Android offers the Tier A system camera input with the
 * exact `accept="image/*"` + `capture="environment"` pair, every phone context
 * always offers `Choose image to upload`, and other shells show no camera
 * control at all. No app-level permission, denial or availability state exists.
 */
function AddPhotoPageContent() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const {
    items: liveWardrobeItems,
    refetch: refetchWardrobe,
    notifyStreamState,
  } = useWardrobeList({});
  useWardrobeTaggingStream({
    items: liveWardrobeItems,
    refetch: refetchWardrobe,
    notifyStreamState,
  });
  const pathnameRef = useRef(routePathnameKey(pathname));
  const mountedRef = useRef(false);
  const libraryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const [noFileNotice, setNoFileNotice] = useState<string | null>(null);

  useEffect(() => {
    pathnameRef.current = routePathnameKey(pathname);
  }, [pathname]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const uploader = useWardrobePhotoUploader({
    items: liveWardrobeItems,
    onItemsCreated: () => {
      // A confirmed photo is an ordinary item: refresh the live list so its
      // tagging status can advance through the aggregate stream while the batch
      // stays on this page.
      void refetchWardrobe();
    },
    onSingleSuccess: () => {
      // The upload can settle after the page was left. Only a still-current
      // page performs the one normal return.
      if (!mountedRef.current) return;
      if (pathnameRef.current !== ADD_WARDROBE_PHOTO_PATH) return;
      if (observedRoutePredecessor() !== null) {
        // Warm: pop chronologically to the actual invoker (Wardrobe or wherever
        // centre Add was pressed). If the observer has no pop handler yet, fall
        // back to replacing rather than fabricating history.
        if (!popObservedRoute()) navigate('/wardrobe', { replace: true });
        return;
      }
      // Cold/direct: replace to Wardrobe — never push and never leave a Back.
      navigate('/wardrobe', { replace: true });
    },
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

  const android = isAndroidApp();
  const formId = 'add-photo-form';

  const chooseLibrary = (files: FileList | null) => {
    if (!files || files.length === 0) {
      setNoFileNotice(NO_FILE_NOTICE);
      return;
    }
    setNoFileNotice(null);
    uploader.addFiles(files);
  };

  const chooseCamera = (files: FileList | null) => {
    if (!files || files.length === 0) {
      // Tier A cannot tell cancellation, OS permission denial, a missing camera
      // and a picker fallback apart. The page only stays usable, cause-free.
      setNoFileNotice(NO_FILE_NOTICE);
      return;
    }
    setNoFileNotice(null);
    uploader.addFiles(files);
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <div>
        <p className="text-sm font-medium text-primary">Wardrobe</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Add wardrobe photo</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Upload a photo and AI will automatically tag the item with category, color, material, and more.
        </p>
      </div>

      <Card>
        <CardContent>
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
                          onClick={() => cameraInputRef.current?.click()}
                        >
                          <Camera data-icon="inline-start" />
                          <span>Take photo</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={isRunning}
                          onClick={() => libraryInputRef.current?.click()}
                        >
                          <ImagePlus data-icon="inline-start" />
                          <span>Choose image to upload</span>
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={isRunning}
                        onClick={() => libraryInputRef.current?.click()}
                      >
                        <ImagePlus data-icon="inline-start" />
                        <span>Choose image to upload</span>
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">PNG, JPG or WebP up to 30MB</p>
                </div>
              </Empty>

              {/* Hidden inputs: the exact Tier A camera input exists only in the
                  Android shell; every phone context keeps the upload input. */}
              <div className="hidden">
                <Input
                  ref={libraryInputRef}
                  id="add-photo-image"
                  type="file"
                  multiple
                  disabled={isRunning}
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => {
                    chooseLibrary(e.target.files);
                    e.target.value = '';
                  }}
                />
              </div>
              {android ? (
                <div className="hidden">
                  <Input
                    ref={cameraInputRef}
                    id="add-photo-camera"
                    type="file"
                    disabled={isRunning}
                    // `image/*` is the branch wry sends to ACTION_IMAGE_CAPTURE;
                    // with only JPEG/PNG/WebP listed it opens the file picker.
                    accept="image/*"
                    capture="environment"
                    onChange={(e) => {
                      chooseCamera(e.target.files);
                      e.target.value = '';
                    }}
                  />
                </div>
              ) : null}

              {noFileNotice && <p role="status" className="mt-2 text-sm text-muted-foreground">{noFileNotice}</p>}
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
                                <span className="block w-full min-w-0 truncate">{photo.file.name}</span>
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
                <Button type="button" variant="outline" onClick={uploader.handleRetryFailed}>
                  Retry failed
                </Button>
              )}
            </div>

            <Button type="submit" disabled={isRunning || photos.length === 0}>
              {primaryLabel}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * Phone-owned route entry. A desktop cold/direct load replaces into the existing
 * desktop flow (the Wardrobe Add Dialog); a phone-opened page widened within the
 * same open cycle keeps the phone presentation.
 */
export default function AddPhotoPage() {
  const appMode = useAppMode();
  const { pathname } = useLocation();
  useRouteHistoryVersion();
  if (!isPhoneSurface(pathname, appMode)) return <Navigate to="/wardrobe" replace />;
  return <AddPhotoPageContent />;
}
