import { useAssistantDataUI } from '@assistant-ui/react';
import AnywearImageActivity from './AnywearImageActivity';

/** The app-owned data-part name the pinned AG-UI runtime derives from an `anywear.image` activity. */
export const ANYWEAR_IMAGE_DATA_PART = 'agui-activity/anywear.image';

/**
 * Registers the app-owned renderer for `agui-activity/anywear.image` through
 * the official `useAssistantDataUI` seam. It renders nothing itself, and tells
 * the official data-part seam to draw the returned `MessageImage` parts.
 */
export default function StylistImageDataRenderer() {
  useAssistantDataUI({
    name: ANYWEAR_IMAGE_DATA_PART,
    render: AnywearImageActivity,
  });
  return null;
}
