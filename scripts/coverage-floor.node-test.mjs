// The subject is the shipped `.github/scripts/coverage-floor.mjs`: the 261-line CLI
// the `Enforce the coverage floor and write the summary` step of the unit-test job
// executes, not a copy, a re-implementation or its source text. It is spawned rather
// than imported because it is a CLI that exports nothing and runs its judgement at
// import time, so an import would both execute against the repository's real report
// and leave the cases unable to choose an exit status.
//
// Every assertion therefore reads what the job would observe: the child's exit status
// and the text it printed (stdout and stderr). No case reads the script's source, so a
// changed constant or a changed comparison reddens a case instead of passing silently,
// and no case pins a line number, a spelling or a position.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const subject = resolve(root, '.github/scripts/coverage-floor.mjs');

/**
 * The shipped script's judgement for `args`, run the way the job runs it: this
 * repository as the working directory (`providerVersionProblem` reads `node_modules`
 * from there, so the installed vitest pair is the one CI installs), an argv array with
 * no shell, and both Actions inputs set explicitly so an inherited value cannot pick a
 * branch. `cwd` varies only for the case that fabricates its own `node_modules`.
 */
function run(args, { cwd = root, TEST_OUTCOME = '', ...extra } = {}) {
  return spawnSync(process.execPath, [subject, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, TEST_OUTCOME, GITHUB_STEP_SUMMARY: '', ...extra },
  });
}

const text = (result) => `${result.stdout}${result.stderr}`;

/** A case's own report directory, under the OS temporary directory, removed after it. */
async function scratch(t) {
  const directory = await mkdtemp(join(tmpdir(), 'anywear-client-coverage-floor-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('a measurement at exactly the 60.00% floor passes', async (t) => {
  const directory = await scratch(t);
  const report = join(directory, 'coverage-summary.json');
  // The report's per-file entry is keyed by an absolute path under the repository
  // root, so the file count the summary states is real rather than zero.
  await writeFile(report, JSON.stringify({
    total: { lines: { pct: 60, covered: 6000, total: 10000 } },
    [`${root}/src/main.tsx`]: { lines: { pct: 60, covered: 6000, total: 10000 } },
  }), 'utf8');

  const result = run(['--report', report]);
  assert.equal(result.status, 0, text(result));
  assert.match(text(result), /## Coverage floor \(AnyWear-Client\)/, text(result));
  assert.match(text(result), /Line coverage is 60\.00%, at or above the 60\.00% floor\./, text(result));
  assert.doesNotMatch(text(result), /::error::/, text(result));
});

test('a measurement one hundredth below the floor fails, naming the measurement and the floor', async (t) => {
  const directory = await scratch(t);
  const report = join(directory, 'coverage-summary.json');
  await writeFile(report, JSON.stringify({
    total: { lines: { pct: 59.99, covered: 5999, total: 10000 } },
    [`${root}/src/main.tsx`]: { lines: { pct: 59.99, covered: 5999, total: 10000 } },
  }), 'utf8');

  const result = run(['--report', report]);
  assert.equal(result.status, 1, text(result));
  assert.match(text(result), /::error::/, text(result));
  assert.match(text(result), /59\.99%/, text(result));
  assert.match(text(result), /60\.00%/, text(result));
  assert.match(text(result), /Line coverage is 59\.99%, below the 60\.00% floor\./, text(result));
});

test('measurements above the floor pass with no annotation', async (t) => {
  const directory = await scratch(t);
  for (const { pct, covered, expected } of [
    { pct: 70, covered: 7000, expected: 'Line coverage is 70.00%, at or above the 60.00% floor.' },
    { pct: 80, covered: 8000, expected: 'Line coverage is 80.00%, at or above the 60.00% floor.' },
    { pct: 100, covered: 10000, expected: 'Line coverage is 100.00%, at or above the 60.00% floor.' },
  ]) {
    const report = join(directory, 'coverage-summary.json');
    await writeFile(report, JSON.stringify({
      total: { lines: { pct, covered, total: 10000 } },
      [`${root}/src/main.tsx`]: { lines: { pct, covered, total: 10000 } },
    }), 'utf8');

    const result = run(['--report', report]);
    const output = text(result);
    assert.equal(result.status, 0, output);
    assert.ok(output.includes(expected), output);
    assert.doesNotMatch(output, /::(?:error|warning|notice)::/, output);
  }
});

test('a missing report after a failed test step is a warning, not a second failure', async (t) => {
  const directory = await scratch(t);
  const absent = join(directory, 'coverage-summary.json');

  const result = run(['--report', absent], { TEST_OUTCOME: 'failure' });
  const output = text(result);
  assert.equal(result.status, 0, output);
  assert.match(output, /::warning::/, output);
  assert.ok(output.includes(absent), output);
});

test('a missing report with no failed test step fails', async (t) => {
  const directory = await scratch(t);
  const absent = join(directory, 'coverage-summary.json');

  const result = run(['--report', absent]);
  const output = text(result);
  assert.equal(result.status, 1, output);
  assert.match(output, /Coverage produced no report/, output);
  assert.ok(output.includes(absent), output);
});

test('--record is refused as an unknown argument', async (t) => {
  // The directory is unused: the argument is refused before any report path is read.
  await scratch(t);

  const result = run(['--record']);
  const output = text(result);
  assert.equal(result.status, 2, output);
  assert.match(output, /Unknown argument/, output);
  assert.match(output, /--record/, output);
});

test('an empty denominator fails instead of passing as full coverage', async (t) => {
  const directory = await scratch(t);
  const report = join(directory, 'coverage-summary.json');
  // istanbul writes `pct: 100` for a denominator of zero, so the guard cannot be
  // replaced by the percentage alone.
  await writeFile(report, JSON.stringify({
    total: { lines: { pct: 100, covered: 0, total: 0 } },
    [`${root}/src/main.tsx`]: { lines: { pct: 100, covered: 0, total: 0 } },
  }), 'utf8');

  const result = run(['--report', report]);
  const output = text(result);
  assert.equal(result.status, 1, output);
  assert.match(output, /no executable line to measure/, output);
});

test('an unreadable report fails', async (t) => {
  const directory = await scratch(t);
  const report = join(directory, 'coverage-summary.json');

  await writeFile(report, '{', 'utf8');
  const unparsable = run(['--report', report]);
  assert.equal(unparsable.status, 1, text(unparsable));
  assert.match(text(unparsable), /is not valid JSON/, text(unparsable));

  await writeFile(report, '{"total":{}}', 'utf8');
  const noTotalLines = run(['--report', report]);
  assert.equal(noTotalLines.status, 1, text(noTotalLines));
  assert.match(text(noTotalLines), /has no/, text(noTotalLines));
  assert.match(text(noTotalLines), /total\.lines/, text(noTotalLines));
});

test('a mismatched or unreadable coverage-tool pair fails before any report is read', async (t) => {
  // The fabricated root holds the only varying input: the installed tool pair the
  // guard resolves from the working directory. Its report is a passing one, so an
  // exit status of 1 can only come from the guard, never from the floor comparison.
  const fabricatedRoot = await scratch(t);
  const packageJson = async (name, version) => {
    const directory = join(fabricatedRoot, 'node_modules', ...name.split('/'));
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'package.json'), JSON.stringify({ version }), 'utf8');
  };
  await packageJson('vitest', '1.0.0');
  await packageJson('@vitest/coverage-v8', '2.0.0');

  const report = join(fabricatedRoot, 'coverage-summary.json');
  await writeFile(report, JSON.stringify({
    total: { lines: { pct: 100, covered: 10000, total: 10000 } },
    [`${fabricatedRoot}/src/main.tsx`]: { lines: { pct: 100, covered: 10000, total: 10000 } },
  }), 'utf8');

  const mismatched = run(['--report', report], { cwd: fabricatedRoot });
  assert.equal(mismatched.status, 1, text(mismatched));
  assert.match(text(mismatched), /do not match/, text(mismatched));
  assert.match(text(mismatched), /No measurement was read, so no floor comparison ran\./, text(mismatched));

  await rm(join(fabricatedRoot, 'node_modules', '@vitest', 'coverage-v8'), { recursive: true, force: true });
  const unreadable = run(['--report', report], { cwd: fabricatedRoot });
  assert.equal(unreadable.status, 1, text(unreadable));
  assert.match(text(unreadable), /do not match/, text(unreadable));
});
