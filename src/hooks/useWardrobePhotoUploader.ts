import { useEffect, useMemo, useRef, useState } from 'react';

import { usePostWardrobeUploadUrl, usePostWardrobeUpload } from '../api/endpoints/wardrobe/wardrobe';
import { uploadImageWithSignedPost, resolveImageContentType } from '../lib/imageUpload';
import {
  createBatchPhotos,
  planBatch,
  runBatch,
  type BatchPhoto,
  type BatchPhotoStatus,
  type BatchUploadDeps,
  type BatchRun,
} from '../lib/batchUpload';
import { isClientVersionRefused } from '../store/clientVersionRefusalStore';

export interface WardrobeUploaderItemStatus {
  id: string;
  taggingStatus: string;
  taggingErrorCode?: string | null;
}

export interface WardrobePhotoUploaderOptions {
  /** The page's live wardrobe items, so a created row can state its live tagging status. */
  items?: WardrobeUploaderItemStatus[];
  /** Called after each confirmation so the page can refresh its list. */
  onItemsCreated?: () => void;
  /**
   * A single-photo run settled with the one photo created. The desktop modal
   * closes; the phone capture page performs its one normal return. A multi-photo
   * run stays and reports its summary.
   */
  onSingleSuccess?: () => void;
}

export function statusBadgeVariant(status: BatchPhotoStatus): 'default' | 'secondary' | 'destructive' {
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

export function statusLabel(status: BatchPhotoStatus): string {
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
export function taggingLabel(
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

/**
 * The one wardrobe uploader controller shared by the desktop Add dialog and the
 * dedicated phone capture page. It owns the selected photos, the single batch
 * runner, validation feedback, progress, failure sentences and retry. Leaving
 * cancels queued unstarted photos and lets in-flight work settle; nothing ever
 * continues in a background uploader.
 */
export function useWardrobePhotoUploader({
  items,
  onItemsCreated,
  onSingleSuccess,
}: WardrobePhotoUploaderOptions) {
  const [photos, setPhotos] = useState<BatchPhoto[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [boundMessage, setBoundMessage] = useState<string | null>(null);
  const [duplicateMessage, setDuplicateMessage] = useState<string | null>(null);
  const [uploadFailure, setUploadFailure] = useState<string | null>(null);
  const runRef = useRef<BatchRun | null>(null);
  const onItemsCreatedRef = useRef(onItemsCreated);
  const onSingleSuccessRef = useRef(onSingleSuccess);

  const { mutateAsync: getUploadUrl } = usePostWardrobeUploadUrl();
  const { mutateAsync: confirmUpload } = usePostWardrobeUpload();

  useEffect(() => {
    onItemsCreatedRef.current = onItemsCreated;
    onSingleSuccessRef.current = onSingleSuccess;
  });

  // Unmounting stops photos that have not started and lets the in-flight ones
  // settle; it must never leave an unhandled rejection behind.
  useEffect(() => () => {
    runRef.current?.cancel();
  }, []);

  const itemStatusById = useMemo(() => {
    const map = new Map<string, { taggingStatus: string; taggingErrorCode?: string | null }>();
    for (const item of items ?? []) map.set(item.id, item);
    return map;
  }, [items]);

  const deps: BatchUploadDeps = {
    reserve: async (file) => {
      const reservation = await getUploadUrl({ data: { contentType: resolveImageContentType(file) } });
      return { reservationId: reservation.reservationId, upload: reservation.upload };
    },
    postBytes: (upload, file) => uploadImageWithSignedPost(upload, file),
    confirm: async (reservationId) => {
      const confirmation = await confirmUpload({ data: { reservationId } });
      // The merged contract's 202 body is a union: the `{reservationId}` branch
      // answers WardrobeUploadConfirmed, while `{source_image_id}` answers
      // WardrobeAddAccepted. This caller only sends the reservation branch.
      if (!('itemId' in confirmation)) throw new Error('Unexpected wardrobe upload confirmation');
      return { itemId: confirmation.itemId, taggingStatus: confirmation.taggingStatus };
    },
  };

  const addFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const incoming = Array.from(files);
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
    const targetCount = targets.length;
    const totalBeforeRun = photos.length;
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

    // One photo keeps the single-photo contract, on Retry as well: success is
    // the one normal return, a failure states its sentence in place.
    if (totalBeforeRun === 1 && targetCount === 1) {
      const settledPhoto = latest.get(targets[0]!.id);
      if (settledPhoto?.status === 'created') {
        onSingleSuccessRef.current?.();
      } else if (settledPhoto?.status === 'failed') {
        // The batch can settle after the page unmounted; a sentence written then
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

  return {
    photos,
    isRunning,
    boundMessage,
    duplicateMessage,
    uploadFailure,
    itemStatusById,
    settled,
    createdCount,
    failedCount,
    completedCount,
    progressValue,
    summary,
    showRetry,
    primaryLabel,
    addFiles,
    handleSubmit,
    handleRetryFailed,
    removePhoto,
    runPhotos,
    cancelRun: () => {
      runRef.current?.cancel();
    },
  };
}
