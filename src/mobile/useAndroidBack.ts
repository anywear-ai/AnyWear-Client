import { useEffect } from 'react';
import { isTauri } from '@tauri-apps/api/core';

import { createBackCoordinator } from './backCoordinator';

export interface AndroidBackRuntime {
  isAndroidTauri: () => boolean;
  register: (
    handler: () => void,
  ) => Promise<{ unregister: () => Promise<void> | void }>;
}

export function isAndroidTauriRuntime(): boolean {
  if (!isTauri()) return false;
  return typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);
}

function defaultRuntime(): AndroidBackRuntime {
  return {
    isAndroidTauri: isAndroidTauriRuntime,
    async register(handler) {
      const { onBackButtonPress } = await import('@tauri-apps/api/app');
      const listener = await onBackButtonPress(() => handler());
      return {
        unregister: async () => {
          await listener.unregister();
        },
      };
    },
  };
}

/**
 * Registers one serialized listener only in the Android Tauri runtime. Late
 * listener resolutions after disposal are immediately unregistered.
 */
export async function registerAndroidBack(
  runtime: AndroidBackRuntime = defaultRuntime(),
): Promise<() => Promise<void>> {
  if (!runtime.isAndroidTauri()) return async () => undefined;

  const coordinator = createBackCoordinator();
  let disposed = false;
  let unregister: (() => Promise<void> | void) | null = null;
  const registration = runtime.register(() => {
    if (disposed) return;
    void coordinator.handleBack();
  });

  const cleanup = async () => {
    disposed = true;
    const current = unregister;
    unregister = null;
    if (current !== null) await current();
  };

  try {
    const listener = await registration;
    if (disposed) {
      await listener.unregister();
      return cleanup;
    }
    unregister = () => listener.unregister();
  } catch {
    // While no listener is ready the platform owns Back. There is no Kotlin
    // fallback and no duplicate retry after disposal.
  }

  return cleanup;
}

export function AndroidBackCoordinator({ runtime }: { runtime?: AndroidBackRuntime } = {}) {
  useEffect(() => {
    let active = true;
    let cleanup: (() => Promise<void>) | null = null;
    void registerAndroidBack(runtime).then((release) => {
      if (active) cleanup = release;
      else void release();
    });
    return () => {
      active = false;
      if (cleanup !== null) {
        const release = cleanup;
        cleanup = null;
        void release();
      }
    };
  }, [runtime]);

  return null;
}
