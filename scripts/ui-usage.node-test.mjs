import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
assert.ifError(config.error);
const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const relativePath = (file) => relative(root, file).replaceAll('\\', '/');
const isSurface = (file) => /^src\/(pages|layouts)\//.test(file);
const isUi = (file) => file.startsWith('src/components/ui/');
const isAssistant = (file) => /^src\/components\/assistant-ui\/(elements|utils)\//.test(file);

function inspectModule(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const imports = new Set();
  let hasJsx = false;
  function visit(node) {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
      hasJsx = true;
    } else if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;
      const bindings = clause?.namedBindings ?? clause?.exportClause;
      if (clause?.isTypeOnly || (!clause?.name && bindings?.elements?.length
        && bindings.elements.every((element) => element.isTypeOnly))) return;
      if (node.moduleSpecifier) imports.add(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node)) {
      const [target] = node.arguments;
      if (target && ts.isStringLiteralLike(target) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) {
        imports.add(target.text);
      }
    } else if (ts.isImportEqualsDeclaration(node) && !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) {
      imports.add(node.moduleReference.expression.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { imports, renders: hasJsx || (file.endsWith('.ts') && imports.has('react')) };
}

// Resolve the app's aliases, extensions and index barrels using its actual TS
// configuration, restricting the resolver to the production source inventory.
function dependencyGraph(files, read) {
  const graph = new Map();
  const renderers = new Set();
  for (const file of files) {
    if (/(^|\/)(?:tests?|__tests__)\/|\.(?:test|spec|d)\.[^.]+$/.test(file)) continue;
    graph.set(file, new Set());
  }
  const host = { fileExists: (path) => graph.has(relativePath(path)), readFile: () => undefined };
  for (const [file, edges] of graph) {
    const { imports, renders } = inspectModule(file, read(file));
    // Pure data registries and adapters under pages/layouts remain in the
    // graph. Only files rendering UI must themselves reach a component.
    if (isSurface(file) && renders) renderers.add(file);
    for (const name of imports) {
      if (!name.startsWith('.') && !name.startsWith('@/')) continue;
      const { resolvedModule } = ts.resolveModuleName(name, join(root, file), options, host);
      if (resolvedModule) edges.add(relativePath(resolvedModule.resolvedFileName));
    }
  }
  return { graph, renderers };
}

function reachable(graph, entries) {
  const visited = new Set(entries);
  // Set iteration also visits newly added entries and terminates on cycles.
  for (const file of visited) {
    for (const dependency of graph.get(file)) visited.add(dependency);
  }
  return visited;
}

function audit({ graph, renderers }) {
  const files = [...graph.keys()];
  const consumers = new Map(files.map((file) => [file, new Set()]));
  for (const [file, dependencies] of graph) {
    for (const dependency of dependencies) consumers.get(dependency).add(file);
  }
  const shared = files.filter((file) => isUi(file) || file.startsWith('src/components/assistant-ui/'));
  const usesUi = reachable(consumers, shared);
  const usedByAssistant = reachable(graph, files.filter(isAssistant));
  // A page which is never imported by the app cannot make a UI component live.
  const inApp = reachable(graph, ['src/main.tsx']);
  return {
    missingUi: [...renderers].filter((file) => !usesUi.has(file)),
    reverseImports: files.filter((file) => isSurface(file) && usedByAssistant.has(file)),
    unusedUi: files.filter((file) => isUi(file) && !inApp.has(file)),
  };
}

const sources = globSync('src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}', { cwd: root })
  .map((file) => file.replaceAll('\\', '/')).sort();
const production = dependencyGraph(sources, (file) => readFileSync(join(root, file), 'utf8'));
const results = audit(production);

test('every page and layout renderer transitively depends on shadcn or assistant-ui', () => {
  assert.ok(production.renderers.size > 0);
  assert.deepEqual(results.missingUi, []);
});

test('assistant-ui elements and utilities cannot depend on pages or layouts', () => {
  assert.ok([...production.graph.keys()].some(isAssistant));
  assert.deepEqual(results.reverseImports, []);
});

test('every shadcn module is reachable from src/main.tsx through production value imports', () => {
  assert.ok([...production.graph.keys()].some(isUi));
  assert.deepEqual(results.unusedUi, []);
});

test('the graph follows lazy routes, aliases, mixed imports and cyclic barrels, ignoring tests and types', () => {
  const sources = {
    'src/main.tsx': `void import('@/pages/Live'); import './example.spec';`,
    'src/pages/Live.tsx': `import { type Props, Card } from '../widgets'; export default () => <Card />;`,
    'src/widgets/index.ts': `export * from './card'; export { type Props } from '@/components/ui/unused';`,
    'src/widgets/card.ts': `import './index'; export { Card } from '@/components/ui/card';`,
    'src/components/ui/card.tsx': '',
    'src/components/ui/unused.tsx': '',
    'src/pages/Detached.tsx': `import '@/components/ui/unused';`,
    'src/example.spec.ts': `import '@/components/ui/unused';`,
    'src/pages/Live.test.tsx': 'const view = <button />;',
    'src/layouts/Adapter.ts': `import type { ReactNode } from 'react';`,
    'src/layouts/TypeOnly.tsx': `import { type Card } from '@/components/ui/card'; const view = <main />;`,
    'src/pages/Unstyled.ts': `import { createElement } from 'react'; export const view = createElement('div');`,
    'src/components/assistant-ui/elements/chat.tsx': `import type { T } from '@/pages/Live'; import '@/wrapper';`,
    'src/wrapper.ts': `export * from '@/layouts/Adapter';`,
    'src/components/assistant-ui/utils/helper.ts': `void import('@/pages/Detached');`,
  };
  assert.deepEqual(audit(dependencyGraph(Object.keys(sources), (file) => sources[file])), {
    missingUi: ['src/layouts/TypeOnly.tsx', 'src/pages/Unstyled.ts'],
    reverseImports: ['src/pages/Detached.tsx', 'src/layouts/Adapter.ts'],
    unusedUi: ['src/components/ui/unused.tsx'],
  });
});
