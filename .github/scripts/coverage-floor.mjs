// Enforce the fixed line-coverage floor every test run is judged against.
//
// The unit-test job runs `pnpm run test:coverage` once and then runs this script
// against that run's `json-summary` report, so the percentage comes from the tests CI
// already executed rather than from a second selection. There is one comparison: a
// measurement below `LINE_COVERAGE_FLOOR` fails the job, and a measurement at or above
// it passes. Coverage may fall between changes as long as it stays at or above the
// floor; nothing here records a value, raises a floor, or asks for a run to be
// repeated to take a lower number.
//
// The report is vitest's `json-summary` reporter output: `total.lines.pct` is the
// measurement, `total.lines.covered` / `total.lines.total` are its basis, and each
// per-file entry carries that file's own `lines`.
//
// Usage:
//   node .github/scripts/coverage-floor.mjs [--report <path>]
//
// Environment:
//   TEST_OUTCOME         the outcome of the step that produced the report
//   GITHUB_STEP_SUMMARY  the job summary file, when running in Actions

import { appendFileSync, readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';

// The repository this floor belongs to and the check that runs it, both used
// verbatim in the summary and in the failure messages.
const REPOSITORY = 'AnyWear-Client';
const JOB = 'Unit Tests';
// `test:coverage` writes its `json-summary` here: `--coverage.reportsDirectory=coverage.local`
// keeps it beside the Vite `dist` tree and inside `.gitignore`'s `*.local` rule.
const DEFAULT_REPORT = 'coverage.local/coverage-summary.json';

const RUNNER = 'vitest';
const PROVIDER = '@vitest/coverage-v8';
// The shared floor, in percent of executable lines: at or above it the job passes and
// below it the job fails. Only `lines` is measured; `statements`, `branches` and
// `functions` stay in the report and take no part in the judgement. The floor is a
// regression safety net rather than a score, so a measurement above it triggers
// nothing: no tolerance, no record to raise, no second run to take a lower value.
const LINE_COVERAGE_FLOOR = 60;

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

function summaryHeading() {
  return `## Coverage floor (${REPOSITORY})`;
}

/** The measurement table: what was measured, the floor, and the basis of both. */
function measurementTable({ measured, covered, total, files }) {
  return [
    '| Measurement | Value |',
    '| --- | --- |',
    `| Measured line coverage | ${measured.toFixed(2)}% |`,
    `| Line coverage floor | ${LINE_COVERAGE_FLOOR.toFixed(2)}% |`,
    `| Covered lines / total lines | ${covered} / ${total} |`,
    `| Files measured | ${files} |`,
  ].join('\n');
}

/** The one-line conclusion, first in the block so a reader who stops here has it. */
function conclusionLine(measured) {
  const relation = measured < LINE_COVERAGE_FLOOR ? 'below' : 'at or above';
  return `Line coverage is ${measured.toFixed(2)}%, ${relation} the ${LINE_COVERAGE_FLOOR.toFixed(2)}% floor.`;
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

function parseArguments(argv) {
  const options = { report: DEFAULT_REPORT };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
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
    return { error: `Unknown argument \`${argument}\`; usage: node .github/scripts/coverage-floor.mjs [--report <path>]` };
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

  const measured = report.lines.pct;
  const measurement = {
    measured,
    covered: report.lines.covered,
    total: report.lines.total,
    files: report.files.length,
  };

  if (measured < LINE_COVERAGE_FLOOR) {
    const message = `行覆盖率低于底线：本次 ${measured.toFixed(2)}% < 底线 ${LINE_COVERAGE_FLOOR.toFixed(2)}%（统计基数 ${measurement.covered} / ${measurement.total} 行）。底线是一个固定值，不随记录或容差调整：补上覆盖这些行的测试，或撤回带来未覆盖行的改动。`;
    annotate('error', message);
    summary.push(summaryHeading(), '', conclusionLine(measured), '', measurementTable(measurement), '', zeroCoverageList(report.files));
    return conclude(1);
  }

  summary.push(
    summaryHeading(),
    '',
    conclusionLine(measured),
    '',
    measurementTable(measurement),
    '',
    zeroCoverageList(report.files),
  );
  return conclude(0);
}

process.exitCode = main();
