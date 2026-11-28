// SPDX-License-Identifier: AGPL-3.0-or-later
// ESLint for the runner, the bundled adapters and their tooling and tests
// (ADR-1002, ADR-1003): the code the coverage gate holds to 100%. The side
// panel's glue and the background's entry predate it.
import js from '@eslint/js';
import globals from 'globals';

const shared = {
  // The extension's pages and both browsers' extension APIs.
  ...globals.browser,
  ...globals.webextensions,
  module: 'readonly',
  harden: 'readonly',
  lockdown: 'readonly',
  Compartment: 'readonly',
};

export default [
  { ignores: ['**/node_modules/**', 'dist/**', 'vendor/**', 'lib/**', 'tests/fixtures/**', '.playwright-mcp/**', '.superpowers/**'] },
  {
    files: ['tests/browser/driver/sw.js'],
    languageOptions: { globals: globals.serviceworker },
  },
  {
    files: ['runner/**/*.js', 'tests/browser/driver/**/*.js', 'tests/browser/adapters/**/*.js'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2023, sourceType: 'script', globals: { ...shared, defineAdapter: 'readonly' } },
  },
  {
    // A bundled adapter runs in its scope (runner/scope.js): JavaScript's own
    // globals and the few Il Conto's compartment gives (ADR-1002 decision 4),
    // nothing of a page. Its page functions reach the page through globalThis.
    // A module beside it (statements.js) is code adapter.js holds a copy of.
    files: ['adapters/*/adapter.js', 'adapters/*/statements.js'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { ...globals.builtin, DOMParser: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly', defineAdapter: 'readonly' },
    },
  },
  {
    // A synthetic page's own script.
    files: ['adapters/*/pages/**/*.js'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2023, sourceType: 'script', globals: globals.browser },
  },
  {
    files: ['scripts/**/*.mjs', 'tests/browser/**/*.mjs', 'tests/runner-*.test.mjs', 'tests/scripts-*.test.mjs', 'tests/adapter*.test.mjs', 'tests/helpers/runner.mjs', 'tests/helpers/source-pages.mjs', 'tests/helpers/harness-*.mjs', 'tests/helpers/pages.mjs', 'tests/helpers/bundled.mjs', 'eslint.config.mjs'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node, ...shared } },
  },
  {
    files: ['tests/helpers/*.cjs'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: globals.node },
  },
  {
    files: ['runner/**/*.js', 'adapters/**/*.js', 'scripts/**/*.mjs', 'tests/browser/**', 'tests/runner-*.test.mjs', 'tests/scripts-*.test.mjs', 'tests/adapter*.test.mjs', 'tests/helpers/runner.mjs', 'tests/helpers/source-pages.mjs', 'tests/helpers/harness-*.mjs', 'tests/helpers/pages.mjs', 'tests/helpers/bundled.mjs', 'tests/helpers/*.cjs'],
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
];
