import { useEffect, useRef } from 'react';

import { registerControlledOverlay } from './overlayRegistry';

/**
 * Registers an app-owned controlled overlay while it is open. Its dismiss
 * callback is the same `onOpenChange(false)` contract the UI uses, so pending
 * guards refuse Back exactly as they refuse Escape and backdrop clicks.
 */
export function useControlledOverlayRegistration(
  open: boolean,
  id: string,
  onOpenChange: (open: boolean) => void,
) {
  const elementRef = useRef<HTMLElement | null>(null);
  const onOpenChangeRef = useRef(onOpenChange);

  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  }, [onOpenChange]);

  useEffect(() => {
    if (!open) return undefined;
    return registerControlledOverlay({
      id,
      element: elementRef.current,
      dismiss: () => onOpenChangeRef.current(false),
    });
  }, [id, open]);

  return elementRef;
}
