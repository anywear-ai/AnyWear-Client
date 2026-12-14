#!/usr/bin/env node
// Materialize and verify the vendored official UI sources.
//
// `src/components/ui/**`, `src/components/assistant-ui/**` and the official
// hooks/utility are copied verbatim from frozen upstream snapshots:
//
//   * shadcn/ui `base-nova` / neutral output of shadcn@4.24.1
//     (`vendor/official-ui/shadcn-base-nova.generated.json`), and
//   * the assistant-ui `thread` registry closure (18 registry items, 21 file
//     entries, 20 unique files) pinned to @assistant-ui/react@0.15.40 at
//     source commit 49576871e4c83e55296ea9513da8532d8b50f76b
//     (`vendor/official-ui/assistant-ui-thread-registry.json`).
//
// Every vendored file is recorded with its SHA-256 in
// `vendor/official-ui/official-ui-manifest.json`. `--check` (the CI gate) fails
// when a file is edited, renamed or missing, or when a file appears in an
// official directory without a manifest entry. Materializing never transforms
// content: shadcn registry paths keep their declared `src/components/ui/…` /
// `src/hooks/…` location, and assistant-ui files keep the registry's
// `components/assistant-ui/…` / `hooks/…` location under `src/`.
//
// Usage:
//   node scripts/vendor-official-ui.mjs          write every declared file
//   node scripts/vendor-official-ui.mjs --check  verify byte identity only

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPOSITORY_ROOT = fileURLToPath(new URL('../', import.meta.url));
export const SNAPSHOT_DIRECTORY = 'vendor/official-ui';
export const SHADCN_SNAPSHOT_PATH = `${SNAPSHOT_DIRECTORY}/shadcn-base-nova.generated.json`;
export const ASSISTANT_UI_SNAPSHOT_PATH = `${SNAPSHOT_DIRECTORY}/assistant-ui-thread-registry.json`;
export const MANIFEST_PATH = `${SNAPSHOT_DIRECTORY}/official-ui-manifest.json`;

/** Directories whose complete content is official vendored source. */
const VENDORED_DIRECTORIES = ['src/components/ui', 'src/components/assistant-ui'];
/** Official generated files that live among application files. */
const VENDORED_FILES = [
  'src/hooks/use-mobile.ts',
  'src/hooks/use-attachment-src.ts',
  'src/hooks/use-copy-to-clipboard.ts',
  'src/lib/utils.ts',
];
const EXCLUDED_ASSISTANT_UI = ['elements/approval-card', 'elements/receipt-focus'];
const EXPECTED_CLOSURE = { item: 'thread', items: 18, fileEntries: 21, uniqueFiles: 20 };

export function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

function readText(root, relativePath) {
  return readFileSync(join(root, relativePath), 'utf8');
}

function walkFiles(directory, base) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full, base));
    else files.push(relative(base, full).replaceAll('\\', '/'));
  }
  return files;
}

/** The repository path a registry item declares for one of its files. */
export function repositoryPathForAssistantUi(registryPath) {
  if (registryPath.startsWith('components/assistant-ui/')) return `src/${registryPath}`;
  if (registryPath.startsWith('hooks/')) return `src/${registryPath}`;
  throw new Error(`Unexpected assistant-ui registry path: ${registryPath}`);
}

/**
 * Reads the frozen snapshots and manifest and derives the expected content of
 * every vendored file. Throws on a malformed or internally inconsistent
 * snapshot, so a tampered manifest cannot silently weaken the check.
 */
export function loadOfficialUiExpectations(root = REPOSITORY_ROOT) {
  const manifest = JSON.parse(readText(root, MANIFEST_PATH));
  const shadcnSnapshotText = readText(root, SHADCN_SNAPSHOT_PATH);
  const assistantUiSnapshotText = readText(root, ASSISTANT_UI_SNAPSHOT_PATH);

  for (const [key, text, path] of [
    ['shadcn', shadcnSnapshotText, SHADCN_SNAPSHOT_PATH],
    ['assistantUi', assistantUiSnapshotText, ASSISTANT_UI_SNAPSHOT_PATH],
  ]) {
    const entry = manifest.registrySnapshot?.[key];
    if (entry?.path !== path) throw new Error(`manifest snapshot path mismatch for ${key}`);
    if (entry.sha256 !== sha256(text)) throw new Error(`snapshot ${path} does not match its manifest SHA-256`);
  }

  const shadcn = JSON.parse(shadcnSnapshotText);
  const assistantUi = JSON.parse(assistantUiSnapshotText);

  const generated = { shadcn: shadcn.generator, assistantUi: assistantUi.pins };
  if (manifest.generator?.version !== '4.24.1' || manifest.generator?.style !== 'base-nova'
    || manifest.generator?.baseColor !== 'neutral') {
    throw new Error('the manifest must pin shadcn 4.24.1 base-nova neutral');
  }
  if (generated.shadcn?.version !== '4.24.1' || generated.shadcn?.style !== 'base-nova') {
    throw new Error('the shadcn snapshot must pin 4.24.1 base-nova');
  }
  if (assistantUi.registryClosure?.item !== EXPECTED_CLOSURE.item
    || assistantUi.registryClosure?.items !== EXPECTED_CLOSURE.items
    || assistantUi.registryClosure?.fileEntries !== EXPECTED_CLOSURE.fileEntries
    || assistantUi.registryClosure?.uniqueFiles !== EXPECTED_CLOSURE.uniqueFiles) {
    throw new Error('the assistant-ui closure is not the pinned thread closure (18/21/20)');
  }
  if (manifest.assistantUi?.version !== '0.15.40'
    || manifest.assistantUi?.sourceCommit !== '49576871e4c83e55296ea9513da8532d8b50f76b'
    || manifest.assistantUi?.registryClosure?.items !== 18
    || manifest.assistantUi?.registryClosure?.fileEntries !== 21
    || manifest.assistantUi?.registryClosure?.uniqueFiles !== 20) {
    throw new Error('the manifest assistant-ui pin is not 0.15.40 at the approved source commit');
  }

  for (const excluded of EXCLUDED_ASSISTANT_UI) {
    const names = new Set(assistantUi.items.flatMap(({ item }) => (item.files ?? []).map((file) => file.path)));
    if ([...names].some((name) => name.includes(excluded))) throw new Error(`excluded registry item present: ${excluded}`);
    if (assistantUi.items.some(({ url }) => url.includes(excluded.replace('elements/', 'elements-')))) {
      throw new Error(`excluded registry item URL present: ${excluded}`);
    }
  }

  /** @type {Map<string, {content: string, sha256: string, source: string}>} */
  const expected = new Map();
  for (const file of shadcn.files ?? []) {
    if (typeof file.path !== 'string' || typeof file.content !== 'string') throw new Error('invalid shadcn snapshot file');
    if (file.sha256 !== sha256(file.content)) throw new Error(`shadcn snapshot hash mismatch: ${file.path}`);
    if (expected.has(file.path)) throw new Error(`duplicate vendored path: ${file.path}`);
    expected.set(file.path, { content: file.content, sha256: file.sha256, source: 'shadcn-ui' });
  }

  const entries = [];
  const unique = new Map();
  for (const { url, item } of assistantUi.items) {
    for (const file of item.files ?? []) {
      entries.push({ url, file });
      unique.set(file.path, file.content);
    }
  }
  if (assistantUi.items.length !== EXPECTED_CLOSURE.items
    || entries.length !== EXPECTED_CLOSURE.fileEntries
    || unique.size !== EXPECTED_CLOSURE.uniqueFiles) {
    throw new Error(`assistant-ui snapshot closure count mismatch: ${assistantUi.items.length}/${entries.length}/${unique.size}`);
  }
  for (const { url, file } of entries) {
    const repoPath = repositoryPathForAssistantUi(file.path);
    const previous = expected.get(repoPath);
    if (previous !== undefined) {
      if (previous.content !== file.content) throw new Error(`conflicting duplicate vendored path: ${repoPath}`);
      continue;
    }
    expected.set(repoPath, { content: file.content, sha256: sha256(file.content), source: 'assistant-ui-registry', registryUrl: url });
  }

  // The manifest must cover exactly the same files as the snapshots, with the
  // same content hash. This binds the provenance record to the materializer.
  const manifestFiles = new Map((manifest.files ?? []).map((file) => [file.path, file]));
  if (manifestFiles.size !== manifest.files?.length) throw new Error('duplicate paths in the manifest');
  if (manifestFiles.size !== expected.size) {
    throw new Error(`manifest covers ${manifestFiles.size} files but the snapshots declare ${expected.size}`);
  }
  for (const [filePath, expectation] of expected) {
    const recorded = manifestFiles.get(filePath);
    if (recorded === undefined) throw new Error(`manifest does not cover ${filePath}`);
    if (recorded.sha256 !== expectation.sha256) throw new Error(`manifest SHA-256 mismatch for ${filePath}`);
    if (recorded.source !== expectation.source) throw new Error(`manifest source mismatch for ${filePath}`);
  }
  if (expected.size !== 55) throw new Error(`expected 55 vendored official files, found ${expected.size}`);

  return { manifest, expected };
}

/** Byte-identity and inventory verification without writing anything. */
export function verifyOfficialUi(root = REPOSITORY_ROOT) {
  const errors = [];
  const { manifest, expected } = loadOfficialUiExpectations(root);

  for (const [filePath, expectation] of expected) {
    let actual;
    try {
      actual = readFileSync(join(root, filePath));
    } catch {
      errors.push(`missing: ${filePath}`);
      continue;
    }
    const actualSha = sha256(actual);
    if (actualSha !== expectation.sha256) {
      errors.push(`modified: ${filePath} (manifest ${expectation.sha256.slice(0, 12)}…, actual ${actualSha.slice(0, 12)}…)`);
    }
  }

  const present = new Set();
  for (const directory of VENDORED_DIRECTORIES) {
    const absolute = join(root, directory);
    try {
      for (const file of walkFiles(absolute, join(root, ''))) present.add(file.replaceAll('\\', '/'));
    } catch {
      errors.push(`missing directory: ${directory}`);
    }
  }
  for (const file of VENDORED_FILES) {
    if (!expected.has(file)) errors.push(`official helper not covered by the manifest: ${file}`);
    try {
      readFileSync(join(root, file));
      present.add(file);
    } catch {
      errors.push(`missing: ${file}`);
    }
  }
  for (const file of present) {
    if (!expected.has(file)) errors.push(`unexpected file in the official UI inventory: ${file}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    counts: { files: expected.size, manifestFiles: manifest.files.length },
  };
}

/** Writes every declared file verbatim, then verifies the tree. */
export function materializeOfficialUi(root = REPOSITORY_ROOT) {
  const { expected } = loadOfficialUiExpectations(root);
  for (const [filePath, expectation] of expected) {
    const absolute = join(root, filePath);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, expectation.content);
  }
  return verifyOfficialUi(root);
}

function main(argv = process.argv.slice(2)) {
  const checkOnly = argv.includes('--check');
  const rootFlag = argv.indexOf('--root');
  const root = rootFlag >= 0 ? resolve(argv[rootFlag + 1]) : REPOSITORY_ROOT;
  const report = checkOnly ? verifyOfficialUi(root) : materializeOfficialUi(root);
  if (report.ok) {
    console.log(`${checkOnly ? 'verified' : 'materialized'} ${report.counts.files} official UI files from the frozen snapshots`);
    return;
  }
  console.error(`official UI ${checkOnly ? 'verification' : 'materialization'} failed:`);
  for (const error of report.errors) console.error(`  - ${error}`);
  process.exitCode = 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
