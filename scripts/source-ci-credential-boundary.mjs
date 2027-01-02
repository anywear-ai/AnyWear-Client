// Contract and validator for the Client CI credential boundary.
//
// Client CI holds exactly three GitHub App installation tokens, each minted
// once, in one job, by one step, for exactly one repository and one permission:
//
//   build.yml:build:generate-token            AnyWear-Service-API  contents: read   the Service OpenAPI spec
//   build.yml:build:generate-agent-api-token  AnyWear-Agent-API    contents: read   the Agent OpenAPI spec
//   release.yml:handoff:infra-token           AnyWear-Infra        actions: write  the publish-client dispatch
//
// Everything else the workflows read is this public repository, or a public
// action. The constants below are the allowlist the workflows must request and
// the only workflow/job/step sites allowed to hold the resulting token. Each
// site's `with:` key set is closed, because an undeclared key on the pinned
// action can leave the full installation grant. `validateSourceCiCredentialBoundary`
// reports every way a workflow departs from them.
//
// The `with:` strings are the literal values a workflow must contain, so the
// strings asserted here are the ones the pinned action receives in CI.

import { readFile, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * The three — and only three — workflow/job/step sites that may mint a token,
 * each with its own action pin, repository allowlist and permission. `step` is
 * the step's declared `id`, the value a specification checkout's `token:` binds
 * through `steps.<id>.outputs.token`. The pins are immutable commits: the
 * credential-bearing step must not change under a workflow, and `build.yml`
 * keeps the v2 line its specification checkouts and offline tests are written
 * against.
 */
export const tokenSites = [
  {
    workflow: 'build.yml',
    job: 'build',
    step: 'generate-token',
    ref: 'fee1f7d63c2ff003460e3d139729b119787bc349',
    version: 'v2.2.2',
    repository: 'AnyWear-Service-API',
    permissions: { contents: 'read' },
    // The submodule path this token site checks out. `null` for the release
    // handoff, which mints a token only to dispatch to AnyWear-Infra.
    path: 'api',
  },
  {
    workflow: 'build.yml',
    job: 'build',
    step: 'generate-agent-api-token',
    ref: 'fee1f7d63c2ff003460e3d139729b119787bc349',
    version: 'v2.2.2',
    repository: 'AnyWear-Agent-API',
    permissions: { contents: 'read' },
    path: 'agent-api',
  },
  {
    workflow: 'release.yml',
    job: 'handoff',
    step: 'infra-token',
    ref: '64ab729a6294000f5aa4a4bc0b73d1f32bc45510',
    version: 'v3.3.0',
    repository: 'AnyWear-Infra',
    permissions: { actions: 'write' },
    path: null,
  },
];

const specificationSites = tokenSites.filter((site) => site.path !== null);
// The Service contract the boundary first governed. The singular named exports
// below stay for the callers that predate the Agent contract; the validator and
// new callers use `specificationSites`.
const specificationSite = specificationSites.find((site) => site.path === 'api');

/** The `workflow:job:step` key of one token site. */
export function tokenSiteKey(site) {
  return `${site.workflow}:${site.job}:${site.step}`;
}

/**
 * #278/#322: the nine signing secrets, each closed to the `workflow:job` sites that
 * may read it. GitHub scopes a repository secret to the repository, not to a job, so
 * this table is the source-level boundary: a reference from anywhere else fails
 * `pnpm run test:run` instead of widening what a tag run or a merge run can read.
 * The site key carries the workflow, so a same-named job in another workflow cannot
 * alias an admitted one. The four `ANDROID_*` secrets are admitted at exactly two
 * sites: the tag path's `package-android` and the Beta path's `package-beta-apk`.
 */
export const signingSites = {
  'client-release.yml:package-windows': ['WINDOWS_CERTIFICATE', 'WINDOWS_CERTIFICATE_PASSWORD'],
  'client-release.yml:package-macos': ['APPLE_CERTIFICATE', 'APPLE_CERTIFICATE_PASSWORD', 'APPLE_API_KEY_P8'],
  'client-release.yml:package-android': ['ANDROID_KEY_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'],
  'client-beta-apk.yml:package-beta-apk': ['ANDROID_KEY_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'],
};

/** The only workflows whose jobs may reference a signing secret. */
export const signingWorkflows = ['client-release.yml', 'client-beta-apk.yml'];

/**
 * #293: the one gate job the entry workflows carry. It runs this file's own test
 * with `node --test` and nothing else — no install, no `pnpm run` — so it reads no
 * repository content and reaches no secret. Its `name:` is the check-run name a
 * repository ruleset pins as a required status check on `main`, and its three steps
 * are re-read from every workflow below, so deleting, dropping or widening one fails
 * `pnpm run test:run` rather than only the review.
 */
export const credentialBoundaryJob = {
  id: 'credential-boundary',
  name: 'Credential Boundary',
  steps: [
    { uses: 'actions/checkout@v4', with: { 'persist-credentials': 'false' } },
    { uses: 'actions/setup-node@v4', with: { 'node-version': '24' } },
    { run: ['node --test scripts/source-ci-credential-boundary.node-test.mjs'] },
  ],
};

/**
 * #293: the entry workflows that must each declare the gate job. `check.yml` is the
 * automatic check, and the two packaging entries are where signing happens; the
 * three are the workflows a repository ruleset's required check can cover.
 */
export const credentialBoundaryWorkflows = ['check.yml', 'client-release.yml', 'client-beta-apk.yml'];

/**
 * #385: the six status contexts ruleset `27530664` requires on `main`, and the ten job
 * `name:` declarations across five files they are composed from.
 *
 * A required context is `<caller name>` for an inline job and `<caller name> / <called
 * job name>` for a reusable-workflow call. The second half is the **called job's**
 * `name:`, never the called workflow's top-level `name:` — `browser.yml` is named
 * `Browser Integration Tests` at line 1, and the context's second half is its
 * `browser` job's `Client Browser Integration` at line 14. Reading the file's top-level
 * name would guard the wrong string.
 *
 * The ruleset is **recorded** here, not read at test time: this guard runs with
 * `contents: read`, no token and no network, and the table's `readAt` is the date its
 * rows were read from the live rule. The guard is therefore one-directional — a seventh
 * context added to the ruleset fires nothing — and that limit is disclosed rather than
 * hidden.
 *
 * Row 1's `name:` is owned by the existing #293 rule in `credentialBoundaryViolations`,
 * which stays authoritative: this table skips it, so renaming `check.yml:27` produces
 * exactly one violation and not two.
 */
export const requiredStatusContexts = {
  ruleset: {
    id: 27530664,
    name: 'Protect main: no force-push, no deletion',
    enforcement: 'active',
    readAt: '2026-12-05',
  },
  rows: [
    {
      workflow: 'check.yml',
      jobId: credentialBoundaryJob.id,
      callerName: credentialBoundaryJob.name,
      calleeWorkflow: null,
      calleeJobId: null,
      calleeName: null,
      authoritativeRule: '#293 credentialBoundaryJob.name (credentialBoundaryViolations)',
    },
    { workflow: 'check.yml', jobId: 'workflow-lint', callerName: 'Workflow Lint', calleeWorkflow: null, calleeJobId: null, calleeName: null },
    { workflow: 'check.yml', jobId: 'build', callerName: 'Build', calleeWorkflow: 'build.yml', calleeJobId: 'build', calleeName: 'Build' },
    { workflow: 'check.yml', jobId: 'test', callerName: 'Unit Tests', calleeWorkflow: 'test.yml', calleeJobId: 'test', calleeName: 'Unit Tests' },
    { workflow: 'check.yml', jobId: 'tauri-smoke', callerName: 'Packaged Desktop Smoke', calleeWorkflow: 'tauri-smoke.yml', calleeJobId: 'tauri-smoke', calleeName: 'Packaged Desktop Smoke' },
    { workflow: 'check.yml', jobId: 'browser', callerName: 'Browser Integration Tests', calleeWorkflow: 'browser.yml', calleeJobId: 'browser', calleeName: 'Client Browser Integration' },
  ],
};

/** The status context one row pins, composed the way GitHub reports it. */
export function requiredStatusContextOf(row) {
  return row.calleeName === null ? row.callerName : `${row.callerName} / ${row.calleeName}`;
}

/**
 * #278/#322: the write permissions a job-level `permissions:` block may grant, each
 * closed to the named `workflow:job` that holds it. `contents: read` is allowed on
 * any job. No Client job holds `id-token: write` any more: the web publication's
 * AWS path is retired and `release.yml` holds no cloud principal, so the two OIDC
 * holders left are the tag release's attestation job and nothing else. The Beta APK
 * workflow's dispatch-only publish job is the one further `contents: write` holder,
 * and no job that runs on a merge holds it.
 */
export const jobPermissionSites = {
  'client-release.yml:publish': ['contents: write'],
  'client-beta-apk.yml:publish-beta-prerelease': ['contents: write'],
  'client-release.yml:assemble': ['id-token: write', 'attestations: write'],
};

/** Every signing secret name, and the closed set of sites each may be read at. */
export const signingSecretSites = new Map(
  [...new Set(Object.values(signingSites).flat())].map((name) => [
    name,
    new Set(Object.entries(signingSites).filter(([, names]) => names.includes(name)).map(([site]) => site)),
  ]),
);

export const sourceCiCredentialBoundary = {
  // The App-token action. Each site pins its own line of it by commit.
  tokenAction: {
    repository: 'actions/create-github-app-token',
    inputs: {
      'app-id': '${{ vars.APP_ID }}',
      'private-key': '${{ secrets.APP_PRIVATE_KEY }}',
      owner: '${{ github.repository_owner }}',
    },
  },
  tokenSites,
  // The owner the specification checkout must name, written as the expression the
  // workflow resolves at run time. The Client may live under either owner during
  // the move to `anywear-ai`; only the repository name is a literal, so the same
  // checkout works on both sides of the transfer.
  ownerExpression: '${{ github.repository_owner }}',
  // The durable owner `.gitmodules` URLs name for both contract submodules.
  submoduleOwner: 'anywear-ai',
  // Every specification path a source-CI token checks out, keyed by the
  // submodule path, with the repository, workflow, job and step id that bind it.
  specificationSites: specificationSites.map((site) => ({
    path: site.path,
    repository: site.repository,
    workflow: site.workflow,
    job: site.job,
    step: site.step,
  })),
  // The Service contract, kept for the singular exports and callers below.
  specificationRepository: specificationSite.repository,
  specificationPath: specificationSite.path,
  // The only secret a Client workflow may carry, and the caller job that maps it
  // into the called workflow that declares it.
  secret: 'APP_PRIVATE_KEY',
  secretCallerJob: 'build',
};

/** Every `key: value` one token site's `with:` block must contain, and no other. */
export function tokenSiteWith(site) {
  return {
    ...sourceCiCredentialBoundary.tokenAction.inputs,
    repositories: site.repository,
    ...Object.fromEntries(
      Object.entries(site.permissions).map(([name, level]) => [`permission-${name}`, level]),
    ),
  };
}

// The source-CI site's `with:` block, kept as a named export because that is the
// token the source workflows already carry.
export const sourceCiCredentialBoundaryWith = tokenSiteWith(specificationSite);

/**
 * The `owner/repo` the specification checkout names. The default is the
 * owner-relative expression a workflow must contain; passing an owner resolves the
 * same repository under that account, which is what `.gitmodules` names.
 */
export function specificationRepositorySlug(owner = sourceCiCredentialBoundary.ownerExpression) {
  return `${owner}/${sourceCiCredentialBoundary.specificationRepository}`;
}

/** The `owner/repo` one specification site's checkout must name. */
export function siteRepositorySlug(site, owner = sourceCiCredentialBoundary.ownerExpression) {
  return `${owner}/${site.repository}`;
}

/**
 * The commit the index records for a submodule. This is the pointer the checkout is
 * supposed to fetch, read from the repository rather than from a literal a change can
 * leave behind. Works in a working tree, in a linked worktree and in a fresh clone.
 */
export async function readSubmoduleRevision(root, path) {
  const gitDirectory = await resolveGitDirectory(root);
  const index = await readFile(new URL('index', gitDirectory));
  return parseIndexGitlink(index, path);
}

/** The git directory holding this checkout's index and refs, as a directory URL. */
async function resolveGitDirectory(root) {
  const rootPath = fileURLToPath(root);
  const entryPath = resolve(rootPath, '.git');
  const stats = await stat(entryPath);
  if (stats.isDirectory()) return pathToFileURL(`${entryPath}${sep}`);
  const gitDirectoryText = /^gitdir:\s*(.+)$/m.exec(await readFile(entryPath, 'utf8'))?.[1]?.trim();
  if (!gitDirectoryText) throw new SourceCiCredentialBoundaryError(`\`${entryPath}\` does not name a git directory`);
  // A `gitdir` inside a `.git` file is relative to the directory holding that file.
  return pathToFileURL(`${resolve(rootPath, gitDirectoryText)}${sep}`);
}

/**
 * The `path` gitlink in a version 2/3/4 git index, whose entries are
 * `<ctime 8><mtime 8><dev 4><ino 4><mode 4><uid 4><gid 4><size 4><object id 20><flags 2>`
 * followed by the path, padded to a multiple of eight bytes.
 */
export function parseIndexGitlink(index, path) {
  const signature = index.subarray(0, 4).toString('latin1');
  if (signature !== 'DIRC') throw new SourceCiCredentialBoundaryError('The git index does not start with DIRC');
  const version = index.readUInt32BE(4);
  if (version < 2 || version > 4) throw new SourceCiCredentialBoundaryError(`Unsupported git index version ${version}`);
  const entryCount = index.readUInt32BE(8);

  const wanted = Buffer.from(path, 'utf8');
  let cursor = 12;
  for (let entry = 0; entry < entryCount; entry += 1) {
    const mode = index.readUInt32BE(cursor + 24);
    const objectId = index.subarray(cursor + 40, cursor + 60).toString('hex');
    let entryPath;
    if (version === 4) {
      const removed = index[cursor + 62];
      const length = readVariableLength(index, cursor + 63);
      const start = cursor + 63 + length.bytes;
      entryPath = Buffer.concat([Buffer.from(wanted.subarray(0, wanted.length - removed)), index.subarray(start, start + length.value)]);
      cursor = start + length.value;
    } else {
      const end = index.indexOf(0, cursor + 62);
      entryPath = index.subarray(cursor + 62, end);
      cursor = end + 1 + ((8 - ((end + 1 - cursor) % 8)) % 8);
    }
    if (!entryPath.equals(wanted)) continue;
    if (mode !== 0o160000) {
      throw new SourceCiCredentialBoundaryError(`Index entry \`${path}\` is mode ${mode.toString(8)}, not a gitlink`);
    }
    return objectId;
  }
  throw new SourceCiCredentialBoundaryError(`The git index records no \`${path}\` entry`);
}

/** A git index variable-length integer: the value with its most significant bits. */
function readVariableLength(index, start) {
  let value = index[start] & 0x7f;
  let cursor = start + 1;
  while ((index[cursor - 1] & 0x80) !== 0) {
    value = ((value + 1) << 7) | (index[cursor] & 0x7f);
    cursor += 1;
  }
  return { value, bytes: cursor - start };
}

/** Submodule path → repository its .gitmodules URL names. */
export function parseGitmodules(text) {
  const repositories = new Map();
  let path;
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const pathMatch = /^path\s*=\s*(.+)$/.exec(line);
    if (pathMatch) {
      path = pathMatch[1].trim();
      continue;
    }
    const urlMatch = /^url\s*=\s*(.+)$/.exec(line);
    if (urlMatch) {
      if (path === undefined) throw new SourceCiCredentialBoundaryError(`.gitmodules declares a url before its path: ${line}`);
      const url = urlMatch[1].trim().replace(/\.git$/, '');
      const ownerAndName = /^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+\/[^/]+)$/.exec(url);
      if (!ownerAndName) throw new SourceCiCredentialBoundaryError(`.gitmodules url is not a GitHub repository: ${line}`);
      repositories.set(path, ownerAndName[1]);
      path = undefined;
    }
  }
  if (path !== undefined) throw new SourceCiCredentialBoundaryError(`.gitmodules declares path '${path}' without a url`);
  return repositories;
}

export class SourceCiCredentialBoundaryError extends Error {}

const tokenStepPattern = /^actions\/create-github-app-token@(.+)$/;
const appIdVariablePattern = /\$\{\{\s*vars\.([A-Za-z0-9_]+)\s*\}\}/g;
const secretReferencePattern = /\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/g;
const fullCommitPattern = /^[0-9a-f]{40}$/;
// `AnyWear-Agent-API` is the published contract repository. The Agent source
// repository, `AnyWear-Agent` with any other suffix, is never read by Client CI.
const agentSourceReferencePattern = /\bAnyWear-Agent(?!-API\b)(?![A-Za-z0-9])/;

// The cloud-credential action vendors, matched by the action's repository prefix
// rather than by exact name: `azure/trusted-signing-action` is exactly the cloud
// signing mechanism ADR-0036 §5 leaves open, and an exact-name list would miss it.
const cloudCredentialActionVendors = new Map([
  ['aws-actions/', 'AWS'],
  ['azure/', 'Azure'],
  ['google-github-actions/', 'Google Cloud'],
]);
const vaultCredentialAction = 'hashicorp/vault-action';
// The `with:` inputs through which any vendor's action receives a cloud credential.
const cloudCredentialInputs = new Set([
  'aws-access-key-id',
  'aws-secret-access-key',
  'role-to-assume',
  'credentials-json',
  'workload_identity_provider',
  'tenant-id',
  'subscription-id',
]);
// `vars.NAME`, `vars['NAME']`, `vars["NAME"]` and any other `vars[...]` index. The
// last alternative is a computed name, which this scan cannot resolve.
const variableReferencePattern = /\bvars(?:\.([A-Za-z0-9_]+)|\[\s*(?:'([A-Za-z0-9_]+)'|"([A-Za-z0-9_]+)"|([^\]'"\s][^\]]*?))\s*\])/g;
// `ROLE` or `ARN` as a whole underscore-delimited segment: `LEARNING_MODE` is not
// role-shaped, and a `\b` assertion never falls inside `_ROLE_`.
const roleVariablePattern = /(?:^|_)(?:ROLE|ARN)(?:_|$)/;
const arnValuePattern = /arn:aws[a-z-]*:/;
const arnTextPattern = /arn:aws[a-z-]*:[^\s"']+/;
// A cloud CLI in command position: the first word of a shell command or pipeline
// segment, after the wrappers that still run the word behind them.
const cloudCommands = new Set(['aws', 'gcloud', 'az', 'sam', 'cdk', 'terraform', 'pulumi', 'eksctl']);
const commandRunnerTokens = new Set([
  'sudo', 'env', 'exec', 'nohup', 'time', 'bash', 'sh', 'zsh', 'pwsh', 'powershell',
  'cmd', 'npx', 'pnpm', 'npm', 'yarn', 'bunx', 'corepack', 'x', 'run', 'dlx',
]);

function violation(file, line, message) {
  return `${file}:${line} ${message}`;
}

/** `key: value` for one line, without quotes or a trailing comment. */
function keyValue(text) {
  const match = /^([A-Za-z0-9_.-]+):(?:\s+(.*))?$/.exec(text);
  if (!match) return undefined;
  let value = match[2] ?? '';
  const isQuoted = value.length > 1
    && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')));
  if (isQuoted) return { key: match[1], value: value.slice(1, -1) };
  const commentAt = value.search(/\s#/);
  if (commentAt >= 0) value = value.slice(0, commentAt);
  return { key: match[1], value: value.trim() };
}

function childLines(block) {
  return block.filter((line) => line.text !== '' && !line.text.startsWith('#'));
}

function lineIndent(line) {
  return line.match(/^ */)[0].length;
}

function isBlank(line) {
  return line.text === '';
}

function isCommentLine(line) {
  return line.text.startsWith('#');
}

/**
 * Entries of one mapping level, beginning at `start`. An entry is either a nested
 * block (`key:` on its own line, with the block in `block`) or a scalar member
 * (`key: value`, with the text in `value`).
 */
function entriesAt(lines, start, indent) {
  const entries = [];
  let cursor = start;
  while (cursor < lines.length) {
    if (isBlank(lines[cursor]) || isCommentLine(lines[cursor])) {
      cursor += 1;
      continue;
    }
    if (lines[cursor].indent < indent) break;
    if (lines[cursor].indent > indent) {
      cursor += 1;
      continue;
    }
    const header = /^([A-Za-z0-9_.-]+):$/.exec(lines[cursor].text);
    if (!header) {
      const scalar = keyValue(lines[cursor].text);
      if (!scalar) throw new SourceCiCredentialBoundaryError(`Unsupported workflow syntax on line ${lines[cursor].number}: ${lines[cursor].text}`);
      // A plain scalar may continue over several physical lines, each one indented
      // deeper than the key. Those lines are the same value, folded with a space, so
      // a five-line `if:` reads as the expression it declares rather than its first
      // line. A block scalar (`|` or `>`) keeps its lines for `entryLines`, and an
      // empty scalar has no continuation.
      let value = scalar.value;
      let next = cursor + 1;
      if (value !== '' && !/^[|>]/.test(value)) {
        while (next < lines.length) {
          if (isBlank(lines[next]) || isCommentLine(lines[next])) {
            next += 1;
            continue;
          }
          if (lines[next].indent <= indent) break;
          value += ` ${lines[next].text}`;
          next += 1;
        }
      }
      entries.push({ key: scalar.key, number: lines[cursor].number, value, block: null });
      cursor = next;
      continue;
    }
    // An entry's block starts one level deeper and runs to the next line at or above
    // this entry's own level. Deeper lines inside it belong to it, so a sibling key of
    // a nested mapping is never absorbed into the entry before it, and an entry followed
    // by a deeper sibling (a job before its first step) keeps that sibling.
    let content = cursor + 1;
    while (content < lines.length && (isBlank(lines[content]) || isCommentLine(lines[content]))) content += 1;
    const hasBlock = content < lines.length && lines[content].indent === indent + 2;
    let end = cursor + 1;
    if (hasBlock) {
      end = content;
      while (end < lines.length && (isBlank(lines[end]) || isCommentLine(lines[end]) || lines[end].indent > indent)) end += 1;
    }
    entries.push({
      key: header[1],
      number: lines[cursor].number,
      value: undefined,
      block: hasBlock
        ? trimBlankEdges(lines.slice(cursor + 1, end)).filter((line) => !isCommentLine(line))
        : null,
    });
    cursor = hasBlock ? end : cursor + 1;
  }
  return entries;
}

/** Scalar `key: value` entries of an entries list, taking `name` from the `- ` line. */
function entryValues(entries) {
  const pairs = new Map();
  for (const entry of entries) {
    if (entry.value === undefined) continue;
    pairs.set(entry.key, entry.value);
  }
  return pairs;
}

/** A quoted scalar without its quotes, or the value unchanged. */
function unquote(text) {
  return text.replace(/^['"]|['"]$/g, '');
}

/**
 * A job's `needs:` dependency list and the line that declares it. The flow form
 * `[a, b]`, the block sequence form and the single-scalar form are the shapes this
 * repository's workflows use; the ordering rule that reads this list is the reason
 * the list is recorded at all.
 */
function needsOf(entry) {
  if (entry.value !== undefined) {
    const inline = entry.value.trim();
    if (!inline.startsWith('[')) return { number: entry.number, jobs: inline === '' ? [] : [unquote(inline)] };
    return {
      number: entry.number,
      jobs: inline
        .replace(/^\[/, '')
        .replace(/\]$/, '')
        .split(',')
        .map((name) => unquote(name.trim()))
        .filter((name) => name !== ''),
    };
  }
  return {
    number: entry.number,
    jobs: (entry.block ?? [])
      .filter((line) => line.text.startsWith('-'))
      .map((line) => unquote(line.text.replace(/^-\s*/, '').trim()))
      .filter((name) => name !== ''),
  };
}

/** A flow sequence (`[main, 'client-v[0-9]*']`) as its list of scalar values. */
function flowSequence(text) {
  const inner = text.trim().replace(/^\[/, '').replace(/\]$/, '');
  const items = [];
  let current = '';
  let quote = null;
  for (const character of inner) {
    if (quote !== null) {
      current += character;
      if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      current += character;
      continue;
    }
    if (character === ',') {
      items.push(unquote(current.trim()));
      current = '';
      continue;
    }
    current += character;
  }
  if (current.trim() !== '') items.push(unquote(current.trim()));
  return items.filter((item) => item !== '');
}

/** Whether a block is a sequence (`- item`) rather than a nested mapping. */
function isSequenceBlock(block) {
  return block.length > 0 && (block[0].text.startsWith('- ') || block[0].text === '-');
}

/** A block sequence (one `- value` line per item) as its list of scalar values. */
function blockSequence(block) {
  return block
    .filter((line) => line.text.startsWith('-'))
    .map((line) => unquote(line.text.replace(/^-\s*/, '').trim()))
    .filter((value) => value !== '');
}

/**
 * A mapping's values as a plain object: a scalar keeps its value, a flow list and a
 * block sequence become lists, an empty key becomes `{}` and a nested mapping
 * recurses. `workflow_dispatch` settings and their `inputs` menu are read this way.
 */
function mappingValues(block) {
  const values = {};
  const entries = entriesAt(block, 0, block[0].indent);
  for (const entry of entries) {
    if (entry.value !== undefined) {
      values[entry.key] = entry.value.startsWith('[') ? flowSequence(entry.value) : unquote(entry.value);
    } else if (entry.block === null) {
      values[entry.key] = {};
    } else if (isSequenceBlock(entry.block)) {
      values[entry.key] = blockSequence(entry.block);
    } else {
      values[entry.key] = mappingValues(entry.block);
    }
  }
  return values;
}

/**
 * The workflow's `on:` triggers, keyed by trigger name, with the settings each one
 * declares. A trigger with no settings (`workflow_dispatch:` on its own line) is an
 * empty object rather than a missing name, so a declared trigger is never confused
 * with an absent one; `on: push` and `on: [push, pull_request]` are the scalar and
 * flow-list spellings of the same names.
 */
function triggersOf(entry) {
  if (entry.value !== undefined) {
    const names = entry.value.startsWith('[') ? flowSequence(entry.value) : [unquote(entry.value)];
    return Object.fromEntries(names.filter((name) => name !== '').map((name) => [name, {}]));
  }
  const block = (entry.block ?? []).filter((line) => !isBlank(line));
  if (block.length === 0) return {};
  if (isSequenceBlock(block)) {
    return Object.fromEntries(blockSequence(block).map((name) => [name, {}]));
  }
  return mappingValues(block);
}

/** Lines of the block belonging to the entry at `start` of `block`. */
function entryLines(block, start) {
  const indent = block[start].indent;
  let end = start + 1;
  while (end < block.length) {
    if (isBlank(block[end]) || isCommentLine(block[end])) {
      end += 1;
      continue;
    }
    if (block[end].indent <= indent) break;
    end += 1;
  }
  return trimBlankEdges(block.slice(start + 1, end)).filter((line) => !isCommentLine(line));
}

/** `- name: value` step entries of a `steps:` block, with their nested options. */
function stepEntries(lines, start) {
  const entries = [];
  let cursor = start;
  while (cursor < lines.length) {
    const line = lines[cursor];
    if (isBlank(line) || isCommentLine(line)) {
      cursor += 1;
      continue;
    }
    if (!line.text.startsWith('- ') && line.text !== '-') {
      throw new SourceCiCredentialBoundaryError(`Expected a workflow step on line ${line.number}: ${line.text}`);
    }
    let end = cursor + 1;
    while (end < lines.length && !(lines[end].text.startsWith('- ') || lines[end].text === '-')) end += 1;
    entries.push({
      first: { ...line, text: line.text.replace(/^-\s*/, '') },
      options: trimBlankEdges(lines.slice(cursor + 1, end)).filter((option) => !isCommentLine(option)),
      number: line.number,
    });
    cursor = end;
  }
  return entries;
}

function trimBlankEdges(lines) {
  const result = [...lines];
  while (result.length > 0 && isBlank(result[0])) result.shift();
  while (result.length > 0 && isBlank(result[result.length - 1])) result.pop();
  return result;
}

/** Scalar members of a step: `name` sits on the `- ` line, the rest one level in. */
function stepFields(step) {
  const fields = entryValues(entriesAt([step.first], 0, step.first.indent));
  for (const [key, value] of entryValues(entriesAt(step.options, 0, step.first.indent + 2))) fields.set(key, value);
  return fields;
}

/**
 * #293: every key a step declares, with the line it is declared on, from the `- `
 * line and from the step's option lines alike. An entry counts whether it is written
 * as a scalar (`if: false`) or as a block key (`continue-on-error:` with a nested
 * block), because either form reaches the job; `stepFields` keeps scalars only, so a
 * rule that reads the fields alone would miss the block form.
 */
function stepDeclarations(step) {
  const declarations = new Map();
  for (const entries of [
    entriesAt([step.first], 0, step.first.indent),
    entriesAt(step.options, 0, step.first.indent + 2),
  ]) {
    for (const entry of entries) declarations.set(entry.key, { number: entry.number, value: entry.value });
  }
  return declarations;
}

/**
 * Reads the parts of a workflow file the credential boundary governs: the workflow's
 * `on:` triggers and settings, its `permissions` block and `env:` values, each job's
 * `needs:`, `if:`, `name:` and `environment:` declarations, its `env:` and `outputs:`
 * values, every key it declares, each step's `uses`/`with`/`env`/`run:` body and
 * every key it declares, the secrets a caller job maps into the workflow it calls,
 * and the secrets a `workflow_call` workflow declares. A job that declares neither
 * `steps:` nor a job-level `uses:` raises, because its steps cannot be read. Only the
 * flow-style subset this repository's workflows use is supported; anything else
 * raises, so an unreadable contract fails the check rather than passing silently.
 * Scalars are recorded as written, with a plain scalar's continued lines folded into
 * one value and a block scalar's lines left to `entryLines`.
 */
export function parseWorkflow(text, file) {
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((raw, index) => ({ number: index + 1, indent: lineIndent(raw), text: raw.trim() }));

  const workflow = {
    file,
    // The raw lines, comments included, so a reference to the Agent source
    // repository is found wherever it is written.
    lines: lines.map(({ number, text }) => ({ number, text })),
    triggers: {},
    permissions: null,
    env: null,
    envNumber: undefined,
    jobs: [],
    calls: [],
    callers: [],
  };
  const steps = [];
  const knownTopLevelKeys = ['name', 'on', 'run-name', 'permissions', 'concurrency', 'env', 'defaults', 'jobs'];
  const topLevel = entriesAt(lines, 0, 0);
  for (const entry of topLevel) {
    if (!knownTopLevelKeys.includes(entry.key)) {
      throw new SourceCiCredentialBoundaryError(`Unsupported top-level workflow key on line ${entry.number}: ${entry.key}`);
    }
  }

  for (const entry of topLevel) {
    if (entry.key === 'permissions') {
      workflow.permissions = { number: entry.number, grants: entryValues(entriesAt(entry.block ?? [], 0, 2)), inline: entry.value };
    }

    // The workflow-level `env:` values are inherited by every job and step, so the
    // packaging-entry scan must read them too, not just the per-job copy.
    if (entry.key === 'env') {
      workflow.env = entryValues(entriesAt(entry.block ?? [], 0, 2));
      workflow.envNumber = entry.number;
    }

    if (entry.key === 'on') {
      // The declared trigger names and their settings: the `workflow_dispatch` input
      // menu, a `push` trigger's `branches`/`paths-ignore` lists, and the empty object
      // of a trigger that declares nothing.
      workflow.triggers = triggersOf(entry);
      // `workflow_call` is a mapping; the other triggers are inline values.
      for (const call of entriesAt(entry.block ?? [], 0, 2).filter((trigger) => trigger.key === 'workflow_call')) {
        for (const secrets of entriesAt(call.block ?? [], 0, 4).filter((section) => section.key === 'secrets')) {
          for (const secret of entriesAt(secrets.block ?? [], 0, 6)) {
            const required = entriesAt(secret.block ?? [], 0, 8).find((option) => option.key === 'required');
            workflow.calls.push({ name: secret.key, required: required?.value, number: secret.number });
          }
        }
      }
    }

    if (entry.key !== 'jobs') continue;
    for (const job of entriesAt(entry.block ?? [], 0, 2)) {
      const jobEntries = entriesAt(job.block ?? [], 0, 4);
      // A job shape this reader cannot follow is a boundary it cannot verify: a
      // job-level `uses:` is a reusable-workflow call, and every other job must
      // declare `steps:` before its step scan can see it.
      const stepsEntry = jobEntries.find((jobEntry) => jobEntry.key === 'steps');
      const usesEntry = jobEntries.find((jobEntry) => jobEntry.key === 'uses');
      if (!stepsEntry && !usesEntry) {
        throw new SourceCiCredentialBoundaryError(`Unsupported workflow job on line ${job.number}: \`${job.key}\` declares neither \`steps:\` nor \`uses:\``);
      }
      const permissionsEntry = jobEntries.find((jobEntry) => jobEntry.key === 'permissions');
      const jobEnvEntry = jobEntries.find((jobEntry) => jobEntry.key === 'env');
      const environmentEntry = jobEntries.find((jobEntry) => jobEntry.key === 'environment');
      // A job's `outputs:` values are what a later job reads through
      // `needs.<job>.outputs.<name>`; the digest `handoff` sends is one of them, so the
      // map is recorded the same way `env:` is.
      const outputsEntry = jobEntries.find((jobEntry) => jobEntry.key === 'outputs');
      // #293: the ordering edge and the condition are recorded for the gate rule. A
      // signing site must name the guard job in `needs:`, and the guard job itself may
      // declare neither. `body` keeps every line of the job body, so the gate rule
      // finds a `secrets.` reference wherever it is written, not only in the `with:`
      // and `env:` maps the repository-wide scan reads.
      const needsEntry = jobEntries.find((jobEntry) => jobEntry.key === 'needs');
      const conditionEntry = jobEntries.find((jobEntry) => jobEntry.key === 'if');
      // #293: the reported name. A ruleset pins the `name:` GitHub reports for the
      // gate job, so the declared value is recorded and compared against the one the
      // guard exports, rather than trusted to stay in step across three files.
      const nameEntry = jobEntries.find((jobEntry) => jobEntry.key === 'name');
      workflow.jobs.push({
        id: job.key,
        number: job.number,
        workflow: workflow.file,
        // The job-level permission grants and the `env:` values every step inherits,
        // so the boundary can confine a write permission and scan an inherited value.
        // The job-level `environment:` declaration is recorded separately, and each
        // step's `run:` body is recorded so a cloud CLI is scanned where it runs.
        // Adopting a cloud signing mechanism amends ADR-0036 §5 and the guard's
        // signing table in the same delivery; the refusal message says so too.
        permissions: permissionsEntry
          ? entryValues(entriesAt(permissionsEntry.block ?? [], 0, 6))
          : undefined,
        env: jobEnvEntry ? entryValues(entriesAt(jobEnvEntry.block ?? [], 0, 6)) : undefined,
        envNumber: jobEnvEntry?.number,
        outputs: outputsEntry ? entryValues(entriesAt(outputsEntry.block ?? [], 0, 6)) : undefined,
        environment: environmentEntry ? { number: environmentEntry.number, value: environmentEntry.value ?? '' } : undefined,
        needs: needsEntry ? needsOf(needsEntry) : undefined,
        condition: conditionEntry ? { number: conditionEntry.number, value: conditionEntry.value ?? '' } : undefined,
        name: nameEntry ? { number: nameEntry.number, value: nameEntry.value ?? '' } : undefined,
        // Every key the job declares, scalar or block, so a rule can read the value of
        // a declaration (`timeout-minutes: 160`) and record the absence of one a job
        // must not make (`strategy:`).
        declarations: new Map(jobEntries.map((jobEntry) => [jobEntry.key, { number: jobEntry.number, value: jobEntry.value }])),
        body: job.block ?? [],
      });
      if (usesEntry) {
        const secrets = jobEntries.find((jobEntry) => jobEntry.key === 'secrets');
        const secretEntries = secrets ? entriesAt(secrets.block ?? [], 0, 6) : [];
        workflow.callers.push({
          job: job.key,
          number: usesEntry.number,
          uses: `uses: ${usesEntry.value ?? ''}`,
          secretsInherit: secrets?.value === 'inherit' || secretEntries.some((secret) => secret.value === 'inherit'),
          mappedSecrets: secretEntries
            .filter((secret) => secret.value !== undefined && secret.value !== 'inherit')
            .map((secret) => ({ key: secret.key, value: secret.value })),
        });
      }
      if (!stepsEntry || !stepsEntry.block) continue;
      const firstStep = childLines(stepsEntry.block)[0];
      if (!firstStep) continue;
      for (const step of stepEntries(stepsEntry.block, stepsEntry.block.indexOf(firstStep))) {
        const fields = stepFields(step);
        const withLine = step.options.find((line) => line.text === 'with:');
        const envLine = step.options.find((line) => line.text === 'env:');
        const runLine = step.options.find((line) => line.text === 'run:' || line.text.startsWith('run: '));
        let run;
        if (runLine) {
          const value = keyValue(runLine.text)?.value ?? '';
          if (/^[|>]/.test(value)) {
            // `run: |` and `run: >` are block scalars: entryLines gives the body lines.
            run = entryLines(step.options, step.options.indexOf(runLine))
              .map((line) => ({ number: line.number, text: line.text }));
          } else {
            // `run: cmd` is the inline scalar.
            run = [{ number: runLine.number, text: value }];
          }
        }
        steps.push({
          file: workflow.file,
          number: step.number,
          job: job.key,
          name: fields.get('name') ?? '',
          id: fields.get('id') ?? '',
          uses: fields.get('uses') ?? '',
          with: withLine ? entryValues(entriesAt(entryLines(step.options, step.options.indexOf(withLine)), 0, withLine.indent + 2)) : null,
          // Tauri reads its signing material through the environment, so the
          // secret scan covers `env:` as well as `with:`.
          env: envLine ? entryValues(entriesAt(entryLines(step.options, step.options.indexOf(envLine)), 0, envLine.indent + 2)) : null,
          // The `run:` body is recorded line by line, so a cloud CLI is scanned
          // where it is invoked rather than anywhere the word happens to appear.
          run,
          // #293: every key the step declares, scalar or block, with its line, so a
          // `continue-on-error:` or step-level `if:` is refused in either form.
          declarations: stepDeclarations(step),
        });
      }
    }
  }

  return { workflow, steps };
}

function secretReferences(value) {
  return [...value.matchAll(secretReferencePattern)].map((match) => match[1]);
}

function variableReferences(value) {
  return [...value.matchAll(appIdVariablePattern)].map((match) => match[1]);
}

/** The cloud vendor an action repository belongs to, or `undefined` for any other action. */
function cloudCredentialVendor(action) {
  for (const [prefix, vendor] of cloudCredentialActionVendors) {
    if (action.startsWith(prefix)) return vendor;
  }
  return action === vaultCredentialAction ? 'HashiCorp Vault' : undefined;
}

/** Every recorded value the packaging-entry scan reads, with the location it names. */
function packagingEntryValues(workflow, steps) {
  const values = [];
  for (const [name, value] of workflow.env ?? []) {
    values.push({ number: workflow.envNumber, location: `workflow env \`${name}\``, value });
  }
  for (const job of workflow.jobs) {
    for (const [name, value] of job.env ?? []) {
      values.push({ number: job.envNumber ?? job.number, location: `job \`${job.id}\` env \`${name}\``, value });
    }
  }
  for (const step of steps) {
    for (const [key, value] of step.with ?? []) {
      values.push({ number: step.number, location: `step \`${step.name}\` with \`${key}\``, value });
    }
    for (const [name, value] of step.env ?? []) {
      values.push({ number: step.number, location: `step \`${step.name}\` env \`${name}\``, value });
    }
    for (const line of step.run ?? []) {
      values.push({ number: line.number, location: `step \`${step.name}\` run`, value: line.text });
    }
  }
  return values;
}

/**
 * The index of the `)` that closes the `(` at `open`, or `-1` when it is
 * unclosed. Parentheses inside single or double quotes and escaped characters are
 * skipped, so a quoted parenthesis does not end the substitution early.
 */
function matchingParenthesis(text, open) {
  let depth = 0;
  let quote = null;
  for (let index = open; index < text.length; index += 1) {
    const character = text[index];
    if (quote === "'") {
      if (character === "'") quote = null;
      continue;
    }
    if (character === '\\') {
      index += 1;
      continue;
    }
    if (quote === '"') {
      if (character === '"') quote = null;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character === '(') depth += 1;
    if (character === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** The cloud CLI one command segment starts with, or `undefined`. */
function cloudCommandInSegment(segment) {
  // `$(`, `(`, `&`, `!` and quotes may prefix a command, and may stack.
  const tokens = segment
    .replace(/^(?:\$\(|\(|&|!|['"`])+/, '')
    .trimStart()
    .split(/\s+/)
    .filter((token) => token !== '');
  while (tokens.length > 0 && commandRunnerTokens.has(tokens[0])) tokens.shift();
  if (tokens.length === 0) return undefined;
  const command = tokens[0]
    .replace(/^.*[\\/]/, '')
    .replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
    .toLowerCase();
  return cloudCommands.has(command) ? command : undefined;
}

/**
 * The cloud CLI a shell body line invokes, or `undefined`.
 *
 * The line is scanned character by character, so a separator inside a quoted
 * string is literal and a command substitution is followed where it runs: `$(...)`
 * and backticks are scanned recursively in command position, including inside
 * double quotes (they execute there) and not inside single quotes (they do not).
 * A single `&` splits a command like `;` does, except in a redirection (`2>&1`,
 * `&>`). Only the first word of each segment is compared, so `aws-sdk`, a quoted
 * URL and prose stay silent.
 */
function cloudCommandOf(line) {
  let segment = '';
  let quote = null;

  /** Analyse the segment built so far and start a new one. */
  const flush = () => {
    const command = cloudCommandInSegment(segment);
    segment = '';
    return command;
  };

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];

    if (quote === "'") {
      if (character === "'") quote = null;
      segment += character;
      continue;
    }

    if (character === '\\') {
      // A backslash escapes the next character; single quotes were handled above.
      segment += line.slice(index, index + 2);
      index += 1;
      continue;
    }

    if (quote === '"') {
      if (character === '"') {
        quote = null;
        segment += character;
        continue;
      }
      if (character === '$' && line[index + 1] === '(') {
        const close = matchingParenthesis(line, index + 1);
        if (close >= 0) {
          const command = cloudCommandOf(line.slice(index + 2, close));
          if (command !== undefined) return command;
          index = close;
          continue;
        }
      }
      if (character === '`') {
        const close = line.indexOf('`', index + 1);
        if (close >= 0) {
          const command = cloudCommandOf(line.slice(index + 1, close));
          if (command !== undefined) return command;
          index = close;
          continue;
        }
      }
      segment += character;
      continue;
    }

    if (character === "'" || character === '"') {
      quote = character;
      segment += character;
      continue;
    }

    if (character === '$' && line[index + 1] === '(') {
      const close = matchingParenthesis(line, index + 1);
      if (close >= 0) {
        const command = cloudCommandOf(line.slice(index + 2, close));
        if (command !== undefined) return command;
        // The substitution runs, but it is not a word of this segment.
        index = close;
        continue;
      }
    }

    if (character === '`') {
      const close = line.indexOf('`', index + 1);
      if (close >= 0) {
        const command = cloudCommandOf(line.slice(index + 1, close));
        if (command !== undefined) return command;
        index = close;
        continue;
      }
    }

    if (character === ';' || character === '|' || character === '&') {
      const doubled = line[index + 1] === character;
      // `2>&1`, `>&2`, `&>` and `&>>` redirect rather than start a command.
      const redirection = character === '&' && !doubled
        && (line[index - 1] === '>' || line[index + 1] === '>');
      if (!redirection) {
        const command = flush();
        if (command !== undefined) return command;
        if (doubled) index += 1;
        continue;
      }
    }

    segment += character;
  }

  return cloudCommandInSegment(segment);
}

/**
 * The packaging-entry boundary of one parsed workflow: a packaging entry holds no
 * GitHub Environment, no cloud principal and no cloud CLI.
 *
 * This is keyed to the closed set of packaging entries by the caller, not applied to
 * every workflow. The web publication `release.yml` holds no cloud principal either,
 * since the AWS path moved to `AnyWear-Infra`'s `publish-client`, but its census is
 * `entry-surface.node-test.mjs`'s, so the packaging rules stay scoped to the two
 * workflows that sign binaries.
 */
function packagingEntryViolations(document) {
  const { workflow, steps } = document;
  const file = workflow.file;
  const violations = [];

  // (i) No job of the packaging entry declares a GitHub Environment.
  for (const job of workflow.jobs) {
    if (job.environment !== undefined) {
      const declared = job.environment.value === '' ? 'environment:' : `environment: ${job.environment.value}`;
      violations.push(violation(file, job.environment.number, `job \`${job.id}\` declares \`${declared}\`; the packaging entry holds no GitHub Environment, so no job may declare one — the Client workflow census is authoritative in pipeline-stages.md § Protected entry points`));
    }
  }

  // (ii) No cloud-credential action, no cloud-credential input, no job-level call.
  for (const step of steps) {
    const vendor = cloudCredentialVendor(step.uses.replace(/@.*$/, '').toLowerCase());
    if (vendor !== undefined) {
      violations.push(violation(file, step.number, `step \`${step.name}\` uses \`${step.uses}\`, a cloud-credential action (${vendor}); the packaging entry holds no cloud principal — adopting a cloud signing mechanism amends ADR-0036 §5 and the guard's signing table in the same delivery`));
      // A known cloud action is already one finding; the with-key rule below is for
      // the unknown vendor whose action name the guard cannot attribute.
      continue;
    }
    for (const key of step.with?.keys() ?? []) {
      if (!cloudCredentialInputs.has(key)) continue;
      violations.push(violation(file, step.number, `step \`${step.name}\` passes \`with: ${key}\`, a cloud-credential input; the packaging entry holds no cloud credential — adopting a cloud signing mechanism amends ADR-0036 §5 and the guard's signing table in the same delivery`));
    }
  }
  // A reusable-workflow call is refused even though its `uses:` is not a credential:
  // the called workflow's steps are outside every assertion the boundary can read.
  for (const caller of workflow.callers) {
    violations.push(violation(file, caller.number, `job \`${caller.job}\` calls \`${caller.uses.replace(/^uses:\s*/, '')}\`; the packaging entry inlines its steps so the boundary can read them`));
  }

  // (iii) No role-shaped variable reference and no AWS ARN value, scanned only in
  // values the workflow records — never in the file's prose.
  for (const { number, location, value } of packagingEntryValues(workflow, steps)) {
    for (const match of value.matchAll(variableReferencePattern)) {
      const name = match[1] ?? match[2] ?? match[3];
      if (name === undefined) {
        violations.push(violation(file, number, `${location} reads \`${match[0]}\`, whose name cannot be resolved; the packaging entry names no computed cloud reference`));
      } else if (roleVariablePattern.test(name)) {
        violations.push(violation(file, number, `${location} reads \`${match[0]}\`, a role-shaped variable; the packaging entry names no cloud role`));
      }
    }
    if (arnValuePattern.test(value)) {
      violations.push(violation(file, number, `${location} names \`${arnTextPattern.exec(value)?.[0] ?? 'an AWS ARN'}\`; the packaging entry names no cloud principal`));
    }
  }

  // (iv) No `run:` body invokes a cloud CLI.
  for (const step of steps) {
    for (const line of step.run ?? []) {
      const command = cloudCommandOf(line.text);
      if (command === undefined) continue;
      violations.push(violation(file, line.number, `step \`${step.name}\` runs \`${command}\` in its \`run:\` body; the packaging entry runs no cloud CLI`));
    }
  }

  return violations;
}

/** The canonical shape of one parsed step: `uses` plus its `with`/`env`, or its `run:` lines. */
function stepSignatureOf(step) {
  const entries = (map) => [...(map ?? new Map())].sort(([left], [right]) => left.localeCompare(right));
  return step.uses === ''
    ? JSON.stringify(['run', (step.run ?? []).map((line) => line.text)])
    : JSON.stringify(['uses', step.uses, entries(step.with), entries(step.env)]);
}

/** The same shape for one of the gate job's declared steps. */
function expectedStepSignature(expected) {
  return expected.uses === undefined
    ? JSON.stringify(['run', expected.run])
    : JSON.stringify(['uses', expected.uses, Object.entries(expected.with ?? {}), []]);
}

/** A declared gate step, for a message that names what should be there. */
function describeExpectedStep(expected) {
  if (expected.uses === undefined) return `\`run: ${expected.run.join(' ')}\``;
  const withs = Object.entries(expected.with ?? {}).map(([key, value]) => `\`${key}: ${value}\``);
  return withs.length === 0 ? `\`uses: ${expected.uses}\`` : `\`uses: ${expected.uses}\` with ${withs.join(' and ')}`;
}

/** A parsed step, for a message that names what was found instead. */
function describeParsedStep(step) {
  if (step.uses === '') return `\`run: ${(step.run ?? []).map((line) => line.text).join('; ')}\``;
  const withs = [...(step.with ?? new Map())].map(([key, value]) => `\`${key}: ${value}\``);
  const env = [...(step.env ?? new Map())].map(([key, value]) => `\`${key}: ${value}\``);
  const described = withs.length === 0
    ? `\`uses: ${step.uses}\``
    : `\`uses: ${step.uses}\` with ${withs.join(' and ')}`;
  return env.length === 0 ? described : `${described} and env ${env.join(' and ')}`;
}

/**
 * #293: the gate job and the ordering that makes it a gate.
 *
 * `credential-boundary` runs this file's own test with `node --test`, so it needs no
 * install and reads no secret. It declares no `needs:`, `if:`, secret or
 * `environment:`, which is what keeps it unskippable and un-widenable; every site in
 * `signingSites` names it in `needs:`, so no signing site starts before the closed
 * signing table has been re-checked. Deleting the job, dropping or adding one of its
 * three steps, or adding a dependency, condition, secret or environment fails here.
 * The job is also re-read under its reported `name:`, because that string is what a
 * ruleset pins as the required status check, and none of its steps may declare
 * `continue-on-error:` or `if:`, because either would make a failed boundary test
 * report a green check.
 */
function credentialBoundaryViolations(documents) {
  const violations = [];
  const guard = credentialBoundaryJob;
  const refusal = 'the gate job holds no `needs:`, `if:`, `secrets.` or `environment:`, so it cannot be skipped or widened';

  // (a) Every signing site waits for the gate. A workflow or job the signing rules
  // already report as absent is left to them, so one defect is one message.
  for (const site of Object.keys(signingSites)) {
    const separator = site.indexOf(':');
    const file = site.slice(0, separator);
    const jobId = site.slice(separator + 1);
    const job = documents
      .find((document) => document.workflow.file === file)
      ?.workflow.jobs.find((candidate) => candidate.id === jobId);
    if (job === undefined) continue;
    const needs = job.needs?.jobs ?? [];
    if (needs.includes(guard.id)) continue;
    violations.push(violation(file, job.number, needs.length === 0
      ? `job \`${job.id}\` declares no \`needs:\`; every signing site must name \`${guard.id}\`, so none starts before the gate job has passed`
      : `job \`${job.id}\` has \`needs: [${needs.join(', ')}]\`, which omits \`${guard.id}\`; no signing site starts before the gate job has passed`));
  }

  // (b) Each entry workflow declares the gate job, exactly as declared here.
  for (const file of credentialBoundaryWorkflows) {
    // A workflow that was not parsed at all is the packaging rules' finding for the
    // two packaging entries; this rule governs the documents it is given.
    const document = documents.find((candidate) => candidate.workflow.file === file);
    if (document === undefined) continue;
    const job = document.workflow.jobs.find((candidate) => candidate.id === guard.id);
    if (job === undefined) {
      violations.push(violation(file, 1, `the \`${guard.id}\` job is missing; \`${file}\` must declare the gate job, so deleting it fails the boundary rather than removing its ordering rule`));
      continue;
    }

    for (const [declaration, entry] of [
      ['`needs:`', job.needs],
      ['`if:`', job.condition],
      ['`environment:`', job.environment],
    ]) {
      if (entry === undefined) continue;
      violations.push(violation(file, entry.number, `job \`${guard.id}\` declares ${declaration}; ${refusal}`));
    }

    // #293: the check GitHub reports is the job's `name:`, and that string is what a
    // ruleset pins as a required status check. Comparing it against the exported name
    // keeps a rename in all three workflows visible here too, so the string an
    // operator pins cannot change silently.
    if (job.name === undefined) {
      violations.push(violation(file, job.number, `job \`${guard.id}\` declares no \`name:\`; the reported check name must be \`${guard.name}\`, which is the string a ruleset pins as a required status check`));
    } else if (job.name.value !== guard.name) {
      violations.push(violation(file, job.name.number, `job \`${guard.id}\` declares \`name: ${job.name.value}\`; the reported check name must be \`${guard.name}\`, which is the string a ruleset pins as a required status check`));
    }

    // The job body is read line by line, so a `secrets.` reference is found in a
    // `run:` body or a step name too, not only in the maps the repository-wide scan
    // already governs.
    for (const line of job.body) {
      for (const secret of secretReferences(line.text)) {
        violations.push(violation(file, line.number, `job \`${guard.id}\` reads \`secrets.${secret}\`; ${refusal}`));
      }
    }

    const steps = document.steps.filter((step) => step.job === guard.id);
    if (steps.length !== guard.steps.length) {
      violations.push(violation(file, job.number, `job \`${guard.id}\` declares ${steps.length} step(s); it must declare exactly ${guard.steps.length} — ${guard.steps.map(describeExpectedStep).join(', ')} — so a dropped or widened step fails the boundary`));
      continue;
    }
    for (const [index, expected] of guard.steps.entries()) {
      const step = steps[index];
      if (stepSignatureOf(step) === expectedStepSignature(expected)) continue;
      violations.push(violation(file, step.number, `step ${index + 1} of job \`${guard.id}\` must be ${describeExpectedStep(expected)}, found ${describeParsedStep(step)}; the gate runs exactly these three steps`));
    }

    // #293: no step of the gate may neutralise its own result. `stepSignatureOf` reads
    // only `uses`/`with`/`env`/`run`, so `continue-on-error: true` — or a step-level
    // `if:` — on the `run:` step would leave `Credential Boundary` green after a
    // failed boundary test. Both keys are refused in either form, scalar or block.
    for (const [index, step] of steps.entries()) {
      for (const key of ['continue-on-error', 'if']) {
        const declared = (step.declarations ?? new Map()).get(key);
        if (declared === undefined) continue;
        violations.push(violation(file, declared.number, `step ${index + 1} of job \`${guard.id}\` declares \`${key}:\`; the gate job's steps hold no \`continue-on-error:\` or \`if:\`, so a failed boundary test cannot leave \`${guard.name}\` green`));
      }
    }
  }

  return violations;
}

/**
 * #385: every required status context is built from a job `name:`, so the only thing
 * that can break the contract is a `name:` that moves, disappears or is never
 * declared. Each row reads its own half — the caller job's `name:` in `check.yml`, and
 * for a reusable call the *called* job's `name:` in the called workflow — and reports
 * the workflow, the line, the expected string and the ruleset.
 *
 * A row whose `authoritativeRule` is set is skipped: row 1 is the #293 rule's claim and
 * restating it here would report one rename twice.
 */
function requiredStatusContextViolations(documents) {
  const violations = [];
  const rules = requiredStatusContexts.ruleset;
  const workflows = new Map(documents.map((document) => [document.workflow.file, document.workflow]));
  const named = (job) => (job.name === undefined
    ? `job \`${job.id}\` declares no \`name:\``
    : `job \`${job.id}\` declares \`name: ${job.name.value}\``);

  for (const row of requiredStatusContexts.rows) {
    if (row.authoritativeRule !== undefined) continue;
    const workflow = workflows.get(row.workflow);
    // A workflow that was not parsed at all is another rule's finding: this rule
    // governs the documents it is given, so one defect is one message.
    if (workflow === undefined) continue;
    const context = requiredStatusContextOf(row);
    const ruleset = `ruleset ${rules.id} (\`${rules.name}\`) requires the status context \`${context}\``;

    const job = workflow.jobs.find((candidate) => candidate.id === row.jobId);
    if (job === undefined) {
      violations.push(violation(row.workflow, 1, `job \`${row.jobId}\` is missing; ${ruleset}, whose first half is that job's \`name:\``));
      continue;
    }
    if (job.name === undefined) {
      violations.push(violation(row.workflow, job.number, `${named(job)}; ${ruleset}, so an absent \`name:\` reports the job id and the required context never appears`));
    } else if (job.name.value !== row.callerName) {
      violations.push(violation(row.workflow, job.name.number, `${named(job)}; ${ruleset}, whose first half must be \`${row.callerName}\` (the ruleset was read on ${rules.readAt})`));
    }

    if (row.calleeWorkflow === null) continue;
    const callee = workflows.get(row.calleeWorkflow);
    if (callee === undefined) continue;
    const calleeJob = callee.jobs.find((candidate) => candidate.id === row.calleeJobId);
    if (calleeJob === undefined) {
      violations.push(violation(row.calleeWorkflow, 1, `job \`${row.calleeJobId}\` is missing; ${ruleset}, whose second half is that called job's \`name:\``));
      continue;
    }
    if (calleeJob.name === undefined) {
      violations.push(violation(row.calleeWorkflow, calleeJob.number, `${named(calleeJob)}; ${ruleset}, so the called job must report \`${row.calleeName}\``));
    } else if (calleeJob.name.value !== row.calleeName) {
      violations.push(violation(row.calleeWorkflow, calleeJob.name.number, `${named(calleeJob)}; ${ruleset}, whose second half is the called job's \`name:\` \`${row.calleeName}\` (the ruleset was read on ${rules.readAt})`));
    }
  }

  return violations;
}

const boundarySecret = `\${{ secrets.${sourceCiCredentialBoundary.secret} }}`;

/**
 * Reports every way the parsed workflows depart from the credential boundary.
 *
 * `submoduleRepositories` maps a submodule path to the repository its .gitmodules
 * URL names, so a checkout that fetches a repository the allowlist does not name is
 * a violation; `specificationRevisions` maps each specification path to the gitlink
 * its checkout must pin. Both paths are required: a missing gitlink is reported for
 * the path, never silently skipped.
 */
export function validateSourceCiCredentialBoundary({ documents, submoduleRepositories = new Map(), specificationRevisions = {} }) {
  const violations = [];
  const steps = documents.flatMap((document) => document.steps);
  const workflowFiles = new Set(documents.map((document) => document.workflow.file));
  const siteOf = (file, job, step) => sourceCiCredentialBoundary.tokenSites
    .find((site) => site.workflow === file && site.job === job && site.step === step);
  const siteLabels = sourceCiCredentialBoundary.tokenSites.map(tokenSiteKey).join(', ');
  const credentialWorkflow = `${sourceCiCredentialBoundary.secretCallerJob}.yml`;
  const specificationByPath = new Map(sourceCiCredentialBoundary.specificationSites.map((site) => [site.path, site]));
  const specificationPaths = sourceCiCredentialBoundary.specificationSites.map((site) => `\`${site.path}\``).join(' and ');

  /** A signing secret's only permitted sites: the named jobs of the named workflows. */
  const signingViolation = (file, job, secret, location) => {
    const sites = signingSecretSites.get(secret);
    if (sites === undefined) return undefined;
    if (sites.has(`${file}:${job}`)) return undefined;
    const closed = [...sites].sort().map((site) => `\`${site}\``).join(' and ');
    return `${location} reads \`secrets.${secret}\`, which only ${closed} may reference; signing is isolated per site`;
  };

  /** A secret read outside both the App-token boundary and the signing table. */
  const outsideBoundary = (file, job, secret, location) => {
    if (signingSecretSites.has(secret)) return signingViolation(file, job, secret, location);
    return `${location} reads \`secrets.${secret}\`, which is outside the credential boundary`;
  };

  /** A job-level write permission, confined to the job that holds it. */
  const permissionViolation = (file, job, permission) => {
    if (permission === 'contents: read') return undefined;
    const sites = Object.entries(jobPermissionSites)
      .filter(([, permissions]) => permissions.includes(permission))
      .map(([site]) => site)
      .sort();
    if (sites.length === 0) {
      // Built from the table, so the message names every admitted holder and cannot
      // drift when one is added.
      const admitted = [...new Set(Object.values(jobPermissionSites).flat())]
        .map((name) => `\`${name}\` (${Object.entries(jobPermissionSites)
          .filter(([, permissions]) => permissions.includes(name))
          .map(([site]) => `\`${site}\``)
          .join(', ')})`)
        .join(', ');
      return `job \`${job}\` grants \`${permission}\`, which is not a reviewed job permission; only ${admitted} are allowed`;
    }
    if (!sites.includes(`${file}:${job}`)) {
      return `job \`${job}\` grants \`${permission}\`, which only ${sites.map((site) => `\`${site}\``).join(' and ')} may hold`;
    }
    return undefined;
  };

  for (const { workflow } of documents) {
    // Client CI reads only the published `AnyWear-Agent-API` contract, never the
    // Agent source repository. The check reads the raw lines so a comment, an
    // environment value and a run body are all governed, not only checkout fields.
    for (const line of workflow.lines ?? []) {
      if (!agentSourceReferencePattern.test(line.text)) continue;
      violations.push(violation(workflow.file, line.number, `\`${line.text.trim()}\` references the Agent source repository \`AnyWear-Agent\`; Client CI reads only the published contract from \`AnyWear-Agent-API\` and holds no Agent source access`));
    }

    if (!workflow.permissions) {
      violations.push(violation(workflow.file, 1, 'workflow must declare `permissions: contents: read`'));
    } else if (workflow.permissions.inline !== undefined) {
      violations.push(violation(workflow.file, workflow.permissions.number, `workflow must declare \`permissions: contents: read\` as a mapping, found \`${workflow.permissions.inline}\``));
    } else {
      const grants = [...workflow.permissions.grants.entries()];
      if (grants.length !== 1 || grants[0][0] !== 'contents' || grants[0][1] !== 'read') {
        violations.push(violation(workflow.file, workflow.permissions.number, `workflow permissions must be exactly \`contents: read\`, found ${JSON.stringify(Object.fromEntries(grants))}`));
      }
    }

    // A job-level permission grant is confined to the named job that holds it, and
    // a job-level `env:` value is scanned exactly like a step-level `env:` value:
    // every step in the job inherits it.
    for (const job of workflow.jobs) {
      for (const [name, value] of job.permissions ?? []) {
        const message = permissionViolation(workflow.file, job.id, `${name}: ${value}`);
        if (message !== undefined) violations.push(violation(workflow.file, job.number, message));
      }
      for (const [name, value] of job.env ?? []) {
        for (const secret of secretReferences(value)) {
          const message = outsideBoundary(workflow.file, job.id, secret, `job \`${job.id}\` env \`${name}\``);
          if (message !== undefined) violations.push(violation(workflow.file, job.number, message));
        }
      }
    }

    // A called workflow declares the one secret and nothing else, and only the
    // credential-bearing one declares anything at all.
    const declaresCredential = workflow.file === credentialWorkflow;
    if (declaresCredential && workflow.calls.length === 0) {
      violations.push(violation(workflow.file, 1, `\`${credentialWorkflow}\` must declare secret \`${sourceCiCredentialBoundary.secret}\``));
    }
    for (const call of workflow.calls) {
      if (!declaresCredential) {
        violations.push(violation(workflow.file, call.number, `\`${workflow.file}\` declares secret \`${call.name}\`, but it holds no credential; only \`${credentialWorkflow}\` does`));
      }
      if (call.name !== sourceCiCredentialBoundary.secret) {
        violations.push(violation(workflow.file, call.number, `called workflow must declare only \`${sourceCiCredentialBoundary.secret}\`, found \`${call.name}\``));
      }
      if (call.required !== 'true') {
        violations.push(violation(workflow.file, call.number, `called workflow must declare secret \`${call.name}\` as \`required: true\``));
      }
    }

    // Only the one caller job reaches that secret, through an exact mapping.
    for (const caller of workflow.callers) {
      const resolved = caller.uses.replace(/^uses:\s*\.\/\.github\/workflows\//, '');
      if (!workflowFiles.has(resolved)) {
        violations.push(violation(workflow.file, caller.number, `job \`${caller.job}\` calls \`${caller.uses}\`, which is not one of the workflow files under review`));
      }
      const carriesCredential = resolved === credentialWorkflow;
      if (carriesCredential !== (caller.job === sourceCiCredentialBoundary.secretCallerJob)) {
        violations.push(violation(workflow.file, caller.number, `the credential-bearing workflow is \`${credentialWorkflow}\`, and job \`${caller.job}\` resolves to \`${resolved}\``));
      }
      const passesSecret = caller.secretsInherit || caller.mappedSecrets.length > 0;
      if (passesSecret !== carriesCredential) {
        violations.push(violation(workflow.file, caller.number, `job \`${caller.job}\` ${passesSecret ? 'receives' : 'does not receive'} \`${sourceCiCredentialBoundary.secret}\`, but its called workflow ${carriesCredential ? 'declares it' : 'declares no secret'}`));
      }
      if (caller.secretsInherit) {
        violations.push(violation(workflow.file, caller.number, `job \`${caller.job}\` must map the required secret explicitly instead of \`secrets: inherit\``));
      }
      for (const secret of caller.mappedSecrets) {
        if (secret.key !== sourceCiCredentialBoundary.secret) {
          violations.push(violation(workflow.file, caller.number, `job \`${caller.job}\` passes \`${secret.key}\`, which is outside the credential boundary`));
        }
        if (secret.value !== boundarySecret) {
          violations.push(violation(workflow.file, caller.number, `job \`${caller.job}\` must pass \`${secret.key}: ${boundarySecret}\`, found \`${secret.key}: ${secret.value}\``));
        }
      }
    }
  }

  // The packaging entries are the closed two-workflow set. The confinement is the
  // rule, not a convenience: the Client's other workflows — the automatic check, the
  // web handoff and the called build/test workflows — are governed by their own
  // census, so a scan widened to every workflow would report constructs these two
  // rules were never written for.
  for (const file of signingWorkflows) {
    const signingDocument = documents.find((document) => document.workflow.file === file);
    if (signingDocument === undefined) {
      violations.push(violation(file, 1, `\`${file}\` was not parsed; the packaging-entry boundary is unverified`));
    } else {
      violations.push(...packagingEntryViolations(signingDocument));
    }
  }

  // #293: the gate job every entry carries, and the `needs:` edges that make it one.
  // It is a closed set of three workflow files, so the guard cannot be moved into a
  // workflow the rules do not read.
  violations.push(...credentialBoundaryViolations(documents));

  // #385: the six status contexts the `main` ruleset requires, composed from the ten
  // job `name:` declarations that produce them.
  violations.push(...requiredStatusContextViolations(documents));

  const tokenSteps = steps.filter((step) => tokenStepPattern.test(step.uses));
  if (tokenSteps.length === 0) {
    violations.push(violation('.github/workflows', 1, 'no App-token step was found; the boundary is unverified, so an emptied credential surface must be stated explicitly'));
  }
  const seenSites = new Map();
  const checkoutCounts = new Map();

  for (const step of steps) {
    // Tauri reads `APPLE_*` and the Windows certificate through the environment,
    // so a step-level `env:` value is governed exactly like a `with:` value.
    for (const [name, value] of step.env ?? []) {
      for (const secret of secretReferences(value)) {
        const message = outsideBoundary(step.file, step.job, secret, `step \`${step.name}\` env \`${name}\``);
        if (message !== undefined) violations.push(violation(step.file, step.number, message));
      }
    }
    const tokenActionRef = tokenStepPattern.exec(step.uses);
    if (tokenActionRef) {
      // A token step is legal only at one of the three named workflow/job/step
      // sites. The step id is part of the key, so two tokens in `build.yml:build`
      // cannot alias each other and a third token step in that job is refused.
      const site = siteOf(step.file, step.job, step.id);
      if (!site) {
        violations.push(violation(step.file, step.number, `App-token step \`${step.name || step.id || 'unnamed'}\` (id \`${step.id || 'none'}\`) is in \`${step.file}:${step.job}\`, which is not one of the three token sites (${siteLabels})`));
        continue;
      }
      const siteKey = tokenSiteKey(site);
      seenSites.set(siteKey, (seenSites.get(siteKey) ?? 0) + 1);
      if (seenSites.get(siteKey) > 1) {
        violations.push(violation(step.file, step.number, `\`${siteKey}\` declares more than one App-token step; each token site mints exactly one token`));
      }
      const expectedTokenAction = `${sourceCiCredentialBoundary.tokenAction.repository}@${site.ref}`;
      if (step.uses !== expectedTokenAction) {
        violations.push(violation(step.file, step.number, `App-token step must be pinned to ${expectedTokenAction}, found ${step.uses}`));
      }
      if (!step.with) {
        violations.push(violation(step.file, step.number, 'App-token step must declare a `with:` block'));
        continue;
      }
      const expectedWith = tokenSiteWith(site);
      for (const [key, value] of Object.entries(expectedWith)) {
        const actual = step.with.get(key);
        if (actual !== value) {
          violations.push(violation(step.file, step.number, `App-token step must set \`${key}: ${value}\`, found ${actual === undefined ? 'nothing' : `\`${key}: ${actual}\``}`));
        }
      }
      for (const key of step.with.keys()) {
        if (!(key in expectedWith)) {
          violations.push(violation(step.file, step.number, `App-token step passes \`${key}\`, which is not one of the token site's boundary inputs (${Object.keys(expectedWith).join(', ')})`));
        }
      }
      const requested = (step.with.get('repositories') ?? '').split(/[\n,]+/).map((name) => name.trim()).filter((name) => name !== '');
      if (requested.length === 0) {
        violations.push(violation(step.file, step.number, 'App-token step must request an explicit repository allowlist; without `repositories` the token reaches every repository the installation grants'));
      }
      for (const name of requested) {
        if (name !== site.repository) {
          violations.push(violation(step.file, step.number, `App-token step requests \`${name}\`; the ${site.workflow} allowlist is exactly \`${site.repository}\``));
        }
      }
      const expectedPermissionKeys = Object.keys(site.permissions).map((name) => `permission-${name}`);
      const permissionKeys = [...step.with.keys()].filter((key) => key.startsWith('permission-'));
      if (permissionKeys.length !== expectedPermissionKeys.length || permissionKeys.some((key) => !expectedPermissionKeys.includes(key))) {
        violations.push(violation(step.file, step.number, `App-token step must request only ${expectedPermissionKeys.map((key) => `\`${key}\``).join(', ')}, found ${permissionKeys.length === 0 ? 'no permission input' : permissionKeys.join(', ')}`));
      }
      for (const key of permissionKeys) {
        const level = site.permissions[key.replace(/^permission-/, '')];
        if (level !== undefined && step.with.get(key) !== level) {
          violations.push(violation(step.file, step.number, `App-token step must request \`${key}: ${level}\`, found \`${key}: ${step.with.get(key)}\``));
        }
      }
      for (const name of secretReferences(step.with.get('app-id') ?? '')) {
        violations.push(violation(step.file, step.number, `App ID must not be read from a secret, found \`secrets.${name}\``));
      }
      for (const name of variableReferences(step.with.get('app-id') ?? '')) {
        if (name !== 'APP_ID') {
          violations.push(violation(step.file, step.number, `App ID must come from \`vars.APP_ID\`, found \`vars.${name}\``));
        }
      }
      continue;
    }

    // Every other checkout reads public content with the default credential.
    if (step.uses.startsWith('actions/checkout@')) {
      const repository = step.with?.get('repository') ?? '';
      if (repository === '') {
        if (step.with?.has('token')) {
          violations.push(violation(step.file, step.number, `the Client checkout must use the default credential; the App tokens belong to the three token sites (${siteLabels})`));
        }
        if (step.with?.get('path') !== undefined) {
          violations.push(violation(step.file, step.number, `the Client checkout must not set \`path\`; the specification submodules are checked out at ${specificationPaths}`));
        }
        if (step.with?.get('submodules') !== undefined && step.with.get('submodules') !== 'false') {
          violations.push(violation(step.file, step.number, `the Client checkout must not fetch submodules; the specification checkouts read \`${sourceCiCredentialBoundary.specificationSites.map((site) => site.repository).join('`, `')}\` with the App tokens`));
        }
        continue;
      }

      // A checkout of another repository is bound to one specification path. The
      // path selects the site; the site then fixes the repository, the gitlink
      // and the token step that must be used, so a swap of paths, repositories,
      // revisions or tokens cannot satisfy the rule.
      const path = step.with?.get('path') ?? '';
      const site = specificationByPath.get(path);
      if (site === undefined) {
        violations.push(violation(step.file, step.number, `a checkout of another repository must use one of the specification paths (${specificationPaths}), found \`path: ${path || 'nothing'}\``));
        for (const value of step.with?.values() ?? []) {
          for (const name of secretReferences(value)) {
            violations.push(violation(step.file, step.number, `step reads \`secrets.${name}\`, which is outside the credential boundary`));
          }
        }
        continue;
      }
      checkoutCounts.set(site.path, (checkoutCounts.get(site.path) ?? 0) + 1);
      if (checkoutCounts.get(site.path) > 1) {
        violations.push(violation(step.file, step.number, `\`${site.path}\` is checked out more than once; each specification path has exactly one pinned checkout`));
      }
      // The checkout must name the owner-relative form, so the owner the repository
      // leaves behind, or the one it moves to, cannot be reintroduced as a literal.
      const expectedRepository = siteRepositorySlug(site);
      if (repository !== expectedRepository) {
        violations.push(violation(step.file, step.number, `checkout fetches \`${repository}\`, which is not \`${expectedRepository}\``));
      }
      if (step.file !== site.workflow || step.job !== site.job) {
        violations.push(violation(step.file, step.number, `the \`${site.path}\` checkout belongs to ${site.workflow}:${site.job}, not to \`${step.file}:${step.job}\``));
      }
      const expectedRevision = specificationRevisions[site.path];
      if (expectedRevision === undefined) {
        violations.push(violation(step.file, step.number, `no expected gitlink was supplied for \`${site.path}\`; its specification checkout cannot be verified against the index`));
      } else {
        const ref = step.with?.get('ref') ?? '';
        if (!fullCommitPattern.test(ref)) {
          violations.push(violation(step.file, step.number, `specification checkout must pin its revision by full commit, found \`ref: ${ref || 'nothing'}\``));
        } else if (ref !== expectedRevision) {
          violations.push(violation(step.file, step.number, `specification checkout pins \`${ref}\`, but the \`${site.path}\` submodule is checked out at \`${expectedRevision}\``));
        }
      }
      const token = step.with?.get('token') ?? '';
      const tokenStepId = /^\$\{\{\s*steps\.([A-Za-z0-9_-]+)\.outputs\.token\s*\}\}$/.exec(token)?.[1];
      if (tokenStepId === undefined) {
        violations.push(violation(step.file, step.number, `specification checkout must use a generated App token output, found \`${token || 'nothing'}\``));
      } else if (!tokenSteps.some((candidate) => candidate.id === tokenStepId && candidate.file === site.workflow && candidate.job === site.job)) {
        violations.push(violation(step.file, step.number, `specification checkout reads \`${token}\`, but no App-token step declares that id`));
      } else if (tokenStepId !== site.step) {
        violations.push(violation(step.file, step.number, `the \`${site.path}\` checkout must read \`steps.${site.step}.outputs.token\`, found \`${token}\``));
      }
      if (step.with?.get('persist-credentials') !== 'false') {
        violations.push(violation(step.file, step.number, `specification checkout must set \`persist-credentials: false\`, found \`${step.with?.get('persist-credentials') ?? 'nothing'}\``));
      }
      // The specification repository has no nested submodules of its own, and a
      // recursive fetch would ask the token for more than the allowlist names.
      const specificationSubmodules = step.with?.get('submodules');
      if (specificationSubmodules !== undefined && specificationSubmodules !== 'false') {
        violations.push(violation(step.file, step.number, `specification checkout must not fetch submodules; found \`submodules: ${specificationSubmodules}\``));
      }
      for (const value of step.with?.values() ?? []) {
        for (const name of secretReferences(value)) {
          violations.push(violation(step.file, step.number, `specification checkout reads \`secrets.${name}\` directly; it must use the generated App token output`));
        }
      }
      continue;
    }

    for (const value of step.with?.values() ?? []) {
      for (const name of secretReferences(value)) {
        if (name === sourceCiCredentialBoundary.secret) {
          violations.push(violation(step.file, step.number, `step reads \`secrets.${name}\`; only the three token sites (${siteLabels}) and the specification checkouts carry that credential`));
        } else {
          violations.push(violation(step.file, step.number, `step reads \`secrets.${name}\`, which is outside the credential boundary`));
        }
      }
    }
  }

  // Every token site and every specification checkout must be present. A site that
  // disappears fails here rather than silently reducing the credential surface.
  for (const site of sourceCiCredentialBoundary.tokenSites) {
    const siteKey = tokenSiteKey(site);
    if ((seenSites.get(siteKey) ?? 0) === 0) {
      violations.push(violation(site.workflow, 1, `no App-token step was found at \`${siteKey}\`; the ${site.workflow} token site is unverified`));
    }
  }
  for (const site of sourceCiCredentialBoundary.specificationSites) {
    if ((checkoutCounts.get(site.path) ?? 0) === 0) {
      violations.push(violation(site.workflow, 1, `no specification checkout was found for \`${site.path}\`; ${site.workflow}:${site.job} must check \`${site.repository}\` out at the exact gitlink with its own App token`));
    }
  }

  // The allowlist must name exactly what the specification checkouts fetch:
  // both contract submodules, each at the durable owner, and nothing else.
  for (const site of sourceCiCredentialBoundary.specificationSites) {
    const declared = submoduleRepositories.get(site.path);
    const expected = `${sourceCiCredentialBoundary.submoduleOwner}/${site.repository}`;
    if (declared === undefined) {
      violations.push(violation('.gitmodules', 1, `\`.gitmodules\` declares no \`${site.path}\` submodule; the allowlist would name a repository this checkout does not read`));
    } else if (declared !== expected) {
      violations.push(violation('.gitmodules', 1, `\`${site.path}\` points at \`${declared}\`; it must point at \`${expected}\``));
    }
  }
  for (const [path, repository] of submoduleRepositories) {
    if (specificationByPath.has(path)) continue;
    violations.push(violation('.gitmodules', 1, `submodule \`${path}\` points at \`${repository}\`, which no checkout in the boundary fetches`));
  }

  return violations;
}
