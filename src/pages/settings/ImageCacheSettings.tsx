import { useCallback, useEffect, useState } from 'react';
import {
  configureImageCache,
  getImageCacheStats,
  imageCacheReady,
  purgeImageCache,
  type ImageCacheStats,
} from '../../lib/imageCache';

const MIB = 1024 * 1024;

/** The cap choices each platform offers, inside its recorded range. */
const NATIVE_CAP_CHOICES_MIB = [32, 64, 128, 256, 512] as const;
const WEB_CAP_CHOICES_MIB = [32, 64, 128] as const;

/** Bytes as whole mebibytes, so the read-out stays a short sentence. */
function formatMiB(bytes: number): string {
  const value = Math.round((bytes / MIB) * 10) / 10;
  return `${value} MiB`;
}

/** The counters, usage and controls of the local image cache. */
export default function ImageCacheSettings() {
  const [stats, setStats] = useState<ImageCacheStats | null>(null);
  const [isClearing, setIsClearing] = useState(false);

  const refresh = useCallback(() => {
    setStats(getImageCacheStats());
  }, []);

  useEffect(() => {
    let active = true;
    // The ledger's entry count is only settled once the cache has loaded, so the
    // read-out waits for that first: a number that is not settled is not shown.
    void imageCacheReady().then(() => {
      if (active) setStats(getImageCacheStats());
    });
    return () => {
      active = false;
    };
  }, []);

  const choices = stats !== null && !stats.persistent ? WEB_CAP_CHOICES_MIB : NATIVE_CAP_CHOICES_MIB;
  const capMiB = stats === null ? null : Math.round(stats.capBytes / MIB);

  const handleCapChange = async (event: React.ChangeEvent<HTMLSelectElement>) => {
    const capBytes = Number(event.target.value) * MIB;
    await configureImageCache({ capBytes });
    refresh();
  };

  const handleClear = async () => {
    setIsClearing(true);
    try {
      await purgeImageCache();
    } finally {
      setIsClearing(false);
      refresh();
    }
  };

  return (
    <section aria-labelledby="image-cache-heading" className="bg-white shadow rounded-lg p-6">
      <h2 id="image-cache-heading" className="text-lg font-semibold text-gray-900 mb-1">
        Image cache
      </h2>
      <p className="text-sm text-gray-600 mb-4">
        Images you have already seen are kept on this device, up to a size limit, and reused instead
        of downloading them again.
      </p>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <dt className="text-xs font-medium text-gray-500 uppercase tracking-wider">Hits</dt>
          <dd data-testid="image-cache-hits" className="text-lg font-semibold text-gray-900">
            {stats?.hits ?? '—'}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-gray-500 uppercase tracking-wider">Misses</dt>
          <dd data-testid="image-cache-misses" className="text-lg font-semibold text-gray-900">
            {stats?.misses ?? '—'}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-gray-500 uppercase tracking-wider">Fallbacks</dt>
          <dd data-testid="image-cache-fallbacks" className="text-lg font-semibold text-gray-900">
            {stats?.fallbacks ?? '—'}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-gray-500 uppercase tracking-wider">Too large</dt>
          <dd data-testid="image-cache-refused" className="text-lg font-semibold text-gray-900">
            {stats?.refusedTooLarge ?? '—'}
          </dd>
        </div>
      </dl>

      <p data-testid="image-cache-usage" className="mt-4 text-sm text-gray-700">
        {stats === null
          ? 'Reading the cache…'
          : `${stats.entries} ${stats.entries === 1 ? 'image' : 'images'} stored · ${formatMiB(stats.usedBytes)} of ${formatMiB(stats.capBytes)} used`}
      </p>

      {/* Which scope the counters have is a property of the platform, not a
          preference, so it is stated rather than offered. */}
      <p data-testid="image-cache-scope" className="mt-1 text-xs text-gray-500">
        {stats === null
          ? ''
          : stats.persistent
            ? 'Counters are kept on this device. Cached images survive a restart.'
            : 'Counters and cached images last for this page session only; a reload starts empty.'}
      </p>

      <div className="mt-5 flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="image-cache-cap" className="block text-sm font-medium text-gray-700 mb-1">
            Size limit
          </label>
          <select
            id="image-cache-cap"
            value={capMiB ?? ''}
            onChange={(event) => { void handleCapChange(event); }}
            disabled={stats === null}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-indigo-600 focus:outline-none focus:ring-2 focus:ring-indigo-600 disabled:opacity-50"
          >
            {choices.map((choice) => (
              <option key={choice} value={choice}>
                {choice} MiB
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          onClick={() => { void handleClear(); }}
          disabled={isClearing || stats === null}
          className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-indigo-600 disabled:opacity-50"
        >
          {isClearing ? 'Clearing…' : 'Clear cached images'}
        </button>
      </div>
    </section>
  );
}
