// Il Conto extension: the theme tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// sidepanel/theme.js as loaded in <head>: a page localStorage and matchMedia.
function loadTheme({ cached, prefersDark = false } = {}) {
  const data = cached === undefined ? {} : { 'be-theme': cached };
  const html = { dataset: {} };
  const context = {
    document: { documentElement: html },
    localStorage: { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); } },
    matchMedia: () => ({ matches: prefersDark }),
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(new URL('../sidepanel/theme.js', import.meta.url), 'utf8'), context);
  return { T: context.PanelTheme, html, data };
}

test('resolveTheme: a forced choice wins, system follows the OS', () => {
  const { T } = loadTheme();
  assert.equal(T.resolveTheme('light', true), 'light');
  assert.equal(T.resolveTheme('dark', false), 'dark');
  assert.equal(T.resolveTheme('system', true), 'dark');
  assert.equal(T.resolveTheme('system', false), 'light');
  assert.equal(T.resolveTheme(undefined, true), 'dark');
  assert.equal(T.resolveTheme('bogus', false), 'light');
});

test('cached theme is applied synchronously when the script loads', () => {
  assert.equal(loadTheme({ cached: 'dark' }).html.dataset.theme, 'dark');
  assert.equal(loadTheme({ cached: 'light', prefersDark: true }).html.dataset.theme, 'light');
  assert.equal(loadTheme({ cached: 'system', prefersDark: true }).html.dataset.theme, 'dark');
  assert.equal(loadTheme({ prefersDark: false }).html.dataset.theme, 'light');
});

test('theme cache round-trips and ignores junk', () => {
  const { T, data } = loadTheme({ cached: 'nonsense' });
  assert.equal(T.readCache(), 'system');
  T.writeCache('dark');
  assert.equal(data['be-theme'], 'dark');
  assert.equal(T.readCache(), 'dark');
});
