// Issue #487 acceptance gate (AC1 / AC9): production UI is composed from the
// vendored official components. This static check runs in `pnpm test:scripts`
// and fails on:
//   * `className` or `style` props on a component imported from
//     `@/components/ui/*` (named, aliased, namespace, or relative imports);
//   * raw relative JSX controls (`<button>`, `<input>`, `<select>`, `<textarea>`,
//     `<option>`, `<optgroup>`, `<dialog>`), including those hidden in a
//     `render` prop, except a genuinely hidden native file input opened by an
//     official Button (AC1's one allowed native-input case);
//   * raw controls built with `createElement('button')`-style calls;
//   * direct `@base-ui/react/*` imports bypassing the vendored `src/components/ui`
//     wrapper layer.
//
// Deliberately outside this gate: vendored official UI files, the official
// assistant-ui closure, test/fixture code, generated API code and `src/test`.
// Plain structural wrappers (`div`/`section`/`ul`/`form`/`label` and images) may
// carry layout classes; they are not controls.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));

const RAW_CONTROL_TAGS = new Set([
  'button',
  'input',
  'select',
  'textarea',
  'option',
  'optgroup',
  'dialog',
]);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(?:ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function isProductionUiFile(file) {
  const normalized = relative(root, file).replaceAll('\\', '/');
  return normalized.startsWith('src/')
    && !normalized.startsWith('src/api/')
    && !normalized.startsWith('src/components/ui/')
    && !normalized.startsWith('src/components/assistant-ui/')
    && !normalized.startsWith('src/test/')
    && !/\.test\.(?:ts|tsx)$/.test(normalized)
    && !/\.d\.ts$/.test(normalized);
}

const appFiles = walk(join(root, 'src')).filter(isProductionUiFile);

/** Whether an import specifier points at the vendored shadcn `ui` files. */
function isOfficialUiModule(specifier, fileName) {
  if (specifier.startsWith('@/components/ui/')) return true;
  if (!specifier.startsWith('.')) return false;
  const fromDirectory = dirname(join(root, fileName));
  const uiDirectory = join(root, 'src', 'components', 'ui');
  const target = resolve(fromDirectory, specifier);
  const relativeToUi = relative(uiDirectory, target).replaceAll('\\', '/');
  return relativeToUi !== '' && !relativeToUi.startsWith('..') && !relativeToUi.includes('/../');
}

/**
 * Official component bindings in one module, plus direct Base UI imports that
 * would bypass the vendored layer.
 */
function officialImports(sourceFile, fileName) {
  const named = new Set();
  const namespaces = new Set();
  const directPrimitiveImports = [];
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const specifier = statement.moduleSpecifier.text;
    if (specifier === '@base-ui/react' || specifier.startsWith('@base-ui/react/')) {
      const line = sourceFile.getLineAndCharacterOfPosition(statement.getStart(sourceFile)).line + 1;
      directPrimitiveImports.push({ file: fileName, line, specifier });
    }
    if (!isOfficialUiModule(specifier, fileName)) continue;
    const clause = statement.importClause;
    if (clause?.name) named.add(clause.name.text);
    const bindings = clause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) named.add(element.name.text);
    } else if (bindings && ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
    }
  }
  return { named, namespaces, directPrimitiveImports };
}

function jsxTag(node, sourceFile) {
  if (ts.isIdentifier(node)) return { simple: node.text, display: node.text };
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && ts.isIdentifier(node.name)) {
    return { namespace: node.expression.text, member: node.name.text, display: node.getText(sourceFile) };
  }
  if (ts.isJsxNamespacedName(node)) {
    return { simple: node.getText(sourceFile), display: node.getText(sourceFile) };
  }
  return { simple: null, display: node.getText(sourceFile) };
}

/** AC1's one allowed native-input exception: a hidden file input. */
function isAllowedHiddenFileInput(attributes) {
  let typeIsFile = false;
  let hidden = false;
  for (const property of attributes.properties) {
    if (!ts.isJsxAttribute(property)) continue;
    const name = property.name.getText();
    if (name === 'hidden') {
      hidden = property.initializer === undefined
        || (ts.isStringLiteral(property.initializer))
        || !ts.isJsxExpression(property.initializer)
        || property.initializer.expression === undefined
        || (ts.isIdentifier(property.initializer.expression) && property.initializer.expression.text === 'true')
        || (ts.isLiteralExpression(property.initializer.expression) && property.initializer.expression.text !== 'false');
    }
    if (name !== 'type' || property.initializer === undefined) continue;
    if (ts.isStringLiteral(property.initializer)) typeIsFile = property.initializer.text === 'file';
    else if (ts.isJsxExpression(property.initializer) && property.initializer.expression
      && ts.isStringLiteral(property.initializer.expression)) {
      typeIsFile = property.initializer.expression.text === 'file';
    }
  }
  for (const property of attributes.properties) {
    if (!ts.isJsxAttribute(property)) continue;
    if (property.name.getText() !== 'className' || property.initializer === undefined) continue;
    if (ts.isStringLiteral(property.initializer) && property.initializer.text.split(/\s+/).includes('hidden')) {
      hidden = true;
    }
  }
  return typeIsFile && hidden;
}

function rawCreateElementCall(node) {
  if (!ts.isCallExpression(node)) return null;
  const callee = node.expression;
  const name = ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)
      ? callee.name.text
      : null;
  if (name !== 'createElement' || node.arguments.length === 0) return null;
  const first = node.arguments[0];
  if (ts.isStringLiteral(first) && RAW_CONTROL_TAGS.has(first.text)) return first.text;
  return null;
}

/** Analyze one source for AC1/AC9 static violations. */
export function analyzeSource(file, text) {
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const { named, namespaces, directPrimitiveImports } = officialImports(sourceFile, file);
  const styleOverrides = [];
  const rawControls = [];
  let officialUsages = 0;

  const lineOf = (node) => sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = jsxTag(node.tagName, sourceFile);
      const official = (tag.simple !== null && named.has(tag.simple))
        || (tag.namespace !== undefined && namespaces.has(tag.namespace));
      if (official) {
        officialUsages += 1;
        for (const property of node.attributes.properties) {
          if (!ts.isJsxAttribute(property)) continue;
          const prop = property.name.getText(sourceFile);
          if (prop === 'className' || prop === 'style') {
            styleOverrides.push({ file, line: lineOf(node), tag: tag.display, prop });
          }
        }
      }
      if (tag.simple !== null && RAW_CONTROL_TAGS.has(tag.simple)
        && !(tag.simple === 'input' && isAllowedHiddenFileInput(node.attributes))) {
        rawControls.push({ file, line: lineOf(node), tag: tag.simple, form: 'jsx' });
      }
    }
    if (ts.isCallExpression(node)) {
      const tag = rawCreateElementCall(node);
      if (tag !== null) rawControls.push({ file, line: lineOf(node), tag, form: 'createElement' });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { officialUsages, styleOverrides, rawControls, directPrimitiveImports };
}

test('production UI passes the AC1/AC9 static boundary gate', () => {
  const styleOverrides = [];
  const rawControls = [];
  const directPrimitiveImports = [];
  let officialUsages = 0;
  for (const file of appFiles) {
    const result = analyzeSource(relative(root, file).replaceAll('\\', '/'), readFileSync(file, 'utf8'));
    officialUsages += result.officialUsages;
    styleOverrides.push(...result.styleOverrides);
    rawControls.push(...result.rawControls);
    directPrimitiveImports.push(...result.directPrimitiveImports);
  }
  assert.ok(officialUsages > 100, `expected broad official-control usage, saw ${officialUsages} official tags`);
  assert.deepEqual(
    styleOverrides.map(({ file, line, tag, prop }) => `${file}:${line} <${tag}> ${prop}`),
    [],
    'official controls are composed with props only; put layout classes on a plain wrapper',
  );
  assert.deepEqual(
    rawControls.map(({ file, line, tag, form }) => `${file}:${line} <${tag}> (${form})`),
    [],
    'visible controls must come from the official components; only a hidden native file input is allowed',
  );
  assert.deepEqual(
    directPrimitiveImports.map(({ file, line, specifier }) => `${file}:${line} ${specifier}`),
    [],
    'UI primitives come through src/components/ui; do not bypass the vendored official layer',
  );
});

test('the gate catches aliased and namespace official imports with className/style', () => {
  const source = [
    "import { Button as OfficialButton, Card } from '@/components/ui/button';",
    "import * as DialogUI from '@/components/ui/dialog';",
    'const view = () => (',
    '  <Card>',
    '    <OfficialButton className="w-full">Go</OfficialButton>',
    '    <DialogUI.Button style={{ width: 10 }}>Open</DialogUI.Button>',
    '    <OfficialButton variant="outline">Ok</OfficialButton>',
    '  </Card>',
    ');',
  ].join('\n');
  const result = analyzeSource('src/sample.tsx', source);
  assert.equal(result.officialUsages, 4);
  assert.deepEqual(result.styleOverrides.map(({ line, tag, prop }) => ({ line, tag, prop })), [
    { line: 5, tag: 'OfficialButton', prop: 'className' },
    { line: 6, tag: 'DialogUI.Button', prop: 'style' },
  ]);
});

test('the gate catches raw JSX controls, including a raw render target, and createElement', () => {
  const source = [
    "import { Item } from '@/components/ui/item';",
    'const view = () => (',
    '  <div>',
    '    <button type="button" onClick={() => {}}>Go</button>',
    '    <Item render={<button type="button" />}>Card</Item>',
    '    <select value="a" onChange={() => {}}><option value="a">A</option></select>',
    '    <textarea />',
    '    <dialog open />',
    '  </div>',
    ');',
    'const procedural = () => document.createElement("button");',
  ].join('\n');
  const result = analyzeSource('src/sample.tsx', source);
  assert.deepEqual(result.rawControls.map(({ line, tag, form }) => ({ line, tag, form })), [
    { line: 4, tag: 'button', form: 'jsx' },
    { line: 5, tag: 'button', form: 'jsx' },
    { line: 6, tag: 'select', form: 'jsx' },
    { line: 6, tag: 'option', form: 'jsx' },
    { line: 7, tag: 'textarea', form: 'jsx' },
    { line: 8, tag: 'dialog', form: 'jsx' },
    { line: 11, tag: 'button', form: 'createElement' },
  ]);
  // A non-control DOM creation (canvas for image preparation) stays allowed.
  assert.deepEqual(analyzeSource('src/sample.tsx', 'const c = document.createElement("canvas");').rawControls, []);
});

test('the gate allows only a hidden native file input and rejects a visible one', () => {
  const hidden = analyzeSource('src/sample.tsx', 'const view = () => <input type="file" hidden onChange={() => {}} />;');
  assert.deepEqual(hidden.rawControls, []);
  const hiddenClass = analyzeSource('src/sample.tsx', 'const view = () => <input type="file" className="hidden" onChange={() => {}} />;');
  assert.deepEqual(hiddenClass.rawControls, []);
  const visible = analyzeSource('src/sample.tsx', 'const view = () => <input type="file" onChange={() => {}} />;');
  assert.equal(visible.rawControls.length, 1);
  const text = analyzeSource('src/sample.tsx', 'const view = () => <input type="text" hidden />;');
  assert.equal(text.rawControls.length, 1);
});

test('the gate rejects direct Base UI primitive imports that bypass src/components/ui', () => {
  const result = analyzeSource('src/sample.tsx', "import { Button } from '@base-ui/react/button';\n");
  assert.deepEqual(result.directPrimitiveImports.map(({ line, specifier }) => ({ line, specifier })), [
    { line: 1, specifier: '@base-ui/react/button' },
  ]);
});
