import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // `.test` is the gitignored scratch area for audio and one-off analysis
  // scripts; nothing in it ships or is imported.
  {
    ignores: [
      'dist',
      'node_modules',
      'apm_modules',
      'coverage',
      'playwright-report',
      'test-results',
      '.test',
      // The real-browser harness keeps a persistent Chrome profile here, and
      // Chrome's own bundled extensions are not ours to lint.
      '.browser-profile',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2023,
      globals: { ...globals.browser, ...globals.worker },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },

  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },

  /**
   * Architectural boundary: the separation engine is a standalone, publishable
   * package. It must never reach back into the React application, so that it
   * stays framework-agnostic and independently testable.
   */
  {
    files: ['packages/separator/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'react',
                'react-dom',
                'zustand',
                '@/*',
                '**/src/features/*',
                '**/src/state/*',
              ],
              message:
                '@stemina/separator must stay framework-agnostic: no application or UI imports.',
            },
          ],
        },
      ],
    },
  },

  {
    files: ['*.config.{ts,js}', 'scripts/**/*.{ts,js,mjs}'],
    languageOptions: { globals: globals.node },
    rules: {
      // Build scripts report to a terminal; that is their whole output.
      'no-console': 'off',
    },
  },

  /**
   * The talk deck in `public/talk/` is a classic browser script on purpose. It
   * has no build step and relative paths so it opens over `file://` from a
   * laptop with no network, which rules out ES modules.
   */
  {
    files: ['public/**/*.js'],
    languageOptions: {
      ecmaVersion: 2020,
      sourceType: 'script',
      globals: globals.browser,
    },
  },
);
