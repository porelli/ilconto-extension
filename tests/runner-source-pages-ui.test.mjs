// The shared source pages drawn with the extension's DOM (runner/source-pages-ui.js,
// ADR-1041), held to Il Conto's conformance fixtures: the same lines the web
// app's renderer shows, for every case in every language.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fakeDom, load } from './helpers/runner.mjs';
import { fixture } from './helpers/source-pages.mjs';

const ui = load('runner/source-pages-ui.js');
const { cases } = fixture('conformance.json');

test('every conformance case shows the lines the fixtures hold, in order, in each language', () => {
  assert.ok(cases.length > 0);
  for (const parts of ['source', 'progress', 'network']) assert.ok(cases.some((c) => c.part === parts), parts);
  for (const language of ['en', 'fr']) assert.ok(cases.some((c) => c.language === language), language);
  for (const c of cases) {
    const { doc } = fakeDom();
    assert.deepEqual(ui.linesOf(ui.drawCase(doc, c)), c.lines, `${c.part}: ${c.name} (${c.language})`);
  }
});
