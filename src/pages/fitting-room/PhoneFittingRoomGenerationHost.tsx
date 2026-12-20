import { useVtoGenerationStatus } from '@/hooks/useVtoGeneration';
import { useFittingRoomSession } from '@/mobile/fittingRoomSession';

/**
 * Keeps the accepted generation's status read, SSE stream and settle
 * invalidations alive across Fitting Room route changes. It watches only the
 * accepted id held outside the resettable room draft, so a room switch or draft
 * reset never cancels, modifies or retargets the outcome.
 */
export default function PhoneFittingRoomGenerationHost() {
  const acceptedId = useFittingRoomSession().accepted?.generationId ?? null;
  useVtoGenerationStatus(acceptedId);
  return null;
}
