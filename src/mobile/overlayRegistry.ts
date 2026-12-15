export interface ControlledOverlayEntry {
  id: string;
  dismiss: () => void;
  element: HTMLElement | null;
}

export interface TransientSurfaceEntry {
  id: string;
  dismiss: () => void;
}

let controlledOverlays: ControlledOverlayEntry[] = [];
let transientSurfaces: TransientSurfaceEntry[] = [];

export function registerControlledOverlay(entry: ControlledOverlayEntry): () => void {
  const token = entry;
  controlledOverlays = [...controlledOverlays.filter((candidate) => candidate !== token), token];
  return () => {
    controlledOverlays = controlledOverlays.filter((candidate) => candidate !== token);
  };
}

export function topControlledOverlay(): ControlledOverlayEntry | null {
  return controlledOverlays.at(-1) ?? null;
}

export function dismissTopControlledOverlay(): boolean {
  const top = topControlledOverlay();
  if (top === null) return false;
  top.dismiss();
  return true;
}

export function registeredControlledElements(): Set<HTMLElement> {
  return new Set(
    controlledOverlays
      .map((entry) => entry.element)
      .filter((element): element is HTMLElement => element !== null),
  );
}

export function registerTransientSurface(entry: TransientSurfaceEntry): () => void {
  const token = entry;
  transientSurfaces = [...transientSurfaces.filter((candidate) => candidate !== token), token];
  return () => {
    transientSurfaces = transientSurfaces.filter((candidate) => candidate !== token);
  };
}

export function dismissTopTransientSurface(): boolean {
  const top = transientSurfaces.at(-1);
  if (top === undefined) return false;
  top.dismiss();
  return true;
}

/** Test-only reset; app components unregister themselves on unmount. */
export function resetOverlayRegistryForTests(): void {
  controlledOverlays = [];
  transientSurfaces = [];
}
