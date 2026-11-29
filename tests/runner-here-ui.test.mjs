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

function mount(page, lang = 'en') {
  const { doc, body } = fakeDom(['be-here-host']);
  const host = doc.getElementById('be-here-host');
  const ui = here.createHere(doc, host, { page, pages, pagesUi: { ...pagesUi, languageOf: () => pages.language(lang) }, language: () => I18n.language(lang), timeZone: () => 'UTC' });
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
  // The destinations, in the shared words: files by default, Il Conto once chosen.
  assert.equal(text(doc.getElementById('be-here-to-ilconto-label')), pages.say('en', 'outputsChoice.ilconto'));
  assert.equal(doc.getElementById('be-here-to-files').checked, true);
  assert.equal(doc.getElementById('be-here-to-ilconto').disabled, false);
  const ilconto = doc.getElementById('be-here-to-ilconto');
  ilconto.checked = true;
  await Promise.all(ilconto.listeners.change.map((fn) => fn()));
  await buttonsOf(bank)[0].click();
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
  assert.deepEqual([doc.getElementById('be-here-to-ilconto').disabled, doc.getElementById('be-here-to-ilconto').checked, ui.chosen.ilconto], [true, false, false]);
  // And says why, and where it is turned on.
  assert.equal(text(doc.getElementById('be-here-to-ilconto-hint')), I18n.say('en', 'sources_connect_first'));
  const [, add] = buttonsOf(doc.getElementById('be-here-list'));
  await add.click();
  assert.deepEqual(page.asked[1], { action: 'export-source-add', adapter: { kind: 'bundled', id: 'example.example-bank' }, url: 'https://bank.example/accounts' });
  assert.deepEqual([page.loaded, page.told], [1, ['']]);
  const buttons = buttonsOf(doc.getElementById('be-here-list'));
  assert.deepEqual(buttons.map(text), ['Export now']);
  assert.equal(doc.activeElement, buttons[0]);
  assert.equal(text(doc.getElementById('be-here-status')), 'Example Bank is one of your sources now: Update all exports it next time.');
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
  assert.match(text(doc.getElementById('be-here-none')), /^The extension has no adapter for this page's site\./);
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
  assert.match(text(doc.getElementById('be-here-none')), /^L’extension n’a pas d’adaptateur/);
  for (const lang of ['en', 'fr']) {
    const t = I18n.words(lang);
    for (const key of ['here_export_label', 'here_add_label', 'here_added', 'here_started']) assert.match(t(key, { name: 'X' }), /X/);
    // A button's name starts with the words it shows (WCAG 2.5.3).
    assert.ok(t('here_export_label', { name: 'X' }).startsWith(t('here_export_now')) && t('here_add_label', { name: 'X' }).startsWith(t('here_add')), lang);
  }
  assert.notEqual(I18n.say('fr', 'sources_connect_first'), I18n.say('en', 'sources_connect_first'));
  // A language the block doesn't speak: English.
  const other = mount(fakePage(), 'de');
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
