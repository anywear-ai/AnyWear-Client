// Fails when Orval's committed output differs from the checked-in generated
// trees. `git diff --exit-code` sees only tracked edits, so this check reads
// `git status --porcelain --untracked-files=all` over both the Service and the
// Agent generated roots: modified, deleted and newly generated-but-uncommitted
// files all appear there.

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** The generated trees `pnpm run orval` writes. */
export const generatedApiPaths = [
  'src/api/endpoints',
  'src/api/model',
  'src/api/agent/endpoints',
  'src/api/agent/model',
];

/**
 * The porcelain status entries of the generated trees in `root`. A git failure
 * is thrown rather than read as an empty, passing status.
 */
export function generatedApiStatus(root) {
  const result = spawnSync(
    'git',
    ['status', '--porcelain', '--untracked-files=all', '--', ...generatedApiPaths],
    { cwd: root, encoding: 'utf8' },
  );
  if (result.error) {
    throw new Error(`git status could not run: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
    throw new Error(`git status failed${detail === '' ? '' : `: ${detail}`}`);
  }
  return result.stdout.split('\n').filter((line) => line !== '');
}

/** The entries that must fail the check, or an empty list when current. */
export function generatedApiDrift(root) {
  return generatedApiStatus(root);
}

function main() {
  const root = process.cwd();
  let drift;
  try {
    drift = generatedApiDrift(root);
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exitCode = 1;
    return;
  }
  if (drift.length > 0) {
    for (const line of drift) console.error(line);
    console.error("::error::Generated API output is out of date. Run 'pnpm run orval' locally and commit every changed, deleted or new generated file.");
    process.exitCode = 1;
    return;
  }
  console.log(`Generated API output is current in ${generatedApiPaths.join(', ')}.`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
