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
  for (const parts of ['source', 'progress', 'network', 'monogram']) assert.ok(cases.some((c) => c.part === parts), parts);
  for (const language of ['en', 'fr', 'it', 'de', 'es', 'pt']) assert.ok(cases.some((c) => c.language === language), language);
  assert.deepEqual([...ui.shared().LANGUAGES], ['en', 'fr', 'it', 'de', 'es', 'pt']);
  for (const c of cases) {
    const { doc } = fakeDom();
    assert.deepEqual(ui.shownOf(ui.drawCase(doc, c), c.part), c.lines, `${c.part}: ${c.name} (${c.language})`);
  }
});

test('a monogram is drawn in its own colours, read back as a browser gives them', () => {
  const { doc } = fakeDom();
  const node = ui.monogramNode(ui.maker(doc, 'en'), ui.shared().monogram('Example Bank', 'example.example-bank'));
  assert.equal(node.getAttribute('aria-hidden'), 'true');
  assert.equal(node.getAttribute('data-line'), '');
  node.style.backgroundColor = 'rgb(14, 116, 144)';
  node.style.color = 'RGB(255, 255, 255)';
  assert.deepEqual(ui.shownOf(node, 'monogram'), ['EB', '#0e7490', '#ffffff']);
  assert.equal(ui.hexOf('#0E7490'), '#0e7490');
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
  const node = ui.rowNode(doc, ui.shared().sourceRow('fr', { ...row.input, icon: 'icon.svg' }, row.timeZone), {}, [own], { lang: 'fr' });
  assert.equal(node.getAttribute('lang'), null);
  assert.equal(own.getAttribute('lang'), null);
  assert.equal(all(node).find((n) => n.tagName === 'IMG').getAttribute('lang'), 'fr', "the icon's alt is French too");
  // By default, the browser's language when the shared pages speak it.
  assert.equal(ui.languageOf({ language: 'fr-CA' }), 'fr');
  assert.equal(ui.languageOf({ language: 'de-DE' }), 'de');
  assert.equal(ui.languageOf({ language: 'pt-BR' }), 'pt');
  assert.equal(ui.languageOf({ language: 'nl-NL' }), 'en');
  const progress = ui.progressNode(doc, ui.shared().progress('en', { destination: 'files', sources: [] }));
  assert.equal(progress.children[0].getAttribute('lang'), ui.languageOf());
});

test('a compact row: Run, then "..." with Details, the page\'s own entries and a destructive Remove', async () => {
  const { doc } = fakeDom();
  const input = {
    key: 'example.example-broker', name: 'Example Broker', kind: 'adapter', outputs: ['accounts'],
    countries: ['CA'], places: ['extension'], hide: ['kind', 'places', 'countries'], menu: true, removable: true,
  };
  const row = ui.shared().sourceRow('en', input, 'UTC');
  const seen = [];
  const node = ui.rowNode(doc, row, {
    details: (r) => seen.push(['details', r.key]),
    remove: (r) => seen.push(['remove', r.key]),
    run: (r) => seen.push(['run', r.key]),
  }, [], { lang: 'en', more: [{ text: 'Export everything again', onClick: (r) => seen.push(['again', r.key]) }] });
  assert.deepEqual(ui.linesOf(node), ['EB', 'Example Broker', 'Reads accounts', 'Not run yet', 'Run', 'Details', 'Remove']);
  const actions = node.children.find((kid) => kid.className === 'be-source-actions');
  const [run, more] = actions.children;
  const [opener, box] = more.children;
  assert.equal(run.textContent, 'Run');
  assert.equal(opener.getAttribute('aria-label'), 'More actions: Example Broker');
  assert.equal(opener.getAttribute('aria-haspopup'), 'menu');
  assert.equal(opener.getAttribute('aria-controls'), box.id);
  assert.equal(box.getAttribute('role'), 'menu');
  assert.equal(box.hidden, true);
  assert.deepEqual(box.children.map((b) => [b.textContent, b.className, b.getAttribute('role')]), [
    ['Details', 'be-more-item', 'menuitem'],
    ['Export everything again', 'be-more-item', 'menuitem'],
    ['Remove', 'be-more-item be-destructive', 'menuitem'],
  ]);
  // The page's own entry says no language of the model's.
  assert.equal(box.children[1].getAttribute('data-line'), null);
  await opener.click();
  assert.equal(box.hidden, false);
  assert.equal(opener.getAttribute('aria-expanded'), 'true');
  assert.equal(doc.activeElement, box.children[0]);
  // Escape closes it, the focus back on "..."; other keys do nothing.
  let prevented = 0;
  box.listeners.keydown[0]({ key: 'ArrowDown', preventDefault: () => { prevented += 1; } });
  assert.equal(box.hidden, false);
  box.listeners.keydown[0]({ key: 'Escape', preventDefault: () => { prevented += 1; } });
  assert.deepEqual([box.hidden, opener.getAttribute('aria-expanded'), doc.activeElement, prevented], [true, 'false', opener, 1]);
  // Each entry closes it and does its own.
  for (const b of box.children) {
    await opener.click();
    await b.click();
    assert.equal(box.hidden, true);
  }
  await opener.click();
  await opener.click();
  assert.equal(box.hidden, true, 'a second click closes it');
  await run.click();
  assert.deepEqual(seen, [
    ['details', 'example.example-broker'],
    ['again', 'example.example-broker'],
    ['remove', 'example.example-broker'],
    ['run', 'example.example-broker'],
  ]);
  // A menu without actions does nothing, and one without Remove has Details alone.
  const kept = ui.rowNode(doc, ui.shared().sourceRow('en', { ...input, removable: false }, 'UTC'));
  const [, keptMore] = kept.children.find((kid) => kid.className === 'be-source-actions').children;
  assert.deepEqual(keptMore.children[1].children.map((b) => b.textContent), ['Details']);
  await keptMore.children[1].children[0].click();
});

test("a source's rows waiting for an account link to where Il Conto maps them", () => {
  const { doc } = fakeDom();
  const progress = ui.shared().progress('en', {
    destination: 'ilconto',
    sources: [{ key: 'a', name: 'Example Bank', state: 'complete', rows: 4, unmapped: 3 }],
  });
  const linked = ui.progressNode(doc, progress, { lang: 'en', ilconto: 'https://ilconto.example/' });
  assert.deepEqual(ui.linesOf(linked).slice(-3, -1), ['3 rows need an account in Il Conto', 'Map them']);
  const link = linked.children[2].children[0].children[2].children[2];
  assert.deepEqual([link.tagName, link.getAttribute('href'), link.getAttribute('target')], ['A', 'https://ilconto.example/imports/accounts', '_blank']);
  // Without Il Conto's address, the words alone.
  const bare = ui.progressNode(doc, progress, { lang: 'en' });
  assert.equal(bare.children[2].children[0].children[2].children[2].tagName, 'SPAN');
});

test("one progress line without its source's name, for the side panel's screen of that source (the redesign of 2026-12-19)", () => {
  const { doc } = fakeDom([]);
  const l = { key: 'bundled:bank', name: 'Example Bank', text: 'complete · 12 rows read', tone: 'ok', outcome: 'ok', counts: null, map: null };
  const extra = doc.createElement('button');
  const li = ui.progressLineNode(doc, l, { lang: 'en', extra: [extra] });
  assert.deepEqual([li.tagName, li.className, li.getAttribute('data-key')], ['LI', 'be-adapter be-progress-line be-tone-ok', 'bundled:bank']);
  assert.equal(all(li).some((n) => n.textContent === 'Example Bank'), false, 'its name is the screen\'s heading');
  assert.equal(li.children[0].textContent, 'complete · 12 rows read');
  assert.ok(li.children.includes(extra));
});
