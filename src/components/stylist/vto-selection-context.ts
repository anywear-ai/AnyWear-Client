// The #529 inline try-on selection picker's Escape registration.
//
// The summoned layer owns the Escape order and listens in the capture phase,
// before the picker's React handler can run. Registering the closer here lets
// the layer make "collapse the open try-on selection picker and return focus
// to Change selection" its first Escape step without a Dialog or a second
// global listener.

let activePickerClose: (() => void) | null = null;

/** Returns the cleanup that clears the registration only if it is still this picker. */
export function registerActiveVtoSelectionPicker(close: () => void): () => void {
  activePickerClose = close;
  return () => {
    if (activePickerClose === close) activePickerClose = null;
  };
}

/** Collapses the open inline picker (if any); true when it handled the step. */
export function closeActiveVtoSelectionPicker(): boolean {
  const close = activePickerClose;
  if (close === null) return false;
  close();
  return true;
}
