// "On this site" at the top of the side panel (runner/here-ui.js, ADR-1002
// decision 28): the active tab's adapters, their last run, "Export now" with
// its destinations and "Add as a source", in English and French, on a small
// fake DOM. Synthetic sites only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fakeDom, inBrowser, load } from './helpers/runner.mjs';
import { pages, pagesUi } from './helpers/source-pages.mjs';

const here = load('runner/here-ui.js');
const I18n = load('runner/i18n.js');

const BANK = { kind: 'bundled', id: 'example.example-bank', key: 'bundled:example.example-bank', name: 'Example Bank', source: false, last_run: null };
const STORE = { kind: 'community', id: 'local.store', key: 'community:local.store', name: 'Local Store', source: true, last_run: { at: '2026-11-28T10:00:00Z', outcome: 'complete', reason: null } };

/** Every element under `node` (itself first). */
function all(node, out = []) {
  out.push(node);
  for (const kid of node.children || []) if (kid.children) all(kid, out);
  return out;
}
const text = (node) => node.textContent;
const buttonsOf = (node) => all(node).filter((n) => n.tagName === 'BUTTON');

/** The export page, faked: its answers, what it was asked, what it said. */
function fakePage({ connected = true, answers = {} } = {}) {
  const asked = [];
  const exported = [];
  const told = [];
  const ended = [];
  let loaded = 0;
  return {
    asked, exported, told, ended,
    get loaded() { return loaded; },
    connected,
    async ask(m) {
      asked.push(m);
      const fn = answers[m.action];
      if (fn === undefined) throw new Error('no answer');
      return fn(m);
    },
    exportHere: async (m) => exported.push(m),
    said: (t) => told.push(t),
    loadSources: async () => { loaded += 1; },
    onEnded: (fn) => ended.push(fn),
  };
}

function mount(page, lang = 'en', extra = {}) {
  const { doc, body } = fakeDom(['be-here-host']);
  const host = doc.getElementById('be-here-host');
  const ui = here.createHere(doc, host, { page, pages, pagesUi: { ...pagesUi, languageOf: () => pages.language(lang) }, language: () => I18n.language(lang), timeZone: () => 'UTC', ...extra });
  return { doc, body, host, ui };
}

test('on a supported site: each adapter, whether it is a source, its last run, Export now with the destinations chosen here', async () => {
  const state = { tabId: 7, url: 'https://bank.example/accounts', host: 'bank.example', adapters: [BANK, STORE] };
  const page = fakePage({ answers: { 'export-here-state': () => state } });
  const { host, ui, doc } = mount(page);
  assert.deepEqual(await ui.show(7), state);
  assert.deepEqual(page.asked, [{ action: 'export-here-state', tabId: 7 }]);
  const [section] = host.children;
  assert.equal(section.getAttribute('aria-labelledby'), 'be-here-title');
  assert.equal(section.getAttribute('lang'), 'en');
  assert.equal(text(doc.getElementById('be-here-title')), 'Export this site');
  const [bank, store] = doc.getElementById('be-here-list').children;
  assert.deepEqual(bank.children.slice(0, 3).map(text), ['Example Bank', 'Not one of your sources yet', 'Not run yet']);
  assert.deepEqual(store.children.slice(0, 3).map(text), ['Local Store', 'One of your sources', pages.lastRun('en', STORE.last_run, 'UTC').text]);
  // Export now on each, Add as a source only where it isn't one; named for screen readers.
  assert.deepEqual(buttonsOf(bank).map((b) => [text(b), b.getAttribute('aria-label')]), [['Export now', 'Export now: Example Bank'], ['Add as a source', 'Add as a source: Example Bank']]);
  assert.deepEqual(buttonsOf(store).map(text), ['Export now']);
  // One primary (the usability review of 2026-12-11): the source's Export now; the others secondary.
  const kinds = (node) => buttonsOf(node).map((b) => b.getAttribute('class'));
  assert.deepEqual([kinds(bank), kinds(store)], [['be-action-btn secondary', 'be-action-btn secondary'], ['be-action-btn primary']]);
  // The destinations, in the shared words: connected, Il Conto by default (the operator's finding of
  // 2026-12-19: a connected person's "Export now" went to files alone, and Il Conto never got it).
  assert.equal(text(doc.getElementById('be-here-to-ilconto-label')), pages.say('en', 'outputsChoice.ilconto'));
  assert.deepEqual([doc.getElementById('be-here-to-ilconto').checked, doc.getElementById('be-here-to-files').checked], [true, false]);
  assert.equal(doc.getElementById('be-here-to-ilconto').disabled, false);
  // Files chosen too: drawn again, the focus kept on the box.
  const files = doc.getElementById('be-here-to-files');
  files.checked = true;
  await Promise.all(files.listeners.change.map((fn) => fn()));
  assert.equal(doc.activeElement, doc.getElementById('be-here-to-files'));
  await buttonsOf(doc.getElementById('be-here-list').children[0])[0].click();
  assert.deepEqual(page.exported, [{ tabId: 7, adapter: { kind: 'bundled', id: 'example.example-bank' }, ilconto: true, files: true }]);
  assert.equal(text(doc.getElementById('be-here-status')), 'Exporting Example Bank from this tab.');
  // The choice stays as left when the block is drawn again (its last run moved once the export ended).
  await page.ended[0]();
  assert.equal(doc.getElementById('be-here-to-ilconto').checked, true);
  assert.equal(page.asked.length, 2);
});

test('Add as a source: this tab\'s page, the sources reloaded, the block drawn again with the focus on Export now', async () => {
  let state = { tabId: 3, url: 'https://bank.example/accounts', host: 'bank.example', adapters: [BANK] };
  const page = fakePage({
    connected: false,
    answers: {
      'export-here-state': () => state,
      'export-source-add': () => {
        state = { ...state, adapters: [{ ...BANK, source: true }] };
        return {};
      },
    },
  });
  const { ui, doc } = mount(page);
  await ui.show(3);
  // Not connected: Il Conto can't be chosen.
  assert.deepEqual([doc.getElementById('be-here-to-ilconto').disabled, doc.getElementById('be-here-to-ilconto').checked, ui.destinations()], [true, false, { ilconto: false, files: true }]);
  // And says why, and where it is turned on.
  assert.equal(text(doc.getElementById('be-here-to-ilconto-hint')), I18n.say('en', 'sources_connect_first'));
  const [first, add] = buttonsOf(doc.getElementById('be-here-list'));
  // With no source yet, the one primary is Add as a source.
  assert.deepEqual([first, add].map((b) => b.getAttribute('class')), ['be-action-btn secondary', 'be-action-btn primary']);
  await add.click();
  assert.deepEqual(page.asked[1], { action: 'export-source-add', adapter: { kind: 'bundled', id: 'example.example-bank' }, url: 'https://bank.example/accounts' });
  assert.deepEqual([page.loaded, page.told], [1, ['']]);
  const buttons = buttonsOf(doc.getElementById('be-here-list'));
  assert.deepEqual(buttons.map(text), ['Export now']);
  assert.equal(buttons[0].getAttribute('class'), 'be-action-btn primary', 'a source now: its Export now the primary');
  assert.equal(doc.activeElement, buttons[0]);
  assert.equal(text(doc.getElementById('be-here-status')), 'Example Bank is one of your sources now: Export all exports it next time.');
  // A refusal is said where the page says its errors.
  const refusing = fakePage({ answers: { 'export-here-state': () => ({ tabId: 3, url: 'https://bank.example/', host: 'bank.example', adapters: [BANK] }), 'export-source-add': () => { throw new Error('the page a run starts on is an https page of bank.example'); } } });
  const other = mount(refusing);
  await other.ui.show(3);
  await buttonsOf(other.doc.getElementById('be-here-list'))[1].click();
  assert.deepEqual(refusing.told, ['', 'the page a run starts on is an https page of bank.example']);
  assert.equal(refusing.loaded, 0);
});

test('off a supported site, no tab, or no answer: it says so; another tab followed meanwhile draws its own', async () => {
  const page = fakePage({ answers: { 'export-here-state': () => ({ tabId: 1, url: 'https://elsewhere.example/', host: 'elsewhere.example', adapters: [] }) } });
  const { ui, doc } = mount(page);
  await ui.show(1);
  assert.match(text(doc.getElementById('be-here-none')), /^The extension has no site script for this page's site\./);
  assert.equal(doc.getElementById('be-here-list'), null);
  assert.deepEqual((await ui.show(null)).adapters, []);
  assert.equal(ui.shown.tabId, null);
  await page.ended[0]();
  assert.equal(page.asked.length, 1, 'no tab: nothing asked when an export ends');
  const failing = fakePage();
  const f = mount(failing);
  assert.deepEqual((await f.ui.show(4)).adapters, []);
  assert.ok(f.doc.getElementById('be-here-none'));
  // Two tabs followed one after the other: the first's late answer draws nothing.
  let release;
  const slow = fakePage({ answers: { 'export-here-state': (m) => (m.tabId === 1 ? new Promise((r) => { release = () => r({ tabId: 1, url: 'https://bank.example/', host: 'bank.example', adapters: [BANK] }); }) : { tabId: 2, url: 'https://x.example/', host: 'x.example', adapters: [] }) } });
  const s = mount(slow);
  const first = s.ui.show(1);
  await s.ui.show(2);
  release();
  await first;
  assert.equal(s.ui.shown.tabId, 1);
  assert.ok(s.doc.getElementById('be-here-none'), "the second tab's block stays");
});

test('in French where the browser speaks it', async () => {
  const page = fakePage({ answers: { 'export-here-state': () => ({ tabId: 1, url: 'https://bank.example/', host: 'bank.example', adapters: [BANK] }) } });
  const { ui, doc, host } = mount(page, 'fr');
  await ui.show(1);
  assert.equal(host.children[0].getAttribute('lang'), 'fr');
  assert.equal(text(doc.getElementById('be-here-title')), 'Exporter ce site');
  assert.deepEqual(buttonsOf(doc.getElementById('be-here-list')).map((b) => [text(b), b.getAttribute('aria-label')]), [['Exporter maintenant', 'Exporter maintenant : Example Bank'], ['Ajouter comme source', 'Ajouter comme source : Example Bank']]);
  await ui.show(null);
  assert.match(text(doc.getElementById('be-here-none')), /^L’extension n’a pas de script de site/);
  for (const lang of ['en', 'fr']) {
    const t = I18n.words(lang);
    for (const key of ['here_export_label', 'here_add_label', 'here_added', 'here_started']) assert.match(t(key, { name: 'X' }), /X/);
    // A button's name starts with the words it shows (WCAG 2.5.3).
    assert.ok(t('here_export_label', { name: 'X' }).startsWith(t('here_export_now')) && t('here_add_label', { name: 'X' }).startsWith(t('here_add')), lang);
  }
  assert.notEqual(I18n.say('fr', 'sources_connect_first'), I18n.say('en', 'sources_connect_first'));
  // A language the block doesn't speak: English.
  const other = mount(fakePage(), 'ja');
  await other.ui.show(null);
  assert.equal(text(other.doc.getElementById('be-here-title')), 'Export this site');
});

test('in its page the file gives the panel IlContoHereUi', () => {
  const ctx = inBrowser(['runner/here-ui.js'], {});
  assert.equal(typeof ctx.IlContoHereUi.createHere, 'function');
});

test('a part of the panel\'s one "On this site" block (Design D): a section under the pause, its title an h3', async () => {
  const page = fakePage({ answers: { 'export-here-state': () => ({ tabId: 1, url: 'https://bank.example/', host: 'bank.example', adapters: [BANK] }) } });
  const { ui, host } = mount(page);
  await ui.show(1);
  const [section] = host.children;
  assert.deepEqual([section.tagName, section.getAttribute('class'), section.children[0].tagName], ['SECTION', 'be-here be-subsection', 'H3']);
});

test('with AI on: "build one" on a site with no adapter, "Repair this site script" after a changed site, "Replaced by your repair" (ADR-1180, ADR-1181)', async () => {
  const opened = [];
  const changed = { ...BANK, last_run: { at: '2026-11-28T10:00:00Z', outcome: 'site_changed', reason: null } };
  const failedAsChanged = { ...STORE, last_run: { at: '2026-11-28T10:00:00Z', outcome: 'failed', reason: 'site_changed' } };
  const replaced = { ...BANK, id: 'example.other', key: 'bundled:example.other', name: 'Other Bank', replaced_by: 'local.other' };
  let state = { tabId: 4, url: 'https://shop.example/', host: 'shop.example', adapters: [], ai: true, fixes: [] };
  const page = fakePage({ answers: { 'export-here-state': () => state } });
  const { doc, body } = fakeDom(['be-here-host']);
  const ui = here.createHere(doc, doc.getElementById('be-here-host'), { page, pages, pagesUi: { ...pagesUi, languageOf: () => pages.language('en') }, language: () => 'en', timeZone: () => 'UTC', open: (p) => opened.push(p), since: () => '2026-11-03', save: () => {} });
  await ui.show(4);
  const build = all(body).find((n) => n.attrs && n.attrs.id === 'be-here-build');
  assert.equal(text(build), 'This site has no site script: build one');
  await build.click();
  assert.deepEqual(opened, ['runner/build.html?tab=4']);
  state = { ...state, adapters: [changed, failedAsChanged, replaced] };
  await ui.show(4);
  const repairs = all(body).filter((n) => n.attrs && n.attrs['data-action'] === 'repair');
  assert.deepEqual(repairs.map((r) => r.attrs['aria-label']), ['Repair Example Bank', 'Repair Local Store']);
  await repairs[0].click();
  assert.equal(opened.at(-1), 'runner/build.html?tab=4&repair=example.example-bank');
  const other = all(body).find((n) => n.dataset && n.attrs['data-key'] === 'bundled:example.other');
  assert.match(text(other), /Replaced by your repair/);
  assert.equal(buttonsOf(other).length, 0, 'its repair runs in its place');
  // AI off: none of it.
  state = { ...state, ai: false };
  await ui.show(4);
  assert.equal(all(body).filter((n) => n.attrs && n.attrs['data-action'] === 'repair').length, 0);
  state = { ...state, adapters: [] };
  await ui.show(4);
  assert.equal(all(body).find((n) => n.attrs && n.attrs.id === 'be-here-build'), undefined);
  await ui.show(null);
  assert.equal(all(body).find((n) => n.attrs && n.attrs.id === 'be-here-build'), undefined, 'no tab, no build');
});

test("Il Conto's own fix of a repaired adapter: checked on this page, then chosen, the fix the default once it passed (ADR-1181 decision 3)", async () => {
  const saved = [];
  let check = { ok: true, outcome: 'complete' };
  let fixes = [{ id: 'local.example-bank', name: 'Example Bank (AI)', original: 'example.example-bank', original_name: 'Example Bank', version: '1.1.0' }];
  const page = fakePage({
    answers: {
      'export-here-state': () => ({ tabId: 4, url: 'https://bank.example/accounts', host: 'bank.example', adapters: [BANK], ai: true, fixes }),
      'repair-check': (m) => {
        if (check === null) throw Object.assign(new Error('no'), { word: 'error_busy', params: {} });
        assert.deepEqual([m.id, m.tabId, m.since], ['local.example-bank', 4, '2026-11-03']);
        return check;
      },
      'repair-choose': (m) => {
        if (m.keep === 'fail') throw new Error('it failed');
        if (m.keep === 'official') fixes = [];
        return m.keep === 'official' ? { removed: true, files: { 'pages/a.html': 'a' }, adapter: { 'adapter.json': '{}' } } : { removed: false };
      },
    },
  });
  const { doc, body } = fakeDom(['be-here-host']);
  const ui = here.createHere(doc, doc.getElementById('be-here-host'), { page, pages, pagesUi: { ...pagesUi, languageOf: () => pages.language('en') }, language: () => 'en', timeZone: () => 'UTC', open: () => {}, since: () => '2026-11-03', save: (name, files) => saved.push([name, files]) });
  await ui.show(4);
  const box = () => all(body).find((n) => n.attrs && n.attrs['data-fix'] === 'local.example-bank');
  assert.match(text(box()), /Il Conto's own fix of Example Bank arrived \(1\.1\.0\): keep it or your repair\?/);
  const action = (name) => all(box()).find((n) => n.attrs && n.attrs['data-action'] === name);
  await action('fix-check').click();
  assert.match(text(box()), /passed its check here/);
  const order = buttonsOf(box()).map((b) => b.attrs['data-action']);
  assert.deepEqual(order, ['fix-official', 'fix-keep'], 'the fix first, the default');
  assert.equal(action('fix-official').attrs.class, 'be-action-btn primary');
  await action('fix-official').click();
  assert.deepEqual(saved, [['local.example-bank.zip', { 'pages/a.html': 'a', 'adapter.json': '{}' }]]);
  assert.equal(box(), undefined);
  assert.match(text(body), /Il Conto's fix of Example Bank runs now/);
  // A fix that failed its check: the repair is the default; keeping it.
  fixes = [{ id: 'local.example-bank', name: 'x', original: 'example.example-bank', original_name: 'Example Bank', version: '1.2.0' }];
  check = { ok: false, outcome: 'site_changed' };
  await ui.show(4);
  await action('fix-check').click();
  assert.match(text(box()), /didn't pass its check here \(it ended site_changed\)/);
  assert.deepEqual(buttonsOf(box()).map((b) => b.attrs['data-action']), ['fix-keep', 'fix-official']);
  await action('fix-keep').click();
  assert.match(text(body), /Your repair of Example Bank stays\./);
  // A check or a choice that fails says why.
  check = null;
  await ui.show(4);
  await action('fix-check').click();
  assert.match(text(body), /another|run|busy|export/i);
  check = { ok: true, outcome: 'complete' };
  await action('fix-check').click();
  const keep = action('fix-keep');
  const choose = page.ask;
  page.ask = async (m) => (m.action === 'repair-choose' ? choose({ ...m, keep: 'fail' }) : choose(m));
  await keep.click();
  assert.match(text(body), /it failed/);
});

test("Il Conto's own version of what the person submitted: added from its catalogue first, then checked and chosen (ADR-1183 decision 6)", async () => {
  const saved = [];
  const opened = [];
  let fixes = [{ id: 'local.example-bank-code', name: 'Example Bank (AI code)', original: 'ilconto.example-bank-code', original_name: 'Example Bank (AI code)', version: null, accepted: 'listed' }];
  const page = fakePage({
    answers: {
      'export-here-state': () => ({ tabId: 4, url: 'https://bank.example/accounts', host: 'bank.example', adapters: [BANK], ai: false, fixes }),
      'repair-check': () => ({ ok: true, outcome: 'complete' }),
      'repair-choose': (m) => {
        fixes = [];
        return m.keep === 'official' ? { removed: true, files: { 'pages/a.html': 'a' }, adapter: { 'adapter.json': '{}' } } : { removed: false };
      },
    },
  });
  const { doc, body } = fakeDom(['be-here-host']);
  const ui = here.createHere(doc, doc.getElementById('be-here-host'), { page, pages, pagesUi: { ...pagesUi, languageOf: () => pages.language('en') }, language: () => 'en', timeZone: () => 'UTC', open: (p) => opened.push(p), since: () => '2026-11-03', save: (name, files) => saved.push([name, files]) });
  await ui.show(4);
  const box = () => all(body).find((n) => n.attrs && n.attrs['data-fix'] === 'local.example-bank-code');
  const action = (name) => all(box()).find((n) => n.attrs && n.attrs['data-action'] === name);
  // Only listed: added there, AI on or off.
  assert.match(text(box()), /Il Conto's catalogue now has Example Bank \(AI code\), accepted from your submission: add it there, then switch to it here\./);
  assert.deepEqual(buttonsOf(box()).map((b) => b.attrs['data-action']), ['fix-catalogue']);
  await action('fix-catalogue').click();
  assert.deepEqual(opened, ['runner/catalogue.html']);
  // Added: checked, then switched to.
  fixes = [{ ...fixes[0], version: '1.0.0', accepted: 'catalogue' }];
  await ui.show(4);
  assert.match(text(box()), /Il Conto's own Example Bank \(AI code\) arrived \(1\.0\.0\), accepted from your submission: switch to it, or keep your copy\?/);
  await action('fix-check').click();
  assert.deepEqual(buttonsOf(box()).map((b) => [b.attrs['data-action'], text(b)]), [['fix-official', "Switch to Il Conto's"], ['fix-keep', 'Keep my copy']]);
  await action('fix-official').click();
  assert.deepEqual(saved, [['local.example-bank-code.zip', { 'pages/a.html': 'a', 'adapter.json': '{}' }]]);
  assert.match(text(body), /Il Conto's Example Bank \(AI code\) runs now; your copy's files were saved as a zip\./);
  // Or kept.
  fixes = [{ id: 'local.example-bank-code', name: 'x', original: 'ilconto.example-bank-code', original_name: 'Example Bank (AI code)', version: '1.0.1', accepted: 'bundled' }];
  await ui.show(4);
  await action('fix-check').click();
  await action('fix-keep').click();
  assert.match(text(body), /Your copy stays; Il Conto's Example Bank \(AI code\) stays beside it\./);
});

test('"Add every supported site open in this window" (ADR-1350): offered while another tab is on one, adding each with its tab\'s page in one click; several adapters said', async () => {
  const broker = { kind: 'bundled', id: 'example.example-broker', key: 'bundled:example.example-broker', name: 'Example Broker', url: 'https://broker.example/portfolio', tabId: 8 };
  const store = { kind: 'bundled', id: 'example.example-store', key: 'bundled:example.example-store', name: 'Example Store', url: 'https://www.store.example/orders', tabId: 9 };
  const bank = { kind: 'bundled', id: 'example.example-bank', key: 'bundled:example.example-bank', name: 'Example Bank', url: 'https://bank.example/accounts', tabId: 7 };
  for (const lang of ['en', 'fr']) {
    let state = { tabId: 7, url: 'https://bank.example/accounts', host: 'bank.example', adapters: [BANK], open_sites: { sites: [bank, broker, store], several: 2 } };
    const page = fakePage({
      answers: {
        'export-here-state': () => state,
        'export-source-add': (m) => {
          if (m.adapter.id === 'example.example-store') state = { ...state, adapters: [{ ...BANK, source: true }], open_sites: { sites: [], several: 0 } };
          return {};
        },
      },
    });
    const { ui, doc } = mount(page, lang);
    await ui.show(7);
    const all = doc.getElementById('be-here-add-open');
    assert.deepEqual([text(all), all.getAttribute('lang')], [I18n.plural(lang, 'here_add_open', 3), lang]);
    assert.equal(text(doc.getElementById('be-here-several')), I18n.plural(lang, 'here_open_several', 2));
    await all.click();
    assert.deepEqual(page.asked.filter((m) => m.action === 'export-source-add'), [bank, broker, store].map((s) => ({ action: 'export-source-add', adapter: { kind: s.kind, id: s.id }, url: s.url })));
    assert.equal(page.loaded, 1);
    assert.equal(text(doc.getElementById('be-here-status')), I18n.plural(lang, 'sources_added_n', 3));
    assert.equal(doc.getElementById('be-here-add-open'), null, 'none left');
  }
  // The active tab's site alone: its own "Add as a source" is enough. Off any supported site, the others still.
  const only = fakePage({ answers: { 'export-here-state': () => ({ tabId: 7, url: 'https://bank.example/', host: 'bank.example', adapters: [BANK], open_sites: { sites: [bank], several: 0 } }) } });
  const one = mount(only);
  await one.ui.show(7);
  assert.equal(one.doc.getElementById('be-here-add-open'), null);
  assert.equal(one.doc.getElementById('be-here-several'), null);
  // A refusal on the second: the first stays added, the refusal said, the block drawn again.
  const refusing = fakePage({
    answers: {
      'export-here-state': () => ({ tabId: 7, url: 'https://elsewhere.example/', host: 'elsewhere.example', adapters: [], open_sites: { sites: [broker, store], several: 0 } }),
      'export-source-add': (m) => {
        if (m.adapter.id === 'example.example-store') throw new Error('the page a run starts on is an https page of www.store.example');
        return {};
      },
    },
  });
  const other = mount(refusing);
  await other.ui.show(7);
  await other.doc.getElementById('be-here-add-open').click();
  assert.deepEqual(refusing.told, ['', 'the page a run starts on is an https page of www.store.example']);
  assert.equal(text(other.doc.getElementById('be-here-status')), I18n.plural('en', 'sources_added_n', 1));
  // The first refused: nothing said as added.
  const none = fakePage({ answers: { 'export-here-state': () => ({ tabId: 7, url: 'https://elsewhere.example/', host: 'elsewhere.example', adapters: [], open_sites: { sites: [store], several: 0 } }), 'export-source-add': () => { throw new Error('no'); } } });
  const third = mount(none);
  await third.ui.show(7);
  await third.doc.getElementById('be-here-add-open').click();
  assert.equal(text(third.doc.getElementById('be-here-status')), '');
});

test("Export now sends where Export all does until chosen here; a store says where its first export starts, and what waits to be sent with Send again", async () => {
  const unsent = { at: '2026-12-19T10:00:00.000Z', rows: 145, why: null, code: null };
  const AMAZON = { kind: 'bundled', id: 'example.example-store', key: 'bundled:example.example-store', name: 'Example Store', source: true, last_run: { at: '2026-12-19T10:00:00Z', outcome: 'failed', reason: 'unreachable' }, start: { day: '2026-11-27', basis: 'imported' }, unsent };
  const state = { tabId: 9, url: 'https://www.store.example/orders', host: 'www.store.example', adapters: [AMAZON] };
  const page = fakePage({ answers: { 'export-here-state': () => state } });
  const sentAgain = [];
  const { doc } = fakeDom([]);
  Object.assign(page, {
    // Export all's choice, kept for the panel and the sources page: files alone.
    outputs: { get: () => ({ ilconto: false, files: true }) },
    startText: (start, name) => [`From ${start.day}, a week before Il Conto last got your ${name} orders`, 'sources_start_store_imported'],
    unsentNote: (u) => Object.assign(doc.createElement('div'), { textContent: `kept ${u.rows}` }),
    sendAgainButton: (s) => {
      const b = doc.createElement('button');
      b.textContent = `Send ${s.name} again`;
      b.addEventListener('click', () => sentAgain.push(s.key));
      return b;
    },
  });
  const mounted = mount(page);
  await mounted.ui.show(9);
  const item = () => mounted.doc.getElementById('be-here-list').children[0];
  // Files alone, as Export all: where it starts isn't said (it reads everything for a file).
  assert.deepEqual(mounted.ui.destinations(), { ilconto: false, files: true });
  assert.equal(all(item()).some((n) => n.getAttribute && n.getAttribute('data-line') === 'start'), false);
  // What waits to be sent, and Send again, whatever is chosen.
  assert.deepEqual(item().children.slice(3).map(text), ['Export now', 'kept 145', 'Send Example Store again']);
  await buttonsOf(item())[1].click();
  assert.deepEqual(sentAgain, ['bundled:example.example-store']);
  // To Il Conto, chosen here: where its first export starts, before it runs.
  const box = mounted.doc.getElementById('be-here-to-ilconto');
  box.checked = true;
  await Promise.all(box.listeners.change.map((fn) => fn()));
  const start = all(item()).find((n) => n.getAttribute && n.getAttribute('data-line') === 'start');
  assert.deepEqual([text(start), start.getAttribute('lang')], ['From 2026-11-27, a week before Il Conto last got your Example Store orders', 'en']);
  // The panel's own outputs win over the page's, and none kept: Il Conto once connected.
  const own = mount(fakePage({ answers: { 'export-here-state': () => ({ ...state, adapters: [{ ...AMAZON, start: null, unsent: null }] }) } }), 'en', { outputs: { get: () => null } });
  await own.ui.show(9);
  assert.deepEqual(own.ui.destinations(), { ilconto: true, files: false });
});
