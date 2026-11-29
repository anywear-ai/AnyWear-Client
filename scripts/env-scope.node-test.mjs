import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ENVIRONMENT_SCOPED, REPOSITORY_SCOPED } from './env-scope-allowlist.mjs';
import { parseWorkflow } from './source-ci-credential-boundary.mjs';

// #163: an environment-scope guard for workflow configuration.
//
// The defect class: a job reads a configuration name that is configured at
// environment scope while the job declares no `environment`, so GitHub resolves
// it as empty and the failure only surfaces at the credentialed step. Client hit
// the same class as Infra and E2E. The fix was at the configuration layer
// (repository-scoped variables, no stale beta switch); this file makes the
// structure that prevented the defect visible in source, so a regression fails
// `pnpm run test:run` instead of the next deploy.
//
// #370: every claim is read from `parseWorkflow` — the dependency-free block-YAML
// reader `scripts/source-ci-credential-boundary.mjs` ships — rather than sliced out
// of the text. An assertion's subject is a parsed value, a parsed name or an absence
// from the parsed document, so re-indenting, re-commenting or re-ordering a workflow
// cannot flip one.

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const workflowsDirectory = join(repositoryRoot, '.github', 'workflows');
const workflowFiles = readdirSync(workflowsDirectory, { withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.ya?ml$/.test(entry.name))
  .map((entry) => entry.name)
  .sort();
const read = (name) => readFileSync(join(workflowsDirectory, name), 'utf8');

// One parse per workflow file: the reader is pure, so a claim reads the same
// document its neighbour does.
const documents = new Map();
function documentOf(name) {
  if (!documents.has(name)) documents.set(name, parseWorkflow(read(name), name));
  return documents.get(name);
}
const workflowOf = (name) => documentOf(name).workflow;

/** One job of one workflow, named rather than located. */
function jobOf(name, id) {
  const job = workflowOf(name).jobs.find((candidate) => candidate.id === id);
  assert.ok(job, `${name} must declare the \`${id}\` job`);
  return job;
}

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
 * condition and environment, its permissions, the `env:` and `outputs:` values, each
 * key it declares, the secrets a reusable-workflow call maps, and every step value.
 * This is the job's content as the parsed document records it, so a scan over it is
 * a scan over declarations rather than over source text.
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
  for (const step of documentOf(job.workflow).steps.filter((candidate) => candidate.job === job.id)) {
    values.push(...stepValues(step));
  }
  return values.filter((value) => typeof value === 'string' && value !== '');
}

/** The values of a whole parsed workflow: its `env:`, its permissions and every job. */
function workflowValues(name) {
  const { workflow } = documentOf(name);
  const values = [];
  for (const [key, value] of workflow.env ?? []) values.push(key, value);
  for (const [name, grant] of workflow.permissions?.grants ?? []) values.push(name, grant);
  for (const job of workflow.jobs) values.push(...jobValues(job));
  return values;
}

const configurationReference = /\$\{\{\s*(vars|secrets)\.([A-Za-z0-9_]+)\s*\}\}/g;

/**
 * The distinct `vars.*` / `secrets.*` expressions a list of parsed values declares.
 * The scanner is unchanged; what it reads is now the parsed document.
 */
function references(values) {
  const found = new Map();
  for (const value of values) {
    for (const match of value.matchAll(configurationReference)) {
      found.set(`${match[1]}.${match[2]}`, { kind: match[1], name: match[2] });
    }
  }
  return [...found.values()];
}

test('every configuration reference declares a repository or environment scope', () => {
  const declared = new Set();
  for (const file of workflowFiles) {
    for (const job of workflowOf(file).jobs) {
      for (const reference of references(jobValues(job))) {
        const key = `${reference.kind}.${reference.name}`;
        declared.add(key);
        assert.ok(
          REPOSITORY_SCOPED[reference.kind].includes(reference.name) || ENVIRONMENT_SCOPED.includes(reference.name),
          `${file}:${job.id} reads ${key}, which is not in REPOSITORY_SCOPED or ENVIRONMENT_SCOPED; decide and document its scope`,
        );
      }
    }
  }

  // The allowlist is a decision log, not a lint suppression: an entry nothing
  // references any more must be pruned deliberately so the list cannot drift.
  assert.ok(declared.size > 0, 'the workflows must reference production configuration for this guard to be meaningful');
  for (const kind of ['vars', 'secrets']) {
    for (const name of REPOSITORY_SCOPED[kind]) {
      assert.ok(declared.has(`${kind}.${name}`), `${kind}.${name} is allowlisted as repository-scoped but no workflow references it`);
    }
  }
});

test('no job declares an environment, and every job reads repository-scoped configuration', () => {
  let jobsWithoutEnvironment = 0;
  for (const file of workflowFiles) {
    for (const job of workflowOf(file).jobs) {
      // #344: the Client holds no GitHub Environment at all. The web publication's
      // `beta` environment retired with its AWS role, so the environment-scope
      // defect class cannot reach this repository any more; what this guard still
      // proves is that no job reads a name that would resolve empty.
      assert.equal(
        job.environment,
        undefined,
        `${file}:${job.id} declares \`environment:\`; the Client holds no environment`,
      );
      jobsWithoutEnvironment += 1;
      for (const reference of references(jobValues(job))) {
        assert.ok(
          !ENVIRONMENT_SCOPED.includes(reference.name),
          `${file}:${job.id} reads ${reference.kind}.${reference.name} without declaring \`environment:\`, so the value would resolve empty`,
        );
      }
    }
  }
  assert.ok(jobsWithoutEnvironment > 0, 'the workflows must declare jobs for this guard to be meaningful');
});

test('the publication chain holds no environment, no OIDC token and no AWS role', () => {
  const release = workflowOf('release.yml');
  const names = release.jobs.map((job) => job.id);
  assert.deepEqual(names, ['build', 'verify', 'handoff']);
  const jobs = Object.fromEntries(release.jobs.map((job) => [job.id, job]));

  // #344: the Client builds, verifies and hands off. The AWS write moved into
  // `AnyWear-Infra`'s `publish-client`, so no job here declares an environment, mints
  // an OIDC identity or reads a role. Each of these is a negative pin on the retired
  // `deploy` and `record` jobs.
  for (const name of names) {
    assert.equal(jobs[name].environment, undefined, `${name} must not declare an environment`);
    assert.equal(jobs[name].permissions?.get('id-token'), undefined, `${name} must not declare an OIDC token`);
    assert.deepEqual(jobValues(jobs[name]).filter((value) => /configure-aws-credentials/.test(value)), [], `${name} must not acquire AWS credentials`);
    assert.deepEqual(jobValues(jobs[name]).filter((value) => /aws (?:sts|s3|cloudformation|ssm|cloudfront)\b/.test(value)), [], `${name} must not run the AWS CLI`);
    assert.deepEqual(jobValues(jobs[name]).filter((value) => /CLIENT_PUBLISH_ROLE_ARN|role-to-assume|arn:aws:/.test(value)), [], `${name} must not name an AWS role or ARN`);
  }
  assert.deepEqual(workflowValues('release.yml').filter((value) => /AWS_ACCOUNT_ID|AWS_REGION/.test(value)), [], 'no job asserts an AWS account or region any more');
  assert.doesNotMatch(read('release.yml'), /AWS_ACCOUNT_ID|AWS_REGION/, 'no job asserts an AWS account or region any more');

  // `handoff` is the one job that reaches another repository, and it holds nothing
  // but the App identity it mints a token with.
  assert.deepEqual(references(jobValues(jobs.handoff)).map((reference) => `${reference.kind}.${reference.name}`).sort(), ['secrets.APP_PRIVATE_KEY', 'vars.APP_ID']);
  assert.ok(REPOSITORY_SCOPED.vars.includes('APP_ID'), 'vars.APP_ID is configured at repository scope');
  assert.ok(REPOSITORY_SCOPED.secrets.includes('APP_PRIVATE_KEY'), 'secrets.APP_PRIVATE_KEY is configured at repository scope');
  // The values it needs to reach the receiver are workflow text, not configuration.
  // The REST path is owner-qualified; the token input below names the bare repository.
  assert.equal(jobs.handoff.env.get('INFRA_OWNER'), '${{ github.repository_owner }}');
  assert.equal(jobs.handoff.env.get('INFRA_REPOSITORY'), 'AnyWear-Infra');
  assert.equal(jobs.handoff.env.get('INFRA_WORKFLOW'), 'mutate.yml');
  assert.equal(jobs.handoff.env.get('CLIENT_BUNDLE_DIGEST'), '${{ needs.build.outputs.client_bundle_digest }}');
  const token = documentOf('release.yml').steps
    .filter((step) => step.job === 'handoff' && step.with?.has('repositories'))
    .at(0);
  assert.ok(token, 'handoff must declare the token step that names the repository');
  assert.equal(token.with.get('repositories'), 'AnyWear-Infra');
  assert.equal(token.with.get('permission-actions'), 'write');

  // The chain order is explicit and survives any edit to the jobs above.
  assert.equal(jobs.build.needs, undefined, 'build is the first job of the chain');
  assert.deepEqual(jobs.verify.needs.jobs, ['build']);
  assert.deepEqual(jobs.handoff.needs.jobs, ['build', 'verify']);
});

test('the reviewed Beta interface is literal workflow env, not repository configuration', () => {
  assert.deepEqual(
    Object.fromEntries(workflowOf('release.yml').env),
    {
      BETA_API_BASE_URL: 'https://d1pfqujqt29n11.cloudfront.net',
      BETA_COGNITO_USER_POOL_ID: 'ap-east-1_XqXt4Kw1L',
      BETA_COGNITO_CLIENT_ID: '4jp37atfitq59hmjo404342int',
    },
    'the three constants are literal workflow env, reviewed with the workflow',
  );

  // No job resolves the interface from repository or environment configuration,
  // which is what would let the value change between review and run.
  for (const file of workflowFiles) {
    assert.deepEqual(workflowValues(file).filter((value) => /vars\.(?:BETA_|API_BASE_URL|COGNITO_)/.test(value)), [], `${file} must not read the interface from vars`);
    assert.doesNotMatch(read(file), /vars\.(?:BETA_|API_BASE_URL|COGNITO_)/, `${file} must not read the interface from vars`);
  }

  // build and verify read the override or the constant in the same expression, so a
  // push and a dispatch compile and check the same recorded interface.
  for (const [job, prefix] of [['build', 'VITE'], ['verify', 'DECLARED']]) {
    const envValues = documentOf('release.yml').steps
      .filter((step) => step.job === job)
      .flatMap((step) => [...(step.env ?? [])]);
    for (const [constant, input] of [
      ['BETA_API_BASE_URL', 'api_base_url'],
      ['BETA_COGNITO_USER_POOL_ID', 'cognito_user_pool_id'],
      ['BETA_COGNITO_CLIENT_ID', 'cognito_client_id'],
    ]) {
      const key = `${prefix}_${constant.replace('BETA_', '')}`;
      const declared = envValues.filter(([name]) => name === key).map(([, value]) => value);
      assert.deepEqual(declared, ['${{ inputs.' + input + ' || env.' + constant + ' }}'], `${job} must read ${key} from the input or the constant`);
    }
  }
});

test('the automatic entry stays automatic and the two named entries are the dispatch surfaces', () => {
  const dispatchSurfaces = workflowFiles.filter((file) => workflowOf(file).triggers.workflow_dispatch !== undefined);
  assert.deepEqual(dispatchSurfaces, ['client-beta-apk.yml', 'release.yml']);

  const check = workflowOf('check.yml');
  assert.equal(check.triggers.workflow_dispatch, undefined);
  assert.doesNotMatch(read('check.yml'), /workflow_dispatch/, 'the automatic check has no dispatch surface');
  assert.deepEqual(check.triggers.push, { branches: ['main'] });
  assert.deepEqual(check.triggers.pull_request, { branches: ['main'] });

  // The publication entry adds the merge event; it is not a second automatic check.
  // The two trigger names are compared as a set: the 14-line #268 declaration sits
  // between `on:` and `push:`, and `paths-ignore` sits between `branches: [main]`
  // and `workflow_dispatch:`, so neither trigger is pinned to a position.
  const release = workflowOf('release.yml');
  assert.deepEqual(Object.keys(release.triggers).sort(), ['push', 'workflow_dispatch'], 'release.yml must declare the push and dispatch triggers, in either order');
  assert.deepEqual(release.triggers.push.branches, ['main']);
  assert.deepEqual(release.triggers.push['paths-ignore'], ['**/*.md']);
});

// #278/#322: the nine signing secrets are repository-scoped, and each is read by
// its named site only — one platform job for the nine desktop and Android names,
// and two named Android sites for the four `ANDROID_*` secrets, because the merge
// Beta path packages Android too. GitHub does not scope a repository secret to a
// job at runtime, so this source allowlist is the review-time boundary: an
// unreviewed reference in another job fails `pnpm run test:run` instead of silently
// widening the blast radius at the next tag or merge.
const SIGNING_SECRET_SITES = {
  WINDOWS_CERTIFICATE: 'package-windows',
  WINDOWS_CERTIFICATE_PASSWORD: 'package-windows',
  APPLE_CERTIFICATE: 'package-macos',
  APPLE_CERTIFICATE_PASSWORD: 'package-macos',
  APPLE_API_KEY_P8: 'package-macos',
  ANDROID_KEY_BASE64: 'package-android',
  ANDROID_KEYSTORE_PASSWORD: 'package-android',
  ANDROID_KEY_ALIAS: 'package-android',
  ANDROID_KEY_PASSWORD: 'package-android',
};

test('#278: each signing secret is read only by its designated platform job', () => {
  const jobs = workflowOf('client-release.yml').jobs;
  const designatedJobs = new Set(Object.values(SIGNING_SECRET_SITES));
  for (const [secret, site] of Object.entries(SIGNING_SECRET_SITES)) {
    assert.ok(REPOSITORY_SCOPED.secrets.includes(secret), `${secret} must be allowlisted as repository-scoped`);
    const holders = jobs
      .filter((job) => references(jobValues(job)).some((reference) => reference.kind === 'secrets' && reference.name === secret))
      .map((job) => job.id);
    assert.deepEqual(holders, [site], `${secret} may be read only by ${site}`);
  }

  // Every job outside the three signing sites is denied every signing name in
  // source; `preflight` in particular never reads a secret, so missing credentials
  // cannot fail it. The `credential-boundary` gate (#293) is denied by the same rule.
  const denied = jobs.filter((job) => !designatedJobs.has(job.id));
  assert.deepEqual(denied.map((job) => job.id), ['credential-boundary', 'preflight', 'verify', 'assemble', 'publish']);
  for (const job of denied) {
    assert.deepEqual(jobValues(job).filter((value) => /secrets\./.test(value)), [], `${job.id} must not reference any secret`);
  }

  // The environment posture is unchanged: no signing secret needs an environment.
  assert.deepEqual(ENVIRONMENT_SCOPED, []);
  assert.deepEqual(REPOSITORY_SCOPED.secrets.length, 10, 'the app key plus the nine signing secrets');
});
