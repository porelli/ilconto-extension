// The export page (runner/export-page.js): connecting to Il Conto, the
// sources, "Export all" followed to its end, each source's end and what the
// person may do next, and "Save files", on a small fake DOM.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { inBrowser, load, plain, tick } from './helpers/runner.mjs';
import './helpers/source-pages.mjs';

const page = load('runner/export-page.js');
const server = load('runner/ilconto.js');

const IDS = ['be-ic-state', 'be-ic-connect', 'be-ic-url', 'be-ic-go', 'be-ic-pending', 'be-ic-code', 'be-ic-open', 'be-ic-cancel', 'be-ic-disconnect',
  'be-src-empty', 'be-src-list', 'be-src-choice', 'be-src-url', 'be-src-from', 'be-src-add', 'be-to-ilconto', 'be-to-files', 'be-export-all', 'be-ex-state', 'be-results', 'be-ex-status', 'be-network-host',
  'be-again', 'be-again-text', 'be-again-yes', 'be-again-no'];

/** Just enough DOM: elements by id, children (and their parent), text, events, the body. */
function dom() {
  const make = (tag = 'div') => {
    const el = {
      tag, children: [], hidden: false, disabled: false, checked: false, value: '', className: '', listeners: {}, removed: false,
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
      appendChild: (kid) => el.children.push(kid),
      addEventListener: (type, fn) => { (el.listeners[type] ||= []).push(fn); },
      click: () => Promise.all((el.listeners.click || []).map((fn) => fn())),
      remove: () => { el.removed = true; },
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
  const body = make('body');
  return { byId, body, focused, doc: { getElementById: (id) => byId[id], createElement: make, body } };
}

/** Every button under `el`, by its text. */
function buttons(el) {
  const out = {};
  const walk = (node) => {
    if (node.tag === 'button') out[node.textContent] = node;
    for (const kid of node.children || []) walk(kid);
  };
  walk(el);
  return out;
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
  { key: 'bundled:example.example-bank', name: 'Example Bank', status: 'signed_out', message: 'Signed out of the site: sign in there, then export it again.', files: 0, sent_line: null, send_error: null, notice: null },
  { key: 'bundled:example.example-broker', name: 'Example Broker', status: 'complete', message: 'Read 3 transactions.', files: 2, sent_line: 'Sent to Il Conto: 3 rows.', send_error: null, notice: 'During this run, something on the page tried to reach evil.example. It was blocked.' },
  { key: 'bundled:example.example-store', name: 'Example Store', status: 'complete', message: 'Read 2 receipts.', files: 1, sent_line: null, send_error: 'your Il Conto signed the extension out', notice: null },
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
      sources.push({ key: `${m.adapter.kind}:${m.adapter.id}`, name: m.adapter.id, url: m.url, last: { ilconto: null, files: null } });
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
      if (exportPolls === 2) return { running: true, started_at: 's', destinations: { ilconto: true, files: true }, results: [{ ...RESULTS[0], status: 'running' }, { ...RESULTS[1], status: 'waiting', files: 0 }] };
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
          return { ok: false, error: { message: error.message } };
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
    /** Runs the timers set so far, in order. */
    async run() {
      const due = timers.splice(0);
      for (const t of due) await t.fn();
    },
  };
}

test('when a source was last exported, and a file as bytes', () => {
  assert.equal(page.lastText({ ilconto: null, files: null }), 'Not exported yet');
  assert.equal(page.lastText({ ilconto: '2026-11-24T10:00:00Z', files: null }), 'Last sent to Il Conto 2026-11-24');
  assert.equal(page.lastText({ ilconto: null, files: '2026-11-20T10:00:00Z' }), 'Last saved as files 2026-11-20');
  assert.equal(page.lastText({ ilconto: '2026-11-24T10:00:00Z', files: '2026-11-20T10:00:00Z' }), 'Last sent to Il Conto 2026-11-24, saved as files 2026-11-20');
  assert.deepEqual([...page.bytesOf({ text: 'é' })], [0xc3, 0xa9]);
  assert.deepEqual([...page.bytesOf({ base64: Buffer.from([1, 2]).toString('base64') })], [1, 2]);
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

test('sources: added from the choices with their page, listed, exported alone, exported everything again, removed', async () => {
  const { byId, doc, focused } = dom();
  const api = fakeApi({ connected: true });
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  await p.show();
  assert.equal(byId['be-src-empty'].hidden, false);
  assert.equal(byId['be-src-url'].value, 'https://bank.example/');
  byId['be-src-choice'].value = '1';
  for (const fn of byId['be-src-choice'].listeners.change) fn();
  assert.equal(byId['be-src-url'].value, 'https://www.store.example/');
  byId['be-src-url'].value = 'https://www.store.example/orders';
  byId['be-src-from'].value = '2026-10-01';
  await byId['be-src-add'].click();
  assert.deepEqual(api.sent.find((m) => m.action === 'export-source-add'), { action: 'export-source-add', adapter: { kind: 'bundled', id: 'example.example-store' }, url: 'https://www.store.example/orders', from: '2026-10-01' });
  assert.equal(byId['be-src-from'].value, '');
  assert.equal(byId['be-src-empty'].hidden, true);
  assert.equal(byId['be-src-list'].children.length, 1);
  assert.match(byId['be-src-list'].children[0].textContent, /https:\/\/www\.store\.example\/orders · Not exported yet/);
  const b = buttons(byId['be-src-list']);
  byId['be-to-ilconto'].checked = true;
  await b['Export example.example-store'].click();
  assert.deepEqual(api.sent.find((m) => m.action === 'export-all'), { action: 'export-all', ilconto: true, files: true, keys: ['bundled:example.example-store'] });
  // "Export everything again": asked first, Cancel forgets nothing; confirmed, the source's last exports go.
  api.sources[0].last = { ilconto: '2026-11-24T10:00:00Z', files: null };
  api.sources[0].from = '2026-10-01';
  await b['Export everything again from example.example-store'].click();
  assert.equal(byId['be-again'].hidden, false);
  assert.equal(focused.at, byId['be-again-yes']);
  assert.equal(byId['be-again-text'].textContent, page.againText('example.example-store', '2026-10-01'));
  assert.match(page.againText('X', null), /^The next export of X reads and sends its whole history again, from as far back as the site goes\. Il Conto drops the rows it already has/);
  await byId['be-again-no'].click();
  assert.equal(byId['be-again'].hidden, true);
  assert.equal(api.sent.some((m) => m.action === 'export-source-again'), false);
  await b['Export everything again from example.example-store'].click();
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
  await buttons(byId['be-src-list'])['Remove example.example-store'].click();
  assert.equal(byId['be-src-list'].children.length, 0);
  // No choices left: nothing to add.
  api.answers['export-choices'] = () => [];
  await p.loadSources();
  assert.equal(byId['be-src-add'].disabled, true);
  assert.equal(byId['be-src-url'].value, '');
});

test('Export all: followed to its end, each source said, sign in and export again, files saved as each ends', async () => {
  const { byId, doc, body } = dom();
  const api = fakeApi({ connected: true });
  const env = fakeEnv();
  const p = page.createPage(doc, api, env);
  await p.show();
  await byId['be-export-all'].click();
  assert.deepEqual(api.sent.find((m) => m.action === 'export-all'), { action: 'export-all', ilconto: false, files: true });
  assert.equal(byId['be-ex-state'].textContent, 'Exporting: 0 of 2 done.');
  assert.equal(byId['be-export-all'].disabled, true);
  assert.deepEqual(env.timers.map((t) => t.ms), [page.FOLLOW_MS]);
  // A second click while it is followed asks nothing more of the state.
  const asked = api.sent.filter((m) => m.action === 'export-state').length;
  await byId['be-export-all'].click();
  assert.equal(api.sent.filter((m) => m.action === 'export-state').length, asked);
  await env.run();
  assert.equal(byId['be-ex-state'].textContent, 'Done: 3 sources.');
  assert.equal(byId['be-export-all'].disabled, false);
  const [bank, broker, store] = byId['be-results'].children;
  assert.match(bank.textContent, /^Example Bank: signed out Signed out of the site/);
  assert.match(broker.textContent, /Sent to Il Conto: 3 rows\. During this run, something on the page tried to reach evil\.example/);
  assert.match(store.textContent, /Not sent to Il Conto: your Il Conto signed the extension out/);
  // The files of each source that has some were saved, once: three downloads.
  const downloads = body.children.map((a) => [a.download, a.href, a.removed]);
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
  assert.equal(body.children.length, 3, 'not saved again');
  // Another page, opened once they were saved: not saved again either.
  const other = dom();
  await page.createPage(other.doc, api, fakeEnv()).renderState({ running: false, started_at: 's', destinations: { ilconto: true, files: true }, results: RESULTS.map((r) => ({ ...r, saved: true })) });
  assert.equal(other.body.children.length, 0);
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
  assert.deepEqual(Object.keys(buttons(broker)), ["Save Example Broker's files"]);
  await buttons(broker)["Save Example Broker's files"].click();
  assert.equal(body.children.length, 5);
  assert.deepEqual(Object.keys(buttons(store)), ['Export Example Store again', "Save Example Store's files"]);
  // A state without files to save, and none at all.
  await p.renderState({ running: false, destinations: { ilconto: true, files: false }, results: [RESULTS[1]] });
  assert.equal(body.children.length, 5);
  await p.renderState({ running: false, destinations: null, results: [] });
  assert.equal(byId['be-ex-state'].textContent, '');
  await p.renderState({ running: false, destinations: null, results: [{ ...RESULTS[1], message: '', sent_line: null, notice: null }] });
  assert.equal(byId['be-ex-state'].textContent, 'Done: 1 source.');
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
  const ctx = inBrowser(['vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js', 'runner/ilconto.js', 'runner/export-page.js'], {
    document: doc,
    chrome: api,
    Blob: class { constructor(parts) { this.parts = parts; } },
    URL: Object.assign(function (...args) { return new URL(...args); }, { createObjectURL: (b) => { created.push(b); return 'blob:x'; }, revokeObjectURL: (u) => revoked.push(u) }),
  });
  await tick();
  await tick();
  assert.match(byId['be-ic-state'].textContent, /^Connected to https:\/\/money\.example/);
  assert.deepEqual(plain(api.sent[0]), { action: 'ilconto-state' });
  assert.equal(typeof ctx.IlContoExportPage.saveFiles, 'function');
  assert.equal(await ctx.IlContoExportPage.saveFiles('bundled:example.example-store'), 1);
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
  const broker = { ...RESULTS[1], status: 'running', files: 0, sent_line: null, notice: null };
  await p.renderState(running([bank, broker]));
  const [bankLine, brokerLine] = byId['be-results'].children;
  const signIn = buttons(bankLine)['Sign in to Example Bank'];
  // Polled again, the broker still running (its progress moved): nothing drawn again.
  await p.renderState(running([{ ...bank }, { ...broker, progress: { step: 'next' } }]));
  assert.equal(byId['be-results'].children[0], bankLine);
  assert.equal(byId['be-results'].children[1], brokerLine);
  // The broker ended: its line alone is new; the bank's "Sign in" is the same button.
  await p.renderState(running([{ ...bank }, { ...broker, status: 'complete', message: 'Read 3 transactions.' }]));
  assert.equal(byId['be-results'].children[0], bankLine);
  assert.equal(buttons(byId['be-results'].children[0])['Sign in to Example Bank'], signIn);
  assert.notEqual(byId['be-results'].children[1], brokerLine);
  assert.match(byId['be-results'].children[1].textContent, /Example Broker: complete Read 3 transactions\./);
  assert.equal(brokerLine.parent, undefined, 'the old line is gone');
  // Another export, of other sources: the list drawn again.
  await p.renderState(running([{ ...RESULTS[2] }]));
  assert.equal(byId['be-results'].children.length, 1);
  assert.match(byId['be-results'].children[0].textContent, /^Example Store/);
  await p.renderState(running([{ ...RESULTS[1] }]));
  assert.match(byId['be-results'].children[0].textContent, /^Example Broker/);
});

test("Network, under the log: the runs of the export's adapters from its start, one part each when several ran", async () => {
  const { doc } = dom();
  const api = fakeApi({ connected: true });
  const asked = [];
  const network = { select: (fn, empty) => asked.push({ fn, empty }) };
  const runsOf = (kept, ids, since) => ({ kept, ids, since });
  const p = page.createPage(doc, api, { ...fakeEnv(), network, runsOf });
  await p.renderState({ running: false, started_at: null, destinations: null, results: [] });
  assert.equal(asked[0].empty, page.NO_EXPORT);
  assert.deepEqual(asked[0].fn('K'), { kept: 'K', ids: [], since: null });
  await p.renderState({ running: true, started_at: '2026-11-25T10:00:00.000Z', destinations: { ilconto: false, files: false }, results: [{ ...RESULTS[0], status: 'waiting' }, { ...RESULTS[1], key: 'recipe:example.recipe', status: 'running' }] });
  assert.equal(asked[1].empty, page.NOT_RUN);
  assert.deepEqual(asked[1].fn('K'), { kept: 'K', ids: ['example.example-bank', 'example.recipe'], since: '2026-11-25T10:00:00.000Z' });
  // Without a Network section (a page that has none), nothing to show it in.
  const bare = page.createPage(dom().doc, fakeApi({ connected: true }), fakeEnv());
  await bare.renderState({ running: false, started_at: null, destinations: null, results: [] });
  assert.equal(asked.length, 2);
});
