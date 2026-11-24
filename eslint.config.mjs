// SPDX-License-Identifier: AGPL-3.0-or-later
// ESLint for the runner and its tooling and tests (ADR-1002): the code the
// coverage gate holds to 100%, and the bundled adapters (ADR-1003), with only
// the names their scope gives them. The content scripts and the panel predate
// it and are ported to the adapter format in the X-3 streams.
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
    // A bundled adapter's scope (runner/scope.js): JavaScript's own globals and these.
    files: ['adapters/*/adapter.js'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { ...globals.es2021, defineAdapter: 'readonly', DOMParser: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly' },
    },
  },
  {
    files: ['scripts/**/*.mjs', 'tests/browser/**/*.mjs', 'tests/runner-*.test.mjs', 'tests/scripts-*.test.mjs', 'tests/adapters.test.mjs', 'tests/helpers/runner.mjs', 'tests/helpers/adapter-harness.mjs', 'eslint.config.mjs'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node, ...shared } },
  },
  {
    files: ['tests/helpers/*.cjs'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: globals.node },
  },
  {
    files: ['runner/**/*.js', 'adapters/*/adapter.js', 'scripts/**/*.mjs', 'tests/browser/**', 'tests/runner-*.test.mjs', 'tests/scripts-*.test.mjs', 'tests/adapters.test.mjs', 'tests/helpers/runner.mjs', 'tests/helpers/adapter-harness.mjs', 'tests/helpers/*.cjs'],
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
];
