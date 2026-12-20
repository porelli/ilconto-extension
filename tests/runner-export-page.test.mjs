// The sources page (runner/export-page.js), in the export page and the side
// panel: connecting to Il Conto, the sources in the shared rows (ADR-1041),
// "Export all" followed to its end in the shared progress view, each
// source's end and what the person may do next, and "Save files", on a
// small fake DOM.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { inBrowser, load, plain, tick } from './helpers/runner.mjs';
import { pages, pagesUi } from './helpers/source-pages.mjs';

const I18n = load('runner/i18n.js');

/** The page's own lines that say what to do next, in `lang` (the word tables', runner/i18n.js). */
const wordsOf = (lang) => ({
  unreachable: (url, name) => I18n.say(lang, 'sources_unreachable', { url, name }),
  siteChanged: (name) => I18n.say(lang, 'sources_site_changed', { name }),
  details: (name) => I18n.say(lang, 'sources_details', { name }),
  removed: (name) => I18n.say(lang, 'sources_removed', { name }),
  undo: (name) => I18n.say(lang, 'sources_undo', { name }),
});

const page = load('runner/export-page.js');
const live = load('runner/live-line.js');
/** Waits (a few turns of the event loop) for `fn` to hold. */
async function eventually(fn) {
  for (let i = 0; i < 200 && !fn(); i += 1) await new Promise((r) => setImmediate(r));
  assert.ok(fn(), 'never came');
}
const server = load('runner/ilconto.js');

const IDS = ['be-ic', 'be-ic-foot', 'be-ic-foot-text', 'be-ic-state', 'be-ic-connect', 'be-ic-url', 'be-ic-will', 'be-ic-go', 'be-ic-pending', 'be-ic-code', 'be-ic-open', 'be-ic-cancel', 'be-ic-disconnect',
  'be-src-empty', 'be-src-list', 'be-add', 'be-add-none', 'be-add-box', 'be-add-list', 'be-add-search', 'be-add-country', 'be-add-type', 'be-add-shown', 'be-add-clear', 'be-add-start', 'be-add-from-box', 'be-src-from', 'be-src-add', 'be-src-bulk', 'be-src-remove-picked', 'be-to-ilconto', 'be-to-files', 'be-to-ilconto-label', 'be-to-ilconto-hint', 'be-to-files-label', 'be-to-files-hint', 'be-ex-ask', 'be-export-all', 'be-ex-stop', 'be-ex-state', 'be-results', 'be-ex-status', 'be-network-host',
  'be-again', 'be-again-text', 'be-again-yes', 'be-again-no', 'be-stale', 'be-stale-text', 'be-stale-reload', 'be-src-status',
  'be-pinned', 'be-pinned-text', 'be-pinned-now', 'be-pinned-counts', 'be-pinned-waits', 'be-pinned-unwell', 'be-pinned-see', 'be-pinned-dismiss', 'be-src-busy'];

/** Just enough DOM: elements by id, children (and their parent), text, events, the body. */
function dom() {
  const make = (tag = 'div') => {
    const el = {
      tag, children: [], style: {}, hidden: false, disabled: false, checked: false, value: '', className: '', listeners: {}, removed: false,
      get textContent() { return el.text !== undefined ? el.text : el.children.map((c) => c.textContent).join(' '); },
      set textContent(v) { el.text = String(v); },
      replaceChildren: (...kids) => {
        for (const kid of el.children) kid.parent = undefined;
        for (const kid of kids) kid.parent = el;
        el.children = kids;
        el.text = undefined;
      },
      replaceWith: (other) => {
        const { parent } = el;
        parent.children = parent.children.map((kid) => (kid === el ? other : kid));
        other.parent = parent;
        el.parent = undefined;
      },
      appendChild: (kid) => { el.children.push(kid); kid.parent = el; return kid; },
      addEventListener: (type, fn) => { (el.listeners[type] ||= []).push(fn); },
      click: () => Promise.all((el.listeners.click || []).map((fn) => fn())),
      remove: () => {
        el.removed = true;
        if (el.parent) el.parent.children = el.parent.children.filter((kid) => kid !== el);
        el.parent = undefined;
      },
      focus: () => { focused.at = el; },
      attrs: {},
      setAttribute: (k, v) => { el.attrs[k] = String(v); },
      getAttribute: (k) => (k in el.attrs ? el.attrs[k] : null),
    };
    return el;
  };
  const focused = { at: null };
  const byId = Object.fromEntries(IDS.map((id) => [id, make()]));
  byId['be-again'].hidden = true;
  byId['be-add-from-box'].hidden = true;
  byId['be-add'].open = false;
  const body = make('body');
  // What was ever added to the body (the downloads' links, removed once clicked).
  const added = [];
  const append = body.appendChild;
  body.appendChild = (kid) => { added.push(kid); return append(kid); };
  return { byId, body, added, focused, doc: { getElementById: (id) => byId[id], createElement: make, body, querySelectorAll: () => [] } };
}

/** Every button under `el`, by its text. */
function buttons(el) {
  const out = {};
  const walk = (node) => {
    if (node.tag === 'button' && !(node.textContent in out)) out[node.textContent] = node;
    for (const kid of node.children || []) walk(kid);
  };
  walk(el);
  return out;
}

/** "Add sources"'s row of `key` (ADR-1350): its box, name, why, start page's part and field. */
function choiceOf(byId, key) {
  const item = itemsOf(byId).find((c) => c.attrs['data-key'] === key);
  const [box, name, ...rest] = item.children;
  const page = rest.at(-1);
  return { item, box, name, why: rest.length > 1 ? rest[0] : null, page, url: page.children[1] };
}
/** "Add sources"'s rows, in the order listed (ADR-1350: under their country's and type's groups). */
function itemsOf(byId) {
  const out = [];
  const walk = (node) => {
    if (node.tag === 'li' && node.attrs['data-key']) out.push(node);
    else for (const kid of node.children || []) walk(kid);
  };
  walk(byId['be-add-list']);
  return out;
}
/** The person ticks (or unticks) a row. */
function tickChoice(row, on) {
  row.box.checked = on;
  for (const fn of row.box.listeners.change) fn();
}
/** The person types in a field. */
function typeIn(field, text) {
  field.value = text;
  for (const fn of field.listeners.input) fn();
}

/** The background's files, in parts as it gives them (the PDF's base64 in two). */
const PDF = Buffer.from('%PDF-1.7 synthetic').toString('base64');
const FILES = {
  'bundled:example.example-store': [{ name: 'store-receipts.json', type: 'application/json', encoding: 'text', parts: ['{"receipts":[]}'] }],
  'bundled:example.example-broker': [
    { name: 'broker-transactions.csv', type: 'text/csv', encoding: 'text', parts: ['a,b\nc,', 'é'] },
    { name: 'broker-2026-10.pdf', type: 'application/pdf', encoding: 'base64', parts: [PDF.slice(0, 8), PDF.slice(8)] },
  ],
};

const RESULTS = [
  { key: 'bundled:example.example-bank', name: 'Example Bank', status: 'signed_out', reason: 'auth_required', detail: null, read: false, files: 0, sent_line: null, send_error: null, notice: null },
  { key: 'bundled:example.example-broker', name: 'Example Broker', status: 'complete', reason: null, detail: null, read: true, files: 2, sent_line: 'Sent to Il Conto: 3 rows.', send_error: null, notice: 'During this run, something on the page tried to reach evil.example. It was blocked.' },
  // Read, but not sent: failed, as Il Conto's own browsers say it (import_failed), its files still saved.
  { key: 'bundled:example.example-store', name: 'Example Store', status: 'failed', reason: 'import_failed', detail: null, read: true, files: 1, sent_line: null, send_error: 'your Il Conto signed the extension out', notice: null },
];

/** The background, faked: its answers, what it was sent; the person's grants. */
function fakeApi({ connected = false, pending = null, granted = true } = {}) {
  const sent = [];
  let serverState = { connected, url: connected ? 'https://money.example' : null, pending };
  let polls = 0;
  let exportPolls = 0;
  const sources = [];
  const answers = {
    'ilconto-state': () => serverState,
    'ilconto-connect': (m) => ({ user_code: 'BCDF-GHJK', verification_uri: `${m.url}/oauth/device`, verification_uri_complete: `${m.url}/oauth/device?user_code=BCDF-GHJK`, interval: 5 }),
    'ilconto-poll': () => {
      polls += 1;
      if (polls === 1) return { status: 'pending', interval: 10 };
      serverState = { connected: true, url: 'https://money.example', pending: null };
      return { status: 'connected' };
    },
    'ilconto-disconnect': () => {
      serverState = { connected: false, url: null, pending: null };
      return null;
    },
    'export-choices': () => [{ kind: 'bundled', id: 'example.example-bank', name: 'Example Bank', url: 'https://bank.example/' }, { kind: 'bundled', id: 'example.example-store', name: 'Example Store', url: 'https://www.store.example/' }],
    'export-sources': () => sources,
    'export-source-add': (m) => {
      const key = `${m.adapter.kind}:${m.adapter.id}`;
      sources.push({
        key, adapter_id: m.adapter.id, name: m.adapter.id, url: m.url, last: { ilconto: null, files: null },
        row: { key, name: m.adapter.id, kind: 'adapter', outputs: ['receipts'], countries: ['CA'], places: ['extension'], sign_in_url: `${m.url}sign-in`, sign_in_when: 'signed_out', last_run: null },
      });
      return sources.at(-1);
    },
    'export-source-again': (m) => {
      const found = sources.find((s) => s.key === m.key);
      found.last = { ilconto: null, files: null };
      return found;
    },
    'export-source-remove': (m) => {
      sources.splice(sources.findIndex((s) => s.key === m.key), 1);
      return null;
    },
    'export-all': () => ({ running: true }),
    'export-state': () => {
      exportPolls += 1;
      if (exportPolls === 1) return { running: false, destinations: null, results: [] };
      if (exportPolls === 2) return { running: true, started_at: 's', destinations: { ilconto: true, files: true }, results: [{ ...RESULTS[0], status: 'running', reason: null }, { ...RESULTS[1], status: 'waiting', read: false, files: 0 }] };
      return { running: false, started_at: 's', destinations: { ilconto: true, files: true }, results: RESULTS };
    },
    'export-files': (m) => FILES[m.key].map((f) => ({ name: f.name, type: f.type, encoding: f.encoding, parts: f.parts.length })),
    'export-file-part': (m) => FILES[m.key][m.index].parts[m.part],
    'export-files-saved': () => null,
    'export-sign-in': () => null,
  };
  const api = {
    sent,
    sources,
    set serverState(v) { serverState = v; },
    runtime: {
      sendMessage: async (m) => {
        sent.push(m);
        const fn = answers[m.action];
        if (fn === undefined) return undefined;
        try {
          return { ok: true, value: fn(m) };
        } catch (error) {
          return { ok: false, error: { message: error.message, ...(error.word ? { code: error.code, word: error.word, params: error.params } : {}) } };
        }
      },
    },
    permissions: { request: async (d) => { sent.push(['permission', d]); return granted; } },
    tabs: { create: async (d) => sent.push(['tab', d]) },
    storage: { local: { get: async () => ({}) }, onChanged: { addListener: () => {} } },
    answers,
  };
  api.runtime.getURL = (f) => `chrome-extension://ext/${f}`;
  return api;
}

/** The page's environment, faked: timers run when the test says, blobs and object URLs recorded. */
function fakeEnv() {
  const timers = [];
  const blobs = [];
  return {
    timers,
    blobs,
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    Blob: class {
      constructor(parts, options) {
        this.bytes = parts[0];
        this.type = options.type;
        blobs.push(this);
      }
    },
    createObjectURL: (blob) => `blob:${blobs.indexOf(blob)}`,
    revokeObjectURL: (url) => blobs.push(['revoked', url]),
    baseUrl: server.baseUrl,
    originPattern: server.originPattern,
    pages,
    pagesUi,
    // A page not built: no build of its own to compare.
    buildId: async () => null,
    /** Runs the timers set so far, in order. */
    async run() {
      const due = timers.splice(0);
      for (const t of due) await t.fn();
    },
  };
}

test('when a source was last exported, the rows a run read, and the progress model of an export', () => {
  assert.equal(page.lastText({ ilconto: null, files: null }), 'Not exported yet');
  assert.equal(page.lastText({ ilconto: '2026-11-24T10:00:00Z', files: null }), 'Last sent to Il Conto 2026-11-24');
  assert.equal(page.lastText({ ilconto: null, files: '2026-11-20T10:00:00Z' }), 'Last saved as files 2026-11-20');
  assert.equal(page.lastText({ ilconto: '2026-11-24T10:00:00Z', files: '2026-11-20T10:00:00Z' }), 'Last sent to Il Conto 2026-11-24, saved as files 2026-11-20');
  assert.equal(page.rowsOf({}), null);
  assert.equal(page.rowsOf(undefined), null);
  assert.equal(page.rowsOf({ accounts: 2, transactions: 3, balances: 2, receipts: 1 }), 6, 'accounts are not rows');
  // To Il Conto when it sends there, the files counted too; else to files.
  const state = { one: false, destinations: { ilconto: true, files: true }, results: [{ ...RESULTS[1], counts: { transactions: 3 }, reason: null }] };
  assert.deepEqual(page.progressInput(state), { destination: 'ilconto', one: false, sources: [{ key: 'bundled:example.example-broker', name: 'Example Broker', state: 'complete', reason: null, rows: 3, files: 2, unmapped: null }] });
  // The rows Il Conto keeps until their account is mapped, from what it said of the run.
  const sent = { ...state, results: [{ ...state.results[0], sent: { records: { new: 2, unmapped: 3 } } }, { ...state.results[0], sent: { records: { new: 2 } } }] };
  assert.deepEqual(page.progressInput(sent).sources.map((x) => x.unmapped), [3, 0]);
  assert.deepEqual(page.progressInput({ one: true, destinations: { ilconto: false, files: false }, results: [{ ...RESULTS[0], reason: 'auth_required' }] }).sources[0], { key: 'bundled:example.example-bank', name: 'Example Bank', state: 'signed_out', reason: 'auth_required', rows: null, files: null, unmapped: null });
  assert.equal(page.progressInput({ destinations: null, results: [] }).destination, 'files');
});

test('connect: the browser asked for the instance first, the code shown, its page opened, then connected', async () => {
  const { byId, doc } = dom();
  const api = fakeApi();
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  await p.show();
  assert.match(byId['be-ic-state'].textContent, /^Not connected/);
  assert.deepEqual([byId['be-ic-connect'].hidden, byId['be-ic-pending'].hidden, byId['be-ic-disconnect'].hidden, byId['be-to-ilconto'].disabled], [false, true, true, true]);
  assert.equal(byId['be-to-files'].checked, true);
  byId['be-ic-url'].value = 'https://money.example/';
  await byId['be-ic-go'].click();
  assert.deepEqual(api.sent.find((m) => m[0] === 'permission'), ['permission', { origins: ['https://money.example/*'] }]);
  assert.deepEqual(api.sent.find((m) => m.action === 'ilconto-connect'), { action: 'ilconto-connect', url: 'https://money.example' });
  assert.equal(byId['be-ic-code'].textContent, 'BCDF-GHJK');
  assert.deepEqual([byId['be-ic-connect'].hidden, byId['be-ic-pending'].hidden], [true, false]);
  assert.deepEqual(api.sent.find((m) => m[0] === 'tab'), ['tab', { url: 'https://money.example/oauth/device?user_code=BCDF-GHJK' }]);
  assert.deepEqual(env.timers.map((t) => t.ms), [5000]);
  // Waiting: asked again after the interval the background says.
  await env.run();
  assert.deepEqual(env.timers.map((t) => t.ms), [10_000]);
  await env.run();
  assert.match(byId['be-ic-state'].textContent, /^Connected to https:\/\/money\.example\./);
  assert.deepEqual([byId['be-ic-connect'].hidden, byId['be-ic-disconnect'].hidden, byId['be-to-ilconto'].disabled, byId['be-to-ilconto'].checked], [true, false, false, true]);
  assert.deepEqual(env.timers, []);
  // The approval page again, from its button.
  api.serverState = { connected: false, url: 'https://money.example', pending: { user_code: 'X', verification_uri_complete: 'https://money.example/oauth/device?user_code=X', interval: 5 } };
  await p.loadServer();
  await byId['be-ic-open'].click();
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'https://money.example/oauth/device?user_code=X' }]);
  // Disconnect.
  await byId['be-ic-disconnect'].click();
  assert.match(byId['be-ic-state'].textContent, /^Not connected/);
  assert.equal(byId['be-to-ilconto'].checked, false);
  // The address stays as it was typed.
  assert.equal(byId['be-ic-url'].value, 'https://money.example/');
});

test('connect: a bare host taken as https, the address it will use shown under the field', async () => {
  const { byId, doc } = dom();
  const api = fakeApi();
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  await p.show();
  assert.deepEqual([byId['be-ic-will'].hidden, byId['be-ic-will'].textContent], [true, '']);
  const type = (value) => { byId['be-ic-url'].value = value; for (const fn of byId['be-ic-url'].listeners.input) fn(); return [byId['be-ic-will'].hidden, byId['be-ic-will'].textContent]; };
  // Not an address yet, nothing; already the one it uses, nothing.
  assert.deepEqual(type('money'), [true, '']);
  assert.deepEqual(type('https://money.example'), [true, '']);
  assert.deepEqual(type('http://money.example'), [true, '']);
  assert.deepEqual(type(' money.example/ '), [false, 'Connects to https://money.example.']);
  assert.equal(byId['be-ic-will'].getAttribute('lang'), 'en');
  assert.deepEqual(type('https://money.example/ilconto/'), [false, 'Connects to https://money.example/ilconto.']);
  type(' money.example/ ');
  await byId['be-ic-go'].click();
  assert.deepEqual(api.sent.find((m) => m[0] === 'permission'), ['permission', { origins: ['https://money.example/*'] }]);
  assert.deepEqual(api.sent.find((m) => m.action === 'ilconto-connect'), { action: 'ilconto-connect', url: 'https://money.example' });
  assert.match(byId['be-ic-state'].textContent, /on https:\/\/money\.example\./);
});

test('connect: a bad address, a permission refused, a refusal while waiting, a cancelled sign-in', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ granted: false });
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  await p.show();
  byId['be-ic-url'].value = 'http://money.example';
  await byId['be-ic-go'].click();
  assert.equal(byId['be-ex-status'].textContent, 'Il Conto must be on https (or http on this computer)');
  assert.equal(byId['be-ex-status'].className, 'be-status error');
  byId['be-ic-url'].value = 'https://money.example';
  await byId['be-ic-go'].click();
  assert.equal(byId['be-ex-status'].textContent, 'the extension needs your permission to reach https://money.example');
  // Refused on the instance while the page waits.
  const refusing = fakeApi();
  refusing.answers['ilconto-poll'] = () => { throw new Error('the extension was refused on your Il Conto'); };
  const second = dom();
  const env2 = fakeEnv();
  const p2 = page.createPage(second.doc, refusing, env2);
  await p2.show();
  second.byId['be-ic-url'].value = 'https://money.example';
  await second.byId['be-ic-go'].click();
  await env2.run();
  assert.equal(second.byId['be-ex-status'].textContent, 'the extension was refused on your Il Conto');
  assert.deepEqual(env2.timers, []);
  // Cancelled before it was approved: no more asking.
  const third = dom();
  const env3 = fakeEnv();
  const cancelling = fakeApi({ pending: { user_code: 'WAIT-CODE', verification_uri_complete: 'https://money.example/oauth/device?user_code=WAIT-CODE', interval: 5 } });
  const p3 = page.createPage(third.doc, cancelling, env3);
  await p3.show();
  assert.equal(third.byId['be-ic-code'].textContent, 'WAIT-CODE');
  assert.deepEqual(env3.timers.map((t) => t.ms), [5000], 'a sign-in waiting when the page opened is followed');
  await third.byId['be-ic-cancel'].click();
  const before = cancelling.sent.length;
  await env3.run();
  assert.equal(cancelling.sent.length, before);
  assert.equal(await p3.follow(), 'stopped');
  // A background that doesn't answer.
  const silent = fakeApi();
  silent.runtime.sendMessage = async () => undefined;
  await assert.rejects(page.createPage(dom().doc, silent, fakeEnv()).show(), /the extension didn't answer/);
});

/** The lines a node shows of the shared pages' (its `data-line` elements' texts). */
const lines = (node) => pagesUi.linesOf(node);
/** Source `name`'s Remove, in its row's "..." menu (the shared word, destructive). */
function removeOf(list, name) {
  let found;
  const walk = (node) => {
    if (node.tag === 'button' && node.className === 'be-more-item be-destructive' && node.attrs['aria-label'].endsWith(`: ${name}`)) found = node;
    for (const kid of node.children || []) walk(kid);
  };
  walk(list);
  return found;
}

/** How the page has the shared model draw its rows: compact, Details and Remove in "...". */
const COMPACT = { hide: ['kind', 'places', 'countries'], menu: true, removable: true };

test("sources: added from the choices with their page, listed in the shared rows, run alone, their Details and sign-in, exported everything again, removed", async () => {
  const { byId, doc, focused } = dom();
  const api = fakeApi({ connected: true });
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  await p.show();
  assert.equal(byId['be-src-empty'].hidden, false);
  // No source yet: "Add sources" opens by itself (ADR-1350); nothing ticked here, so Add is off.
  assert.equal(byId['be-add'].open, true);
  assert.deepEqual([byId['be-src-add'].textContent, byId['be-src-add'].disabled], ['Add 0 sources', true]);
  const store = choiceOf(byId, 'bundled:example.example-store');
  assert.equal(store.page.hidden, true, 'its start page shown once ticked');
  tickChoice(store, true);
  assert.equal(store.url.value, 'https://www.store.example/');
  typeIn(store.url, 'https://www.store.example/orders');
  await byId['be-add-start'].click();
  byId['be-src-from'].value = '2026-10-01';
  await byId['be-src-add'].click();
  assert.deepEqual(api.sent.find((m) => m.action === 'export-source-add'), { action: 'export-source-add', adapter: { kind: 'bundled', id: 'example.example-store' }, url: 'https://www.store.example/orders', from: '2026-10-01' });
  assert.equal(byId['be-src-from'].value, '');
  assert.equal(byId['be-src-empty'].hidden, true);
  assert.equal(byId['be-src-list'].children.length, 1);
  // Its row: the shared one (the same lines as Il Conto's Sources page), then the extension's own.
  const [item] = byId['be-src-list'].children;
  assert.deepEqual(lines(item), pagesUi.linesOf(pagesUi.rowNode(doc, pages.sourceRow('en', { ...api.sources[0].row, ...COMPACT }, pagesUi.timeZone()))));
  // No "Sign in" before a run that ended signed out (finding #22): it would only open a site the person is signed in to.
  assert.deepEqual(lines(item), ['EX', 'example.example-store', 'Reads receipts', 'Not run yet', 'Run', 'Details', 'Remove']);
  assert.match(item.textContent, /https:\/\/www\.store\.example\/orders · Not exported yet/);
  const b = buttons(item);
  // Run opens its menu: where this run sends, chosen before it runs (Design D); Export all's boxes don't choose it.
  byId['be-to-ilconto'].checked = true;
  const menu = item.children.find((c) => c.className === 'be-run-menu');
  assert.deepEqual([menu.hidden, menu.attrs.role, menu.attrs['aria-label'], b.Run.attrs['aria-expanded'], b.Run.attrs['aria-controls']], [true, 'group', 'Run example.example-store: where it sends', 'false', menu.attrs.id]);
  assert.equal(menu.attrs.id, 'be-run-bundled-example-example-store');
  await b.Run.click();
  assert.deepEqual([menu.hidden, b.Run.attrs['aria-expanded'], focused.at], [false, 'true', b['To Il Conto']]);
  assert.equal(api.sent.some((m) => m.action === 'export-all'), false, 'nothing runs until a destination is chosen');
  // Run again closes it; Escape too, the focus back on Run.
  await b.Run.click();
  assert.deepEqual([menu.hidden, b.Run.attrs['aria-expanded']], [true, 'false']);
  await b.Run.click();
  for (const fn of menu.listeners.keydown) fn({ key: 'Tab' });
  assert.equal(menu.hidden, false, 'another key leaves it open');
  for (const fn of menu.listeners.keydown) fn({ key: 'Escape' });
  assert.deepEqual([menu.hidden, b.Run.attrs['aria-expanded'], focused.at], [true, 'false', b.Run]);
  await b.Run.click();
  await b['To Il Conto'].click();
  assert.deepEqual(api.sent.find((m) => m.action === 'export-all'), { action: 'export-all', ilconto: true, files: false, keys: ['bundled:example.example-store'] });
  assert.equal(menu.hidden, true, 'closed once chosen');
  await buttons(byId['be-src-list'].children[0])['Save files'].click();
  assert.deepEqual(api.sent.filter((m) => m.action === 'export-all').at(-1), { action: 'export-all', ilconto: false, files: true, keys: ['bundled:example.example-store'] });
  await b.Details.click();
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/adapter-details.html?id=example.example-store' }]);
  assert.equal(b['Sign in'], undefined);
  // Its last run ended signed out: "Sign in" now, which opens its sign-in page.
  api.sources[0].row.last_run = { at: '2026-11-20T14:05:00Z', outcome: 'signed_out', reason: 'auth_required' };
  await p.loadSources();
  const out = buttons(byId['be-src-list'].children[0]);
  await out['Sign in'].click();
  assert.deepEqual(api.sent.at(-1), { action: 'export-sign-in', key: 'bundled:example.example-store' });
  // A source whose adapter is gone: its Details are the adapters page.
  api.sources[0].adapter_id = null;
  await p.loadSources();
  await buttons(byId['be-src-list'].children[0]).Details.click();
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/adapters.html' }]);
  api.sources[0].adapter_id = 'example.example-store';
  // "Export everything again": asked first, Cancel forgets nothing; confirmed, the source's last exports go.
  api.sources[0].last = { ilconto: '2026-11-24T10:00:00Z', files: null };
  api.sources[0].from = '2026-10-01';
  await p.loadSources();
  await buttons(byId['be-src-list'])['Export everything again from example.example-store'].click();
  assert.equal(byId['be-again'].hidden, false);
  assert.equal(focused.at, byId['be-again-yes']);
  assert.equal(byId['be-again-text'].textContent, page.againText('example.example-store', '2026-10-01'));
  assert.match(page.againText('X', null), /^The next export of X reads and sends its whole history again, from as far back as the site goes\. Il Conto drops the rows it already has/);
  await byId['be-again-no'].click();
  assert.equal(byId['be-again'].hidden, true);
  assert.equal(api.sent.some((m) => m.action === 'export-source-again'), false);
  await buttons(byId['be-src-list'])['Export everything again from example.example-store'].click();
  await byId['be-again-yes'].click();
  assert.deepEqual(api.sent.filter((m) => m.action === 'export-source-again'), [{ action: 'export-source-again', key: 'bundled:example.example-store' }]);
  assert.equal(byId['be-again'].hidden, true);
  assert.equal(byId['be-ex-state'].textContent, "example.example-store's next export sends its whole history.");
  assert.match(byId['be-src-list'].children[0].textContent, / · Not exported yet/);
  // Refused (an export going on): said.
  api.answers['export-source-again'] = () => { throw new Error('an export is going on: wait for it to end'); };
  p.askAgain(api.sources[0]);
  await byId['be-again-yes'].click();
  assert.equal(byId['be-ex-status'].textContent, 'an export is going on: wait for it to end');
  await buttons(byId['be-src-list']).Remove.click();
  assert.equal(byId['be-src-list'].children.length, 0);
  // No choices left: nothing to add, said.
  api.answers['export-choices'] = () => [];
  await p.loadSources();
  assert.equal(byId['be-src-add'].disabled, true);
  assert.deepEqual([byId['be-add-none'].hidden, byId['be-add-box'].hidden], [false, true]);
});

/** The progress view drawn in `byId['be-results']`: its section, and its lines' items. */
const progressOf = (byId) => {
  const [section] = byId['be-results'].children;
  return { section, items: section.children[2].children };
};

test('Export all: followed to its end in the shared progress view, each source said, sign in and export again, files saved as each ends', async () => {
  const { byId, doc, added } = dom();
  const api = fakeApi({ connected: true });
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  await p.show();
  assert.deepEqual(byId['be-results'].children, []);
  await byId['be-export-all'].click();
  assert.deepEqual(api.sent.find((m) => m.action === 'export-all'), { action: 'export-all', ilconto: false, files: true });
  assert.deepEqual(lines(byId['be-results']), ['All sources: to Il Conto', '0 of 2 done', 'Example Bank', 'running', 'Example Broker', 'waiting']);
  assert.equal(byId['be-export-all'].disabled, true);
  assert.deepEqual(env.timers.map((t) => t.ms), [page.FOLLOW_MS]);
  // A second click while it is followed asks nothing more of the state.
  const asked = api.sent.filter((m) => m.action === 'export-state').length;
  await byId['be-export-all'].click();
  assert.equal(api.sent.filter((m) => m.action === 'export-state').length, asked);
  await env.run();
  // The shared lines (as Il Conto's run of the same sources shows them), then the extension's own under each.
  assert.deepEqual(lines(byId['be-results']), [
    'All sources: to Il Conto', '3 of 3 done',
    'Example Bank', 'signed out · the site asked to sign in',
    'Example Broker', 'complete · 2 files to save',
    'Example Store', "failed · Il Conto couldn't import it · 1 file to save",
    'Done: 1 signed out, 1 complete, 1 failed',
  ]);
  assert.equal(byId['be-export-all'].disabled, false);
  const { items } = progressOf(byId);
  const [bank, broker, store] = items;
  assert.equal(bank.className, 'be-adapter be-progress-line be-tone-error');
  // The extension adds only what the shared line doesn't say: no second wording of how each ended.
  assert.equal(bank.textContent, 'Example Bank signed out · the site asked to sign in Sign in to Example Bank Export Example Bank again');
  assert.match(broker.textContent, /Sent to Il Conto: 3 rows\. During this run, something on the page tried to reach evil\.example/);
  assert.match(store.textContent, /import it · 1 file to save Not sent to Il Conto: your Il Conto signed the extension out Export Example Store again/);
  assert.equal(store.className, 'be-adapter be-progress-line be-tone-error');
  // The files of each source that has some were saved, once: three downloads.
  const downloads = added.map((a) => [a.download, a.href, a.removed]);
  assert.deepEqual(downloads, [['broker-transactions.csv', 'blob:0', true], ['broker-2026-10.pdf', 'blob:2', true], ['store-receipts.json', 'blob:4', true]]);
  assert.deepEqual(env.blobs.filter((b) => !Array.isArray(b)).map((b) => b.type), ['text/csv', 'application/pdf', 'application/json']);
  // Each file asked for part by part, then whole.
  const [csv, pdf] = env.blobs.filter((b) => !Array.isArray(b));
  assert.equal(Buffer.from(csv.bytes).toString(), 'a,b\nc,é');
  assert.equal(Buffer.from(pdf.bytes).toString(), '%PDF-1.7 synthetic');
  assert.deepEqual(api.sent.filter((m) => m.action === 'export-file-part' && m.key === 'bundled:example.example-broker').map((m) => [m.index, m.part]), [[0, 0], [0, 1], [1, 0], [1, 1]]);
  // The background told they were saved, per source.
  assert.deepEqual(api.sent.filter((m) => m.action === 'export-files-saved'), [
    { action: 'export-files-saved', key: 'bundled:example.example-broker', started_at: 's' },
    { action: 'export-files-saved', key: 'bundled:example.example-store', started_at: 's' },
  ]);
  await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: true }, results: RESULTS });
  assert.equal(added.length, 3, 'not saved again');
  // Another page, opened once they were saved: not saved again either.
  const other = dom();
  await page.createPage(other.doc, api, fakeEnv()).renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: true }, results: RESULTS.map((r) => ({ ...r, saved: true })) });
  assert.equal(other.added.length, 0);
  // Files the background no longer has: said, and not told saved.
  const gone = fakeApi();
  gone.answers['export-files'] = () => { throw new Error('export it first'); };
  const third = dom();
  await page.createPage(third.doc, gone, fakeEnv()).renderState({ running: false, started_at: 's', destinations: { ilconto: false, files: true }, results: [RESULTS[1]] });
  assert.equal(third.byId['be-ex-status'].textContent, 'export it first');
  assert.equal(gone.sent.filter((m) => m.action === 'export-files-saved').length, 0);
  // What the person may do next, per source.
  const bb = buttons(bank);
  assert.deepEqual(Object.keys(bb), ['Sign in to Example Bank', 'Export Example Bank again']);
  await bb['Sign in to Example Bank'].click();
  assert.deepEqual(api.sent.at(-1), { action: 'export-sign-in', key: 'bundled:example.example-bank' });
  await bb['Export Example Bank again'].click();
  assert.deepEqual(api.sent.filter((m) => m.action === 'export-all').at(-1).keys, ['bundled:example.example-bank']);
  const items2 = progressOf(byId).items;
  assert.deepEqual(Object.keys(buttons(items2[1])), ["Save Example Broker's files"]);
  await buttons(items2[1])["Save Example Broker's files"].click();
  assert.equal(added.length, 5);
  assert.deepEqual(Object.keys(buttons(items2[2])), ['Export Example Store again', "Save Example Store's files"]);
  // A state without files to save, one source run alone, and none at all.
  await p.renderState({ running: false, one: true, destinations: { ilconto: true, files: false }, results: [RESULTS[1]] });
  assert.equal(added.length, 5);
  assert.deepEqual(lines(byId['be-results']).slice(0, 2), ['Run Example Broker: to Il Conto', '1 of 1 done']);
  await p.renderState({ running: false, destinations: null, results: [] });
  assert.deepEqual(byId['be-results'].children, []);
  await p.renderState({ running: false, destinations: { ilconto: false, files: true }, results: [{ ...RESULTS[1], sent_line: null, notice: null }] });
  assert.deepEqual(lines(byId['be-results']), ['All sources: save files', '1 of 1 done', 'Example Broker', 'complete · 2 files to save', 'Done: 1 complete']);
  // A refusal of the background's is said.
  api.answers['export-all'] = () => { throw new Error('connect the extension to your Il Conto first'); };
  await byId['be-export-all'].click();
  assert.equal(byId['be-ex-status'].textContent, 'connect the extension to your Il Conto first');
});

test('in its page the file shows everything, with the browser\'s own blobs and timers', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  const revoked = [];
  const created = [];
  const stored = {};
  const windowListeners = [];
  const ctx = inBrowser(['vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js', 'runner/ilconto.js', 'runner/stale-ui.js', 'runner/add-sources-ui.js', 'runner/live-line.js', 'runner/export-page.js'], {
    document: doc,
    chrome: api,
    Blob: class { constructor(parts) { this.parts = parts; } },
    URL: Object.assign(function (...args) { return new URL(...args); }, { createObjectURL: (b) => { created.push(b); return 'blob:x'; }, revokeObjectURL: (u) => revoked.push(u) }),
    localStorage: { getItem: (k) => (k in stored ? stored[k] : null), setItem: (k, v) => { stored[k] = v; } },
    addEventListener: (type, fn) => windowListeners.push([type, fn]),
  });
  await tick();
  await tick();
  assert.match(byId['be-ic-state'].textContent, /^Connected to https:\/\/money\.example/);
  assert.deepEqual(plain(api.sent[0]), { action: 'ilconto-state' });
  assert.equal(typeof ctx.IlContoExportPage.saveFiles, 'function');
  assert.equal(await ctx.IlContoExportPage.saveFiles('bundled:example.example-store'), 1);
  // The ended export dismissed from the pinned bar is kept in the extension's own storage, for its other pages.
  await ctx.IlContoExportPage.renderState({ running: false, started_at: 'kept', destinations: { ilconto: true, files: false }, results: [{ ...RESULTS[1] }] });
  assert.equal(byId['be-pinned'].hidden, false);
  ctx.IlContoExportPage.dismiss();
  assert.deepEqual([stored['ilconto.pinned.dismissed'], byId['be-pinned'].hidden], ['kept', true]);
  // Where Export all sends, kept in the extension's own storage: the other page's change shown at once.
  byId['be-to-files'].checked = false;
  for (const fn of byId['be-to-files'].listeners.change) fn();
  assert.deepEqual(JSON.parse(stored[page.OUTPUTS_KEY]), { ilconto: byId['be-to-ilconto'].checked, files: false });
  stored[page.OUTPUTS_KEY] = JSON.stringify({ ilconto: false, files: true });
  const storage = windowListeners.filter(([type]) => type === 'storage').map(([, fn]) => fn);
  for (const fn of storage) fn({ key: 'another' });
  assert.equal(byId['be-to-files'].checked, false, "another key's change: nothing");
  for (const fn of storage) fn({ key: page.OUTPUTS_KEY });
  assert.deepEqual([byId['be-to-ilconto'].checked, byId['be-to-files'].checked], [false, true]);
  assert.equal(created.length, 1);
  // Network, under the log: the export's runs (none of the fake's kept).
  assert.equal(byId['be-network-host'].children[0].children[0].textContent, 'Network');
  // The object URL is let go a little later, once the download has it.
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(revoked, []);
});

test('while an export is followed, only the sources whose line changed are drawn again: the others keep their focus', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  const p = page.createPage(doc, api, fakeEnv());
  const running = (results) => ({ running: true, started_at: 's', destinations: { ilconto: true, files: false }, results });
  const bank = { ...RESULTS[0] };
  const broker = { ...RESULTS[1], status: 'running', read: false, files: 0, sent_line: null, notice: null };
  await p.renderState(running([bank, broker]));
  const { section, items: [bankLine, brokerLine] } = progressOf(byId);
  const signIn = buttons(bankLine)['Sign in to Example Bank'];
  // Polled again, the broker still running (its progress moved): nothing drawn again.
  await p.renderState(running([{ ...bank }, { ...broker, progress: { step: 'next' } }]));
  assert.equal(progressOf(byId).section, section);
  assert.equal(progressOf(byId).items[0], bankLine);
  assert.equal(progressOf(byId).items[1], brokerLine);
  // The broker ended: its line alone is new; the bank's "Sign in" is the same button; the count and the end follow.
  await p.renderState({ ...running([{ ...bank }, { ...broker, status: 'partial', detail: 'Done, except: Visa (SYNTHETIC): open the card first, then run again.' }]), running: false });
  assert.equal(progressOf(byId).section, section);
  assert.equal(progressOf(byId).items[0], bankLine);
  assert.equal(buttons(progressOf(byId).items[0])['Sign in to Example Bank'], signIn);
  assert.notEqual(progressOf(byId).items[1], brokerLine);
  // A partial run says in sight which account it didn't read and what to do (the user's retest of 2026-12-19).
  assert.match(progressOf(byId).items[1].textContent, /^Example Broker partial Done, except: Visa \(SYNTHETIC\): open the card first, then run again\. Export Example Broker again$/, 'what to do in sight, nothing left under Details');
  assert.equal(brokerLine.parent, undefined, 'the old line is gone');
  assert.deepEqual([section.children[1].textContent, section.children.at(-1).textContent], ['2 of 2 done', 'Done: 1 signed out, 1 partial']);
  // The same sources exported again: the end goes until they end again.
  await p.renderState(running([{ ...bank, status: 'waiting' }, { ...broker }]));
  assert.equal(progressOf(byId).section, section);
  assert.equal(section.children.length, 3);
  assert.equal(section.children[1].textContent, '0 of 2 done');
  // Another export, of other sources: the view drawn again.
  await p.renderState(running([{ ...RESULTS[2] }]));
  assert.notEqual(progressOf(byId).section, section);
  assert.equal(progressOf(byId).items.length, 1);
  assert.match(progressOf(byId).items[0].textContent, /^Example Store/);
  await p.renderState(running([{ ...RESULTS[1] }]));
  assert.match(progressOf(byId).items[0].textContent, /^Example Broker/);
});

test("Network: the runs of the export's adapters from its start, one part each when several ran; before any, the page's own", async () => {
  const { doc } = dom();
  const api = fakeApi({ connected: true });
  const asked = [];
  const network = { select: (fn, empty) => asked.push({ fn, empty }) };
  const runsOf = (kept, ids, since) => ({ kept, ids, since });
  const p = page.createPage(doc, api, { ...fakeEnv(), network, runsOf });
  await p.renderState({ running: false, started_at: null, destinations: null, results: [] });
  assert.equal(asked[0].empty, I18n.say('en', page.NO_EXPORT));
  assert.deepEqual(asked[0].fn('K'), { kept: 'K', ids: [], since: null });
  await p.renderState({ running: true, started_at: '2026-11-25T10:00:00.000Z', destinations: { ilconto: false, files: false }, results: [{ ...RESULTS[0], status: 'waiting' }, { ...RESULTS[1], key: 'recipe:example.recipe', status: 'running' }] });
  assert.equal(asked[1].empty, I18n.say('en', page.NOT_RUN));
  assert.deepEqual(asked[1].fn('K'), { kept: 'K', ids: ['example.example-bank', 'example.recipe'], since: '2026-11-25T10:00:00.000Z' });
  assert.equal(p.exported, true, 'while one goes on');
  // The side panel's own unless an export goes on or was asked for there: the active tab's site's (its `idle`).
  let idle = 0;
  p.setIdle(() => { idle += 1; });
  await p.renderState({ running: false, started_at: 's', destinations: { ilconto: false, files: true }, results: [RESULTS[1]] });
  assert.deepEqual([idle, p.exported, asked.length], [1, false, 2], "another page's last export: the panel's own");
  await p.exportThese(undefined);
  assert.deepEqual([idle, p.exported], [1, true], 'asked for here: its runs');
  assert.equal(asked.length, 3);
  // Without a Network section (a page that has none), nothing to show it in.
  const bare = page.createPage(dom().doc, fakeApi({ connected: true }), fakeEnv());
  await bare.renderState({ running: false, started_at: null, destinations: null, results: [] });
  assert.equal(asked.length, 3);
});

/** A source of the background's, as `export-sources` lists it. */
const listedSource = (id) => {
  const key = `bundled:${id}`;
  return {
    key, adapter_id: id, name: id, url: `https://${id}/`, last: { ilconto: null, files: null },
    row: { key, name: id, kind: 'adapter', outputs: ['transactions'], countries: [], places: ['extension'], sign_in_url: null, last_run: null, updating: false },
  };
};

test('an export started elsewhere (the popup, another window\'s panel): the background\'s word in the session storage, and the page follows it', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'), listedSource('example.example-broker'));
  const listeners = [];
  api.storage.onChanged = { addListener: (fn) => listeners.push(fn) };
  const running = { running: true, started_at: 's2', destinations: { ilconto: false, files: true }, results: [{ ...RESULTS[0], status: 'running', reason: null }, { ...RESULTS[1], status: 'waiting', read: false, files: 0 }] };
  const states = [{ running: false, destinations: null, results: [] }, running, running];
  api.answers['export-state'] = () => states.shift() || { running: false, started_at: 's2', destinations: { ilconto: false, files: true }, results: [{ ...RESULTS[0] }, { ...RESULTS[1], saved: false }] };
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  await p.show();
  const asked = () => api.sent.filter((m) => m.action === 'export-state').length;
  const before = asked();
  const row = (i) => byId['be-src-list'].children[i];
  assert.equal(lines(row(0)).includes('Running now'), false);
  // Another key, or the local area: nothing asked.
  for (const fn of listeners) fn({ other: { newValue: 1 } }, 'session');
  for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's2', running: true } } }, 'local');
  await new Promise((r) => setImmediate(r));
  assert.equal(asked(), before);
  // Started elsewhere: followed from then on.
  for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's2', running: true } } }, 'session');
  await eventually(() => lines(row(0)).includes('Running now'));
  const following = asked();
  // Said again while followed: nothing asked twice.
  for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's2', running: true } } }, 'session');
  await new Promise((r) => setImmediate(r));
  assert.equal(asked(), following);
  assert.equal(p.state.started_at, 's2');
  // "Add sources" open here: its end doesn't ask Il Conto again (the view that started it does).
  byId['be-add'].open = true;
  const suggested = () => api.sent.filter((m) => m.action === 'export-choices' && m.suggest === true).length;
  const asking = suggested();
  await env.run();
  await env.run();
  assert.equal(lines(byId['be-src-list']).includes('Running now'), false);
  assert.equal(suggested(), asking);
  // Its files are not saved from here: the person started it in another view (a sidebar elsewhere would download them unasked).
  assert.equal(RESULTS[1].files > 0, true);
  assert.deepEqual(api.sent.filter((m) => m.action === 'export-files' || m.action === 'export-files-saved'), []);
  // One this page starts: its files saved as it ends, though its word comes as from elsewhere too.
  api.answers['export-all'] = () => ({ running: true, started_at: 's4' });
  const mineRunning = { ...running, started_at: 's4' };
  const mineEnded = { running: false, started_at: 's4', destinations: { ilconto: false, files: true }, results: [{ ...RESULTS[0] }, { ...RESULTS[1], saved: false }] };
  const more = [mineRunning, mineEnded];
  api.answers['export-state'] = () => more.shift() || mineEnded;
  for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's4', running: true } } }, 'session');
  await p.exportThese(undefined, { ilconto: false, files: true });
  await env.run();
  await eventually(() => api.sent.some((m) => m.action === 'export-files-saved' && m.started_at === 's4'));
  // Its end asks Il Conto for the open "Add sources" again.
  await eventually(() => suggested() > asking);
});

test('said to have started while the page was still asking (its answer from before the start): it asks again, and follows', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'), listedSource('example.example-broker'));
  const listeners = [];
  api.storage.onChanged = { addListener: (fn) => listeners.push(fn) };
  let answer;
  const before = new Promise((resolve) => { answer = resolve; });
  const running = { running: true, started_at: 's3', destinations: { ilconto: false, files: true }, results: [{ ...RESULTS[0], status: 'running', reason: null }, { ...RESULTS[1], status: 'waiting', read: false, files: 0 }] };
  const states = [{ running: false, destinations: null, results: [] }, before, running];
  api.answers['export-state'] = () => states.shift() || running;
  const p = page.createPage(doc, api, fakeEnv());
  await p.show();
  const said = (n) => { for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's3', running: n } } }, 'session'); };
  // The first word: an ask goes out (its answer comes late); the second, while it is out, waits for it.
  said(true);
  await new Promise((r) => setImmediate(r));
  said(true);
  answer({ running: false, destinations: null, results: [] });
  await eventually(() => p.state && p.state.started_at === 's3');
  assert.equal(lines(byId['be-src-list'].children[0]).includes('Running now'), true);
});

test("while an export goes on, the source it runs says so in its row and no row's Run can be pressed; opened mid-export too", async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'), listedSource('example.example-broker'));
  const brokerRunning = { running: true, started_at: 's', destinations: { ilconto: false, files: true }, results: [{ ...RESULTS[0] }, { ...RESULTS[1], status: 'running', read: false, files: 0 }] };
  const states = [
    { running: true, started_at: 's', destinations: { ilconto: false, files: true }, results: [{ ...RESULTS[0], status: 'running', reason: null }, { ...RESULTS[1], status: 'waiting', read: false, files: 0 }] },
    brokerRunning,
  ];
  api.answers['export-state'] = () => states.shift() || { running: false, started_at: 's', destinations: { ilconto: false, files: true }, results: [{ ...RESULTS[0] }, { ...RESULTS[1], files: 0 }] };
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  // Opened while the export runs the bank.
  await p.show();
  const row = (i) => byId['be-src-list'].children[i];
  const runOf = (i) => buttons(row(i)).Run;
  assert.deepEqual(lines(row(0)).slice(0, 3), ['EX', 'example.example-bank', 'Running now']);
  assert.equal(lines(row(1)).includes('Running now'), false);
  assert.deepEqual([runOf(0).attrs.disabled, runOf(1).attrs.disabled], ['', ''], 'one export at a time: every Run off');
  const brokerRow = row(1);
  // Followed: the broker runs now; its row says so, the bank's no longer.
  await env.run();
  assert.equal(lines(row(0)).includes('Running now'), false);
  assert.deepEqual(lines(row(1)).slice(0, 3), ['EX', 'example.example-broker', 'Running now']);
  assert.notEqual(row(1), brokerRow);
  assert.deepEqual([runOf(0).attrs.disabled, runOf(1).attrs.disabled], ['', '']);
  // A poll with nothing new draws no row again.
  const bankRow = row(0);
  await p.renderState(brokerRunning);
  assert.equal(row(0), bankRow);
  // Ended: no badge, every Run on.
  await env.run();
  assert.equal(lines(byId['be-src-list']).includes('Running now'), false);
  assert.deepEqual([runOf(0).attrs.disabled, runOf(1).attrs.disabled], [undefined, undefined]);
});

test('sign-ins (ADR-1351): how many may ask said before Export all; a source waiting for the person says so with Go to its tab and Skip this one, one running with Go to its tab; Stop while it goes on', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'), listedSource('example.example-broker'));
  api.answers['export-sign-ins'] = () => ({ asks: 1, of: 2 });
  const waiting = { ...RESULTS[0], status: 'waiting', reason: 'needs_you', detail: { word: 'run_waiting_sign_in', params: { name: 'Example Bank', position: 1, total: 2 } }, tab_id: 101, waiting: true };
  const running = { ...RESULTS[1], status: 'running', read: false, files: 0, sent_line: null, notice: null, tab_id: 55, waiting: false };
  const going = { running: true, started_at: 's', destinations: { ilconto: false, files: true }, results: [waiting, running] };
  const states = [{ running: false, destinations: null, results: [] }, going, going];
  api.answers['export-state'] = () => states.shift() || { running: false, started_at: 's', destinations: { ilconto: false, files: true }, results: [{ ...waiting, status: 'skipped', reason: null, detail: { word: 'run_stopped_by_you', params: {} }, tab_id: null, waiting: false }, { ...running, status: 'complete', tab_id: null }] };
  api.answers['export-front'] = (m) => { api.sent.push(['front', m.key]); return null; };
  api.answers['export-skip'] = () => going;
  api.answers['export-stop'] = () => going;
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  await p.show();
  assert.deepEqual([byId['be-ex-ask'].hidden, byId['be-ex-ask'].textContent], [false, '1 of 2 may ask you to sign in: it goes first, so you sign in at the start and can then leave it.']);
  assert.equal(byId['be-ex-stop'].hidden, true);
  await byId['be-export-all'].listeners.click[0]();
  // Going on: no warning, Stop shown; the bank waits, the broker runs.
  assert.deepEqual([byId['be-ex-ask'].hidden, byId['be-ex-stop'].hidden], [true, false]);
  const text = byId['be-results'].textContent;
  assert.match(text, /Waiting for you to sign in to Example Bank \(1 of 2\)\. Export all carries on by itself once you're in\./);
  const [bankLine, brokerLine] = byId['be-results'].children[0].children[2].children;
  const bank = buttons(bankLine);
  assert.deepEqual([bank['Go to its tab'].attrs['aria-label'], bank['Skip this one'].attrs['aria-label']], ['Go to its tab: Example Bank', 'Skip this one: Example Bank']);
  assert.deepEqual(Object.keys(buttons(brokerLine)).filter((b) => b.startsWith('Go') || b.startsWith('Skip')), ['Go to its tab']);
  await bank['Go to its tab'].click();
  assert.deepEqual(api.sent.at(-1), ['front', 'bundled:example.example-bank']);
  await bank['Skip this one'].click();
  assert.deepEqual(api.sent.at(-1), { action: 'export-skip', key: 'bundled:example.example-bank' });
  // Stop: said until the export ends.
  await byId['be-ex-stop'].listeners.click[0]();
  assert.equal(byId['be-ex-state'].textContent, 'Stopping: what runs now ends first, then nothing more starts.');
  await env.run();
  await env.run();
  assert.deepEqual([byId['be-ex-state'].textContent, byId['be-ex-stop'].hidden], ['', true]);
  // A background that can't tell, or none likely to ask: nothing said.
  delete api.answers['export-sign-ins'];
  await p.loadSources();
  assert.deepEqual([byId['be-ex-ask'].hidden, byId['be-ex-ask'].textContent], [true, '']);
});

test('the pinned bar (usability review of 2026-12-11): the source running, one waiting with its tab and its skip, done, failed, skipped and to go, Stop; once ended how it ended, See results and Dismiss; the rows\' live states', async () => {
  const { byId, doc, focused } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'), listedSource('example.example-broker'), listedSource('example.example-store'));
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  await p.show();
  assert.equal(byId['be-pinned'].hidden, true, 'no export: no bar');
  const going = (at, results) => ({ running: true, started_at: at, destinations: { ilconto: true, files: false }, results });
  const waiting = { ...RESULTS[0], status: 'waiting', reason: 'needs_you', detail: { word: 'run_waiting_sign_in', params: { name: 'Example Bank', position: 1, total: 3 } }, tab_id: 101, waiting: true };
  const broker = { ...RESULTS[1], status: 'running', read: false, files: 0, sent_line: null, notice: null, tab_id: 55 };
  const store = { ...RESULTS[2], status: 'waiting', reason: null, read: false, files: 0, send_error: null };
  api.answers['export-front'] = (m) => { api.sent.push(['front', m.key]); return null; };
  await p.renderState(going('s', [waiting, broker, store]));
  assert.equal(byId['be-pinned'].hidden, false);
  assert.deepEqual([byId['be-pinned-text'].textContent, byId['be-pinned-counts'].textContent, byId['be-pinned-counts'].hidden], ['Exporting 2 of 3: Example Broker', '0 done · 3 to go', false]);
  assert.deepEqual([byId['be-ex-stop'].hidden, byId['be-pinned-see'].hidden, byId['be-pinned-dismiss'].hidden], [false, true, true]);
  const [wait] = byId['be-pinned-waits'].children;
  assert.match(wait.children[0].textContent, /^Waiting for you to sign in to Example Bank \(1 of 3\)\./);
  const b = buttons(wait);
  assert.deepEqual([b['Go to its tab'].attrs['aria-label'], b['Skip this one'].attrs['aria-label']], ['Go to its tab: Example Bank', 'Skip this one: Example Bank']);
  await b['Go to its tab'].click();
  assert.deepEqual(api.sent.at(-1), ['front', 'bundled:example.example-bank']);
  // Each row says where it stands: waiting for you, running (the shared badge), up next; its Run off, saying why.
  const row = (i) => byId['be-src-list'].children[i];
  const tag = (i) => row(i).children[0].children.find((c) => /be-live/.test(c.className));
  assert.deepEqual([tag(0).textContent, tag(1), tag(2).textContent], ['Waiting for you to sign in', undefined, 'Up next']);
  assert.equal(tag(0).className, 'be-tag be-live be-live-sign-in');
  const run = buttons(row(2)).Run;
  assert.deepEqual([run.attrs.title, run.attrs['aria-label']], ['Export all is running', 'Run: example.example-store (Export all is running)']);
  // Its Run off, said once above the rows too.
  assert.equal(byId['be-src-busy'].hidden, false);
  // The bank skipped, the broker done, the store running: counted as they end. An ended source's row
  // is read again, its last run the one that just ended, with no tag beside it (S13 of 2026-12-17).
  const skipped = { ...waiting, status: 'skipped', reason: null, detail: { word: 'run_stopped_by_you', params: {} }, tab_id: null, waiting: false };
  const done = { ...RESULTS[1], tab_id: null };
  api.sources[1].row.last_run = { at: '2026-12-17T08:00:00.000Z', outcome: 'complete', reason: null };
  const reads = () => api.sent.filter((m) => m.action === 'export-sources').length;
  const before = reads();
  await p.renderState(going('s', [skipped, done, { ...store, status: 'running' }]));
  assert.deepEqual([byId['be-pinned-text'].textContent, byId['be-pinned-counts'].textContent, byId['be-pinned-waits'].children.length], ['Exporting 3 of 3: Example Store', '1 done · 1 skipped · 1 to go', 0]);
  assert.deepEqual([tag(0), tag(1), tag(2)], [undefined, undefined, undefined]);
  assert.equal(reads(), before + 1);
  const said = (node) => [node.textContent || '', ...(node.children || []).map(said)].join(' ');
  assert.match(said(row(1)), /Last run .*complete/);
  assert.doesNotMatch(said(row(1)), /Not run yet/);
  // Nothing else ended: not read again.
  await p.renderState(going('s', [skipped, done, { ...store, status: 'running' }]));
  assert.equal(reads(), before + 1);
  // Between two runs, nothing running: how many are done, said once.
  await p.renderState(going('s', [skipped, done, store]));
  assert.deepEqual([byId['be-pinned-text'].textContent, byId['be-pinned-counts'].hidden], ['1 done · 1 skipped · 1 to go', true]);
  // Ended: how it ended in the shared words; See results and Dismiss; no live states left.
  const failed = { ...RESULTS[2] };
  const ended = { ...going('s', [skipped, done, failed]), running: false };
  await p.renderState(ended);
  assert.deepEqual([byId['be-pinned'].hidden, byId['be-pinned-text'].textContent, byId['be-pinned-counts'].hidden], [false, 'Done: 1 skipped, 1 complete, 1 failed', true]);
  assert.deepEqual([byId['be-ex-stop'].hidden, byId['be-pinned-see'].hidden, byId['be-pinned-dismiss'].hidden], [true, false, false]);
  assert.equal(tag(0), undefined);
  assert.equal(byId['be-src-busy'].hidden, true);
  // What didn't end well, each named with how (S16 of 2026-12-17).
  assert.deepEqual([byId['be-pinned-unwell'].hidden, byId['be-pinned-unwell'].children.map((c) => c.textContent)], [false, ['Example Bank: skipped', "Example Store: failed · Il Conto couldn't import it"]]);
  // A partial run is counted as partial, not done, and named with the accounts it didn't read and what to do
  // (the user's retest of 2026-12-19 saw "done" and only guessed a card was missing).
  const partial = { ...done, status: 'partial', detail: { word: 'run_done_except', params: { accounts: { word: 'run_account_problem', params: { account: 'Visa (SYNTHETIC)', why: 'open the card in EasyWeb first, then run again' } } } } };
  await p.renderState(going('s', [skipped, partial, { ...store, status: 'running' }]));
  assert.equal(byId['be-pinned-counts'].textContent, '0 done · 1 partial · 1 skipped · 1 to go');
  await p.renderState({ ...going('s', [skipped, partial, failed]), running: false });
  assert.deepEqual(byId['be-pinned-unwell'].children.map((c) => c.textContent), ['Example Bank: skipped', 'Example Broker: Done, except: Visa (SYNTHETIC): open the card in EasyWeb first, then run again.', "Example Store: failed · Il Conto couldn't import it"]);
  await p.renderState(ended);
  // One line per result: what to do in sight, an error too; what Il Conto did and the notice under Details.
  const { section, items: [, brokerLine, storeLine] } = progressOf(byId);
  const more = brokerLine.children.find((c) => c.tag === 'details');
  assert.deepEqual([more.children[0].textContent, more.children[0].attrs['aria-label']], ['Details', 'Details: Example Broker']);
  assert.deepEqual(more.children.slice(1).map((c) => c.textContent), ['Sent to Il Conto: 3 rows.', 'During this run, something on the page tried to reach evil.example. It was blocked.']);
  assert.equal(storeLine.children.find((c) => /be-error/.test(c.className)).textContent, 'Not sent to Il Conto: your Il Conto signed the extension out');
  // See results: the progress view in sight, its title focused.
  const [title] = section.children;
  let scrolled = null;
  title.scrollIntoView = (o) => { scrolled = o; };
  await byId['be-pinned-see'].listeners.click[0]();
  assert.deepEqual([scrolled, focused.at], [{ block: 'start' }, title]);
  // Dismissed: gone, and it stays gone for that export.
  byId['be-pinned-dismiss'].listeners.click[0]();
  assert.equal(byId['be-pinned'].hidden, true);
  await p.renderState(ended);
  assert.equal(byId['be-pinned'].hidden, true);
  // Another export: the bar again.
  await p.renderState(going('t', [{ ...store, status: 'running' }]));
  assert.deepEqual([byId['be-pinned'].hidden, byId['be-pinned-text'].textContent], [false, 'Exporting 1 of 1: Example Store']);
  await p.renderState({ running: false, destinations: null, results: [] });
  assert.equal(byId['be-pinned'].hidden, true);
});

test('where it goes, in the shared words and their language: To Il Conto and Save files, each with its hint', async () => {
  const english = dom();
  page.createPage(english.doc, fakeApi(), fakeEnv());
  const said = (byId) => ['be-to-ilconto-label', 'be-to-ilconto-hint', 'be-to-files-label', 'be-to-files-hint'].map((id) => [byId[id].textContent, byId[id].attrs.lang]);
  assert.deepEqual(said(english.byId), [
    ['To Il Conto', 'en'], [pages.say('en', 'outputsChoice.ilcontoHint'), 'en'],
    ['Save files', 'en'], [pages.say('en', 'outputsChoice.filesHint'), 'en'],
  ]);
  // A French browser: the choices, the rows and the progress in French, each marked so.
  const french = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'));
  const p = page.createPage(french.doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => 'fr' } });
  assert.deepEqual(said(french.byId).filter((_, i) => i % 2 === 0), [['Vers Il Conto', 'fr'], ['Enregistrer les fichiers', 'fr']]);
  await p.loadSources();
  const [item] = french.byId['be-src-list'].children;
  assert.equal(buttons(item)['Exécuter'].attrs.lang, 'fr');
  await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [{ ...RESULTS[1], files: 0 }] });
  const { section } = progressOf(french.byId);
  assert.deepEqual([section.children[0].textContent, section.children[0].attrs.lang], ['Toutes les sources : vers Il Conto', 'fr']);
});

test('"Reload the extension" when the background runs another build than the page (or knows no build-id), in English or French', async () => {
  const at = async ({ mine, answer, lang = 'en-CA' }) => {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    let reloaded = 0;
    api.runtime.reload = () => { reloaded += 1; };
    if (answer instanceof Error) api.answers['build-id'] = () => { throw answer; };
    else if (answer !== undefined) api.answers['build-id'] = () => answer;
    const env = { ...fakeEnv(), buildId: async () => mine, pagesUi: { ...pagesUi, languageOf: () => pages.language(lang) }, language: () => I18n.language(lang) };
    const p = page.createPage(doc, api, env);
    await p.show();
    return { byId, api, reload: async () => { await byId['be-stale-reload'].click(); return reloaded; } };
  };
  // The same build: nothing said.
  const same = await at({ mine: 'aaaa000011112222', answer: 'aaaa000011112222' });
  assert.equal(same.byId['be-stale'].hidden, true);
  assert.deepEqual(plain(same.api.sent[0]), { action: 'build-id' }, 'asked first');
  // Another build, or a background of a build before build-id (no answer), or one that fails.
  for (const answer of ['bbbb000011112222', undefined, new Error('down')]) {
    const stale = await at({ mine: 'aaaa000011112222', answer });
    assert.equal(stale.byId['be-stale'].hidden, false, String(answer));
    assert.equal(stale.byId['be-stale-reload'].textContent, 'Reload the extension');
    assert.match(stale.byId['be-stale-text'].textContent, /^This page and the extension's background run different builds/);
    assert.equal(stale.byId['be-stale'].getAttribute('lang'), 'en');
    assert.equal(await stale.reload(), 1, 'the button reloads the extension');
  }
  // The background can't be asked at all: as stale.
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  const ask = api.runtime.sendMessage;
  api.runtime.sendMessage = async (m) => {
    if (m.action === 'build-id') throw new Error('Could not establish connection. Receiving end does not exist.');
    return ask(m);
  };
  await page.createPage(doc, api, { ...fakeEnv(), buildId: async () => 'aaaa000011112222' }).show();
  assert.equal(byId['be-stale'].hidden, false);
  // In French where the browser speaks it.
  const fr = await at({ mine: 'aaaa000011112222', answer: 'bbbb000011112222', lang: 'fr-FR' });
  assert.deepEqual([fr.byId['be-stale-reload'].textContent, fr.byId['be-stale'].getAttribute('lang')], ['Recharger l’extension', 'fr']);
  assert.match(fr.byId['be-stale-text'].textContent, /^Cette page et l’arrière-plan de l’extension/);
  // A page not built (no stamp): never asked, nothing said.
  const unbuilt = await at({ mine: null, answer: 'bbbb000011112222' });
  assert.equal(unbuilt.byId['be-stale'].hidden, true);
  assert.equal(unbuilt.api.sent.some((m) => m.action === 'build-id'), false);
});

test('in its page the build compared is the page\'s build-info.json\'s id; none when it has none', async () => {
  for (const [file, stale] of [[{ ok: true, json: async () => ({ id: 'aaaa000011112222' }) }, true], [{ ok: true, json: async () => ({ version: '1.0.0' }) }, false], [{ ok: false }, false]]) {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    api.answers['build-id'] = () => 'bbbb000011112222';
    const asked = [];
    inBrowser(['vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js', 'runner/ilconto.js', 'runner/stale-ui.js', 'runner/add-sources-ui.js', 'runner/live-line.js', 'runner/export-page.js'], {
      document: doc,
      chrome: api,
      fetch: async (url) => { asked.push(url); return file; },
      localStorage: { getItem: () => null, setItem: () => {} },
      addEventListener: () => {},
    });
    await tick();
    await tick();
    await tick();
    assert.deepEqual(asked, ['chrome-extension://ext/build-info.json']);
    assert.equal(byId['be-stale'].hidden, !stale);
  }
});

test('"Export now" from the side panel\'s "On this site": asked of the background, followed as any export, its end told', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.answers['export-here'] = () => ({ running: true });
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  await p.show();
  assert.equal(p.connected, true);
  const ends = [];
  p.onEnded((state) => ends.push(state.running));
  await p.exportHere({ tabId: 7, adapter: { kind: 'bundled', id: 'example.example-bank' }, ilconto: false, files: true });
  assert.deepEqual(plain(api.sent.find((m) => m.action === 'export-here')), { action: 'export-here', tabId: 7, adapter: { kind: 'bundled', id: 'example.example-bank' }, ilconto: false, files: true });
  // Followed to its end, which is told.
  while (env.timers.length > 0) await env.run();
  assert.deepEqual(ends, [false]);
  // The page's status line and its asks, for the block.
  p.said('x');
  assert.equal(byId['be-ex-status'].textContent, 'x');
  assert.deepEqual(await p.ask({ action: 'export-sources' }), []);
  // A refusal is said, not thrown.
  api.answers['export-here'] = () => { throw new Error('choose where it goes: your Il Conto, files, or both'); };
  await p.exportHere({ tabId: 7, adapter: { kind: 'bundled', id: 'example.example-bank' }, ilconto: false, files: false });
  assert.equal(byId['be-ex-status'].textContent, 'choose where it goes: your Il Conto, files, or both');
  const offline = page.createPage(dom().doc, fakeApi(), fakeEnv());
  await offline.show();
  assert.equal(offline.connected, false);
});

test("the side panel's page (the redesign of 2026-12-19): no rows, progress view or pinned bar of its own; the export and the sources told to its screens, with the page's helpers", async () => {
  const { byId, doc } = dom();
  for (const id of ['be-src-list', 'be-src-busy', 'be-src-bulk', 'be-src-remove-picked', 'be-results', 'be-network-host', 'be-pinned', 'be-pinned-text', 'be-pinned-now', 'be-pinned-counts', 'be-pinned-waits', 'be-pinned-unwell', 'be-pinned-see', 'be-pinned-dismiss']) byId[id] = null;
  const api = fakeApi({ connected: true });
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  const told = { sources: [], state: [] };
  p.onSources((list) => told.sources.push(list.map((s) => s.name)));
  p.onState((state) => told.state.push(state.running));
  assert.deepEqual([p.sources, p.state], [[], null]);
  await p.show();
  assert.deepEqual([told.sources.length, told.sources.at(-1), p.sources], [1, [], []]);
  assert.equal(p.url, 'https://money.example');
  await byId['be-export-all'].click();
  while (env.timers.length > 0) await env.run();
  assert.deepEqual([told.state.includes(true), told.state.at(-1), p.state.running], [true, false, false]);
  // What a screen draws with: a result's line, its signature, the progress model, a source's last exports.
  const [first] = p.state.results;
  assert.equal(p.progressOf(p.state).lines[0].name, first.name);
  assert.equal(typeof p.resultFrom(first), 'string');
  assert.equal(p.resultFrom(first), p.resultFrom({ ...first }));
  assert.match(p.lastText({ ilconto: null, files: null }), /\S/);
  assert.match(p.stepText({ step: { message: 'Reading activity' }, since: null, rows: 0 })[0], /Reading activity/);
  assert.match(p.elapsed({ started_at: new Date(Date.now() - 80_000).toISOString() }), /1 min/);
  assert.equal(p.goButton({ ...first, tab_id: 4 }).tag, 'button');
  // Not connected: no address.
  const offline = page.createPage(dom().doc, fakeApi(), fakeEnv());
  await offline.show();
  assert.equal(offline.url, null);
});

test("the background's errors are worded by the page, in its language, from their code (runner/i18n.js); plain ones as they are", async () => {
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    api.answers['export-here'] = () => { throw I18n.fail('busy', 'error_busy'); };
    const p = page.createPage(doc, api, { ...fakeEnv(), language: () => lang });
    await p.show();
    await p.exportHere({ tabId: 7, adapter: { kind: 'bundled', id: 'example.example-bank' }, ilconto: false, files: true });
    assert.equal(byId['be-ex-status'].textContent, I18n.say(lang, 'error_busy'));
  }
  assert.notEqual(I18n.say('fr', 'error_busy'), I18n.say('en', 'error_busy'));
});

test('what to do next (the usability assessment of 2026-11-29): To Il Conto off until connected says where; a code waiting says so; in English and French', async () => {
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const api = fakeApi();
    const p = page.createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    assert.deepEqual([byId['be-to-ilconto'].disabled, byId['be-to-ilconto-hint'].textContent, byId['be-to-ilconto-hint'].attrs.lang], [true, I18n.say(lang, 'sources_connect_first'), lang]);
    api.serverState = { connected: false, url: 'https://money.example', pending: { user_code: 'X', verification_uri_complete: 'https://money.example/oauth/device?user_code=X', interval: 5 } };
    await p.loadServer();
    assert.deepEqual([byId['be-ic-state'].textContent, byId['be-ic-state'].attrs.lang], [I18n.say(lang, 'sources_waiting', { url: 'https://money.example' }), lang]);
    api.serverState = { connected: true, url: 'https://money.example', pending: null };
    await p.loadServer();
    assert.deepEqual([byId['be-to-ilconto-hint'].textContent, byId['be-ic-state'].attrs.lang], [pages.say(lang, 'outputsChoice.ilcontoHint'), lang], "the connected line in the page's language too");
  }
  assert.match(I18n.say('en', 'sources_waiting', { url: 'https://m.example' }), /^Waiting for you to approve this code on https:\/\/m\.example/);
  assert.match(I18n.say('en', 'sources_connect_first'), /connect it under "Your Il Conto"/);
});

test('Il Conto not answering says what to check and what to press; a site that changed says who fixes it, with its Details; in both languages', async () => {
  const unreachable = { ...RESULTS[2], send_error: "Il Conto at https://money.example didn't answer (Failed to fetch)", send_code: 'unreachable' };
  const changed = { key: 'bundled:example.example-bank', name: 'Example Bank', status: 'site_changed', reason: null, detail: 'The site script needs an update. The accounts table is gone.', read: false, files: 0, sent_line: null, send_error: null, send_code: null, notice: null };
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    api.sources.push(listedSource('example.example-bank'));
    const p = page.createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [unreachable, changed] });
    const [store, bank] = progressOf(byId).items;
    const words = wordsOf(lang);
    assert.ok(store.textContent.includes(words.unreachable('https://money.example', 'Example Store')), store.textContent);
    assert.doesNotMatch(store.textContent, /Failed to fetch/, "never the browser's own words");
    assert.ok(bank.textContent.includes(words.siteChanged('Example Bank')), bank.textContent);
    // Its Details, from the line: the adapter's page.
    await buttons(bank)[words.details('Example Bank')].click();
    assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/adapter-details.html?id=example.example-bank' }]);
  }
  // A source no longer listed: its Details by its key.
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  const p = page.createPage(doc, api, fakeEnv());
  await p.show();
  await p.renderState({ running: false, started_at: 's', destinations: { ilconto: false, files: true }, results: [{ ...changed, key: 'bundled:example.example-gone', name: 'Gone' }] });
  await buttons(progressOf(byId).items[0])['Details of Gone'].click();
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/adapter-details.html?id=example.example-gone' }]);
  // Without a connection's address, "Il Conto".
  const none = dom();
  const quiet = page.createPage(none.doc, fakeApi(), fakeEnv());
  await quiet.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [unreachable] });
  assert.ok(progressOf(none.byId).items[0].textContent.includes(wordsOf('en').unreachable('Il Conto', 'Example Store')));
});

test('a site that changed (the usability review of 2026-12-17, S11): what changed in sight, only the ways on its adapter has, Export again only once a newer one came', async () => {
  const changed = { key: 'bundled:example.example-bank', name: 'Example Bank', status: 'site_changed', reason: null, detail: null, read: false, files: 0, sent_line: null, send_error: null, send_code: null, notice: null };
  const ended = (r) => ({ running: false, started_at: 's', destinations: { ilconto: false, files: true }, results: [r] });
  const names = (line) => Object.keys(buttons(line));
  const said = (line) => line.children.filter((c) => /be-site-changed|be-error/.test(c.className || '')).map((c) => c.textContent);
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) await tick();
  };
  // One of the extension's own: a fix comes with the extension, Report it to its repository, its Details; never Export again.
  {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    api.sources.push(listedSource('example.example-bank'));
    api.answers['export-site-changed'] = (m) => ({ origin: 'bundled', version: '1.0.0', report: `https://github.com/o/r/issues/new?title=${m.id}`, repository: null, repair: false });
    const p = page.createPage(doc, api, fakeEnv());
    await p.show();
    await p.renderState(ended(changed));
    await settle();
    const [line] = progressOf(byId).items;
    assert.deepEqual(said(line), ["Example Bank's site changed, so its site script can't read it: exporting it again fails the same way until the site script is updated.", "Its site script is one of the extension's own: the fixed version comes with an update of the extension."]);
    assert.deepEqual(names(line), ['Report it', 'Details of Example Bank']);
    assert.equal(buttons(line)['Report it'].attrs['aria-label'], "Report to Example Bank's maintainers that its site changed");
    await buttons(line)['Report it'].click();
    assert.deepEqual(api.sent.at(-1), ['tab', { url: 'https://github.com/o/r/issues/new?title=example.example-bank' }]);
    assert.equal(api.sent.filter((m) => m.action === 'export-site-changed').length, 1, 'asked once');
  }
  // A catalogue repository's, with AI on: Check for an updated site script (none, waiting, failed, updated), Repair it with the AI.
  {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    api.sources.push(listedSource('example.example-bank'));
    api.answers['export-site-changed'] = () => ({ origin: 'catalogue', version: '1.0.0', report: null, repository: 'repo-1', repair: true });
    const checks = [{ status: 'none' }, { status: 'waiting', repository: 'repo-1' }, null, { status: 'updated', version: '1.1.0' }];
    api.answers['export-site-changed-check'] = () => {
      const next = checks.shift();
      if (next === null) throw Object.assign(new Error('x'), { code: 'failed', word: 'error_no_adapter', params: {} });
      return next;
    };
    let tabs = 0;
    api.tabs.create = async (d) => {
      api.sent.push(['tab', d]);
      tabs += 1;
      return { id: 40 + tabs };
    };
    const p = page.createPage(doc, api, fakeEnv());
    await p.show();
    await p.renderState(ended(changed));
    await settle();
    const line = () => progressOf(byId).items[0];
    assert.deepEqual(names(line()), ['Check for an updated site script', 'Repair it with the AI', 'Details of Example Bank']);
    await buttons(line())['Repair it with the AI'].click();
    assert.deepEqual(api.sent.slice(-2), [['tab', { url: 'https://example.example-bank/', active: true }], ['tab', { url: 'chrome-extension://ext/runner/build.html?tab=41&repair=example.example-bank', active: true }]]);
    const check = async () => {
      const pressed = buttons(line())['Check for an updated site script'].click();
      assert.deepEqual(said(line()).slice(1), ['Checking for an updated site script…'], 'said while it checks');
      assert.equal(names(line()).includes('Check for an updated site script'), false, 'not pressed twice');
      await pressed;
      return said(line()).slice(1);
    };
    assert.deepEqual(await check(), ['No newer version yet. Until there is one, export this site by hand.']);
    assert.deepEqual(await check(), ['A newer version waits for your approval: review what it may reach first.']);
    await buttons(line())['Review the update'].click();
    assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/catalogue.html?repository=repo-1&review=example.example-bank' }]);
    assert.deepEqual(await check(), ['no such site script']);
    assert.deepEqual(await check(), ["Example Bank's site script is now version 1.1.0: export it again."]);
    assert.deepEqual(names(line()), ['Repair it with the AI', 'Details of Example Bank', 'Export Example Bank again']);
  }
  // No answer from the background, a source no longer listed: what changed, and its Details only.
  {
    const { byId, doc } = dom();
    const p = page.createPage(doc, fakeApi({ connected: true }), fakeEnv());
    await p.show();
    await p.renderState(ended({ ...changed, key: 'bundled:example.example-gone', name: 'Gone' }));
    await settle();
    const [line] = progressOf(byId).items;
    assert.deepEqual(said(line), ["Gone's site changed, so its site script can't read it: exporting it again fails the same way until the site script is updated."]);
    assert.deepEqual(names(line), ['Details of Gone']);
  }
});

test("a run the extension stopped (the operator's report of 2026-12-19): what happened in plain words, in sight, with Report it; the blocked hosts below, as usual", async () => {
  const stopped = {
    key: 'bundled:example.example-bank', name: 'Example Bank', status: 'failed', reason: null, read: false, files: 0, sent_line: null, send_error: null, send_code: null,
    stopped: 'secret_in_output', field: 'transactions[3].description',
    detail: [I18n.coded('run_stopped_secret', { name: 'Example Bank' }), I18n.coded('run_stopped_where', { field: 'transactions[3].description' })],
    notice: I18n.coded('run_blocked_as_usual', { hosts: 'tracker.example' }),
  };
  const ended = (r) => ({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [r] });
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) await tick();
  };
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'));
  api.answers['export-site-changed'] = () => ({ origin: 'bundled', version: '1.0.0', report: 'https://github.com/o/r/issues/new', repository: null, repair: false });
  const asked = [];
  let address = 'https://github.com/o/r/issues/new?title=Stopped';
  api.answers['export-stopped-report'] = (m) => {
    asked.push([m.id, m.code, m.field]);
    return address;
  };
  const p = page.createPage(doc, api, fakeEnv());
  await p.show();
  await p.renderState(ended(stopped));
  await settle();
  const [line] = progressOf(byId).items;
  const inSight = line.children.filter((c) => /be-error/.test(c.className || '')).map((c) => c.textContent);
  assert.deepEqual(inSight, ["Example Bank's site script tried to send Il Conto something that looked like your sign-in token, so the extension stopped the run and sent nothing. This is the site script's bug, not yours: report it. Where: transactions[3].description."]);
  assert.ok(Object.keys(buttons(line)).includes('Report it'));
  assert.equal(buttons(line)['Report it'].attrs['aria-label'], "Report to Example Bank's maintainers that the extension stopped its site script");
  // The blocked hosts on a line of their own, below, under Details: they didn't stop it.
  assert.ok(line.textContent.indexOf('Blocked as usual: tracker.example.') > line.textContent.indexOf('Where: transactions[3].description.'));
  await buttons(line)['Report it'].click();
  assert.deepEqual(asked, [['example.example-bank', 'secret_in_output', 'transactions[3].description']]);
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'https://github.com/o/r/issues/new?title=Stopped' }]);
  // Nowhere to report to (the background found none when pressed): nothing opens.
  address = null;
  const tabs = api.sent.filter((m) => m[0] === 'tab').length;
  await buttons(progressOf(byId).items[0])['Report it'].click();
  assert.equal(api.sent.filter((m) => m[0] === 'tab').length, tabs);
  // Without a field (another code), its line asks with none; an adapter without a report address: no Report it.
  const other = dom();
  const quiet = fakeApi({ connected: true });
  quiet.answers['export-site-changed'] = () => ({ origin: 'local', version: '1.0.0', report: null, repository: null, repair: false });
  const q = page.createPage(other.doc, quiet, fakeEnv());
  await q.show();
  await q.renderState(ended({ ...stopped, stopped: 'host_not_declared', field: null, detail: [I18n.coded('run_stopped_host', { name: 'Example Bank' })] }));
  await settle();
  assert.equal(Object.keys(buttons(progressOf(other.byId).items[0])).includes('Report it'), false);
  const third = dom();
  const p3 = page.createPage(third.doc, api, fakeEnv());
  await p3.show();
  address = 'https://x.example/';
  await p3.renderState(ended({ ...stopped, stopped: 'host_not_declared', field: null }));
  await settle();
  await buttons(progressOf(third.byId).items[0])['Report it'].click();
  assert.deepEqual(asked.at(-1), ['example.example-bank', 'host_not_declared', null]);
});

test("the background's coded lines (a run's detail, what Il Conto did, why it wasn't sent, the notice) are worded in the page's language", async () => {
  const coded = {
    key: 'bundled:example.example-store', name: 'Example Store', status: 'failed', reason: 'import_failed', read: true, files: 0, send_code: 'signed_out',
    detail: [I18n.coded('run_needs_update'), I18n.coded('run_adapter_said', { text: 'odd' })],
    sent_line: I18n.coded('run_sent', { parts: I18n.list([I18n.coded('run_sent_balances', { n: 2 })], 'run_list_semicolon') }),
    send_error: I18n.coded('error_server_signed_out'),
    notice: I18n.list([I18n.coded('run_notice_tried', { hosts: 'evil.example' })]),
  };
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const p = page.createPage(doc, fakeApi({ connected: true }), { ...fakeEnv(), language: () => lang });
    await p.show();
    await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [coded] });
    const line = progressOf(byId).items[0].textContent;
    for (const value of [coded.detail, coded.sent_line, coded.notice]) assert.ok(line.includes(I18n.word(lang, value)), `${lang}: ${line}`);
    assert.ok(line.includes(I18n.say(lang, 'sources_not_sent', { why: coded.send_error })), line);
  }
  assert.match(I18n.word('fr', coded.detail), /^Le script de site doit être mis à jour\. Son script de site a dit : odd\.$/);
});

test('receipts waiting in the Inbox: a way to the Inbox on the Il Conto they went to, only when some wait', async () => {
  const sentWith = (held) => ({
    key: 'bundled:example.example-store', name: 'Example Store', status: 'complete', reason: null, detail: null, read: true, files: 0, send_error: null, send_code: null, notice: null,
    sent: { records: null, balances: 0, grants: null, receipts: { added: 1, updated: 0, unchanged: 0, edited_here: 0, not_yours: 0, held, refused: 1 } },
    sent_line: I18n.coded('run_sent', { parts: I18n.coded('run_sent_receipts', { added: 1, updated: 0, unchanged: 0 }) }),
  });
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    const p = page.createPage(doc, api, { ...fakeEnv(), language: () => lang });
    await p.show();
    await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [sentWith(2)] });
    const open = buttons(progressOf(byId).items[0])[I18n.say(lang, 'sources_open_inbox')];
    assert.equal(open.attrs.lang, lang);
    await open.click();
    assert.deepEqual(api.sent.at(-1), ['tab', { url: 'https://money.example/inbox' }]);
  }
  // None waiting, or a result with nothing sent: no way there.
  for (const result of [sentWith(0), { ...sentWith(0), sent: null }, { ...sentWith(0), sent: { records: null, receipts: null } }]) {
    const { byId, doc } = dom();
    const p = page.createPage(doc, fakeApi({ connected: true }), fakeEnv());
    await p.show();
    await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [result] });
    assert.equal(buttons(progressOf(byId).items[0])['Open your Inbox'], undefined);
  }
  // No Il Conto connected any more: no address to go to.
  const { byId, doc } = dom();
  const p = page.createPage(doc, fakeApi(), fakeEnv());
  await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [sentWith(2)] });
  assert.equal(buttons(progressOf(byId).items[0])['Open your Inbox'], undefined);
});

test("a finished run's line: \"Review in Il Conto\", where that Il Conto shows it (its review path, Il Conto's ADR-1391)", async () => {
  const finished = (status, url) => ({
    key: 'bundled:example.example-bank', name: 'Example Bank', status, reason: null, detail: null, read: true, files: 0, send_error: null, send_code: null, notice: null,
    sent: null, sent_line: null, review_url: url,
  });
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    const p = page.createPage(doc, api, { ...fakeEnv(), language: () => lang });
    await p.show();
    await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [finished('failed', 'https://other.example/imports?run=sr-1')] });
    const review = buttons(progressOf(byId).items[0])[I18n.say(lang, 'sources_review_in_ilconto')];
    assert.equal(review.attrs.lang, lang);
    assert.equal(review.attrs['aria-label'], I18n.say(lang, 'sources_review_in_ilconto_label', { name: 'Example Bank' }));
    // The Il Conto the run went to, even once another is connected.
    await review.click();
    assert.deepEqual(api.sent.at(-1), ['tab', { url: 'https://other.example/imports?run=sr-1' }]);
  }
  // Still running or waiting for a sign-in, or nowhere to go: none.
  for (const result of [finished('running', 'https://money.example/import?run=r'), finished('waiting', 'https://money.example/import?run=r'), finished('complete', null), { ...finished('complete', null), review_url: undefined }]) {
    const { byId, doc } = dom();
    const p = page.createPage(doc, fakeApi({ connected: true }), fakeEnv());
    await p.show();
    await p.renderState({ running: result.status === 'running', started_at: 's', destinations: { ilconto: true, files: false }, results: [result] });
    assert.equal(buttons(progressOf(byId).items[0])['Review in Il Conto'], undefined, result.status);
  }
});

/** Source row `item`'s "Select" box (ADR-1350). */
function pickOf(item) {
  let found = null;
  const walk = (node) => {
    if (node.tag === 'input' && node.type === 'checkbox') found = found || node;
    for (const kid of node.children || []) walk(kid);
  };
  walk(item);
  return found;
}

test('"Add sources" (Il Conto\'s ADR-1352): an account in Il Conto ticks its row, saying so, and its first export starts after the last day Il Conto has, unless Change the start says otherwise', async () => {
  for (const lang of ['en', 'it']) {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    api.answers['export-choices'] = (m) => [
      { kind: 'bundled', id: 'example.example-bank', name: 'Example Bank', url: 'https://bank.example/', ...(m.suggest ? { why: 'account', from: '2026-12-01' } : {}) },
      { kind: 'bundled', id: 'example.example-broker', name: 'Example Broker', url: 'https://broker.example/', ...(m.suggest ? { why: 'account', from: null } : {}) },
    ].filter((c) => !api.sources.some((x) => x.key === `${c.kind}:${c.id}`));
    const p = page.createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    const bank = choiceOf(byId, 'bundled:example.example-bank');
    const broker = choiceOf(byId, 'bundled:example.example-broker');
    assert.deepEqual([bank.box.checked, bank.why.textContent, broker.why.textContent], [true, I18n.say(lang, 'sources_add_why_account'), I18n.say(lang, 'sources_add_why_account')]);
    // The bank's first day said under its start page; the broker's (everything) not.
    assert.deepEqual([bank.page.children.length, bank.page.children[2].textContent, bank.page.children[2].attrs.lang], [3, I18n.say(lang, 'sources_add_starts', { day: '2026-12-01' }), lang]);
    assert.equal(broker.page.children.length, 2);
    // Added: the bank from that day, the broker from its start.
    tickChoice(broker, false);
    await byId['be-src-add'].click();
    assert.deepEqual(api.sent.filter((m) => m.action === 'export-source-add').at(-1), { action: 'export-source-add', adapter: { kind: 'bundled', id: 'example.example-bank' }, url: 'https://bank.example/', from: '2026-12-01' });
    tickChoice(choiceOf(byId, 'bundled:example.example-broker'), true);
    await byId['be-src-add'].click();
    assert.equal(api.sent.filter((m) => m.action === 'export-source-add').at(-1).from, '');
  }
  // A day under Change the start wins.
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.answers['export-choices'] = (m) => [{ kind: 'bundled', id: 'example.example-bank', name: 'Example Bank', url: 'https://bank.example/', ...(m.suggest ? { why: 'account', from: '2026-12-01' } : {}) }];
  const p = page.createPage(doc, api, fakeEnv());
  await p.show();
  byId['be-src-from'].value = '2026-01-01';
  await byId['be-src-add'].click();
  assert.equal(api.sent.filter((m) => m.action === 'export-source-add').at(-1).from, '2026-01-01');
});

test('"Add sources" (Il Conto\'s ADR-1353): yours first, ticked, with the last day; Stop suggesting this says so with an Undo, Il Conto\'s way back; Suggest again from the stopped', async () => {
  for (const lang of ['en', 'fr']) {
    const { byId, doc, focused } = dom();
    const api = fakeApi({ connected: true });
    const stopped = new Set(['example.example-broker']);
    api.answers['export-choices'] = (m) => [
      { kind: 'bundled', id: 'example.example-bank', name: 'Example Bank', url: 'https://bank.example/', countries: ['CA'], ...(m.suggest ? (stopped.has('example.example-bank') ? { why: null, from: null, stopped: true } : { why: 'yours', last_used: '2026-12-01', from: null }) : {}) },
      { kind: 'bundled', id: 'example.example-broker', name: 'Example Broker', url: 'https://broker.example/', countries: ['CA'], ...(m.suggest ? (stopped.has('example.example-broker') ? { why: null, from: null, stopped: true } : { why: 'yours', last_used: '2026-11-01', from: null }) : {}) },
    ];
    api.answers['export-adapter-stop'] = (m) => { stopped.add(m.id); return { adapter_id: m.id }; };
    api.answers['export-adapter-again'] = (m) => { stopped.delete(m.id); return null; };
    const p = page.createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    const bank = choiceOf(byId, 'bundled:example.example-bank');
    assert.deepEqual([bank.box.checked, bank.why.textContent], [true, I18n.say(lang, 'sources_add_why_yours', { day: '2026-12-01' })]);
    assert.equal(byId['be-src-add'].textContent, I18n.plural(lang, 'sources_add_n', 1));
    const stop = buttons(bank.item)[I18n.say(lang, 'sources_add_stop')];
    await stop.click();
    assert.deepEqual(api.sent.filter((m) => m.action === 'export-adapter-stop'), [{ action: 'export-adapter-stop', id: 'example.example-bank' }]);
    // Said, with an Undo focused; no longer ticked, listed with the stopped.
    const undoWords = I18n.say(lang, 'sources_add_stop_undo', { name: 'Example Bank' });
    assert.equal(byId['be-src-status'].textContent, `${I18n.say(lang, 'sources_add_stopped_done', { name: 'Example Bank' })}  ${undoWords}`);
    const undo = buttons(byId['be-src-status'])[undoWords];
    assert.deepEqual([focused.at, undo.attrs.lang], [undo, lang]);
    assert.equal(choiceOf(byId, 'bundled:example.example-bank').box.checked, false);
    assert.equal(byId['be-src-add'].disabled, true);
    // Undo: Il Conto's way back, the bank yours again, ticked; nothing said.
    await undo.click();
    assert.deepEqual(api.sent.filter((m) => m.action === 'export-adapter-again'), [{ action: 'export-adapter-again', id: 'example.example-bank' }]);
    assert.equal(byId['be-src-status'].children.length, 0);
    assert.equal(choiceOf(byId, 'bundled:example.example-bank').box.checked, true);
    // "Suggest again" from "Stopped suggesting (1)": said.
    const again = buttons(byId['be-add-list'])[I18n.say(lang, 'sources_add_again')];
    await again.click();
    assert.equal(byId['be-src-status'].textContent, I18n.say(lang, 'sources_add_again_done', { name: 'Example Broker' }));
    assert.equal(byId['be-src-add'].textContent, I18n.plural(lang, 'sources_add_n', 2));
    // Refused (an export going on): said, nothing changed.
    api.answers['export-adapter-stop'] = () => { throw Object.assign(new Error('busy'), { code: 'busy' }); };
    await buttons(choiceOf(byId, 'bundled:example.example-bank').item)[I18n.say(lang, 'sources_add_stop')].click();
    assert.equal(choiceOf(byId, 'bundled:example.example-bank').box.checked, true);
  }
});

test('"Add sources" (ADR-1350): those suggested first and ticked, saying why; Add N sources on their pages, the first day under Change the start; asked again with the window once opened', async () => {
  for (const lang of ['en', 'fr']) {
    const { byId, doc, focused } = dom();
    const api = fakeApi({ connected: true });
    api.windows = { getCurrent: async () => ({ id: 7 }) };
    api.answers['export-choices'] = (m) => [
      // Those added since aren't offered.
      { kind: 'bundled', id: 'example.example-bank', name: 'Example Bank', url: 'https://bank.example/', ...(m.suggest ? { why: null } : {}) },
      { kind: 'bundled', id: 'example.example-broker', name: 'Example Broker', url: m.suggest ? 'https://broker.example/portfolio' : 'https://broker.example/', ...(m.suggest ? { why: 'open' } : {}) },
      { kind: 'bundled', id: 'example.example-store', name: 'Example Store', url: 'https://www.store.example/', ...(m.suggest ? { why: 'receipts' } : {}) },
      { kind: 'community', id: 'local.my-bank', name: 'My Bank (local)', url: 'https://bank.example/', ...(m.suggest ? { why: 'ran' } : {}) },
    ].filter((c) => !api.sources.some((x) => x.key === `${c.kind}:${c.id}`));
    api.sources.push(listedSource('example.other'));
    const p = page.createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    // A source already: folded, and Il Conto not asked why.
    assert.equal(byId['be-add'].open, false);
    assert.ok(api.sent.filter((m) => m.action === 'export-choices').every((m) => m.suggest === undefined));
    assert.equal(byId['be-src-add'].textContent, I18n.plural(lang, 'sources_add_n', 0));
    // Opened: asked with this window, those suggested first, ticked, each saying why.
    byId['be-add'].open = true;
    await Promise.all(byId['be-add'].listeners.toggle.map((fn) => fn()));
    assert.deepEqual(api.sent.filter((m) => m.action === 'export-choices').at(-1), { action: 'export-choices', suggest: true, windowId: 7 });
    assert.deepEqual(itemsOf(byId).map((c) => c.attrs['data-key']), ['bundled:example.example-broker', 'bundled:example.example-store', 'community:local.my-bank', 'bundled:example.example-bank']);
    const rows = Object.fromEntries(['bundled:example.example-broker', 'bundled:example.example-store', 'community:local.my-bank', 'bundled:example.example-bank'].map((k) => [k, choiceOf(byId, k)]));
    assert.deepEqual(Object.values(rows).map((r) => [r.box.checked, r.page.hidden, r.why && r.why.textContent]), [
      [true, false, I18n.say(lang, 'sources_add_why_open')],
      [true, false, I18n.say(lang, 'sources_add_why_receipts')],
      [true, false, I18n.say(lang, 'sources_add_why_ran')],
      [false, true, null],
    ]);
    const broker = rows['bundled:example.example-broker'];
    // Its box named by its label, why it is ticked its description; its start page's field labelled with its name.
    assert.deepEqual([broker.name.attrs.for, broker.box.id, broker.box.attrs['aria-describedby'], broker.why.id], ['be-add-0', 'be-add-0', 'be-add-0-why', 'be-add-0-why']);
    assert.deepEqual([broker.page.children[0].textContent, broker.page.children[0].attrs.for, broker.url.id, broker.url.value], [I18n.say(lang, 'sources_add_page_of', { name: 'Example Broker' }), 'be-add-0-url', 'be-add-0-url', 'https://broker.example/portfolio']);
    assert.deepEqual([byId['be-src-add'].textContent, byId['be-src-add'].disabled, byId['be-src-add'].attrs.lang], [I18n.plural(lang, 'sources_add_n', 3), false, lang]);
    // The person unticks the local one: two.
    tickChoice(rows['community:local.my-bank'], false);
    assert.equal(rows['community:local.my-bank'].page.hidden, true);
    assert.equal(byId['be-src-add'].textContent, I18n.plural(lang, 'sources_add_n', 2));
    // Change the start: the first day's field, shown and focused, then folded again.
    await byId['be-add-start'].click();
    assert.deepEqual([byId['be-add-from-box'].hidden, byId['be-add-start'].attrs['aria-expanded'], focused.at], [false, 'true', byId['be-src-from']]);
    await byId['be-add-start'].click();
    assert.deepEqual([byId['be-add-from-box'].hidden, byId['be-add-start'].attrs['aria-expanded']], [true, 'false']);
    // Add 2 sources: each on its page; said once in.
    await byId['be-src-add'].click();
    assert.deepEqual(api.sent.filter((m) => m.action === 'export-source-add'), [
      { action: 'export-source-add', adapter: { kind: 'bundled', id: 'example.example-broker' }, url: 'https://broker.example/portfolio', from: '' },
      { action: 'export-source-add', adapter: { kind: 'bundled', id: 'example.example-store' }, url: 'https://www.store.example/', from: '' },
    ]);
    assert.equal(byId['be-src-status'].textContent, I18n.plural(lang, 'sources_added_n', 2));
    assert.equal(byId['be-src-list'].children.length, 3);
    // One refused: those before it stay added, the refusal said.
    api.answers['export-source-add'] = ((add) => (m) => {
      if (m.adapter.id === 'example.example-bank') throw new Error('the page must be on bank.example');
      return add(m);
    })(api.answers['export-source-add']);
    const left = () => Object.fromEntries(itemsOf(byId).map((c) => [c.attrs['data-key'], choiceOf(byId, c.attrs['data-key'])]));
    assert.deepEqual(Object.keys(left()), ['community:local.my-bank', 'bundled:example.example-bank']);
    assert.equal(left()['community:local.my-bank'].box.checked, false, 'as the person left it');
    tickChoice(left()['community:local.my-bank'], true);
    tickChoice(left()['bundled:example.example-bank'], true);
    await byId['be-src-add'].click();
    assert.equal(byId['be-ex-status'].textContent, 'the page must be on bank.example');
    assert.equal(api.sources.at(-1).key, 'community:local.my-bank');
    assert.equal(byId['be-src-status'].textContent, I18n.plural(lang, 'sources_added_n', 1));
    // The first refused: nothing added, nothing said, the day kept.
    byId['be-src-status'].replaceChildren();
    const adds = api.sent.filter((m) => m.action === 'export-source-add').length;
    byId['be-src-from'].value = '2026-10-01';
    await byId['be-src-add'].click();
    assert.equal(api.sent.filter((m) => m.action === 'export-source-add').length, adds + 1);
    assert.deepEqual([byId['be-src-status'].children.length, byId['be-src-from'].value], [0, '2026-10-01']);
    // Folded: asked again without the window.
    byId['be-add'].open = false;
    await Promise.all(byId['be-add'].listeners.toggle.map((fn) => fn()));
    await p.loadChoices();
    assert.deepEqual(api.sent.filter((m) => m.action === 'export-choices').at(-1), { action: 'export-choices' });
  }
  // Where the browser has no windows: none said.
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  const p = page.createPage(doc, api, fakeEnv());
  await p.show();
  assert.equal(byId['be-add'].open, true);
  assert.deepEqual(api.sent.filter((m) => m.action === 'export-choices').at(-1), { action: 'export-choices', suggest: true, windowId: undefined });
});

test('Remove N sources (ADR-1350): ticked in the list, removed at once in its order, said with one Undo that puts them back in their places', async () => {
  for (const lang of ['en', 'fr']) {
    const { byId, doc, focused } = dom();
    const api = fakeApi({ connected: true });
    const restored = [];
    api.answers['export-source-restore'] = (m) => {
      restored.push(m.key);
      api.sources.push(listedSource(m.key.slice('bundled:'.length)));
      return api.sources.at(-1);
    };
    for (const id of ['a.one', 'b.two', 'c.three']) api.sources.push(listedSource(id));
    const p = page.createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    assert.equal(byId['be-src-bulk'].hidden, true);
    const [one, two, three] = byId['be-src-list'].children.map(pickOf);
    assert.equal(one.attrs['aria-label'], I18n.say(lang, 'sources_pick_label', { name: 'a.one' }));
    for (const box of [three, one]) {
      box.checked = true;
      for (const fn of box.listeners.change) fn();
    }
    assert.deepEqual([byId['be-src-bulk'].hidden, byId['be-src-remove-picked'].textContent], [false, I18n.plural(lang, 'sources_remove_n', 2)]);
    // Unticked again, then ticked: still two.
    one.checked = false;
    for (const fn of one.listeners.change) fn();
    assert.equal(byId['be-src-remove-picked'].textContent, I18n.plural(lang, 'sources_remove_n', 1));
    one.checked = true;
    for (const fn of one.listeners.change) fn();
    assert.equal(two.checked, false);
    await byId['be-src-remove-picked'].click();
    assert.deepEqual(api.sent.filter((m) => m.action === 'export-source-remove').map((m) => m.key), ['bundled:a.one', 'bundled:c.three']);
    assert.deepEqual(api.sources.map((s) => s.key), ['bundled:b.two']);
    assert.equal(byId['be-src-bulk'].hidden, true, 'nothing ticked now');
    const undoWords = I18n.plural(lang, 'sources_undo_n', 2);
    assert.equal(byId['be-src-status'].textContent, `${I18n.plural(lang, 'sources_removed_n', 2)}  ${undoWords}`);
    const undo = buttons(byId['be-src-status'])[undoWords];
    assert.equal(focused.at, undo);
    await undo.click();
    // The last removed back first, so each takes its own place.
    assert.deepEqual(restored, ['bundled:c.three', 'bundled:a.one']);
    assert.equal(byId['be-src-status'].children.length, 0);
    // A ticked source removed by its own Remove leaves the count.
    const box = pickOf(byId['be-src-list'].children[0]);
    box.checked = true;
    for (const fn of box.listeners.change) fn();
    await removeOf(byId['be-src-list'], 'b.two').click();
    assert.equal(byId['be-src-bulk'].hidden, true);
    // Ticked, then gone from the list another way: no longer counted.
    const next = pickOf(byId['be-src-list'].children[0]);
    next.checked = true;
    for (const fn of next.listeners.change) fn();
    api.sources.splice(0, 1);
    await p.loadSources();
    assert.equal(byId['be-src-bulk'].hidden, true);
  }
});

test('Remove says so with an Undo that puts the source back as it was; Export all with no source says where sources come from', async () => {
  for (const lang of ['en', 'fr']) {
    const { byId, doc, focused } = dom();
    const api = fakeApi({ connected: true });
    let restored = null;
    api.answers['export-source-restore'] = (m) => {
      restored = m.key;
      api.sources.push(listedSource('example.example-bank'));
      return api.sources.at(-1);
    };
    api.sources.push(listedSource('example.example-bank'));
    const p = page.createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    const name = api.sources[0].name;
    await removeOf(byId['be-src-list'], name).click();
    assert.deepEqual(byId['be-src-list'].children, []);
    const words = wordsOf(lang);
    assert.equal(byId['be-src-status'].textContent, `${words.removed(name)}  ${words.undo(name)}`);
    const undo = buttons(byId['be-src-status'])[words.undo(name)];
    assert.equal(focused.at, undo, 'the focus on Undo');
    assert.equal(undo.attrs.lang, lang);
    await undo.click();
    assert.equal(restored, 'bundled:example.example-bank');
    assert.equal(byId['be-src-list'].children.length, 1);
    assert.equal(byId['be-src-status'].children.length, 0);
  }
  // Nothing listed: Export all says where sources come from; a source's own Run never does.
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    api.answers['export-state'] = () => ({ running: false, destinations: null, results: [] });
    const p = page.createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    await byId['be-export-all'].click();
    assert.deepEqual([byId['be-ex-state'].textContent, byId['be-ex-state'].attrs.lang], [I18n.say(lang, 'sources_no_sources'), lang]);
    await p.exportThese(['bundled:example.example-bank']);
    assert.deepEqual([byId['be-ex-state'].textContent, byId['be-ex-state'].attrs.lang], ['', lang]);
  }
});

test('the list is drawn again only when it changed: a button keeps its node (and focus), a typed page its text', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'));
  const p = page.createPage(doc, api, fakeEnv());
  await p.show();
  const [item] = byId['be-src-list'].children;
  const [row] = itemsOf(byId);
  typeIn(choiceOf(byId, 'bundled:example.example-bank').url, 'https://bank.example/typed');
  await p.loadSources();
  assert.equal(byId['be-src-list'].children[0], item, 'the same row');
  assert.equal(itemsOf(byId)[0], row, 'the same choice');
  assert.equal(choiceOf(byId, 'bundled:example.example-bank').url.value, 'https://bank.example/typed');
  api.sources[0].url = 'https://bank.example/other';
  await p.loadSources();
  assert.notEqual(byId['be-src-list'].children[0], item, 'changed: drawn again');
  // The choices changed: drawn again, what the person typed kept.
  api.answers['export-choices'] = () => [{ kind: 'bundled', id: 'example.example-bank', name: 'Example Bank', url: 'https://bank.example/', why: null }];
  await p.loadSources();
  assert.notEqual(itemsOf(byId)[0], row);
  assert.equal(choiceOf(byId, 'bundled:example.example-bank').url.value, 'https://bank.example/typed');
});

test('in the order of use (Design D): Your Il Conto shown until connected, then folded into one line with Disconnect; a row\'s Run menu says To Il Conto is off, and why, until then', async () => {
  for (const lang of ['en', 'fr']) {
    const { byId, doc, focused } = dom();
    const api = fakeApi();
    api.sources.push(listedSource('example.example-bank'));
    const p = page.createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    assert.deepEqual([byId['be-ic'].hidden, byId['be-ic-foot'].hidden, byId['be-ic-foot-text'].textContent], [false, true, '']);
    assert.equal(byId['be-ic-state'].textContent, I18n.say(lang, 'sources_not_connected'));
    const row = () => byId['be-src-list'].children[0];
    const menuOf = () => row().children.find((c) => c.className === 'be-run-menu');
    const choices = () => buttons(menuOf());
    const toIlconto = pages.say(lang, 'outputsChoice.ilconto');
    const toFiles = pages.say(lang, 'outputsChoice.files');
    assert.equal(choices()[toIlconto].disabled, true);
    const why = menuOf().children[2];
    assert.deepEqual([why.textContent, why.attrs.id, choices()[toIlconto].attrs['aria-describedby'], why.attrs.lang], [I18n.say(lang, 'sources_connect_first'), `${menuOf().attrs.id}-off`, `${menuOf().attrs.id}-off`, lang]);
    // Opened, the focus on the first choice that can be pressed: Save files.
    const actions = row().children.find((c) => c.className === 'be-source-actions');
    await actions.children.find((c) => c.className.includes('be-source-run')).click();
    assert.equal(focused.at, choices()[toFiles]);
    // Connected: the section folds into the foot's line, and the row's menu is drawn again with To Il Conto on.
    const drawn = row();
    api.serverState = { connected: true, url: 'https://money.example', pending: null };
    await p.loadServer();
    assert.deepEqual([byId['be-ic'].hidden, byId['be-ic-foot'].hidden, byId['be-ic-foot-text'].textContent, byId['be-ic-foot-text'].attrs.lang], [true, false, I18n.say(lang, 'sources_connected_short', { url: 'https://money.example' }), lang]);
    assert.notEqual(row(), drawn, 'the row drawn again');
    assert.equal(choices()[toIlconto].disabled, false);
    assert.equal(menuOf().children.length, 2, 'no reason said');
    // Its last exports, in the page's words.
    assert.equal(page.lastText({ ilconto: '2026-11-24T10:00:00Z', files: '2026-11-25T10:00:00Z' }, I18n.words(lang)), I18n.say(lang, 'sources_last_both', { ilconto: '2026-11-24', files: '2026-11-25' }));
    assert.equal(page.lastText({ ilconto: null, files: '2026-11-25T10:00:00Z' }), 'Last saved as files 2026-11-25');
    assert.equal(page.lastText({ ilconto: '2026-11-24T10:00:00Z', files: null }), 'Last sent to Il Conto 2026-11-24');
    // Nothing redrawn when nothing changed.
    const again = row();
    await p.loadServer();
    assert.equal(row(), again);
  }
});

test('the page asks for the browser\'s permission first: refused, said in its words; a background that says nothing, in its words', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ granted: false });
  const p = page.createPage(doc, api, { ...fakeEnv(), language: () => 'fr' });
  await p.show();
  byId['be-ic-url'].value = 'https://money.example';
  await byId['be-ic-go'].click();
  assert.equal(byId['be-ex-status'].textContent, I18n.say('fr', 'sources_permission', { origin: 'https://money.example' }));
  api.runtime.sendMessage = async () => undefined;
  await assert.rejects(p.loadServer(), (e) => e.code === 'no_answer' && e.word === 'sources_no_answer');
});

test('getting started (the usability review of 2026-12-11): connect, add, update, each ticked once done, the card gone once all are; one primary, the next step\'s', async () => {
  const { byId, doc } = dom();
  for (const id of ['be-setup', 'be-setup-connect', 'be-setup-add', 'be-setup-update']) byId[id] = doc.createElement('li');
  doc.getElementById = (id) => byId[id];
  for (const step of ['connect', 'add', 'update']) {
    const go = doc.createElement('button');
    go.textContent = { connect: 'Connect to your Il Conto', add: 'Add sources', update: 'Export all' }[step];
    byId[`be-setup-${step}`].appendChild(go);
  }
  const api = fakeApi();
  const p = page.createPage(doc, api, fakeEnv());
  const seen = [];
  p.onSteps((now) => seen.push(now));
  await p.show();
  const primary = () => ['be-ic-go', 'be-src-add', 'be-export-all'].filter((id) => byId[id].className === 'be-action-btn primary');
  const ticked = () => ['connect', 'add', 'update'].filter((step) => byId[`be-setup-${step}`].className === 'be-setup-step be-done');
  assert.deepEqual([byId['be-setup'].hidden, ticked(), primary()], [false, [], ['be-ic-go']]);
  assert.equal(byId['be-setup-connect'].children[0].attrs['aria-label'], 'Connect to your Il Conto');
  assert.deepEqual(seen.at(-1), { connect: false, add: false, update: false, sources: 0 });
  // Connected: Add next.
  api.serverState = { connected: true, url: 'https://money.example', pending: null };
  await p.loadServer();
  assert.deepEqual([ticked(), primary(), byId['be-setup-connect'].children[0].attrs['aria-label']], [['connect'], ['be-src-add'], 'Connect to your Il Conto (done)']);
  // A source: Export all, the page's one primary from then on, connected or not.
  api.sources.push(listedSource('example.example-bank'));
  await p.loadSources();
  assert.deepEqual([ticked(), primary(), byId['be-setup'].hidden], [['connect', 'add'], ['be-export-all'], false]);
  // Updated once: every step done, the card gone.
  api.sources[0] = { ...api.sources[0], last: { ilconto: null, files: '2026-12-11T10:00:00Z' } };
  await p.loadSources();
  assert.deepEqual([ticked(), byId['be-setup'].hidden, p.steps()], [['connect', 'add', 'update'], true, { connect: true, add: true, update: true, sources: 1 }]);
  api.serverState = { connected: false, url: null, pending: null };
  await p.loadServer();
  assert.deepEqual([primary(), byId['be-setup'].hidden], [['be-export-all'], false]);
  // The sources page has no card: it still ranks its buttons.
  const bare = dom();
  const other = page.createPage(bare.doc, fakeApi(), fakeEnv());
  await other.show();
  assert.equal(bare.byId['be-ic-go'].className, 'be-action-btn primary');
  assert.deepEqual(other.renderSteps(), { connect: false, add: false, update: false, sources: 0 });
});

test("Export all's choice of where it sends: one for the panel and the sources page, kept as chosen, To Il Conto only while connected (the usability review of 2026-12-11)", async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  let kept = { ilconto: true, files: false };
  const changed = [];
  const p = page.createPage(doc, api, { ...fakeEnv(), outputs: { get: () => kept, set: (o) => { kept = o; }, onChange: (fn) => changed.push(fn) } });
  await p.loadServer();
  assert.deepEqual([byId['be-to-ilconto'].checked, byId['be-to-files'].checked], [true, false], 'as last chosen');
  // Chosen here: kept for the other page.
  byId['be-to-files'].checked = true;
  for (const fn of byId['be-to-files'].listeners.change) fn();
  assert.deepEqual(kept, { ilconto: true, files: true });
  // Chosen on the other page: shown here at once.
  kept = { ilconto: false, files: true };
  changed[0]();
  assert.deepEqual([byId['be-to-ilconto'].checked, byId['be-to-files'].checked], [false, true]);
  // Not connected: To Il Conto off, whatever was kept.
  api.serverState = { connected: false, url: null, pending: null };
  kept = { ilconto: true, files: false };
  await p.loadServer();
  assert.deepEqual([byId['be-to-ilconto'].checked, byId['be-to-files'].checked], [false, false]);
  // Nothing kept yet: Save files, as before.
  const fresh = dom();
  const q = page.createPage(fresh.doc, fakeApi({ connected: true }), fakeEnv());
  await q.loadServer();
  assert.deepEqual([fresh.byId['be-to-ilconto'].checked, fresh.byId['be-to-files'].checked], [false, true]);
});

test('the pinned bar of the source running (the retest of 2026-12-19): what it reads now and from which day, the rows read so far, how long it has been running, Go to its tab; that it waits for the person, or that nothing new came; said once, nothing redrawn', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'), listedSource('example.example-broker'));
  api.answers['export-front'] = (m) => { api.sent.push(['front', m.key]); return null; };
  let clock = Date.parse('2026-11-24T10:01:05Z');
  const env = { ...fakeEnv(), now: () => clock };
  const p = page.createPage(doc, api, env);
  await p.show();
  // How often the status region's words and the lines under it are set.
  const sets = new Map();
  const counted = (node, name) => {
    let text = node.textContent;
    Object.defineProperty(node, 'textContent', { get: () => text, set: (v) => { text = String(v); sets.set(name, (sets.get(name) || 0) + 1); } });
  };
  counted(byId['be-pinned-text'], 'text');
  const reading = (over = {}) => ({ step: { message: 'Account 3 of 7', done: 2, total: 7, needs_you: null }, since: '2026-11-17', rows: 4, news_at: '2026-11-24T10:01:00.000Z', ...over });
  const broker = (over = {}) => ({ ...RESULTS[1], status: 'running', read: false, files: 0, sent_line: null, notice: null, tab_id: 55, started_at: '2026-11-24T10:00:00.000Z', reading: reading(), ...over });
  const bank = { ...RESULTS[0], status: 'complete', reason: null };
  const going = (r) => ({ running: true, started_at: 's', destinations: { ilconto: true, files: false }, results: [bank, r] });
  const now = () => byId['be-pinned-now'];
  const lines = () => now().children.map((c) => c.textContent);

  await p.renderState(going(broker()));
  assert.equal(byId['be-pinned-text'].textContent, 'Exporting 2 of 2: Example Broker');
  assert.equal(now().hidden, false);
  assert.deepEqual(lines(), ['Now: Account 3 of 7 (since 2026-11-17)', '4 rows read so far · running for 1 min 5 s', 'Go to its tab']);
  assert.deepEqual(now().children.slice(0, 2).map((c) => c.attrs.lang), ['en', 'en']);
  const [step, read, go] = now().children;
  assert.equal(buttons(go)['Go to its tab'].attrs['aria-label'], 'Go to its tab: Example Broker');
  await buttons(go)['Go to its tab'].click();
  assert.deepEqual(api.sent.at(-1), ['front', 'bundled:example.example-broker']);

  // A poll later, nothing new but the time: the same nodes, the status region not set again.
  const before = sets.get('text');
  clock += 2000;
  await p.renderState(going(broker()));
  assert.deepEqual(now().children, [step, read, go], 'kept, not redrawn');
  assert.equal(read.textContent, '4 rows read so far · running for 1 min 7 s');
  assert.equal(sets.get('text'), before, 'the status region said it once');

  // What it reads, said as the adapter gives it: its steps, its start and its end, without a day.
  const stepSaid = async (over) => {
    await p.renderState(going(broker({ reading: reading(over) })));
    return lines().slice(0, 2);
  };
  assert.deepEqual(await stepSaid({ step: { message: null, done: 1, total: 5, needs_you: null } }), ['Now: step 2 of 5 (since 2026-11-17)', '4 rows read so far · running for 1 min 7 s']);
  assert.deepEqual(await stepSaid({ step: { message: null, done: 5, total: 5, needs_you: null }, since: null }), ['Now: finishing', '4 rows read so far · running for 1 min 7 s']);
  assert.deepEqual(await stepSaid({ step: null, rows: 0 }), ['Now: opening the site (since 2026-11-17)', 'Nothing read yet · running for 1 min 7 s']);
  assert.deepEqual(await stepSaid({ step: { message: null, done: null, total: null, needs_you: null }, rows: 1 }), ['Now: opening the site (since 2026-11-17)', '1 row read so far · running for 1 min 7 s']);

  // It waits for the person in its tab, as its adapter says: said in the status region, Go to its tab beside it.
  const waits = async (needs) => {
    await p.renderState(going(broker({ reading: reading({ step: { message: 'Robot check', done: null, total: null, needs_you: needs } }) })));
    return byId['be-pinned-text'].textContent;
  };
  assert.equal(await waits('sign_in'), 'Exporting 2 of 2: Example Broker. It waits for you to sign in, in its tab.');
  assert.equal(await waits('check'), 'Exporting 2 of 2: Example Broker. It waits for you to answer the check the site shows, in its tab.');
  assert.equal(await waits('you'), 'Exporting 2 of 2: Example Broker. It waits for you, in its tab.');
  assert.equal(await waits('odd'), 'Exporting 2 of 2: Example Broker. It waits for you, in its tab.');
  assert.equal(lines().at(-1), 'Go to its tab');

  // No news for a minute: it may need the person there.
  await p.renderState(going(broker({ reading: reading({ news_at: '2026-11-24T10:00:07.000Z' }) })));
  assert.equal(byId['be-pinned-text'].textContent, 'Exporting 2 of 2: Example Broker. Nothing new for a minute: if its tab shows a sign-in or a check, answer it there.');
  await p.renderState(going(broker({ reading: reading({ news_at: '2026-11-24T10:00:08.000Z' }) })));
  assert.equal(byId['be-pinned-text'].textContent, 'Exporting 2 of 2: Example Broker');

  // Read, and sending to Il Conto (145 receipts took it two minutes, 2026-12-19): said so, on the bar and its line,
  // never "complete" meanwhile, and no "nothing new" while Il Conto imports.
  await p.renderState(going(broker({ read: true, reading: reading({ sending: true, news_at: '2026-11-24T10:00:07.000Z' }) })));
  assert.equal(byId['be-pinned-text'].textContent, 'Exporting 2 of 2: Example Broker');
  assert.deepEqual(lines().slice(0, 1), ['Now: sending what it read to Il Conto']);
  const sendingLine = progressOf(byId).items[1];
  assert.match(sendingLine.textContent, /Sending to Il Conto…/);
  assert.doesNotMatch(sendingLine.textContent, /complete/);
  await p.renderState(going(broker()));
  assert.doesNotMatch(progressOf(byId).items[1].textContent, /Sending to Il Conto/);

  // Its run without a tab yet: no Go to its tab, until it has one; seconds only under a minute.
  clock = Date.parse('2026-11-24T10:00:09Z');
  await p.renderState(going(broker({ tab_id: null })));
  assert.deepEqual(lines(), ['Now: Account 3 of 7 (since 2026-11-17)', '4 rows read so far · running for 9 s']);
  await p.renderState(going(broker()));
  assert.equal(lines().at(-1), 'Go to its tab');
  // A clock behind its start says no time gone, not less.
  clock = Date.parse('2026-11-24T09:59:00Z');
  await p.renderState(going(broker()));
  assert.equal(lines()[1], '4 rows read so far · running for 0 s');

  // Before its run began (an older background: no start, nothing read), and once none runs: hidden.
  await p.renderState(going(broker({ reading: undefined, started_at: undefined })));
  assert.deepEqual([now().hidden, now().children.length], [true, 0]);
  await p.renderState(going(broker()));
  await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [bank, { ...broker(), status: 'complete' }] });
  assert.deepEqual([now().hidden, now().children.length], [true, 0]);
  await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [bank, { ...broker(), status: 'complete' }] });
  assert.equal(now().hidden, true);
});

test('the pinned bar of the source running, in another language: its words, and their language', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  const clock = Date.parse('2026-11-24T10:02:00Z');
  const p = page.createPage(doc, api, { ...fakeEnv(), now: () => clock, pagesUi: { ...pagesUi, languageOf: () => 'fr' }, language: () => 'fr' });
  const r = { ...RESULTS[1], status: 'running', read: false, files: 0, sent_line: null, notice: null, tab_id: 5, started_at: '2026-11-24T10:00:00.000Z', reading: { step: { message: null, done: 0, total: 3, needs_you: 'sign_in' }, since: '2026-11-17', rows: 2, news_at: '2026-11-24T10:01:59.000Z' } };
  await p.renderState({ running: true, started_at: 's', destinations: { ilconto: true, files: false }, results: [r] });
  assert.equal(byId['be-pinned-text'].textContent, 'Export de 1 sur 1 : Example Broker. Il attend que vous vous connectiez, dans son onglet.');
  assert.equal(byId['be-pinned-text'].attrs.lang, 'fr');
  assert.deepEqual(byId['be-pinned-now'].children.map((c) => c.textContent), ['En cours : étape 1 sur 3 (depuis le 2026-11-17)', '2 lignes lues jusqu’ici · en cours depuis 2 min 0 s', 'Aller à son onglet']);
  assert.equal(byId['be-pinned-now'].children[0].attrs.lang, 'fr');
});

test('a run whose sending failed (the operator\'s finding of 2026-12-19): kept in this browser, said on its line and its row, with Send again; a store says where its first export starts', async () => {
  const unsent = { at: '2026-12-19T10:00:00.000Z', rows: 145, why: "Il Conto at https://money.example didn't answer", code: 'unreachable' };
  const failed = { ...RESULTS[2], send_error: unsent.why, send_code: 'unreachable', unsent };
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    api.sources.push({ ...listedSource('example.example-store'), name: 'Example Store', unsent, start: null }, { ...listedSource('example.example-bank'), name: 'Example Bank', start: { day: '2026-11-27', basis: 'imported' } });
    api.answers['export-send-again'] = () => ({ running: true });
    const env = fakeEnv();
    const p = page.createPage(doc, api, { ...env, now: () => Date.parse('2026-12-19T12:00:00Z'), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    const [store, bank] = byId['be-src-list'].children;
    const day = I18n.words(lang)('sources_unsent', { day: lang === 'en' ? 'Dec 19' : '19 déc.' });
    // Its row: what waits, and Send again.
    assert.ok(store.textContent.includes(day), store.textContent);
    assert.ok(bank.textContent.includes(I18n.say(lang, 'sources_start_store_imported', { day: lang === 'en' ? 'Nov 27' : '27 nov.', store: 'Example Bank' })), bank.textContent);
    const again = buttons(store)[I18n.say(lang, 'sources_send_again', { name: 'Example Store' })];
    assert.equal(again.attrs.lang, lang);
    await again.click();
    assert.deepEqual(plain(api.sent.find((m) => m.action === 'export-send-again')), { action: 'export-send-again', key: 'bundled:example.example-store' });
    // Its line: Il Conto didn't answer, press Send again; what waits; Send again before Export again.
    await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [failed, { ...failed, key: 'bundled:example.example-bank', name: 'Example Bank', send_code: 'failed', send_error: 'Il Conto answered 500' }] });
    const [line, other] = progressOf(byId).items;
    assert.ok(line.textContent.includes(I18n.say(lang, 'sources_unreachable_kept', { url: 'https://money.example', name: 'Example Store' })), line.textContent);
    assert.ok(line.textContent.includes(day));
    const names = Object.keys(buttons(line));
    assert.ok(names.indexOf(I18n.say(lang, 'sources_send_again', { name: 'Example Store' })) < names.indexOf(I18n.say(lang, 'sources_export_again', { name: 'Example Store' })));
    assert.ok(other.textContent.includes(I18n.say(lang, 'sources_not_sent', { why: 'Il Conto answered 500' })) && other.textContent.includes(day));
    await buttons(other)[I18n.say(lang, 'sources_send_again', { name: 'Example Bank' })].click();
    assert.deepEqual(plain(api.sent.filter((m) => m.action === 'export-send-again').at(-1)), { action: 'export-send-again', key: 'bundled:example.example-bank' });
  }
  // While an export goes on, its row has no Send again (one export at a time).
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push({ ...listedSource('example.example-store'), unsent });
  api.answers['export-state'] = () => ({ running: true, started_at: 's', destinations: { ilconto: true, files: false }, results: [{ ...RESULTS[1], status: 'running' }] });
  const p = page.createPage(doc, api, { ...fakeEnv(), now: () => Date.parse('2026-12-19T12:00:00Z') });
  await p.show();
  await p.loadSources();
  assert.equal(Object.keys(buttons(byId['be-src-list'].children[0])).some((b) => b.startsWith('Send ')), false);
  // What it gives "On this site": where a store's first export starts, and Export all's choice.
  assert.deepEqual(p.startText({ day: '2026-11-27', basis: 'order' }, 'Amazon.ca'), ['From Nov 27, a week before your newest Amazon.ca order in Il Conto', 'sources_start_store']);
  assert.equal(p.outputs.get(), null);
  // Another year's day says its year.
  assert.equal(p.startText({ day: '2025-11-27', basis: 'order' }, 'Amazon.ca')[0], 'From Nov 27, 2025, a week before your newest Amazon.ca order in Il Conto');
});
