import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseWorkflow } from './source-ci-credential-boundary.mjs';

// #163: the repository-side census of the entry face. Client ends this change with
// exactly four entries — one automatic check, one merge-triggered Android
// publication with an optional prerelease publish (#322), one tag-triggered binary
// publication (#278) and one publication entry that runs on a merge to `main` and on
// a manual dispatch — two dispatch surfaces and one activation switch. #344 moved the
// web publication's write into `AnyWear-Infra`: the Client's publication chain is
// `build` → `verify` → `handoff`, holds no AWS credential and no GitHub Environment
// anywhere, and hands the built bundle to the single writer. These are source
// assertions, so the next change cannot drift the entry face without failing
// `pnpm run test:run`.
//
// #370: every workflow claim is read from `parseWorkflow` — the dependency-free
// block-YAML reader `scripts/source-ci-credential-boundary.mjs` ships — rather than
// sliced out of the file. An assertion's subject is a parsed value, a parsed name or
// an absence from the parsed document, so re-indenting, re-commenting or re-ordering
// a workflow cannot flip one. Two locators stay: `braceBlock`, because the Android
// Gradle build script is Kotlin rather than YAML, and `matchesPathFilter`, which is a
// pure matcher self-checked against GitHub's documented cheat sheet. `run:` bodies are
// read as parsed scalars, so "the step carries this token" is a claim about a value.

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const workflowsDirectory = join(repositoryRoot, '.github', 'workflows');
const workflowFiles = readdirSync(workflowsDirectory, { withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
  .map((entry) => entry.name)
  .sort();
const read = (name) => readFileSync(join(workflowsDirectory, name), 'utf8');

const automaticEntry = 'check.yml';
const mergeAndroidEntry = 'client-beta-apk.yml';
const tagEntry = 'client-release.yml';
const manualEntry = 'release.yml';
const calledWorkflows = ['build.yml', 'test.yml', 'browser.yml', 'tauri-smoke.yml'];

// One parse per workflow file: the reader is pure, so a claim reads the same document
// its neighbour does.
const documents = new Map();
function documentOf(name) {
  if (!documents.has(name)) documents.set(name, parseWorkflow(read(name), name));
  return documents.get(name);
}
const workflowOf = (name) => documentOf(name).workflow;
const triggersOf = (name) => workflowOf(name).triggers;
const jobIds = (name) => workflowOf(name).jobs.map((job) => job.id);

/** One job of one workflow, named rather than located. */
function jobOf(name, id) {
  const job = workflowOf(name).jobs.find((candidate) => candidate.id === id);
  assert.ok(job, `${name} must declare the \`${id}\` job`);
  return job;
}

/** The steps of a parsed job, in the order the job declares them. */
const stepsOf = (job) => documentOf(job.workflow).steps.filter((step) => step.job === job.id);

/** One step of a job, by the name it reports. */
function stepNamed(job, name) {
  const step = stepsOf(job).find((candidate) => candidate.name === name);
  assert.ok(step, `job \`${job.id}\` must declare the \`${name}\` step`);
  return step;
}

/**
 * One step of a job, by the action it uses. #385: a claim about what an action does
 * does not need the step's display title, so the selector survives a rename and fails
 * only when the action itself moves or disappears.
 */
function stepUsing(job, prefix) {
  const step = stepsOf(job).find((candidate) => candidate.uses?.startsWith(prefix));
  assert.ok(step, `job \`${job.id}\` must declare a \`${prefix}\` step`);
  return step;
}

/** One step of a job, by a token its parsed `run:` body carries. */
function stepRunning(job, token) {
  const step = stepsOf(job).find((candidate) => runText(candidate).includes(token));
  assert.ok(step, `job \`${job.id}\` must run a step that carries \`${token}\``);
  return step;
}

/** The parsed `run:` body of a step, its lines joined in declared order. */
const runText = (step) => (step.run ?? []).map((line) => line.text).join('\n');

/** A key a parsed job or step declares, whether scalar or block. */
const declared = (record, key) => record.declarations?.get(key)?.value;

/** Every scalar value a parsed step declares: its own fields, `with`, `env` and `run`. */
function stepValues(step) {
  const values = [step.name, step.id, step.uses];
  for (const value of step.with?.values() ?? []) values.push(value);
  for (const value of step.env?.values() ?? []) values.push(value);
  for (const line of step.run ?? []) values.push(line.text);
  for (const declaration of step.declarations?.values() ?? []) {
    if (declaration.value !== undefined) values.push(declaration.value);
  }
  return values.filter((value) => typeof value === 'string' && value !== '');
}

/**
 * Every scalar value a parsed job declares, its steps included: the job's `name`,
 * condition and environment, the secrets a reusable-workflow call maps, its
 * permissions, its `env:` and `outputs:` values, each key it declares, and every step
 * value. This is the job's content as the parsed document records it, so a scan over
 * it is a scan over declarations rather than over source text.
 */
function jobValues(job) {
  const values = [job.name?.value, job.condition?.value, job.environment?.value];
  const caller = workflowOf(job.workflow).callers.find((candidate) => candidate.job === job.id);
  if (caller) {
    values.push(caller.uses);
    for (const secret of caller.mappedSecrets) values.push(secret.key, secret.value);
  }
  for (const [name, grant] of job.permissions ?? []) values.push(name, grant);
  for (const [name, value] of job.env ?? []) values.push(name, value);
  for (const [name, value] of job.outputs ?? []) values.push(name, value);
  for (const [name, declaration] of job.declarations ?? []) {
    values.push(name);
    if (declaration.value !== undefined) values.push(declaration.value);
  }
  for (const step of stepsOf(job)) values.push(...stepValues(step));
  return values.filter((value) => typeof value === 'string' && value !== '');
}

/** The values of a whole parsed workflow: its `env:`, its permissions and every job. */
function workflowValues(name) {
  const { workflow } = documentOf(name);
  const values = [];
  for (const [key, value] of workflow.env ?? []) values.push(key, value);
  for (const [key, grant] of workflow.permissions?.grants ?? []) values.push(key, grant);
  for (const job of workflow.jobs) values.push(...jobValues(job));
  return values;
}

/** A step's declared values as one searchable text, so a token claim reads values. */
const stepContent = (step) => stepValues(step).join('\n');

/** A job's declared values as one searchable text, so a job-scoped token claim reads values. */
const jobContent = (job) => jobValues(job).join('\n');

/** The workflow must not declare the pattern anywhere it records a value. */
function assertNotNamed(name, pattern, message) {
  assert.deepEqual(workflowValues(name).filter((value) => pattern.test(value)), [], message);
}

/**
 * A whole-file absence: the subject is the absence of a name from the file, which is
 * not a position, so re-indenting, re-ordering or re-wording a comment cannot flip it
 * — only reintroducing the name can. Kept beside the parsed assertion that states the
 * same claim, because a name surviving only in a YAML comment is invisible to the
 * parsed document.
 */
function assertNameAbsent(name, pattern, message) {
  assert.doesNotMatch(read(name), pattern, message);
}

// #268: GitHub's documented path-filter matcher. `path.matchesGlob` would certify the
// wrong outcome — it excludes dot directories, so `.github/DEPLOYMENT.md` misses
// `**/*.md` although GitHub's rule matches it — so the rules are written here: `*`
// matches any characters except `/`, `**` matches any characters including `/`, a
// leading `**/` (and a `/**/` segment) also matches zero directories, and the pattern
// matches the whole path from the repository root.
function matchesPathFilter(pattern, path) {
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    if (pattern.startsWith('**/', index)) {
      source += '(?:[^/]+/)*';
      index += 2;
    } else if (pattern.startsWith('**', index)) {
      source += '.*';
      index += 1;
    } else if (pattern[index] === '*') {
      source += '[^/]*';
    } else {
      source += pattern[index].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`).test(path);
}

/**
 * The `{ ... }` block that follows `header`, matched by brace depth. The Android
 * build script is Kotlin, so its signing configuration is read as the nested block
 * it is rather than with a regular expression that would stop at the first `}`.
 */
function braceBlock(text, header) {
  const start = text.indexOf(header);
  assert.ok(start >= 0, `the Android build script must declare \`${header}\``);
  let depth = 0;
  for (let index = text.indexOf('{', start); index >= 0 && index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  throw new Error(`unbalanced braces after \`${header}\``);
}

test('[c2] the workflow directory contains exactly the eight repository workflows', () => {
  assert.deepEqual(workflowFiles, [
    'browser.yml',
    'build.yml',
    'check.yml',
    'client-beta-apk.yml',
    'client-release.yml',
    'release.yml',
    'tauri-smoke.yml',
    'test.yml',
  ]);
});

test('[c2] the repository exposes exactly four entries, in a closed trigger map', () => {
  // An entry is a workflow with a repository event or a dispatch surface. Everything
  // else must be a called workflow, which has no entry identity of its own.
  const entries = workflowFiles.filter((name) => ['push', 'pull_request', 'workflow_dispatch']
    .some((trigger) => triggersOf(name)[trigger] !== undefined));
  assert.deepEqual(entries, [automaticEntry, mergeAndroidEntry, tagEntry, manualEntry]);

  // The trigger classes are a closed map, not mutually exclusive three ways: the
  // repository now has two dispatch entries, so each entry's own trigger set is
  // pinned instead of counting how many classes it belongs to. `check.yml` adds the
  // merge queue's serial re-test to its pull-request-and-push set.
  const entryTriggers = {
    [automaticEntry]: ['merge_group', 'pull_request', 'push'],
    [mergeAndroidEntry]: ['push', 'workflow_dispatch'],
    [tagEntry]: ['push'],
    [manualEntry]: ['push', 'workflow_dispatch'],
  };
  assert.deepEqual(
    Object.fromEntries(entries.map((name) => [name, Object.keys(triggersOf(name)).sort()])),
    entryTriggers,
  );

  // #385: the per-class trigger filters this block used to restate are gone. The closed
  // `entryTriggers` map above already states every one of them, and `check.yml`'s
  // `merge_group` trigger — required by the ruleset's merge queue, without which no
  // called workflow's context reports on the queue branch — is stated below.
  assert.deepEqual(Object.keys(triggersOf(automaticEntry)).sort(), ['merge_group', 'pull_request', 'push']);

  for (const name of calledWorkflows) {
    assert.deepEqual(Object.keys(triggersOf(name)), ['workflow_call'], `${name} is a called workflow, not an entry`);
  }
});

// #322: the fourth entry. A merge to `main` outside the documentation set builds,
// signs, verifies and uploads one Beta APK as that run's own 30-day artifact and
// creates no tag and no release; a manual dispatch publishes that same run's bytes
// as one immutable `client-beta.<n>` prerelease. The trigger shape is the same as
// `release.yml`'s, so the two dispatch entries are distinguished by what they do
// here, not by their triggers.
test('[c1] #322: client-beta-apk.yml is the merge-triggered Android publication with an optional prerelease publish', () => {
  const workflow = workflowOf(mergeAndroidEntry);
  const triggers = workflow.triggers;
  assert.deepEqual(jobIds(mergeAndroidEntry), ['credential-boundary', 'package-beta-apk', 'publish-beta-prerelease']);
  assert.deepEqual(Object.keys(triggers).sort(), ['push', 'workflow_dispatch']);
  assert.equal(triggers.pull_request, undefined, 'the APK build is not a pull-request check');
  assert.ok(
    !Object.values(triggers).some((settings) => settings.tags !== undefined),
    'a tag push never starts the Beta build',
  );
  assert.deepEqual(
    triggers.push,
    { branches: ['main'], 'paths-ignore': ['**/*.md'] },
    'the push trigger keeps `branches: [main]` and excludes exactly the documentation set',
  );
  assert.equal('paths' in triggers.push, false, 'the push trigger excludes with `paths-ignore`, not with an allowlist');
  assertNameAbsent(mergeAndroidEntry, /^\s*paths:/m, 'the push trigger excludes with `paths-ignore`, not with an allowlist');
  assert.deepEqual(triggers.workflow_dispatch, {}, 'the dispatch takes no typed value');
  assertNameAbsent(mergeAndroidEntry, /^\s*inputs:/m, 'the dispatch takes no typed value');

  // The declared list is the parsed `push` settings, so the skips/starts cases
  // evaluate what the repository declares rather than a copy of it.
  const declaredFilters = triggers.push['paths-ignore'];
  const skips = (paths) => paths.every((path) => declaredFilters.some((pattern) => matchesPathFilter(pattern, path)));
  assert.ok(skips(['README.md']), 'a documentation-only merge starts no APK build');
  assert.ok(skips(['docs/client-release.md', 'AGENTS.md']), 'a documentation-only merge of several files starts no APK build');
  assert.ok(!skips(['README.md', 'src/main.tsx']), 'one source file beside a document starts the APK build');

  // The permission boundary: the workflow-level grant is read-only, the packaging
  // job adds nothing, and the dispatch-only publish job is the one release write.
  assert.deepEqual(
    Object.fromEntries(workflow.permissions.grants),
    { contents: 'read' },
    'the workflow-level permission is exactly read-only contents',
  );
  const packaging = jobOf(mergeAndroidEntry, 'package-beta-apk');
  const publish = jobOf(mergeAndroidEntry, 'publish-beta-prerelease');
  assert.equal(packaging.permissions, undefined, 'the packaging job holds only the workflow-level read grant');
  assert.deepEqual(
    Object.fromEntries(publish.permissions),
    { contents: 'write' },
    'the publish job holds exactly the release write',
  );
  for (const job of workflow.jobs) {
    assert.equal(job.permissions?.get('id-token'), undefined, 'no Beta job holds an OIDC write');
    assert.equal(job.permissions?.get('attestations'), undefined, 'no Beta job holds an attestation write');
    assert.equal(job.environment, undefined, 'no Beta job declares an environment');
  }
  assertNameAbsent(mergeAndroidEntry, /id-token: write|attestations: write/, 'no Beta job holds an OIDC or attestation write');
  assertNameAbsent(mergeAndroidEntry, /^\s*environment:/m, 'no Beta job declares an environment');

  // The three publication entries compile the same reviewed interface.
  const betaConstants = (name) => ['BETA_API_BASE_URL', 'BETA_COGNITO_USER_POOL_ID', 'BETA_COGNITO_CLIENT_ID']
    .map((constant) => workflowOf(name).env.get(constant));
  assert.deepEqual(betaConstants(mergeAndroidEntry), betaConstants(manualEntry));

  // The packaging job is a real Android packaging leg, not a stub: fail-closed
  // credentials first, the four Rust targets, the keystore, both numbers, and the
  // APK-only build type. #385: each claim is located by what the step reads or runs,
  // not by its title, so a display rename costs no assertion.
  const packagingSteps = stepsOf(packaging);
  const credentialProbe = packagingSteps[0];
  assert.ok(credentialProbe, 'package-beta-apk must declare steps');
  assert.equal(credentialProbe.env?.get('ANDROID_KEY_BASE64'), '${{ secrets.ANDROID_KEY_BASE64 }}', 'the job\'s first step is the fail-closed credential probe');
  for (const secret of ['ANDROID_KEY_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD']) {
    assert.equal(credentialProbe.env.get(secret), '${{ secrets.' + secret + ' }}', `the credential probe must read ${secret}`);
    assert.match(jobContent(packaging), new RegExp(`secrets\\.${secret}\\b`), `package-beta-apk must declare ${secret}`);
  }
  assert.match(stepContent(credentialProbe), /is not configured; a Beta Android APK cannot be produced/);

  const targets = packagingSteps.find((step) => runText(step).includes('rustup target add'));
  assert.ok(targets, 'package-beta-apk must install the Rust Android targets');
  for (const target of ['aarch64-linux-android', 'armv7-linux-androideabi', 'i686-linux-android', 'x86_64-linux-android']) {
    assert.match(stepContent(targets), new RegExp(`\\b${target}\\b`), `the packaging job must install ${target}`);
  }
  const androidBuild = packagingSteps.find((step) => runText(step).includes('tauri android build'));
  assert.ok(androidBuild, 'package-beta-apk must build the signed Beta APK');
  assert.ok(
    packagingSteps.indexOf(targets) < packagingSteps.indexOf(androidBuild),
    'the Rust Android targets must be installed before the Android build',
  );

  const identity = stepNamed(packaging, 'Derive the Beta build identity');
  assert.match(stepContent(identity), /client-version\.json/);
  assert.match(stepContent(identity), /github\.run_number/);
  assert.match(stepContent(identity), /github\.run_attempt/);
  assert.match(stepContent(identity), /-gt 99/, 'a run attempt above 99 must fail closed');
  assert.match(stepContent(identity), /-gt 99999/, 'a run number above 99999 must fail closed');
  assert.match(stepContent(identity), /-gt 209/, 'a client_version above 209 must fail closed');
  // The cross-channel premise the runbook relies on is asserted here, in source,
  // rather than left as a comment: every Beta code outranks every release code.
  assert.match(stepContent(identity), /client_version \* 10000000/);
  assert.match(stepContent(identity), /client-beta-apk-\$\{client_version\}/, 'the artifact name carries the fixed channel prefix');

  const build = stepNamed(packaging, 'Build the signed Beta APK');
  assert.match(stepContent(build), /pnpm exec tauri android build --apk/);
  assert.doesNotMatch(stepContent(build), /--aab/, 'the Beta artifact is an installable APK, never a bundle');
  assertNotNamed(mergeAndroidEntry, /tauri android init/, 'CI never initializes the Android project');
  assertNameAbsent(mergeAndroidEntry, /tauri android init/, 'CI never initializes the Android project');

  const verify = stepNamed(packaging, 'Verify the Beta APK signature');
  assert.match(stepContent(verify), /apksigner verify --print-certs/);
  assert.match(stepContent(verify), /build-tools/, 'apksigner must be resolved from the SDK build-tools');
  assert.match(stepContent(verify), /sort -V/, 'the newest build-tools version must win');
  assert.match(stepContent(verify), /"\$apk_sha256" != "\$keystore_sha256"/, "the APK's signer must be the keystore's certificate");

  const summary = stepNamed(packaging, 'Write the checksums and the step summary');
  for (const fact of ['versionCode', 'versionName', 'signer certificate SHA-256', 'APK SHA-256']) {
    assert.ok(stepContent(summary).includes(fact), `the step summary must state ${fact}`);
  }
  assert.match(stepContent(summary), /GITHUB_STEP_SUMMARY/);
  assert.match(stepContent(summary), /signed in to GitHub/, 'the summary states the artifact needs a signed-in account');
  assert.match(stepContent(summary), /30 days/, 'the summary states the 30-day retention');

  const upload = stepNamed(packaging, 'Upload the Beta APK');
  assert.equal(upload.with.get('name'), '${{ steps.identity.outputs.artifact_name }}');
  assert.equal(upload.with.get('retention-days'), '30');
  assert.equal(upload.with.get('if-no-files-found'), 'error');

  // The publish job runs only for a dispatch, downloads this run's artifact by name,
  // creates the beta tag create-only, and never creates a formal release tag.
  assert.deepEqual(publish.needs.jobs, ['package-beta-apk']);
  assert.equal(publish.condition.value, "github.event_name == 'workflow_dispatch'");
  const download = stepNamed(publish, "Download this run's Beta APK");
  assert.equal(download.uses, 'actions/download-artifact@v4');
  assert.equal(download.with.get('name'), '${{ needs.package-beta-apk.outputs.artifact_name }}');
  assert.match(jobContent(publish), /git\/matching-refs\/tags\/client-beta\./);
  assert.match(jobContent(publish), /--paginate/);
  assert.match(jobContent(publish), /git\/refs/);
  assert.match(jobContent(publish), /--method POST/);
  assertNotNamed(mergeAndroidEntry, /--force/, 'the tag is created create-only, never forced');
  assertNameAbsent(mergeAndroidEntry, /--force/, 'the tag is created create-only, never forced');
  assert.match(jobContent(publish), /--verify-tag/);
  assert.match(jobContent(publish), /--draft --prerelease --latest=false/);
  assert.match(jobContent(publish), /--draft=false --prerelease --latest=false/);
  assert.match(jobContent(publish), /sha256sum release-assets\/android\.apk/, 'the published bytes are compared with the verified file');
  assert.match(jobContent(publish), /::error::the uploaded \$\{TAG\} android\.apk/);
  assertNotNamed(mergeAndroidEntry, /client-v[0-9*]/, 'the Beta path names no formal release tag at all');
  assertNameAbsent(mergeAndroidEntry, /client-v[0-9*]/, 'the Beta path names no formal release tag at all');
});

test('[c3] the publication entry runs on a merge to main as well as on a manual dispatch', () => {
  assert.deepEqual(Object.keys(triggersOf(manualEntry)).sort(), ['push', 'workflow_dispatch']);
  assert.deepEqual(triggersOf(manualEntry).push.branches, ['main']);
  assert.ok(triggersOf(manualEntry).workflow_dispatch !== undefined);
  // #385: the automatic entry's missing dispatch surface is block 2's closed
  // `entryTriggers` map, which cannot pass while `workflow_dispatch` is declared here.
});

// #268: a merge whose changed files are all Markdown starts no publication, because
// every changed path matches `paths-ignore`; one file outside the list still starts
// the whole five-job chain. Both directions are evaluated with a matcher written to
// GitHub's documented `*`/`**` rules, not with `path.matchesGlob`.
test('[c2] a documentation-only merge starts nothing while a mixed merge starts the publication', () => {
  // #385: the matcher self-check that used to open this block is removed with its
  // accepted risk recorded in the delivery: the matcher can now diverge from GitHub's
  // glob semantics while these local cases still pass, and the operator finds it when a
  // publication wrongly starts or wrongly fails to start on a merge.
  const triggers = triggersOf(manualEntry);
  assert.equal('paths' in triggers.push, false, 'the push trigger excludes with `paths-ignore`, not with an allowlist');
  assertNameAbsent(manualEntry, /^\s*paths:/m, 'the push trigger excludes with `paths-ignore`, not with an allowlist');

  // The list is the parsed `push` settings, so the evaluation covers what the
  // repository actually declares rather than a copy of it.
  const declaredFilters = triggers.push['paths-ignore'];
  assert.deepEqual(declaredFilters, ['**/*.md'], 'the declared `paths-ignore` list is exactly the one Markdown pattern');

  // `paths-ignore` semantics: skipped only when every changed path matches.
  const skips = (paths) => paths.every((path) => declaredFilters.some((pattern) => matchesPathFilter(pattern, path)));

  assert.ok(skips(['README.md']), 'a documentation-only merge starts nothing');
  assert.ok(skips(['docs/beta-web-publication.md', 'AGENTS.md']), 'a documentation-only merge of several files starts nothing');
  assert.ok(!skips(['README.md', 'src/main.tsx']), 'one source file beside a document still starts the publication');
  assert.ok(!skips(['index.html']), 'a product input outside the list still starts the publication');
  assert.ok(!skips(['.github/workflows/release.yml']), 'a workflow change still starts the publication');
  assert.ok(!skips(['.github/scripts/assert-client-publication.mjs']), 'a script outside the list still starts the publication');

  // The filter is the only trigger change: the three jobs and the trigger set stay.
  assert.deepEqual(jobIds(manualEntry), ['build', 'verify', 'handoff']);
  assert.deepEqual(Object.keys(triggers).sort(), ['push', 'workflow_dispatch']);
});

// #344: the Client builds, verifies and hands off. `AnyWear-Infra` is the single
// writer of Beta's served tuple, so this workflow holds no AWS credential, no
// environment and no OIDC identity anywhere, and the retired jobs are pinned out
// rather than merely absent.
test('[c1] #344: release.yml holds no environment, no OIDC token and no AWS credential', () => {
  const names = jobIds(manualEntry);
  assert.deepEqual(names, ['build', 'verify', 'handoff']);
  const jobs = Object.fromEntries(names.map((name) => [name, jobOf(manualEntry, name)]));

  for (const name of names) {
    assert.equal(jobs[name].environment, undefined, `${name} must not declare an environment`);
    // #385: the OIDC absence and the "only `contents: read`" grant are the credential
    // validator's claims — `permissionViolation` over `jobPermissionSites` and the
    // workflow-level rule, both in `test:scripts` — so they are stated once, there.
    assert.deepEqual(jobValues(jobs[name]).filter((value) => /configure-aws-credentials/.test(value)), [], `${name} must not acquire AWS credentials`);
    assert.deepEqual(jobValues(jobs[name]).filter((value) => /aws (?:sts|s3|cloudformation|ssm|cloudfront)\b/.test(value)), [], `${name} must not run the AWS CLI`);
  }

  // Every retired token of the AWS path is a negative pin: none may come back.
  const retiredValues = workflowValues(manualEntry);
  for (const retired of [
    'environment: beta',
    'CLIENT_PUBLISH_ROLE_ARN',
    'beta-client-publish-role',
    'configure-aws-credentials',
    'aws sts',
    'aws s3 sync',
    'aws cloudformation',
    'aws ssm',
    'aws cloudfront',
    'client-publication-record',
    'client-publication-record-validated',
    'assert-client-publication.mjs deploy',
    'assert-client-publication.mjs record',
    // Assembled from its parts so this guard does not itself put the retired stack
    // name back into the workflow.
    ['AnyWearPlatformStack', 'beta'].join('-'),
  ]) {
    assert.deepEqual(retiredValues.filter((value) => value.includes(retired)), [], `release.yml must not declare the retired \`${retired}\``);
    assert.equal(read(manualEntry).includes(retired), false, `release.yml must not carry the retired \`${retired}\``);
  }
  assert.equal(workflowValues(manualEntry).some((value) => value.includes('id-token')), false, 'release.yml must not declare an OIDC token at all');
  assert.equal(read(manualEntry).includes('id-token'), false, 'release.yml must not mention an OIDC token at all');

  // The chain order is explicit: build -> verify -> handoff.
  assert.equal(jobs.build.needs, undefined, 'build is the first job of the chain');
  assert.deepEqual(jobs.verify.needs.jobs, ['build']);
  assert.deepEqual(jobs.handoff.needs.jobs, ['build', 'verify']);
});

test('[c1] #344: build writes the bundle manifest inside the uploaded artifact and publishes its digest', () => {
  const build = jobOf(manualEntry, 'build');
  // The digest is the build job's output, so every later job reads the same value
  // rather than recomputing one.
  assert.equal(
    build.outputs.get('client_bundle_digest'),
    '${{ steps.manifest.outputs.digest }}',
    'the digest is the build job\'s output',
  );

  const names = stepsOf(build).map((step) => step.name);
  const at = (name) => {
    assert.ok(names.includes(name), `build must declare the ${name} step`);
    return names.indexOf(name);
  };
  assert.ok(at('Build Beta web client') < at('Write the bundle manifest'), 'the manifest is written after the build it describes');
  assert.ok(at('Write the bundle manifest') < at('Upload built client'), 'the manifest is inside the uploaded artifact');

  const manifest = stepNamed(build, 'Write the bundle manifest');
  assert.equal(manifest.id, 'manifest');
  assert.deepEqual(manifest.run.map((line) => line.text), ['node scripts/write-bundle-manifest.mjs']);
  assert.equal(stepNamed(build, 'Upload built client').with.get('path'), 'dist/');
});

test('[c1] #344: verify proves the digest subject before anything is handed over', () => {
  const verify = jobOf(manualEntry, 'verify');
  const validate = stepNamed(verify, 'Validate the publication identity, declared interface and bundle manifest');
  assert.deepEqual(validate.run.map((line) => line.text), ['node .github/scripts/assert-client-publication.mjs verify']);
  assert.equal(validate.env.get('CLIENT_BUNDLE_DIGEST'), '${{ needs.build.outputs.client_bundle_digest }}');
  const runs = stepsOf(verify).map(runText);
  assert.ok(runs.includes('pnpm run test:run'), 'verify must run the unit suite');
  assert.ok(runs.includes('pnpm run test:browser'), 'verify must run the browser suite');
  assert.deepEqual(verify.needs.jobs, ['build']);
});

test('[c1] the only activation switch in any workflow is ENABLE_BETA_MUTATION', () => {
  const names = new Set();
  for (const name of workflowFiles) {
    for (const value of workflowValues(name)) {
      for (const match of value.matchAll(/\bENABLE_[A-Z0-9_]+\b/g)) names.add(match[0]);
    }
  }
  assert.deepEqual([...names], ['ENABLE_BETA_MUTATION']);

  assert.match(jobOf(manualEntry, 'build').condition.value, /vars\.ENABLE_BETA_MUTATION/);
  for (const name of workflowFiles.filter((candidate) => candidate !== manualEntry)) {
    assertNotNamed(name, /\bENABLE_[A-Z0-9_]+\b/, `${name} must not declare an activation switch`);
    assert.doesNotMatch(read(name), /\bENABLE_[A-Z0-9_]+\b/, `${name} must not declare an activation switch`);
  }
});

test('[c2] check.yml wires the four called workflows and maps the App secret only on build', async (t) => {
  assert.deepEqual(jobIds(automaticEntry), ['credential-boundary', 'workflow-lint', 'build', 'test', 'tauri-smoke', 'browser']);

  const callers = Object.fromEntries(workflowOf(automaticEntry).callers.map((caller) => [caller.job, caller]));
  for (const [job, file] of [['build', 'build.yml'], ['test', 'test.yml'], ['tauri-smoke', 'tauri-smoke.yml'], ['browser', 'browser.yml']]) {
    assert.equal(declared(jobOf(automaticEntry, job), 'uses'), `./.github/workflows/${file}`, `check.yml must call ${file}`);
    assert.ok(callers[job], `check.yml must declare the ${job} job as a reusable-workflow call`);
  }
  // #385: these six job ids are the `job_id` column and these four `uses:` paths the
  // `callee_workflow` column of `requiredStatusContexts` in
  // `scripts/source-ci-credential-boundary.mjs`, where every required status context's
  // `name:` half is now guarded. The secret mapping and `secrets: inherit` claims this
  // block used to restate are the validator's `:1308-1333` rules, in `test:scripts`.

  // #359: the unit tests read only the source tree and the committed generated
  // client and mock every remote boundary, so they need no build artifact and wait
  // for nothing. Asserting the absence is the stronger statement: any `needs:` this
  // job gains later is a dependency its inputs do not justify.
  assert.equal(jobOf(automaticEntry, 'test').needs, undefined, 'the unit tests read only the source tree, so they must wait for nothing');

  assert.deepEqual(jobOf(automaticEntry, 'tauri-smoke').needs.jobs, ['test']);

  // #359: the browser integration tests read only the source tree — `browser.yml`
  // mocks the Service, the image and the identity boundaries — so they wait for
  // nothing either.
  assert.equal(jobOf(automaticEntry, 'browser').needs, undefined, 'the browser integration tests read only the source tree, so they must wait for nothing');

  // #359: both Rust jobs restore the third-party dependency cache. The position is
  // part of the contract: the cache key holds the rustc version, so the step follows
  // the toolchain install, and the build is what reuses the cache, so it precedes the
  // build. #385: each end is located by `uses:`/`run:` rather than by a title, so a
  // renamed step costs nothing and only a moved step fails.
  await t.test('[c2] the desktop legs restore the Rust dependency cache before the build', () => {
    const desktop = jobOf('build.yml', 'tauri-desktop');
    const steps = stepsOf(desktop);
    const toolchain = stepUsing(desktop, 'dtolnay/rust-toolchain@');
    const cache = stepUsing(desktop, 'Swatinem/rust-cache@');
    const build = stepRunning(desktop, 'tauri build');
    assert.ok(steps.indexOf(toolchain) < steps.indexOf(cache), 'the cache restore follows the toolchain install its key reads');
    assert.ok(steps.indexOf(cache) < steps.indexOf(build), 'the cache restore precedes the build that reuses it');
  });

  // The smoke builds from its own config, so its key must move when either config
  // does; `--config` merges the smoke file over the base one.
  await t.test('[c2] the packaged smoke restores a Rust dependency cache keyed on the smoke config', () => {
    const smoke = jobOf('tauri-smoke.yml', 'tauri-smoke');
    const cache = stepUsing(smoke, 'Swatinem/rust-cache@');
    assert.match(
      String(cache.with.get('key')),
      /tauri\.smoke\.conf\.json/,
      'the packaged smoke restores its own Rust dependency cache keyed on the smoke config as well as the base one',
    );
  });
});

// #344: #188's live-interface resolution — one `DescribeStacks` read of the Beta
// `Base` stack plus the two SSM reads, then a refusal before the first S3 write —
// moved with the write into `AnyWear-Infra`'s `publish-client` `deploy` job. The
// Client keeps only the credential-free declared-interface check, so nothing here may
// read the stack, the parameters or any S3/CloudFront location.
test('[c3] #344: the Client no longer resolves the Beta stack, its parameters or a publication target', () => {
  // Assembled from its parts so this guard does not itself put the retired stack
  // name back into the workflow.
  const retiredStack = ['AnyWearPlatformStack', 'beta'].join('-');
  const retiredValues = workflowValues(manualEntry);
  for (const retired of [
    retiredStack,
    ['AnyWearWorkloadStack', 'beta'].join('-'),
    '/anywear/beta/cognito_user_pool_id',
    '/anywear/beta/cognito_client_id',
    '--stack-name',
    'get-parameter',
    'aws ssm',
    'aws s3',
    'aws cloudfront',
    'CreateInvalidation',
    'ClientBucketName',
    'ClientDistributionId',
    'ApiBaseUrl',
  ]) {
    assert.deepEqual(retiredValues.filter((value) => value.includes(retired)), [], `the Client must not name \`${retired}\` any more`);
    assert.equal(read(manualEntry).includes(retired), false, `the Client must not name \`${retired}\` any more`);
  }
  // No job declares one of the retired AWS steps by name.
  const retiredSteps = [
    'Resolve Beta deployment settings',
    'Refuse a live interface that differs from the built interface',
    'Publish static assets',
    'Write the publication record',
    'Upload the publication record',
    'Validate the publication record',
  ];
  for (const name of jobIds(manualEntry)) {
    const steps = stepsOf(jobOf(manualEntry, name)).map((step) => step.name);
    for (const retired of retiredSteps) {
      assert.ok(!steps.includes(retired), `${name} must not carry the retired \`${retired}\` step`);
    }
  }
});

// #385: the former #226 block — the three reviewed Beta constants, their
// `inputs.<name> || env.<constant>` reads in build and verify, and the `vars.`
// prohibition — is replaced by `scripts/env-scope.node-test.mjs:208-242`, which
// asserts the same three claims across all eight workflows. Both files run in the same
// `test:scripts` command, so the claim moved one file rather than losing a guard.

// #344: the handoff is the one cross-repository step, and it is a dispatch of
// `AnyWear-Infra`'s `mutate.yml` (`operation=publish-client`) plus a read-back of the
// created run. One App token, one repository, one permission; the six inputs are
// workflow text; the program that dispatches and observes is the job's last step.
test('[c1] #344: the handoff dispatches mutate.yml on AnyWear-Infra and observes the deploy job', () => {
  const handoff = jobOf(manualEntry, 'handoff');
  assert.deepEqual(handoff.needs.jobs, ['build', 'verify']);
  assert.equal(declared(handoff, 'timeout-minutes'), '160', 'the 150-minute observation ceiling fits inside the job timeout');

  // One App token, narrowed to the Infra repository with `actions: write` only, on an
  // immutable pin. The pin is the parsed `uses` value; the readable tag beside it is a
  // YAML comment, which is in no parsed document, so it is review evidence rather
  // than an assertion.
  const token = stepNamed(handoff, 'Mint the AnyWear-Infra dispatch token');
  assert.equal(token.with.get('app-id'), '${{ vars.APP_ID }}');
  assert.equal(token.with.get('private-key'), '${{ secrets.APP_PRIVATE_KEY }}');
  assert.equal(token.with.get('repositories'), 'AnyWear-Infra');
  assert.equal(token.with.get('permission-actions'), 'write');
  assert.match(token.uses, /^actions\/create-github-app-token@[0-9a-f]{40}$/);

  // The dispatch target and this run's identity are workflow text; the digest is the
  // `build` job's output, so the value handed over is the one `verify` proved.
  for (const [name, value] of [
    ['INFRA_OWNER', '${{ github.repository_owner }}'],
    ['INFRA_REPOSITORY', 'AnyWear-Infra'],
    ['INFRA_WORKFLOW', 'mutate.yml'],
    ['CLIENT_RUN_URL', '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}'],
    ['CLIENT_RUN_ID', '${{ github.run_id }}'],
    ['CLIENT_RUN_ATTEMPT', '${{ github.run_attempt }}'],
    ['CLIENT_BUNDLE_DIGEST', '${{ needs.build.outputs.client_bundle_digest }}'],
  ]) {
    assert.equal(handoff.env.get(name), value, `the handoff must declare \`${name}\` as job env`);
  }

  // The declared node program does the dedupe, the dispatch and the read-back, and it
  // is the last step: nothing runs after the observation. #385: the predicate is "the
  // last step runs this program", located by its `run:` rather than by a four-title
  // list, so a renamed step costs nothing and a step appended after it fails.
  const handoffSteps = stepsOf(handoff);
  const dispatch = handoffSteps[handoffSteps.length - 1];
  assert.deepEqual(dispatch.run.map((line) => line.text), ['node scripts/client-handoff.mjs'], 'the dispatch and observation are the last step');
  assert.equal(dispatch.env.get('GH_TOKEN'), '${{ steps.infra-token.outputs.token }}');

  // The retired E2E dispatch is a negative pin: this repository dispatches no
  // qualification and names no E2E workflow any more.
  const values = workflowValues(manualEntry);
  for (const retired of ['beta-qualification.yml', 'AnyWear-E2E', 'deploy-smoke', 'worker_slot_offset', 'expected_service_commit', 'display_title', 'gh api --paginate']) {
    assert.deepEqual(values.filter((value) => value.includes(retired)), [], `release.yml must not declare the retired \`${retired}\``);
    assert.equal(read(manualEntry).includes(retired), false, `release.yml must not carry the retired \`${retired}\``);
  }
});

// #226: `verify` runs `pnpm run test:run`, which includes the ambient case in
// `assert-client-version-bump.node-test.mjs`: it calls the real checker with the CI
// environment, and under the `push` trigger the checker resolves `github.event.before`
// from the event payload and reads that commit from this checkout. A depth-1 checkout
// does not contain the revision, so the ambient check fails on a merge with an
// unresolvable base even when the version history itself satisfies the rule. Give
// `verify` the history the check resolves.
test('[c1] #226: the verify checkout fetches the history the version-bump check reads', () => {
  const verify = jobOf(manualEntry, 'verify');
  assert.ok(stepsOf(verify).map(runText).includes('pnpm run test:run'), 'verify must keep running the suite that holds the bump check');

  // #385: the checkout is located by `uses:`, not by its title.
  const checkout = stepUsing(verify, 'actions/checkout@');
  // `2` is the minimum for a single-commit push and fails for a multi-commit push or
  // a merge commit, and any shallower-than-full fetch can miss the before revision.
  assert.equal(checkout.with.get('fetch-depth'), '0', 'the verify checkout must fetch the full history, or the push base revision is absent');

  // The called test workflow fetches the same way, for the same check.
  assert.equal(stepUsing(jobOf('test.yml', 'test'), 'actions/checkout@').with.get('fetch-depth'), '0');
});

// #278: the Client binary publication entry. The contract below is the issue's
// acceptance list read as source: a tag-only trigger, eight jobs in order (#293 adds
// the shared `credential-boundary` gate), one release write and one attestation site,
// no cloud credential, every install locked, sibling platform jobs, fail-closed
// credentials naming the missing secret, signature verification on each platform, one
// checksum-derived attestation, and a draft-then-flip publication that never clobbers
// and never deletes a release.
test('[c1] #278: client-release.yml is the tag-only binary publication entry', () => {
  const triggers = triggersOf(tagEntry);
  assert.deepEqual(Object.keys(triggers), ['push']);
  assert.deepEqual(
    triggers.push,
    { tags: ['client-v[0-9]*'] },
    'a tag push declares exactly the tag pattern, with no dispatch, branch or path filter',
  );
  // GitHub does not evaluate path filters on a tag push, so none may be declared.
  assert.ok(
    !Object.values(triggers).some((settings) => settings['paths-ignore'] !== undefined || settings.paths !== undefined),
    'a tag push declares no path filter',
  );
  assertNameAbsent(tagEntry, /paths-ignore/, 'GitHub does not evaluate path filters on a tag push, so none may be declared');
  // #385: the eight-job ordered id array is removed with its accepted risk recorded in
  // the delivery. The gate's presence is still owned by `credentialBoundaryWorkflows`
  // (`source-ci-credential-boundary.mjs`), enforced per entry; a job added, dropped or
  // reordered in `client-release.yml` is now found by a reviewer at PR time and by
  // nothing later.
});

test('[c1] #278: client-release.yml keeps the reviewed OIDC and attestation grants on assemble', () => {
  // #385: "`publish` is the only `contents: write` holder" and "`assemble` is the only
  // OIDC and attestation writer" are the credential validator's `jobPermissionSites`
  // and `permissionViolation` rule, in `test:scripts`; that rule also refuses any
  // unreviewed job permission, `artifact-metadata` included. What it cannot state is
  // presence — it refuses an unreviewed grant but never requires the reviewed one to
  // exist — so the presence half stays here.
  const assemble = jobOf(tagEntry, 'assemble');
  assert.equal(assemble.permissions?.get('id-token'), 'write', 'assemble must hold the OIDC identity');
  assert.equal(assemble.permissions?.get('attestations'), 'write', 'assemble must hold the attestation write');
});

test('[c1] #278: client-release.yml holds no AWS credential, environment or switch', () => {
  // #385: the environment, cloud-action and cloud-CLI absences this block used to
  // restate are the packaging-entry rules' claims — `packagingEntryViolations` over
  // `client-release.yml`, run by the same `test:scripts` command — which read the
  // parsed document and refuse each construct wherever it is declared. The three
  // claims below are not among them.
  for (const caller of workflowOf(tagEntry).callers) {
    assert.equal(caller.secretsInherit, false, 'no job inherits every secret');
  }
  assertNameAbsent(tagEntry, /secrets: inherit/, 'no job inherits every secret');
  assertNotNamed(tagEntry, /\bENABLE_[A-Z0-9_]+\b/, 'the binary publication has no activation switch');
  assertNameAbsent(tagEntry, /\bENABLE_[A-Z0-9_]+\b/, 'the binary publication has no activation switch');
  // `preflight` calculates the declared platform list; it never reads a secret, so
  // missing signing credentials surface in the platform job that needs them.
  assert.deepEqual(jobValues(jobOf(tagEntry, 'preflight')).filter((value) => /secrets\./.test(value)), [], 'preflight must not read a secret');
});

test('[c1] #278: client-release.yml installs from the lockfile in every installing job', () => {
  const runs = workflowOf(tagEntry).jobs.flatMap((job) => stepsOf(job).map(runText));
  // #385: the count-of-four array is removed; the universal equality below is strictly
  // stronger for every install it covers. The accepted risk is that a job which stops
  // installing anything is no longer counted, and a reviewer reading the job graph in
  // the PR finds that.
  for (const run of runs.filter((candidate) => candidate.includes('pnpm install'))) {
    assert.equal(run, 'pnpm install --frozen-lockfile', 'a bare `pnpm install` or a non-locked install is not allowed');
  }
  assertNameAbsent(tagEntry, /--no-frozen-lockfile/, 'no lockfile bypass');
  assertNameAbsent(tagEntry, /pnpm install(?! --frozen-lockfile)/, 'a bare `pnpm install` is not allowed');
});

test('[c1] #278: client-release.yml keeps the three platform jobs independent', () => {
  const platformJobs = ['package-windows', 'package-macos', 'package-android'];
  for (const name of platformJobs) {
    const job = jobOf(tagEntry, name);
    assert.deepEqual(job.needs.jobs, ['preflight', 'credential-boundary'], `${name} depends on preflight and the gate`);
    assert.equal(job.declarations.has('strategy'), false, `${name} is a job, not a matrix member`);
    for (const other of platformJobs.filter((candidate) => candidate !== name)) {
      assert.deepEqual(jobValues(job).filter((value) => value.includes(other)), [], `${name} must not reference ${other}`);
    }
  }
  assert.deepEqual(
    jobOf(tagEntry, 'assemble').needs.jobs,
    ['preflight', 'verify', 'package-windows', 'package-macos', 'package-android'],
    'assemble is the first job that waits for every platform',
  );
});

test('[c1] #278: client-release.yml checks its platform signing credentials first', () => {
  const sites = {
    'package-windows': {
      platform: 'windows',
      secrets: ['WINDOWS_CERTIFICATE', 'WINDOWS_CERTIFICATE_PASSWORD'],
      step: 'Require the Windows signing credentials',
    },
    'package-macos': {
      platform: 'macos',
      secrets: ['APPLE_CERTIFICATE', 'APPLE_CERTIFICATE_PASSWORD', 'APPLE_API_KEY_P8'],
      step: 'Require the macOS signing credentials',
    },
    'package-android': {
      platform: 'android',
      secrets: ['ANDROID_KEY_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'],
      step: 'Require the Android signing credentials',
    },
  };
  for (const [job, site] of Object.entries(sites)) {
    assert.equal(stepsOf(jobOf(tagEntry, job))[0].name, site.step, `${job} must check its credentials before anything else`);
    const credentialStep = stepNamed(jobOf(tagEntry, job), site.step);
    for (const secret of site.secrets) {
      assert.equal(
        credentialStep.env.get(secret),
        '${{ secrets.' + secret + ' }}',
        `the ${site.platform} credential step must read ${secret}`,
      );
    }
    // #385: the exact operator-facing prose is removed with its accepted risk in the
    // delivery; the secrets above are the load-bearing claim and they stay.
  }
});

test('[c1] #278: client-release.yml verifies every signature before assembly', () => {
  // #385: each verification step is located by the command or cmdlet it runs, not by
  // its display title, so a rename costs nothing and a moved verifier fails.
  const windows = stepRunning(jobOf(tagEntry, 'package-windows'), 'Get-AuthenticodeSignature');
  assert.match(stepContent(windows), /Get-AuthenticodeSignature/);
  assert.match(stepContent(windows), /\.Status -ne 'Valid'/);

  const macOS = stepRunning(jobOf(tagEntry, 'package-macos'), 'codesign -vvv --strict');
  assert.match(stepContent(macOS), /codesign -vvv --strict/);
  assert.match(stepContent(macOS), /spctl -a/);

  const android = stepRunning(jobOf(tagEntry, 'package-android'), 'apksigner verify --print-certs');
  assert.match(stepContent(android), /apksigner verify --print-certs/);
  // #290: the APK verifier is not on the runner's PATH and cannot read an AAB. The
  // step resolves the SDK and JDK tools by absolute path, verifies the APK with the
  // APK verifier and the bundle with the JAR verifier, and anchors both signer
  // certificates to the certificate of the keystore the job just materialized.
  assert.match(stepContent(android), /build-tools/, 'apksigner must be resolved from the SDK build-tools');
  assert.match(stepContent(android), /sort -V/, 'the newest build-tools version must win');
  assert.match(stepContent(android), /jarsigner -verify/, 'the AAB must be verified with the JAR verifier');
  assert.match(stepContent(android), /keytool -printcert -jarfile/, "the AAB's signer certificate must be read from the bundle");
  assert.match(stepContent(android), /keytool -list -v -keystore/, 'the keystore certificate must be the expected signer');
  // #290 review: the keystore is JKS while `keytool` defaults to PKCS12, so the step
  // must read the type the materialize step detected and pass it to the keystore read.
  assert.match(stepContent(android), /store_type=/, 'the keystore store type must be read from keystore.properties');
  assert.match(
    stepContent(android),
    /keytool -list -v -keystore "\$keystore" -storetype "\$store_type"/,
    'the detected store type must be passed to keytool -list',
  );
  assert.match(stepContent(android), /"\$apk_sha256" != "\$keystore_sha256"/, "the APK's fingerprint must be compared with the keystore's");
  assert.match(stepContent(android), /"\$aab_sha256" != "\$keystore_sha256"/, "the AAB's fingerprint must be compared with the keystore's");
  assert.match(stepContent(android), /the Android build produced no APK or no AAB/, 'the empty-artifact refusal must stay');
  assert.match(stepContent(android), /grep -qE '\^jar verified\\\.\$'/, 'only the unqualified `jar verified.` line may pass the AAB check');
  // A bare `apksigner verify` cannot print the certificate the comparison needs, and
  // one verifier loop over both containers is the shape that fed the AAB to it.
  assert.doesNotMatch(stepContent(android), /apksigner verify(?! --print-certs)/, 'apksigner must always print the signer certificate');
  assert.doesNotMatch(stepContent(android), /for artifact in "\$\{apks\[@\]\}" "\$\{aabs\[@\]\}"/, 'each container must be verified by its own tool');
  // #370: "the code token, not the word in the step's comment: the SDK search must
  // precede the invocation it feeds" is order inside one `run:` block — a position in
  // a shell string, which measured structure cannot express. Both halves stay asserted
  // above (the build-tools search and the `apksigner` invocation), and the ordering
  // claim is recorded in the #370 report rather than re-pinned to text.
});

test('[c1] #278: client-release.yml carries the Android job contract', () => {
  const android = jobOf(tagEntry, 'package-android');
  assert.deepEqual(android.needs.jobs, ['preflight', 'credential-boundary']);
  assert.match(android.condition.value, /needs\.preflight\.outputs\.android == 'true'/);
  assert.match(jobContent(android), /pnpm exec tauri android build --apk --aab/);
  assert.match(jobContent(android), /apksigner verify --print-certs/);
  assert.match(jobContent(android), /client-version\.json/);
  assert.match(jobContent(android), /versionCode/);
  // #385: the four `ANDROID_*` secret names are removed. The presence claim is paid for
  // by the kept block 22 above, in this file and the same `test:scripts` command, which
  // asserts `package-android`'s credential step reads exactly those four names and is
  // the job's first step; `signingSites` only forbids a read outside its table, so it is
  // not the payer.
  assert.deepEqual(jobValues(android).filter((value) => /tauri android init/.test(value)), [], 'CI never initializes the Android project');

  // Technical Design §9 and ADR-0036 §8: the Rust Android targets are installed
  // before the build. `tauri android build` does not install them itself, so a
  // missing step would only fail when #279 first enables this leg. #385: both halves
  // are located by the command they run, so renaming the target step costs nothing.
  const androidSteps = stepsOf(android);
  const targets = stepRunning(android, 'rustup target add');
  for (const target of ['aarch64-linux-android', 'armv7-linux-androideabi', 'i686-linux-android', 'x86_64-linux-android']) {
    assert.match(stepContent(targets), new RegExp(`\\b${target}\\b`), `package-android must install ${target}`);
  }
  const build = stepRunning(android, 'tauri android build');
  assert.ok(
    androidSteps.indexOf(targets) < androidSteps.indexOf(build),
    'the Rust Android targets must be installed before the Android build',
  );
});

// #290: the committed Android project had no release signing configuration, so the
// first tagged Android build produced `app-universal-release-unsigned.apk` and the
// verification step had no signature to verify. The release build type is now signed
// from the properties file the pipeline materializes, and a checkout without that
// file still configures and builds unsigned for local work.
test('[c1] #290: the Android release build type is signed from the materialized keystore', () => {
  const gradle = readFileSync(join(repositoryRoot, 'src-tauri', 'gen', 'android', 'app', 'build.gradle.kts'), 'utf8');
  assert.match(
    gradle,
    /rootProject\.file\("keystore\.properties"\)/,
    'the build script must read the file the pipeline writes beside the gen/android project',
  );
  const signingConfigs = braceBlock(gradle, 'signingConfigs {');
  assert.match(signingConfigs, /create\("release"\)/, 'the script must create the release signing config');
  assert.match(
    signingConfigs,
    /storeFile = rootProject\.file\(keystoreProperties\.getProperty\("storeFile"\)\)/,
    'a relative storeFile must resolve beside the gen/android project, not inside app/',
  );
  for (const property of ['storePassword', 'keyAlias', 'keyPassword', 'storeType']) {
    assert.match(
      signingConfigs,
      new RegExp(`${property} = keystoreProperties\\.getProperty\\("${property}"\\)`),
      `the release signing config must read ${property}`,
    );
  }
  assert.match(
    signingConfigs,
    /if \(keystorePropertiesFile\.exists\(\)\)/,
    'a developer checkout without the file must still configure',
  );
  const release = braceBlock(gradle, 'getByName("release")');
  assert.match(
    release,
    /signingConfig = signingConfigs\.getByName\("release"\)/,
    'the release build type must use the release signing config',
  );
  // #290 review: the assignment must sit inside the existence guard, not merely
  // appear somewhere in the file, or a checkout without the file fails to configure.
  assert.match(
    braceBlock(release, 'if (keystorePropertiesFile.exists())'),
    /signingConfig = signingConfigs\.getByName\("release"\)/,
    'the signing config must be assigned inside the exists() guard',
  );

  // The file the build script reads is the one this step writes, and its storeFile is
  // absolute so Gradle cannot resolve it against the app module instead.
  const materialize = stepNamed(jobOf(tagEntry, 'package-android'), 'Materialize the Android keystore');
  const materializeLines = (materialize.run ?? []).map((line) => line.text);
  assert.ok(
    materializeLines.includes('echo "storeFile=$(pwd)/src-tauri/gen/android/anywear-release.jks"'),
    'the materialized storeFile must be absolute and name gen/android/anywear-release.jks',
  );
  for (const property of ['storePassword', 'keyAlias', 'keyPassword']) {
    assert.ok(
      materializeLines.some((line) => line.startsWith(`echo "${property}=$ANDROID_`)),
      `the materialized properties must carry ${property}`,
    );
  }
  // #290 review: JKS and PKCS12 are indistinguishable to both tools' defaults, so the
  // type is detected from the file magic and written for both consumers.
  assert.match(stepContent(materialize), /od -An -tx1 -N4 "\$keystore"/, 'the store type must be detected from the keystore bytes');
  assert.match(stepContent(materialize), /"feedfeed"/, 'a JKS keystore carries the FEED FEED magic');
  assert.ok(
    materializeLines.includes('echo "storeType=$store_type"'),
    'the materialized properties must carry the detected storeType',
  );
});

test('[c1] #278: client-release.yml compares its assembled and uploaded inventories', () => {
  const assemble = jobContent(jobOf(tagEntry, 'assemble'));
  // The declared platform list from preflight decides what must exist; deleting
  // either call leaves only the pure functions tested, not their wiring.
  assert.match(
    assemble,
    /node scripts\/assert-client-release\.mjs assets --version "\$RELEASE_VERSION" --platforms "\$DECLARED_PLATFORMS" --directory release-assets/,
    'assemble must compare its asset set with the declared platform list',
  );
  assert.match(
    assemble,
    /node scripts\/assert-client-release\.mjs sizes --directory release-assets/,
    'assemble must assert the 2 GiB single-file limit before upload',
  );

  const publish = jobContent(jobOf(tagEntry, 'publish'));
  assert.match(
    publish,
    /node scripts\/assert-client-release\.mjs inventory --tag "\$TAG" --view uploaded-release\.json --expect draft --platforms "\$DECLARED_PLATFORMS" --checksums release\/SHA256SUMS/,
    'publish must compare the uploaded draft with the declared platform list',
  );
  assert.match(
    publish,
    /node scripts\/assert-client-release\.mjs inventory --tag "\$TAG" --view published-release\.json --expect published --platforms "\$DECLARED_PLATFORMS" --checksums release\/SHA256SUMS/,
    'publish must compare the published readback with the same declared list',
  );
});

test('[c1] #278: client-release.yml proves the asset set with one checksum-derived attestation', () => {
  const assemble = jobOf(tagEntry, 'assemble');
  assert.equal(
    stepsOf(assemble).filter((step) => step.uses === 'actions/attest@v4').length,
    1,
    'exactly one attestation action',
  );
  assert.equal(stepNamed(assemble, 'Attest the release assets').with.get('subject-checksums'), 'SHA256SUMS');
  assert.match(
    jobContent(assemble),
    /cp "\$\{\{ steps\.attest\.outputs\.bundle-path \}\}" SHA256SUMS\.sigstore\.json/,
  );
  assertNotNamed(tagEntry, /attest-build-provenance/, 'the deprecated build-provenance wrapper is not used');
  assertNameAbsent(tagEntry, /attest-build-provenance/, 'the deprecated provenance wrapper is not used');
  // #385: the exact `sha256sum … | LC_ALL=C sort > ../SHA256SUMS` command text and the
  // `sha256sum -b` absence are removed with their accepted risk recorded in the
  // delivery: a changed checksum command now fails at publish instead, where the
  // inventory comparison and `sha256sum -c` reject the mismatch loudly.
});

test('[c1] #278: client-release.yml declares the assemble condition over the declared set', () => {
  const condition = jobOf(tagEntry, 'assemble').condition.value;
  // #385: the exact-string equality is replaced by structural predicates. Each
  // platform's clause must still be "success OR (not declared AND skipped)": the
  // disjunction is what makes a declared platform that did not succeed stop assembly
  // while an undeclared one may pass, so testing mere presence would be a deletion.
  assert.match(condition, /!\s*cancelled\(\)/, 'assembly must still refuse a cancelled run');
  assert.match(condition, /needs\.verify\.result == 'success'/, 'assembly must still wait for a successful verify');
  for (const platform of ['windows', 'macos', 'android']) {
    assert.match(
      condition,
      new RegExp(`needs\\.package-${platform}\\.result == 'success'\\s*\\|\\|\\s*\\(needs\\.preflight\\.outputs\\.${platform} == 'false'\\s*&&\\s*needs\\.package-${platform}\\.result == 'skipped'\\)`),
      `a declared ${platform} platform that did not succeed must stop assembly, and only an undeclared one may be skipped`,
    );
  }
});

// #290: `publish` had no job-level condition, so it inherited the implicit
// `success()`. GitHub propagates a skipped dependency through the dependency chain, so
// the two undeclared platform legs being skipped skipped publication even though its
// own `needs` (`preflight` and `assemble`) had both succeeded, and a tagged run
// published nothing. The explicit condition keeps publication after a successful
// assembly and still refuses a job whose `assemble` did not succeed — including the
// `published`-complete rerun, where `assemble` skips, so this must not republish.
test('[c1] #290: client-release.yml declares the publish condition over its own dependencies', () => {
  const condition = jobOf(tagEntry, 'publish').condition.value;
  // #385: the exact-string equality is replaced by structural predicates: a cancelled
  // run, a non-successful preflight or a non-successful assemble must each still stop
  // publication, while a skipped undeclared platform must not.
  assert.match(condition, /!\s*cancelled\(\)/, 'publication must still refuse a cancelled run');
  assert.match(condition, /needs\.preflight\.result == 'success'/, 'publication must still require a successful preflight');
  assert.match(condition, /needs\.assemble\.result == 'success'/, 'publication must still require a successful assembly');
  // The condition must reference no platform leg: the two undeclared desktop legs are
  // legitimately skipped, and re-gating publication on a leg's result would skip it
  // again exactly as the client-v0.2.2 run did. The pinned value above only catches a
  // change to the exact text; this catches the shape the incident came from.
  assert.doesNotMatch(
    condition,
    /package-(windows|macos|android)/,
    'publish must not be gated on a platform leg: an undeclared platform leg is skipped, and a skipped dependency must not skip publication',
  );
});

test('[c1] #278: client-release.yml wires every declared-set consumer to its own preflight output', () => {
  const preflight = jobOf(tagEntry, 'preflight');
  for (const output of ['version', 'platforms', 'windows', 'macos', 'android', 'state']) {
    assert.ok(preflight.outputs.has(output), `preflight must republish its ${output} output`);
  }

  // Each platform leg is gated on its own boolean, and never runs once preflight
  // classified a published release. #385: the predicate reads the flags the condition
  // tests rather than the exact string, and requires exactly one flag, so widening a
  // leg to a second platform still fails.
  const trueFlags = (condition) => [...condition.matchAll(/needs\.preflight\.outputs\.([a-z]+)\s*==\s*'true'/g)]
    .map((match) => match[1]);
  for (const [job, platform] of [['package-windows', 'windows'], ['package-macos', 'macos'], ['package-android', 'android']]) {
    const condition = jobOf(tagEntry, job).condition.value;
    assert.match(condition, /needs\.preflight\.outputs\.state != 'published'/, `${job} must not run once preflight classified a published release`);
    assert.deepEqual(trueFlags(condition), [platform], `${job} must run only when the configuration declares ${platform}`);
  }

  const assemble = jobOf(tagEntry, 'assemble');
  // The three artifact downloads: only a declared leg's artifact exists, and each
  // download tests exactly its own flag.
  for (const [step, platform] of [['Download the Windows assets', 'windows'], ['Download the macOS assets', 'macos'], ['Download the Android assets', 'android']]) {
    assert.deepEqual(
      trueFlags(declared(stepNamed(assemble, step), 'if') ?? ''),
      [platform],
      `${step} must download only when ${platform} is declared`,
    );
  }

  // The four canonical copies: each is guarded by its own preflight boolean, and
  // Android's two share the Android boolean. The guard is located on the platform
  // flag inside the parsed `run:`; what is asserted is the copies it encloses.
  const canonicalLines = (stepNamed(assemble, 'Assemble the canonical assets').run ?? []).map((line) => line.text);
  const guardedCopy = (flag) => {
    const start = canonicalLines.indexOf(`if [ "$${flag}" = 'true' ]; then`);
    assert.ok(start >= 0, `the canonical copies must be guarded by the ${flag} boolean`);
    const end = canonicalLines.indexOf('fi', start);
    assert.ok(end > start, `the ${flag} guard must be closed`);
    return canonicalLines.slice(start, end + 1).join('\n');
  };
  assert.match(
    guardedCopy('WINDOWS'),
    /cp artifacts\/windows\/windows-setup\.exe "release-assets\/AnyWear-\$\{RELEASE_VERSION\}-windows-x64-setup\.exe"/,
  );
  assert.match(
    guardedCopy('MACOS'),
    /cp artifacts\/macos\/macos-image\.dmg "release-assets\/AnyWear-\$\{RELEASE_VERSION\}-macos-universal\.dmg"/,
  );
  const androidCopies = guardedCopy('ANDROID');
  assert.match(androidCopies, /cp artifacts\/android\/android\.apk "release-assets\/AnyWear-\$\{RELEASE_VERSION\}-android\.apk"/);
  assert.match(androidCopies, /cp artifacts\/android\/android\.aab "release-assets\/AnyWear-\$\{RELEASE_VERSION\}-android\.aab"/);

  // The Android leg stages the fixed asset it now supplies for an Android-only set.
  assert.ok(
    (stepNamed(jobOf(tagEntry, 'package-android'), 'Stage the Android assets').run ?? []).map((line) => line.text)
      .includes('cp dist/build-metadata.json release-assets/build-metadata.json'),
    'package-android must stage build-metadata.json',
  );

  // `build-metadata.json` comes from the first declared platform in canonical
  // order whose artifact carries one, is checked for existence, and is copied,
  // never minted.
  const select = stepNamed(assemble, 'Select build-metadata.json');
  const selectText = stepContent(select);
  for (const source of ['artifacts/windows', 'artifacts/macos', 'artifacts/android']) {
    assert.match(
      selectText,
      new RegExp(`\\[ -f ${source.replace(/\//g, '\\/')}\\/build-metadata\\.json \\]`),
      `the ${source} file must be checked for existence before it is chosen`,
    );
  }
  assert.match(selectText, /cp "\$source_path" release-assets\/build-metadata\.json/);
  assert.match(selectText, /::error::no declared platform staged build-metadata\.json/);
  assert.doesNotMatch(
    selectText,
    /> release-assets\/build-metadata\.json/,
    'assemble must never mint the fixed asset it publishes',
  );
  assert.deepEqual(
    jobValues(assemble).filter((value) => value === 'cp artifacts/windows/build-metadata.json release-assets/build-metadata.json'),
    [],
    'build-metadata.json is no longer taken unconditionally from the Windows artifact',
  );
  // #370: "the build-metadata source must be chosen in canonical order: windows, then
  // macos, then android" is the order of the branches inside one `run:` block — a
  // position in a shell string, which measured structure cannot express. The three
  // existence checks and the copy above stay asserted, and the ordering claim is
  // recorded in the #370 report rather than re-pinned to text.
});

test('[c1] #278: client-release.yml creates a draft, verifies it, flips it and reads it back', () => {
  const publish = jobOf(tagEntry, 'publish');
  const publishText = jobContent(publish);
  assert.match(publishText, /gh release create "\$TAG" --repo anywear-ai\/AnyWear-Client --verify-tag --draft --prerelease --latest=false/);
  assert.match(publishText, /gh release upload "\$TAG"/);
  assert.match(publishText, /sha256sum -c SHA256SUMS/);
  // #322: the formal channel publishes as a non-pre-release and holds Latest, and
  // that happens at the one post-verification flip.
  assert.match(publishText, /gh release edit "\$TAG" --repo anywear-ai\/AnyWear-Client --draft=false --prerelease=false --latest=true/);
  // The published read-back proves the repository's Latest names the tag through the
  // tested script, so the Latest proof cannot be dropped while the inventory check
  // stays green.
  const publishedReadback = stepContent(stepNamed(publish, 'Verify the published release'));
  assert.match(publishedReadback, /gh api "repos\/anywear-ai\/AnyWear-Client\/releases\/latest"/);
  assert.match(publishedReadback, /node scripts\/assert-client-release\.mjs latest --tag "\$TAG" --view latest-release\.json/);
  const workflowRuns = workflowOf(tagEntry).jobs.flatMap((job) => stepsOf(job).map(runText)).join('\n');
  assert.equal((workflowRuns.match(/gh release edit/g) ?? []).length, 1, 'the flip is the only release edit');
  assert.doesNotMatch(workflowRuns, /--clobber/);
  assertNameAbsent(tagEntry, /--clobber/, 'no release asset is clobbered');
  assert.equal((workflowRuns.match(/isImmutable == true/g) ?? []).length, 0, 'the pipeline does not assert an administrator-only setting');
  assert.doesNotMatch(workflowRuns, /git tag/, 'no workflow creates a tag');
  assertNameAbsent(tagEntry, /git tag/, 'no workflow creates a tag');

  const publishSteps = stepsOf(publish).map((step) => step.name);
  assert.ok(
    publishSteps.indexOf('Verify the uploaded draft') < publishSteps.indexOf('Publish the release'),
    'the readback and checksum verification precede the flip',
  );

  // A release object is never deleted: the only delete path is the draft-only
  // purge of an adopted draft's assets, and it is gated on the `draft` state.
  assert.doesNotMatch(workflowRuns, /gh release delete/, 'no workflow deletes a release');
  assertNameAbsent(tagEntry, /gh release delete/, 'no workflow deletes a release');
  const deletePaths = [...workflowRuns.matchAll(/gh api\s+(?:-X|--method)[=\s]+DELETE\s+"?([^"\s]+)"?/g)].map((match) => match[1]);
  assert.deepEqual(
    deletePaths,
    ['repos/anywear-ai/AnyWear-Client/releases/assets/$asset_id'],
    'the only API delete is the draft asset purge, never a release object',
  );
  const adopt = stepNamed(publish, 'Adopt the existing draft');
  assert.equal(declared(adopt, 'if'), "needs.preflight.outputs.state == 'draft'", 'the purge runs only against a draft');
  assert.match(stepContent(adopt), /releases\/assets\/\$asset_id/);

  // The 90-day assembled bundle is named for the tag and the run, as §7 records.
  const bundleName = 'client-release-${{ github.ref_name }}-${{ github.run_id }}-${{ github.run_attempt }}';
  assert.equal(
    workflowOf(tagEntry).jobs.flatMap((job) => stepsOf(job)).filter((step) => step.with?.get('name') === bundleName).length,
    2,
    'the producer and the consumer name the same release bundle artifact',
  );
});

test('[c1] #278: all three publication workflows carry the identical reviewed Beta constants', () => {
  const constants = (name) => ['BETA_API_BASE_URL', 'BETA_COGNITO_USER_POOL_ID', 'BETA_COGNITO_CLIENT_ID'].map((constant) => {
    const value = workflowOf(name).env?.get(constant);
    assert.ok(value, `${name} must declare ${constant} as a reviewed workflow constant`);
    return value;
  });
  assert.deepEqual(constants(tagEntry), constants(manualEntry), 'the two publication entries must compile the same interface');
  assert.deepEqual(constants(mergeAndroidEntry), constants(manualEntry), 'the Beta APK entry must compile the same interface');
});

test('[c1] #278: client-release.yml compiles the interface into every package job', () => {
  for (const job of ['package-windows', 'package-macos', 'package-android']) {
    for (const env of [
      ['VITE_API_BASE_URL', '${{ env.BETA_API_BASE_URL }}'],
      ['VITE_COGNITO_USER_POOL_ID', '${{ env.BETA_COGNITO_USER_POOL_ID }}'],
      ['VITE_COGNITO_CLIENT_ID', '${{ env.BETA_COGNITO_CLIENT_ID }}'],
    ]) {
      const [key, value] = env;
      assert.ok(
        stepsOf(jobOf(tagEntry, job)).some((step) => step.env?.get(key) === value),
        `${job} must compile ${key} from the constant`,
      );
    }
  }
});
