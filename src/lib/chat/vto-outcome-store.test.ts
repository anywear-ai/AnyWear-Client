import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api/endpoints/vto/vto', () => ({
  getVtoGenerationsGenerationId: vi.fn(),
}));

import { getVtoGenerationsGenerationId } from '../../api/endpoints/vto/vto';
import type { VtoStatusResponse } from '../../api/model';
import {
  VTO_OUTCOME_POLL_MS,
  VTO_OUTCOME_TIMEOUT_MS,
  getVtoOutcomeSnapshot,
  resetVtoOutcomeStoreForTests,
  subscribeVtoOutcome,
} from './vto-outcome-store';

const EFFECT = '77777777-7777-4777-8777-777777777777';
const IMAGE = 'image-result-1';
const URL1 = 'https://signed.example.test/result?token=fresh-secret-1';
const URL2 = 'https://signed.example.test/result?token=fresh-secret-2';
const read = vi.mocked(getVtoGenerationsGenerationId);

function status(
  value: VtoStatusResponse['status'],
  version: number,
  extra: Partial<VtoStatusResponse> = {},
): VtoStatusResponse {
  return {
    generation_id: EFFECT,
    status: value,
    state_version: version,
    imageId: null,
    url: null,
    urls: null,
    error_message: null,
    created_at: '2026-12-26T15:00:00.000Z',
    prompt_used: null,
    rating: null,
    ...extra,
  };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  vi.useFakeTimers();
  read.mockReset();
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
});

afterEach(() => {
  resetVtoOutcomeStoreForTests();
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

describe('#559 §6.1 shared VTO outcome store', () => {
  it('shares one query and one snapshot across two subscribers for the same effect, and stops after the last unmount', async () => {
    const pending = deferred<VtoStatusResponse>();
    read.mockReturnValue(pending.promise);
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribeFirst = subscribeVtoOutcome(EFFECT, first);
    const unsubscribeSecond = subscribeVtoOutcome(EFFECT, second);
    await flush();

    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[0]).toBe(EFFECT);
    pending.resolve(status('Pending', 1));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'pending', stateVersion: 1 });
    expect(getVtoOutcomeSnapshot(EFFECT)).toBe(getVtoOutcomeSnapshot(EFFECT));
    expect(first).toHaveBeenCalled();
    expect(second).toHaveBeenCalled();

    // One of two cards unmounts: the remaining card keeps the single timer.
    unsubscribeFirst();
    read.mockResolvedValue(status('Pending', 2));
    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS);
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect(getVtoOutcomeSnapshot(EFFECT).stateVersion).toBe(2);

    unsubscribeSecond();
    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS * 3);
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('reads on mount and again after remount/reload, starting from loading rather than keeping the old snapshot', async () => {
    read.mockResolvedValue(status('Pending', 1));
    const firstUnsub = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    expect(getVtoOutcomeSnapshot(EFFECT).phase).toBe('pending');
    firstUnsub();

    read.mockResolvedValue(status('Complete', 2, { imageId: IMAGE, url: URL1 }));
    expect(getVtoOutcomeSnapshot(EFFECT).phase).toBe('loading');
    const secondUnsub = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({
      phase: 'complete',
      stateVersion: 2,
      imageId: IMAGE,
      imageUrl: URL1,
    });
    secondUnsub();
  });

  it('deduplicates an explicit focus trigger while a read is in flight', async () => {
    const pending = deferred<VtoStatusResponse>();
    read.mockReturnValue(pending.promise);
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    pending.resolve(status('Pending', 1));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT).phase).toBe('pending');
    unsubscribe();
  });

  it('polls about every 10s only while visible and nonterminal, then stops on Complete', async () => {
    read.mockResolvedValue(status('Pending', 1));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(read).toHaveBeenCalledTimes(1);

    read.mockResolvedValue(status('Processing', 2));
    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS - 1);
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'processing', stateVersion: 2 });

    read.mockResolvedValue(status('Complete', 3, { imageId: IMAGE, url: URL1 }));
    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS);
    await flush();
    expect(read).toHaveBeenCalledTimes(3);
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({
      phase: 'complete',
      stateVersion: 3,
      imageId: IMAGE,
      imageUrl: URL1,
    });

    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS * 6);
    await flush();
    expect(read).toHaveBeenCalledTimes(3);
    unsubscribe();
  });

  it('triggers a read on focus, reconnect and visible, and resumes after hidden stops the timer', async () => {
    read.mockResolvedValue(status('Pending', 1));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    read.mockClear();

    read.mockResolvedValue(status('Processing', 2));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    expect(getVtoOutcomeSnapshot(EFFECT).phase).toBe('processing');

    read.mockResolvedValue(status('Complete', 3, { imageId: IMAGE, url: URL1 }));
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect(getVtoOutcomeSnapshot(EFFECT).phase).toBe('complete');

    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    read.mockClear();
    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS * 3);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    await flush();
    expect(read).not.toHaveBeenCalled();

    read.mockResolvedValue(status('Complete', 3, { imageId: IMAGE, url: URL2 }));
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'complete', imageUrl: URL2 });
    unsubscribe();
  });

  it('stops timers when hidden while pending and resumes from the Service state when visible again', async () => {
    read.mockResolvedValue(status('Pending', 1));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    read.mockClear();
    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS * 4);
    await flush();
    expect(read).not.toHaveBeenCalled();

    read.mockResolvedValue(status('Processing', 2));
    visibility = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'processing', stateVersion: 2 });

    unsubscribe();
    read.mockClear();
    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS * 3);
    await flush();
    expect(read).not.toHaveBeenCalled();
  });

  it('ignores a lower state_version response after a newer terminal outcome', async () => {
    read.mockResolvedValue(status('Pending', 1));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    read.mockResolvedValue(status('Complete', 5, { imageId: IMAGE, url: URL1 }));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'complete', stateVersion: 5 });

    read.mockResolvedValue(status('Processing', 4));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({
      phase: 'complete',
      stateVersion: 5,
      imageId: IMAGE,
      imageUrl: URL1,
    });
    unsubscribe();
  });

  it('keeps Complete when an equal-version Pending, Processing or Failed arrives, but refreshes image identity/URL at that equal version', async () => {
    read.mockResolvedValue(status('Complete', 5, { imageId: IMAGE, url: URL1 }));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({
      phase: 'complete',
      stateVersion: 5,
      imageId: IMAGE,
      imageUrl: URL1,
    });

    for (const incoming of [
      status('Pending', 5),
      status('Processing', 5),
      status('Failed', 5, { error_message: 'equal-version failure' }),
    ]) {
      read.mockResolvedValueOnce(incoming);
      window.dispatchEvent(new Event('focus'));
      await flush();
      expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({
        phase: 'complete',
        stateVersion: 5,
        imageId: IMAGE,
        imageUrl: URL1,
      });
    }

    // An equal-version Complete may replace only the image identity and fresh
    // signed URL; the status remains Complete.
    read.mockResolvedValueOnce(status('Complete', 5, { imageId: 'image-result-2', url: URL2 }));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({
      phase: 'complete',
      stateVersion: 5,
      imageId: 'image-result-2',
      imageUrl: URL2,
    });
    unsubscribe();
  });

  it('keeps Failed when an equal-version nonterminal or Complete arrives, while a newer version is authoritative', async () => {
    read.mockResolvedValue(status('Failed', 4, { error_message: 'private detail' }));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'failed', stateVersion: 4 });

    for (const incoming of [
      status('Pending', 4),
      status('Processing', 4),
      status('Complete', 4, { imageId: IMAGE, url: URL1 }),
    ]) {
      read.mockResolvedValueOnce(incoming);
      window.dispatchEvent(new Event('focus'));
      await flush();
      expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({
        phase: 'failed',
        stateVersion: 4,
        imageId: null,
        imageUrl: null,
      });
    }

    read.mockResolvedValueOnce(status('Pending', 5));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({
      phase: 'pending',
      stateVersion: 5,
      imageId: null,
      imageUrl: null,
    });
    read.mockResolvedValueOnce(status('Processing', 6));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'processing', stateVersion: 6 });
    read.mockResolvedValueOnce(status('Complete', 7, { imageId: IMAGE, url: URL1 }));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({
      phase: 'complete',
      stateVersion: 7,
      imageId: IMAGE,
      imageUrl: URL1,
    });
    unsubscribe();
  });

  it('does not let an equal-version different nonterminal replace the held status, but recovers the same status after a transient failure', async () => {
    read.mockResolvedValueOnce(status('Pending', 2));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'pending', stateVersion: 2 });

    read.mockResolvedValueOnce(status('Processing', 2));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'pending', stateVersion: 2 });

    read.mockRejectedValueOnce(Object.assign(new Error('temporary'), { response: { status: 503 } }));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'unavailable', stateVersion: 2 });

    // Same known status at the same version restores the UI after the
    // transport-only unavailable state, without changing status fields.
    read.mockResolvedValueOnce(status('Pending', 2));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'pending', stateVersion: 2 });
    unsubscribe();
  });

  it('ignores a late response from a timed-out read after a newer read settled', async () => {
    const first = deferred<VtoStatusResponse>();
    const second = deferred<VtoStatusResponse>();
    read.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(read).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(VTO_OUTCOME_TIMEOUT_MS);
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT).phase).toBe('unavailable');
    expect((read.mock.calls[0]?.[2] as AbortSignal | undefined)?.aborted).toBe(true);

    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS);
    await flush();
    expect(read).toHaveBeenCalledTimes(2);
    second.resolve(status('Complete', 6, { imageId: IMAGE, url: URL2 }));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'complete', stateVersion: 6 });

    first.resolve(status('Pending', 2));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({
      phase: 'complete',
      stateVersion: 6,
      imageId: IMAGE,
      imageUrl: URL2,
    });
    unsubscribe();
  });

  it('turns 5xx, unknown status and timeout into temporary-unavailable, then recovers without a Failed claim', async () => {
    read.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { response: { status: 503 } }));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT).phase).toBe('unavailable');

    read.mockResolvedValue({ ...status('Pending', 3), status: 'Queued' } as unknown as VtoStatusResponse);
    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS);
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT).phase).toBe('unavailable');
    expect(getVtoOutcomeSnapshot(EFFECT).stateVersion).toBe(3);

    const pending = deferred<VtoStatusResponse>();
    read.mockReturnValueOnce(pending.promise);
    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS);
    await flush();
    vi.advanceTimersByTime(VTO_OUTCOME_TIMEOUT_MS);
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT).phase).toBe('unavailable');

    read.mockResolvedValue(status('Processing', 4));
    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS);
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'processing', stateVersion: 4 });
    unsubscribe();
  });

  it('maps a bounded Failed response without exposing its raw error_message and never includes a refund claim', async () => {
    read.mockResolvedValue(status('Failed', 4, { error_message: 'provider-private-detail-RAW' }));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    const snapshot = getVtoOutcomeSnapshot(EFFECT);
    expect(snapshot).toMatchObject({ phase: 'failed', stateVersion: 4, imageId: null, imageUrl: null });
    expect(JSON.stringify(snapshot)).not.toContain('provider-private-detail-RAW');
    expect(JSON.stringify(snapshot).toLowerCase()).not.toContain('refund');
    unsubscribe();
  });

  it('maps 404/deleted/foreign to not_found and stops polling', async () => {
    read.mockRejectedValueOnce(Object.assign(new Error('missing'), { response: { status: 404 } }));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT).phase).toBe('not_found');
    read.mockClear();
    vi.advanceTimersByTime(VTO_OUTCOME_POLL_MS * 5);
    await flush();
    expect(read).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('keeps a Complete outcome when a later focus refresh has a transient 5xx and refreshes the URL at the same version', async () => {
    read.mockResolvedValue(status('Complete', 3, { imageId: IMAGE, url: URL1 }));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT).imageUrl).toBe(URL1);

    read.mockRejectedValueOnce(Object.assign(new Error('temporary'), { response: { status: 500 } }));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'complete', imageId: IMAGE, imageUrl: URL1 });

    read.mockResolvedValue(status('Complete', 3, { imageId: IMAGE, url: URL2 }));
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT)).toMatchObject({ phase: 'complete', imageUrl: URL2 });
    unsubscribe();
  });

  it('keeps the signed URL memory-only: no web storage and no console output contains it', async () => {
    localStorage.clear();
    sessionStorage.clear();
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const)
      .map((method) => vi.spyOn(console, method));
    read.mockResolvedValue(status('Complete', 2, {
      imageId: IMAGE,
      url: URL1,
      urls: { original: URL2, display: URL1, thumb: null },
    }));
    const unsubscribe = subscribeVtoOutcome(EFFECT, vi.fn());
    await flush();
    expect(getVtoOutcomeSnapshot(EFFECT).imageUrl).toBe(URL1);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    for (const spy of spies) {
      expect(spy.mock.calls.some((args) => args.join(' ').includes('fresh-secret'))).toBe(false);
      spy.mockRestore();
    }
    unsubscribe();
    expect(getVtoOutcomeSnapshot(EFFECT).imageUrl).toBeNull();
  });
});
