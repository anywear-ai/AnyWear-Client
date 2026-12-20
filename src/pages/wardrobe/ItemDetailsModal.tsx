import { Plus, X } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Empty } from '@/components/ui/empty';
import { DialogClose } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Item, ItemMedia } from '@/components/ui/item';
import { Label } from '@/components/ui/label';
import {
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { TrackedSelect as Select } from '@/mobile/TrackedSelect';
import { useEffect, useState, useRef } from 'react';
import { usePatchWardrobeItemsId, usePostWardrobeItemsItemIdArchive, usePostWardrobeItemsItemIdRestore, usePostWardrobeItemsItemIdRetag } from '../../api/endpoints/wardrobe/wardrobe';
import { GetWardrobe200Item } from '../../api/model/getWardrobe200Item';
import type { PostWardrobeItemsIdUpload200 } from '../../api/model/postWardrobeItemsIdUpload200';
import type { PostWardrobeItemsIdUploadUrl200 } from '../../api/model/postWardrobeItemsIdUploadUrl200';
import CachedImage from '../../components/CachedImage';
import { AXIOS_INSTANCE } from '../../api/custom-instance';
import { resolveImageContentType, uploadImageWithSignedPost, validateImageFile } from '../../lib/imageUpload';
import { prepareImageForUpload } from '../../lib/imagePreparation';
import { getErrorMessage } from '../../lib/errors';
import { describeWardrobeItemLifecycleFailure } from '../../lib/wardrobeItemDeleteFailure';
import { getImageRendition, type ImageUrls } from '../../lib/image-utils';
import { isAndroidApp } from '../../lib/platform';
import { isClientVersionRefused } from '../../store/clientVersionRefusalStore';
import { AppDialog } from '@/mobile/ResponsiveOverlay';
import { useProtectedRouteLeave } from '@/mobile/navigationGuard';

/** #140's terminal code: the provider cannot decode the stored image format. */
const INPUT_IMAGE_UNSUPPORTED_FORMAT_CODE = 'input_image_unsupported_format';

interface Props {
  item: GetWardrobe200Item | null;
  isOpen: boolean;
  onClose: () => void;
  /** An update succeeded: the dialog's caller refreshes the list. */
  onSuccess: () => void;
  /**
   * The delete finished. `deleted` removes the row; `already-gone` additionally
   * states the removal in the page notice, because a `404` is not a failure.
   */
  onDeleted: (outcome: 'deleted' | 'already-gone') => void;
  /** A re-tag started: its message outlives this dialog in the page notice. */
  onRetagStarted: () => void;
}

/** One gallery entry as this editor holds it: the read's members plus its own draft flags. */
interface EditableImage {
  imageId: string;
  url: string | null;
  /** The signed rendition URLs the read delivered; a newly confirmed image has none yet. */
  urls?: ImageUrls | null;
  view: string | null;
  isPrimary: boolean;
}

interface StyleAttributeFields {
  color: string;
  material: string;
  design: string;
  fit: string;
  pattern: string;
  neckline: string;
  sleeveLength: string;
  pockets: string;
  hemline: string;
  vibe: string;
  brand: string;
}

function parseStyleAttributes(raw: unknown): StyleAttributeFields {
  const defaults: StyleAttributeFields = { color: '', material: '', design: '', fit: '', pattern: '', neckline: '', sleeveLength: '', pockets: '', hemline: '', vibe: '', brand: '' };
  if (!raw) return defaults;
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (typeof obj !== 'object' || !obj) return defaults;
    return {
      color: String(obj.color ?? ''), material: String(obj.material ?? ''), design: String(obj.design ?? ''),
      fit: String(obj.fit ?? ''), pattern: String(obj.pattern ?? ''), neckline: String(obj.neckline ?? ''),
      sleeveLength: String(obj.sleeveLength ?? ''), pockets: String(obj.pockets ?? ''), hemline: String(obj.hemline ?? ''),
      vibe: String(obj.vibe ?? ''), brand: String(obj.brand ?? ''),
    };
  } catch {
    return defaults;
  }
}

function parseWeatherTags(raw: unknown): string[] {
  if (!raw) return [];
  try {
    const arr = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(arr) ? arr.filter((t: unknown) => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

const ATTRIBUTE_FIELDS: { key: keyof StyleAttributeFields; label: string; placeholder: string }[] = [
  { key: 'color', label: 'Color', placeholder: 'e.g. Black, White' },
  { key: 'material', label: 'Material', placeholder: 'e.g. Cotton' },
  { key: 'design', label: 'Design', placeholder: 'e.g. Short-sleeve Pullover' },
  { key: 'fit', label: 'Fit', placeholder: 'e.g. Slim, Regular, Oversized' },
  { key: 'pattern', label: 'Pattern', placeholder: 'e.g. Solid, Striped, Floral' },
  { key: 'neckline', label: 'Neckline', placeholder: 'e.g. Crew Neck, V-Neck' },
  { key: 'sleeveLength', label: 'Sleeve Length', placeholder: 'e.g. Short, Long' },
  { key: 'pockets', label: 'Pockets', placeholder: 'e.g. No Pockets, Side Pockets' },
  { key: 'hemline', label: 'Hemline', placeholder: 'e.g. Straight' },
  { key: 'vibe', label: 'Vibe', placeholder: 'e.g. Casual, Formal' },
  { key: 'brand', label: 'Brand', placeholder: 'e.g. Nike' },
];

const VIEW_OPTIONS = ['', 'front', 'back', 'side', 'detail', 'tag'];

export default function ItemDetailsModal({ item, isOpen, onClose, onSuccess, onDeleted, onRetagStarted }: Props) {
  if (!item) return null;

  return (
    <ItemDetailsEditor
      key={item.id}
      item={item}
      isOpen={isOpen}
      onClose={onClose}
      onSuccess={onSuccess}
      onDeleted={onDeleted}
      onRetagStarted={onRetagStarted}
    />
  );
}

interface ItemDetailsEditorProps {
  item: GetWardrobe200Item;
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
  onDeleted: (outcome: 'deleted' | 'already-gone') => void;
  onRetagStarted: () => void;
  /** The desktop Dialog, or the phone full-page route surface reusing the same editor. */
  surface?: 'dialog' | 'page';
}

export function ItemDetailsEditor({
  item,
  isOpen,
  onClose,
  onSuccess,
  onDeleted,
  onRetagStarted,
  surface = 'dialog',
}: ItemDetailsEditorProps) {
  const [name, setName] = useState(item.name || '');
  const [category, setCategory] = useState(item.category || '');
  const [attrs, setAttrs] = useState<StyleAttributeFields>(() => parseStyleAttributes(item.styleAttributes));
  const [weatherTagsInput, setWeatherTagsInput] = useState(() => parseWeatherTags(item.weatherTags).join(', '));
  const [images, setImages] = useState<EditableImage[]>(() => item.images.map((image) => ({
    imageId: image.imageId,
    url: image.url,
    urls: image.urls,
    view: image.view,
    isPrimary: image.isPrimary,
  })));
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [isAddingImage, setIsAddingImage] = useState(false);
  const [addImageError, setAddImageError] = useState<string | null>(null);
  // The in-place delete question, the sentence a refused delete leaves inside it,
  // and the update/re-tag failure the action row prints above itself.
  // Issue 332 — the details dialog offers the item lifecycle transition, never a
  // raw delete: a permanent delete is reachable only from the Storage Box, through
  // the page dependent-outfit confirmation. This surface archives (or restores)
  // the item, which is the active view one destructive action.
  const [lifecycleFailure, setLifecycleFailure] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);
  const libraryInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const { mutateAsync: updateItem, isPending: isUpdating } = usePatchWardrobeItemsId();
  const { mutateAsync: archiveItem, isPending: isArchiving } = usePostWardrobeItemsItemIdArchive();
  const { mutateAsync: restoreItem, isPending: isRestoring } = usePostWardrobeItemsItemIdRestore();
  const { mutateAsync: retagItem, isPending: isRetagging } = usePostWardrobeItemsItemIdRetag();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const pendingWrite = isUpdating || isArchiving || isRestoring || isRetagging || isAddingImage;
  // A full-page protected submit refuses route-leaving (Top Back, links and
  // Android Back consume) until it settles; the desktop Dialog keeps its own
  // close guard and does not change behavior here.
  useProtectedRouteLeave(surface === 'page' && pendingWrite, 'item-details-page-pending');
  // The phone full page refuses every pending write; the desktop Dialog keeps
  // its original narrower contract (only archive/restore block dismissal).
  const closeBlocked = surface === 'page' ? pendingWrite : (isArchiving || isRestoring);

  // Every close path — Escape, the backdrop, the close control and Cancel — runs
  // through this guard, so any in-flight write keeps its surface and its outcome
  // always has somewhere to land.
  const requestClose = () => {
    if (closeBlocked) return;
    onClose();
  };

  const currentImage = images[selectedImageIndex];
  // Item detail is a detail-sized surface: the display rendition, or the
  // retained original URL under the original's cache key when the derivative
  // is absent or failed to sign.
  const currentImageDisplay = currentImage
    ? getImageRendition(currentImage, currentImage.imageId, 'display')
    : null;

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!item.id) return;

    const tags = weatherTagsInput.split(',').map((t) => t.trim()).filter(Boolean);
    const styleAttributes: Record<string, string> = {};
    for (const [k, v] of Object.entries(attrs)) {
      if (v) styleAttributes[k] = v;
    }

    setActionError(null);
    try {
      await updateItem({
        id: item.id,
        data: {
          name: name || undefined,
          category: category || undefined,
          // The write body names images, never a key or a URL: the value the
          // Client read is not re-encoded on the way back.
          images: images.length > 0 ? images.map(({ imageId, view, isPrimary }) => ({
            imageId,
            ...(view ? { view } : {}),
            isPrimary,
          })) : undefined,
          styleAttributes: Object.keys(styleAttributes).length > 0 ? styleAttributes : undefined,
          weatherTags: tags.length > 0 ? tags : undefined,
        },
      });
      if (mountedRef.current) onSuccess();
    } catch (error) {
      console.error('Failed to update item:', error);
      // A sentence written after the shell is replaced would paint over the
      // blocking refusal screen. The guard reads the one global state; it is not
      // a recogniser.
      if (isClientVersionRefused()) return;
      setActionError('Failed to update item');
    }
  };

  /**
   * Issue 332 — the dialog's destructive action is the Storage Box transition.
   * Archiving hides the item without touching any outfit that lists it; restoring
   * puts it back. A permanent delete lives only in the Storage Box view.
   */
  const handleArchiveToggle = async () => {
    if (!item.id) return;
    setLifecycleFailure(null);
    try {
      if (item.archivedAt) await restoreItem({ itemId: item.id });
      else await archiveItem({ itemId: item.id });
    } catch (error) {
      console.error('Failed to change the item lifecycle:', error);
      if (isClientVersionRefused()) return;
      setLifecycleFailure(describeWardrobeItemLifecycleFailure(error, item.archivedAt ? 'restore' : 'archive'));
      return;
    }
    // The item leaves the view it was in, so the dialog closes and the page re-reads.
    if (mountedRef.current) onDeleted('deleted');
  };
  const handleRetag = async () => {
    if (!item.id) return;
    setActionError(null);
    try {
      await retagItem({ itemId: item.id });
      if (mountedRef.current) onRetagStarted();
    } catch (error) {
      console.error('Failed to re-tag item:', error);
      if (isClientVersionRefused()) return;
      setActionError('Failed to start re-tagging');
    }
  };

  const handleViewChange = (index: number, value: string) => {
    setImages((prev) => {
      const copy = [...prev];
      if (copy[index]) copy[index] = { ...copy[index], view: value || null };
      return copy;
    });
  };

  const handleSetPrimary = (index: number) => {
    setImages((prev) => prev.map((img, i) => ({ ...img, isPrimary: i === index ? true : false })));
  };

  const handleRemoveImage = (index: number) => {
    setImages((prev) => {
      const next = prev.filter((_, i) => i !== index);
      if (next.length > 0 && next.every((img) => img.isPrimary !== true)) {
        next[0] = { ...next[0], isPrimary: true };
      }
      return next;
    });
    setSelectedImageIndex((prev) => {
      if (index === prev) return 0;
      if (index < prev) return prev - 1;
      return prev;
    });
  };

  const handleAddImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    // A cancelled camera or picker supplies no file: nothing changed, so no hint
    // is raised and both entries stay available.
    if (!file || !item.id) return;

    setIsAddingImage(true);
    setAddImageError(null);
    try {
      validateImageFile(file);
      // The orientation is baked and the bytes re-encoded before the reservation,
      // so the declared content type and the stored object agree.
      const prepared = await prepareImageForUpload(file);

      // Reserve the additional image, upload it through the signed policy, then
      // confirm. The confirmation returns the image record it attached, so the
      // gallery paints the signed download URL until the next read returns a
      // fresh `url`, and the PATCH that saves this list carries image ids only.
      const { data: reservation } = await AXIOS_INSTANCE.post<PostWardrobeItemsIdUploadUrl200>(
        `/wardrobe/items/${item.id}/upload-url`,
        { contentType: resolveImageContentType(prepared) },
      );

      if (!reservation?.upload?.url) throw new Error('Failed to reserve the upload');

      await uploadImageWithSignedPost(reservation.upload, prepared);

      const { data: confirmed } = await AXIOS_INSTANCE.post<PostWardrobeItemsIdUpload200>(
        `/wardrobe/items/${item.id}/upload`,
        { reservationId: reservation.reservationId },
      );

      setImages((prev) => [...prev, {
        imageId: confirmed.imageId,
        url: confirmed.downloadUrl,
        view: null,
        isPrimary: prev.length === 0,
      }]);
      setSelectedImageIndex(images.length);
    } catch (error) {
      console.error('Failed to add image:', error);
      // The cause stays inline: a decode failure or an unreadable format is a
      // hint next to the two entries, not a dialog the user has to dismiss.
      setAddImageError(getErrorMessage(error, 'Failed to upload additional image'));
    } finally {
      setIsAddingImage(false);
      input.value = '';
    }
  };

  const isProcessing = item.taggingStatus === 'processing' || item.taggingStatus === 'uploading';
  const isUnsupportedFormatFailure =
    item.taggingStatus === 'failed' && item.taggingErrorCode === INPUT_IMAGE_UNSUPPORTED_FORMAT_CODE;
  // The platform, never the window width, decides whether the gallery footer
  // offers the Android pair or the web build's one `+` tile.
  const android = isAndroidApp();

  const body = (
    <>
          <div className="flex flex-wrap items-center gap-2">
            {item.taggingStatus === 'failed' && (
              <Badge variant="destructive">Tagging Failed</Badge>
            )}
            {isProcessing && (
              <Badge variant="secondary">Analyzing...</Badge>
            )}
          </div>

          {isUnsupportedFormatFailure && item.taggingErrorMessage && (
            <Alert variant="destructive">
              <AlertDescription>{item.taggingErrorMessage}</AlertDescription>
            </Alert>
          )}

          <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
            {/* Image gallery */}
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex justify-center">
                {currentImageDisplay ? (
                  <CachedImage src={currentImageDisplay.src} cacheKey={currentImageDisplay.cacheKey} alt="Item" className="max-h-[min(45svh,24rem)] w-full object-contain" />
                ) : (
                  <Empty>
                    <p className="text-sm text-muted-foreground">No Image</p>
                  </Empty>
                )}
              </div>

              {/* Per-image controls: view + primary */}
              {currentImage && (
                <div className="flex flex-wrap items-center justify-center gap-3 text-xs">
                  <Label htmlFor="item-details-view">View</Label>
                  <Select
                    value={currentImage.view || 'none'}
                    onValueChange={(value) => handleViewChange(selectedImageIndex, value === 'none' ? '' : (value ?? ''))}
                  >
                    <SelectTrigger id="item-details-view">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {VIEW_OPTIONS.map((v) => (
                        <SelectItem key={v} value={v || 'none'}>{v || '(no view)'}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <div className="flex items-center gap-1">
                    <Checkbox
                      id="item-details-primary"
                      checked={currentImage.isPrimary === true}
                      onCheckedChange={() => handleSetPrimary(selectedImageIndex)}
                    />
                    <Label htmlFor="item-details-primary">Primary</Label>
                  </div>
                </div>
              )}

              {/* Thumbnail row */}
              {images.length > 0 && (
                <div className="flex justify-center gap-2">
                  {images.map((img, idx) => {
                    const thumbImage = getImageRendition(img, img.imageId, 'thumb');
                    return (
                      <div key={idx} className="flex items-start gap-1">
                        <Collapsible>
                          <CollapsibleTrigger
                            nativeButton={false}
                            render={(
                              <Item
                                variant={idx === selectedImageIndex ? 'muted' : 'outline'}
                                aria-label={`Show image ${idx + 1}`}
                                aria-pressed={idx === selectedImageIndex}
                                onClick={() => setSelectedImageIndex(idx)}
                              />
                            )}
                          >
                            <ItemMedia variant="image">
                              {thumbImage ? (
                                <CachedImage src={thumbImage.src} cacheKey={thumbImage.cacheKey} alt={`Image ${idx + 1}`} />
                              ) : (
                                <span className="text-xs text-muted-foreground">No image</span>
                              )}
                            </ItemMedia>
                          </CollapsibleTrigger>
                        </Collapsible>
                        <Button
                          type="button"
                          variant="destructive"
                          size="icon-xs"
                          aria-label={`Remove image ${idx + 1}`}
                          onClick={(e) => { e.stopPropagation(); handleRemoveImage(idx); }}
                        >
                          <X aria-hidden="true" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* The platform decides the entry row: the web build and the desktop
                  client keep one `+` tile, Android keeps its pair. The tile sits
                  outside the gallery list, so an item with no images can still
                  gain its first one. */}
              <div className="flex flex-wrap items-center justify-center gap-2">
                {android ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => libraryInputRef.current?.click()}
                      disabled={isAddingImage}
                    >
                      {isAddingImage ? 'Uploading...' : 'Choose from library'}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => cameraInputRef.current?.click()}
                      disabled={isAddingImage}
                    >
                      Take photo
                    </Button>
                    <div className="hidden">
                      <Input
                        ref={libraryInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={handleAddImage}
                      />
                    </div>
                    <div className="hidden">
                      <Input
                        ref={cameraInputRef}
                        type="file"
                        // `image/*` is the branch wry sends to ACTION_IMAGE_CAPTURE;
                        // with only JPEG/PNG/WebP listed it opens the file picker.
                        accept="image/*"
                        capture="environment"
                        onChange={handleAddImage}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label="Add image"
                      onClick={() => libraryInputRef.current?.click()}
                      disabled={isAddingImage}
                    >
                      <Plus aria-hidden="true" />
                    </Button>
                    <div className="hidden">
                      <Input
                        ref={libraryInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={handleAddImage}
                      />
                    </div>
                  </>
                )}
              </div>
              {addImageError && (
                <Alert variant="destructive">
                  <AlertDescription>{addImageError}</AlertDescription>
                </Alert>
              )}
            </div>

            <form onSubmit={handleUpdate} className="flex min-w-0 flex-col gap-3">
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1">
                  <Label htmlFor="item-details-name">Name</Label>
                  <Input type="text" id="item-details-name" value={name} onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. My favorite hoodie" />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor="item-details-category">Category<span aria-hidden="true"> *</span></Label>
                  <Input type="text" id="item-details-category" value={category} onChange={(e) => setCategory(e.target.value)}
                    placeholder="e.g. Top" />
                </div>
              </div>

              {ATTRIBUTE_FIELDS.map(({ key, label, placeholder }) => (
                <div key={key} className="flex flex-col gap-1">
                  <Label htmlFor={`item-details-attr-${key}`}>
                    {label}{(key === 'color' || key === 'material') && <span aria-hidden="true"> *</span>}
                  </Label>
                  <Input type="text" id={`item-details-attr-${key}`} value={attrs[key]} onChange={(e) => setAttrs((prev) => ({ ...prev, [key]: e.target.value }))}
                    placeholder={placeholder} />
                </div>
              ))}

              <div className="flex flex-col gap-1">
                <Label htmlFor="item-details-weather-tags">Weather Tags</Label>
                <Input type="text" id="item-details-weather-tags" value={weatherTagsInput}
                  onChange={(e) => setWeatherTagsInput(e.target.value)}
                  placeholder="e.g. Cold, Windy, Warm" />
                <p className="mt-0.5 text-xs text-muted-foreground">Comma-separated</p>
              </div>

              {actionError && (
                <Alert variant="destructive">
                  <AlertDescription>{actionError}</AlertDescription>
                </Alert>
              )}

              <div className="flex flex-wrap gap-2 border-t pt-3">
                <Button type="submit" disabled={isUpdating || isProcessing}>
                  {isUpdating ? 'Saving...' : 'Save Changes'}
                </Button>
                {!isUnsupportedFormatFailure && (
                  <Button type="button" variant="outline" disabled={isRetagging || isProcessing}
                    onClick={handleRetag}>
                    {isRetagging ? 'Re-tagging...' : 'Re-tag'}
                  </Button>
                )}
                <Button ref={deleteButtonRef} type="button" variant="outline" disabled={isArchiving || isRestoring}
                  data-testid="item-lifecycle-action"
                  onClick={handleArchiveToggle}>
                  {isArchiving ? 'Archiving...' : isRestoring ? 'Restoring...' : item.archivedAt ? 'Restore' : 'Archive'}
                </Button>
                {lifecycleFailure && (
                  <Alert variant="destructive">
                    <AlertDescription>{lifecycleFailure}</AlertDescription>
                  </Alert>
                )}
                {surface === 'page' ? (
                  <Button type="button" variant="outline" onClick={requestClose} disabled={pendingWrite}>
                    Cancel
                  </Button>
                ) : (
                  <DialogClose disabled={isArchiving || isRestoring} render={<Button type="button" variant="outline" />}>
                    Cancel
                  </DialogClose>
                )}
              </div>
            </form>
          </div>
    </>
  );

  if (surface === 'page') {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
        <div>
          <p className="text-sm font-medium text-primary">Wardrobe</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">Item Details</h1>
        </div>
        {body}
      </div>
    );
  }

  return (
    <AppDialog
      open={isOpen}
      onOpenChange={(open) => { if (!open) requestClose(); }}
      title="Item Details"
      maxWidthClassName="sm:max-w-xl md:max-w-2xl lg:max-w-4xl"
      bodyClassName="flex flex-col gap-4"
    >
      {body}
    </AppDialog>
  );
}
