import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

test('ESLint checks the customized Stylist thread but ignores vendored assistant-ui files', async () => {
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  const eslint = new ESLint({ cwd });
  const elements = join(cwd, 'src/components/assistant-ui/elements');
  const thread = join(elements, 'thread.aui.tsx');
  const vendored = join(elements, 'markdown-text.tsx');

  assert.ok(existsSync(thread));
  assert.ok(existsSync(vendored));
  assert.equal(await eslint.isPathIgnored(thread), false, 'the thread contains application code');
  const config = await eslint.calculateConfigForFile(thread);
  assert.ok(Object.keys(config?.rules ?? {}).length > 0, 'the thread needs configured rules');
  const page = await eslint.calculateConfigForFile('src/pages/stylist/StylistPage.tsx');
  assert.deepEqual(config.rules, page.rules, 'apply the same rules as the Stylist page');
  assert.equal(await eslint.isPathIgnored(vendored), true, 'leave registry Markdown verbatim');
});
