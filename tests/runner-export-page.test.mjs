// The sources' engine (runner/export-page.js), under the Settings page and
// the side panel (the redesign of 2026-12-19, step 5): connecting to Il
// Conto, the sources with their own actions, Add sources, where Export all
// sends, "Export all" followed to its end (its lines drawn here in the shared
// progress view, as the panel's screens draw them), each source's end and
// what the person may do next, and "Save files", on a small fake DOM that
// has both pages' parts.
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

/** The Settings page's parts (Your Il Conto, Sources, Updating), the side panel's (Export all), the one status region, and the test's progress view. */
const SETTINGS = ['be-ic', 'be-ic-state', 'be-ic-name', 'be-ic-connect', 'be-ic-url', 'be-ic-will', 'be-ic-go', 'be-ic-pending', 'be-ic-code', 'be-ic-open', 'be-ic-cancel', 'be-ic-disconnect',
  'be-src-empty', 'be-src-list', 'be-add', 'be-add-none', 'be-add-box', 'be-add-list', 'be-add-search', 'be-add-country', 'be-add-type', 'be-add-shown', 'be-add-clear', 'be-add-start', 'be-add-from-box', 'be-src-from', 'be-src-add', 'be-src-bulk', 'be-src-remove-picked',
  'be-to-ilconto', 'be-to-files', 'be-to-ilconto-label', 'be-to-ilconto-hint', 'be-to-files-label', 'be-to-files-hint', 'be-again', 'be-again-text', 'be-again-yes', 'be-again-no'];
const PANEL = ['be-ex-ask', 'be-export-all', 'be-ex-stop', 'be-ex-goes', 'be-home-add'];
const IDS = [...SETTINGS, ...PANEL, 'be-status', 'be-results', 'be-stale', 'be-stale-text', 'be-stale-reload'];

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

/**
 * The engine over `doc`, its export's lines drawn in the shared progress
 * view in `#be-results` (with what the extension adds under each), as the
 * side panel's screens draw them.
 */
function createPage(doc, api, env) {
  const p = page.createPage(doc, api, env);
  const host = doc.getElementById('be-results');
  if (host) {
    p.onState((state) => host.replaceChildren(...(state.results.length === 0 ? [] : [
      pagesUi.progressNode(doc, p.progressOf(state), { prefix: 'be-progress', lang: env.pagesUi.languageOf(), live: false, ilconto: p.url, extra: (line, i) => p.resultExtra(state.results[i]) }),
    ])));
  }
  return p;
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
      found.again = true;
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
    // Where Export all sends, kept as the pages keep it (in their localStorage).
    outputs: (() => {
      let kept = null;
      return { get: () => kept, set: (o) => { kept = o; } };
    })(),
    /** Runs the timers set so far, in order. */
    async run() {
      const due = timers.splice(0);
      for (const t of due) await t.fn();
    },
  };
}

test('when a source was last exported, the rows a run read, and the progress model of an export', () => {
  assert.equal(page.lastText({ ilconto: null, files: null }), 'Not exported yet');
  // Reaching neither place, in agreement with the last run shown beside it: read but not sent, or all to be sent again.
  assert.equal(page.lastText({ ilconto: null, files: null }, undefined, { run: { outcome: 'complete' } }), 'Its last run read, but nothing was sent to Il Conto or saved as files yet');
  assert.equal(page.lastText({ ilconto: null, files: null }, undefined, { run: { outcome: 'signed_out' } }), 'Not exported yet');
  assert.equal(page.lastText({ ilconto: null, files: null }, undefined, { run: { outcome: 'complete' }, again: true }), 'Sends its whole history again on its next export');
  assert.equal(page.lastText({ ilconto: '2026-11-24T10:00:00Z', files: null }, undefined, { again: true }), 'Last sent to Il Conto 2026-11-24');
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
  const p = createPage(doc, api, env);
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
  // Said in the page's one status region; where Export all sends, said under it on the panel.
  assert.equal(byId['be-status'].textContent, 'Connected to https://money.example.');
  // To Il Conto alone: files went there only for want of anything else, not as a choice.
  assert.equal(byId['be-ex-goes'].textContent, 'It goes to Il Conto.');
  assert.deepEqual(env.outputs.get(), { ilconto: true, files: false });
  // This browser's name there, once Il Conto says it.
  assert.equal(byId['be-ic-name'].hidden, true);
  api.serverState = { connected: true, url: 'https://money.example', pending: null, installation_name: 'Firefox on Linux' };
  await p.loadServer();
  assert.deepEqual([byId['be-ic-name'].hidden, byId['be-ic-name'].textContent], [false, 'This browser is named “Firefox on Linux” in Il Conto.']);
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
  // Files ticked while not connected are no choice (files are the only place then): not kept,
  // and connected again, To Il Conto alone (the user's decision of 2026-12-23, ADR-1005 decision 14).
  byId['be-to-files'].checked = false;
  for (const fn of byId['be-to-files'].listeners.change) fn();
  byId['be-to-files'].checked = true;
  for (const fn of byId['be-to-files'].listeners.change) fn();
  assert.deepEqual([env.outputs.get(), byId['be-to-files'].checked], [{ ilconto: true, files: false }, true]);
  env.outputs.set({ ilconto: false, files: true });
  await byId['be-ic-go'].click();
  await env.run();
  assert.match(byId['be-ic-state'].textContent, /^Connected to https:\/\/money\.example\./);
  assert.deepEqual(env.outputs.get(), { ilconto: true, files: false });
  // Both, chosen while connected: kept through a disconnect and connecting again.
  byId['be-to-files'].checked = true;
  for (const fn of byId['be-to-files'].listeners.change) fn();
  assert.deepEqual(env.outputs.get(), { ilconto: true, files: true });
  await byId['be-ic-disconnect'].click();
  await byId['be-ic-go'].click();
  await env.run();
  assert.match(byId['be-ic-state'].textContent, /^Connected to https:\/\/money\.example\./);
  assert.deepEqual(env.outputs.get(), { ilconto: true, files: true });
});

test('connect: a bare host taken as https, the address it will use shown under the field', async () => {
  const { byId, doc } = dom();
  const api = fakeApi();
  const env = fakeEnv();
  const p = createPage(doc, api, env);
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
  const p = createPage(doc, api, env);
  await p.show();
  byId['be-ic-url'].value = 'http://money.example';
  await byId['be-ic-go'].click();
  assert.equal(byId['be-status'].textContent, 'Il Conto must be on https (or http on this computer)');
  assert.equal(byId['be-status'].className, 'be-status error');
  byId['be-ic-url'].value = 'https://money.example';
  await byId['be-ic-go'].click();
  assert.equal(byId['be-status'].textContent, 'the extension needs your permission to reach https://money.example');
  // Refused on the instance while the page waits.
  const refusing = fakeApi();
  refusing.answers['ilconto-poll'] = () => { throw new Error('the extension was refused on your Il Conto'); };
  const second = dom();
  const env2 = fakeEnv();
  const p2 = createPage(second.doc, refusing, env2);
  await p2.show();
  second.byId['be-ic-url'].value = 'https://money.example';
  await second.byId['be-ic-go'].click();
  await env2.run();
  assert.equal(second.byId['be-status'].textContent, 'the extension was refused on your Il Conto');
  assert.deepEqual(env2.timers, []);
  // Cancelled before it was approved: no more asking.
  const third = dom();
  const env3 = fakeEnv();
  const cancelling = fakeApi({ pending: { user_code: 'WAIT-CODE', verification_uri_complete: 'https://money.example/oauth/device?user_code=WAIT-CODE', interval: 5 } });
  const p3 = createPage(third.doc, cancelling, env3);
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
  await assert.rejects(createPage(dom().doc, silent, fakeEnv()).show(), /the extension didn't answer/);
});

/** The lines a node shows of the shared pages' (its `data-line` elements' texts). */
const lines = (node) => pagesUi.linesOf(node);
/** Source `name`'s "Remove <name> from your sources", on its row in Settings, in `lang`. */
function removeOf(list, name, lang = 'en') {
  return buttons(list)[I18n.say(lang, 'screen_remove', { name })];
}

test("sources: added from the choices with their page, listed with their own actions, exported everything again, removed", async () => {
  const { byId, doc, focused } = dom();
  const api = fakeApi({ connected: true });
  const env = fakeEnv();
  const p = createPage(doc, api, env);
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
  assert.equal(byId['be-status'].textContent, 'Added 1 source: Export all exports it next time.');
  assert.equal(byId['be-src-list'].children.length, 1);
  // Its row: its name with Select, its start page, its last exports, then its own actions (no Run: the panel runs them).
  const [item] = byId['be-src-list'].children;
  assert.deepEqual([item.className, item.attrs['data-key']], ['be-adapter-item be-manage-item', 'bundled:example.example-store']);
  assert.equal(item.textContent, 'example.example-store  Select Starts at https://www.store.example/orders Not exported yet Export everything again from example.example-store Remove example.example-store from your sources');
  assert.deepEqual(Object.keys(buttons(item)), ['Export everything again from example.example-store', 'Remove example.example-store from your sources']);
  // "Export everything again": asked first, Cancel forgets nothing; confirmed, the source's last exports go.
  api.sources[0].last = { ilconto: '2026-11-24T10:00:00Z', files: null };
  api.sources[0].from = '2026-10-01';
  await p.loadSources();
  assert.match(byId['be-src-list'].children[0].textContent, / Last sent to Il Conto 2026-11-24 /);
  await buttons(byId['be-src-list'])['Export everything again from example.example-store'].click();
  assert.equal(byId['be-again'].hidden, false);
  assert.equal(focused.at, byId['be-again-yes']);
  assert.equal(byId['be-again-text'].textContent, page.againText('example.example-store'));
  assert.match(page.againText('X'), /^The next export of X reads and sends its whole history again, from as far back as the site goes\. Il Conto drops the rows it already has/);
  await byId['be-again-no'].click();
  assert.equal(byId['be-again'].hidden, true);
  assert.equal(api.sent.some((m) => m.action === 'export-source-again'), false);
  await buttons(byId['be-src-list'])['Export everything again from example.example-store'].click();
  await byId['be-again-yes'].click();
  assert.deepEqual(api.sent.filter((m) => m.action === 'export-source-again'), [{ action: 'export-source-again', key: 'bundled:example.example-store' }]);
  assert.equal(byId['be-again'].hidden, true);
  assert.equal(byId['be-status'].textContent, "example.example-store's next export sends its whole history.");
  // Where it last reached says so too, not "Not exported yet" under a last run that completed (the operator's nit of 2026-12-25).
  assert.match(byId['be-src-list'].children[0].textContent, / Sends its whole history again on its next export /);
  delete api.sources[0].again;
  api.sources[0].row = { ...api.sources[0].row, last_run: { at: '2026-11-24T10:00:00Z', outcome: 'complete', reason: null } };
  await p.loadSources();
  assert.match(byId['be-src-list'].children[0].textContent, / Its last run read, but nothing was sent to Il Conto or saved as files yet /);
  // Refused (an export going on): said.
  api.answers['export-source-again'] = () => { throw new Error('an export is going on: wait for it to end'); };
  p.askAgain(api.sources[0]);
  await byId['be-again-yes'].click();
  assert.equal(byId['be-status'].textContent, 'an export is going on: wait for it to end');
  assert.equal(byId['be-status'].className, 'be-status error');
  await removeOf(byId['be-src-list'], 'example.example-store').click();
  assert.equal(byId['be-src-list'].children.length, 0);
  // Its Details, for the panel's screens: its adapter's page, else the adapters page.
  await p.openDetails({ adapter_id: 'example.example-store' });
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/adapter-details.html?id=example.example-store' }]);
  await p.openDetails({ adapter_id: null });
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/adapters.html' }]);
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
  const p = createPage(doc, api, env);
  await p.show();
  assert.deepEqual(byId['be-results'].children, []);
  await byId['be-export-all'].click();
  // Nothing chosen, connected: To Il Conto alone (ADR-1005 decision 14).
  assert.deepEqual(api.sent.find((m) => m.action === 'export-all'), { action: 'export-all', ilconto: true, files: false });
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
  await createPage(other.doc, api, fakeEnv()).renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: true }, results: RESULTS.map((r) => ({ ...r, saved: true })) });
  assert.equal(other.added.length, 0);
  // Files the background no longer has: said, and not told saved.
  const gone = fakeApi();
  gone.answers['export-files'] = () => { throw new Error('export it first'); };
  const third = dom();
  await createPage(third.doc, gone, fakeEnv()).renderState({ running: false, started_at: 's', destinations: { ilconto: false, files: true }, results: [RESULTS[1]] });
  assert.equal(third.byId['be-status'].textContent, 'export it first');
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
  assert.equal(byId['be-status'].textContent, 'connect the extension to your Il Conto first');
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
  // Where Export all sends, kept in the extension's own storage: the other page's change shown at once.
  byId['be-to-ilconto'].checked = true;
  byId['be-to-files'].checked = false;
  for (const fn of byId['be-to-files'].listeners.change) fn();
  assert.deepEqual(JSON.parse(stored[page.OUTPUTS_KEY]), { ilconto: true, files: false });
  stored[page.OUTPUTS_KEY] = JSON.stringify({ ilconto: false, files: true });
  const storage = windowListeners.filter(([type]) => type === 'storage').map(([, fn]) => fn);
  for (const fn of storage) fn({ key: 'another' });
  assert.equal(byId['be-to-files'].checked, false, "another key's change: nothing");
  for (const fn of storage) fn({ key: page.OUTPUTS_KEY });
  assert.deepEqual([byId['be-to-ilconto'].checked, byId['be-to-files'].checked], [false, true]);
  assert.equal(created.length, 1);
  // The object URL is let go a little later, once the download has it.
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(revoked, []);
});

/** A source of the background's, as `export-sources` lists it. */
const listedSource = (id) => {
  const key = `bundled:${id}`;
  return {
    key, adapter_id: id, name: id, url: `https://${id}/`, last: { ilconto: null, files: null },
    row: { key, name: id, kind: 'adapter', outputs: ['transactions'], countries: [], places: ['extension'], sign_in_url: null, last_run: null, updating: false },
  };
};

test('connected, or a source added, on another page (Settings): the panel shows it at once; another key or area, nothing asked', async () => {
  const { doc } = dom();
  const api = fakeApi();
  const listeners = [];
  api.storage.onChanged = { addListener: (fn) => listeners.push(fn) };
  const p = createPage(doc, api, fakeEnv());
  await p.show();
  assert.deepEqual([p.connected, p.sources.length], [false, 0]);
  const asked = (action) => api.sent.filter((m) => m.action === action).length;
  const before = [asked('ilconto-state'), asked('export-sources')];
  const fire = (changes, area) => { for (const fn of listeners) fn(changes, area); };
  fire({ other: { newValue: 1 } }, 'local');
  fire({ 'ilconto.server': { newValue: {} } }, 'sync');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([asked('ilconto-state'), asked('export-sources')], before);
  // Connected in Settings: the connection read again.
  await api.runtime.sendMessage({ action: 'ilconto-poll' });
  await api.runtime.sendMessage({ action: 'ilconto-poll' });
  fire({ 'ilconto.server': { newValue: {} } }, 'local');
  await eventually(() => p.connected === true);
  // A source added there: the sources read again.
  await api.runtime.sendMessage({ action: 'export-source-add', adapter: { kind: 'bundled', id: 'example.example-bank' }, url: 'https://bank.example/' });
  fire({ 'ilconto.sources': { newValue: [] } }, 'local');
  await eventually(() => p.sources.length === 1);
});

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
  const p = createPage(doc, api, env);
  await p.show();
  const asked = () => api.sent.filter((m) => m.action === 'export-state').length;
  const before = asked();
  const going = () => Boolean(p.state && p.state.running);
  assert.equal(going(), false);
  // Another key, or the local area: nothing asked.
  for (const fn of listeners) fn({ other: { newValue: 1 } }, 'session');
  for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's2', running: true } } }, 'local');
  await new Promise((r) => setImmediate(r));
  assert.equal(asked(), before);
  // Started elsewhere: followed from then on.
  for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's2', running: true } } }, 'session');
  await eventually(going);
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
  assert.equal(going(), false);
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

test('told the export it follows ended: its end asked for at once, not at the next look, and that look not taken', async () => {
  const { doc } = dom();
  const api = fakeApi({ connected: true });
  const listeners = [];
  api.storage.onChanged = { addListener: (fn) => listeners.push(fn) };
  const running = { running: true, started_at: 's5', destinations: { ilconto: false, files: true }, results: [{ ...RESULTS[0], status: 'running', reason: null }] };
  const over = { running: false, started_at: 's5', destinations: { ilconto: false, files: true }, results: [RESULTS[0]] };
  let ended = false;
  api.answers['export-state'] = () => (ended ? over : running);
  const env = fakeEnv();
  const p = createPage(doc, api, env);
  await p.show();
  assert.deepEqual([p.state.running, env.timers.length], [true, 1]);
  const asked = () => api.sent.filter((m) => m.action === 'export-state').length;
  const before = asked();
  // Said again while it runs: nothing asked; said ended: asked at once.
  for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's5', running: true } } }, 'session');
  ended = true;
  for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's5', running: false } } }, 'session');
  await eventually(() => p.state.running === false);
  assert.equal(asked(), before + 1);
  // The look it had set: not taken, the export over.
  await env.run();
  assert.deepEqual([asked(), env.timers.length], [before + 1, 0]);
});

test('said to have started while the page was still asking (its answer from before the start): it asks again, and follows', async () => {
  const { doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'), listedSource('example.example-broker'));
  const listeners = [];
  api.storage.onChanged = { addListener: (fn) => listeners.push(fn) };
  let answer;
  const before = new Promise((resolve) => { answer = resolve; });
  const running = { running: true, started_at: 's3', destinations: { ilconto: false, files: true }, results: [{ ...RESULTS[0], status: 'running', reason: null }, { ...RESULTS[1], status: 'waiting', read: false, files: 0 }] };
  const states = [{ running: false, destinations: null, results: [] }, before, running];
  api.answers['export-state'] = () => states.shift() || running;
  const p = createPage(doc, api, fakeEnv());
  await p.show();
  const said = (n) => { for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's3', running: n } } }, 'session'); };
  // The first word: an ask goes out (its answer comes late); the second, while it is out, waits for it.
  said(true);
  await new Promise((r) => setImmediate(r));
  said(true);
  answer({ running: false, destinations: null, results: [] });
  await eventually(() => p.state && p.state.started_at === 's3');
  assert.equal(p.state.running, true);
});

/**
 * Two exports one after the other, as the side panel's "Just this once" then
 * "Add and export" run them: the background's answers (`now`), its words in
 * the session storage (`said`), and the answer to `held`'s action kept back
 * until `release()` (a loaded browser's, CI's Firefox on 2026-12-23).
 */
function twoExports(held) {
  const { doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'), listedSource('example.example-broker'));
  const listeners = [];
  api.storage.onChanged = { addListener: (fn) => listeners.push(fn) };
  const to = { ilconto: false, files: true };
  const ended = (s) => ({ running: false, started_at: s, destinations: to, results: [{ ...RESULTS[1], saved: false }] });
  let now = { running: false, destinations: null, results: [] };
  let started = 0;
  api.answers['export-state'] = () => now;
  api.answers['export-all'] = () => {
    started += 1;
    now = { running: true, started_at: `s${started}`, destinations: to, results: [{ ...RESULTS[1], status: 'running', read: false, files: 0 }] };
    return now;
  };
  let release;
  const kept = new Promise((resolve) => { release = resolve; });
  let holding = false;
  const answer = api.answers[held];
  api.answers[held] = (m) => (holding ? kept.then(() => answer(m)) : answer(m));
  const env = fakeEnv();
  const p = createPage(doc, api, env);
  return {
    api, env, p, to, release,
    hold: () => { holding = true; },
    started: () => started,
    end: (s) => { now = ended(s); },
    said: (started_at, running) => { for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at, running } } }, 'session'); },
  };
}

test("an export started elsewhere while the one before's end is still drawn here (its files being saved): followed to its own end, though both its words came meanwhile", async () => {
  const w = twoExports('export-files');
  await w.p.show();
  await w.p.exportThese(undefined, w.to);
  w.said('s1', true);
  assert.deepEqual([w.p.state.started_at, w.p.state.running], ['s1', true]);
  // It ends: its end drawn, its files saved, their answer slow.
  w.hold();
  w.end('s1');
  w.said('s1', false);
  await eventually(() => w.api.sent.some((m) => m.action === 'export-files'));
  // Meanwhile the next starts in another view (the popup) and ends, both said.
  await w.api.runtime.sendMessage({ action: 'export-all', ilconto: false, files: true });
  w.said('s2', true);
  w.end('s2');
  w.said('s2', false);
  w.release();
  await w.env.run();
  await eventually(() => w.p.state.started_at === 's2' && w.p.state.running === false);
});

test("an export started here while the page still reads the sources after the one before ended: its own state asked for, not that ask's answer from before it started", async () => {
  const w = twoExports('export-sources');
  await w.p.show();
  await w.p.exportThese(undefined, w.to);
  w.hold();
  w.end('s1');
  // The look set while it ran finds its end, then reads the sources (slow).
  const look = w.env.run();
  await eventually(() => w.p.state.running === false);
  // The next starts and ends before the page hears of it (no word in the session storage yet).
  const next = w.p.exportThese(['bundled:example.example-bank'], w.to);
  await eventually(() => w.started() === 2);
  w.end('s2');
  w.release();
  await Promise.all([look, next]);
  await eventually(() => w.p.state.started_at === 's2' && w.p.state.running === false);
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
  const p = createPage(doc, api, env);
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
  assert.equal(byId['be-status'].textContent, 'Stopping: what runs now ends first, then nothing more starts.');
  await env.run();
  await env.run();
  assert.deepEqual([byId['be-status'].textContent, byId['be-ex-stop'].hidden], ['', true]);
  // A background that can't tell, or none likely to ask: nothing said.
  delete api.answers['export-sign-ins'];
  await p.loadSources();
  assert.deepEqual([byId['be-ex-ask'].hidden, byId['be-ex-ask'].textContent], [true, '']);
});

test("a step-up's wait: the adapter's words on its line, Run again retrying that source, and no Sign in once it ended signed out on one", async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'));
  const stepUp = { ...RESULTS[0], status: 'waiting', reason: null, detail: { word: 'run_waiting_step_up', params: { name: 'Example Bank', position: 1, total: 1, reason: 'Enter the code Example Bank asks for' } }, tab_id: 101, waiting: true, step_up: true };
  const going = { running: true, started_at: 's', destinations: { ilconto: false, files: true }, results: [stepUp] };
  const ended = { running: false, started_at: 's', destinations: { ilconto: false, files: true }, results: [{ ...stepUp, status: 'signed_out', reason: 'signed_out', detail: null, waiting: false, tab_id: null }] };
  const states = [{ running: false, destinations: null, results: [] }, going, going];
  api.answers['export-state'] = () => states.shift() || ended;
  api.answers['export-retry'] = () => going;
  const env = fakeEnv();
  const p = createPage(doc, api, env);
  await p.show();
  await byId['be-export-all'].listeners.click[0]();
  assert.match(byId['be-results'].textContent, /Example Bank needs you in its tab \(1 of 1\)\. Enter the code Example Bank asks for\. Then press Run again\./);
  assert.doesNotMatch(byId['be-results'].textContent, /sign in/i);
  const line = buttons(byId['be-results'].children[0].children[2].children[0]);
  assert.deepEqual(Object.keys(line).filter((b) => /^(Go|Run|Skip)/.test(b)), ['Go to its tab', 'Run again', 'Skip this one']);
  assert.equal(line['Run again'].attrs['aria-label'], 'Run Example Bank again');
  await line['Run again'].click();
  assert.deepEqual(api.sent.at(-1), { action: 'export-retry', key: 'bundled:example.example-bank' });
  await env.run();
  await env.run();
  const after = buttons(byId['be-results'].children[0].children[2].children[0]);
  assert.ok(!Object.keys(after).some((b) => b.startsWith('Sign in')), JSON.stringify(Object.keys(after)));
  assert.ok(Object.keys(after).includes('Export Example Bank again'));
});

test("a page's wait: the adapter's words on its line, Open <page> asking the background to load it in that source's tab, and the line as its run ended once skipped", async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'));
  const params = { name: 'Example Bank', position: 1, total: 1, reason: 'Press Open History', page: 'History' };
  const waiting = { ...RESULTS[0], status: 'waiting', reason: null, detail: { word: 'run_waiting_page', params }, tab_id: 101, waiting: true, step_up: false, page: 'History' };
  const going = { running: true, started_at: 's', destinations: { ilconto: true, files: false }, results: [waiting] };
  const ended = { running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [{ ...waiting, status: 'partial', detail: null, waiting: false, page: null, tab_id: null }] };
  const states = [{ running: false, destinations: null, results: [] }, going, going];
  api.answers['export-state'] = () => states.shift() || ended;
  api.answers['export-open-page'] = () => going;
  const env = fakeEnv();
  const p = createPage(doc, api, env);
  await p.show();
  await byId['be-export-all'].listeners.click[0]();
  assert.match(byId['be-results'].textContent, /Example Bank stopped before reading everything \(1 of 1\); what it read is sent\. Press Open History\. Once History loads in its tab, it reads the rest by itself\./);
  const line = buttons(byId['be-results'].children[0].children[2].children[0]);
  assert.deepEqual(Object.keys(line).filter((b) => /^(Go|Run|Open|Skip)/.test(b)), ['Go to its tab', 'Open History', 'Skip this one']);
  assert.equal(line['Open History'].attrs['aria-label'], "Open History in Example Bank's tab");
  await line['Open History'].click();
  assert.deepEqual(api.sent.at(-1), { action: 'export-open-page', key: 'bundled:example.example-bank' });
  await env.run();
  await env.run();
  const after = buttons(byId['be-results'].children[0].children[2].children[0]);
  assert.ok(!Object.keys(after).some((b) => b.startsWith('Open')), JSON.stringify(Object.keys(after)));
});

test("Skip this one answered after the export's end was drawn: that older state isn't drawn over it (a skipped source's screen said Export all still ran, Firefox, 2026-12-20)", async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'));
  const waiting = { ...RESULTS[0], status: 'waiting', reason: 'needs_you', detail: { word: 'run_waiting_sign_in', params: { name: 'Example Bank', position: 1, total: 1 } }, tab_id: 101, waiting: true };
  const skipped = { ...waiting, status: 'skipped', reason: null, detail: { word: 'run_skipped_by_you', params: {} }, tab_id: null, waiting: false };
  const going = { running: true, started_at: 's', destinations: { ilconto: false, files: true }, results: [waiting] };
  // The skip's answer: the export as the skip left it, still running (it ends just after), held until the test lets it go.
  const asSkipped = { ...going, results: [skipped] };
  const over = { running: false, started_at: 's', destinations: { ilconto: false, files: true }, results: [skipped] };
  let ended = false;
  api.answers['export-state'] = () => (ended ? over : going);
  let release;
  api.answers['export-skip'] = () => new Promise((resolve) => { release = () => resolve(asSkipped); });
  const env = fakeEnv();
  const p = createPage(doc, api, env);
  const drawn = [];
  p.onState((state) => drawn.push(state.running));
  await p.show();
  assert.equal(p.state.running, true);
  const [bankLine] = byId['be-results'].children[0].children[2].children;
  const skipping = buttons(bankLine)['Skip this one'].click();
  // The export ends meanwhile, and the page draws its end.
  ended = true;
  await env.run();
  assert.deepEqual([p.state.running, byId['be-export-all'].disabled], [false, false]);
  // Then the skip's answer: older than the end drawn, it isn't drawn.
  release();
  await skipping;
  assert.deepEqual([p.state.running, byId['be-export-all'].disabled, byId['be-ex-stop'].hidden], [false, false, true]);
  assert.equal(env.timers.length, 0, 'nothing follows an export that ended');
  assert.deepEqual(drawn.slice(drawn.indexOf(false)), [false, false], 'never "running" again once its end was drawn');
  // Its answer first (nothing drawn since it was asked): drawn, then followed to its end.
  ended = false;
  await p.track();
  api.answers['export-skip'] = () => asSkipped;
  const [line] = byId['be-results'].children[0].children[2].children;
  await buttons(line)['Skip this one'].click();
  assert.deepEqual(p.state.results.map((r) => r.status), ['skipped']);
  ended = true;
  await env.run();
  assert.equal(p.state.running, false);
});

test('following an export, an ask that got no answer is asked again: its end is still seen', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  const going = { running: true, started_at: 's', destinations: { ilconto: false, files: true }, results: [{ ...RESULTS[0], status: 'running', reason: null }] };
  const over = { running: false, started_at: 's', destinations: { ilconto: false, files: true }, results: [RESULTS[0]] };
  const answers = [going, null, over];
  api.answers['export-state'] = () => {
    const next = answers.shift();
    if (next === null) throw new Error('Could not establish connection');
    return next;
  };
  const env = fakeEnv();
  const p = createPage(doc, api, env);
  await p.show();
  assert.equal(byId['be-export-all'].disabled, true);
  // No answer: said, and asked again.
  await env.run();
  assert.deepEqual(env.timers.map((t) => t.ms), [page.FOLLOW_MS]);
  await env.run();
  assert.deepEqual([p.state.running, byId['be-export-all'].disabled, env.timers.length], [false, false, 0]);
});

test("while an export goes on (S13 of 2026-12-17): a source that ended has its sources read again, once; each line says one thing, its details folded, an error and a partial run's missing account in sight", async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'), listedSource('example.example-broker'), listedSource('example.example-store'));
  const p = createPage(doc, api, fakeEnv());
  await p.show();
  const going = (at, results) => ({ running: true, started_at: at, destinations: { ilconto: true, files: false }, results });
  const waiting = { ...RESULTS[0], status: 'waiting', reason: 'needs_you', detail: { word: 'run_waiting_sign_in', params: { name: 'Example Bank', position: 1, total: 3 } }, tab_id: 101, waiting: true };
  const broker = { ...RESULTS[1], status: 'running', read: false, files: 0, sent_line: null, notice: null, tab_id: 55 };
  const store = { ...RESULTS[2], status: 'waiting', reason: null, read: false, files: 0, send_error: null };
  const reads = () => api.sent.filter((m) => m.action === 'export-sources').length;
  await p.renderState(going('s', [waiting, broker, store]));
  const before = reads();
  // The bank skipped, the broker done: the sources read again, its last run the one that just ended.
  const skipped = { ...waiting, status: 'skipped', reason: null, detail: { word: 'run_stopped_by_you', params: {} }, tab_id: null, waiting: false };
  const done = { ...RESULTS[1], tab_id: null };
  api.sources[1].last = { ilconto: '2026-12-17T08:00:00.000Z', files: null };
  await p.renderState(going('s', [skipped, done, { ...store, status: 'running' }]));
  assert.equal(reads(), before + 1);
  assert.match(byId['be-src-list'].children[1].textContent, /Last sent to Il Conto 2026-12-17/);
  // Nothing else ended: not read again.
  await p.renderState(going('s', [skipped, done, { ...store, status: 'running' }]));
  assert.equal(reads(), before + 1);
  // A partial run says in sight which account it didn't read and what to do (the user's retest of 2026-12-19).
  const partial = { ...done, status: 'partial', files: 0, sent_line: null, notice: null, detail: 'Done, except: Visa (SYNTHETIC): open the card first, then run again.' };
  await p.renderState({ ...going('s', [skipped, partial, { ...RESULTS[2] }]), running: false });
  const [, partialLine] = progressOf(byId).items;
  assert.match(partialLine.textContent, /^Example Broker partial Done, except: Visa \(SYNTHETIC\): open the card first, then run again\. Export Example Broker again$/, 'what to do in sight, nothing left under Details');
  // One line per result: what to do in sight, an error too; what Il Conto did and the notice under Details.
  await p.renderState({ ...going('s', [skipped, done, { ...RESULTS[2] }]), running: false });
  const { items: [, brokerLine, storeLine] } = progressOf(byId);
  const more = brokerLine.children.find((c) => c.tag === 'details');
  assert.deepEqual([more.children[0].textContent, more.children[0].attrs['aria-label']], ['Details', 'Details: Example Broker']);
  assert.deepEqual(more.children.slice(1).map((c) => c.textContent), ['Sent to Il Conto: 3 rows.', 'During this run, something on the page tried to reach evil.example. It was blocked.']);
  assert.equal(storeLine.children.find((c) => /be-error/.test(c.className)).textContent, 'Not sent to Il Conto: your Il Conto signed the extension out');
  // Read, and on its way to Il Conto: said, not complete before Il Conto took it.
  await p.renderState(going('t', [{ ...broker, reading: { sending: true } }]));
  assert.match(progressOf(byId).items[0].textContent, /Sending to Il Conto/);
});

test('where it goes, in the shared words and their language: To Il Conto and Save files, each with its hint', async () => {
  const english = dom();
  createPage(english.doc, fakeApi(), fakeEnv());
  const said = (byId) => ['be-to-ilconto-label', 'be-to-ilconto-hint', 'be-to-files-label', 'be-to-files-hint'].map((id) => [byId[id].textContent, byId[id].attrs.lang]);
  assert.deepEqual(said(english.byId), [
    ['To Il Conto', 'en'], [pages.say('en', 'outputsChoice.ilcontoHint'), 'en'],
    ['Save files', 'en'], [pages.say('en', 'outputsChoice.filesHint'), 'en'],
  ]);
  // A French browser: the choices, the rows and the progress in French, each marked so.
  const french = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'));
  const p = createPage(french.doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => 'fr' }, language: () => 'fr' });
  assert.deepEqual(said(french.byId).filter((_, i) => i % 2 === 0), [['Vers Il Conto', 'fr'], ['Enregistrer les fichiers', 'fr']]);
  await p.loadServer();
  await p.loadSources();
  const [item] = french.byId['be-src-list'].children;
  assert.equal(buttons(item)[I18n.say('fr', 'screen_remove', { name: 'example.example-bank' })].attrs.lang, 'fr');
  assert.deepEqual([french.byId['be-ex-goes'].textContent, french.byId['be-ex-goes'].attrs.lang], [I18n.say('fr', 'home_goes_ilconto'), 'fr']);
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
    const p = createPage(doc, api, env);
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
  await createPage(doc, api, { ...fakeEnv(), buildId: async () => 'aaaa000011112222' }).show();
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
  const p = createPage(doc, api, env);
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
  assert.equal(byId['be-status'].textContent, 'x');
  assert.deepEqual(await p.ask({ action: 'export-sources' }), []);
  // A refusal is said, not thrown.
  api.answers['export-here'] = () => { throw new Error('choose where it goes: your Il Conto, files, or both'); };
  await p.exportHere({ tabId: 7, adapter: { kind: 'bundled', id: 'example.example-bank' }, ilconto: false, files: false });
  assert.equal(byId['be-status'].textContent, 'choose where it goes: your Il Conto, files, or both');
  const offline = createPage(dom().doc, fakeApi(), fakeEnv());
  await offline.show();
  assert.equal(offline.connected, false);
});

test("the side panel's page (the redesign of 2026-12-19, step 5): none of Settings' parts; the export and the sources told to its screens, with the page's helpers, its one status region routed to the screen shown", async () => {
  const { byId, doc } = dom();
  for (const id of [...SETTINGS, 'be-results', 'be-status']) byId[id] = null;
  const api = fakeApi({ connected: true });
  const env = fakeEnv();
  const p = createPage(doc, api, env);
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
  // A step counted, not named: which of how many; past the last, finishing.
  assert.equal(p.stepText({ step: { message: null, done: 1, total: 3 }, since: null, rows: 0 })[0], I18n.say('en', 'pinned_now', { what: I18n.say('en', 'pinned_step', { n: 2, total: 3 }) }));
  assert.equal(p.stepText({ step: { message: null, done: 3, total: 3 }, since: null, rows: 0 })[0], I18n.say('en', 'pinned_now', { what: I18n.say('en', 'pinned_step_finishing') }));
  assert.match(p.elapsed({ started_at: new Date(Date.now() - 80_000).toISOString() }), /1 min/);
  assert.equal(p.goButton({ ...first, tab_id: 4 }).tag, 'button');
  // Its one status region, the screen's: what the page says goes there (with its language, whether it failed, its Undo).
  const routed = [];
  p.setStatus((said) => routed.push(said));
  p.said('x');
  p.tell('y', { lang: 'fr' });
  assert.deepEqual(routed, [{ text: 'x', lang: 'en', error: true, action: null }, { text: 'y', lang: 'fr', error: false, action: null }]);
  // Not connected: no address.
  const offline = createPage(dom().doc, fakeApi(), fakeEnv());
  await offline.show();
  assert.equal(offline.url, null);
});

test("the Settings page: no export of its own (none followed, no Export all); an export's end elsewhere reads its sources again; its status region, with no page around it, says nothing", async () => {
  const { byId, doc } = dom();
  for (const id of [...PANEL, 'be-results']) byId[id] = null;
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'));
  const listeners = [];
  api.storage.onChanged = { addListener: (fn) => listeners.push(fn) };
  const p = createPage(doc, api, fakeEnv());
  assert.equal(await p.show(), null, 'nothing followed');
  assert.equal(api.sent.some((m) => m.action === 'export-state' || m.action === 'export-sign-ins'), false);
  const reads = () => api.sent.filter((m) => m.action === 'export-sources').length;
  const before = reads();
  // Started elsewhere: nothing read; ended: its sources read again (their last exports moved), "Add sources" as it is.
  for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's', running: true } } }, 'session');
  await tick();
  assert.equal(reads(), before);
  byId['be-add'].open = true;
  const asked = api.sent.filter((m) => m.action === 'export-choices').length;
  for (const fn of listeners) fn({ [live.EXPORT_KEY]: { newValue: { started_at: 's', running: false } } }, 'session');
  await eventually(() => reads() === before + 1);
  assert.equal(api.sent.filter((m) => m.action === 'export-choices').length, asked);
  // The primary action: Add sources once connected (no Export all here).
  api.sources.splice(0);
  await p.loadSources();
  assert.equal(byId['be-src-add'].className, 'be-action-btn primary');
  // A page with no status region at all: nothing said, nothing thrown.
  const bare = dom();
  bare.byId['be-status'] = null;
  createPage(bare.doc, fakeApi(), fakeEnv()).said('x');
});

test("the background's errors are worded by the page, in its language, from their code (runner/i18n.js); plain ones as they are", async () => {
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    api.answers['export-here'] = () => { throw I18n.fail('busy', 'error_busy'); };
    const p = createPage(doc, api, { ...fakeEnv(), language: () => lang });
    await p.show();
    await p.exportHere({ tabId: 7, adapter: { kind: 'bundled', id: 'example.example-bank' }, ilconto: false, files: true });
    assert.equal(byId['be-status'].textContent, I18n.say(lang, 'error_busy'));
  }
  assert.notEqual(I18n.say('fr', 'error_busy'), I18n.say('en', 'error_busy'));
});

test('what to do next (the usability assessment of 2026-11-29): To Il Conto off until connected says where; a code waiting says so; in English and French', async () => {
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const api = fakeApi();
    const p = createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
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
    const p = createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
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
  const p = createPage(doc, api, fakeEnv());
  await p.show();
  await p.renderState({ running: false, started_at: 's', destinations: { ilconto: false, files: true }, results: [{ ...changed, key: 'bundled:example.example-gone', name: 'Gone' }] });
  await buttons(progressOf(byId).items[0])['Details of Gone'].click();
  assert.deepEqual(api.sent.at(-1), ['tab', { url: 'chrome-extension://ext/runner/adapter-details.html?id=example.example-gone' }]);
  // Without a connection's address, "Il Conto".
  const none = dom();
  const quiet = createPage(none.doc, fakeApi(), fakeEnv());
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
    const p = createPage(doc, api, fakeEnv());
    await p.show();
    await p.renderState(ended(changed));
    await settle();
    const [line] = progressOf(byId).items;
    assert.deepEqual(said(line), ["Example Bank's site changed, so its site script can't read it: exporting it again fails the same way until the site script is updated.", "Its site script is one of the extension's own: the fixed version comes with an update of the extension."]);
    assert.deepEqual(names(line), ['Report it', 'Details of Example Bank']);
    assert.equal(buttons(line)['Report it'].attrs['aria-label'], "Report it: tell Example Bank's maintainers its site changed");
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
    const p = createPage(doc, api, fakeEnv());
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
    const p = createPage(doc, fakeApi({ connected: true }), fakeEnv());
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
  const p = createPage(doc, api, fakeEnv());
  await p.show();
  await p.renderState(ended(stopped));
  await settle();
  const [line] = progressOf(byId).items;
  const inSight = line.children.filter((c) => /be-error/.test(c.className || '')).map((c) => c.textContent);
  assert.deepEqual(inSight, ["Example Bank's site script tried to send Il Conto something that looked like your sign-in token, so the extension stopped the run and sent nothing. This is the site script's bug, not yours: report it. Where: transactions[3].description."]);
  assert.ok(Object.keys(buttons(line)).includes('Report it'));
  assert.equal(buttons(line)['Report it'].attrs['aria-label'], "Report it: tell Example Bank's maintainers the extension stopped its site script");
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
  const q = createPage(other.doc, quiet, fakeEnv());
  await q.show();
  await q.renderState(ended({ ...stopped, stopped: 'host_not_declared', field: null, detail: [I18n.coded('run_stopped_host', { name: 'Example Bank' })] }));
  await settle();
  assert.equal(Object.keys(buttons(progressOf(other.byId).items[0])).includes('Report it'), false);
  const third = dom();
  const p3 = createPage(third.doc, api, fakeEnv());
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
    sent_line: I18n.coded('run_sent', { parts: I18n.list([I18n.coded('run_sent_balances', { n: 2, parts: I18n.list([I18n.coded('run_sent_balances_kept', { n: 2 })], 'run_list_comma') })], 'run_list_semicolon') }),
    send_error: I18n.coded('error_server_signed_out'),
    notice: I18n.list([I18n.coded('run_notice_tried', { hosts: 'evil.example' })]),
  };
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const p = createPage(doc, fakeApi({ connected: true }), { ...fakeEnv(), language: () => lang });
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
    const p = createPage(doc, api, { ...fakeEnv(), language: () => lang });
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
    const p = createPage(doc, fakeApi({ connected: true }), fakeEnv());
    await p.show();
    await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [result] });
    assert.equal(buttons(progressOf(byId).items[0])['Open your Inbox'], undefined);
  }
  // No Il Conto connected any more: no address to go to.
  const { byId, doc } = dom();
  const p = createPage(doc, fakeApi(), fakeEnv());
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
    const p = createPage(doc, api, { ...fakeEnv(), language: () => lang });
    await p.show();
    await p.renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: false }, results: [finished('failed', 'https://other.example/imports?run=sr-1')] });
    const review = buttons(progressOf(byId).items[0])[I18n.say(lang, 'sources_review_in_ilconto')];
    assert.equal(review.attrs.lang, lang);
    assert.equal(review.attrs['aria-label'], I18n.say(lang, 'sources_review_in_ilconto_label', { name: 'Example Bank' }));
    // Its name starts with the words it shows (WCAG 2.5.3, axe's label-content-name-mismatch).
    assert.ok(review.attrs['aria-label'].startsWith(review.textContent), review.attrs['aria-label']);
    // The Il Conto the run went to, even once another is connected.
    await review.click();
    assert.deepEqual(api.sent.at(-1), ['tab', { url: 'https://other.example/imports?run=sr-1' }]);
  }
  // Still running or waiting for a sign-in, or nowhere to go: none.
  for (const result of [finished('running', 'https://money.example/import?run=r'), finished('waiting', 'https://money.example/import?run=r'), finished('complete', null), { ...finished('complete', null), review_url: undefined }]) {
    const { byId, doc } = dom();
    const p = createPage(doc, fakeApi({ connected: true }), fakeEnv());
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
    const p = createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    const bank = choiceOf(byId, 'bundled:example.example-bank');
    const broker = choiceOf(byId, 'bundled:example.example-broker');
    assert.deepEqual([bank.box.checked, bank.why.textContent, broker.why.textContent], [true, I18n.say(lang, 'sources_add_why_account'), I18n.say(lang, 'sources_add_why_account')]);
    // The bank's first day said under its start page; the broker's (everything) not.
    assert.deepEqual([bank.page.children.length, bank.page.children[2].textContent, bank.page.children[2].attrs.lang], [3, I18n.say(lang, 'sources_add_starts', { day: '2026-12-01' }), lang]);
    assert.equal(broker.page.children.length, 2);
    // Added with no first day of the person's: Il Conto's day is asked again when it runs, never kept as a bound (it goes stale).
    tickChoice(broker, false);
    await byId['be-src-add'].click();
    assert.deepEqual(api.sent.filter((m) => m.action === 'export-source-add').at(-1), { action: 'export-source-add', adapter: { kind: 'bundled', id: 'example.example-bank' }, url: 'https://bank.example/', from: '' });
    tickChoice(choiceOf(byId, 'bundled:example.example-broker'), true);
    await byId['be-src-add'].click();
    assert.equal(api.sent.filter((m) => m.action === 'export-source-add').at(-1).from, '');
  }
  // A day under Change the start wins.
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.answers['export-choices'] = (m) => [{ kind: 'bundled', id: 'example.example-bank', name: 'Example Bank', url: 'https://bank.example/', ...(m.suggest ? { why: 'account', from: '2026-12-01' } : {}) }];
  const p = createPage(doc, api, fakeEnv());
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
    const p = createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    const bank = choiceOf(byId, 'bundled:example.example-bank');
    assert.deepEqual([bank.box.checked, bank.why.textContent], [true, I18n.say(lang, 'sources_add_why_yours', { day: '2026-12-01' })]);
    assert.equal(byId['be-src-add'].textContent, I18n.plural(lang, 'sources_add_n', 1));
    const stop = buttons(bank.item)[I18n.say(lang, 'sources_add_stop')];
    await stop.click();
    assert.deepEqual(api.sent.filter((m) => m.action === 'export-adapter-stop'), [{ action: 'export-adapter-stop', id: 'example.example-bank' }]);
    // Said, with an Undo focused; no longer ticked, listed with the stopped.
    const undoWords = I18n.say(lang, 'sources_add_stop_undo', { name: 'Example Bank' });
    assert.equal(byId['be-status'].textContent, `${I18n.say(lang, 'sources_add_stopped_done', { name: 'Example Bank' })}  ${undoWords}`);
    const undo = buttons(byId['be-status'])[undoWords];
    assert.deepEqual([focused.at, undo.attrs.lang], [undo, lang]);
    assert.equal(choiceOf(byId, 'bundled:example.example-bank').box.checked, false);
    assert.equal(byId['be-src-add'].disabled, true);
    // Undo: Il Conto's way back, the bank yours again, ticked; nothing said.
    await undo.click();
    assert.deepEqual(api.sent.filter((m) => m.action === 'export-adapter-again'), [{ action: 'export-adapter-again', id: 'example.example-bank' }]);
    assert.equal(byId['be-status'].children.length, 0);
    assert.equal(choiceOf(byId, 'bundled:example.example-bank').box.checked, true);
    // "Suggest again" from "Stopped suggesting (1)": said.
    const again = buttons(byId['be-add-list'])[I18n.say(lang, 'sources_add_again')];
    await again.click();
    assert.equal(byId['be-status'].textContent, I18n.say(lang, 'sources_add_again_done', { name: 'Example Broker' }));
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
    const p = createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    // A source already: folded, and nothing asked, of the background or Il Conto, nothing drawn; nor when the sources change.
    assert.equal(byId['be-add'].open, false);
    await p.loadSources();
    assert.deepEqual(api.sent.filter((m) => m.action === 'export-choices'), []);
    assert.deepEqual([itemsOf(byId).length, byId['be-src-add'].textContent], [0, '']);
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
    assert.equal(byId['be-status'].textContent, I18n.plural(lang, 'sources_added_n', 2));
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
    // Those added said, then the refusal, in the page's one status region.
    assert.equal(api.sources.at(-1).key, 'community:local.my-bank');
    assert.deepEqual([byId['be-status'].textContent, byId['be-status'].className], [`${I18n.plural(lang, 'sources_added_n', 1)} the page must be on bank.example`, 'be-status error']);
    // The first refused: nothing added, the refusal said, the day kept.
    const adds = api.sent.filter((m) => m.action === 'export-source-add').length;
    byId['be-src-from'].value = '2026-10-01';
    await byId['be-src-add'].click();
    assert.equal(api.sent.filter((m) => m.action === 'export-source-add').length, adds + 1);
    assert.deepEqual([byId['be-status'].textContent, byId['be-src-from'].value], ['the page must be on bank.example', '2026-10-01']);
    // Refreshed while open, as the sources change: asked again with the window.
    const asked = () => api.sent.filter((m) => m.action === 'export-choices').length;
    const open = asked();
    await p.loadSources();
    assert.deepEqual([asked(), api.sent.filter((m) => m.action === 'export-choices').at(-1)], [open + 1, { action: 'export-choices', suggest: true, windowId: 7 }]);
    // Folded: nothing asked any more, whatever changes, until it opens again.
    byId['be-add'].open = false;
    await Promise.all(byId['be-add'].listeners.toggle.map((fn) => fn()));
    await p.loadSources();
    await p.loadChoices();
    assert.equal(asked(), open + 1);
  }
  // Where the browser has no windows: none said.
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  const p = createPage(doc, api, fakeEnv());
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
    const p = createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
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
    assert.equal(byId['be-status'].textContent, `${I18n.plural(lang, 'sources_removed_n', 2)}  ${undoWords}`);
    const undo = buttons(byId['be-status'])[undoWords];
    assert.equal(focused.at, undo);
    await undo.click();
    // The last removed back first, so each takes its own place.
    assert.deepEqual(restored, ['bundled:c.three', 'bundled:a.one']);
    assert.equal(byId['be-status'].children.length, 0);
    // A ticked source removed by its own Remove leaves the count.
    const box = pickOf(byId['be-src-list'].children[0]);
    box.checked = true;
    for (const fn of box.listeners.change) fn();
    await removeOf(byId['be-src-list'], 'b.two', lang).click();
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
    const p = createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    const name = api.sources[0].name;
    await removeOf(byId['be-src-list'], name, lang).click();
    assert.deepEqual(byId['be-src-list'].children, []);
    const words = wordsOf(lang);
    assert.equal(byId['be-status'].textContent, `${words.removed(name)}  ${words.undo(name)}`);
    const undo = buttons(byId['be-status'])[words.undo(name)];
    assert.equal(focused.at, undo, 'the focus on Undo');
    assert.equal(undo.attrs.lang, lang);
    await undo.click();
    assert.equal(restored, 'bundled:example.example-bank');
    assert.equal(byId['be-src-list'].children.length, 1);
    assert.equal(byId['be-status'].children.length, 0);
  }
  // Nothing listed: Export all says where sources come from; a source's own Run never does.
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const api = fakeApi({ connected: true });
    api.answers['export-state'] = () => ({ running: false, destinations: null, results: [] });
    const p = createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    await byId['be-export-all'].click();
    assert.deepEqual([byId['be-status'].textContent, byId['be-status'].children[0].lang], [I18n.say(lang, 'sources_no_sources'), lang]);
    p.said('');
    await p.exportThese(['bundled:example.example-bank']);
    assert.equal(byId['be-status'].textContent, '');
  }
});

test('the list is drawn again only when it changed: a button keeps its node (and focus), a typed page its text', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  api.sources.push(listedSource('example.example-bank'));
  const p = createPage(doc, api, fakeEnv());
  await p.show();
  // "Add sources" open: its list drawn (a closed one asks nothing).
  byId['be-add'].open = true;
  await Promise.all(byId['be-add'].listeners.toggle.map((fn) => fn()));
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

test("Your Il Conto, in the page's words: not connected, then connected to its address with Disconnect; the sources' rows not drawn again when only the connection changed", async () => {
  for (const lang of ['en', 'fr']) {
    const { byId, doc } = dom();
    const api = fakeApi();
    api.sources.push(listedSource('example.example-bank'));
    const p = createPage(doc, api, { ...fakeEnv(), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    assert.deepEqual([byId['be-ic-state'].textContent, byId['be-ic-state'].attrs.lang, byId['be-ic-connect'].hidden, byId['be-ic-disconnect'].hidden], [I18n.say(lang, 'sources_not_connected'), lang, false, true]);
    const row = byId['be-src-list'].children[0];
    api.serverState = { connected: true, url: 'https://money.example', pending: null };
    await p.loadServer();
    assert.deepEqual([byId['be-ic-state'].textContent, byId['be-ic-connect'].hidden, byId['be-ic-disconnect'].hidden], [I18n.say(lang, 'sources_connected', { url: 'https://money.example' }), true, false]);
    assert.equal(byId['be-src-list'].children[0], row, 'the row as it was');
    // Its last exports, in the page's words.
    assert.equal(page.lastText({ ilconto: '2026-11-24T10:00:00Z', files: '2026-11-25T10:00:00Z' }, I18n.words(lang)), I18n.say(lang, 'sources_last_both', { ilconto: '2026-11-24', files: '2026-11-25' }));
    assert.equal(page.lastText({ ilconto: null, files: '2026-11-25T10:00:00Z' }), 'Last saved as files 2026-11-25');
    assert.equal(page.lastText({ ilconto: '2026-11-24T10:00:00Z', files: null }), 'Last sent to Il Conto 2026-11-24');
  }
});

test('the page asks for the browser\'s permission first: refused, said in its words; a background that says nothing, in its words', async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ granted: false });
  const p = createPage(doc, api, { ...fakeEnv(), language: () => 'fr' });
  await p.show();
  byId['be-ic-url'].value = 'https://money.example';
  await byId['be-ic-go'].click();
  assert.equal(byId['be-status'].textContent, I18n.say('fr', 'sources_permission', { origin: 'https://money.example' }));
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
  const p = createPage(doc, api, fakeEnv());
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
  const other = createPage(bare.doc, fakeApi(), fakeEnv());
  await other.show();
  assert.equal(bare.byId['be-ic-go'].className, 'be-action-btn primary');
  assert.deepEqual(other.renderSteps(), { connect: false, add: false, update: false, sources: 0 });
});

test("Export all's choice of where it sends: one for the panel and the sources page, kept as chosen, To Il Conto only while connected (the usability review of 2026-12-11)", async () => {
  const { byId, doc } = dom();
  const api = fakeApi({ connected: true });
  let kept = { ilconto: true, files: false };
  const changed = [];
  const p = createPage(doc, api, { ...fakeEnv(), outputs: { get: () => kept, set: (o) => { kept = o; }, onChange: (fn) => changed.push(fn) } });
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
  // Not connected: To Il Conto off, whatever was kept, and files then (nothing else).
  api.serverState = { connected: false, url: null, pending: null };
  kept = { ilconto: true, files: false };
  await p.loadServer();
  assert.deepEqual([byId['be-to-ilconto'].checked, byId['be-to-files'].checked, byId['be-ex-goes'].textContent], [false, true, 'It goes to files on this computer.']);
  assert.deepEqual([page.outputsOf(null, true), page.DEFAULT_OUTPUTS], [{ ilconto: true, files: false }, { ilconto: true, files: false }]);
  assert.deepEqual(page.outputsOf({ ilconto: true, files: false }, true), { ilconto: true, files: false });
  assert.deepEqual(page.outputsOf(null, false), { ilconto: false, files: true }, 'files while not connected, the only place then');
  // Nothing kept yet, connected: To Il Conto alone (the user's decision of 2026-12-23, ADR-1005 decision 14).
  const fresh = dom();
  const q = createPage(fresh.doc, fakeApi({ connected: true }), fakeEnv());
  await q.loadServer();
  assert.deepEqual([fresh.byId['be-to-ilconto'].checked, fresh.byId['be-to-files'].checked, fresh.byId['be-ex-goes'].textContent], [true, false, 'It goes to Il Conto.']);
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
    const p = createPage(doc, api, { ...env, now: () => Date.parse('2026-12-19T12:00:00Z'), pagesUi: { ...pagesUi, languageOf: () => lang }, language: () => lang });
    await p.show();
    const [store, bank] = byId['be-src-list'].children;
    const day = I18n.words(lang)('sources_unsent', { day: lang === 'en' ? 'Dec 19' : '19 déc.' });
    // Its row in Settings: what waits (Send again is on the panel's screen, where exports run).
    assert.ok(store.textContent.includes(day), store.textContent);
    assert.ok(bank.textContent.includes(I18n.say(lang, 'sources_start_store_imported', { day: lang === 'en' ? 'Nov 27' : '27 nov.', store: 'Example Bank' })), bank.textContent);
    const again = p.sendAgainButton({ key: 'bundled:example.example-store', name: 'Example Store' });
    assert.deepEqual([again.textContent, again.attrs.lang], [I18n.say(lang, 'sources_send_again', { name: 'Example Store' }), lang]);
    await again.click();
    assert.deepEqual(plain(api.sent.find((m) => m.action === 'export-send-again')), { action: 'export-send-again', key: 'bundled:example.example-store' });
    assert.equal(p.unsentNote(unsent).textContent, day);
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
  const p = createPage(dom().doc, fakeApi({ connected: true }), { ...fakeEnv(), now: () => Date.parse('2026-12-19T12:00:00Z'), outputs: undefined });
  // What it gives "On this site": where a store's first export starts, and Export all's choice.
  assert.deepEqual(p.startText({ day: '2026-11-27', basis: 'order' }, 'Amazon.ca'), ['From Nov 27, a week before your newest Amazon.ca order in Il Conto', 'sources_start_store']);
  assert.equal(p.outputs.get(), null);
  // Another year's day says its year.
  assert.equal(p.startText({ day: '2025-11-27', basis: 'order' }, 'Amazon.ca')[0], 'From Nov 27, 2025, a week before your newest Amazon.ca order in Il Conto');
});

test("a result's buttons are named with the words they show first (WCAG 2.5.3, axe's label-content-name-mismatch), in the six languages", () => {
  const pairs = [
    ['sources_review_in_ilconto', 'sources_review_in_ilconto_label'],
    ['sources_changed_report', 'sources_changed_report_label'],
    ['sources_changed_report', 'sources_stopped_report_label'],
    ['sources_go_tab', 'sources_go_tab_label'],
    ['sources_skip_one', 'sources_skip_label'],
  ];
  for (const lang of ['en', 'fr', 'it', 'de', 'es', 'pt']) {
    for (const [shown, named] of pairs) {
      const name = I18n.say(lang, named, { name: 'Example Bank' });
      assert.ok(name.toLowerCase().startsWith(I18n.say(lang, shown).toLowerCase()), `${lang} ${named}: ${name}`);
    }
  }
});
