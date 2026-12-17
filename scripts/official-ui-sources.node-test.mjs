// The official UI sources are vendored, not authored: byte identity with the
// frozen snapshots is the contract (issue #487).

import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  ASSISTANT_UI_SNAPSHOT_PATH,
  MANIFEST_PATH,
  REPOSITORY_ROOT,
  SHADCN_SNAPSHOT_PATH,
  loadOfficialUiExpectations,
  materializeOfficialUi,
  sha256,
  verifyOfficialUi,
} from './vendor-official-ui.mjs';

const OFFICIAL_FILES = [
  'vendor/official-ui',
  'src/components/ui',
  'src/components/assistant-ui',
  'src/hooks/use-mobile.ts',
  'src/hooks/use-attachment-src.ts',
  'src/hooks/use-copy-to-clipboard.ts',
  'src/lib/utils.ts',
];

function scratchRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'anywear-official-ui-'));
  for (const file of OFFICIAL_FILES) cpSync(join(REPOSITORY_ROOT, file), join(dir, file), { recursive: true });
  return dir;
}

test('the manifest pins shadcn 4.24.1 base-nova and the assistant-ui 0.15.40 thread closure', () => {
  const { manifest, expected } = loadOfficialUiExpectations();

  assert.equal(manifest.generator.package, 'shadcn');
  assert.equal(manifest.generator.version, '4.24.1');
  assert.equal(manifest.generator.style, 'base-nova');
  assert.equal(manifest.generator.baseColor, 'neutral');
  assert.equal(manifest.generator.iconLibrary, 'lucide');
  assert.equal(manifest.generator.cssVariables, true);

  assert.equal(manifest.assistantUi.version, '0.15.40');
  assert.equal(manifest.assistantUi.sourceCommit, '49576871e4c83e55296ea9513da8532d8b50f76b');
  assert.deepEqual(manifest.assistantUi.registryClosure, {
    item: 'thread', items: 19, fileEntries: 22, uniqueFiles: 21,
  });

  const assistantUi = JSON.parse(readFileSync(join(REPOSITORY_ROOT, ASSISTANT_UI_SNAPSHOT_PATH), 'utf8'));
  assert.equal(assistantUi.items.length, 19, '19 registry items');
  const entries = assistantUi.items.flatMap(({ item }) => item.files);
  assert.equal(entries.length, 22, '22 declared file entries');
  assert.equal(new Set(entries.map((file) => file.path)).size, 21, '21 unique files');
  assert.deepEqual(
    entries.flatMap((file) => file.path).filter((path) => path.includes('approval-card')),
    [],
    'the superseded elements/approval-card is not in the closure',
  );
  assert.equal(
    assistantUi.items.some(({ url }) => url.includes('approval-card')),
    false,
    'the superseded elements/approval-card is not referenced',
  );

  const shadcn = JSON.parse(readFileSync(join(REPOSITORY_ROOT, SHADCN_SNAPSHOT_PATH), 'utf8'));
  assert.equal(shadcn.files.length, 36, '34 official ui components + use-mobile + utils');
  assert.equal(shadcn.files.filter((file) => file.path.startsWith('src/components/ui/')).length, 34);

  assert.equal(expected.size, 57, 'every vendored official file has a manifest entry');
  for (const file of manifest.files) {
    assert.match(file.sha256, /^[0-9a-f]{64}$/, `${file.path} has a SHA-256`);
    assert.equal(file.sha256, sha256(readFileSync(join(REPOSITORY_ROOT, file.path))), `${file.path} matches its manifest hash`);
  }
  for (const [filePath] of expected) {
    assert.ok(manifest.files.some((file) => file.path === filePath), `${filePath} is covered by the manifest`);
  }
});

test('the vendored tree is byte-identical to the frozen snapshots', () => {
  const report = verifyOfficialUi();
  assert.deepEqual(report.errors, []);
  assert.equal(report.ok, true);
  assert.equal(report.counts.files, 57);
});

test('the materializer is deterministic and rebuilds the same bytes', () => {
  const dir = scratchRoot();
  try {
    assert.equal(verifyOfficialUi(dir).ok, true);
    assert.equal(materializeOfficialUi(dir).ok, true);
    const first = readFileSync(join(dir, 'src/components/assistant-ui/elements/thread.aui.tsx'), 'utf8');
    const firstManifest = readFileSync(join(dir, MANIFEST_PATH), 'utf8');
    assert.equal(materializeOfficialUi(dir).ok, true);
    assert.equal(readFileSync(join(dir, 'src/components/assistant-ui/elements/thread.aui.tsx'), 'utf8'), first);
    // Materializing never rewrites the frozen provenance records.
    assert.equal(readFileSync(join(dir, MANIFEST_PATH), 'utf8'), firstManifest);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a one-byte tamper fails the byte-identity check and materializing restores the official bytes', () => {
  const dir = scratchRoot();
  try {
    const target = join(dir, 'src/components/ui/button.tsx');
    const original = readFileSync(target, 'utf8');
    writeFileSync(target, `${original}\n/* local edit */\n`);

    const tampered = verifyOfficialUi(dir);
    assert.equal(tampered.ok, false);
    assert.ok(
      tampered.errors.some((error) => error.startsWith('modified: src/components/ui/button.tsx')),
      'the edited file is named as modified',
    );

    const restored = materializeOfficialUi(dir);
    assert.deepEqual(restored.errors, []);
    assert.equal(readFileSync(target, 'utf8'), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an edited assistant-ui source fails, preserves nothing of the edit after materialize', () => {
  const dir = scratchRoot();
  try {
    const target = join(dir, 'src/components/assistant-ui/elements/tool-fallback.aui.tsx');
    const original = readFileSync(target, 'utf8');
    writeFileSync(target, original.replace('Allow', 'Approve'));

    const tampered = verifyOfficialUi(dir);
    assert.equal(tampered.ok, false);
    assert.ok(tampered.errors.some((error) => error.includes('tool-fallback.aui.tsx')));

    assert.deepEqual(materializeOfficialUi(dir).errors, []);
    assert.equal(readFileSync(target, 'utf8'), original);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an extra file in an official directory fails the inventory check', () => {
  const dir = scratchRoot();
  try {
    writeFileSync(join(dir, 'src/components/ui/custom-button.tsx'), 'export const CustomButton = () => null\n');
    const report = verifyOfficialUi(dir);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((error) => error.includes('unexpected file') && error.includes('custom-button.tsx')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing vendored file fails the check', () => {
  const dir = scratchRoot();
  try {
    rmSync(join(dir, 'src/hooks/use-attachment-src.ts'));
    const report = verifyOfficialUi(dir);
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((error) => error === 'missing: src/hooks/use-attachment-src.ts'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a tampered manifest hash fails closed instead of weakening the check', () => {
  const dir = scratchRoot();
  try {
    const manifestPath = join(dir, MANIFEST_PATH);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.files[0].sha256 = '0'.repeat(64);
    writeFileSync(manifestPath, JSON.stringify(manifest));
    assert.throws(() => loadOfficialUiExpectations(dir), /manifest SHA-256 mismatch/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
