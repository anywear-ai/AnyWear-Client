// Import first in both entry points. Even Zod's caught new Function() probe
// reports a violation under the packaged Client's script-src 'self' CSP.
const runtime = globalThis as { __zod_globalConfig?: { jitless?: boolean } };
(runtime.__zod_globalConfig ??= {}).jitless = true;

export {};
