// @vitest-environment jsdom
import { StrictMode } from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

interface TestDialogProps {
  label?: string;
  open?: boolean;
  single?: boolean;
  onClose?: () => void;
}

function TestDialog({ label = 'One', open = true, single, onClose }: TestDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose?.(); }}>
      <DialogContent showCloseButton={false}>
        <DialogTitle>{label}</DialogTitle>
        <button type="button">First</button>
        {!single && <button type="button">Last</button>}
      </DialogContent>
    </Dialog>
  );
}

// The scroll lock is scheduled on the next task and targets the viewport
// scroller. In jsdom these are individual longhands, not the CSS shorthand.
function expectOverflow(value: string) {
  return waitFor(() => expect(document.body.style.overflowY).toBe(value));
}

afterEach(async () => {
  cleanup();
  await waitFor(() => expect(document.body.style.overflowY).not.toBe('hidden'));
  document.body.style.overflowY = '';
});

describe('Dialog scroll lock', () => {
  it('locks while open and restores the empty inline value on unmount', async () => {
    const { unmount } = render(<TestDialog />);
    await expectOverflow('hidden');
    unmount();
    await expectOverflow('');
  });

  it('keeps the lock until the last of two open dialogs closes', async () => {
    const first = render(<TestDialog />);
    const second = render(<TestDialog label="Two" />);
    await expectOverflow('hidden');
    first.unmount();
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Two' })).toBeVisible());
    await expectOverflow('hidden');
    second.unmount();
    await expectOverflow('');
  });

  it('restores a pre-existing non-default inline overflow exactly', async () => {
    document.body.style.overflowY = 'scroll';
    const { unmount } = render(<TestDialog />);
    await expectOverflow('hidden');
    unmount();
    await expectOverflow('scroll');
  });

  it('locks nothing while closed and locks once opened', async () => {
    const { rerender, unmount } = render(<TestDialog open={false} />);
    await expectOverflow('');
    rerender(<TestDialog />);
    await expectOverflow('hidden');
    unmount();
    await expectOverflow('');
  });

  it('balances StrictMode mount, cleanup and remount with fresh inline values', async () => {
    for (const original of ['', 'auto']) {
      document.body.style.overflowY = original;
      const { unmount } = render(<StrictMode><TestDialog /></StrictMode>);
      await expectOverflow('hidden');
      unmount();
      await expectOverflow(original);
    }
  });

  it('re-locks on a close and reopen without drifting the counter', async () => {
    const { rerender, unmount } = render(<TestDialog />);
    await expectOverflow('hidden');
    rerender(<TestDialog open={false} />);
    await expectOverflow('');
    rerender(<TestDialog />);
    await expectOverflow('hidden');
    unmount();
    await expectOverflow('');
  });

  it('restores focus to the control that opened the dialog', async () => {
    render(<button type="button">Open</button>);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    const { unmount } = render(<TestDialog />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'First' })).toHaveFocus());
    unmount();
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

// jsdom does not implement native Tab navigation. Move to the adjacent focus
// guard as a browser would; Playwright covers the real keyboard sequence.
function tabPastBoundary(backward = false) {
  const dialog = screen.getByRole('dialog');
  const guard = backward ? dialog.previousElementSibling : dialog.nextElementSibling;
  expect(guard).toHaveAttribute('tabindex', '0');
  act(() => (guard as HTMLElement).focus());
}

describe('Dialog Tab trap', () => {
  it('wraps forward Tab from the last control to the first', async () => {
    render(<TestDialog />);
    const [first, last] = screen.getAllByRole('button');
    await waitFor(() => expect(first).toHaveFocus());
    last.focus();
    expect(last).toHaveFocus();
    tabPastBoundary();
    await waitFor(() => expect(first).toHaveFocus());
  });

  it('wraps backward from the first control to the last on Shift+Tab', async () => {
    render(<TestDialog />);
    const [first, last] = screen.getAllByRole('button');
    await waitFor(() => expect(first).toHaveFocus());
    tabPastBoundary(true);
    await waitFor(() => expect(last).toHaveFocus());
  });

  it('keeps focus on the single control for both directions', async () => {
    render(<TestDialog single />);
    const only = screen.getByRole('button');
    await waitFor(() => expect(only).toHaveFocus());
    tabPastBoundary();
    await waitFor(() => expect(only).toHaveFocus());
    tabPastBoundary(true);
    await waitFor(() => expect(only).toHaveFocus());
  });

  it('returns focus to the panel when tabbing in from outside', async () => {
    render(<button type="button">Outside</button>);
    const outside = screen.getByRole('button');
    render(<TestDialog />);
    const first = screen.getByRole('button', { name: 'First' });
    await waitFor(() => expect(first).toHaveFocus());
    outside.focus();
    tabPastBoundary();
    await waitFor(() => expect(first).toHaveFocus());
  });
});

describe('Dialog Escape', () => {
  it('invokes the mounted dialog close callback exactly once per Escape', () => {
    const onClose = vi.fn();
    render(<TestDialog onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('removes its Escape listener on unmount, so a later dialog receives only its own Escape', () => {
    const firstClose = vi.fn();
    const first = render(<TestDialog onClose={firstClose} />);
    first.unmount();

    const secondClose = vi.fn();
    render(<TestDialog label="Two" onClose={secondClose} />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(firstClose).not.toHaveBeenCalled();
    expect(secondClose).toHaveBeenCalledTimes(1);
  });
});
