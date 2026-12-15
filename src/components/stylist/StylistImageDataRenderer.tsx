import { useAssistantDataUI } from '@assistant-ui/react';
import AnywearImageActivity from './AnywearImageActivity';
import AnywearUserImagePlaceholder from './AnywearUserImagePlaceholder';

/** The app-owned data-part name the pinned AG-UI runtime derives from an `anywear.image` activity. */
export const ANYWEAR_IMAGE_DATA_PART = 'agui-activity/anywear.image';
/** The app-owned data-part name for a user-message image the Service could not sign. */
export const ANYWEAR_USER_IMAGE_PART = 'anywear.user-image';

/**
 * Registers the two app-owned data renderers through the official
 * `useAssistantDataUI` seam:
 *
 *   * `agui-activity/anywear.image` — the Assistant's returned wardrobe images;
 *   * `anywear.user-image` — an explicit "Image unavailable" + Retry state for
 *     a user-message image ref that history hydration could not sign.
 *
 * It renders nothing itself, and tells the official data-part seam to draw the
 * returned `MessageImage` parts.
 */
export default function StylistImageDataRenderer() {
  useAssistantDataUI({
    name: ANYWEAR_IMAGE_DATA_PART,
    render: AnywearImageActivity,
  });
  useAssistantDataUI({
    name: ANYWEAR_USER_IMAGE_PART,
    render: AnywearUserImagePlaceholder,
  });
  return null;
}
