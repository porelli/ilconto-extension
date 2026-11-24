// SPDX-License-Identifier: AGPL-3.0-or-later
// ESLint for the runner, the bundled adapters and their tooling and tests
// (ADR-1002, ADR-1003): the code the coverage gate holds to 100%. The content
// scripts and the panel predate it; a ported adapter's goes with X-5 (ADR-1003).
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
    // A bundled adapter: only what the realm's scope gives it (runner/scope.js),
    // JavaScript's globals and these; page code names the page's in a global comment.
    files: ['adapters/*/adapter.js'],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: { defineAdapter: 'readonly', DOMParser: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly' },
    },
  },
  {
    // A synthetic page's own script.
    files: ['adapters/*/pages/**/*.js'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2023, sourceType: 'script', globals: globals.browser },
  },
  {
    files: ['scripts/**/*.mjs', 'tests/browser/**/*.mjs', 'tests/runner-*.test.mjs', 'tests/scripts-*.test.mjs', 'tests/adapter*.test.mjs', 'tests/helpers/runner.mjs', 'tests/helpers/adapter-harness.mjs', 'eslint.config.mjs'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...globals.node, ...shared } },
  },
  {
    files: ['tests/helpers/*.cjs'],
    ...js.configs.recommended,
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: globals.node },
  },
  {
    files: ['runner/**/*.js', 'adapters/**/*.js', 'scripts/**/*.mjs', 'tests/browser/**', 'tests/runner-*.test.mjs', 'tests/scripts-*.test.mjs', 'tests/adapter*.test.mjs', 'tests/helpers/runner.mjs', 'tests/helpers/adapter-harness.mjs', 'tests/helpers/*.cjs'],
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
];
