// The toolbar popup (runner/popup.js, the redesign of 2026-12-19, step 3):
// about the tab it opened over only, in its three states (a supported site,
// a source or not yet; a page it doesn't run on; not connected), its one
// main action, the live line of a run going on, an export started elsewhere
// followed, on a small fake DOM. Synthetic sites only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, fakeDom, inBrowser, load, tick } from './helpers/runner.mjs';
import { pages, pagesUi } from './helpers/source-pages.mjs';

// The side panel's screens (runner/panel-sources.js), which the popup loads before its own script.
globalThis.IlContoPanelSources = load('runner/panel-sources.js');
const popup = load('runner/popup.js');
const pauseUi = load('runner/pause-ui.js');
const I18n = load('runner/i18n.js');
const activity = load('runner/activity.js');
const LiveLine = load('runner/live-line.js');
const { OUTPUTS_KEY, FOLLOW_MS } = load('runner/export-page.js');
const { CHANGED } = load('runner/export-all.js');

const IDS = ['be-stale', 'be-stale-text', 'be-stale-reload', 'be-popup-chip', 'be-popup-site', 'be-popup-name', 'be-popup-last', 'be-popup-blocked', 'be-popup-off', 'be-popup-off-text', 'be-popup-count',
  'be-popup-status', 'be-popup-now', 'be-open-panel', 'be-popup-pause', 'be-pause-host'];
const NOW = Date.parse('2026-12-20T10:01:20Z');
const SITE = { label: 'Example Bank', domains: ['bank.example'], adapters: [{ id: 'bank', name: 'Example Bank' }] };
const BANK = { kind: 'bundled', id: 'bank', key: 'bundled:bank', name: 'Example Bank', source: true, last_run: { at: '2026-12-19T10:00:00Z', outcome: 'complete', reason: null }, replaced_by: null, unsent: null, start: null };
const ROW = (key, name, last = null) => ({ key, name, kind: 'adapter', outputs: ['transactions'], countries: ['CA'], places: ['extension'], sign_in_url: 'https://bank.example/', sign_in_when: 'signed_out', last_run: last, updating: false });
const SOURCES = [{ key: 'bundled:bank', name: 'Example Bank', row: ROW('bundled:bank', 'Example Bank', BANK.last_run) }, { key: 'bundled:store', name: 'Example Store', row: ROW('bundled:store', 'Example Store', { at: '2026-12-19T10:00:00Z', outcome: 'signed_out', reason: null }) }];
const result = (extra = {}) => ({ key: 'bundled:bank', name: 'Example Bank', status: 'waiting', reason: null, detail: null, tab_id: null, own_tab: false, waiting: false, started_at: null, reading: null, ...extra });
const IDLE = { running: false, started_at: null, results: [] };

/** Every element under `node` (itself first). */
function all(node, out = []) {
  out.push(node);
  for (const kid of node.children || []) if (kid.children) all(kid, out);
  return out;
}
const text = (node) => node.textContent;
const buttonsOf = (node) => all(node).filter((n) => n.tagName === 'BUTTON');
const byIdIn = (node, id) => all(node).find((n) => n.getAttribute && n.getAttribute('id') === id);

/**
 * The browser, faked: the background's answers (`answers`, by action, each
 * a value or a function of the message), what it was sent.
 */
function fakeApi(answers = {}) {
  const sent = [];
  const defaults = {
    'pause-state': { host: 'bank.example', site: SITE, paused: null, notice: null, other: null },
    'export-here-state': { tabId: 7, url: 'https://bank.example/accounts', adapters: [BANK] },
    'ilconto-state': { connected: true, url: 'https://money.example' },
    'export-sources': SOURCES,
    'export-state': IDLE,
  };
  const api = {
    sent,
    answers: { ...defaults, ...answers },
    runtime: {
      getURL: (f) => `chrome-extension://ext/${f}`,
      sendMessage: async (m) => {
        sent.push(m);
        const a = api.answers[m.action];
        if (a instanceof Error) return { ok: false, error: { code: 'failed', message: a.message, word: 'sources_no_answer', params: {} } };
        return { ok: true, value: typeof a === 'function' ? a(m) : a === undefined ? null : a };
      },
    },
    storage: { onChanged: event(), local: { get: async () => ({ [activity.KEY]: api.kept }) } },
    kept: null,
    sidePanel: { open: async (d) => sent.push(['sidePanel', d]) },
    sidebarAction: { open: async () => sent.push(['sidebar']) },
    tabs: { query: async () => [{ id: 7, windowId: 3 }], create: async (d) => sent.push(['tab', d]), onActivated: event(), onUpdated: event() },
  };
  return api;
}

/** The popup over a fake DOM, in `lang`, the clock at NOW; `outputs`: where Export all sends, as kept. */
function made({ answers = {}, firefox = false, lang = 'en', outputs = { ilconto: true, files: false } } = {}) {
  const { doc, byId } = fakeDom(IDS);
  const api = fakeApi(answers);
  const timers = [];
  const pause = pauseUi.createPauseUi(doc, byId('be-pause-host'), api, { embedded: true, bare: true, language: lang });
  const p = popup.createPopup(doc, api, firefox, pause, {
    pages, pagesUi: { ...pagesUi, languageOf: () => pages.language(lang), timeZone: () => 'UTC' }, activity, language: lang, now: () => NOW,
    setTimeout: (fn, ms) => timers.push([fn, ms]), outputs: () => outputs,
  });
  return { doc, byId, api, p, timers, sent: () => api.sent.filter((m) => !['pause-state', 'export-here-state', 'ilconto-state', 'export-sources', 'export-state'].includes(m.action)) };
}

test('over a source: its name, its last run in the shared words, what it blocked folded; Export <name> where Export all sends; the panel and the pause beside it', async () => {
  const { byId, api, p, sent } = made();
  const tracker = (host, extra = {}) => ({ host, reads: 1, writes: 0, unknown: 0, ...extra });
  api.kept = { latest: 'bank', runs: { bank: { adapter: { id: 'bank', name: 'Example Bank' }, live: false, started: '2026-12-19T10:00:00Z', ended: '2026-12-19T10:00:30Z', outcome: { outcome: 'complete', reason: null }, contacted: [{ host: 'bank.example' }], blocked: [tracker('ads.example', { note: 'Ads, not needed' })], hosts: ['bank.example'], known_blocked: [{ host: 'ads.example' }] } }, past: {} };
  api.answers['pause-state'] = { host: 'bank.example', site: SITE, paused: null, notice: { adapter: { id: 'bank' }, seen: false, notice: { text: 'x', blocked: [] } }, other: null };
  assert.equal((await p.show({ id: 7, windowId: 3 })).text, 'The extension runs on Example Bank.');
  assert.deepEqual([byId('be-popup-site').hidden, byId('be-popup-off').hidden, text(byId('be-popup-name'))], [false, true, 'Example Bank']);
  assert.equal(text(byId('be-popup-last')), pages.lastRun('en', BANK.last_run, 'UTC').text);
  assert.equal(byId('be-popup-last').getAttribute('class'), 'be-adapter-meta be-source-last be-tone-ok');
  assert.deepEqual([text(byId('be-popup-chip')), byId('be-popup-chip').getAttribute('class'), byId('be-popup-chip').hidden], ['Connected', 'be-chip be-chip-on', false]);
  const blocked = byId('be-popup-blocked').children[0];
  assert.equal(blocked.tagName, 'DETAILS');
  assert.match(text(blocked), /^Blocked as usual: 1 host/);
  // Its notice shown: seen (the badge's "!" goes).
  assert.deepEqual(sent().filter((m) => m.action === 'notice-seen'), [{ action: 'notice-seen', adapter: 'bank' }]);
  // Nothing runs: the status region says nothing, out of sight; one main action; where it goes.
  assert.deepEqual([text(byId('be-popup-status')), byId('be-popup-status').getAttribute('class')], ['', 'be-now-line be-sr-only']);
  const [go] = buttonsOf(byId('be-popup-now'));
  assert.deepEqual([text(go), go.getAttribute('class'), go.disabled], ['Export Example Bank', 'be-action-btn primary', false]);
  assert.match(text(byId('be-popup-now')), /It goes to your Il Conto, as Export all sends\./);
  assert.deepEqual([byId('be-open-panel').hidden, byId('be-open-panel').getAttribute('class'), byId('be-popup-pause').hidden], [false, 'be-action-btn be-quiet', false]);
  // Drawn again, the same: its blocked fold stays the one drawn (a fold opened stays open).
  p.draw();
  assert.equal(byId('be-popup-blocked').children[0], blocked);
  // Export: that source alone, to Il Conto as Export all's boxes say; then followed.
  api.answers['export-state'] = { running: true, started_at: 'a', results: [result({ status: 'running', started_at: '2026-12-20T10:00:00Z', tab_id: 12, reading: { step: { message: 'Reading TFSA activity', done: 0, total: null, needs_you: null }, since: '2026-12-12', rows: 41, news_at: '2026-12-20T10:01:00Z' } })] };
  await go.click();
  assert.deepEqual(sent().at(-1), { action: 'export-all', keys: ['bundled:bank'], ilconto: true, files: false });
  // While it runs: the live line in the status region, its rows and time under it, Go to its tab.
  assert.equal(text(byId('be-popup-status')), 'Now: Reading TFSA activity (since 2026-12-12)');
  assert.equal(byId('be-popup-status').getAttribute('class'), 'be-now-line');
  assert.deepEqual(byId('be-popup-now').children.map(text), ['41 rows read so far · running for 1 min 20 s', 'Go to its tab']);
  const front = buttonsOf(byId('be-popup-now'))[0];
  assert.equal(front.getAttribute('aria-label'), 'Go to its tab: Example Bank');
  await front.click();
  assert.deepEqual(sent().at(-1), { action: 'export-front', key: 'bundled:bank' });
  // In the person's own tab: "Reading in your tab", no Go to its tab (that tab is the one they are on).
  api.answers['export-state'] = { running: true, started_at: 'a', results: [result({ status: 'running', started_at: '2026-12-20T10:00:00Z', tab_id: 7, own_tab: true, reading: null })] };
  await p.follow();
  assert.equal(text(byId('be-popup-status')), 'Now: opening the site');
  assert.deepEqual(byId('be-popup-now').children.map(text), ['Nothing read yet · running for 1 min 20 s', I18n.say('en', 'screen_own_tab')]);
  assert.equal(byId('be-popup-now').children[1].getAttribute('data-line'), 'own-tab');
  // It ended: its last run again, and how it ended said once.
  const ended = { ...BANK, last_run: { at: '2026-12-20T10:01:20Z', outcome: 'failed', reason: 'timeout' } };
  api.answers['export-state'] = { running: false, started_at: 'a', results: [result({ status: 'failed', reason: 'timeout' })] };
  api.answers['export-here-state'] = { tabId: 7, url: 'https://bank.example/accounts', adapters: [ended] };
  await p.follow();
  // In the panel's words: the shared progress model's line for it.
  const line = pages.progress('en', LiveLine.progressInput(api.answers['export-state'])).lines[0].text;
  assert.equal(text(byId('be-popup-status')), `Example Bank: ${line}`);
  assert.match(line, /^failed/);
  assert.equal(byId('be-popup-last').getAttribute('class'), 'be-adapter-meta be-source-last be-tone-error');
  assert.equal(text(buttonsOf(byId('be-popup-now'))[0]), 'Export Example Bank');
});

test("a supported site that isn't a source yet: Add and export, a quiet Just this once; off while another export runs; a repaired one says so", async () => {
  const site = { ...BANK, source: false, last_run: null };
  const { byId, api, p, sent } = made({ answers: { 'export-here-state': { tabId: 7, url: 'https://bank.example/accounts', adapters: [site] } }, outputs: null });
  await p.show({ id: 7, windowId: 3 });
  assert.equal(text(byId('be-popup-last')), 'Not run yet');
  assert.equal(byId('be-popup-now').children.map(text)[0], 'Example Bank isn\'t one of your sources yet.');
  const [add, once] = buttonsOf(byId('be-popup-now'));
  assert.deepEqual([text(add), add.getAttribute('aria-label'), text(once), once.getAttribute('aria-label'), once.getAttribute('class')], ['Add and export', 'Add and export: Example Bank', 'Just this once', 'Just this once: export Example Bank without adding it', 'be-action-btn be-quiet']);
  // Where it goes, nothing kept, connected: To Il Conto alone (ADR-1005 decision 14).
  assert.deepEqual(p.destinations(), { ilconto: true, files: false });
  assert.match(text(byId('be-popup-now')), /It goes to your Il Conto, as Export all sends\./);
  // Add and export: added with this tab's page, then exported now.
  await add.click();
  assert.deepEqual(sent().slice(-2), [{ action: 'export-source-add', adapter: { kind: 'bundled', id: 'bank' }, url: 'https://bank.example/accounts' }, { action: 'export-all', keys: ['bundled:bank'], ilconto: true, files: false }]);
  // Just this once: on this tab, not added.
  await buttonsOf(byId('be-popup-now'))[1].click();
  assert.deepEqual(sent().at(-1), { action: 'export-here', tabId: 7, adapter: { kind: 'bundled', id: 'bank' }, ilconto: true, files: false });
  // Another export runs: both off, said why.
  api.answers['export-state'] = { running: true, started_at: 'b', results: [result({ key: 'bundled:other', name: 'Other', status: 'running' })] };
  await p.follow();
  assert.deepEqual(buttonsOf(byId('be-popup-now')).map((b) => b.disabled), [true, true]);
  assert.match(text(byId('be-popup-now')), new RegExp(I18n.say('en', 'screen_busy').replace(/[.:]/g, '.')));
  // Replaced by the person's repair: said, nothing to start.
  api.answers['export-here-state'] = { tabId: 7, url: 'https://bank.example/accounts', adapters: [{ ...site, replaced_by: 'local.bank' }] };
  api.answers['export-state'] = IDLE;
  await p.show({ id: 7, windowId: 3 });
  assert.deepEqual([byId('be-popup-now').children.map(text), buttonsOf(byId('be-popup-now'))], [[I18n.say('en', 'here_replaced')], []]);
});

test('in Export all: up next, or waiting for the person with Go to its tab first; to Il Conto and files where both are ticked', async () => {
  const { byId, api, p } = made({ outputs: { ilconto: true, files: true } });
  api.answers['export-state'] = { running: true, started_at: 'a', results: [result({ key: 'bundled:other', name: 'Other', status: 'running' }), result()] };
  await p.show({ id: 7, windowId: 3 });
  assert.equal(text(byId('be-popup-status')), 'Now: up next, 2 of 2 in Export all.');
  assert.deepEqual(byId('be-popup-now').children, []);
  api.answers['export-state'] = { running: true, started_at: 'a', results: [result({ status: 'waiting', waiting: true, tab_id: 9, detail: I18n.coded('sources_live_sign_in') })] };
  await p.follow();
  assert.equal(text(byId('be-popup-status')), 'Now: waiting for you. Waiting for you to sign in');
  assert.deepEqual(buttonsOf(byId('be-popup-now')).map((b) => [text(b), b.getAttribute('class')]), [['Go to its tab', 'be-action-btn primary']]);
  // Waiting without a tab of its own yet: nothing to go to.
  api.answers['export-state'] = { running: true, started_at: 'a', results: [result({ status: 'waiting', waiting: true, detail: I18n.coded('sources_live_sign_in') })] };
  await p.follow();
  assert.deepEqual(buttonsOf(byId('be-popup-now')), []);
  // Running without a tab of its own yet: its read line alone.
  api.answers['export-state'] = { running: true, started_at: 'a', results: [result({ status: 'running', started_at: '2026-12-20T10:01:00Z' })] };
  await p.follow();
  assert.deepEqual(byId('be-popup-now').children.map(text), ['Nothing read yet · running for 20 s']);
  api.answers['export-state'] = IDLE;
  await p.follow();
  assert.match(text(byId('be-popup-now')), /It goes to your Il Conto and saves files, as Export all does\./);
});

test("on a page it doesn't run on: connected, nothing to do there, the sources and those needing you, Open the panel; not connected, Set up", async () => {
  for (const firefox of [false, true]) {
    const { byId, api, p, sent } = made({ firefox, answers: { 'pause-state': { host: 'driver.example', site: null, paused: null, notice: null, other: null }, 'export-here-state': { tabId: 7, url: 'https://driver.example/', adapters: [] } } });
    await p.show({ id: 7, windowId: 3 });
    assert.deepEqual([byId('be-popup-site').hidden, byId('be-popup-off').hidden], [true, false]);
    assert.equal(text(byId('be-popup-off-text')), 'Nothing to do on this page.');
    assert.equal(text(byId('be-popup-count')), 'Your sources: 2 · 1 needs you');
    assert.deepEqual([byId('be-open-panel').hidden, byId('be-open-panel').getAttribute('class')], [false, 'be-action-btn primary']);
    // No pause there, and no notice seen.
    assert.equal(byId('be-popup-pause').hidden, true);
    assert.equal(sent().some((m) => m.action === 'notice-seen'), false);
    await byId('be-open-panel').click();
    assert.deepEqual(api.sent.at(-1), firefox ? ['sidebar'] : ['sidePanel', { windowId: 3 }]);
    // One waiting for the person in the export going on counts, rather than its last run.
    api.answers['export-state'] = { running: true, started_at: 'a', results: [result({ waiting: true }), result({ key: 'bundled:store', name: 'Example Store', status: 'running' })] };
    await p.follow();
    assert.equal(text(byId('be-popup-count')), 'Your sources: 2 · 1 needs you');
    // None yet.
    api.answers['export-sources'] = [];
    api.answers['export-state'] = IDLE;
    await p.show({ id: 7, windowId: 3 });
    assert.equal(text(byId('be-popup-count')), 'No sources yet: add them in Settings.');
    // Paused everywhere: Resume there too.
    api.answers['pause-state'] = { host: 'driver.example', site: null, paused: { scope: 'everywhere', until: 'resume' }, notice: null, other: null };
    await p.show({ id: 7, windowId: 3 });
    assert.equal(byId('be-popup-pause').hidden, false);
    // Not connected: connect first, Set up (Settings in a tab, at Your Il Conto); no Open the panel beside it.
    api.answers['ilconto-state'] = { connected: false, url: null };
    await p.show({ id: 7, windowId: 3 });
    assert.deepEqual([text(byId('be-popup-off-text')), byId('be-popup-count').hidden, byId('be-open-panel').hidden, text(byId('be-popup-chip'))], ['Connect to your Il Conto first.', true, true, 'Not connected']);
    const [setUp] = buttonsOf(byId('be-popup-now'));
    assert.deepEqual([text(setUp), setUp.getAttribute('aria-label')], ['Set up', 'Set up: connect to your Il Conto in Settings']);
    await setUp.click();
    assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/settings.html#ilconto', active: true }]);
  }
});

test('what failed is said in the status region; an answer for an older tab draws nothing; a tab gone shows the page it doesn\'t run on', async () => {
  const { byId, api, p } = made();
  await p.show({ id: 7, windowId: 3 });
  const answering = api.runtime.sendMessage;
  api.answers['export-all'] = new Error('busy');
  await buttonsOf(byId('be-popup-now'))[0].click();
  assert.equal(text(byId('be-popup-status')), I18n.say('en', 'sources_no_answer'));
  // No answer at all from the background.
  api.runtime.sendMessage = async (m) => (m.action === 'export-all' ? undefined : { ok: true, value: api.answers[m.action] === undefined ? null : api.answers[m.action] });
  await buttonsOf(byId('be-popup-now'))[0].click();
  assert.equal(text(byId('be-popup-status')), I18n.say('en', 'sources_no_answer'));
  // Two tabs asked: the later one's answer only.
  let release;
  const slow = new Promise((r) => { release = r; });
  const ask = answering;
  api.runtime.sendMessage = async (m) => {
    if (m.action === 'export-here-state' && m.tabId === 8) await slow;
    return ask(m);
  };
  const first = p.show({ id: 8, windowId: 3 });
  api.answers['export-here-state'] = (m) => ({ tabId: m.tabId, url: 'https://driver.example/', adapters: [] });
  await p.show({ id: 9, windowId: 3 });
  release();
  assert.equal(await first, null);
  assert.equal(p.tab.id, 9);
  assert.deepEqual([byId('be-popup-site').hidden, p.here.adapters], [true, []]);
  // No answer for the tab (gone): nothing serves it.
  api.answers['export-here-state'] = new Error('gone');
  await p.show({ id: 10, windowId: 3 });
  assert.deepEqual(p.here, { tabId: null, url: null, adapters: [] });
});

test('an export started elsewhere (a panel, the sources page) is followed here; the kept runs and the pause are shown as they change', async () => {
  const { byId, api, p, timers } = made();
  await p.show({ id: 7, windowId: 3 });
  assert.equal(timers.length, 0, 'nothing runs: not asked again');
  // The background's word, from the session's storage: followed, and asked again while it runs.
  api.answers['export-state'] = { running: true, started_at: 'c', results: [result({ status: 'running', started_at: '2026-12-20T10:00:00Z' })] };
  api.storage.onChanged.fire({ [LiveLine.EXPORT_KEY]: { newValue: { started_at: 'c', running: true } } }, 'session');
  await tick();
  await tick();
  assert.equal(p.state.started_at, 'c');
  assert.equal(text(byId('be-popup-status')), 'Now: opening the site');
  assert.deepEqual(timers.map(([, ms]) => ms), [FOLLOW_MS]);
  // Followed already: told again, not asked twice.
  const asked = api.sent.filter((m) => m.action === 'export-state').length;
  api.storage.onChanged.fire({ [LiveLine.EXPORT_KEY]: { newValue: { started_at: 'c', running: true } } }, 'session');
  assert.equal(api.sent.filter((m) => m.action === 'export-state').length, asked);
  // Its timer asks again; ended meanwhile.
  api.answers['export-state'] = { running: false, started_at: 'c', results: [result({ status: 'complete' })] };
  await timers[0][0]();
  await tick();
  assert.equal(p.state.running, false);
  // Another area's change, or another key: nothing.
  api.storage.onChanged.fire({ other: {} }, 'session');
  api.storage.onChanged.fire({ [LiveLine.EXPORT_KEY]: {} }, 'local');
  // The kept runs changed: what the last run blocked, again.
  api.storage.onChanged.fire({ [activity.KEY]: { newValue: { latest: 'bank', runs: { bank: { adapter: { id: 'bank' }, live: false, started: '1', ended: '2', blocked: [{ host: 'x.example', reads: 1, writes: 0, unknown: 0 }], hosts: [], third_parties: [] } }, past: {} } } }, 'local');
  assert.match(text(byId('be-popup-blocked')), /x\.example/);
  api.storage.onChanged.fire({ [activity.KEY]: {} }, 'local');
  assert.deepEqual(byId('be-popup-blocked').children, []);
  // The pause changed (from the panel): shown again.
  api.answers['pause-state'] = { host: 'bank.example', site: SITE, paused: { scope: 'site', id: 'bank', label: 'Example Bank', until: 'resume' }, notice: null, other: null };
  api.storage.onChanged.fire({ 'ilconto.pause': { newValue: {} } }, 'local');
  await tick();
  await tick();
  assert.match(text(byId('be-pause-state')), /^Paused on Example Bank/);
  // The background's key is the one the pages follow.
  assert.equal(CHANGED, LiveLine.EXPORT_KEY);
});

test("in French; the popup keeps Export all's choice where the panel keeps it; its words in the six languages", async () => {
  const { byId, p } = made({ lang: 'fr-FR' });
  await p.show({ id: 7, windowId: 3 });
  assert.equal(text(buttonsOf(byId('be-popup-now'))[0]), I18n.say('fr', 'screen_export', { name: 'Example Bank' }));
  assert.equal(buttonsOf(byId('be-popup-now'))[0].getAttribute('lang'), 'fr');
  assert.equal(text(byId('be-popup-chip')), I18n.say('fr', 'panel_chip_connected'));
  assert.equal(popup.OUTPUTS_KEY, OUTPUTS_KEY);
  for (const lang of ['en', 'fr', 'it', 'de', 'es', 'pt']) {
    const t = I18n.words(lang);
    assert.match(t.plural('popup_sources', 3), /3/, lang);
    assert.match(t.plural('popup_needs_you', 1), /1/, lang);
    // A button's name starts with the words it shows (WCAG 2.5.3).
    assert.ok(t('popup_set_up_label').startsWith(t('popup_set_up')), lang);
    for (const key of ['popup_nothing_here', 'popup_connect_first', 'popup_no_sources', 'screen_own_tab']) assert.ok(t(key).length > 0, `${lang} ${key}`);
  }
});

test('in its page: its static words, the active tab shown, Export all\'s choice read from the page\'s storage; tells Firefox from Chrome', async () => {
  for (const kept of [JSON.stringify({ ilconto: true, files: true }), '{not json']) {
    const { doc, byId } = fakeDom(IDS);
    const api = fakeApi();
    byId('be-open-panel').setAttribute('data-i18n', 'popup_open_panel');
    doc.querySelectorAll = () => [byId('be-open-panel')];
    const localStorage = { getItem: (k) => (k === OUTPUTS_KEY ? kept : null) };
    const ctx = inBrowser(['runner/pause-ui.js', 'vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/stale-ui.js', 'runner/live-line.js', 'runner/panel-sources.js', 'runner/popup.js'], { document: doc, chrome: api, localStorage });
    await tick();
    await tick();
    await tick();
    assert.equal(text(byId('be-open-panel')), 'Open the panel');
    assert.equal(text(byId('be-pause-state')), 'The extension runs on Example Bank.');
    assert.deepEqual(JSON.parse(JSON.stringify(api.sent.find((m) => m.action === 'pause-state'))), { action: 'pause-state', tabId: 7 });
    assert.equal(text(byIdIn(byId('be-popup-name'), 'be-popup-name')), 'Example Bank');
    assert.deepEqual(JSON.parse(JSON.stringify(ctx.IlContoPopup.destinations())), kept.startsWith('{"') ? { ilconto: true, files: true } : { ilconto: true, files: false }, 'nothing kept (unreadable): To Il Conto alone');
    // A page not built (no build-info.json): never asked whether it is stale.
    assert.equal(byId('be-stale').hidden, true);
    assert.equal(api.tabs.onActivated.listeners.length, 0, "the popup's tab doesn't change");
    // Its timer, the page's own.
    assert.equal(typeof ctx.IlContoPopup.follow, 'function');
  }
  assert.equal(popup.isFirefox({ browser: { runtime: { getBrowserInfo() {} } } }), true);
  assert.equal(popup.isFirefox({ browser: { runtime: {} } }), false);
});

test('the popup says "Reload the extension" when the background runs another build, as the panel does (finding #15)', async () => {
  for (const [theirs, stale] of [['aaaa000011112222', false], ['bbbb000011112222', true], [undefined, true]]) {
    const { doc, byId } = fakeDom(IDS);
    doc.querySelectorAll = () => [];
    const api = fakeApi();
    const ask = api.runtime.sendMessage;
    api.runtime.sendMessage = async (m) => (m.action === 'build-id' ? (theirs === undefined ? undefined : { ok: true, value: theirs }) : ask(m));
    let reloaded = 0;
    api.runtime.reload = () => { reloaded += 1; };
    const asked = [];
    const fetch = async (url) => {
      asked.push(url);
      return { ok: true, json: async () => ({ id: 'aaaa000011112222' }) };
    };
    const ctx = inBrowser(['runner/pause-ui.js', 'vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/stale-ui.js', 'runner/live-line.js', 'runner/panel-sources.js', 'runner/popup.js'], { document: doc, chrome: api, fetch, localStorage: { getItem: () => null } });
    await tick();
    await tick();
    assert.ok(asked.includes('chrome-extension://ext/build-info.json'), 'its own build');
    assert.equal(byId('be-stale').hidden, !stale, String(theirs));
    assert.equal(text(byId('be-stale-reload')), 'Reload the extension');
    assert.match(text(byId('be-stale-text')), /^This page and the extension's background run different builds/);
    await byId('be-stale-reload').click();
    assert.equal(reloaded, 1);
    assert.equal(typeof ctx.IlContoPopupStale.check, 'function');
  }
});

test('one ask of the export at a time, one timer: a word heard while an ask is out asks again after it (that ask may have come before the start), never twice', async () => {
  const { api, p, timers } = made();
  await p.show({ id: 7, windowId: 3 });
  const asks = () => api.sent.filter((m) => m.action === 'export-state').length;
  const before = asks();
  let answer;
  api.answers['export-state'] = () => new Promise((resolve) => { answer = resolve; });
  const first = p.follow();
  // Heard while the ask is out: after it, asked again.
  const second = p.follow();
  await new Promise((r) => setImmediate(r));
  assert.equal(asks(), before + 1);
  const going = { running: true, started_at: 'b', results: [{ key: 'bundled:bank', name: 'Example Bank', status: 'running', tab_id: 12, started_at: '2026-12-20T10:00:00Z', reading: null }] };
  api.answers['export-state'] = going;
  answer(IDLE);
  await first;
  await second;
  assert.equal(asks(), before + 2);
  assert.equal(p.state.running, true);
  assert.equal(timers.length, 1, 'one timer');
  // Heard again while the timer is set and an ask is out: the timer asks next, no second loop.
  api.answers['export-state'] = () => new Promise((resolve) => { answer = resolve; });
  const third = p.follow();
  const fourth = p.follow();
  answer(going);
  await third;
  assert.equal((await fourth).running, true);
  assert.equal(asks(), before + 3);
  assert.equal(timers.length, 1);
  api.answers['export-state'] = going;
  await timers[0][0]();
  await new Promise((r) => setImmediate(r));
  assert.equal(timers.length, 2, 'the timer set again by its own ask');
});
