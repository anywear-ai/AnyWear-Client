import { postVtoBasePhotosUpload, postVtoBasePhotosUploadUrl } from '@/api/endpoints/vto/vto';
import {
  resolveImageContentType,
  uploadImageWithSignedPost,
  validateImageFile,
} from '@/lib/imageUpload';
import { prepareImageForUpload } from '@/lib/imagePreparation';
import { queryClient } from '@/lib/queryClient';
import { isClientVersionRefused } from '@/store/clientVersionRefusalStore';
import {
  getFittingRoomSession,
  patchWizardDraft,
  patchWizardDraftIfEpoch,
} from './fittingRoomSession';

/**
 * One base-photo upload owned by the persistent Fitting Room session controller,
 * not by the Step 3 React tree. Leaving Step 3 (Back/hub navigation) cannot
 * abort the upload or lose its failure; every late write is bound to the draft
 * epoch that started it, so a room reset that replaces the draft is never
 * touched by the previous room's result.
 */
export async function startPhoneBasePhotoUpload(file: File): Promise<void> {
  const startDraft = getFittingRoomSession().draft;
  if (startDraft === null) return;
  const epoch = startDraft.epoch;
  patchWizardDraft({ basePhotoUploading: true, basePhotoUploadError: null });

  try {
    validateImageFile(file);
    const prepared = await prepareImageForUpload(file);
    const reservation = await postVtoBasePhotosUploadUrl({
      contentType: resolveImageContentType(prepared),
    });
    if (!reservation?.upload?.url) throw new Error('Failed to reserve the upload');
    await uploadImageWithSignedPost(reservation.upload, prepared);
    const photo = await postVtoBasePhotosUpload({ reservationId: reservation.reservationId });

    // The confirmed photo belongs to the user-level gallery, not to the room
    // draft that initiated the upload. Refresh it even when a room switch has
    // replaced the draft; only draft fields/selection stay epoch-bound.
    void queryClient.invalidateQueries({ queryKey: ['/vto/base-photos'] as const });
    const current = getFittingRoomSession().draft;
    if (current === null || current.epoch !== epoch) return;
    patchWizardDraftIfEpoch(epoch, {
      basePhotoUploading: false,
      basePhotoUploadError: null,
      // An explicit choice made while the upload was in flight wins; otherwise
      // the confirmed photo is adopted when it lands.
      ...(current.chosenBasePhotoId === null && photo.id ? { chosenBasePhotoId: photo.id } : {}),
    });
  } catch (error) {
    if (isClientVersionRefused()) {
      patchWizardDraftIfEpoch(epoch, { basePhotoUploading: false });
      return;
    }
    if (getFittingRoomSession().draft?.epoch !== epoch) return;
    patchWizardDraftIfEpoch(epoch, {
      basePhotoUploading: false,
      basePhotoUploadError: error instanceof Error ? error.message : 'Failed to upload base photo',
    });
  }
}
