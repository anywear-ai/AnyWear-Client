// The generated-output drift guard must see every way `pnpm run orval` can
// leave the generated trees unlike the committed ones: a tracked edit, a
// tracked deletion, and a new untracked generated file. The old
// `git diff --exit-code` missed the last one.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { generatedApiPaths } from './assert-generated-api.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const subject = join(root, 'scripts', 'assert-generated-api.mjs');

function git(directory, args) {
  const result = spawnSync('git', args, { cwd: directory, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr}`);
}

function run(directory) {
  return spawnSync(process.execPath, [subject], { cwd: directory, encoding: 'utf8' });
}

async function repository(t) {
  const directory = await mkdtemp(join(tmpdir(), 'anywear-generated-api-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  git(directory, ['init', '--quiet']);
  git(directory, ['config', 'user.email', 'anywear@example.invalid']);
  git(directory, ['config', 'user.name', 'AnyWear Test']);
  const files = {
    'src/api/endpoints/wardrobe.ts': 'export const wardrobe = 1;\n',
    'src/api/model/wardrobe.ts': 'export type Wardrobe = string;\n',
    'src/api/agent/endpoints/chat.ts': 'export const chat = 1;\n',
    'src/api/agent/model/chat.ts': 'export type Chat = string;\n',
    'src/app/readme.md': 'not generated\n',
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content, 'utf8');
  }
  git(directory, ['add', '.']);
  git(directory, ['commit', '--quiet', '-m', 'generated output']);
  return directory;
}

test('the generated trees cover the Service and Agent Orval targets', () => {
  assert.deepEqual(generatedApiPaths, [
    'src/api/endpoints',
    'src/api/model',
    'src/api/agent/endpoints',
    'src/api/agent/model',
  ]);
});

test('a current generated tree passes', async (t) => {
  const directory = await repository(t);
  const result = run(directory);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /Generated API output is current/);
});

test('a modified generated file fails, naming the file', async (t) => {
  const directory = await repository(t);
  await writeFile(join(directory, 'src/api/endpoints/wardrobe.ts'), 'export const wardrobe = 2;\n', 'utf8');
  const result = run(directory);
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout + result.stderr, /src\/api\/endpoints\/wardrobe\.ts/);
  assert.match(result.stdout + result.stderr, /Generated API output is out of date/);
});

test('a deleted generated file fails, naming the file', async (t) => {
  const directory = await repository(t);
  await rm(join(directory, 'src/api/agent/model/chat.ts'));
  const result = run(directory);
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout + result.stderr, /src\/api\/agent\/model\/chat\.ts/);
});

test('an untracked generated file fails, naming the file', async (t) => {
  const directory = await repository(t);
  await writeFile(join(directory, 'src/api/agent/endpoints/new.ts'), 'export const fresh = 1;\n', 'utf8');
  const result = run(directory);
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout + result.stderr, /\?\? src\/api\/agent\/endpoints\/new\.ts/);
  assert.match(result.stdout + result.stderr, /Generated API output is out of date/);
});

test('a change outside the generated trees does not fail the drift check', async (t) => {
  const directory = await repository(t);
  await writeFile(join(directory, 'src/app/readme.md'), 'changed\n', 'utf8');
  await writeFile(join(directory, 'src/app/new.md'), 'new\n', 'utf8');
  const result = run(directory);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

test('git failing is reported rather than read as a clean status', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'anywear-generated-api-not-git-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const result = run(directory);
  assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
  assert.match(result.stdout + result.stderr, /git status failed/);
});
