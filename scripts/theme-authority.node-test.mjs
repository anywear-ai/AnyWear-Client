// The theme in src/index.css is the official shadcn 4.24.1 base-nova default
// (issue #487 AC2): no token value may be edited and no app colour may return.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const css = readFileSync(join(root, 'src', 'index.css'), 'utf8');

function relativeImport(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null;
  return normalize(join(dirname(fromFile), specifier)).replaceAll('\\', '/');
}

/** Every app-owned stylesheet reachable from the browser entry, in import order. */
function cssImportClosure(entry = 'src/main.tsx') {
  const visited = [];
  const pending = new Set();
  function visitCss(file) {
    const clean = relative(root, file).replaceAll('\\', '/');
    if (pending.has(clean)) return;
    pending.add(clean);
    const source = readFileSync(join(root, clean), 'utf8');
    for (const match of source.matchAll(/@import\s+["']([^"']+\.css)["']/g)) {
      const target = relativeImport(clean, match[1]);
      if (target !== null) visitCss(target);
    }
    visited.push(clean);
  }
  const entrySource = readFileSync(join(root, entry), 'utf8');
  for (const match of entrySource.matchAll(/import\s+["']([^"']+\.css)["']/g)) {
    const target = relativeImport(entry, match[1]);
    if (target !== null) visitCss(target);
  }
  return visited;
}

function vendoredSourceText() {
  let text = '';
  function walk(directory) {
    for (const name of readdirSync(join(root, directory))) {
      const relativePath = `${directory}/${name}`;
      if (statSync(join(root, relativePath)).isDirectory()) walk(relativePath);
      else if (/\.(ts|tsx)$/.test(name)) text += `${readFileSync(join(root, relativePath), 'utf8')}\n`;
    }
  }
  walk('src/components/ui');
  walk('src/components/assistant-ui');
  return text;
}

/** Top-level blocks of the app's small mobile sheet, prelude and body split at depth 0. */
function topLevelCssBlocks(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  const blocks = [];
  let index = 0;
  while (index < clean.length) {
    const open = clean.indexOf('{', index);
    if (open < 0) break;
    const prelude = clean.slice(index, open).trim();
    let depth = 0;
    let close = -1;
    for (let cursor = open; cursor < clean.length; cursor += 1) {
      if (clean[cursor] === '{') depth += 1;
      if (clean[cursor] === '}') {
        depth -= 1;
        if (depth === 0) { close = cursor; break; }
      }
    }
    assert.ok(close > open, `mobile CSS block is closed: ${prelude}`);
    blocks.push({ prelude, body: clean.slice(open + 1, close) });
    index = close + 1;
  }
  return blocks;
}

function mobileCssBody(mobileText) {
  const clean = mobileText.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  const geometry = topLevelCssBlocks(clean).find(
    (block) => block.prelude === '@media (any-pointer: coarse), (width < 768px)',
  );
  assert.ok(geometry, 'mobile geometry block is width- and coarse-pointer-scoped (#520)');
  // #520 adds only the app-owned transition/press rules at the top level. Every
  // official-anchor geometry rule stays inside the one phone geometry block.
  const preludes = topLevelCssBlocks(clean).map((block) => block.prelude);
  assert.deepEqual(preludes, [
    '@keyframes anywear-screen-forward',
    '@keyframes anywear-screen-back',
    '.anywear-screen-forward',
    '.anywear-screen-back',
    '@media (prefers-reduced-motion: reduce)',
    '@media (any-pointer: coarse), (width < 768px)',
  ]);
  const reduced = topLevelCssBlocks(clean).find(
    (block) => block.prelude === '@media (prefers-reduced-motion: reduce)',
  );
  for (const selector of mobileSelectors(reduced.body)) {
    assert.ok(selector.startsWith('.anywear-'), `reduced-motion rule is app-owned: ${selector}`);
  }
  return geometry.body;
}

function mobileSelectors(body) {
  const selectors = [];
  const pattern = /([^{}]+)\{[^{}]*\}/g;
  for (const match of body.matchAll(pattern)) {
    for (const selector of match[1].split(',').map((part) => part.trim()).filter(Boolean)) {
      selectors.push(selector.replace(/\s+/g, ' '));
    }
  }
  return selectors;
}

function missingMobileAnchors(mobileText, sourceText) {
  const body = mobileCssBody(mobileText);
  const missing = [];
  for (const selector of mobileSelectors(body)) {
    assert.ok(
      selector.startsWith('[data-slot=') || selector.startsWith('.aui-'),
      `mobile selector is anchored on an official hook: ${selector}`,
    );
    assert.ok(!selector.includes(':has('), `mobile selector has no :has dependency: ${selector}`);
    assert.notEqual(selector, '[data-slot="button"]', 'no blanket official button restyle');
  }
  for (const match of body.matchAll(/\[data-slot="([^"]+)"\]/g)) {
    if (!sourceText.includes(`data-slot="${match[1]}"`)) missing.push(`data-slot="${match[1]}"`);
  }
  for (const match of body.matchAll(/\.(aui-[a-z0-9-]+)/g)) {
    if (!sourceText.includes(match[1])) missing.push(`.${match[1]}`);
  }
  if (!body.includes('button[aria-label="Close zoomed image"]')) missing.push('Close zoomed image button');
  if (!sourceText.includes('aria-label="Close zoomed image"')) missing.push('official aria-label="Close zoomed image"');
  if (!sourceText.includes('data-slot="image-zoom-overlay"')) missing.push('official data-slot="image-zoom-overlay"');
  return [...new Set(missing)];
}

function block(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `${selector} exists`);
  const open = css.indexOf('{', start);
  const close = css.indexOf('\n}', open);
  assert.ok(close > open, `${selector} is closed`);
  return css.slice(open + 1, close);
}

function tokens(body) {
  const map = new Map();
  for (const match of body.matchAll(/^\s*(--[a-z0-9-]+):\s*([^;]+);/gm)) map.set(match[1], match[2].trim());
  return map;
}

const LIGHT = {
  '--background': 'oklch(1 0 0)',
  '--foreground': 'oklch(0.145 0 0)',
  '--card': 'oklch(1 0 0)',
  '--card-foreground': 'oklch(0.145 0 0)',
  '--popover': 'oklch(1 0 0)',
  '--popover-foreground': 'oklch(0.145 0 0)',
  '--primary': 'oklch(0.205 0 0)',
  '--primary-foreground': 'oklch(0.985 0 0)',
  '--secondary': 'oklch(0.97 0 0)',
  '--secondary-foreground': 'oklch(0.205 0 0)',
  '--muted': 'oklch(0.97 0 0)',
  '--muted-foreground': 'oklch(0.556 0 0)',
  '--accent': 'oklch(0.97 0 0)',
  '--accent-foreground': 'oklch(0.205 0 0)',
  '--destructive': 'oklch(0.577 0.245 27.325)',
  '--border': 'oklch(0.922 0 0)',
  '--input': 'oklch(0.922 0 0)',
  '--ring': 'oklch(0.708 0 0)',
  '--chart-1': 'oklch(0.87 0 0)',
  '--chart-2': 'oklch(0.556 0 0)',
  '--chart-3': 'oklch(0.439 0 0)',
  '--chart-4': 'oklch(0.371 0 0)',
  '--chart-5': 'oklch(0.269 0 0)',
  '--radius': '0.625rem',
  '--sidebar': 'oklch(0.985 0 0)',
  '--sidebar-foreground': 'oklch(0.145 0 0)',
  '--sidebar-primary': 'oklch(0.205 0 0)',
  '--sidebar-primary-foreground': 'oklch(0.985 0 0)',
  '--sidebar-accent': 'oklch(0.97 0 0)',
  '--sidebar-accent-foreground': 'oklch(0.205 0 0)',
  '--sidebar-border': 'oklch(0.922 0 0)',
  '--sidebar-ring': 'oklch(0.708 0 0)',
};

const DARK = {
  '--background': 'oklch(0.145 0 0)',
  '--foreground': 'oklch(0.985 0 0)',
  '--card': 'oklch(0.205 0 0)',
  '--card-foreground': 'oklch(0.985 0 0)',
  '--popover': 'oklch(0.205 0 0)',
  '--popover-foreground': 'oklch(0.985 0 0)',
  '--primary': 'oklch(0.922 0 0)',
  '--primary-foreground': 'oklch(0.205 0 0)',
  '--secondary': 'oklch(0.269 0 0)',
  '--secondary-foreground': 'oklch(0.985 0 0)',
  '--muted': 'oklch(0.269 0 0)',
  '--muted-foreground': 'oklch(0.708 0 0)',
  '--accent': 'oklch(0.269 0 0)',
  '--accent-foreground': 'oklch(0.985 0 0)',
  '--destructive': 'oklch(0.704 0.191 22.216)',
  '--border': 'oklch(1 0 0 / 10%)',
  '--input': 'oklch(1 0 0 / 15%)',
  '--ring': 'oklch(0.556 0 0)',
  '--chart-1': 'oklch(0.87 0 0)',
  '--chart-2': 'oklch(0.556 0 0)',
  '--chart-3': 'oklch(0.439 0 0)',
  '--chart-4': 'oklch(0.371 0 0)',
  '--chart-5': 'oklch(0.269 0 0)',
  '--sidebar': 'oklch(0.205 0 0)',
  '--sidebar-foreground': 'oklch(0.985 0 0)',
  '--sidebar-primary': 'oklch(0.488 0.243 264.376)',
  '--sidebar-primary-foreground': 'oklch(0.985 0 0)',
  '--sidebar-accent': 'oklch(0.269 0 0)',
  '--sidebar-accent-foreground': 'oklch(0.985 0 0)',
  '--sidebar-border': 'oklch(1 0 0 / 10%)',
  '--sidebar-ring': 'oklch(0.556 0 0)',
};

test('the theme tokens are exactly the shadcn 4.24.1 base-nova defaults', () => {
  const light = tokens(block(':root'));
  const dark = tokens(block('.dark'));
  assert.deepEqual(Object.fromEntries(light), LIGHT);
  assert.deepEqual(Object.fromEntries(dark), DARK);
});

test('the generated imports and custom variants are the official ones', () => {
  for (const line of [
    '@import "tailwindcss";',
    '@import "tw-animate-css";',
    '@import "shadcn/tailwind.css";',
    '@import "@fontsource-variable/geist";',
    '@import "tw-shimmer";',
    '@custom-variant dark (&:is(.dark *));',
    '@custom-variant data-open (&:where([data-state="open"], [data-open]:not([data-open="false"])));',
    '@custom-variant data-closed (&:where([data-state="closed"], [data-closed]:not([data-closed="false"])));',
  ]) {
    assert.ok(css.includes(line), `index.css keeps ${line}`);
  }
  const theme = block('@theme inline');
  assert.match(theme, /--font-heading: var\(--font-sans\);/);
  assert.match(theme, /--font-sans: 'Geist Variable', sans-serif;/);
  assert.match(theme, /@keyframes collapsible-down/);
  assert.match(theme, /@keyframes collapsible-up/);
  // Every colour/radius token maps to the default root variables; none is a literal.
  for (const match of theme.matchAll(/--(?:color|radius)-[a-z0-9-]+:\s*([^;]+);/g)) {
    assert.match(match[1], /^(?:var\(--[a-z0-9-]+\)|calc\(var\(--radius\) \* [0-9.]+\))$/);
  }
  const base = block('@layer base');
  assert.match(base, /@apply border-border outline-ring\/50;/);
  assert.match(base, /@apply bg-background text-foreground;/);
  assert.match(base, /@apply font-sans;/);
});

test('no custom palette, deprecated app colour or override of the body theme remains', () => {
  assert.doesNotMatch(css, /\b(?:indigo|slate|zinc|stone|emerald|violet|purple|fuchsia|rose)-[0-9]{2,3}\b/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.match(css, /--color-primary:\s+var\(--primary\);/);
  // The pre-#487 body font/background block is gone: the generated @layer base
  // supplies it from the default tokens.
  assert.doesNotMatch(css, /font-family:\s*Inter/);
  // The app-owned CSS is only the password reveal and touch sections, outside
  // the generated theme.
  const themeEnd = css.indexOf('\n}\n', css.indexOf('@layer base'));
  const appCss = css.slice(themeEnd);
  assert.match(appCss, /input\[type="password"\]::-ms-reveal/);
  assert.match(appCss, /touch-action:\s*manipulation;/);
  assert.match(appCss, /overscroll-behavior-y:\s*contain;/);
  assert.doesNotMatch(appCss, /@theme|:root|--primary|--background/);
});

test('the full CSS import closure keeps index.css first and scans the one mobile sheet', () => {
  const closure = cssImportClosure();
  assert.equal(closure[0], 'src/index.css');
  assert.ok(closure.indexOf('src/mobile/mobile.css') > closure.indexOf('src/index.css'));
  for (const file of closure) {
    const text = readFileSync(join(root, file), 'utf8');
    assert.doesNotMatch(text, /env\(\s*safe-area-inset/i, `${file} has no CSS safe-area authority`);
    assert.doesNotMatch(text, /visualViewport|interactive-widget|keyboard-inset/i, `${file} has no keyboard-offset authority`);
  }
  const mobile = readFileSync(join(root, 'src/mobile/mobile.css'), 'utf8');
  assert.doesNotMatch(mobile, /(?:^|[;{\s])--[a-z0-9-]+\s*:/m, 'mobile sheet declares no custom properties or theme tokens');
  assert.doesNotMatch(mobile, /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\s*\(/, 'mobile sheet has no raw colours');
  mobileCssBody(mobile);
});

test('every mobile coarse-pointer anchor exists in the pinned official sources', () => {
  const mobile = readFileSync(join(root, 'src/mobile/mobile.css'), 'utf8');
  const source = vendoredSourceText();
  assert.deepEqual(missingMobileAnchors(mobile, source), []);
  const selectors = mobileSelectors(mobileCssBody(mobile));
  assert.ok(selectors.includes('[data-slot="image-zoom-overlay"] button[aria-label="Close zoomed image"]'));
  assert.ok(selectors.some((selector) => selector.includes('.aui-assistant-action-bar-root')
    && selector.includes('button')), 'every visible phone assistant action-bar button is sized');
  assert.ok(selectors.some((selector) => selector.includes('.aui-user-action-bar-root')
    && selector.includes('button')), 'every visible phone earlier-user action is sized');
  assert.ok(!selectors.some((selector) => selector.includes(':last-child')
    && (selector.includes('aui-button-icon') || selector.includes('aui-user-action-edit'))),
  'action-bar sizing does not depend on a last-child position');
  assert.ok(!selectors.some((selector) => selector.includes('reply-status')), 'no reply-status selector dependency');
  // Anchor regression: a rename in upstream makes the guard name the missing hook.
  const tampered = source.replaceAll('aui-image-zoom-trigger', 'aui-image-zoom-renamed');
  assert.ok(missingMobileAnchors(mobile, tampered).includes('.aui-image-zoom-trigger'));
});
