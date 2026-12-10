// The chat surface's dependency boundary, as source assertions.
//
// `ai@6.0.237` is a type-only source: it supplies the `UIMessageChunk` union the
// Client reads, and none of its runtime ships. That claim is only worth anything
// if a change cannot quietly turn it into a value import, so every assertion
// below reads the real tree, and the last test proves each predicate is not
// vacuous by feeding it a source that must violate it.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const sourceRoot = join(root, 'src');
const TEST_FILE = /\.test\.(?:ts|tsx)$/;

/** Every `.ts`/`.tsx` file under a directory, sorted. */
function walkSources(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walkSources(full));
    else if (/\.(?:ts|tsx)$/.test(entry.name)) files.push(full);
  }
  return files.sort();
}

/** Every text file this repository owns, for the package-name scan. */
const SCANNED_EXTENSIONS = /\.(?:ts|tsx|mjs|js|json|md|css|html)$/;
const SKIPPED_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'dist-smoke',
  'coverage',
  'coverage.local',
  'target',
  '.git',
  '.worktree',
]);

function walkRepository(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
      files.push(...walkRepository(join(directory, entry.name)));
    } else if (SCANNED_EXTENSIONS.test(entry.name)) {
      files.push(join(directory, entry.name));
    }
  }
  return files.sort();
}

function lineOf(file, node) {
  return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}

/**
 * Every reference to a matching module in one source, classified.
 *
 * A compiler parse rather than a regex: an import clause, an export clause, a
 * side-effect import and a dynamic import are different nodes, and only the
 * parser can tell `import type` from `import`.
 *
 * A reference is `{ kind, line }` where kind is one of `import-type`,
 * `import`, `import-side-effect`, `export-type`, `export`, `dynamic-import`,
 * `require`.
 */
export function moduleReferences(source, fileName = 'source.ts', matches = () => false) {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const references = [];

  const visit = (node) => {
    if (
      ts.isImportDeclaration(node)
      && ts.isStringLiteral(node.moduleSpecifier)
      && matches(node.moduleSpecifier.text)
    ) {
      const kind = node.importClause === undefined
        ? 'import-side-effect'
        : node.importClause.isTypeOnly
          ? 'import-type'
          : 'import';
      references.push({ kind, line: lineOf(file, node) });
    }
    if (
      ts.isExportDeclaration(node)
      && node.moduleSpecifier !== undefined
      && ts.isStringLiteral(node.moduleSpecifier)
      && matches(node.moduleSpecifier.text)
    ) {
      references.push({ kind: node.isTypeOnly ? 'export-type' : 'export', line: lineOf(file, node) });
    }
    if (ts.isCallExpression(node)) {
      const [argument] = node.arguments;
      if (argument !== undefined && ts.isStringLiteral(argument) && matches(argument.text)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          references.push({ kind: 'dynamic-import', line: lineOf(file, node) });
        } else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
          references.push({ kind: 'require', line: lineOf(file, node) });
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(file);
  return references;
}

const isAiModule = (specifier) => specifier === 'ai';
const isReactModule = (specifier) => specifier === 'react'
  || specifier === 'react-dom'
  || specifier.startsWith('react/')
  || specifier.startsWith('react-dom/');

/** Every `ai` reference that is not an `import type`: the rule's violation set. */
export function findAiValueImports(source, fileName = 'source.ts') {
  return moduleReferences(source, fileName, isAiModule).filter((reference) => reference.kind !== 'import-type');
}

/** Every React or React DOM reference in one source. */
export function findReactImports(source, fileName = 'source.ts') {
  return moduleReferences(source, fileName, isReactModule);
}

function read(file) {
  return readFileSync(file, 'utf8');
}

const packageJson = JSON.parse(read(join(root, 'package.json')));
const sourceFiles = walkSources(sourceRoot);
const productionSources = sourceFiles.filter((file) => !TEST_FILE.test(file));

/** Every dependency section of `package.json`, as `{ section, name }` pairs. */
function packageEntries() {
  const sections = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ];
  const entries = [];
  for (const section of sections) {
    for (const [name, version] of Object.entries(packageJson[section] ?? {})) {
      entries.push({ section, name, version });
    }
  }
  return entries;
}

test('[c1] `ai` is not a runtime dependency and no AI SDK package can enter one', () => {
  for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    const declared = packageEntries().filter((entry) => entry.section === section);
    assert.deepEqual(
      declared.filter((entry) => entry.name === 'ai' || entry.name.startsWith('@ai-sdk/')),
      [],
      `${section} must name neither ai nor an @ai-sdk/* package`,
    );
  }
});

test('[c1] `ai` is pinned to exactly 6.0.237 in devDependencies', () => {
  assert.equal(packageJson.devDependencies?.ai, '6.0.237', 'the type-only source is pinned, not ranged');
});

test('[c2] every non-test source references `ai` with `import type` only', () => {
  const violations = productionSources.flatMap((file) => findAiValueImports(read(file), file)
    .map((reference) => `${relative(root, file)}:${reference.line} (${reference.kind})`));
  assert.deepEqual(violations, [], 'a runtime import of ai would ship its parser and schema runtime');

  // The rule is not vacuous: the type-only source is actually read somewhere.
  const typeImports = productionSources.filter((file) => moduleReferences(read(file), file, isAiModule)
    .some((reference) => reference.kind === 'import-type'));
  assert.deepEqual(
    typeImports.map((file) => relative(root, file)).sort(),
    [join('src', 'lib', 'chat', 'types.ts')],
    'the chunk vocabulary is the only production reader of ai, and it is an `import type`',
  );
});

test('[c3] the chat core is framework-free and useAgentChat is the one React seam', () => {
  const chatCoreFiles = [
    ...walkSources(join(sourceRoot, 'lib', 'chat')),
    join(sourceRoot, 'lib', 'chat-approvals.ts'),
    join(sourceRoot, 'store', 'chatStore.ts'),
  ].filter((file) => !TEST_FILE.test(file));
  assert.ok(chatCoreFiles.length >= 6, 'the chat core files are discovered, not listed by hand');

  for (const file of chatCoreFiles) {
    assert.deepEqual(
      findReactImports(read(file), file),
      [],
      `${relative(root, file)} is pure TypeScript and must not import React`,
    );
  }

  const seam = join(sourceRoot, 'hooks', 'useAgentChat.ts');
  assert.ok(findReactImports(read(seam), seam).length > 0, 'useAgentChat is the seam and reads React');

  // Among the chat-named modules outside the components and the page, the hook
  // is the only one that depends on React at all.
  const chatNamedProductionFiles = productionSources
    .filter((file) => /chat/i.test(relative(root, file)))
    .filter((file) => !relative(root, file).includes(join('components', 'stylist')))
    .filter((file) => !relative(root, file).includes(join('pages', 'stylist')))
    // The shell's `Ask Stylist` entry is UI chrome, not chat plumbing: it renders
    // a `NavLink` and owns the `Ctrl+/` listener, so it is a React module by
    // construction, like the two chat surfaces excluded above.
    .filter((file) => !relative(root, file).includes(join('layouts', 'shell', 'ChatEntry.tsx')));
  assert.deepEqual(
    chatNamedProductionFiles
      .filter((file) => findReactImports(read(file), file).length > 0)
      .map((file) => relative(root, file)),
    [relative(root, seam)],
    'only the hook may be a React module among the chat core files',
  );
});

test('[c4] no AI SDK React binding and no assistant-ui package appears anywhere', () => {
  const names = packageEntries().map((entry) => entry.name);
  assert.deepEqual(names.filter((name) => name.startsWith('@ai-sdk/')), [], 'no @ai-sdk/* package is declared');
  assert.deepEqual(
    names.filter((name) => name === '@ai-sdk/react' || name.startsWith('@assistant-ui/')),
    [],
    'no AI SDK React binding and no assistant-ui package is declared',
  );

  // This file names the packages it forbids, so it is the one file exempt from
  // its own scan; every other file this repository owns is read.
  const self = fileURLToPath(import.meta.url);
  for (const file of walkRepository(root)) {
    if (file === self) continue;
    const text = read(file);
    assert.equal(text.includes('@assistant-ui/'), false, `${relative(root, file)} must not name assistant-ui`);
    assert.equal(
      text.includes('@ai-sdk/react'),
      false,
      `${relative(root, file)} must not name the AI SDK React binding`,
    );
  }
});

test('[c5] the boundary predicates are not vacuous', () => {
  // The allowed shape stays allowed...
  assert.deepEqual(findAiValueImports("import type { UIMessageChunk } from 'ai';"), []);
  // ...and each forbidden shape is reported.
  assert.equal(findAiValueImports("import { uiMessageChunkSchema } from 'ai';").length, 1);
  assert.equal(findAiValueImports("import * as ai from 'ai';").length, 1);
  assert.equal(findAiValueImports("import 'ai';").length, 1);
  assert.equal(findAiValueImports("export { uiMessageChunkSchema } from 'ai';").length, 1);
  assert.equal(findAiValueImports("export type { UIMessageChunk } from 'ai';").length, 1);
  assert.equal(findAiValueImports("const ai = await import('ai');").length, 1);
  assert.equal(findAiValueImports("const ai = require('ai');").length, 1);

  // The React predicate is the other half of the same proof. A type-only import
  // of React is still a React dependency for a module that must be framework
  // free, so the predicate reports it.
  assert.equal(findReactImports("import type { ReactNode } from 'react';").length, 1);
  assert.equal(findReactImports("import { useState } from 'react';").length, 1);
  assert.equal(findReactImports("import { createRoot } from 'react-dom/client';").length, 1);
  assert.equal(findReactImports("const React = await import('react');").length, 1);
});
