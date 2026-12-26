import { useAssistantDataUI } from '@assistant-ui/react';
import AnywearImageActivity from './AnywearImageActivity';
import AnywearSelectionChoice from './AnywearSelectionChoice';
import {
  ANYWEAR_IMAGE_DATA_PART,
  ANYWEAR_SELECTION_DATA_PART,
} from '../../lib/chat/messages';

/**
 * Registers the two app-owned data renderers through the official
 * `useAssistantDataUI` seam:
 *
 *   * `anywear.image` — a stored image image_id, resolved to a signed display
 *     URL through the owner-scoped Service `POST /images/urls` only at paint time;
 *   * `anywear.selection-choice` — the visible selector the #529 chooser sent
 *     as a new user message's `selection_choice` part.
 *
 * It renders nothing itself.
 */
export default function StylistImageDataRenderer() {
  useAssistantDataUI({
    name: ANYWEAR_IMAGE_DATA_PART,
    render: AnywearImageActivity,
  });
  useAssistantDataUI({
    name: ANYWEAR_SELECTION_DATA_PART,
    render: AnywearSelectionChoice,
  });
  return null;
}
