// The side panel by source (runner/panel-sources.js, the redesign of
// 2026-12-19, step 2): the home's lines, a source's screen (now, its last
// run with what was blocked, its history), the supported site that isn't a
// source yet ("Add and export", "Just this once"), following the tab and the
// export, the tab's site's own parts (AI's repair and fixes), in English and
// French, on a small fake DOM. Synthetic sites only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, fakeDom, inBrowser, load } from './helpers/runner.mjs';
import { pages, pagesUi } from './helpers/source-pages.mjs';

const screens = load('runner/panel-sources.js');
const I18n = load('runner/i18n.js');
const activity = load('runner/activity.js');
const activityUi = load('runner/activity-ui.js');
const { progressInput, lastText } = load('runner/export-page.js');

const IDS = ['be-home', 'be-home-list', 'be-home-build', 'be-source', 'be-back', 'be-screen-of', 'be-screen-name', 'be-screen-status', 'be-now', 'be-result',
  'be-screen-pause', 'be-tab-now', 'be-past-title', 'be-past', 'be-script-details', 'be-screen-manage-row', 'be-screen-manage', 'be-home-status'];

const NOW = Date.parse('2026-12-20T10:01:20Z');
const ROW = (key, name, last = null) => ({ key, name, kind: 'adapter', outputs: ['transactions'], countries: ['CA'], places: ['extension'], sign_in_url: 'https://bank.example/', sign_in_when: 'signed_out', last_run: last, updating: false });
const source = (id, name, last = null, extra = {}) => ({ key: `bundled:${id}`, kind: 'bundled', adapter_id: id, name, url: `https://${id}.example/`, from: null, last: { ilconto: null, files: null }, gone: false, start: null, unsent: null, row: ROW(`bundled:${id}`, name, last), ...extra });
const BANK = source('bank', 'Example Bank', { at: '2026-12-19T10:00:00Z', outcome: 'complete', reason: null });
const STORE = source('store', 'Example Store', { at: '2026-12-19T10:00:00Z', outcome: 'failed', reason: 'timeout' });
const BROKER = source('broker', 'Example Broker');
const result = (s, extra = {}) => ({ key: s.key, name: s.name, status: 'waiting', reason: null, detail: null, read: false, counts: {}, files: 0, saved: false, sent: null, tab_id: null, waiting: false, started_at: null, reading: null, ...extra });

/** Every element under `node` (itself first). */
function all(node, out = []) {
  out.push(node);
  for (const kid of node.children || []) if (kid.children) all(kid, out);
  return out;
}
const text = (node) => node.textContent;
const buttonsOf = (node) => all(node).filter((n) => n.tagName === 'BUTTON');
const find = (node, fn) => all(node).find((n) => n.getAttribute && fn(n));

/** The sources page, faked: what the screens are told and ask, what it was asked to do. */
function fakePage({ connected = true, answers = {}, list = [], to = { ilconto: false, files: true } } = {}) {
  const asked = [];
  const did = [];
  const told = { state: [], sources: [], ended: [], steps: [] };
  const made = (doc, label, onClick) => {
    const b = doc.createElement('button');
    b.textContent = label;
    b.setAttribute('class', 'be-link');
    b.addEventListener('click', onClick);
    return b;
  };
  const page = {
    asked, did, told, connected, sources: list, state: null, url: 'https://money.example',
    async ask(m) {
      asked.push(m);
      const fn = answers[m.action];
      if (fn === undefined) throw new Error('no answer');
      return fn(m);
    },
    said: (t) => did.push(['said', t]),
    loadSources: async () => did.push(['load']),
    exportThese: async (keys, to) => did.push(['export', keys, to]),
    exportHere: async (m) => did.push(['here', m]),
    stopAll: async () => did.push(['stop']),
    signIn: async (key) => did.push(['sign-in', key]),
    openDetails: async (s) => did.push(['details', s.adapter_id]),
    askAgain: (s) => did.push(['again', s.key]),
    removeSource: async (s) => did.push(['remove', s.key]),
    lastText: (last) => (last.ilconto ? `Sent ${last.ilconto}` : 'Never sent'),
    startText: (start, name) => (start ? [`From ${start.day} for ${name}`, 'sources_start_store_imported'] : null),
    stepText: (reading) => [`Now: ${reading.step ? reading.step.message : 'opening the site'}`, 'pinned_now'],
    elapsed: () => 'running for 1 min 20 s',
    progressOf: (state) => pages.progress('en', progressInput(state)),
    resultFrom: (r) => JSON.stringify([r.status, r.detail]),
    onState: (fn) => told.state.push(fn),
    onSources: (fn) => told.sources.push(fn),
    onSteps: (fn) => told.steps.push(fn),
    onEnded: (fn) => told.ended.push(fn),
    /** Where Export all sends (Settings › Updating's choice). */
    to,
    chosen: () => page.to,
    /** The page's one status region, routed by the screens to the one shown. */
    status: null,
    setStatus: (fn) => { page.status = fn; },
  };
  page.goButton = (r) => made(globalThis.doc, 'Go to its tab', () => did.push(['front', r.key]));
  page.skipButton = (r) => made(globalThis.doc, 'Skip this one', () => did.push(['skip', r.key]));
  page.retryButton = (r) => made(globalThis.doc, 'Run again', () => did.push(['retry', r.key]));
  page.openPageButton = (r) => made(globalThis.doc, `Open ${r.page}`, () => did.push(['open', r.key]));
  page.resultExtra = (r) => [made(globalThis.doc, 'Review in Il Conto', () => did.push(['review', r.key]))];
  page.unsentNote = (u) => Object.assign(globalThis.doc.createElement('div'), { textContent: `kept ${u.rows}` });
  page.sendAgainButton = (s) => made(globalThis.doc, `Send ${s.name} again`, () => did.push(['send', s.key]));
  return page;
}

/** The screens over `page`, in `lang`, the clock at NOW. */
function mount(page, { lang = 'en', storage = null, network = null, ...extra } = {}) {
  const { doc, body } = fakeDom(IDS);
  globalThis.doc = doc;
  const ui = screens.createPanelSources(doc, {
    page, pages, pagesUi: { ...pagesUi, languageOf: () => pages.language(lang), timeZone: () => 'UTC' }, activity, activityUi, network, storage,
    language: () => I18n.language(lang), now: () => NOW, ...extra,
  });
  const $ = (id) => doc.getElementById(id);
  const sources = (list) => page.told.sources.forEach((fn) => fn(list));
  const state = (s) => page.told.state.forEach((fn) => fn(s));
  return { doc, body, ui, $, sources, state };
}

const lines = ($) => $('be-home-list').children.map((li) => li.children[0]).map((b) => [b.getAttribute('class'), ...b.children.map(text)]);

test('the home: a line per source, its state in an icon and words; a line opens its screen, "All sources" comes back to it', async () => {
  const page = fakePage();
  const { $, ui, sources, state, doc } = mount(page);
  sources([BANK, STORE, BROKER]);
  assert.deepEqual(lines($), [
    ['be-home-source be-tone-ok', '✓', 'Example Bank', pages.lastRun('en', BANK.row.last_run, 'UTC').text, '›'],
    ['be-home-source be-tone-error', '✕', 'Example Store', pages.lastRun('en', STORE.row.last_run, 'UTC').text, '›'],
    ['be-home-source be-tone-none', '○', 'Example Broker', 'Not run yet', '›'],
  ]);
  // The icons are hidden from assistive technology: the words say it.
  assert.equal($('be-home-list').children[0].children[0].children[0].getAttribute('aria-hidden'), 'true');
  // Export all going on: running for how long, waiting for the person, up next; the lines kept, their states set.
  const first = $('be-home-list').children[0].children[0];
  state({ running: true, started_at: 'x', results: [result(BANK, { status: 'running', started_at: '2026-12-20T10:00:00Z' }), result(STORE, { waiting: true }), result(BROKER)] });
  assert.equal($('be-home-list').children[0].children[0], first);
  assert.deepEqual(lines($).map((l) => [l[0], l[1], l[3]]), [['be-home-source be-tone-live', '●', 'Running · 1:20'], ['be-home-source be-tone-you', '!', 'Waiting for you to sign in'], ['be-home-source be-tone-next', '◌', 'Up next']]);
  state({ running: true, started_at: 'x', results: [result(BANK, { status: 'running' })] });
  assert.equal(lines($)[0][3], 'Running · 0:00', 'its start not known yet');
  // A line opens its source's screen, its name focused; back: the home, the keyboard on that line.
  await page.told.state[0]({ running: false, started_at: 'x', results: [] });
  await $('be-home-list').children[1].children[0].click();
  assert.deepEqual([$('be-home').hidden, $('be-source').hidden, text($('be-screen-name')), doc.activeElement], [true, false, 'Example Store', $('be-screen-name')]);
  assert.equal(ui.current, 'bundled:store');
  await $('be-back').click();
  assert.deepEqual([$('be-home').hidden, $('be-source').hidden, ui.current, doc.activeElement], [false, true, null, $('be-home-list').children[1].children[0]]);
  // In French.
  const fr = mount(fakePage(), { lang: 'fr' });
  fr.sources([BROKER]);
  assert.deepEqual(lines(fr.$)[0].slice(2, 4), ['Example Broker', pages.lastRun('fr', null, 'UTC').text]);
  fr.state({ running: true, started_at: 'x', results: [result(BROKER, { status: 'running', started_at: '2026-12-20T10:00:00Z' })] });
  assert.equal(lines(fr.$)[0][3], 'En cours · 1:20');
});

test("a source's screen when nothing runs: Export <name> where Export all sends, Sign in after a signed-out run, its last run, Manage, Details", async () => {
  const signedOut = source('bank', 'Example Bank', { at: '2026-12-19T10:00:00Z', outcome: 'signed_out', reason: null }, { last: { ilconto: '2026-12-19T10:00:00Z', files: null }, unsent: { at: '2026-12-19T10:00:00Z', rows: 4 } });
  const page = fakePage();
  const opened = [];
  const { $, ui, sources, doc } = mount(page, { open: (p) => opened.push(p) });
  sources([signedOut]);
  ui.show('bundled:bank');
  const now = $('be-now');
  assert.deepEqual(buttonsOf(now).map((b) => [text(b), b.getAttribute('class')]), [['Export Example Bank', 'be-action-btn primary'], ['Sign in', 'be-action-btn secondary'], ['Change', 'be-link'], ['Send Example Bank again', 'be-link']]);
  // "Change" beside where it goes: Settings › Updating, from the screen itself (no trip to the home).
  const change = find(now, (n) => n.getAttribute('id') === 'be-screen-change');
  assert.deepEqual([change.getAttribute('aria-label'), change.getAttribute('lang')], ['Change where exports go, in Settings', 'en']);
  await change.click();
  assert.deepEqual(opened, ['runner/settings.html#updating']);
  assert.equal(find(now, (n) => n.getAttribute('id') === 'be-screen-sign-in').getAttribute('aria-label'), 'Sign in: Example Bank');
  assert.equal(text(find(now, (n) => (n.getAttribute('class') || '').includes('be-screen-goes'))), I18n.say('en', 'screen_goes_files'));
  assert.ok(all(now).some((n) => n.textContent === 'kept 4'));
  await buttonsOf(now)[0].click();
  await buttonsOf(now)[1].click();
  await buttonsOf(now)[3].click();
  assert.deepEqual(page.did, [['said', ''], ['export', ['bundled:bank'], { ilconto: false, files: true }], ['sign-in', 'bundled:bank'], ['send', 'bundled:bank']]);
  // Its last run in the shared words, when it last reached Il Conto; nothing blocked known.
  assert.deepEqual($('be-result').children.map(text), [pages.lastRun('en', signedOut.row.last_run, 'UTC').text, 'Sent 2026-12-19T10:00:00Z']);
  // Its status region says nothing while nothing changed; not the tab's site: no pause, no "This tab now".
  assert.deepEqual([text($('be-screen-status')), $('be-screen-status').getAttribute('class'), $('be-screen-pause').hidden, $('be-tab-now').hidden], ['', 'be-now-line be-sr-only', true, true]);
  // Manage: in Settings › Sources (Export everything again, Remove, Add sources are there); its Details here.
  assert.equal($('be-screen-manage-row').hidden, false);
  await $('be-script-details').click();
  assert.deepEqual(page.did.slice(4), [['details', 'bank']]);
  // Connected, to Il Conto and files as Settings › Updating says; a store's first export says where it starts.
  const store = mount(fakePage({ to: { ilconto: true, files: true } }), {});
  store.sources([source('store', 'Example Store', null, { start: { day: '2026-11-27' } })]);
  store.ui.show('bundled:store');
  const goes = (m) => text(find(m.$('be-now'), (n) => (n.getAttribute('class') || '').includes('be-screen-goes')));
  assert.equal(goes(store), I18n.say('en', 'screen_goes_both'));
  assert.equal(text(find(store.$('be-now'), (n) => n.getAttribute('data-line') === 'start')), 'From 2026-11-27 for Example Store');
  store.ui.draw();
  assert.deepEqual(store.ui.destinations(), { ilconto: true, files: true });
  // An export that fails says why where the page says errors.
  page.exportThese = async () => { throw new Error('busy now'); };
  sources([signedOut]);
  ui.show('bundled:bank');
  await buttonsOf($('be-now'))[0].click();
  assert.deepEqual(page.did.slice(-1), [['said', 'busy now']]);
  // The source removed elsewhere (another panel, the sources page) while its screen shows: the home.
  sources([]);
  assert.deepEqual([ui.current, $('be-home').hidden, $('be-source').hidden], [null, false, true]);
  assert.ok(doc);
});

test('a supported site not yet a source: "Add and export" (added on this tab\'s page, then exported) or "Just this once"; a replaced one is said', async () => {
  const ADAPTER = { kind: 'bundled', id: 'shop', key: 'bundled:shop', name: 'Example Shop', source: false, last_run: null, replaced_by: null, start: null, unsent: null };
  let here = { tabId: 7, url: 'https://shop.example/orders', adapters: [ADAPTER] };
  const page = fakePage({
    answers: {
      'export-here-state': () => here,
      'export-source-add': () => {
        here = { ...here, adapters: [{ ...ADAPTER, source: true }] };
        return {};
      },
    },
  });
  const { $, ui, doc } = mount(page);
  await ui.followTab(7);
  assert.equal(ui.current, 'bundled:shop');
  assert.equal(doc.activeElement, null, 'the panel following a tab moves no focus');
  const now = $('be-now');
  assert.equal(text(now.children[0]), "Example Shop isn't one of your sources yet.");
  const [add, once] = buttonsOf(now);
  assert.deepEqual([add, once].map((b) => [text(b), b.getAttribute('class'), b.getAttribute('aria-label')]), [
    ['Add and export', 'be-action-btn primary', 'Add and export: Example Shop'], ['Just this once', 'be-action-btn be-quiet', 'Just this once: export Example Shop without adding it'],
  ]);
  // The tab's site: its pause and "This tab now" on its screen; its last run in the shared words.
  assert.deepEqual([$('be-screen-pause').hidden, $('be-tab-now').hidden, $('be-screen-manage-row').hidden], [false, false, true]);
  assert.deepEqual($('be-result').children.map(text), ['Not run yet']);
  await once.click();
  assert.deepEqual(page.did, [['here', { tabId: 7, adapter: { kind: 'bundled', id: 'shop' }, ilconto: false, files: true }]]);
  await add.click();
  assert.deepEqual(page.asked.filter((m) => m.action === 'export-source-add'), [{ action: 'export-source-add', adapter: { kind: 'bundled', id: 'shop' }, url: 'https://shop.example/orders' }]);
  assert.deepEqual(page.did.slice(1), [['said', ''], ['load'], ['export', ['bundled:shop'], { ilconto: false, files: true }]]);
  // Refused: said, nothing exported.
  page.answers = null;
  const refusing = fakePage({ answers: { 'export-here-state': () => ({ tabId: 3, url: 'https://shop.example/', adapters: [ADAPTER] }), 'export-source-add': () => { throw new Error('not an https page'); } } });
  const r = mount(refusing);
  await r.ui.followTab(3);
  await buttonsOf(r.$('be-now'))[0].click();
  assert.deepEqual(refusing.did, [['said', ''], ['said', 'not an https page']]);
  // Replaced by the person's repair: said, nothing to run. Other site scripts of the site: each its own screen.
  const REPAIR = { ...ADAPTER, kind: 'community', id: 'local.shop', key: 'community:local.shop', name: 'Example Shop (AI)' };
  const two = fakePage({ answers: { 'export-here-state': () => ({ tabId: 4, url: 'https://shop.example/', adapters: [{ ...ADAPTER, replaced_by: 'local.shop' }, REPAIR] }) } });
  const t = mount(two);
  await t.ui.followTab(4);
  assert.equal(t.ui.current, 'community:local.shop', 'the one that runs');
  const others = find(t.$('be-now'), (n) => (n.getAttribute('class') || '').includes('be-screen-others'));
  assert.deepEqual([text(others.children[0]), buttonsOf(others).map(text)], ['Other site scripts for this site: ', ['Example Shop']]);
  await buttonsOf(others)[0].click();
  assert.equal(t.ui.current, 'bundled:shop');
  assert.equal(text(find(t.$('be-now'), (n) => n.getAttribute('data-line') === 'replaced')), 'Replaced by your repair');
  assert.equal(t.doc.activeElement, t.$('be-screen-name'));
  // None a source: the one that ran here last, else the first.
  const run = (at) => ({ at, outcome: 'complete', reason: null });
  const several = fakePage({ answers: { 'export-here-state': () => ({ tabId: 6, url: 'https://shop.example/', adapters: [{ ...ADAPTER, key: 'bundled:a', id: 'a' }, { ...ADAPTER, key: 'bundled:b', id: 'b', last_run: run('2026-12-01T10:00:00Z') }, { ...ADAPTER, key: 'bundled:c', id: 'c', last_run: run('2026-12-02T10:00:00Z') }] }) } });
  const sv = mount(several);
  await sv.ui.followTab(6);
  assert.equal(sv.ui.current, 'bundled:c');
  const never = fakePage({ answers: { 'export-here-state': () => ({ tabId: 6, url: 'https://shop.example/', adapters: [{ ...ADAPTER, key: 'bundled:a', id: 'a' }, { ...ADAPTER, key: 'bundled:b', id: 'b', last_run: { outcome: 'complete' } }] }) } });
  const nv = mount(never);
  await nv.ui.followTab(6);
  assert.equal(nv.ui.current, 'bundled:a');
  const only = fakePage({ answers: { 'export-here-state': () => ({ tabId: 5, url: 'https://shop.example/', adapters: [{ ...ADAPTER, replaced_by: 'local.shop' }] }) } });
  const o = mount(only);
  await o.ui.followTab(5);
  assert.equal(o.ui.current, 'bundled:shop', 'one replaced alone: its screen says so');
});

test('following: the tab\'s site, else home; an export\'s source waiting for you, else the one running; the person\'s choice stays until they go to another tab', async () => {
  const answers = { 7: { tabId: 7, url: 'https://bank.example/', adapters: [{ kind: 'bundled', id: 'bank', key: 'bundled:bank', name: 'Example Bank', source: true, last_run: null }] }, 8: { tabId: 8, url: 'https://elsewhere.example/', adapters: [] } };
  let release = null;
  const page = fakePage({
    answers: {
      'export-here-state': (m) => {
        if (m.tabId === 9) return new Promise((resolve) => { release = () => resolve(answers[7]); });
        if (m.tabId === 6) throw new Error('gone');
        return answers[m.tabId];
      },
    },
  });
  const { ui, sources, state, $, doc } = mount(page);
  sources([BANK, STORE]);
  await ui.followTab(7);
  assert.equal(ui.current, 'bundled:bank');
  await ui.followTab(8);
  assert.equal(ui.current, null, 'a site no site script serves: the home');
  await ui.followTab(6);
  assert.deepEqual([ui.current, ui.here.adapters], [null, []], 'no answer: nothing of it');
  // A late answer for a tab no longer followed draws nothing.
  const late = ui.followTab(9);
  await ui.followTab(8);
  release();
  await late;
  assert.equal(ui.current, null);
  // An export starts: its running source, then the one waiting for the person.
  state({ running: true, started_at: 'a', results: [result(BANK, { status: 'running' }), result(STORE)] });
  assert.equal(ui.current, 'bundled:bank');
  state({ running: true, started_at: 'a', results: [result(BANK, { status: 'running' }), result(STORE, { waiting: true, tab_id: 3 })] });
  assert.equal(ui.current, 'bundled:store');
  // Between two (none running, none waiting): where it was.
  state({ running: true, started_at: 'a', results: [result(BANK, { status: 'complete' }), result(STORE)] });
  assert.equal(ui.current, 'bundled:store');
  // The person chose the home: it stays there while the export goes on, and the tab's moves don't take it away.
  ui.show(null, { person: true });
  state({ running: true, started_at: 'a', results: [result(BANK, { status: 'complete' }), result(STORE, { status: 'running' })] });
  await ui.followTab(7);
  assert.equal(ui.current, null);
  // Going to another tab is choosing it, but not while an export runs.
  await ui.followTab(7, { activated: true });
  assert.equal(ui.current, 'bundled:store', 'the export it follows again');
  // Ended: the screen stays, its result on it; a tab's change doesn't take it away, going to a tab does.
  state({ running: false, started_at: 'a', results: [result(BANK, { status: 'complete' }), result(STORE, { status: 'complete' })] });
  await ui.followTab(8);
  assert.equal(ui.current, 'bundled:store');
  await page.told.ended[0]();
  assert.equal(ui.current, 'bundled:store', 'its site read again once it ended');
  await ui.followTab(8, { activated: true });
  assert.equal(ui.current, null);
  // Back on the site's tab from a page the panel opened (Settings closed): the home it was on stays,
  // though nobody chose it; going to that tab is choosing its screen.
  await ui.followTab(7, { stay: true });
  assert.deepEqual([ui.current, ui.here.tabId], [null, 7]);
  await ui.followTab(7, { activated: true });
  assert.equal(ui.current, 'bundled:bank');
  await ui.followTab(8, { activated: true });
  // The keyboard on the screen when the panel moved away from it: on the home's line of that source.
  ui.show('bundled:bank');
  $('be-source').listeners.focusin[0]();
  await ui.followTab(8, { activated: true });
  assert.equal(doc.activeElement, $('be-home-list').children[0].children[0]);
  // The keyboard on the home when the panel opened a screen: on its name.
  $('be-home').listeners.focusin[0]();
  await ui.followTab(7, { activated: true });
  assert.equal(doc.activeElement, $('be-screen-name'));
  // A source removed while its screen shows: the home.
  sources([STORE]);
  await ui.followTab(null);
  assert.equal(ui.current, null);
  ui.show('bundled:bank');
  assert.deepEqual([ui.current, buttonsOf($('be-now')).length], ['bundled:bank', 0], 'only its result in the export that ended left: shown, nothing to start');
});

test('a run going on: what it reads now in the status region (said when its words change), the rows and time beside it, Go to its tab, Stop, "n of m"', async () => {
  const page = fakePage();
  const { $, ui, sources, state } = mount(page);
  sources([BANK, STORE]);
  const reading = (step, extra = {}) => ({ step, since: null, rows: 0, news_at: '2026-12-20T10:01:00Z', sending: false, ...extra });
  state({ running: true, started_at: 'a', results: [result(BANK, { status: 'running', tab_id: 5, started_at: '2026-12-20T10:00:00Z', reading: reading(null) }), result(STORE)] });
  assert.equal(ui.current, 'bundled:bank');
  assert.deepEqual([text($('be-screen-of')), text($('be-screen-status')), $('be-screen-status').getAttribute('class')], ['1 of 2', 'Now: opening the site', 'be-now-line']);
  const read = find($('be-now'), (n) => n.getAttribute('class') === 'be-now-read');
  assert.equal(text(read), 'Nothing read yet · running for 1 min 20 s');
  const [go, stop] = buttonsOf($('be-now'));
  assert.deepEqual([text(go), text(stop), stop.getAttribute('aria-label')], ['Go to its tab', 'Stop', 'Stop Export all']);
  // The next tick: the same nodes, their words set in place.
  state({ running: true, started_at: 'a', results: [result(BANK, { status: 'running', tab_id: 5, started_at: '2026-12-20T10:00:00Z', reading: reading({ message: 'Reading TFSA activity', needs_you: 'sign_in' }, { rows: 41 }) }), result(STORE)] });
  assert.equal(buttonsOf($('be-now'))[0], go);
  assert.equal(text($('be-screen-status')), `Now: Reading TFSA activity ${I18n.say('en', 'screen_needs_sign_in')}`);
  assert.equal(text(read), '41 rows read so far · running for 1 min 20 s');
  await go.click();
  await stop.click();
  assert.deepEqual(page.did, [['front', 'bundled:bank'], ['stop']]);
  // A need it doesn't know: it waits for the person. Quiet for a minute: said. Sending: nothing to answer.
  const once = (r) => {
    state({ running: true, started_at: 'a', results: [result(BANK, { status: 'running', started_at: '2026-12-20T10:00:00Z', reading: r })] });
    return text($('be-screen-status'));
  };
  assert.equal(once(reading({ message: 'x', needs_you: 'other' })), `Now: x ${I18n.say('en', 'screen_needs_you')}`);
  assert.equal(once(reading({ message: 'x' }, { news_at: '2026-12-20T09:00:00Z' })), `Now: x ${I18n.say('en', 'screen_quiet')}`);
  assert.equal(once(reading({ message: 'x' }, { news_at: '2026-12-20T09:00:00Z', sending: true })), 'Now: x');
  assert.equal(once(null), `${I18n.say('en', 'pinned_now', { what: I18n.say('en', 'pinned_step_starting') })}`);
  assert.equal(text($('be-screen-of')), '', 'one source: no "n of m"');
  assert.equal(buttonsOf($('be-now')).map(text).join(), 'Stop', 'no tab yet: no Go to its tab');
  // Stop that fails: said.
  page.stopAll = async () => { throw new Error('no answer'); };
  await buttonsOf($('be-now'))[0].click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(page.did.at(-1), ['said', 'no answer']);
});

test('waiting for you: said, Go to its tab the one main action, Skip this one, Stop; up next: said, Stop', async () => {
  const page = fakePage();
  const { $, ui, sources, state } = mount(page);
  sources([BANK, STORE]);
  const detail = I18n.coded('run_waiting_sign_in', { name: 'Example Bank', position: 1, total: 2 });
  state({ running: true, started_at: 'a', results: [result(BANK, { waiting: true, tab_id: 4, detail }), result(STORE)] });
  assert.equal(text($('be-screen-status')), I18n.say('en', 'screen_waiting', { what: I18n.word('en', detail) }));
  assert.deepEqual(buttonsOf($('be-now')).map((b) => [text(b), b.getAttribute('class')]), [['Go to its tab', 'be-action-btn primary'], ['Skip this one', 'be-link'], ['Stop', 'be-action-btn be-quiet be-screen-stop']]);
  await buttonsOf($('be-now'))[1].click();
  assert.deepEqual(page.did, [['skip', 'bundled:bank']]);
  state({ running: true, started_at: 'a', results: [result(BANK, { waiting: true, detail }), result(STORE)] });
  assert.deepEqual(buttonsOf($('be-now')).map(text), ['Skip this one', 'Stop'], 'its tab closed: no Go to its tab');
  // A step-up's wait: the adapter's words, and Run again before Skip.
  const asks = I18n.coded('run_waiting_step_up', { name: 'Example Bank', position: 1, total: 2, reason: 'Enter the code it asks for' });
  state({ running: true, started_at: 'a', results: [result(BANK, { waiting: true, step_up: true, tab_id: 4, detail: asks }), result(STORE)] });
  assert.equal(text($('be-screen-status')), I18n.say('en', 'screen_waiting', { what: I18n.word('en', asks) }));
  assert.doesNotMatch(text($('be-screen-status')), /sign in/i);
  assert.deepEqual(buttonsOf($('be-now')).map(text), ['Go to its tab', 'Run again', 'Skip this one', 'Stop']);
  await buttonsOf($('be-now'))[1].click();
  assert.deepEqual(page.did.at(-1), ['retry', 'bundled:bank']);
  // A page's wait: the adapter's words, "Open <page>" the one main action, then Go to its tab.
  const opens = I18n.coded('run_waiting_page', { name: 'Example Bank', position: 1, total: 2, reason: 'Press Open History', page: 'History' });
  state({ running: true, started_at: 'a', results: [result(BANK, { waiting: true, page: 'History', tab_id: 4, detail: opens }), result(STORE)] });
  assert.equal(text($('be-screen-status')), I18n.say('en', 'screen_waiting', { what: I18n.word('en', opens) }));
  assert.equal(buttonsOf($('be-now'))[0].getAttribute('class'), 'be-action-btn primary');
  assert.deepEqual(buttonsOf($('be-now')).map(text), ['Open History', 'Go to its tab', 'Skip this one', 'Stop']);
  await buttonsOf($('be-now'))[0].click();
  assert.deepEqual(page.did.at(-1), ['open', 'bundled:bank']);
  // Its run opened its own tab: no tab yet, Open first alone.
  state({ running: true, started_at: 'a', results: [result(BANK, { waiting: true, page: 'History', tab_id: null, detail: opens }), result(STORE)] });
  assert.deepEqual(buttonsOf($('be-now')).map(text), ['Open History', 'Skip this one', 'Stop']);
  ui.show('bundled:store', { person: true });
  assert.equal(text($('be-screen-status')), I18n.say('en', 'screen_next', { n: 2, total: 2 }));
  assert.deepEqual(buttonsOf($('be-now')).map(text), ['Stop']);
  // Another source's screen while one runs: its Export off, and said why.
  state({ running: true, started_at: 'a', results: [result(BANK, { status: 'running' })] });
  assert.equal(buttonsOf($('be-now'))[0].disabled, true);
  assert.equal(text(find($('be-now'), (n) => (n.getAttribute('class') || '').includes('be-screen-goes'))), I18n.say('en', 'screen_busy'));
});

test("during a wait, its last ended run and where it last reached agree: a completed run is never \"Not exported yet\" (the operator's nit of 2026-12-25)", () => {
  const page = fakePage();
  // The page's own words for where it last reached, as the side panel has them.
  page.lastText = (last, more) => lastText(last, undefined, more);
  const { $, ui, sources, state } = mount(page);
  const sent = { ilconto: '2026-12-19T10:00:00Z', files: null };
  const ranOnly = BANK;
  const again = { ...BANK, again: true };
  const neverRan = { ...BROKER, key: BANK.key, name: BANK.name, adapter_id: BANK.adapter_id };
  const opens = I18n.coded('run_waiting_page_none', { name: 'Example Bank', position: 1, total: 1, reason: 'Press Open History', page: 'History' });
  const waiting = { running: true, started_at: 'a', results: [result(BANK, { waiting: true, page: 'History', tab_id: 4, detail: opens })] };
  const ranLine = pages.lastRun('en', BANK.row.last_run, 'UTC').text;
  for (const [s, said] of [
    [{ ...BANK, last: sent }, 'Last sent to Il Conto 2026-12-19'],
    // Its last run read and completed, but reached neither place (nothing sent, or kept elsewhere): said so, not "Not exported yet".
    [ranOnly, 'Its last run read, but nothing was sent to Il Conto or saved as files yet'],
    // "Export everything again" forgot where it last reached: its whole history goes on its next export.
    [again, 'Sends its whole history again on its next export'],
  ]) {
    sources([s]);
    ui.show(BANK.key);
    state(waiting);
    // The waiting state above, its last ended run and where it reached below, agreeing.
    assert.equal(text($('be-screen-status')), I18n.say('en', 'screen_waiting', { what: I18n.word('en', opens) }));
    assert.deepEqual($('be-result').children.map(text), [ranLine, said]);
    assert.ok(!$('be-result').children.map(text).includes('Not exported yet'));
  }
  // Only before any run is it "Not exported yet".
  sources([neverRan]);
  ui.show(BANK.key);
  state(waiting);
  assert.deepEqual($('be-result').children.map(text), ['Not run yet', 'Not exported yet']);
  // The same words in Settings › Sources' list (export-page.js), each language's own.
  assert.equal(lastText({ ilconto: null, files: null }, I18n.words('fr'), { run: { outcome: 'partial' } }), I18n.say('fr', 'sources_last_unsent'));
  assert.equal(lastText({ ilconto: null, files: null }, I18n.words('de'), { run: { outcome: 'failed' } }), I18n.say('de', 'sources_last_none'));
  assert.equal(lastText({ ilconto: null, files: null }, I18n.words('it'), { run: null, again: true }), I18n.say('it', 'sources_last_again'));
});

test('ended: the shared line with what the extension adds, said once; what was blocked, as usual or not, folded; its earlier runs; the network asked for its runs', async () => {
  const selected = [];
  const network = { select: (fn, empty) => selected.push([fn({ runs: { bank: { id: 'bank', started: '1' } } }), empty]) };
  const changed = event();
  const record = (started, blocked, extra = {}) => ({ adapter: { id: 'bank', name: 'Example Bank' }, live: false, started, ended: started, outcome: { outcome: 'complete', reason: null }, contacted: [{ host: 'bank.example' }], blocked, hosts: ['bank.example'], third_parties: [{ domain: 'cdn.partner.example', may: ['scripts'] }], ...extra });
  const tracker = (host, extra = {}) => ({ host, reads: 1, writes: 0, unknown: 0, ...extra });
  let kept = { latest: 'bank', runs: { bank: record('2026-12-20T09:00:00Z', [tracker('ads.example', { note: 'Ads, not needed' }), tracker('cdn.partner.example')]) }, past: {} };
  const storage = { local: { get: async () => ({ [activity.KEY]: kept }) }, onChanged: changed };
  const page = fakePage();
  const { $, ui, sources, state } = mount(page, { storage, network });
  await new Promise((r) => setTimeout(r, 0));
  sources([BANK]);
  ui.show('bundled:bank');
  // Blocked as usual: one muted folded line, each host with its note.
  const blocked = () => $('be-result').children.at(-1);
  assert.deepEqual([blocked().getAttribute('class'), text(blocked().children[0])], ['be-fold be-blocked be-blocked-usual', 'Blocked as usual: 2 hosts']);
  assert.deepEqual(blocked().children[1].children.map(text), ['ads.example (Ads, not needed)', 'cdn.partner.example']);
  assert.deepEqual(selected.at(-1), [[{ id: 'bank', started: '1' }], I18n.say('en', 'screen_history_none')]);
  // A host its site script doesn't expect: a warning, the new one first, the usual ones counted.
  kept = { latest: 'bank', runs: { bank: record('2026-12-20T09:30:00Z', [tracker('ads.example', { note: 'Ads, not needed' }), tracker('odd.example'), tracker('seen.example'), tracker('w.bank.example', { writes: 1, reads: 0, known_writes: [{ method: 'POST', url: '/log', count: 1 }] })]) }, past: { bank: [{ started: '2026-12-19T08:10:00Z', ended: '2026-12-19T08:11:00Z', outcome: { outcome: 'failed', reason: 'timeout' }, contacted: 3, blocked: ['seen.example'], unexpected: 1 }, { started: '2026-12-12T21:03:00Z', ended: null, outcome: null, contacted: 2, blocked: [], unexpected: 0 }] } };
  changed.fire({ [activity.KEY]: { newValue: kept } }, 'local');
  assert.deepEqual([blocked().getAttribute('class'), text(blocked().children[0])], ['be-fold be-blocked be-blocked-warn', '⚠\u00a01 unexpected host blocked']);
  assert.deepEqual(blocked().children[1].children.map(text), ['odd.exampleunexpected', 'ads.example (Ads, not needed)', 'seen.example', 'w.bank.example']);
  assert.deepEqual(blocked().children.slice(2).map(text), ['Blocked as usual: 3 hosts', I18n.say('en', 'screen_blocked_note')]);
  // Its earlier runs, one line each, newest first.
  assert.equal($('be-past-title').hidden, false);
  const day = (iso) => new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(iso));
  assert.deepEqual($('be-past').children.map(text), [
    `${day('2026-12-19T08:10:00Z')}: ${activityUi.outcomeOf({ live: false, outcome: { outcome: 'failed', reason: 'timeout' } }).text} · reached 3 · blocked 1 · 1 unexpected host blocked`,
    `${day('2026-12-12T21:03:00Z')}: ${activityUi.outcomeOf({ live: false, outcome: null }).text} · reached 2 · blocked 0`,
  ]);
  // Other changes of the storage pass by; one with none kept clears it.
  changed.fire({ other: {} }, 'local');
  changed.fire({ [activity.KEY]: { newValue: kept } }, 'session');
  changed.fire({ [activity.KEY]: {} }, 'local');
  assert.deepEqual($('be-result').children.map(text), [pages.lastRun('en', BANK.row.last_run, 'UTC').text, 'Never sent']);
  assert.deepEqual([$('be-past-title').hidden, $('be-past').children.length], [true, 0]);
  // Ended in the export shown: the shared line, what the extension adds under it, said once in the status region.
  const endedState = { running: false, started_at: 'a', results: [result(BANK, { status: 'complete', counts: { transactions: 12 }, read: true })] };
  state(endedState);
  const line = page.progressOf(endedState).lines[0];
  assert.equal(text($('be-screen-status')), `Example Bank: ${line.text}`);
  const shown = $('be-result').children[0].children[0];
  assert.deepEqual(shown.children.map(text), [line.text, 'Review in Il Conto']);
  await buttonsOf(shown)[0].click();
  assert.deepEqual(page.did, [['review', 'bundled:bank']]);
  // Drawn again only when it changed (a button the person is on keeps its focus).
  state({ running: false, started_at: 'a', results: [result(BANK, { status: 'complete', counts: { transactions: 12 }, read: true })] });
  assert.equal($('be-result').children[0].children[0], shown);
  // A run of no source or site of the tab any more (just this once, elsewhere): its result alone, nothing to start.
  state({ running: false, started_at: 'b', results: [{ ...result(source('gone', 'Gone Shop')), status: 'failed' }] });
  ui.show('bundled:gone');
  assert.deepEqual([text($('be-screen-name')), buttonsOf($('be-now')).length, $('be-screen-manage-row').hidden], ['Gone Shop', 0, true]);
  state({ running: false, started_at: 'c', results: [{ ...result(source('gone', 'Gone Shop')), status: 'waiting' }] });
  ui.show('bundled:gone');
  assert.deepEqual($('be-result').children.map(text), ['Not run yet']);
  // No storage kept yet, or none at all.
  const none = mount(fakePage(), { storage: { local: { get: async () => { throw new Error('no'); } }, onChanged: event() } });
  none.sources([BANK]);
  none.ui.show('bundled:bank');
  assert.equal(none.$('be-result').children.length, 2);
  const empty = mount(fakePage(), { storage: { local: { get: async () => ({}) }, onChanged: event() } });
  await new Promise((r) => setTimeout(r, 0));
  empty.sources([BANK]);
  empty.ui.show('bundled:bank');
  assert.equal(empty.$('be-result').children.length, 2);
});

test('with AI on: "build one" on the home for a site no site script serves, "Repair this site script" after a changed site; off, neither', async () => {
  const opened = [];
  const changedRun = { at: '2026-11-28T10:00:00Z', outcome: 'failed', reason: 'site_changed' };
  let here = { tabId: 4, url: 'https://shop.example/', adapters: [], ai: true, fixes: [] };
  const page = fakePage({ answers: { 'export-here-state': () => here } });
  const { $, ui } = mount(page, { open: (p) => opened.push(p) });
  await ui.followTab(4);
  const build = buttonsOf($('be-home-build'))[0];
  assert.deepEqual([text(build), build.getAttribute('id')], ['This site has no site script: build one', 'be-build-one']);
  await build.click();
  assert.deepEqual(opened, ['runner/build.html?tab=4']);
  here = { ...here, adapters: [{ kind: 'bundled', id: 'shop', key: 'bundled:shop', name: 'Example Shop', source: false, last_run: changedRun }] };
  await ui.followTab(4);
  const repair = find($('be-now'), (n) => n.getAttribute('data-action') === 'repair');
  assert.equal(repair.getAttribute('aria-label'), 'Repair Example Shop');
  await repair.click();
  assert.equal(opened.at(-1), 'runner/build.html?tab=4&repair=shop');
  here = { ...here, ai: false };
  await ui.followTab(4);
  assert.equal(find($('be-now'), (n) => n.getAttribute('data-action') === 'repair'), undefined);
  here = { ...here, adapters: [] };
  await ui.followTab(4);
  assert.equal($('be-home-build').children.length, 0);
});

test("Il Conto's own fix of a repaired site script, or its version of the person's submission: checked on this page, then chosen (ADR-1181, ADR-1183)", async () => {
  const saved = [];
  const opened = [];
  let check = { ok: true, outcome: 'complete' };
  const REPAIR = { kind: 'community', id: 'local.bank', key: 'community:local.bank', name: 'Example Bank (AI)', source: true, last_run: null };
  let fixes = [{ id: 'local.bank', name: 'Example Bank (AI)', original: 'bank', original_name: 'Example Bank', version: '1.1.0' }];
  let hereAdapters = [REPAIR];
  const page = fakePage({
    answers: {
      'export-here-state': () => ({ tabId: 4, url: 'https://bank.example/', adapters: hereAdapters, ai: true, fixes }),
      'repair-check': (m) => {
        if (check === null) throw new Error('busy');
        assert.deepEqual([m.id, m.tabId, m.since], ['local.bank', 4, '2026-11-03']);
        return check;
      },
      'repair-choose': (m) => {
        if (m.keep === 'fail') throw new Error('it failed');
        if (m.keep === 'official') fixes = [];
        return m.keep === 'official' ? { removed: true, files: { 'pages/a.html': 'a' }, adapter: { 'adapter.json': '{}' } } : { removed: false };
      },
    },
  });
  const { $, ui } = mount(page, { open: (p) => opened.push(p), since: () => '2026-11-03', save: (name, files) => saved.push([name, files]) });
  await ui.followTab(4);
  const box = () => find($('be-now'), (n) => n.getAttribute('data-fix') === 'local.bank');
  const action = (name) => find(box(), (n) => n.getAttribute('data-action') === name);
  assert.match(text(box()), /Il Conto's own fix of Example Bank arrived \(1\.1\.0\)/);
  await action('fix-check').click();
  assert.match(text(box()), /passed its check here/);
  assert.deepEqual(buttonsOf(box()).map((b) => b.getAttribute('data-action')), ['fix-official', 'fix-keep'], 'the fix first, the default');
  await action('fix-official').click();
  assert.deepEqual(saved, [['local.bank.zip', { 'pages/a.html': 'a', 'adapter.json': '{}' }]]);
  assert.equal(box(), undefined);
  assert.equal(text($('be-screen-status')), "Il Conto's fix of Example Bank runs now; your repair's files were saved as a zip.");
  // Failed its check: the repair the default; kept.
  fixes = [{ id: 'local.bank', name: 'x', original: 'bank', original_name: 'Example Bank', version: '1.2.0' }];
  check = { ok: false, outcome: 'site_changed' };
  await ui.followTab(4, { activated: true });
  await action('fix-check').click();
  assert.deepEqual(buttonsOf(box()).map((b) => b.getAttribute('data-action')), ['fix-keep', 'fix-official']);
  await action('fix-keep').click();
  assert.equal(text($('be-screen-status')), 'Your repair of Example Bank stays.');
  // A check or a choice that fails says why.
  check = null;
  await ui.followTab(4, { activated: true });
  await action('fix-check').click();
  assert.equal(text($('be-screen-status')), 'busy');
  check = { ok: true, outcome: 'complete' };
  await action('fix-check').click();
  const ask = page.ask;
  page.ask = async (m) => (m.action === 'repair-choose' ? ask({ ...m, keep: 'fail' }) : ask(m));
  await action('fix-keep').click();
  assert.equal(text($('be-screen-status')), 'it failed');
  page.ask = ask;
  // Accepted from the person's submission: only listed (added from the catalogue first), then arrived, kept or switched to.
  fixes = [{ id: 'local.bank', name: 'x', original: 'bank', original_name: 'Example Bank', version: null, accepted: 'listed' }];
  await ui.followTab(4, { activated: true });
  assert.deepEqual(buttonsOf(box()).map((b) => b.getAttribute('data-action')), ['fix-catalogue']);
  await action('fix-catalogue').click();
  assert.deepEqual(opened, ['runner/catalogue.html']);
  fixes = [{ id: 'local.bank', name: 'x', original: 'bank', original_name: 'Example Bank', version: '1.0.0', accepted: 'catalogue' }];
  await ui.followTab(4, { activated: true });
  assert.match(text(box()), /Il Conto's own Example Bank arrived \(1\.0\.0\), accepted from your submission/);
  await action('fix-check').click();
  assert.deepEqual(buttonsOf(box()).map(text), ["Switch to Il Conto's", 'Keep my copy']);
  await action('fix-keep').click();
  assert.equal(text($('be-screen-status')), "Your copy stays; Il Conto's Example Bank stays beside it.");
  fixes = [{ id: 'local.bank', name: 'x', original: 'bank', original_name: 'Example Bank', version: '1.0.1', accepted: 'bundled' }];
  await ui.followTab(4, { activated: true });
  // The person chose the copy's screen; switched, the copy (and its screen) gone: Il Conto's one's screen says so.
  ui.show(REPAIR.key, { person: true });
  await action('fix-check').click();
  const ask2 = page.ask;
  page.ask = async (m) => {
    const out = await ask2(m);
    if (m.action === 'repair-choose') hereAdapters = [{ ...REPAIR, kind: 'bundled', id: 'bank', key: 'bundled:bank', name: 'Example Bank', source: false }];
    return out;
  };
  await action('fix-official').click();
  assert.equal(ui.current, 'bundled:bank');
  assert.equal(text($('be-screen-status')), "Il Conto's Example Bank runs now; your copy's files were saved as a zip.");
});

test('minutes, and in its page the file gives the panel IlContoPanelSources', () => {
  assert.deepEqual([screens.minutes(0), screens.minutes(80_000), screens.minutes(-5), screens.minutes(3_600_000)], ['0:00', '1:20', '0:00', '60:00']);
  const ctx = inBrowser(['runner/live-line.js', 'runner/panel-sources.js'], {});
  assert.equal(typeof ctx.IlContoPanelSources.createPanelSources, 'function');
  // Every new word in the six languages, the English ones as English writes them.
  for (const lang of ['en', 'fr', 'it', 'de', 'es', 'pt']) {
    const t = I18n.words(lang);
    for (const key of ['screen_add_and_export_label', 'screen_just_once_label', 'screen_export', 'screen_remove', 'screen_not_source']) assert.match(t(key, { name: 'X' }), /X/, `${lang} ${key}`);
    // A button's name starts with the words it shows (WCAG 2.5.3).
    assert.ok(t('screen_add_and_export_label', { name: 'X' }).startsWith(t('screen_add_and_export')) && t('screen_just_once_label', { name: 'X' }).startsWith(t('screen_just_once')), lang);
  }
});

test("a source Il Conto has no run of (files saved, not connected): its line and screen say its adapter's last run in this browser", async () => {
  const changed = event();
  const ended = (outcome) => ({ adapter: { id: 'broker' }, live: false, started: '2026-12-20T09:00:00Z', ended: '2026-12-20T09:05:00Z', outcome, contacted: [], blocked: [], hosts: [] });
  let kept = { latest: 'broker', runs: { broker: ended({ outcome: 'complete', reason: null }) }, past: {} };
  const storage = { local: { get: async () => ({ [activity.KEY]: kept }) }, onChanged: changed };
  const { $, ui, sources } = mount(fakePage(), { storage });
  await new Promise((r) => setTimeout(r, 0));
  // One without its adapter's id: the key's.
  const local = { ...source('broker', 'Example Broker'), adapter_id: undefined };
  sources([local]);
  const line = () => text(find($('be-home-list'), (n) => n.getAttribute('class') === 'be-home-state'));
  const ran = pages.lastRun('en', { at: '2026-12-20T09:05:00Z', outcome: 'complete', reason: null }, 'UTC');
  assert.equal(line(), ran.text);
  ui.show('bundled:broker');
  assert.equal(text($('be-result').children[0]), ran.text);
  // A run that ended with no outcome (stopped as the browser closed) says none.
  kept = { latest: 'broker', runs: { broker: ended(null) }, past: {} };
  changed.fire({ [activity.KEY]: { newValue: kept } }, 'local');
  assert.equal(line(), pages.lastRun('en', null, 'UTC').text);
  // Il Conto's own run first.
  sources([BANK]);
  assert.equal(line(), pages.lastRun('en', BANK.row.last_run, 'UTC').text);
});

test("a screen says again where its Export sends when Settings › Updating's choice changes, or the connection does", () => {
  const page = fakePage();
  const { $, ui, sources } = mount(page);
  sources([BANK]);
  ui.show('bundled:bank');
  const goes = () => text(find($('be-now'), (n) => (n.getAttribute('class') || '').includes('be-screen-goes')));
  assert.equal(goes(), I18n.say('en', 'screen_goes_files'));
  // Chosen in Settings (told with the steps): a change.
  page.to = { ilconto: true, files: true };
  page.told.steps.forEach((fn) => fn({ connect: true }));
  assert.equal(goes(), I18n.say('en', 'screen_goes_both'));
  page.to = { ilconto: true, files: false };
  page.told.steps.forEach((fn) => fn({ connect: true }));
  assert.equal(goes(), I18n.say('en', 'screen_goes_ilconto'));
  // The connection gone: files.
  page.to = { ilconto: false, files: true };
  page.told.steps.forEach((fn) => fn({ connect: false }));
  assert.equal(goes(), I18n.say('en', 'screen_goes_files'));
});

test('the tab leaving the site of the screen shown: the panel follows it, though the person chose that screen; a screen of another site stays', async () => {
  let site = { tabId: 6, url: 'https://bank.example/', adapters: [{ kind: 'bundled', id: 'bank', key: 'bundled:bank', name: 'Example Bank', source: true, last_run: null, replaced_by: null, start: null, unsent: null }] };
  const page = fakePage({ answers: { 'export-here-state': () => site } });
  const { ui, sources } = mount(page);
  sources([BANK, STORE]);
  await ui.followTab(6);
  assert.equal(ui.current, 'bundled:bank');
  ui.show('bundled:bank', { person: true });
  // A page of it loading (no address yet, or none with a host), its site scripts not said: the screen stays.
  site = { tabId: 6, url: null, adapters: [] };
  await ui.followTab(6);
  assert.equal(ui.current, 'bundled:bank');
  site = { tabId: 6, url: 'https://bank.example/', adapters: [] };
  await ui.followTab(6);
  assert.equal(ui.current, 'bundled:bank');
  site = { tabId: 6, url: 'about:blank', adapters: [] };
  await ui.followTab(6);
  assert.equal(ui.current, 'bundled:bank');
  site = { tabId: 6, url: 'https://bank.example/', adapters: [{ kind: 'bundled', id: 'bank', key: 'bundled:bank', name: 'Example Bank', source: true, last_run: null, replaced_by: null, start: null, unsent: null }] };
  await ui.followTab(6);
  // The same tab to another site: the home (its site's screen gone with it).
  site = { tabId: 6, url: 'https://driver.example/', adapters: [] };
  await ui.followTab(6);
  assert.equal(ui.current, null);
  // Back on the bank; the person chooses the store's screen; the tab leaves again: the store's stays.
  site = { ...site, url: 'https://bank.example/', adapters: [{ kind: 'bundled', id: 'bank', key: 'bundled:bank', name: 'Example Bank', source: true, last_run: null, replaced_by: null, start: null, unsent: null }] };
  await ui.followTab(6);
  ui.show('bundled:store', { person: true });
  site = { tabId: 6, url: 'https://driver.example/', adapters: [] };
  await ui.followTab(6);
  assert.equal(ui.current, 'bundled:store');
});

test("the same tab asked twice, the first ask answering last with the site before: the latest ask's answer stays (Firefox's tag gate, 2027-01-01)", async () => {
  const bank = { tabId: 6, url: 'https://bank.example/', adapters: [{ kind: 'bundled', id: 'bank', key: 'bundled:bank', name: 'Example Bank', source: true, last_run: null, replaced_by: null, start: null, unsent: null }] };
  let release = null;
  let answer = () => bank;
  const page = fakePage({ answers: { 'export-here-state': () => answer() } });
  const { ui, sources } = mount(page);
  sources([BANK, STORE]);
  await ui.followTab(6);
  ui.show('bundled:bank', { person: true });
  // The address changes: the first ask still sees the bank's page and answers late.
  answer = () => new Promise((resolve) => { release = () => resolve(bank); });
  const first = ui.followTab(6);
  // The page loaded: the second ask sees the other site and answers at once.
  answer = () => ({ tabId: 6, url: 'https://driver.example/', adapters: [] });
  await ui.followTab(6);
  assert.equal(ui.current, null, 'the other site: the home');
  release();
  await first;
  assert.deepEqual([ui.current, ui.here.url], [null, 'https://driver.example/']);
});

test("the tab's lead site script: a source first, else the one that ran here last (exported, or run in this browser), else the first", () => {
  const one = (id, extra = {}) => ({ kind: 'bundled', id, key: `bundled:${id}`, name: id, source: false, last_run: null, replaced_by: null, ...extra });
  const tab = { adapters: [one('a'), one('b'), one('c', { last_run: { at: '2026-12-19T09:00:00Z', outcome: 'complete', reason: null } })] };
  assert.equal(screens.leadOf(tab).id, 'c', 'its last export');
  const kept = { latest: 'b', runs: { b: { ended: '2026-12-19T10:00:00Z' }, a: { live: true, ended: null } } };
  assert.equal(screens.leadOf(tab, kept).id, 'b', 'its run in this browser, later');
  assert.equal(screens.leadOf({ adapters: [one('a'), one('b')] }, { runs: {} }).id, 'a', 'none ran: the first');
  assert.equal(screens.leadOf({ adapters: [one('a'), one('b', { source: true })] }, kept).id, 'b', 'a source first');
  assert.equal(screens.leadOf({ adapters: [] }), null);
});

test("one status region per screen (the redesign's constraints): what the page says goes to the home's, or the screen's shown, an error in sight; moving on clears it", () => {
  const page = fakePage();
  const { $, ui, sources } = mount(page);
  sources([BANK]);
  // On the home: its own region, an error marked so.
  page.status({ text: 'Connected to https://money.example.', lang: 'en', error: false });
  assert.deepEqual([text($('be-home-status')), $('be-home-status').getAttribute('class'), $('be-home-status').getAttribute('lang')], ['Connected to https://money.example.', 'be-status', 'en']);
  page.status({ text: 'busy now', lang: 'fr', error: true });
  assert.deepEqual([text($('be-home-status')), $('be-home-status').getAttribute('class'), $('be-home-status').getAttribute('lang')], ['busy now', 'be-status error', 'fr']);
  // A screen: the home's cleared; what is said there in its region, in sight while it says it.
  ui.show('bundled:bank');
  assert.equal(text($('be-home-status')), '');
  assert.equal($('be-screen-status').getAttribute('class'), 'be-now-line be-sr-only');
  page.status({ text: 'tracker.example: Asking…', lang: 'en', error: false });
  assert.deepEqual([text($('be-screen-status')), $('be-screen-status').getAttribute('class')], ['tracker.example: Asking…', 'be-now-line']);
  page.status({ text: 'the extension was refused', lang: 'en', error: true });
  assert.deepEqual([text($('be-screen-status')), $('be-screen-status').getAttribute('class')], ['the extension was refused', 'be-now-line be-now-error']);
  page.status({ text: '', lang: 'en', error: true });
  assert.deepEqual([text($('be-screen-status')), $('be-screen-status').getAttribute('class')], ['', 'be-now-line be-sr-only']);
  // Back home: the screen's note forgotten.
  page.status({ text: 'x', lang: 'en', error: true });
  ui.show(null);
  ui.show('bundled:bank');
  assert.equal(text($('be-screen-status')), '');
});
