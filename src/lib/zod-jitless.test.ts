import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('disables the Zod JIT probe before any schemas load', async () => {
  vi.stubGlobal('__zod_globalConfig', undefined);
  await import('./zod-jitless');
  expect(globalThis).toHaveProperty('__zod_globalConfig.jitless', true);
});

it('keeps the existing configuration shared by Zod copies', async () => {
  const localeError = vi.fn();
  const config = { jitless: false, localeError };
  vi.stubGlobal('__zod_globalConfig', config);
  await import('./zod-jitless');
  expect(Reflect.get(globalThis, '__zod_globalConfig')).toBe(config);
  expect(config).toEqual({ jitless: true, localeError });
});
