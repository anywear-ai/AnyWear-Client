import eslint from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    // Orval output is validated by regeneration and TypeScript compilation.
    // `dist-smoke` and the Rust build target are build output, not source; a
    // Tauri codegen step emits a JS asset under `src-tauri/target`.
    ignores: [
      'dist/**',
      'dist-smoke/**',
      'src-tauri/target/**',
      'src/api/**',
      'src/components/ui/**',
      // Ignore only verbatim registry files. The customized thread and new files stay linted.
      'src/components/assistant-ui/elements/collapsible-root.tsx',
      'src/components/assistant-ui/elements/file.tsx',
      'src/components/assistant-ui/elements/image.tsx',
      'src/components/assistant-ui/elements/markdown-text.tsx',
      'src/components/assistant-ui/elements/media-player.tsx',
      'src/components/assistant-ui/elements/reasoning.aui.tsx',
      'src/components/assistant-ui/elements/reasoning.tsx',
      'src/components/assistant-ui/elements/surfaces.tsx',
      'src/components/assistant-ui/elements/tool-fallback.aui.tsx',
      'src/components/assistant-ui/elements/tool-group.aui.tsx',
      'src/components/assistant-ui/elements/tooltip-icon-button.tsx',
      'src/components/assistant-ui/utils/href.ts',
      'src/components/assistant-ui/utils/useIsomorphicLayoutEffect.ts',
    ],
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      eslint.configs.recommended,
      ...tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
  },
  {
    // Test doubles occasionally need to cross deliberately untyped boundaries.
    files: ['**/*.test.{ts,tsx}', 'browser/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    // Playwright fixtures name their callback argument `use`; browser mocks patch readonly APIs.
    files: ['browser/**/*.ts'],
    rules: {
      '@typescript-eslint/ban-ts-comment': 'off',
      'react-hooks/rules-of-hooks': 'off',
    },
  },
  {
    // #356: `.mjs` scripts carried no rules before this block; the block puts the
    // module's read policy on both script directories the deleted census scanned.
    files: ['.github/scripts/**/*.mjs', 'scripts/**/*.mjs'],
    ignores: ['scripts/created-run-read.mjs', '**/*.node-test.mjs'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/^repos\\/[^/]+\\/[^/]+\\/actions\\/runs\\/(?:[^/]+)?$/]',
          message: 'Call readCreatedRunById() from scripts/created-run-read.mjs: the module owns the 404 retry, the identity check and the failure message.',
        },
        {
          selector: 'TemplateElement[value.raw=/repos\\/$/] ~ TemplateElement[value.raw="/actions/runs/"]:nth-last-child(2) ~ TemplateElement[value.raw=""]:last-child',
          message: 'Call readCreatedRunById() from scripts/created-run-read.mjs: the module owns the 404 retry, the identity check and the failure message.',
        },
        {
          selector: 'TemplateElement[value.raw=/^repos\\/[^/]+\\/[^/]+\\/actions\\/runs\\/(?:[^/]+)?$/]:nth-last-child(2) ~ TemplateElement[value.raw=""]:last-child',
          message: 'Call readCreatedRunById() from scripts/created-run-read.mjs: the module owns the 404 retry, the identity check and the failure message.',
        },
        {
          selector: 'TemplateElement[value.raw=/^repos\\/[^/]+\\/[^/]+\\/actions\\/runs\\/[^/]+$/]:first-child:last-child',
          message: 'Call readCreatedRunById() from scripts/created-run-read.mjs: the module owns the 404 retry, the identity check and the failure message.',
        },
      ],
    },
  },
);
