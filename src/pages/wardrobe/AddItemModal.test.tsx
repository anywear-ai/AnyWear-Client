// @vitest-environment jsdom
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, fireEvent, cleanup, waitFor, screen, within } from '@testing-library/react';

vi.mock('../../api/endpoints/wardrobe/wardrobe', () => ({
  usePostWardrobeUploadUrl: vi.fn(),
  usePostWardrobeUpload: vi.fn(),
}));

vi.mock('../../lib/imagePreparation', () => ({
  prepareImageForUpload: vi.fn(),
}));

import AddItemModal from './AddItemModal';
import { CONFIRM_CHECK_WARDROBE_HINT } from '../../lib/batchUpload';
import { HEIC_UNSUPPORTED_MESSAGE } from '../../lib/imageUpload';
import { prepareImageForUpload } from '../../lib/imagePreparation';
import { usePostWardrobeUpload, usePostWardrobeUploadUrl } from '../../api/endpoints/wardrobe/wardrobe';
import { useClientVersionRefusalStore } from '../../store/clientVersionRefusalStore';

const FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])';

/** The tokens jsdom cannot paint: both the width and the colour must be authored. */
function expectRingTokens(element: HTMLElement, state = 'focus:') {
  const tokens = element.className.split(/\s+/);
  expect(tokens, `${element.tagName} is missing ${state}ring-2`).toContain(`${state}ring-2`);
  expect(tokens, `${element.tagName} is missing ${state}ring-ring`).toContain(`${state}ring-ring`);
}

/** Every focusable control in the dialog, with the file input resolved through its label. */
function expectEveryStopRings(dialog: HTMLElement) {
  const stops = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter((element) => !element.classList.contains('hidden'));
  expect(stops.length).toBeGreaterThan(0);

  for (const stop of stops) {
    if (stop instanceof HTMLInputElement && stop.type === 'file') {
      const label = stop.closest('label');
      expect(label).not.toBeNull();
      expectRingTokens(label!, 'focus-within:');
      continue;
    }
    expectRingTokens(stop);
  }
}

describe('AddItemModal', () => {
  const onClose = vi.fn();
  const onSuccess = vi.fn();
  const getUploadUrl = vi.fn();
  const confirmUpload = vi.fn();

  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    // `clearAllMocks` drops call history but keeps implementations, so a stub one
    // test installed would otherwise leak into the next; reset both shared fns so
    // every test declares the behaviour it depends on.
    getUploadUrl.mockReset();
    confirmUpload.mockReset();
    useClientVersionRefusalStore.setState({ refusal: null });
    vi.mocked(usePostWardrobeUploadUrl).mockReturnValue({ mutateAsync: getUploadUrl } as any);
    vi.mocked(usePostWardrobeUpload).mockReturnValue({ mutateAsync: confirmUpload } as any);
    // Preparation is exercised by imagePreparation.test.ts; the dialog only has
    // to prove it hands the prepared file to the batch and surfaces its failure.
    vi.mocked(prepareImageForUpload).mockImplementation(
      async (file: File) => new File([file], file.name, { type: 'image/jpeg' }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('narrows the picker and rejects a HEIC photo before reserving an upload', async () => {
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);
    const input = container.ownerDocument.body.querySelector<HTMLInputElement>('input[type="file"]');

    expect(input).not.toBeNull();
    expect(input).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp');

    // The browser omits the MIME type, so only the filename identifies the format.
    fireEvent.change(input!, { target: { files: [new File(['x'], 'photo.heic')] } });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(HEIC_UNSUPPORTED_MESSAGE);
    });
    expect(getUploadUrl).not.toHaveBeenCalled();
    expect(confirmUpload).not.toHaveBeenCalled();
  });

  it('announces the single upload entry and names the close, submit, and cancel controls', () => {
    render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    const input = screen.getByLabelText('Image Upload a file or take a photo');
    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAttribute('id', 'add-item-image');

    const dialog = screen.getByRole('dialog', { name: 'Add Wardrobe Item' });
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Upload & Auto-Tag' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('paints the 2px semantic ring tokens on every focus stop through the file input label', () => {
    render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    expectEveryStopRings(screen.getByRole('dialog', { name: 'Add Wardrobe Item' }));
  });

  it('locks page scrolling while open and releases it when the dialog closes without unmounting', async () => {
    const { rerender } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);
    await waitFor(() => expect([document.documentElement.style.overflowY, document.body.style.overflowY]).toContain('hidden'));

    rerender(<AddItemModal isOpen={false} onClose={onClose} onSuccess={onSuccess} />);
    await waitFor(() => expect([document.documentElement.style.overflowY, document.body.style.overflowY]).not.toContain('hidden'));
  });

  it('locks nothing while mounted closed and locks page scrolling on open', async () => {
    const { rerender } = render(<AddItemModal isOpen={false} onClose={onClose} onSuccess={onSuccess} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect([document.documentElement.style.overflowY, document.body.style.overflowY]).not.toContain('hidden');

    rerender(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);
    await waitFor(() => expect([document.documentElement.style.overflowY, document.body.style.overflowY]).toContain('hidden'));
  });

  it('keeps the ring tokens on the disabled submit control while an upload is in flight', () => {
    getUploadUrl.mockReturnValue(new Promise(() => {}));
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    const input = container.ownerDocument.body.querySelector<HTMLInputElement>('input[type="file"]');
    fireEvent.change(input!, { target: { files: [new File(['x'], 'photo.jpg', { type: 'image/jpeg' })] } });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    const submit = screen.getByRole('button', { name: 'Uploading...' });
    expect(submit).toBeDisabled();
    expectRingTokens(submit);
    expectEveryStopRings(screen.getByRole('dialog', { name: 'Add Wardrobe Item' }));
  });

  // --- The batch path -------------------------------------------------------

  function photo(name: string) {
    return new File(['x'], name, { type: 'image/jpeg', lastModified: 1_700_000_000_000 });
  }

  function picker(container: HTMLElement) {
    return container.ownerDocument.body.querySelector<HTMLInputElement>('#add-item-image')!;
  }

  function camera(container: HTMLElement) {
    return container.ownerDocument.body.querySelector<HTMLInputElement>('#add-item-camera')!;
  }

  function rows() {
    return within(screen.getByRole('list', { name: 'Added photos' })).getAllByRole('listitem');
  }

  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  /** One reservation per photo, so a fresh reservation is visible as a new id. */
  function stubReservations() {
    getUploadUrl.mockImplementation(async (args: any) => ({
      reservationId: `reservation-${getUploadUrl.mock.calls.length}`,
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      upload: {
        url: 'https://s3.example.com/upload',
        fields: { 'Content-Type': args?.data?.contentType ?? 'image/png' },
      },
    }));
    confirmUpload.mockImplementation(async ({ data }: any) => ({
      itemId: `item-${data.reservationId}`,
      taggingStatus: 'processing',
    }));
  }

  /** The direct S3 POST, stubbed: a name in `rejected` answers 403, everything else 204. */
  function stubSignedPost(rejected: string[] = []) {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const file = (init.body as FormData).get('file') as File;
      return (rejected.includes(file.name)
        ? { ok: false, status: 403 }
        : { ok: true, status: 204 }) as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  /** The Android WebView: `isTauri` plus the platform token in the user agent. */
  function stubAndroidApp() {
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36',
    });
  }

  /** The desktop client: a Tauri shell whose WebView user agent has no Android token. */
  function stubDesktopApp() {
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0',
    });
  }

  it('offers one upload entry with one multi-select file input and no camera entry', () => {
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);
    const inputs = Array.from(container.ownerDocument.body.querySelectorAll<HTMLInputElement>('input[type="file"]'));

    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toBe(picker(container));
    expect(inputs[0]).toHaveAttribute('multiple');
    expect(inputs[0]).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp');
    expect(inputs[0]).not.toHaveAttribute('capture');
    // The Android camera entry is not in the web shape's DOM at all.
    expect(container.ownerDocument.body.querySelector('#add-item-camera')).toBeNull();
    expect(screen.getByLabelText('Image Upload a file or take a photo')).toBe(inputs[0]);
    expect(screen.queryByText('Take photo')).toBeNull();
  });

  it('lists one row per selected photo, each naming its file', () => {
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), {
      target: { files: [photo('shirt.png'), photo('jeans.png'), photo('boots.png')] },
    });

    const list = rows();
    expect(list).toHaveLength(3);
    expect(within(list[0]).getByText('shirt.png')).toBeInTheDocument();
    expect(within(list[1]).getByText('jeans.png')).toBeInTheDocument();
    expect(within(list[2]).getByText('boots.png')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add 3 items' })).toBeInTheDocument();
    // The picker keeps the existing contract and stays the only file input.
    const firstInput = container.ownerDocument.body.querySelector<HTMLInputElement>('input[type="file"]');
    expect(firstInput).toBe(picker(container));
    expect(firstInput).toHaveAttribute('multiple');
    expect(firstInput).toHaveAttribute('id', 'add-item-image');
    expect(firstInput).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp');
    expect(firstInput).not.toHaveAttribute('capture');
    expect(screen.getByLabelText('Image Upload a file or take a photo')).toBe(firstInput);
  });

  it('appends one row per selection inside one open dialog', async () => {
    stubReservations();
    stubSignedPost();
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);
    const filePicker = picker(container);

    fireEvent.change(filePicker, { target: { files: [photo('shot-one.png')] } });
    fireEvent.change(filePicker, { target: { files: [photo('shot-two.png')] } });

    const list = rows();
    expect(list).toHaveLength(2);
    expect(within(list[0]).getByText('shot-one.png')).toBeInTheDocument();
    expect(within(list[1]).getByText('shot-two.png')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Add Wardrobe Item' })).toBeInTheDocument();

    // The two selections are one action: two reservations, two items, one open dialog.
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);
    await waitFor(() => expect(screen.getByText('2 items added, 0 failed')).toBeInTheDocument());
    expect(getUploadUrl).toHaveBeenCalledTimes(2);
    expect(confirmUpload).toHaveBeenCalledTimes(2);
    const settled = rows();
    expect(settled).toHaveLength(2);
    expect(within(settled[0]).getByText('shot-one.png')).toBeInTheDocument();
    expect(within(settled[0]).getByText('Created')).toBeInTheDocument();
    expect(within(settled[0]).getByText('Item item-reservation-1')).toBeInTheDocument();
    expect(within(settled[1]).getByText('shot-two.png')).toBeInTheDocument();
    expect(within(settled[1]).getByText('Created')).toBeInTheDocument();
    expect(within(settled[1]).getByText('Item item-reservation-2')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Add Wardrobe Item' })).toBeInTheDocument();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it('shows each row its own step while the photo runs', async () => {
    const reserveGate = deferred<any>();
    getUploadUrl.mockReturnValueOnce(reserveGate.promise);
    const uploadGate = deferred<Response>();
    vi.stubGlobal('fetch', vi.fn(() => uploadGate.promise));
    const confirmGate = deferred<any>();
    confirmUpload.mockReturnValueOnce(confirmGate.promise);

    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);
    fireEvent.change(picker(container), { target: { files: [photo('coat.png')] } });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    await waitFor(() => expect(within(rows()[0]).getByText('Reserving')).toBeInTheDocument());

    reserveGate.resolve({
      reservationId: 'reservation-1',
      expiresAt: '2026-01-01T00:00:00.000Z',
      upload: { url: 'https://s3.example.com/upload', fields: {} },
    });
    await waitFor(() => expect(within(rows()[0]).getByText('Uploading')).toBeInTheDocument());

    uploadGate.resolve({ ok: true, status: 204 } as unknown as Response);
    await waitFor(() => expect(within(rows()[0]).getByText('Confirming')).toBeInTheDocument());

    confirmGate.resolve({ itemId: 'item-1', taggingStatus: 'processing' });
    await waitFor(() => expect(within(rows()[0]).getByText('Created')).toBeInTheDocument());
    expect(within(rows()[0]).getByText('Item item-1')).toBeInTheDocument();
    expect(within(rows()[0]).getByText('Tagging processing')).toBeInTheDocument();
  });

  it('keeps fifty photos of fifty-one selected and says how many were not added', () => {
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), {
      target: { files: Array.from({ length: 51 }, (_, index) => photo(`batch-${index}.png`)) },
    });

    expect(screen.getByText('50 of 51 selected — 1 was not added')).toBeInTheDocument();
    expect(rows()).toHaveLength(50);
    expect(screen.getByRole('button', { name: 'Add 50 items' })).toBeInTheDocument();
  });

  it('skips a duplicate selection and says so', () => {
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), {
      target: { files: [photo('linen.png'), photo('linen.png'), photo('denim.png')] },
    });

    expect(screen.getByText('1 duplicate photo was skipped')).toBeInTheDocument();
    expect(rows()).toHaveLength(2);
  });

  it('summarises a settled batch and retries only the failed photo', async () => {
    stubReservations();
    stubSignedPost(['broken.png']);
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), {
      target: { files: [photo('one.png'), photo('broken.png'), photo('three.png')] },
    });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    await waitFor(() => expect(screen.getByText('2 items added, 1 failed')).toBeInTheDocument());
    const settledRows = rows();
    expect(within(settledRows[0]).getByText('Created')).toBeInTheDocument();
    expect(within(settledRows[1]).getByText('Failed')).toBeInTheDocument();
    expect(within(settledRows[1]).getByText('Image upload failed with HTTP 403')).toBeInTheDocument();
    expect(within(settledRows[2]).getByText('Created')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Add Wardrobe Item' })).toBeInTheDocument();
    expect(onSuccess).not.toHaveBeenCalled();

    const reservationsBefore = getUploadUrl.mock.calls.length;
    const confirmationsBefore = confirmUpload.mock.calls.length;
    stubSignedPost([]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed' }));

    await waitFor(() => expect(screen.getByText('3 items added, 0 failed')).toBeInTheDocument());
    // One fresh reservation, one post and one confirmation for the one failed row.
    expect(getUploadUrl.mock.calls.length).toBe(reservationsBefore + 1);
    expect(confirmUpload.mock.calls.length).toBe(confirmationsBefore + 1);
  });

  it('closes the dialog through onSuccess when the only photo succeeds', async () => {
    stubReservations();
    stubSignedPost();
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), { target: { files: [photo('only.png')] } });
    expect(screen.getByRole('button', { name: 'Upload & Auto-Tag' })).toBeInTheDocument();
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('states the upload failure in the dialog and keeps it open when the only photo fails', async () => {
    getUploadUrl.mockRejectedValue(new Error('reserve failed'));
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), { target: { files: [photo('only.png')] } });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Failed to upload image: reserve failed');
    });
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Add Wardrobe Item' })).toBeInTheDocument();
  });

  it('states no sentence once the Client version refusal is latched', async () => {
    useClientVersionRefusalStore.setState({
      refusal: { minimumClientVersion: 9, receivedClientVersion: 8, detailsReported: true },
    });
    getUploadUrl.mockRejectedValue(new Error('reserve failed'));
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), { target: { files: [photo('only.png')] } });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    // The run starts disabled and re-enables once it settles, which is after the
    // sentence decision has run.
    expect(picker(container)).toBeDisabled();
    await waitFor(() => expect(picker(container)).toBeEnabled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('starts no photo that had not started when the dialog closes mid-run', async () => {
    const gates = [deferred<any>(), deferred<any>(), deferred<any>()];
    getUploadUrl.mockImplementation(() => gates[getUploadUrl.mock.calls.length - 1].promise);
    confirmUpload.mockImplementation(async ({ data }: any) => ({
      itemId: `item-${data.reservationId}`,
      taggingStatus: 'processing',
    }));
    stubSignedPost();
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), {
      target: { files: [photo('one.png'), photo('two.png'), photo('three.png'), photo('four.png')] },
    });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);
    // Three slots started; the fourth photo is queued and holds no reservation.
    // Preparation is asynchronous, so the reservations are awaited.
    await waitFor(() => expect(getUploadUrl).toHaveBeenCalledTimes(3));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);

    gates.forEach((gate, index) => gate.resolve({
      reservationId: `reservation-${index + 1}`,
      expiresAt: '2026-01-01T00:00:00.000Z',
      upload: { url: 'https://s3.example.com/upload', fields: {} },
    }));

    // The in-flight photos settle and the queued one is never started.
    await waitFor(() => expect(confirmUpload).toHaveBeenCalledTimes(3));
    expect(getUploadUrl).toHaveBeenCalledTimes(3);
  });

  it('advances a created row from the page\u2019s live item tagging status', async () => {
    stubReservations();
    stubSignedPost();
    const onItemsCreated = vi.fn();
    const { container, rerender } = render(
      <AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} items={[]} onItemsCreated={onItemsCreated} />,
    );

    fireEvent.change(picker(container), { target: { files: [photo('one.png'), photo('two.png')] } });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    await waitFor(() => expect(screen.getByText('2 items added, 0 failed')).toBeInTheDocument());
    expect(onItemsCreated).toHaveBeenCalledTimes(2);

    rerender(
      <AddItemModal
        isOpen
        onClose={onClose}
        onSuccess={onSuccess}
        items={[
          { id: 'item-reservation-1', taggingStatus: 'ready', taggingErrorCode: null },
          { id: 'item-reservation-2', taggingStatus: 'failed', taggingErrorCode: 'VLM_TIMEOUT' },
        ]}
        onItemsCreated={onItemsCreated}
      />,
    );

    await waitFor(() => expect(screen.getByText('Tagging ready')).toBeInTheDocument());
    expect(screen.getByText('Tagging failed (VLM_TIMEOUT)')).toBeInTheDocument();
  });

  it('disables every row\u2019s Remove control while the batch runs and frees a failed row once it settles', async () => {
    // Self-contained: this test declares the confirmation and S3 post it depends on.
    stubReservations();
    const gates = [deferred<any>(), deferred<any>(), deferred<any>()];
    getUploadUrl.mockImplementation(() => gates[getUploadUrl.mock.calls.length - 1].promise);
    stubSignedPost(['broken.png']);
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), {
      target: { files: [photo('one.png'), photo('broken.png'), photo('three.png')] },
    });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    // Every row is one of the run's targets while it runs: removing one would
    // leave the runner uploading a photo the list no longer shows.
    const runningRows = rows();
    expect(runningRows).toHaveLength(3);
    for (const row of runningRows) {
      const remove = within(row).getByRole('button', { name: /^Remove / });
      expect(remove).toBeDisabled();
      // The disabled control keeps the dialog's ring tokens.
      expectRingTokens(remove);
    }

    gates.forEach((gate, index) => gate.resolve({
      reservationId: `reservation-${index + 1}`,
      expiresAt: '2026-01-01T00:00:00.000Z',
      upload: { url: 'https://s3.example.com/upload', fields: {} },
    }));

    await waitFor(() => expect(screen.getByText('2 items added, 1 failed')).toBeInTheDocument());

    const failedRow = rows()[1];
    expect(within(failedRow).getByText('broken.png')).toBeInTheDocument();
    const failedRemove = within(failedRow).getByRole('button', { name: 'Remove broken.png' });
    expect(failedRemove).toBeEnabled();

    fireEvent.click(failedRemove);

    // The settled row can be removed, and the summary recounts what is left.
    expect(rows()).toHaveLength(2);
    expect(screen.queryByText('broken.png')).toBeNull();
    expect(screen.getByText('2 items added, 0 failed')).toBeInTheDocument();
  });

  it('disables its file input while the batch runs and re-enables it once it settles', async () => {
    // Self-contained: the confirmation implementation is declared here, then the
    // reservation is gated so the run can be observed in flight.
    stubReservations();
    const gate = deferred<any>();
    getUploadUrl.mockImplementation(() => gate.promise);
    stubSignedPost();
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), { target: { files: [photo('one.png'), photo('two.png')] } });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    const filePicker = picker(container);
    expect(filePicker).toBeDisabled();
    // The only label carries the busy affordance, and the ring tokens stay authored.
    const label = filePicker.closest('label')!;
    const tokens = label.className.split(/\s+/);
    expect(tokens).toContain('opacity-50');
    expect(tokens).toContain('cursor-not-allowed');
    expectRingTokens(label, 'focus-within:');

    gate.resolve({
      reservationId: 'reservation-1',
      expiresAt: '2026-01-01T00:00:00.000Z',
      upload: { url: 'https://s3.example.com/upload', fields: {} },
    });

    await waitFor(() => expect(screen.getByText('2 items added, 0 failed')).toBeInTheDocument());
    expect(picker(container)).toBeEnabled();
    expect(picker(container).closest('label')!.className.split(/\s+/)).toContain('cursor-pointer');
  });

  it('submits fifty of fifty-one photos and sends no request for the fifty-first', async () => {
    stubReservations();
    stubSignedPost();
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), {
      target: { files: Array.from({ length: 51 }, (_, index) => photo(`batch-${index}.png`)) },
    });
    expect(screen.getByText('50 of 51 selected — 1 was not added')).toBeInTheDocument();

    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    await waitFor(() => expect(screen.getByText('50 items added, 0 failed')).toBeInTheDocument());
    // The bound is applied to the request count, not only to the visible list.
    expect(getUploadUrl).toHaveBeenCalledTimes(50);
    expect(confirmUpload).toHaveBeenCalledTimes(50);
    expect(rows()).toHaveLength(50);
    // The fifty-first photo never became a row and never caused a request.
    expect(screen.queryByText('batch-50.png')).toBeNull();
  });

  it('submits thirty of thirty-one photos when their summed bytes exceed 300 MiB', async () => {
    stubReservations();
    stubSignedPost();
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);
    const tenMiB = 10 * 1024 * 1024;
    const files = Array.from({ length: 31 }, (_, index) => {
      // A real File with a shadowed size: the bound reads `file.size`, not the bytes.
      const file = photo(`large-${index}.png`);
      Object.defineProperty(file, 'size', { value: tenMiB });
      return file;
    });

    fireEvent.change(picker(container), { target: { files } });
    expect(screen.getByText('30 of 31 selected — 1 was not added')).toBeInTheDocument();

    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    await waitFor(() => expect(screen.getByText('30 items added, 0 failed')).toBeInTheDocument());
    expect(getUploadUrl).toHaveBeenCalledTimes(30);
    expect(confirmUpload).toHaveBeenCalledTimes(30);
    expect(rows()).toHaveLength(30);
    expect(screen.queryByText('large-30.png')).toBeNull();
  });

  it('shows the wardrobe hint on a row whose confirmation outlived its automatic retry', async () => {
    stubReservations();
    stubSignedPost();
    confirmUpload.mockImplementation(async ({ data }: any) => {
      if (data.reservationId === 'reservation-1') {
        throw Object.assign(new Error('Request failed with status code 500'), {
          response: { status: 500 },
        });
      }
      return { itemId: `item-${data.reservationId}`, taggingStatus: 'processing' };
    });
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), { target: { files: [photo('one.png'), photo('two.png')] } });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    await waitFor(() => expect(screen.getByText('1 item added, 1 failed')).toBeInTheDocument());
    const failedRow = rows()[0];
    expect(within(failedRow).getByText('Failed')).toBeInTheDocument();
    expect(failedRow).toHaveTextContent(CONFIRM_CHECK_WARDROBE_HINT);
    // The 500 was answered twice, on the same reservation, before the row failed.
    expect(confirmUpload).toHaveBeenCalledTimes(3);
  });

  it('drops the bound message once that row is removed', () => {
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), {
      target: { files: Array.from({ length: 51 }, (_, index) => photo(`batch-${index}.png`)) },
    });
    expect(screen.getByText('50 of 51 selected — 1 was not added')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove batch-0.png' }));

    // The remaining selection fits, so the message no longer describes it.
    expect(screen.queryByText('50 of 51 selected — 1 was not added')).toBeNull();
    expect(rows()).toHaveLength(49);
  });

  it('drops the duplicate message once the collapsed row is removed', () => {
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), {
      target: { files: [photo('linen.png'), photo('linen.png'), photo('denim.png')] },
    });
    expect(screen.getByText('1 duplicate photo was skipped')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove linen.png' }));

    expect(screen.queryByText('1 duplicate photo was skipped')).toBeNull();
    expect(rows()).toHaveLength(1);
    expect(within(rows()[0]).getByText('denim.png')).toBeInTheDocument();
  });

  it('says nothing and keeps the single entry when a chooser is cancelled', () => {
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    // A cancelled picker supplies no files: no row, no hint, and the one entry
    // still on screen for the next attempt.
    fireEvent.change(picker(container), { target: { files: [] } });

    expect(screen.queryByRole('list', { name: 'Added photos' })).toBeNull();
    expect(screen.queryByText(/Could not process this image/)).toBeNull();
    expect(screen.getByLabelText('Image Upload a file or take a photo')).toBeInTheDocument();
  });

  it('shows a decode failure inline and sends no request for that photo', async () => {
    vi.mocked(prepareImageForUpload).mockRejectedValueOnce(new Error('Could not process this image'));
    const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

    fireEvent.change(picker(container), { target: { files: [photo('shot.jpg')] } });
    fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

    await waitFor(() => expect(screen.getByText('Could not process this image')).toBeInTheDocument());
    expect(getUploadUrl).not.toHaveBeenCalled();
    expect(confirmUpload).not.toHaveBeenCalled();
    // The single entry is still one click away, so the failure is not a dead end.
    expect(screen.getByLabelText('Image Upload a file or take a photo')).toBeInTheDocument();
    expect(container.ownerDocument.body.querySelector('#add-item-camera')).toBeNull();
  });

  describe('in the desktop client', () => {
    beforeEach(() => {
      stubDesktopApp();
    });

    it('renders one upload entry under the default name and no camera entry', () => {
      const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);
      const inputs = Array.from(container.ownerDocument.body.querySelectorAll<HTMLInputElement>('input[type="file"]'));

      expect(inputs).toHaveLength(1);
      expect(screen.getByLabelText('Image Upload a file or take a photo')).toBe(inputs[0]);
      expect(container.ownerDocument.body.querySelector('#add-item-camera')).toBeNull();
      expect(screen.queryByText('Take photo')).toBeNull();
    });
  });

  describe('in the Android app', () => {
    beforeEach(() => {
      stubAndroidApp();
    });

    it('keeps both capture entries with the attributes each system path needs', () => {
      const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);
      const inputs = Array.from(container.ownerDocument.body.querySelectorAll<HTMLInputElement>('input[type="file"]'));

      expect(inputs).toHaveLength(2);
      const libraryInput = picker(container);
      expect(screen.getByLabelText('Image Choose from library')).toBe(libraryInput);
      expect(libraryInput).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp');
      expect(libraryInput).not.toHaveAttribute('capture');
      // The camera is the other entry: one file, and `image/*` so wry takes the
      // ACTION_IMAGE_CAPTURE branch instead of the picker.
      const cameraInput = camera(container);
      expect(cameraInput).not.toBe(libraryInput);
      expect(cameraInput).toHaveAttribute('accept', 'image/*');
      expect(cameraInput).toHaveAttribute('capture', 'environment');
      expect(cameraInput).not.toHaveAttribute('multiple');
      expect(screen.getByLabelText('Take photo')).toBe(cameraInput);
    });

    it('appends one row per camera activation inside one open dialog', async () => {
      stubReservations();
      stubSignedPost();
      const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);
      const cameraInput = camera(container);

      fireEvent.change(cameraInput, { target: { files: [photo('shot-one.png')] } });
      fireEvent.change(cameraInput, { target: { files: [photo('shot-two.png')] } });

      const list = rows();
      expect(list).toHaveLength(2);
      expect(within(list[0]).getByText('shot-one.png')).toBeInTheDocument();
      expect(within(list[1]).getByText('shot-two.png')).toBeInTheDocument();
      expect(screen.getByRole('dialog', { name: 'Add Wardrobe Item' })).toBeInTheDocument();

      // The two shots are one action: two reservations, two items, one open dialog.
      fireEvent.submit(container.ownerDocument.body.querySelector('form')!);
      await waitFor(() => expect(screen.getByText('2 items added, 0 failed')).toBeInTheDocument());
      expect(getUploadUrl).toHaveBeenCalledTimes(2);
      expect(confirmUpload).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('dialog', { name: 'Add Wardrobe Item' })).toBeInTheDocument();
      expect(onSuccess).not.toHaveBeenCalled();
    });

    it('keeps both capture entries visible and says nothing when a chooser is cancelled', () => {
      const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

      // A cancelled system camera or picker supplies no files: no row, no hint,
      // and both entries still on screen for the next attempt.
      fireEvent.change(picker(container), { target: { files: [] } });
      fireEvent.change(camera(container), { target: { files: [] } });

      expect(screen.queryByRole('list', { name: 'Added photos' })).toBeNull();
      expect(screen.queryByText(/Could not process this image/)).toBeNull();
      expect(screen.getByLabelText('Image Choose from library')).toBeInTheDocument();
      expect(screen.getByLabelText('Take photo')).toBeInTheDocument();
    });

    it('shows a decode failure inline, sends no request, and keeps both entries', async () => {
      vi.mocked(prepareImageForUpload).mockRejectedValueOnce(new Error('Could not process this image'));
      const { container } = render(<AddItemModal isOpen onClose={onClose} onSuccess={onSuccess} />);

      fireEvent.change(picker(container), { target: { files: [photo('shot.jpg')] } });
      fireEvent.submit(container.ownerDocument.body.querySelector('form')!);

      await waitFor(() => expect(screen.getByText('Could not process this image')).toBeInTheDocument());
      expect(getUploadUrl).not.toHaveBeenCalled();
      expect(confirmUpload).not.toHaveBeenCalled();
      // The library entry is still one click away, so the failure is not a dead end.
      expect(screen.getByLabelText('Image Choose from library')).toBeInTheDocument();
      expect(screen.getByLabelText('Take photo')).toBeInTheDocument();
    });
  });
});
