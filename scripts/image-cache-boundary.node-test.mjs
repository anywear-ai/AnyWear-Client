// The image cache's platform boundary, pinned as source rather than behaviour.
//
// ADR-0003 §1 puts every cache decision in one behaviour module and lets the
// platform supply only a byte store behind a four-operation port. Two source
// facts follow from that and nothing in the behaviour tests can catch their
// loss: the behaviour module must not reach for a platform package, and the one
// `isTauri` branch in the cache must be the store selection. A second branch
// anywhere else would be a second policy by construction.
//
// Run with `pnpm run test:run`, which includes this file in its `node --test` list.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));

export const BEHAVIOUR_FILE = 'src/lib/imageCache.ts';
export const SELECTOR_FILE = 'src/lib/imageCacheStore.ts';
export const TAURI_STORE_FILE = 'src/lib/imageCacheStore.tauri.ts';
export const WEB_STORE_FILE = 'src/lib/imageCacheStore.web.ts';

/** Every module that implements or consumes the cache's byte store. */
export const CACHE_MODULES = [
  BEHAVIOUR_FILE,
  SELECTOR_FILE,
  TAURI_STORE_FILE,
  WEB_STORE_FILE,
  'src/lib/imageCacheCleanup.ts',
];

function read(relativePath) {
  try {
    return readFileSync(join(repositoryRoot, relativePath), 'utf8');
  } catch (error) {
    throw new Error(`${relativePath} cannot be read: ${error.message}`);
  }
}

/** Every import specifier in one source file. */
export function importSpecifiers(source) {
  const specifiers = [];
  const pattern = /(?:^|\n)\s*import\s+(?:type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g;
  let match;
  while ((match = pattern.exec(source)) !== null) specifiers.push(match[1]);
  return specifiers;
}

/** Every way the cache's platform boundary has drifted. */
export function boundaryViolations(sources) {
  const violations = [];

  const behaviourImports = importSpecifiers(sources[BEHAVIOUR_FILE] ?? '');
  for (const specifier of behaviourImports) {
    if (specifier.startsWith('@tauri-apps/') || specifier === '@tauri-apps/api' || specifier.startsWith('@tauri-apps')) {
      violations.push(
        `${BEHAVIOUR_FILE} imports \`${specifier}\`; the behaviour module must reach the platform only through the byte-store port, so it may not name a Tauri package`,
      );
    }
    if (/imageCacheStore\.(tauri|web)/.test(specifier)) {
      violations.push(
        `${BEHAVIOUR_FILE} imports \`${specifier}\`; the behaviour module must not select an adapter, only the port must`,
      );
    }
  }

  if ((sources[BEHAVIOUR_FILE] ?? '').includes('isTauri')) {
    violations.push(
      `${BEHAVIOUR_FILE} names \`isTauri\`; the platform branch belongs to the store selection in ${SELECTOR_FILE}`,
    );
  }

  const selector = sources[SELECTOR_FILE] ?? '';
  const selectorBranches = selector.match(/isTauri\(/g) ?? [];
  if (selectorBranches.length !== 1) {
    violations.push(
      `${SELECTOR_FILE} must hold exactly one \`isTauri()\` branch - the store selection - found ${selectorBranches.length}`,
    );
  }
  for (const adapter of ['imageCacheStore.tauri', 'imageCacheStore.web']) {
    if (!selector.includes(`from './${adapter}'`)) {
      violations.push(`${SELECTOR_FILE} must import the \`${adapter}\` adapter; it is the one module that chooses between them`);
    }
  }

  for (const adapterFile of [TAURI_STORE_FILE, WEB_STORE_FILE]) {
    const adapter = sources[adapterFile] ?? '';
    if (adapter.includes('isTauri')) {
      violations.push(`${adapterFile} names \`isTauri\`; an adapter is chosen, it never chooses`);
    }
  }

  // The adapters may know one platform each; neither may import the other, and
  // neither may import the behaviour module, which would invert the port.
  for (const [adapterFile, forbidden] of [
    [TAURI_STORE_FILE, "from './imageCacheStore.web'"],
    [WEB_STORE_FILE, "from './imageCacheStore.tauri'"],
  ]) {
    if ((sources[adapterFile] ?? '').includes(forbidden)) {
      violations.push(`${adapterFile} imports \`${forbidden}\`; an adapter must not import the other platform's store`);
    }
  }
  for (const adapterFile of [TAURI_STORE_FILE, WEB_STORE_FILE]) {
    if (importSpecifiers(sources[adapterFile] ?? '').some((specifier) => specifier === './imageCache')) {
      violations.push(`${adapterFile} imports the behaviour module; the port flows from the behaviour to the adapter, never back`);
    }
  }

  return violations;
}

/** The checked-in cache sources. */
function checkedInSources() {
  const sources = {};
  for (const relativePath of CACHE_MODULES) sources[relativePath] = read(relativePath);
  return sources;
}

test('the checked-in cache keeps its platform boundary', () => {
  assert.deepEqual(boundaryViolations(checkedInSources()), []);
});

test('rejects a behaviour module that imports a platform package', () => {
  for (const specifier of ['@tauri-apps/api/core', '@tauri-apps/plugin-fs', '@tauri-apps/api/path']) {
    const violations = boundaryViolations({
      [BEHAVIOUR_FILE]: `import { isTauri } from '${specifier}';\nexport const value = 1;\n`,
      [SELECTOR_FILE]: "import { createTauriImageCacheStore } from './imageCacheStore.tauri';\nimport { createWebImageCacheStore } from './imageCacheStore.web';\nexport const store = isTauri() ? a : b;\n",
      [TAURI_STORE_FILE]: "import type { ImageCacheStore } from './imageCacheStore';\n",
      [WEB_STORE_FILE]: "import type { ImageCacheStore } from './imageCacheStore';\n",
    });
    assert.ok(
      violations.some((violation) => violation.includes(specifier)),
      `\`${specifier}\` must be rejected: ${JSON.stringify(violations)}`,
    );
  }
});

test('rejects a second platform branch or a missing selector branch', () => {
  const base = {
    [BEHAVIOUR_FILE]: 'export const value = 1;\n',
    [SELECTOR_FILE]: "import { createTauriImageCacheStore } from './imageCacheStore.tauri';\nimport { createWebImageCacheStore } from './imageCacheStore.web';\nexport const store = isTauri() ? a : b;\n",
    [TAURI_STORE_FILE]: "import type { ImageCacheStore } from './imageCacheStore';\n",
    [WEB_STORE_FILE]: "import type { ImageCacheStore } from './imageCacheStore';\n",
  };
  assert.deepEqual(boundaryViolations(base), []);

  const secondBranch = boundaryViolations({
    ...base,
    [BEHAVIOUR_FILE]: 'export const store = isTauri() ? a : b;\n',
  });
  assert.ok(secondBranch.some((violation) => violation.includes('names `isTauri`')), JSON.stringify(secondBranch));

  const doubled = boundaryViolations({
    ...base,
    [SELECTOR_FILE]: `${base[SELECTOR_FILE]}export const again = isTauri() ? a : b;\n`,
  });
  assert.ok(doubled.some((violation) => violation.includes('exactly one')), JSON.stringify(doubled));

  const adapterBranch = boundaryViolations({
    ...base,
    [TAURI_STORE_FILE]: 'export const native = isTauri();\n',
  });
  assert.ok(adapterBranch.some((violation) => violation.includes('an adapter is chosen')), JSON.stringify(adapterBranch));

  const missingAdapter = boundaryViolations({
    ...base,
    [SELECTOR_FILE]: 'export const store = isTauri() ? a : b;\n',
  });
  assert.ok(missingAdapter.some((violation) => violation.includes('imageCacheStore.tauri')), JSON.stringify(missingAdapter));
});

test('rejects an adapter that imports the behaviour module or the other platform', () => {
  const base = {
    [BEHAVIOUR_FILE]: 'export const value = 1;\n',
    [SELECTOR_FILE]: "import { createTauriImageCacheStore } from './imageCacheStore.tauri';\nimport { createWebImageCacheStore } from './imageCacheStore.web';\nexport const store = isTauri() ? a : b;\n",
    [TAURI_STORE_FILE]: "import type { ImageCacheStore } from './imageCacheStore';\n",
    [WEB_STORE_FILE]: "import type { ImageCacheStore } from './imageCacheStore';\n",
  };

  const backImport = boundaryViolations({
    ...base,
    [TAURI_STORE_FILE]: "import { cacheFileExtension } from './imageCache';\n",
  });
  assert.ok(backImport.some((violation) => violation.includes('the port flows from the behaviour')), JSON.stringify(backImport));

  const crossImport = boundaryViolations({
    ...base,
    [WEB_STORE_FILE]: "import { createTauriImageCacheStore } from './imageCacheStore.tauri';\n",
  });
  assert.ok(crossImport.some((violation) => violation.includes("must not import the other platform's store")), JSON.stringify(crossImport));
});
