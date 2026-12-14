// Issue #487 review guard: application code composes official controls with
// data/behaviour props only. No `className` or inline `style` may be passed to a
// component imported from `@/components/ui/*`; layout belongs on plain wrappers.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(?:ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const appFiles = walk(join(root, 'src')).filter((file) => {
  const normalized = relative(root, file).replaceAll('\\', '/');
  return !normalized.startsWith('src/api/')
    && !normalized.startsWith('src/components/ui/')
    && !normalized.startsWith('src/components/assistant-ui/')
    && !normalized.startsWith('src/test/')
    && !/\.test\.(?:ts|tsx)$/.test(normalized);
});

/** Local names imported from the official shadcn generator output. */
function officialImports(sourceFile) {
  const names = new Set();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!statement.moduleSpecifier.text.startsWith('@/components/ui/')) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) names.add(element.name.text);
    }
  }
  return names;
}

/** Every official-control JSX opening with a forbidden styling prop. */
export function styleOverrides(file, text) {
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const official = officialImports(sourceFile);
  const overrides = [];
  let officialUsages = 0;
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(sourceFile);
      if (official.has(tag)) {
        officialUsages += 1;
        for (const property of node.attributes.properties) {
          if (!ts.isJsxAttribute(property)) continue;
          const name = property.name.getText(sourceFile);
          if (name === 'className' || name === 'style') {
            const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
            overrides.push({ file, line, tag, prop: name });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { overrides, officialUsages };
}

test('no application module passes className or style to an official component', () => {
  const overrides = [];
  let usages = 0;
  for (const file of appFiles) {
    const result = styleOverrides(relative(root, file), readFileSync(file, 'utf8'));
    usages += result.officialUsages;
    overrides.push(...result.overrides);
  }
  assert.ok(usages > 50, `expected broad official-control usage, saw ${usages} tags`);
  assert.deepEqual(
    overrides.map(({ file, line, tag, prop }) => `${file}:${line} <${tag}> ${prop}`),
    [],
    'official controls are composed with props only; put layout classes on a plain wrapper',
  );
});

test('the review guard itself catches a className or style override', () => {
  const source = [
    "import { Button, Card } from '@/components/ui/button';",
    'const view = () => (',
    '  <Card><Button className="w-full" style={{ width: 10 }}>Go</Button><Button variant="outline">Ok</Button></Card>',
    ');',
  ].join('\n');
  const result = styleOverrides('sample.tsx', source);
  assert.equal(result.officialUsages, 3);
  assert.deepEqual(result.overrides.map(({ line, tag, prop }) => ({ line, tag, prop })), [
    { line: 3, tag: 'Button', prop: 'className' },
    { line: 3, tag: 'Button', prop: 'style' },
  ]);
});
