import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';

/** Base UI handles outside presses before the eventual click. */
export function clickDialogOverlay() {
  const overlay = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"], [data-slot="alert-dialog-overlay"]')!;
  fireEvent.pointerDown(overlay, { button: 0, pointerType: 'mouse' });
  fireEvent.mouseDown(overlay, { button: 0 });
  fireEvent.click(overlay);
}

/** Both ways out must restore the opener without submitting. */
export async function checkDialogDismissal(
  opener: HTMLElement,
  initialFocus: () => HTMLElement,
) {
  opener.focus();
  for (const dismiss of ['Escape', 'overlay']) {
    fireEvent.click(opener);
    await waitFor(() => expect(initialFocus()).toHaveFocus());
    const dialog = screen.queryByRole('alertdialog') ?? screen.getByRole('dialog');
    if (dismiss === 'Escape') fireEvent.keyDown(initialFocus(), { key: 'Escape' });
    else clickDialogOverlay();
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
  }
}

export function checkPendingDialog(dialog: HTMLElement) {
  for (const cancel of within(dialog).getAllByRole('button', { name: 'Cancel' })) {
    expect(cancel).toBeDisabled();
  }
  fireEvent.keyDown(dialog, { key: 'Escape' });
  clickDialogOverlay();
  expect(dialog).toBeInTheDocument();
}
