import { useAssistantDataUI } from '@assistant-ui/react';
import AnywearImageActivity from './AnywearImageActivity';
import { ANYWEAR_IMAGE_DATA_PART } from '../../lib/chat/messages';

/**
 * Registers the app-owned image data renderer through the official
 * `useAssistantDataUI` seam:
 *
 *   * `anywear.image` — a stored image image_id, resolved to a signed display
 *     URL through the owner-scoped Service `POST /images/urls` only at paint time;
 *
 * It renders nothing itself.
 */
export default function StylistImageDataRenderer() {
  useAssistantDataUI({
    name: ANYWEAR_IMAGE_DATA_PART,
    render: AnywearImageActivity,
  });
  return null;
}
