// The chat surface's dependency and layering boundaries, as source assertions.
//
// Issue #460 replaces the bespoke stack with `assistant-ui` over AG-UI, so the
// claims this file enforces changed with it. Each claim is checked against the
// real tree, and every predicate is fed a source that must violate it, so a
// predicate that stopped detecting fails here instead of passing silently.
//
//   [c1] `ai` and `@ai-sdk/*` are gone from every dependency section AND cannot
//        be resolved; the three chat packages are declared.
//   [c2] the transcript renders through assistant-ui primitives, and nothing
//        folds a stream: no fold module, no run machine, no hand-copied list.
//   [c3] the framework-free core seam is the app-owned adapter, and React lives
//        only in components and pages.
//   [c4] no hand-copied wire union: `@ag-ui/core` is the one vocabulary, reached
//        through `@ag-ui/client`'s published re-export.
//   [c5] the predicates are not vacuous.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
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

const isAiModule = (specifier) => specifier === 'ai' || specifier.startsWith('@ai-sdk/');
const isReactModule = (specifier) => specifier === 'react'
  || specifier === 'react-dom'
  || specifier.startsWith('react/')
  || specifier.startsWith('react-dom/');
const isAssistantUiModule = (specifier) => specifier.startsWith('@assistant-ui/');
const isAgUiModule = (specifier) => specifier === '@ag-ui/client' || specifier === '@ag-ui/core';
const isLocalWireModule = (specifier) => /(?:^|\/)lib\/chat\/(?:types|wire|events)$/.test(specifier);

/**
 * Every `ai` or `@ai-sdk/*` reference, in **every** form, including `import type`.
 *
 * The previous stack allowed `import type` because `ai` was a type-only source.
 * It is gone from both repositories now, so a type import is a violation too:
 * a type that names a deleted package fails the build, and `pnpm typecheck`
 * would be the only thing that noticed.
 */
export function findForbiddenAiImports(source, fileName = 'source.ts') {
  return moduleReferences(source, fileName, isAiModule);
}

/** Every React or React DOM reference in one source. */
export function findReactImports(source, fileName = 'source.ts') {
  return moduleReferences(source, fileName, isReactModule);
}

/** Every assistant-ui reference in one source. */
export function findAssistantUiImports(source, fileName = 'source.ts') {
  return moduleReferences(source, fileName, isAssistantUiModule);
}

/** Every AG-UI vocabulary import in one source. */
export function findAgUiImports(source, fileName = 'source.ts') {
  return moduleReferences(source, fileName, isAgUiModule);
}

/** Every import of a local module that would be a copied wire vocabulary. */
export function findLocalWireImports(source, fileName = 'source.ts') {
  return moduleReferences(source, fileName, isLocalWireModule);
}

/**
 * The AG-UI event-name families a hand-copied wire union would list.
 *
 * A fold's first artefact is an array of event-kind strings. Nothing in this
 * repository needs one — `@ag-ui/client`'s `EventType` is the enumeration — so an
 * array of three or more protocol event names is the detectable shape of the
 * union this rewrite deletes.
 */
const EVENT_KIND_PREFIX = /^(?:RUN_|TEXT_MESSAGE_|TOOL_CALL_|REASONING_|SUBAGENT_|STATE_|MESSAGES_|STEP_|ACTIVITY_)/;
const MIN_KIND_LIST_LENGTH = 3;

/**
 * Every array literal that lists three or more AG-UI event kinds.
 *
 * The rule is deliberately about the *shape* rather than about a name: a copied
 * union, a whitelist and a validator table all take this form, and none of them
 * can be told apart from a fold's table by its identifier.
 */
export function findEventKindLists(source, fileName = 'source.ts') {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lists = [];

  const visit = (node) => {
    if (ts.isArrayLiteralExpression(node)) {
      const kinds = node.elements.filter(
        (element) => ts.isStringLiteral(element) && EVENT_KIND_PREFIX.test(element.text),
      );
      if (kinds.length >= MIN_KIND_LIST_LENGTH) lists.push({ count: kinds.length, line: lineOf(file, node) });
    }
    ts.forEachChild(node, visit);
  };

  visit(file);
  return lists;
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

const entryFor = (name) => packageEntries().find((entry) => entry.name === name);

test('[c1] `ai` and `@ai-sdk/*` are declared nowhere, and the lockfile resolves no `ai`', () => {
  assert.deepEqual(
    packageEntries().filter((entry) => entry.name === 'ai' || entry.name.startsWith('@ai-sdk/')),
    [],
    'no dependency section may name ai or an @ai-sdk/* package',
  );

  // The lockfile is the other half of "removed": a package nobody declares can
  // still be resolved as an optional peer, and `ai` is exactly that (an optional
  // peer of `assistant-stream` and `assistant-cloud`). `pnpm-workspace.yaml`
  // turns peer auto-install off so it is not resolved at all.
  const lockfile = read(join(root, 'pnpm-lock.yaml'));
  assert.equal(
    /^\s{2}ai@/m.test(lockfile),
    false,
    'the lockfile must resolve no ai version, not even as an optional peer',
  );
  const importerStart = lockfile.indexOf('\n  .:\n');
  const packagesStart = lockfile.indexOf('\npackages:\n');
  assert.ok(importerStart > 0 && packagesStart > importerStart, 'the lockfile has the expected shape');
  const importer = lockfile.slice(importerStart, packagesStart);
  assert.equal(/^\s+ai:/m.test(importer), false, 'the root importer must not request ai');

  assert.equal(
    existsSync(join(root, 'node_modules', 'ai')),
    false,
    'the installed tree must not contain the ai package',
  );

  const offenders = walkRepository(root)
    .filter((file) => file !== fileURLToPath(import.meta.url))
    .filter((file) => /\b(?:from|require\()\s*['"]ai['"]/.test(read(file)))
    .map((file) => relative(root, file));
  assert.deepEqual(offenders, [], 'no file this repository owns may import the ai package');
});

test('[c1] no module constructs the assistant-cloud client', () => {
  // `@assistant-ui/react` re-exports `AssistantCloud` and the cloud thread-list
  // adapter, and `assistant-cloud` is a hosted service. The build gate proves its
  // code does not reach the bundle; this proves nothing ever asks for it, so a
  // future change cannot start contacting it without failing here first.
  //
  // Three files must name the package to police it, and they are the exemption:
  // this test, the bundle gate that searches for its code, and the network
  // boundary test that proves the surface talks to nothing else.
  const cloudNames = /assistant-cloud|AssistantCloud|useCloudThreadList|CloudFileAttachmentAdapter/;
  const police = new Set([
    fileURLToPath(import.meta.url),
    join(root, 'scripts', 'assert-chat-bundle-boundary.mjs'),
    join(sourceRoot, 'lib', 'chat', 'network-boundary.test.ts'),
  ]);
  const offenders = walkRepository(root)
    .filter((file) => !police.has(file))
    .filter((file) => cloudNames.test(read(file)))
    .map((file) => relative(root, file));
  assert.deepEqual(offenders, [], 'no file this repository owns may name the assistant-cloud client');
});

test('[c1] the three chat packages are declared, with the adapter pinned exactly', () => {
  assert.ok(entryFor('@assistant-ui/react') !== undefined, '@assistant-ui/react is a declared dependency');
  assert.ok(entryFor('@ag-ui/client') !== undefined, '@ag-ui/client is a declared dependency');

  const adapter = entryFor('@assistant-ui/react-ag-ui');
  assert.ok(adapter !== undefined, '@assistant-ui/react-ag-ui is a declared dependency');
  // ADR-0045 §10 mitigation 1: the 0.1.x adapter is pinned, never ranged.
  assert.equal(adapter.version, '0.1.15', 'the 0.1.x AG-UI adapter is pinned exactly');
  assert.equal(adapter.section, 'dependencies', 'the chat stack is a runtime dependency, not a dev one');
});

test('[c2] the transcript is the official vendored Thread, not an app-drawn fold', () => {
  for (const deleted of [
    join('src', 'lib', 'chat', 'fold.ts'),
    join('src', 'lib', 'chat', 'run-machine.ts'),
    join('src', 'lib', 'chat', 'types.ts'),
    join('src', 'hooks', 'useAgentChat.ts'),
    join('src', 'lib', 'chat-approvals.ts'),
    // #487 Path A: the app-owned chat components and the app approval UI are gone.
    join('src', 'components', 'stylist', 'MessageList.tsx'),
    join('src', 'components', 'stylist', 'AssistantMessage.tsx'),
    join('src', 'components', 'stylist', 'UserMessage.tsx'),
    join('src', 'components', 'stylist', 'ChatInput.tsx'),
    join('src', 'components', 'stylist', 'ChatMarkdown.tsx'),
    join('src', 'components', 'stylist', 'markdownBlocks.ts'),
    join('src', 'components', 'stylist', 'EmptyState.tsx'),
    join('src', 'components', 'stylist', 'ThinkingBlock.tsx'),
    join('src', 'components', 'stylist', 'TypingIndicator.tsx'),
    join('src', 'components', 'stylist', 'ToolCallCard.tsx'),
    join('src', 'components', 'stylist', 'ApprovalCard.tsx'),
  ]) {
    assert.equal(existsSync(join(root, deleted)), false, `${deleted} was deleted by the AG-UI rewrite`);
  }

  const page = read(join(sourceRoot, 'pages', 'stylist', 'StylistPage.tsx'));
  assert.ok(
    findAgUiRuntimeImports(page).length > 0,
    'the page mounts the AG-UI runtime from @assistant-ui/react-ag-ui',
  );
  assert.match(page, /AssistantRuntimeProvider/, 'the page supplies the runtime to the primitives');
  assert.match(
    page,
    /from '\.\.\/\.\.\/components\/stylist\/StylistThread'/,
    'the page mounts the app-owned official-primitive Thread composition (#521)',
  );
  // #521: the phone ActionBars come from the official documented `autohide`
  // prop on an app-owned composition of the same official primitives, never a
  // CSS-unhidden bar or a vendor edit. Desktop keeps `not-last`; phone `never`.
  const appThread = read(join(sourceRoot, 'components', 'stylist', 'StylistThread.tsx'));
  assert.match(appThread, /ThreadPrimitive\.Root/, 'the app-owned Thread uses the official root');
  assert.match(appThread, /ThreadPrimitive\.Messages/, 'the app-owned Thread uses official Messages');
  assert.match(appThread, /ActionBarPrimitive\.Edit asChild/, 'earlier-user Edit is the official action');
  assert.match(appThread, /autohide=\{isPhone \|\| focusWithin \? "never" : "not-last"\}/, 'ActionBars use the official autohide prop');
  // Parity guard: apart from the phone `never` prop and the desktop focus-within
  // override of that same documented prop, the app-owned composition is
  // byte-for-byte the official Thread.
  const officialThread = read(join(sourceRoot, 'components', 'assistant-ui', 'elements', 'thread.aui.tsx'));
  const focusBlock = [
    '      tabIndex={isPhone ? undefined : 0}',
    '      onFocusCapture={() => setActionBarFocusWithin(true)}',
    '      onBlurCapture={(event) => {',
    '        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {',
    '          setActionBarFocusWithin(false);',
    '        }',
    '      }}',
    '',
  ].join('\n');
  const normalizedAppThread = appThread
    .replace('import { DESKTOP_MEDIA_QUERY, useAppMode } from "@/mobile/widthPolicy";\n', '')
    .replaceAll(/^[ \t]*\/\/ #521:.*\n/gm, '')
    .replaceAll(/^[ \t]*\/\/ Desktop keeps the official hover\/focus reveal.*\n/gm, '')
    .replaceAll(/^[ \t]*\/\/ Earlier-user Edit is reached.*\n/gm, '')
    .replaceAll(/^[ \t]*\/\/ with phone `autohide="never"`; desktop keeps.*\n/gm, '')
    .replaceAll(/^[ \t]*const isPhone = useAppMode\(\) === "phone";\n/gm, '')
    .split('  const [actionBarFocusWithin, setActionBarFocusWithin] = useState(false);\n').join('')
    .split('  const messageRootRef = useRef<HTMLDivElement | null>(null);\n').join('')
    .split('      ref={messageRootRef}\n').join('')
    .split([
      '  useLayoutEffect(() => {',
      '    if (!actionBarFocusWithin) return undefined;',
      '    const desktop = window.matchMedia(DESKTOP_MEDIA_QUERY);',
      '    const clearIfFocusLeft = () => {',
      '      const root = messageRootRef.current;',
      '      if (root && !root.contains(document.activeElement)) setActionBarFocusWithin(false);',
      '    };',
      '    let timer: number | undefined;',
      '    const clearOnPhone = () => {',
      '      if (desktop.matches) return;',
      '      clearIfFocusLeft();',
      '      if (timer !== undefined) window.clearTimeout(timer);',
      '      timer = window.setTimeout(clearIfFocusLeft, 0);',
      '    };',
      '    desktop.addEventListener("change", clearOnPhone);',
      '    return () => {',
      '      desktop.removeEventListener("change", clearOnPhone);',
      '      if (timer !== undefined) window.clearTimeout(timer);',
      '    };',
      '  }, [actionBarFocusWithin]);',
      '',
    ].join('\n')).join('')
    .split(focusBlock).join('')
    .split(' focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background').join('')
    .split('<AssistantActionBar focusWithin={actionBarFocusWithin} />').join('<AssistantActionBar />')
    .split('<UserActionBar focusWithin={actionBarFocusWithin} />').join('<UserActionBar />')
    .split('const AssistantActionBar: FC<{ focusWithin: boolean }> = ({ focusWithin }) => {').join('const AssistantActionBar: FC = () => {')
    .split('const UserActionBar: FC<{ focusWithin: boolean }> = ({ focusWithin }) => {').join('const UserActionBar: FC = () => {')
    .split('autohide={isPhone || focusWithin ? "never" : "not-last"}').join('autohide="not-last"');
  assert.equal(
    normalizedAppThread,
    officialThread,
    'the app-owned Thread differs from the official composition only in the phone autohide and desktop focus-within seams',
  );
  // #500 registers the attachment adapter and the app-owned data renderer.
  // #508 uses the documented `AssistantMessage` composition prop so the
  // Refresh action can carry the validated whole-reply reloadTarget through
  // the public `message.reload({ runConfig })` seam and the I+B pending
  // selector can use the one pending-root slot; its app-owned component
  // composes the same official primitives and vendored elements. Every other
  // transcript, message, tool and approval slot stays the official default,
  // and no vendored official file is edited.
  assert.match(
    page,
    /<Thread autoFocus=\{false\} components=\{threadComponents\} \/>/,
    'the official Thread renders the whole conversation with the official defaults',
  );
  assert.match(
    page,
    /const threadComponents = useMemo\(\(\) => \(\{\s*ComposerExtra: StylistComposerStatus,\s*AssistantMessage: StylistAssistantMessage,\s*TaskGroup: StylistTaskGroup,\s*\}\), \[\]\);/,
    'only the ComposerExtra and approved AssistantMessage composition slots are supplied',
  );
  assert.doesNotMatch(
    page,
    /(?:Welcome|Indicator|ToolFallback|ToolGroup|ReasoningGroup)\s*:/,
    'no other transcript or approval component is overridden (#500, #508, #509)',
  );
  assert.doesNotMatch(page, /ApprovalCard|InterruptCards|ToolCallCard|ChatInput|MessageList/, 'no app-drawn chat component remains');

  const transcript = read(join(sourceRoot, 'components', 'assistant-ui', 'elements', 'thread.aui.tsx'));
  assert.match(transcript, /ThreadPrimitive\.Messages/, 'the official Thread lists messages via ThreadPrimitive.Messages');
  assert.match(transcript, /MessagePrimitive\.GroupedParts/, 'the official Thread renders MessagePrimitive.GroupedParts');
  assert.match(transcript, /ToolFallback/, 'the official Thread renders the official ToolFallback');

  // No production source lists event kinds: a fold's table would be the first
  // artefact of a hand-written chunk vocabulary.
  const copiedLists = productionSources
    .flatMap((file) => findEventKindLists(read(file), file)
      .map((list) => `${relative(root, file)}:${list.line} (${list.count} kinds)`));
  assert.deepEqual(copiedLists, [], 'no production source declares its own protocol event-kind list');
});

/** Every reference to the AG-UI runtime hook, which is what makes a page a chat surface. */
function findAgUiRuntimeImports(source) {
  return source.match(/useAgUiRuntime/g) ?? [];
}

test('[c3] the framework-free core seam is agent-adapter.ts, and React lives only in components and pages', () => {
  const chatCoreFiles = [
    ...walkSources(join(sourceRoot, 'lib', 'chat')),
    join(sourceRoot, 'store', 'chatStore.ts'),
  ].filter((file) => !TEST_FILE.test(file));
  assert.ok(chatCoreFiles.length >= 4, 'the chat core files are discovered, not listed by hand');

  const adapter = join(sourceRoot, 'lib', 'chat', 'agent-adapter.ts');
  assert.ok(existsSync(adapter), 'agent-adapter.ts is the app-owned AbstractAgent subclass');
  assert.ok(
    moduleReferences(read(adapter), adapter, (specifier) => specifier === '@ag-ui/client').length > 0,
    'the adapter extends the AG-UI client agent',
  );

  for (const file of chatCoreFiles) {
    assert.deepEqual(
      findReactImports(read(file), file),
      [],
      `${relative(root, file)} is pure TypeScript and must not import React`,
    );
  }

  // Among the chat-named modules outside the components and the page, none
  // depends on React at all: the runtime, the transcript and the composer are
  // the only React in the surface.
  const chatNamedProductionFiles = productionSources
    .filter((file) => /chat|stylist/i.test(relative(root, file)))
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
    [],
    'only the components and the page may be React modules',
  );

  // ...and they are, so the exclusion above is a fact about the tree rather
  // than an empty set that would satisfy the assertion vacuously.
  const page = join(sourceRoot, 'pages', 'stylist', 'StylistPage.tsx');
  assert.ok(findReactImports(read(page), page).length > 0, 'the page is a React module');
  const thread = join(sourceRoot, 'components', 'assistant-ui', 'elements', 'thread.aui.tsx');
  assert.ok(findAssistantUiImports(read(thread), thread).length > 0, 'the official Thread reads assistant-ui primitives');
});

test('[c4] the only wire vocabulary is @ag-ui/core, reached through @ag-ui/client', () => {
  const require = createRequire(join(root, 'package.json'));
  const clientEntry = require.resolve('@ag-ui/client');
  const clientPackage = JSON.parse(
    read(join(dirname(clientEntry), '..', 'package.json')),
  );
  assert.ok(
    Object.keys(clientPackage.dependencies ?? {}).includes('@ag-ui/core'),
    '@ag-ui/client depends on @ag-ui/core, so its published types are that package',
  );
  assert.match(
    read(clientEntry.replace(/index\.js$/, 'index.d.ts')),
    /export \* from "@ag-ui\/core"/,
    '@ag-ui/client re-exports @ag-ui/core, so one import names the one vocabulary',
  );

  for (const file of productionSources) {
    const text = read(file);
    assert.deepEqual(
      findLocalWireImports(text, file),
      [],
      `${relative(root, file)} must not import a local wire vocabulary module`,
    );
    assert.deepEqual(
      moduleReferences(text, file, (specifier) => specifier === '@ag-ui/core'),
      [],
      `${relative(root, file)} imports the vocabulary through @ag-ui/client, the one declared dependency`,
    );
    assert.deepEqual(
      findEventKindLists(text, file),
      [],
      `${relative(root, file)} declares no hand-copied event-kind list`,
    );
  }

  // The vocabulary is actually used, so the rule above is not a rule about
  // files that could equally have imported nothing.
  const adapter = join(sourceRoot, 'lib', 'chat', 'agent-adapter.ts');
  assert.ok(
    findAgUiImports(read(adapter), adapter).length > 0,
    'the adapter imports the protocol types from @ag-ui/client',
  );
});

test('[c5] the boundary predicates are not vacuous', () => {
  // [c1]: every forbidden form is reported, including the one the old rule allowed.
  assert.equal(findForbiddenAiImports("import type { UIMessageChunk } from 'ai';").length, 1);
  assert.equal(findForbiddenAiImports("import { uiMessageChunkSchema } from 'ai';").length, 1);
  assert.equal(findForbiddenAiImports("import * as ai from 'ai';").length, 1);
  assert.equal(findForbiddenAiImports("import 'ai';").length, 1);
  assert.equal(findForbiddenAiImports("export { uiMessageChunkSchema } from 'ai';").length, 1);
  assert.equal(findForbiddenAiImports("export type { UIMessageChunk } from 'ai';").length, 1);
  assert.equal(findForbiddenAiImports("const ai = await import('ai');").length, 1);
  assert.equal(findForbiddenAiImports("const ai = require('ai');").length, 1);
  assert.equal(findForbiddenAiImports("import { z } from '@ai-sdk/provider';").length, 1);
  assert.deepEqual(findForbiddenAiImports("import { something } from 'ai-not';"), []);

  // [c3]: a type-only React import is still a React dependency for a module that
  // must be framework free, so the predicate reports it.
  assert.equal(findReactImports("import type { ReactNode } from 'react';").length, 1);
  assert.equal(findReactImports("import { useState } from 'react';").length, 1);
  assert.equal(findReactImports("import { createRoot } from 'react-dom/client';").length, 1);
  assert.equal(findReactImports("const React = await import('react');").length, 1);

  // [c2]/[c4]: a copied event-kind list is found, and a list of ordinary strings
  // is not, so the predicate is about protocol vocabulary rather than arrays.
  assert.equal(findEventKindLists("const KINDS = ['RUN_STARTED', 'TEXT_MESSAGE_START', 'TOOL_CALL_START'];").length, 1);
  assert.deepEqual(findEventKindLists("const SIZES = ['small', 'medium', 'large'];"), []);
  assert.deepEqual(findEventKindLists("const ONE = ['RUN_STARTED', 'not-a-kind'];"), []);

  // [c4]: a local wire module import is found.
  assert.equal(findLocalWireImports("import { WIRE_EVENT_KINDS } from '../lib/chat/types';").length, 1);
  assert.deepEqual(findLocalWireImports("import { x } from '../lib/chat/interrupts';"), []);
});
