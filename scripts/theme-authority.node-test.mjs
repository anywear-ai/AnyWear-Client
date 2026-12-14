// The theme in src/index.css is the official shadcn 4.24.1 base-nova default
// (issue #487 AC2): no token value may be edited and no app colour may return.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const css = readFileSync(join(root, 'src', 'index.css'), 'utf8');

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
