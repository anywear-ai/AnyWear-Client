// The build gate on the chat vocabulary: `ai` is a type-only dependency, and no
// byte of its runtime may reach the shipped bundle.
//
// The detector is the counter-example to a regex. The installed entry is
// minified, so a regex over source text reports escaped quotes, object keys and
// code fragments as "string literals", and a check built on those passes or
// fails for the wrong reason. This script parses the entry with the compilers'
// own parser and collects only real string literal values of at least the
// minimum length, then looks for those values in the built bundles.
//
// The negative control runs before the real assertion, on every build: the same
// detector, against a synthetic bundle that contains one known collected
// literal, must report exactly one violation. A detector that stopped detecting
// fails the build instead of silently passing.

import { createRequire } from 'node:module';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const MIN_LITERAL_BYTES = 40;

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

function main() {
  const require = createRequire(import.meta.url);
  const entryPath = require.resolve('ai');
  const entry = readFileSync(entryPath, 'utf8');
  const literals = [...stringLiterals(entry, entryPath)].sort();

  if (literals.length === 0) {
    console.error(`The ai entry at ${entryPath} produced no string literal of ${MIN_LITERAL_BYTES}+ bytes`);
    process.exit(1);
  }

  // The negative control: the detector must find a literal it was handed.
  const controlLiteral = literals[0];
  const controlBundles = [{ name: '<synthetic>', text: `const value = ${JSON.stringify(controlLiteral)};` }];
  const controlOffenders = findOffenders(controlBundles, [controlLiteral]);
  if (controlOffenders.length !== 1) {
    console.error(
      'The ai-runtime detector failed its own negative control: a bundle carrying a collected literal was not reported.',
    );
    process.exit(1);
  }

  const bundles = readBundles();
  const offenders = findOffenders(bundles, literals);
  console.log(
    `Checked ${literals.length} string literals from the ai entry against ${bundles.length} built bundle(s).`,
  );

  if (offenders.length > 0) {
    console.error('The built bundle carries the ai package runtime; ai must stay a type-only dependency.');
    for (const offender of offenders) {
      console.error(`  ${offender.bundle}: ${JSON.stringify(offender.literal.slice(0, 120))}`);
    }
    process.exit(1);
  }

  console.log('No ai runtime string reached the built bundle.');
}

main();
