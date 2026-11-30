// Enforce the line-coverage floor recorded in `.github/coverage-floor.json`.
//
// The existing unit-test job runs `pnpm run test:coverage` once and then runs this
// script against that run's `json-summary` report, so the percentage comes from the
// tests CI already executed rather than from a second selection. The floor lives in
// the repository and CI only reads it, and the rule is asymmetric: a measurement
// below the record is a regression and fails at zero tolerance; a measurement above
// the record by at most `COVERAGE_FLOOR_TOLERANCE` passes, and that rise is reported
// without being recorded; a measurement above that band is an unrecorded increase and
// fails; and a record below the base revision's was lowered and fails. When neither
// tree has a record yet the script prints the JSON to commit instead of judging, which
// is how the first baseline is established.
//
// The report is vitest's `json-summary` reporter output: `total.lines.pct` is the
// measurement, `total.lines.covered` / `total.lines.total` are its basis, and each
// per-file entry carries that file's own `lines`.
//
// Usage:
//   node .github/scripts/coverage-floor.mjs [--report <path>]
//   node .github/scripts/coverage-floor.mjs --record [--report <path>]
//
// Environment:
//   BASE_REVISION        the base commit to read the record from; when it is empty
//                        or not in this checkout, only this tree's record is
//                        compared and the summary says the base record was not read
//   TEST_OUTCOME         the outcome of the step that produced the report
//   GITHUB_STEP_SUMMARY  the job summary file, when running in Actions

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

// The repository this record belongs to and the check that runs it, both used
// verbatim in the summary and in the failure messages.
const REPOSITORY = 'AnyWear-Client';
const JOB = 'Unit Tests';
// `test:coverage` writes its `json-summary` here: `--coverage.reportsDirectory=coverage.local`
// keeps it beside the Vite `dist` tree and inside `.gitignore`'s `*.local` rule.
const DEFAULT_REPORT = 'coverage.local/coverage-summary.json';

const RECORD_PATH = '.github/coverage-floor.json';
const RECORD_SHAPE = '{"schema_version": 1, "lines": <number from 0 to 100>}';
const RECORD_COMMAND = 'node .github/scripts/coverage-floor.mjs --record';
const RUNNER = 'vitest';
const PROVIDER = '@vitest/coverage-v8';
// The upward half of the ratchet's rule, in percentage points. The Client's measured
// line coverage moves between two modes on one commit — 2003 and 2005 covered of 2262
// lines, 0.088 percentage points apart — so a rise is judged a real rise only once it
// exceeds this band, which is 2.2 times that observed noise and still about 4.5 lines
// on the Client. A rise inside the band is reported and not recorded: recording a
// value only one run produces would fail the next low run under the zero downward
// tolerance, which is the bimodal failure this band exists to prevent. This is a rule
// and not data: changing it is a code review, so no record file can widen the band.
// The downward direction has no tolerance at all.
const COVERAGE_FLOOR_TOLERANCE = 0.20;

const annotations = [];
const summary = [];

/** Queue an Actions workflow command, printed by `conclude`. */
function annotate(level, message) {
  annotations.push({ level, message });
}

/**
 * Emit the queued annotations and the summary block, then return the exit code the
 * caller hands back. The block goes to `$GITHUB_STEP_SUMMARY` and to stdout, so the
 * number is readable from the job page and from the job log alike.
 */
function conclude(code) {
  for (const { level, message } of annotations) console.log(`::${level}::${message}`);
  const block = `${summary.join('\n')}\n`;
  process.stdout.write(`\n${block}\n`);
  const target = process.env.GITHUB_STEP_SUMMARY;
  if (target !== undefined && target !== '') appendFileSync(target, `\n${block}\n`);
  return code;
}

/** The percentage at the precision a record is written and compared at. */
function round2(value) {
  return Math.round(value * 100) / 100;
}

/** A delta with its sign, always two decimals: `+1.20`, `-0.30`, `+0.00`. */
function signed(value) {
  return `${value < 0 ? '-' : '+'}${Math.abs(round2(value)).toFixed(2)}`;
}

/** Which way a delta points, in words. */
function direction(value) {
  if (value > 0) return 'up';
  if (value < 0) return 'down';
  return 'unchanged';
}

function summaryHeading() {
  return `## Coverage floor (${REPOSITORY})`;
}

/** The measurement table: what was measured, what the floor is, and the basis. */
function measurementTable({ measured, floor, delta, covered, total, files }) {
  const rows = [
    '| Measurement | Value |',
    '| --- | --- |',
    `| Measured line coverage | ${measured.toFixed(2)}% |`,
  ];
  if (floor !== undefined) rows.push(`| Recorded floor | ${floor.toFixed(2)}% |`);
  if (delta !== undefined) rows.push(`| Delta | ${signed(delta)} (${direction(delta)}) |`);
  rows.push(`| Covered lines / total lines | ${covered} / ${total} |`);
  rows.push(`| Files measured | ${files} |`);
  return rows.join('\n');
}

/**
 * The one-line conclusion, first in the block so a reader who stops here has it. A
 * rise that passed inside the tolerance carries the band note, so a percentage above
 * the record still reads as a pass and the reader is told why.
 */
function conclusionLine(measured, floor, delta, band) {
  const line = `Line coverage is ${measured.toFixed(2)}%, the recorded floor is ${floor.toFixed(2)}%, the delta is ${signed(delta)} (${direction(delta)}).`;
  return band === undefined ? line : `${line} ${band}`;
}

/** A revision in the short form the failure messages name it by. */
function shortRevision(revision) {
  return /^[0-9a-f]{40}$/.test(revision) ? revision.slice(0, 7) : revision;
}

/**
 * The files with no covered line, sorted by path. A file whose `lines.total` is 0
 * carries no executable line, so a declaration file such as `src/vite-env.d.ts` is
 * never reported as 0% coverage.
 */
function zeroCoverageList(files) {
  const zero = files
    .filter((file) => file.lines.total > 0 && file.lines.covered === 0)
    .map((file) => file.path)
    .sort();
  if (zero.length === 0) {
    return '### Files with 0% line coverage\n\nNone: every measured file has at least one covered line.';
  }
  return ['### Files with 0% line coverage (sorted by path)', '', ...zero.map((path) => `- \`${path}\``)].join('\n');
}

/** The record's exact bytes: two decimals of precision, the schema this job reads. */
function recordJson(lines) {
  return `{\n  "schema_version": 1,\n  "lines": ${lines.toFixed(2)}\n}\n`;
}

function parseArguments(argv) {
  const options = { record: false, report: DEFAULT_REPORT };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--record') {
      options.record = true;
      continue;
    }
    if (argument === '--report') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) return { error: '`--report` needs a path' };
      options.report = value;
      index += 1;
      continue;
    }
    if (argument.startsWith('--report=')) {
      const value = argument.slice('--report='.length);
      if (value === '') return { error: '`--report` needs a path' };
      options.report = value;
      continue;
    }
    return { error: `Unknown argument \`${argument}\`; usage: ${RECORD_COMMAND} [--report <path>] or node .github/scripts/coverage-floor.mjs [--report <path>]` };
  }
  return options;
}

/** The `version` a package's installed `package.json` states, or `undefined`. */
function installedVersion(name) {
  const path = resolve('node_modules', ...name.split('/'), 'package.json');
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return typeof parsed.version === 'string' ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Why a pair of mismatched or unreadable coverage packages must fail, or `undefined`
 * when they agree. vitest only warns when the provider it loads is built for another
 * version, so this guard is the one place a mixed pair becomes a failure instead of a
 * number nobody should trust.
 */
function providerVersionProblem() {
  const runner = installedVersion(RUNNER);
  const provider = installedVersion(PROVIDER);
  if (runner !== undefined && provider !== undefined && runner === provider) return undefined;
  return `The installed coverage tools do not match: ${RUNNER} is ${runner ?? 'unreadable'} and ${PROVIDER} is ${provider ?? 'unreadable'}. ${PROVIDER} requires one exact ${RUNNER} version and ${RUNNER} only warns when it is unmet, so a mixed pair still produces a percentage that must not be accepted: pin both to the same version and reinstall (\`pnpm install\`).`;
}

/** A repository-relative path for a report key, which istanbul writes as absolute. */
function relativeFile(file) {
  const fromRoot = relative(process.cwd(), file);
  if (fromRoot === '' || fromRoot.startsWith('..')) return file;
  return fromRoot.split(sep).join('/');
}

/**
 * The report at `path`, as one of three shapes: `read` with the total line counts and
 * the per-file entries, `missing` when nothing is there, or `invalid` with the reason
 * the file cannot be judged.
 */
function readReport(path) {
  let text;
  try {
    text = readFileSync(resolve(path), 'utf8');
  } catch (error) {
    return error.code === 'ENOENT' ? { kind: 'missing' } : { kind: 'invalid', detail: `\`${path}\` cannot be read (${error.message})` };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: 'invalid', detail: `\`${path}\` is not valid JSON` };
  }
  const lines = parsed?.total?.lines;
  if (lines === null || typeof lines !== 'object' || typeof lines.pct !== 'number' || typeof lines.covered !== 'number' || typeof lines.total !== 'number') {
    return { kind: 'invalid', detail: `\`${path}\` has no \`total.lines\` block with \`pct\`, \`covered\` and \`total\`` };
  }
  const files = Object.entries(parsed)
    .filter(([key]) => key !== 'total')
    .map(([file, entry]) => ({ path: relativeFile(file), lines: entry?.lines }))
    .filter((file) => file.lines !== null && typeof file.lines === 'object' && typeof file.lines.total === 'number' && typeof file.lines.covered === 'number');
  return {
    kind: 'read',
    lines: { pct: lines.pct, covered: lines.covered, total: lines.total },
    files,
  };
}

/** The record file's text, `undefined` when absent, or the reason it is unreadable. */
function readCurrentRecord() {
  try {
    return { present: true, text: readFileSync(RECORD_PATH, 'utf8') };
  } catch (error) {
    if (error.code === 'ENOENT') return { present: false };
    return { present: true, unreadable: `cannot be read (${error.message})` };
  }
}

/**
 * The record committed at `BASE_REVISION`, read with `git cat-file` so a revision that
 * is not in this checkout is reported rather than treated as a missing record. The
 * `revision` and `read` fields say which of the three cases applied: no revision, a
 * revision this checkout does not hold, or a revision whose tree was read.
 */
function readBaseRecord() {
  const revision = (process.env.BASE_REVISION ?? '').trim();
  const base = { revision, read: false, text: undefined };
  if (revision === '') return base;
  if (spawnSync('git', ['cat-file', '-e', `${revision}^{commit}`], { encoding: 'utf8' }).status !== 0) return base;
  base.read = true;
  const presence = spawnSync('git', ['cat-file', '-e', `${revision}:${RECORD_PATH}`], { encoding: 'utf8' });
  if (presence.status !== 0) return base;
  const content = spawnSync('git', ['cat-file', '-p', `${revision}:${RECORD_PATH}`], { encoding: 'utf8' });
  if (content.status !== 0) return { revision, read: false, text: undefined };
  base.text = content.stdout;
  return base;
}

/** A record's `lines` when it is the shape this job writes, or the reason it is not. */
function parseRecord(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, cause: 'is not valid JSON' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, cause: 'is not a JSON object' };
  }
  if (parsed.schema_version !== 1) {
    return { ok: false, cause: `has schema_version ${JSON.stringify(parsed.schema_version)}, and this job reads schema_version 1 only` };
  }
  if (typeof parsed.lines !== 'number' || !Number.isFinite(parsed.lines)) {
    return { ok: false, cause: 'has no numeric `lines`' };
  }
  if (parsed.lines < 0 || parsed.lines > 100) {
    return { ok: false, cause: `has \`lines\` ${parsed.lines}, outside 0 to 100` };
  }
  return { ok: true, lines: parsed.lines };
}

/** Why an unreadable or malformed record fails, naming the path, shape and cause. */
function invalidRecordMessage(cause) {
  return `\`${RECORD_PATH}\` ${cause}. The record is never treated as absent, because deleting it would erase the floor. Expected \`${RECORD_PATH}\` to hold ${RECORD_SHAPE}; write it with \`${RECORD_COMMAND}\`.`;
}

/** The sentence that says which record the floor came from, and what was not read. */
function basisNote({ floor, base, baseFloor, baseInvalid }) {
  if (!base.read) {
    const why = base.revision === ''
      ? '`BASE_REVISION` is empty'
      : `\`BASE_REVISION\` ${base.revision} is not in this checkout`;
    return `Basis: this tree's record, ${floor.toFixed(2)}%. The base record was not read (${why}), so only this tree's record was compared.`;
  }
  if (baseInvalid === true) {
    return `Basis: this tree's record, ${floor.toFixed(2)}%. The base revision ${base.revision} has a record this job cannot read, so the lowered-record comparison was skipped.`;
  }
  if (baseFloor === undefined) {
    return `Basis: this tree's record, ${floor.toFixed(2)}%. The base revision ${base.revision} has no record, so only this tree's record was compared.`;
  }
  return `Basis: this tree's record, ${floor.toFixed(2)}%, and the base revision ${base.revision}'s record, ${baseFloor.toFixed(2)}%.`;
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.error !== undefined) {
    annotate('error', options.error);
    summary.push(summaryHeading(), '', options.error);
    return conclude(2);
  }

  const versionProblem = providerVersionProblem();
  if (versionProblem !== undefined) {
    annotate('error', versionProblem);
    summary.push(summaryHeading(), '', versionProblem, '', 'No measurement was read, so no floor comparison ran.');
    return conclude(1);
  }

  const report = readReport(options.report);

  if (report.kind === 'invalid') {
    const message = `The coverage report cannot be judged: ${report.detail}. Check that \`pnpm run test:coverage\` still passes \`--coverage.reporter=json-summary\` and writes to this path.`;
    annotate('error', message);
    summary.push(summaryHeading(), '', message);
    return conclude(1);
  }

  if (report.kind === 'missing') {
    const outcome = (process.env.TEST_OUTCOME ?? '').trim();
    if (outcome === 'failure') {
      const message = `No coverage report at \`${options.report}\`: the \`${JOB}\` job's test step failed before it wrote one, so the floor was not judged and this step does not add a second failure.`;
      annotate('warning', message);
      summary.push(summaryHeading(), '', message);
      return conclude(0);
    }
    const state = outcome === '' ? 'the test step reported no outcome' : `the test step reported \`${outcome}\``;
    const message = `Coverage produced no report: \`${options.report}\` does not exist and ${state}. Check that \`pnpm run test:coverage\` really passes \`--coverage\` with the \`json-summary\` reporter and the reports directory this job reads.`;
    annotate('error', message);
    summary.push(summaryHeading(), '', message);
    return conclude(1);
  }

  if (report.lines.total === 0) {
    const message = `The coverage report has no executable line to measure: the denominator is empty — check the include/exclude patterns in \`test:coverage\` (\`--coverage.include\` and \`--coverage.exclude\`), because an empty measurement must not pass as coverage.`;
    annotate('error', message);
    summary.push(summaryHeading(), '', message);
    return conclude(1);
  }

  const measured = round2(report.lines.pct);
  const measurement = {
    measured,
    covered: report.lines.covered,
    total: report.lines.total,
    files: report.files.length,
  };

  if (options.record) {
    writeFileSync(RECORD_PATH, recordJson(measured));
    const message = `Wrote \`${RECORD_PATH}\` with \`"lines": ${measured.toFixed(2)}\` from this run's ${measured.toFixed(2)}% line coverage.`;
    annotate('notice', message);
    summary.push(summaryHeading(), '', message, '', measurementTable(measurement), '', zeroCoverageList(report.files));
    return conclude(0);
  }

  const current = readCurrentRecord();
  const base = readBaseRecord();

  if (current.present && current.unreadable !== undefined) {
    const message = invalidRecordMessage(current.unreadable);
    annotate('error', message);
    summary.push(summaryHeading(), '', message);
    return conclude(1);
  }

  if (!current.present) {
    if (base.text !== undefined) {
      const baseRecord = parseRecord(base.text);
      const recorded = baseRecord.ok ? ` with \`"lines": ${round2(baseRecord.lines)}\`` : '';
      const message = `\`${RECORD_PATH}\` is missing from this tree, but the base revision ${base.revision} has one${recorded}. Deleting the record would erase the floor; restore the file or record this run with \`${RECORD_COMMAND}\`.`;
      annotate('error', message);
      summary.push(summaryHeading(), '', message);
      return conclude(1);
    }

    const json = recordJson(measured).trimEnd();
    const inline = `{"schema_version": 1, "lines": ${measured.toFixed(2)}}`;
    annotate('notice', `还没有记录下限。本次 ${measured.toFixed(2)}%。请在同一提交上再跑一次（rerun 即可），取两次观测中较低的值写入 ${RECORD_PATH}：${inline}`);
    summary.push(
      summaryHeading(),
      '',
      `No coverage floor is recorded yet: \`${RECORD_PATH}\` exists neither in this tree nor at the base revision, so this run establishes the first baseline instead of judging. The record is the lowest measurement reproducible on this commit, not this single observation: rerun the same commit once and write the lower of the two.`,
      '',
      `Line coverage is ${measured.toFixed(2)}%; this run is the first baseline, so there is no floor to compare against yet.`,
      '',
      measurementTable(measurement),
      '',
      `Basis: no record in this tree and none at the base revision${base.read ? ` ${base.revision}` : ''}. Write the lower of two observations as:`,
      '',
      '```json',
      json,
      '```',
      '',
      zeroCoverageList(report.files),
    );
    return conclude(0);
  }

  const currentRecord = parseRecord(current.text);
  if (!currentRecord.ok) {
    const message = invalidRecordMessage(currentRecord.cause);
    annotate('error', message);
    summary.push(summaryHeading(), '', message);
    return conclude(1);
  }

  const floor = round2(currentRecord.lines);
  const delta = round2(measured - floor);
  const baseRecord = base.text === undefined ? undefined : parseRecord(base.text);
  const baseInvalid = baseRecord !== undefined && !baseRecord.ok;
  const baseFloor = baseRecord?.ok ? round2(baseRecord.lines) : undefined;
  const table = measurementTable({ ...measurement, floor, delta });
  const basisLine = basisNote({ floor, base, baseFloor, baseInvalid });

  if (delta < 0) {
    const message = `行覆盖率回退：本次 ${measured.toFixed(2)}% < 记录下限 ${floor.toFixed(2)}%（差 ${signed(delta)} 个百分点，统计基数 ${measurement.covered} / ${measurement.total} 行）。下限没有向下容差：补上被删掉的测试，或撤回未覆盖的改动。`;
    annotate('error', message);
    summary.push(summaryHeading(), '', conclusionLine(measured, floor, delta), '', table, '', basisLine, '', zeroCoverageList(report.files));
    return conclude(1);
  }

  if (baseFloor !== undefined && floor < baseFloor) {
    const message = `记录下限被下调：本次提交记录 ${floor.toFixed(2)} < 基线提交 ${shortRevision(base.revision)} 的记录 ${baseFloor.toFixed(2)}。下限只升不降；请恢复为 ${baseFloor.toFixed(2)} 或更高。`;
    annotate('error', message);
    summary.push(summaryHeading(), '', conclusionLine(measured, floor, delta), '', table, '', basisLine, '', zeroCoverageList(report.files));
    return conclude(1);
  }

  if (delta > COVERAGE_FLOOR_TOLERANCE) {
    const message = `行覆盖率上升超出容差：本次 ${measured.toFixed(2)}% > 记录下限 ${floor.toFixed(2)}% + 容差 ${COVERAGE_FLOOR_TOLERANCE.toFixed(2)}（差 ${signed(delta)} 个百分点，统计基数 ${measurement.covered} / ${measurement.total} 行）。记录值取同一提交上可复现的最低测量：把覆盖率选择在同一提交上再跑一次，比较两份报告，取较低的那份写入 ${RECORD_PATH} 的 lines（例如 node .github/scripts/coverage-floor.mjs --record --report <较低那次运行的报告>），随本次 PR 提交后重跑。`;
    annotate('error', message);
    summary.push(
      summaryHeading(),
      '',
      conclusionLine(measured, floor, delta),
      '',
      table,
      '',
      basisLine,
      '',
      `The rise is above the ${COVERAGE_FLOOR_TOLERANCE.toFixed(2)} percentage-point tolerance. Record the lowest of two measurements on this commit, not this run's value: run the coverage selection again on the same commit, compare the two reports, and record the lower one with`,
      '',
      '`node .github/scripts/coverage-floor.mjs --record --report <the lower run\'s report>`',
      '',
      'Push that record in this pull request, then rerun.',
      '',
      zeroCoverageList(report.files),
    );
    return conclude(1);
  }

  const band = delta > 0
    ? `The rise is inside the ${COVERAGE_FLOOR_TOLERANCE.toFixed(2)} percentage-point tolerance, so this run passes; it is reported but not recorded, and the floor stays at the reproducible minimum, ${floor.toFixed(2)}.`
    : undefined;
  if (delta > 0) {
    annotate('notice', `本次 ${measured.toFixed(2)}% 高于记录下限 ${floor.toFixed(2)}%，高出 ${delta.toFixed(2)} 个百分点，在容差 ${COVERAGE_FLOOR_TOLERANCE.toFixed(2)} 以内，判定通过；这一上升只报告、不记录，下限保持为可复现的最低值 ${floor.toFixed(2)}。理由：把只在一次运行里出现的高值写进记录，会让下一次低值运行在下降方向的零容差下失败，而这正是容差带要避免的双峰失败。`);
  }

  summary.push(
    summaryHeading(),
    '',
    conclusionLine(measured, floor, delta, band),
    '',
    table,
    '',
    basisLine,
    '',
    zeroCoverageList(report.files),
  );
  return conclude(0);
}

process.exitCode = main();
