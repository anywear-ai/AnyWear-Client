/**
 * Test support for the image cache. It is imported by tests only; no
 * application module references it, so it never reaches a built bundle.
 */

import { resolveImage } from './imageCache';

/** Defines the object URL functions jsdom does not implement. */
export function stubObjectUrls(): void {
  let created = 0;
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: () => `blob:test-${(created += 1)}`,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => {},
  });
}

/**
 * Puts one entry in the session cache through the cache's own download path, so
 * the ledger and the byte store agree exactly as they do after a paint. The
 * installed store must be the one the test asserts against.
 */
export async function seedCachedImage(cacheKey: string, bytes = 8): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(bytes),
  })) as unknown as typeof fetch;
  try {
    await resolveImage(`https://s3.example/${cacheKey}.webp`, cacheKey);
  } finally {
    globalThis.fetch = originalFetch;
  }
}
