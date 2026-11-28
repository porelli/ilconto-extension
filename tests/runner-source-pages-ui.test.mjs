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

/** Every element under `node` (`node` first). */
const all = (node) => [node, ...(node.children || []).flatMap((kid) => (kid.getAttribute ? all(kid) : []))];

test("each shared line says its language (WCAG 3.1.2), the page's own nodes beside it don't", () => {
  for (const c of cases) {
    const { doc } = fakeDom();
    const lines = all(ui.drawCase(doc, c)).filter((n) => n.getAttribute('data-line') !== null);
    assert.ok(lines.length > 0);
    assert.deepEqual([...new Set(lines.map((n) => n.getAttribute('lang')))], [c.language], `${c.part}: ${c.name} (${c.language})`);
  }
  // A row in French with the extension's English under it: only the shared lines are French.
  const { doc } = fakeDom();
  const [row] = cases.filter((c) => c.part === 'source' && c.language === 'fr');
  const own = doc.createElement('div');
  own.textContent = 'https://bank.example/ · Not exported yet';
  const node = ui.rowNode(doc, ui.shared().sourceRow('fr', { ...row.input, logo: 'logo.png' }, row.timeZone), {}, [own], { lang: 'fr' });
  assert.equal(node.getAttribute('lang'), null);
  assert.equal(own.getAttribute('lang'), null);
  assert.equal(all(node).find((n) => n.tagName === 'IMG').getAttribute('lang'), 'fr', "the logo's alt is French too");
  // By default, the browser's language when the shared pages speak it.
  assert.equal(ui.languageOf({ language: 'fr-CA' }), 'fr');
  assert.equal(ui.languageOf({ language: 'de-DE' }), 'en');
  const progress = ui.progressNode(doc, ui.shared().progress('en', { destination: 'files', sources: [] }));
  assert.equal(progress.children[0].getAttribute('lang'), ui.languageOf());
});
