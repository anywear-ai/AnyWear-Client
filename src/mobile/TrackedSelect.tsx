import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Select as SelectPrimitive } from '@base-ui/react/select';
import { Select } from '@/components/ui/select';

import { registerTransientSurface } from './overlayRegistry';

/**
 * Official Base UI Select with app-owned open tracking. Android Back closes the
 * topmost registered transient surface without dispatching a synthetic Escape.
 */
export function TrackedSelect<Value, Multiple extends boolean | undefined = false>({
  open: controlledOpen,
  onOpenChange,
  ...props
}: SelectPrimitive.Root.Props<Value, Multiple>) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const id = useId();
  const onOpenChangeRef = useRef(onOpenChange);

  useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  }, [onOpenChange]);

  const setOpen = useCallback((next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
  }, [controlledOpen]);

  useEffect(() => {
    if (!open) return undefined;
    return registerTransientSurface({
      id,
      dismiss: () => {
        setOpen(false);
        onOpenChangeRef.current?.(false, undefined as never);
      },
    });
  }, [id, open, setOpen]);

  return (
    <Select
      {...props}
      open={open}
      onOpenChange={(next, eventDetails) => {
        setOpen(next);
        onOpenChange?.(next, eventDetails);
      }}
    />
  );
}
