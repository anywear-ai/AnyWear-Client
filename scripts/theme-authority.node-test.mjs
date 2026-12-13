import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const cli = import.meta.resolve('shadcn');
// Use the pinned generator's own CSS parser, including in pnpm's isolated layout.
const { parse } = createRequire(cli)('postcss');
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const palette = /\b(?:bg|text|border|divide|ring|outline|shadow|accent|caret|fill|stroke|decoration|placeholder|from|via|to)(?:-[a-z]+)*-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+)\b/;
const literalColor = /#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})(?![\da-z])|(?<![a-z])(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color)\(/i;
const darkMode = /(?:^|\s)dark(?:$|\s)|prefers-color-scheme\s*:\s*dark\b/;

test('the shadcn generator and base-nova neutral preset are pinned', () => {
  const version = '4.24.1';
  assert.equal(JSON.parse(read('package.json')).devDependencies.shadcn, version);
  assert.equal(JSON.parse(readFileSync(new URL('../package.json', cli), 'utf8')).version, version);
  const config = JSON.parse(read('components.json'));
  assert.equal(config.style, 'base-nova');
  assert.equal(config.tailwind.baseColor, 'neutral');
  assert.equal(config.tailwind.cssVariables, true);
  assert.equal(config.tailwind.css, 'src/index.css');
  const stylesheets = globSync(['*.css', 'src/**/*.css', 'public/**/*.css'], { cwd: root });
  assert.deepEqual(stylesheets.map((file) => file.replaceAll('\\', '/')), ['src/index.css']);
  // Without this selector Tailwind enables dark utilities from the OS setting.
  const variants = [];
  parse(read('src/index.css')).walkAtRules('custom-variant', (node) => {
    if (/^dark\b/.test(node.params)) variants.push(node.params);
  });
  assert.deepEqual(variants, ['dark (&:is(.dark *))']);
});

function themeBlocks(css) {
  const blocks = {};
  const document = parse(css.replaceAll('\r\n', '\n'));
  // Preserve the entire generated block, including nested @keyframes and spacing.
  // Only checkout line endings may differ between platforms.
  document.each((node) => {
    const key = node.type === 'atrule' ? `@${node.name} ${node.params}` : node.selector;
    if ([':root', '.dark', '@theme inline'].includes(key)) {
      assert.ok(!Object.hasOwn(blocks, key), `duplicate ${key} block`);
      blocks[key] = node.toString();
      node.remove();
    }
  });
  assert.deepEqual(Object.keys(blocks).sort(), ['.dark', ':root', '@theme inline']);

  // The remaining non-theme rules cannot introduce a second token source.
  document.walk((node) => {
    if (node.type === 'decl') {
      const line = node.source.start.line;
      assert.doesNotMatch(node.prop, /^--/, `custom token outside theme on line ${line}`);
      assert.doesNotMatch(node.value, literalColor, `hardcoded color outside theme on line ${line}`);
    } else if (node.type === 'atrule' && node.name === 'apply') {
      assert.doesNotMatch(node.params, palette, `palette utility on line ${node.source.start.line}`);
      assert.doesNotMatch(node.params, literalColor, `arbitrary color on line ${node.source.start.line}`);
    } else if (node.type === 'atrule' && node.name === 'media') {
      assert.doesNotMatch(node.params, darkMode, 'dark media query');
    }
  });
  return blocks;
}

test('the three theme blocks match the upstream default verbatim', () => {
  // Recapture independently with shadcn@4.24.1 on a clean Vite/Tailwind v4
  // stylesheet with two-space indentation. Use `init --preset base-nova`, then
  // `add @assistant-ui/thread` (its tool-group supplies the two keyframes).
  // Store only the three raw blocks as text so the fixture stays out of the app.
  const expected = themeBlocks(read('scripts/fixtures/shadcn-4.24.1-base-nova.css.txt'));
  const actual = themeBlocks(read('src/index.css'));
  for (const key of Object.keys(expected)) assert.equal(actual[key], expected[key], key);
});

test('nested animation changes and trailing tokens are visible, unrelated rules are ignored', () => {
  const css = ':root {} .dark {} @theme inline { @keyframes slide { from { --start: 1 } to { height: 0 } } --x: 1; }';
  const expected = themeBlocks(css);
  assert.deepEqual(themeBlocks(`${css} input { color: inherit }`), expected);
  assert.notDeepEqual(themeBlocks(css.replace('height: 0', 'height: 1px')), expected);
  assert.notDeepEqual(themeBlocks(css.replace('--start: 1', '--start: 2')), expected);
  assert.notDeepEqual(themeBlocks(css.replace('--x: 1', '--x: 2')), expected);
  assert.throws(() => themeBlocks(`${css} :root {}`), /duplicate :root/);
  assert.throws(() => themeBlocks(`${css} body { --background: red; }`), /custom token/);
  assert.throws(() => themeBlocks(`${css} @layer base { body { --radius: 0; } }`), /custom token/);
  assert.throws(() => themeBlocks(`${css} body { color: #777; }`), /hardcoded color/);
  assert.throws(() => themeBlocks(`${css} body { @apply bg-rose-500; }`), /palette utility/);
  assert.throws(() => themeBlocks(`${css} body { @apply shadow-[0_0_4px_rgb(0_0_0)]; }`), /arbitrary color/);
  assert.throws(() => themeBlocks(`${css} @media (prefers-color-scheme: dark) {}`), /dark media query/);
});

function styleViolations(file, text) {
  const appComponent = /^src\/(?:pages|layouts|components)\//.test(file)
    && !/^src\/components\/(?:ui|assistant-ui)\//.test(file);
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const issues = [];
  function report(node, reason) {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    issues.push(`${file}:${line + 1} ${reason}`);
  }
  function visit(node) {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      if (darkMode.test(node.text)) report(node, 'dark mode activation');
      if (appComponent) {
        const color = node.text.match(palette) ?? node.text.match(literalColor);
        if (color) report(node, `hardcoded color ${color[0]}`);
      }
    }
    if (appComponent && (ts.isJsxAttribute(node) || ts.isPropertyAssignment(node)
      || ts.isShorthandPropertyAssignment(node)) && node.name.text === 'style') {
      report(node, 'inline style');
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return issues;
}

test('app components use theme colors without inline styling and the client stays light', () => {
  const issues = [];
  for (const path of globSync('src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}', { cwd: root })) {
    const file = path.replaceAll('\\', '/');
    if (/(^|\/)(?:tests?|__tests__)\/|\.(?:test|spec|d)\.[^.]+$/.test(file)) continue;
    issues.push(...styleViolations(file, read(file)));
  }
  assert.doesNotMatch(read('index.html'), /[\s'"`]dark[\s'"`]|prefers-color-scheme\s*:\s*dark\b/);
  assert.deepEqual(issues.sort(), []);
});

test('style checks detect palette variants, arbitrary colors, style props and dark activation', () => {
  const file = 'src/pages/Example.tsx';
  const example = `// An issue number like #123 is not CSS.
    const styles = ['focus:ring-offset-indigo-500/30', 'bg-white', 'text-[#f9fafb]', 'rgb(1 2 3)', 'oklch(1 0 0)'];
    const button = <button style={{ margin: 0 }} className={\`border-gray-100 \${state}\`} />;
    document.documentElement.classList.add('dark');`;
  assert.equal(styleViolations(file, example).length, 8);
  assert.deepEqual(styleViolations('src/components/ui/button.tsx', example), [
    'src/components/ui/button.tsx:4 dark mode activation',
  ]);
  assert.deepEqual(styleViolations(file, '<Card className="bg-background dark:text-foreground" />'), []);
});
