// The build gate on the chat stack's bundle boundary (issue #460, AC18).
//
// Two claims about the shipped bytes, both read from the tree `vite build`
// produced:
//
//   1. **No `ai` code ships.** The Vercel AI SDK is not a dependency of this
//      project any more, so the proof is that it cannot even be resolved. If it
//      ever becomes resolvable again, its real string literals are collected and
//      searched for in the bundles — a resolvable but unbundled package still
//      passes, a bundled one fails.
//
//   2. **`assistant-cloud` does not appear in the bundle.** `@assistant-ui/react`
//      declares it as a runtime dependency, so it is installed; if the surface
//      ever imports the cloud client, its code reaches the bundle and this gate
//      fails. The alternative the issue allows — a network boundary test proving
//      it is never contacted — cannot be satisfied by a build artifact on its
//      own, so absence is the gate here and `src/lib/chat/network-boundary.test.ts`
//      proves separately that the surface contacts nothing but the agent.
//
// The detector is the counter-example to a regex. The installed entries are
// minified, so a regex over their text reports escaped quotes and code fragments
// as "string literals" and a check built on those passes or fails for the wrong
// reason. This script parses each entry with the TypeScript compiler's own
// parser and keeps only real string literal values of at least the minimum
// length, then searches the bundles for those values in their value and their
// escaped source form.
//
// Two controls run on every build:
//   * a **negative control** on the detector: a synthetic bundle carrying one
//     collected literal must be reported, so a detector that stopped detecting
//     fails the build instead of silently passing;
//   * a **positive control** on the bundles: a literal from the assistant-ui AG-UI
//     adapter must be found, so an empty or unread build output cannot pass.

import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(join(root, 'package.json'));
const MIN_LITERAL_BYTES = 40;
/** How many distinctive literals one package contributes, longest first. */
const MAX_LITERALS_PER_PACKAGE = 200;

/** The chat packages whose presence in the bundle this gate governs. */
const FORBIDDEN_PACKAGES = ['ai', 'assistant-cloud'];

/** A package that must reach the bundle, so the scan reads a real chat build. */
const REQUIRED_PACKAGE = '@assistant-ui/react-ag-ui';

/** The JavaScript source form of a literal value, so an escaped quote still matches. */
function sourceForm(value) {
  return JSON.stringify(value).slice(1, -1);
}

/**
 * The distinct string literal values of at least `MIN_LITERAL_BYTES` bytes in
 * one JavaScript source, as the parser reads them.
 */
export function stringLiterals(source, fileName = 'entry.js') {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const literals = new Set();

  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (Buffer.byteLength(node.text, 'utf8') >= MIN_LITERAL_BYTES) literals.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return literals;
}

/**
 * Every (literal, bundle) pair where a bundle carries the literal in either its
 * value form or its escaped source form.
 */
export function findOffenders(bundles, literals) {
  const offenders = [];
  for (const literal of literals) {
    const forms = [literal];
    const escaped = sourceForm(literal);
    if (escaped !== literal) forms.push(escaped);
    for (const bundle of bundles) {
      if (forms.some((form) => bundle.text.includes(form))) {
        offenders.push({ literal, bundle: bundle.name });
        break;
      }
    }
  }
  return offenders;
}

/** Resolves one package from this project, or `undefined` when it is not installed. */
function resolvePackage(name) {
  try {
    return require.resolve(name);
  } catch {
    return undefined;
  }
}

/**
 * Resolves a package a dependency declares.
 *
 * pnpm keeps a dependency's own resolution beside its package directory, so the
 * resolver is anchored there rather than at this project, whose `node_modules`
 * holds only the direct dependencies.
 */
function resolveTransitive(fromEntry, name) {
  try {
    return createRequire(join(dirname(fromEntry), 'package.json')).resolve(name);
  } catch {
    return undefined;
  }
}

/** The literals of every installed module of one package, when it resolves. */
function literalsOfPackage(entryPath) {
  // A package entry is often a re-export barrel, so the code to search lives in
  // the modules beside it: walk the package's own `dist` and take the longest
  // distinct literals, which are the ones distinctive enough to match a bundle
  // without also matching ordinary UI copy.
  const files = walkJavaScript(dirname(entryPath));
  const literals = new Set();
  for (const file of files) {
    for (const literal of stringLiterals(readFileSync(file, 'utf8'), file)) literals.add(literal);
  }
  return [...literals]
    .sort((left, right) => Buffer.byteLength(right, 'utf8') - Buffer.byteLength(left, 'utf8'))
    .slice(0, MAX_LITERALS_PER_PACKAGE);
}

/** Every `.js` file under a directory, sorted. */
function walkJavaScript(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkJavaScript(full));
    else if (entry.name.endsWith('.js')) files.push(full);
  }
  return files.sort();
}

/** Reads `dist/assets/*.js`, the files `vite build` emitted. */
function readBundles() {
  const assets = join(root, 'dist', 'assets');
  if (!existsSync(assets)) {
    throw new Error(`No built assets at ${assets}; run the build that produces them first`);
  }
  const files = readdirSync(assets, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => entry.name)
    .sort();
  if (files.length === 0) {
    throw new Error(`No JavaScript bundles in ${assets}; run the build that produces them first`);
  }
  return files.map((name) => ({ name, text: readFileSync(join(assets, name), 'utf8') }));
}

/** Fails the build with one line per offender. */
function fail(message, offenders) {
  console.error(message);
  for (const offender of offenders) {
    console.error(`  ${offender.bundle}: ${JSON.stringify(offender.literal.slice(0, 120))}`);
  }
  process.exit(1);
}

/** The negative control: the detector must report a literal it was handed. */
function assertDetectorWorks(referenceLiterals) {
  const controlLiteral = referenceLiterals[0];
  const controlBundles = [{ name: '<synthetic>', text: `const value = ${JSON.stringify(controlLiteral)};` }];
  if (findOffenders(controlBundles, [controlLiteral]).length !== 1) {
    console.error(
      'The bundle-boundary detector failed its own negative control: a bundle carrying a collected literal was not reported.',
    );
    process.exit(1);
  }
}

function main() {
  const bundles = readBundles();

  // The positive control runs first: the scan must see the chat stack it is
  // supposed to police, or an empty bundle set would pass every check below.
  const requiredEntry = resolvePackage(REQUIRED_PACKAGE);
  if (requiredEntry === undefined) {
    console.error(`${REQUIRED_PACKAGE} does not resolve; the chat surface cannot have been built`);
    process.exit(1);
  }
  const requiredLiterals = literalsOfPackage(requiredEntry);
  if (requiredLiterals.length === 0) {
    console.error(`The ${REQUIRED_PACKAGE} package produced no string literal of ${MIN_LITERAL_BYTES}+ bytes`);
    process.exit(1);
  }
  assertDetectorWorks(requiredLiterals);
  const requiredOffenders = findOffenders(bundles, requiredLiterals);
  if (requiredOffenders.length === 0) {
    console.error(
      `The built bundles carry none of ${REQUIRED_PACKAGE}'s ${requiredLiterals.length} distinctive literals; the scan is not reading the chat build and cannot police it.`,
    );
    process.exit(1);
  }

  // The claim: no forbidden package's code reaches the bundle.
  const checked = [];
  const absent = [];
  for (const name of FORBIDDEN_PACKAGES) {
    const entryPath = name === 'assistant-cloud'
      ? resolveTransitive(requiredEntry, name)
      : resolvePackage(name);
    if (entryPath === undefined) {
      absent.push(name);
      continue;
    }
    const literals = literalsOfPackage(entryPath);
    if (literals.length === 0) {
      console.error(`The ${name} package at ${entryPath} produced no string literal of ${MIN_LITERAL_BYTES}+ bytes`);
      process.exit(1);
    }
    const offenders = findOffenders(bundles, literals);
    if (offenders.length > 0) {
      fail(`The built bundle carries the ${name} package runtime, which the chat surface must not ship.`, offenders);
    }
    checked.push(`${name} (${literals.length} literals)`);
  }

  console.log(
    `Checked ${checked.length} installed package(s) against ${bundles.length} built bundle(s), and found ${requiredOffenders.length} of ${REQUIRED_PACKAGE}'s literals in them.`,
  );
  if (checked.length > 0) console.log(`  searched: ${checked.join(', ')}`);
  if (absent.length > 0) {
    console.log(`  not installed, so nothing to search: ${absent.join(', ')}`);
  }
  console.log(`Confirmed ${REQUIRED_PACKAGE} reaches the bundle and no forbidden package does.`);
}

main();
