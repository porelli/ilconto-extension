// "Export all", "Export to Il Conto" and "Save files" (runner/export-all.js),
// over a fake runner and a fake Il Conto, with Il Conto's example adapters'
// expected outputs as the runs' reports (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { load, ROOT } from './helpers/runner.mjs';
import { pages as formats } from './helpers/source-pages.mjs';

const exporter = load('runner/export-all.js');
const I18n = globalThis.IlContoI18n;
/** A line the exporter gives, coded (runner/i18n.js), in English. */
const en = (v) => (v === null || v === undefined ? v : I18n.word('en', v));
/** A run's end, its detail in English. */
const worded = (x) => ({ ...x, detail: en(x.detail) });
const activity = load('runner/activity.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const EXAMPLES = path.join(ROOT, 'tests', 'fixtures', 'ilconto', 'adapters', 'examples');
const read = (name, file) => JSON.parse(fs.readFileSync(path.join(EXAMPLES, name, file), 'utf8'));
const BUNDLED = Object.fromEntries(['example-bank', 'example-broker', 'example-store'].map((n) => {
  const manifest = read(n, 'adapter.json');
  return [manifest.id, { manifest, file: `runner/adapters/${manifest.id}.js`, page: null }];
}));
const LOCAL = { manifest: { ...read('example-bank', 'adapter.json'), id: 'local.my-bank', name: 'My Bank' }, source: 'defineAdapter({})' };
const RECIPE = { domain: 'bank.example', bank: { name: 'Recipe Bank', version: '2.0.0', licence: 'CC0-1.0' }, recipe: JSON.stringify({ domains: ['bank.example'], kinds: {}, accounts: {} }), maintainer: { name: 'x' } };

/** The report a run of `id` gives: its example's expected outputs. */
function reportOf(adapter, outcome = 'complete') {
  const names = { 'example.example-bank': 'example-bank', 'example.example-broker': 'example-broker', 'example.example-store': 'example-store' };
  const id = adapter.kind === 'recipe' ? 'recipe.bank.example' : adapter.id;
  const expected = names[id] ? read(names[id], 'expected.json') : { result: { outcome: 'complete', accounts: [], refusals: [], counts: {} }, outputs: {}, files: [] };
  const version = adapter.kind === 'recipe' ? '2.0.0' : '1.0.0';
  return {
    adapter: { kind: adapter.kind, id, version },
    result: { ...expected.result, outcome },
    outputs: expected.outputs,
    files: expected.files.map((f) => ({ ...f, bytes: Buffer.from(f.id).toString('base64') })),
    progress: [],
    logs: [],
    notice: null,
    network: null,
  };
}

/** A run's domains as the runner keeps them (runner/activity.js), for adapter `id` of `manifest`: a page's read, a tracker blocked, two of its own requests. */
function networkOf(manifest) {
  const at = Date.parse('2026-11-24T10:00:00Z');
  const r = activity.createRecorder(manifest, { kind: 'bundled', id: manifest.id, version: manifest.version }, { now: () => at });
  const host = manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host)).find((h) => !h.startsWith('*.'));
  r.contacted(host, 'GET', at);
  r.blocked('tracker.example', 'GET', at, false);
  r.requested({ kind: 'fetch', method: 'GET', host, path: '/api/accounts?token=SYNTHETIC-QUERY', status: 200, size: 120 });
  r.requested({ kind: 'fetch', method: 'GET', host, path: '/api/accounts/chq-1001/transactions', status: 200, size: 2400 });
  r.end({ outcome: 'complete' });
  return r.snapshot();
}

/** Until `fn()` is true, the exporter's promises let run in between (a bounded number of turns). */
async function until(fn) {
  for (let i = 0; i < 1000 && !fn(); i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(fn(), 'never came');
}

/** The exporter over fakes: `ends` maps an adapter id to its run's report (or a function of the request). */
function world({ ends = {}, connected = true, server = {} } = {}) {
  const kept = {};
  const runs = [];
  const sent = [];
  const opened = [];
  // The tabs a sign-in opened, brought to the front, and the banners shown on them (ADR-1351).
  const signIns = [];
  const fronted = [];
  const banners = [];
  let exports = 0;
  let clock = Date.parse('2026-11-24T10:00:00Z');
  const runner = {
    current: null,
    async start(request, onProgress) {
      runs.push(request);
      onProgress({ step: 'reading' });
      const end = ends[request.adapter.id || 'recipe'];
      if (typeof end === 'function') return end(request);
      return end || reportOf(request.adapter);
    },
  };
  // As an Il Conto without `network.navigation` refuses a request of that kind, and the report with it (ADR-1228, amended 2026-12-01).
  const refusesNavigation = async (report) => {
    const navigated = report && (report.requests || []).some((q) => q.kind === 'navigation');
    if (navigated && !(fakeServer.capabilities ? await fakeServer.capabilities() : []).includes('network.navigation')) {
      throw Object.assign(new Error('Il Conto answered 400: unknown variant `navigation`'), { code: 'invalid_body', field: 'network_report' });
    }
  };
  const fakeServer = {
    state: async () => ({ connected }),
    // Today's Il Conto: it takes the provenance's countries.
    capabilities: async () => ['import.provenance.countries', 'network.blocked_writes'],
    async reviewBatch(batch) {
      sent.push(['batch', batch]);
      // As an Il Conto without `network.own_files` refuses the kind, and the whole batch with it (live, 2026-11-29).
      const kinds = batch.network_report ? batch.network_report.contacted.map((c) => c.what.kind) : [];
      if (kinds.includes('own_files') && !(fakeServer.capabilities ? await fakeServer.capabilities() : []).includes('network.own_files')) {
        throw Object.assign(new Error('Il Conto answered 400: unknown variant `own_files`'), { code: 'invalid_body' });
      }
      await refusesNavigation(batch.network_report);
      const n = batch.records.length;
      // A big batch answers its counts (ADR-1051); a small one only its summary, as an older Il Conto does.
      const counts = n > 20 ? { counts: { new: 1, duplicates: n - 3, refused: 0, unmapped: 0, waiting: 2, waiting_because: ['flagged', 'mystery'] } } : {};
      return {
        ...counts,
        accepted: false,
        summary: { inserted: 0, duplicates: 0, attached: 0, replaced: 0, held: n, invalid: 0, forbidden: 0, review: 0 },
        results: [],
        balances: { kept: batch.balances.length, results: batch.balances.map((_, index) => ({ index, status: index === 0 && batch.balances.length > 2 ? 'invalid' : 'kept' })) },
        review_run_id: n > 20 ? 'run-r' : null,
        run_id: n > 20 ? 'run-c' : null,
        source_run_id: `source-${sent.length}`,
      };
    },
    async grants(body) {
      sent.push(['grants', body]);
      return { grants_added: 2, grants_updated: 0, tranches_added: body.rows.length, tranches_updated: 0, tranches_unchanged: 0, tranches_missing: 0, invalid: 0, issues: [], unmapped_accounts: 1, run_id: 'run-g' };
    },
    async receipts(text, query) {
      sent.push(['receipts', JSON.parse(text), query]);
      return { source: 'store.example', run_id: 'run-s', added: 2, updated: 0, unchanged: 0, edited_here: 0, not_yours: 0, held: 0, refused: 0, receipts: [] };
    },
    async network(id, report) {
      sent.push(['network', id, report]);
      await refusesNavigation(report);
      return null;
    },
    ...server,
  };
  const env = {
    runner,
    server: fakeServer,
    formats,
    activity,
    runtime,
    recipes: runtime.recipes,
    bundled: async () => BUNDLED,
    community: { get: async (id) => (id === LOCAL.manifest.id ? LOCAL : undefined), all: async () => ({ [LOCAL.manifest.id]: LOCAL }) },
    local: { get: async (key) => ({ [key]: kept[key] }), set: async (values) => Object.assign(kept, structuredClone(values)) },
    now: () => clock,
    openTab: async (url) => opened.push(url),
    signInTab: async (url, active) => {
      signIns.push({ url, active });
      return { id: 100 + signIns.length };
    },
    front: async (tabId) => fronted.push(tabId),
    banner: async (tabId, words, retry = false, page = null) => banners.push([tabId, words === null ? null : en(words), ...(retry ? ['Run again'] : []), ...(page ? [`Open ${page}`] : [])]),
    // A page loaded in a tab at the person's press ("Open <page>").
    openIn: async (tabId, url) => opened.push([tabId, url]),
    sha256: async (text) => createHash('sha256').update(text).digest('hex'),
    uuid: () => {
      exports += 1;
      return `00000000-0000-4000-8000-${String(exports).padStart(12, '0')}`;
    },
  };
  return { env, kept, runs, sent, opened, signIns, fronted, banners, exporter: exporter.createExporter(env), tick: (ms) => { clock += ms; } };
}

async function withSources(w, ids = ['example.example-bank', 'example.example-broker', 'example.example-store']) {
  const pages = { 'example.example-bank': 'https://bank.example/accounts', 'example.example-broker': 'https://broker.example/portfolio', 'example.example-store': 'https://www.store.example/orders' };
  for (const id of ids) await w.exporter.add({ kind: 'bundled', id }, pages[id], id === 'example.example-store' ? '2026-10-01' : undefined);
}

test('the day a run starts from, the default page, what a report says', () => {
  assert.equal(exporter.sinceOf(null), undefined);
  assert.equal(exporter.sinceOf(null, '2026-10-01'), '2026-10-01');
  assert.equal(exporter.sinceOf('2026-11-24T10:00:00Z', '2026-10-01'), '2026-11-17');
  assert.equal(exporter.startPage({ hosts: ['*.bank.example', 'x'] }), 'https://bank.example/');
  // How a run ended: its status, its reason in the shared pages' codes, and only what the shared line can't say.
  const r = (result) => worded(exporter.ended({ result }, formats));
  assert.deepEqual(r({ outcome: 'complete', counts: { accounts: 2, balances: 0 } }), { status: 'complete', reason: null, detail: null });
  // A partial run: each account it didn't read by the name the run read for it (never its id), with what to do.
  assert.deepEqual(r({ outcome: 'partial', counts: { transactions: 3 }, accounts: [{ account_id: 'chq-1', reason: 'site_changed' }, { account_id: 'sav-2', reason: 'locked_out' }, { account_id: 'tfsa' }] }), {
    status: 'partial', reason: null, detail: 'Done, except: one of your accounts: the site no longer matches; one of your accounts: locked_out; one of your accounts.',
  });
  const named = { accounts: [{ account_id: 'tdk-c4', name: 'Visa (SYNTHETIC)' }, { account_id: 'tdk-b2', name: '  ' }, { account_id: 'other' }] };
  assert.deepEqual(worded(exporter.ended({ outputs: named, result: { outcome: 'partial', accounts: [{ account_id: 'tdk-c4', reason: 'open the card in EasyWeb first (click it on Accounts Overview), then run again.' }, { account_id: 'tdk-b2', reason: ' ' }] } }, formats)), {
    status: 'partial', reason: null, detail: 'Done, except: Visa (SYNTHETIC): open the card in EasyWeb first (click it on Accounts Overview), then run again; one of your accounts.',
  });
  assert.deepEqual(exporter.problemsOf({ result: { outcome: 'partial', accounts: [{ account_id: 'x', reason: '...' }] } }), [{ account: null, reason: null }]);
  assert.deepEqual(exporter.problemsOf({ outputs: {}, result: {} }), []);
  assert.deepEqual(r({ outcome: 'partial', counts: {}, accounts: [] }), { status: 'partial', reason: null, detail: null });
  assert.deepEqual(r({ outcome: 'partial', reason: 'timeout', counts: {} }), { status: 'partial', reason: 'timeout', detail: null });
  assert.deepEqual(r({ outcome: 'partial', reason: 'odd', accounts: [{ account_id: 'chq-1', reason: 'timeout' }] }), { status: 'partial', reason: null, detail: 'Done, except: one of your accounts: it took too long. Its site script said: odd.' });
  assert.deepEqual(r({ outcome: 'signed_out' }), { status: 'signed_out', reason: null, detail: null });
  assert.deepEqual(r({ outcome: 'signed_out', reason: 'auth_required' }), { status: 'signed_out', reason: 'auth_required', detail: null });
  assert.deepEqual(r({ outcome: 'signed_out', reason: 'no session' }), { status: 'signed_out', reason: null, detail: 'No session.' });
  assert.deepEqual(r({ outcome: 'site_changed', reason: 'step 2: accounts' }), { status: 'site_changed', reason: null, detail: 'The site script needs an update. Step 2: accounts.' });
  assert.deepEqual(r({ outcome: 'site_changed' }), { status: 'site_changed', reason: null, detail: 'The site script needs an update.' });
  assert.deepEqual(r({ outcome: 'failed', reason: 'timeout' }), { status: 'failed', reason: 'timeout', detail: null });
  assert.deepEqual(r({ outcome: 'failed' }), { status: 'failed', reason: null, detail: null });
  // The runner's own codes: in the shared words where they have some, with what to do in the extension's.
  // The extension stopped a site script that broke its rules (the operator's report of 2026-12-19): what it
  // tried, in plain words, as its bug; then where (a token's field, never its value) or what the check said.
  const BUG = "so the extension stopped the run and sent nothing. This is the site script's bug, not yours: report it.";
  const stopped = (result, name = 'Example Bank') => worded(exporter.ended({ adapter: { id: 'example.example-bank' }, result }, formats, name));
  // Named by the adapter's id when no name is given.
  const refused = (code, message) => stopped({ outcome: 'failed', reason: code, refusals: [{ code, message }] }, null);
  assert.deepEqual(stopped({ outcome: 'failed', reason: 'secret_in_output', refusals: [{ code: 'secret_in_output', message: 'transactions[412].description holds a token the adapter read' }] }), {
    status: 'failed', reason: null, stopped: 'secret_in_output', field: 'transactions[412].description',
    detail: `Example Bank's site script tried to send Il Conto something that looked like your sign-in token, ${BUG} Where: transactions[412].description.`,
  });
  assert.deepEqual(refused('host_not_declared', 'the guard blocked tracker.example'), {
    status: 'failed', reason: null, stopped: 'host_not_declared', field: null,
    detail: `example.example-bank's site script tried to reach a site its list of domains doesn't name, ${BUG} The extension's check said: the guard blocked tracker.example.`,
  });
  assert.deepEqual(stopped({ outcome: 'failed', reason: 'output_invalid' }), {
    status: 'failed', reason: null, stopped: 'output_invalid', field: null,
    detail: `Example Bank's site script tried to send Il Conto data it doesn't declare or that Il Conto can't read, ${BUG}`,
  });
  // A runner's refusal said in its own words; the shared code kept where the shared pages have one.
  const words = { code: 'write_blocked', message: 'x', word: 'error_write_blocked', params: { writes: 'POST bank.example/x' } };
  assert.deepEqual(stopped({ outcome: 'failed', reason: 'write_blocked', refusals: [words] }).reason, 'write_blocked');
  assert.match(stopped({ outcome: 'failed', reason: 'write_blocked', refusals: [words] }).detail, /^Example Bank's site script tried to send a request that could change something on the site, .* POST bank\.example\/x/);
  // Every code of the family has its words, in every language.
  for (const key of new Set(Object.values(exporter.STOPPED))) assert.ok(!en(I18n.coded(key, { name: 'X' })).includes('$'), key);
  assert.deepEqual(refused('user_scripts_off', 'allow user scripts on the adapters page first'), { status: 'failed', reason: 'unavailable', detail: 'Allow user scripts on the adapters page first.' });
  assert.deepEqual(r({ outcome: 'failed', reason: 'network' }), { status: 'failed', reason: 'unavailable', detail: "The site couldn't be reached: check the connection, then export it again." });
  assert.deepEqual(r({ outcome: 'failed', reason: 'tab_not_on_hosts' }), { status: 'failed', reason: 'unavailable', detail: 'Tab_not_on_hosts.' });
  assert.deepEqual(refused('paused', 'resume it from the toolbar button!'), { status: 'failed', reason: 'interrupted', detail: 'Resume it from the toolbar button!' });
  assert.deepEqual(r({ outcome: 'failed', reason: 'paused' }), { status: 'failed', reason: 'interrupted', detail: null });
  assert.deepEqual(stopped({ outcome: 'failed', reason: 'write_blocked' }), { status: 'failed', reason: 'write_blocked', stopped: 'write_blocked', field: null, detail: `Example Bank's site script tried to send a request that could change something on the site, which it doesn't declare, ${BUG}` });
  assert.deepEqual(r({ outcome: 'failed', reason: 'the tab closed' }), { status: 'failed', reason: null, detail: 'The tab closed.' });
  assert.deepEqual(r({ outcome: 'failed', reason: 'mystery' }), { status: 'failed', reason: null, detail: 'Its site script said: mystery.' });
  assert.deepEqual(worded(exporter.reasonOf(null, '  ', formats.REASONS)), { shared: null, detail: null });
  assert.deepEqual(worded(exporter.reasonOf(undefined, 'it stopped', formats.REASONS)), { shared: null, detail: 'It stopped.' });
  assert.deepEqual(worded(exporter.ended({ skipped: { message: 'paused by you in the extension' } }, formats)), { status: 'skipped', reason: null, detail: 'Paused by you in the extension.' });
  // Every code a row or a line is given is one the shared pages have words for.
  for (const code of ['paused', 'aborted', 'adapter_unknown', 'network', ...exporter.BY_ADAPTER_UPDATE]) {
    const { shared } = exporter.reasonOf(code, null, formats.REASONS);
    assert.ok(shared === null || formats.REASONS.includes(shared), code);
  }
  assert.equal(en(exporter.sentLine({ records: null, balances: 0, grants: null, receipts: null })), 'Nothing to send.');
  const records = (r) => ({ new: 0, duplicates: 0, refused: 0, unmapped: 0, waiting: 0, waiting_because: [], ...r });
  assert.equal(
    en(exporter.sentLine({ records: records({ new: 1, duplicates: 791, unmapped: 3, refused: 1 }), balances_sent: 2, balances: 2, grants: { grants_added: 1, grants_updated: 2, unmapped_accounts: 0 }, receipts: { added: 1, updated: 0, unchanged: 3 } })),
    'Sent to Il Conto: 1 new, 791 already imported, 0 waiting for review, 3 need an account in Il Conto, 1 refused; 2 balances sent: 2 kept; grants: 1 added, 2 updated; receipts: 1 added, 0 updated, 3 unchanged.',
  );
  assert.equal(en(exporter.sentLine({ records: records({}), balances: 0 })), 'Nothing to send.');
  // The balances sent, and what became of them: kept, riding the review, refused with Il Conto's codes, apart from
  // the records' (the operator's Morgan Stanley run of 2026-12-22).
  assert.equal(
    en(exporter.sentLine({ records: records({ duplicates: 9 }), refused: [], balances_sent: 6, balances: 1, balances_review: 3, balances_refused: 2, balance_codes: ['currency_mismatch', 'forbidden'] })),
    'Sent to Il Conto: 0 new, 9 already imported, 0 waiting for review; 6 balances sent: 1 kept, 3 waiting for review, 2 refused (currency_mismatch, forbidden).',
  );
  assert.equal(en(exporter.sentLine({ records: null, balances_sent: 1, balances: 0, balances_review: 0, balances_refused: 0 })), 'Sent to Il Conto: 1 balances sent: 0 kept.');
  // Rows Il Conto attached to lines already there are matched, not new; the lines they filled in, said.
  assert.equal(
    en(exporter.sentLine({ records: records({ new: 0, matched: 20, duplicates: 4, filled_in: 4 }), balances: 0 })),
    'Sent to Il Conto: 0 new, 20 matched to lines already there, 4 already imported, 4 filled in, 0 waiting for review.',
  );
  // Receipts waiting in the Inbox and refused ones, said only when there are some.
  const receipts = (r) => ({ records: null, balances: 0, receipts: { added: 1, updated: 0, unchanged: 3, edited_here: 0, not_yours: 0, ...r } });
  assert.equal(en(exporter.sentLine(receipts({ held: 0, refused: 0 }))), 'Sent to Il Conto: receipts: 1 added, 0 updated, 3 unchanged.');
  assert.equal(en(exporter.sentLine(receipts({ held: 2, refused: 1 }))), 'Sent to Il Conto: receipts: 1 added, 0 updated, 3 unchanged, 2 waiting in your Inbox, 1 refused.');
  assert.equal(en(exporter.sentLine(receipts({ held: 1, refused: 0 }))), 'Sent to Il Conto: receipts: 1 added, 0 updated, 3 unchanged, 1 waiting in your Inbox.');
  assert.equal(en(exporter.sentLine(receipts({ held: 0, refused: 3 }))), 'Sent to Il Conto: receipts: 1 added, 0 updated, 3 unchanged, 3 refused.');
  // The store's own documents kept (Il Conto's ADR-1454: sent alone, the receipts unchanged), last, only when some were.
  assert.equal(en(exporter.sentLine(receipts({ added: 0, unchanged: 10, documents_added: 10 }))), 'Sent to Il Conto: receipts: 0 added, 0 updated, 10 unchanged, 10 documents added.');
  assert.equal(en(exporter.sentLine(receipts({ held: 1, refused: 2, documents_added: 1 }))), 'Sent to Il Conto: receipts: 1 added, 0 updated, 3 unchanged, 1 waiting in your Inbox, 2 refused, 1 document added.');
  assert.equal(en(exporter.sentLine(receipts({ documents_added: 0 }))), 'Sent to Il Conto: receipts: 1 added, 0 updated, 3 unchanged.');
  assert.equal(I18n.word('fr', exporter.sentLine(receipts({ added: 0, unchanged: 10, documents_added: 10 }))), 'Envoyé à Il Conto : reçus : 0 ajoutés, 0 mis à jour, 10 inchangés, 10 documents ajoutés.');
  assert.equal(I18n.word('fr', exporter.sentLine(receipts({ held: 2, refused: 1 }))), 'Envoyé à Il Conto : reçus : 1 ajoutés, 0 mis à jour, 3 inchangés, 2 en attente dans votre boîte de réception, 1 refusé.');
  assert.equal(I18n.word('fr', exporter.sentLine(receipts({ held: 1, refused: 2 }))), 'Envoyé à Il Conto : reçus : 1 ajoutés, 0 mis à jour, 3 inchangés, 1 en attente dans votre boîte de réception, 2 refusés.');
  assert.equal(
    en(exporter.sentLine({ records: records({ refused: 2 }), refused: ['bad_date', 'bad_amount'], balances: 0 })),
    'Sent to Il Conto: 0 new, 0 already imported, 0 waiting for review, 2 refused (bad_date, bad_amount).',
  );
  // Why rows wait, in plain words; a code it doesn't know, as it is.
  assert.equal(
    en(exporter.sentLine({ records: records({ waiting: 4, waiting_because: ['unreviewed_adapter', 'balance_differs', 'something_new'] }), balances: 0 })),
    "Sent to Il Conto: 0 new, 0 already imported, 4 waiting for review (its site script is local or nobody reviewed it; a balance doesn't agree with your books; something_new).",
  );
  assert.equal(en(exporter.sentLine({ records: records({ new: 2, waiting_because: ['flagged'] }), balances: 0 })), 'Sent to Il Conto: 2 new, 0 already imported, 0 waiting for review.');
  for (const code of Object.keys(exporter.WAITING_BECAUSE)) {
    assert.doesNotMatch(en(exporter.sentLine({ records: records({ waiting: 1, waiting_because: [code] }) })), new RegExp(`\\(${code}\\)`));
  }
  // From an Il Conto without `counts`: its summary, counted the same way.
  assert.deepEqual(exporter.countsOf({ summary: { inserted: 1, duplicates: 2, attached: 1, replaced: 1, held: 3, invalid: 1, forbidden: 1, review: 4 } }), { new: 2, matched: 1, filled_in: 0, duplicates: 2, refused: 2, unmapped: 3, waiting: 4, waiting_because: [] });
  assert.deepEqual(exporter.countsOf({}), { new: 0, matched: 0, filled_in: 0, duplicates: 0, refused: 0, unmapped: 0, waiting: 0, waiting_because: [] });
});

test('sources: added for bundled, local and recipe adapters on their own pages, listed, removed', async () => {
  const w = world();
  assert.deepEqual((await w.exporter.choices()).map((c) => [c.kind, c.id, c.name, c.url]), [
    ['bundled', 'example.example-bank', 'Example Bank', 'https://bank.example/'],
    ['bundled', 'example.example-broker', 'Example Broker', 'https://broker.example/'],
    ['bundled', 'example.example-store', 'Example Store', 'https://www.store.example/'],
    ['community', 'local.my-bank', 'My Bank (local)', 'https://bank.example/'],
  ]);
  const added = await w.exporter.add({ kind: 'bundled', id: 'example.example-bank' }, 'https://bank.example/accounts');
  assert.deepEqual(added, {
    key: 'bundled:example.example-bank', kind: 'bundled', adapter_id: 'example.example-bank', name: 'Example Bank', url: 'https://bank.example/accounts', from: null, last: { ilconto: null, files: null }, again: false, gone: false,
    // A bank's: where its first export starts is its first day's (a store's alone is Il Conto's to say); nothing waits to be sent.
    start: null, unsent: null,
    // Its row on the sources page, the shared pages' input (ADR-1041): no sign-in page of its own, so its start page.
    row: { key: 'bundled:example.example-bank', name: 'Example Bank', kind: 'adapter', outputs: ['accounts', 'transactions', 'balances', 'statements'], countries: ['CA'], places: ['extension'], sign_in_url: 'https://bank.example/accounts', sign_in_when: 'signed_out', last_run: null, updating: false },
  });
  assert.equal((await w.exporter.add({ kind: 'bundled', id: 'example.example-broker' }, 'https://broker.example/', '2026-09-01')).from, '2026-09-01');
  await w.exporter.remove('bundled:example.example-broker');
  for (const bad of ['2026-9-1', '2026-13-45', 'soon']) {
    await assert.rejects(w.exporter.add({ kind: 'bundled', id: 'example.example-bank' }, 'https://bank.example/', bad), (e) => e.code === 'date_invalid', bad);
  }
  await w.exporter.add({ kind: 'community', id: 'local.my-bank' }, 'https://bank.example/');
  const recipe = await w.exporter.add({ kind: 'recipe', entry: RECIPE }, 'https://bank.example/');
  assert.equal(recipe.key, 'recipe:recipe.bank.example');
  assert.equal(recipe.name, 'Recipe Bank');
  assert.equal(recipe.row.kind, 'recipe');
  assert.deepEqual((await w.exporter.choices()).map((c) => c.id), ['example.example-broker', 'example.example-store']);
  // What the checklist groups, finds and filters each by (ADR-1350): its catalogue type (none here), countries, outputs, and its institutions' names, aliases and domains and its hosts.
  w.env.bundled = async () => ({ ...BUNDLED, 'example.example-store': { ...BUNDLED['example.example-store'], type: 'store' } });
  w.env.community.all = async () => ({ odd: { manifest: { id: 'odd', name: 'Odd', institutions: [{ name: 'Odd Bank', domain: 'odd.example', aliases: ['Oddity', 7] }, null], hosts: ['*.odd.example', { host: 'api.odd.example', purpose: 'x' }, 3], countries: 'CA' } } });
  assert.deepEqual((await w.exporter.choices()).map(({ id, type, countries, outputs, terms }) => [id, type, countries, outputs, terms]), [
    ['example.example-broker', null, ['CA'], ['accounts', 'transactions', 'investments', 'balances', 'grants'], ['Example Broker', 'broker.example']],
    ['example.example-store', 'store', ['CA'], ['receipts'], ['Example Store', 'store.example', 'www.store.example', 'api.store.example']],
    ['odd', null, [], [], ['Odd Bank', 'Oddity', 'odd.example', 'api.odd.example']],
  ]);
  w.env.bundled = async () => BUNDLED;
  w.env.community.all = async () => ({ 'local.my-bank': LOCAL });
  // Added again: replaced, not doubled.
  await w.exporter.add({ kind: 'bundled', id: 'example.example-bank' }, 'https://cdn.bank.example/');
  assert.deepEqual((await w.exporter.sources()).map((s) => [s.key, s.url]), [
    ['community:local.my-bank', 'https://bank.example/'],
    ['recipe:recipe.bank.example', 'https://bank.example/'],
    ['bundled:example.example-bank', 'https://cdn.bank.example/'],
  ]);
  assert.deepEqual(w.kept[exporter.SOURCES][1].adapter, { kind: 'recipe', entry: RECIPE });
  await w.exporter.remove('community:local.my-bank');
  assert.equal((await w.exporter.sources()).length, 2);
  // Undone: back in its place, as it was (its page, first day and last exports); once only.
  await w.exporter.remove('recipe:recipe.bank.example');
  const back = await w.exporter.restore('recipe:recipe.bank.example');
  assert.deepEqual([back.key, back.url], ['recipe:recipe.bank.example', 'https://bank.example/']);
  assert.deepEqual((await w.exporter.sources()).map((s) => s.key), ['recipe:recipe.bank.example', 'bundled:example.example-bank']);
  await assert.rejects(w.exporter.restore('recipe:recipe.bank.example'), (e) => e.code === 'restore_gone' && /add it again under Add a source/.test(e.message));
  // Its place kept even when the list got shorter meanwhile.
  await w.exporter.remove('bundled:example.example-bank');
  await w.exporter.remove('recipe:recipe.bank.example');
  await w.exporter.restore('bundled:example.example-bank');
  assert.deepEqual((await w.exporter.sources()).map((s) => s.key), ['bundled:example.example-bank']);
  await w.exporter.restore('recipe:recipe.bank.example');
  assert.deepEqual((await w.exporter.sources()).map((s) => s.key), ['recipe:recipe.bank.example', 'bundled:example.example-bank']);
  // Removing one that isn't listed keeps nothing to undo.
  await w.exporter.remove('bundled:nope');
  await assert.rejects(w.exporter.restore('bundled:nope'), (e) => e.code === 'restore_gone');
  for (const [adapter, url, code] of [
    [{ kind: 'bundled', id: 'nope' }, 'https://bank.example/', 'adapter_unknown'],
    [{ kind: 'community', id: 'nope' }, 'https://bank.example/', 'adapter_unknown'],
    [{ kind: 'recipe', entry: { domain: 'x' } }, 'https://bank.example/', 'adapter_unknown'],
    [{ kind: 'other' }, 'https://bank.example/', 'adapter_unknown'],
    [null, 'https://bank.example/', 'adapter_unknown'],
    [{ kind: 'bundled', id: 'example.example-bank' }, 'https://elsewhere.example/', 'url_invalid'],
    [{ kind: 'bundled', id: 'example.example-bank' }, 'http://bank.example/', 'url_invalid'],
    [{ kind: 'bundled', id: 'example.example-bank' }, 'not a page', 'url_invalid'],
  ]) {
    await assert.rejects(w.exporter.add(adapter, url), (e) => e.code === code, JSON.stringify(adapter));
  }
});

test('Export all to Il Conto and files: every source in turn, its data sent with its provenance', async () => {
  const w = world();
  await withSources(w);
  const started = await w.exporter.start({ ilconto: true, files: true });
  assert.equal(started.running, true);
  assert.deepEqual(started.results.map((r) => [r.name, r.status]), [['Example Bank', 'running'], ['Example Broker', 'waiting'], ['Example Store', 'waiting']]);
  assert.equal(w.exporter.running, true);
  await assert.rejects(w.exporter.start({ ilconto: true }), (e) => e.code === 'busy');
  await w.exporter.settled();
  const state = w.exporter.state();
  assert.equal(state.running, false);
  assert.deepEqual(state.destinations, { ilconto: true, files: true });
  // Each run: its own page, read from the start (no export before), as part of "Export all".
  assert.deepEqual(w.runs.map((r) => [r.url, r.adapter.id, r.since, r.trigger]), [
    ['https://bank.example/accounts', 'example.example-bank', undefined, 'all'],
    ['https://broker.example/portfolio', 'example.example-broker', undefined, 'all'],
    ['https://www.store.example/orders', 'example.example-store', '2026-10-01', 'all'],
  ]);
  const [bank, broker, store] = state.results;
  assert.deepEqual([bank.status, bank.reason, en(bank.detail), bank.read], ['complete', null, null, true]);
  assert.deepEqual(bank.counts, { accounts: 5, balances: 4, transactions: 14, statements: 4 });
  assert.equal(bank.files, 4);
  assert.equal(bank.progress.step, 'reading');
  assert.match(en(bank.sent_line), /^Sent to Il Conto: 0 new, 0 already imported, 0 waiting for review, 14 need an account in Il Conto/);
  // Rows and balances as one review batch, with the adapter's provenance.
  const batches = w.sent.filter((s) => s[0] === 'batch').map((s) => s[1]);
  assert.equal(batches.length, 2);
  // The countries its manifest names go with it: Il Conto suggests them for an account it doesn't know yet (its ADR-1056).
  assert.deepEqual(batches[0].provenance, { adapter_id: 'example.example-bank', adapter_name: 'Example Bank', adapter_version: '1.0.0', review: 'reviewed', countries: ['CA'] });
  assert.equal(batches[0].records.length, 14);
  // Its 4 balances and its savings statement read whole, sent as the balance it ends on (Il Conto's reviewBatches).
  assert.equal(batches[0].balances.length, 5);
  // Under the source Il Conto's own runners give the adapter's rows.
  assert.ok([...batches[0].records, ...batches[0].balances].every((r) => r.source === 'plugin_example_example-bank'));
  assert.deepEqual(broker.sent.review_run_ids, []);
  assert.deepEqual([broker.sent.balances_sent, broker.sent.balances, broker.sent.balances_review], [3, 2, 0], 'one of three balances refused');
  assert.deepEqual(broker.sent.refused, [], 'no record refused');
  assert.equal(broker.sent.balances_refused, 1);
  assert.deepEqual(broker.sent.balance_codes, ['invalid'], 'what Il Conto refused, by its code');
  assert.match(en(broker.sent_line), /; 3 balances sent: 2 kept, 1 refused \(invalid\);/);
  // Grants, then receipts, each with the adapter's provenance under its run source.
  const grants = w.sent.find((s) => s[0] === 'grants')[1];
  assert.equal(grants.rows.length, 4);
  assert.deepEqual(grants.provenance, { adapter_id: 'example.example-broker', adapter_name: 'Example Broker', adapter_version: '1.0.0', review: 'reviewed', countries: ['CA'] });
  assert.equal(grants.run_source, 'plugin_example_example-broker');
  assert.equal('with_run' in grants, false, 'its rows waited for mapping: no run to come with');
  assert.match(en(broker.sent_line), /grants: 2 added, 0 updated, 1 accounts to map/);
  const [, receipts, query] = w.sent.find((s) => s[0] === 'receipts');
  assert.deepEqual([receipts.format, receipts.source, receipts.receipts.length], ['ilconto.receipts', 'store.example', 2]);
  assert.deepEqual(query, { run_source: 'plugin_example_example-store', adapter_id: 'example.example-store', adapter_name: 'Example Store', adapter_version: '1.0.0', adapter_review: 'reviewed' });
  // No run kept a network report here: none sent.
  assert.equal(w.sent.some((s) => s[0] === 'network' || 'network_report' in s[1]), false);
  assert.deepEqual([bank.sent.network, bank.sent.source_run_ids], ['none', ['source-1']]);
  assert.match(en(store.sent_line), /receipts: 2 added/);
  // Each source's last export to Il Conto is now; to files, once the page saved them.
  const NOW = '2026-11-24T10:00:00.000Z';
  assert.deepEqual((await w.exporter.sources()).map((s) => s.last), Array(3).fill({ ilconto: NOW, files: null }));
  // Save files: the last run's files of a source, each in parts.
  assert.deepEqual(w.exporter.files('bundled:example.example-store'), [{ name: 'example-example-store-2026-11-24-receipts.json', type: 'application/json', encoding: 'text', parts: 1 }]);
  assert.match(w.exporter.filePart('bundled:example.example-store', 0, 0), /"format": "ilconto.receipts"/);
  assert.equal(w.exporter.filePart('bundled:example.example-store', 0, 1), '', 'past its end: nothing');
  assert.deepEqual(w.exporter.files('bundled:example.example-bank').map((f) => [f.encoding, f.parts]), [['text', 1], ['base64', 1], ['base64', 1], ['base64', 1]]);
  assert.equal(Buffer.from(w.exporter.filePart('bundled:example.example-bank', 1, 0), 'base64').toString(), reportOf({ kind: 'bundled', id: 'example.example-bank' }).files[0].id);
  for (const [index, part] of [[9, 0], [0, -1], [0, 0.5], [0, '0']]) {
    assert.throws(() => w.exporter.filePart('bundled:example.example-bank', index, part), (e) => e.code === 'no_file', `${index} ${part}`);
  }
  assert.throws(() => w.exporter.files('bundled:nope'), (e) => e.code === 'no_files');
  assert.throws(() => w.exporter.filePart('bundled:nope', 0, 0), (e) => e.code === 'no_files');
  // Saved: said in the state (not saved again when the page opens again), and the last export to files.
  await w.exporter.saved('bundled:example.example-bank', 'another export');
  await w.exporter.saved('bundled:nope', state.started_at);
  assert.deepEqual(w.exporter.state().results.map((r) => r.saved), [false, false, false]);
  await w.exporter.saved('bundled:example.example-bank', state.started_at);
  assert.deepEqual(w.exporter.state().results.map((r) => r.saved), [true, false, false]);
  assert.deepEqual((await w.exporter.sources())[0].last, { ilconto: NOW, files: NOW });
  // The next run starts a week before the earliest of its destinations' last exports.
  w.tick(3 * 86_400_000);
  await w.exporter.start({ ilconto: true, files: true, keys: ['bundled:example.example-bank'] });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, '2026-11-17');
  // The export before it is let go: its files with it.
  assert.throws(() => w.exporter.files('bundled:example.example-store'), (e) => e.code === 'no_files');
  // Il Conto's moved, files' not (not saved yet): from files' day.
  const later = '2026-11-27T10:00:00.000Z';
  assert.deepEqual((await w.exporter.sources())[0].last, { ilconto: later, files: NOW });
  await w.exporter.start({ ilconto: true, keys: ['bundled:example.example-bank'] });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, '2026-11-20', "Il Conto alone: from its own day");
  await w.exporter.start({ files: true, keys: ['bundled:example.example-bank'] });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, '2026-11-17', 'files alone: from theirs');
  // Told what Il Conto already has (ADR-1329) only on a run to Il Conto alone, of a source that reached it before.
  assert.deepEqual(w.runs.map((r) => r.known), [false, false, false, false, true, false]);
  assert.equal(exporter.knows({ last: { ilconto: null, files: null } }, { ilconto: true, files: false }), false, 'its first export, or after Export everything again');
  assert.equal(exporter.knows({}, { ilconto: true }), false);
});

test('the background says when an export starts and ends (every open view then follows it); a run in the person\'s own tab says so', async () => {
  const w = world();
  await withSources(w, ['example.example-bank']);
  const said = [];
  w.env.changed = (s) => said.push(s);
  let during = null;
  const start = w.env.runner.start;
  w.env.runner.start = (request, onProgress) => {
    w.env.runner.current = { tabId: 9, ownTab: true };
    onProgress({ step: 'reading' });
    during = w.exporter.state().results[0];
    w.env.runner.current = null;
    return start.call(w.env.runner, request, () => {});
  };
  const started = await w.exporter.start({ ilconto: false, files: true });
  await w.exporter.settled();
  await until(() => said.length === 2);
  assert.deepEqual(said, [{ started_at: started.started_at, running: true }, { started_at: started.started_at, running: false }]);
  assert.equal(exporter.CHANGED, 'ilconto.export');
  assert.deepEqual([during.tab_id, during.own_tab], [9, true]);
  assert.equal(w.exporter.state().results[0].own_tab, false, 'ended, no tab to keep');
  // A view that can't be told never stops the export.
  w.env.changed = () => { throw new Error('no session storage'); };
  w.env.runner.start = start;
  await w.exporter.start({ ilconto: false, files: true });
  await w.exporter.settled();
  assert.equal(w.exporter.state().results[0].status, 'complete');
});

test("a run the extension stopped says so in plain words, its field named; the page's blocked hosts only as usual, and nothing sent", async () => {
  const stopped = {
    ...reportOf({ kind: 'bundled', id: 'example.example-bank' }),
    result: { outcome: 'failed', reason: 'secret_in_output', accounts: [], counts: {}, refusals: [{ code: 'secret_in_output', message: 'transactions[3].description holds a token the adapter read' }] },
    notice: {
      text: 'During this run, something on the page tried to reach tracker.example, ads.example. It was blocked.',
      words: I18n.coded('run_notice_tried', { hosts: 'tracker.example, ads.example' }),
      blocked: [{ host: 'tracker.example', method: 'GET' }, { host: 'ads.example', method: null }, { host: 'tracker.example', method: 'POST' }],
    },
  };
  const w = world({ ends: { 'example.example-bank': stopped } });
  await withSources(w, ['example.example-bank']);
  await w.exporter.start({ ilconto: true, files: false });
  await w.exporter.settled();
  const [bank] = w.exporter.state().results;
  assert.deepEqual([bank.status, bank.reason, bank.stopped, bank.field], ['failed', null, 'secret_in_output', 'transactions[3].description']);
  assert.match(en(bank.detail), /^Example Bank's site script tried to send Il Conto something that looked like your sign-in token, .* report it\. Where: transactions\[3\]\.description\.$/);
  assert.equal(en(bank.notice), 'Blocked as usual: tracker.example, ads.example.');
  assert.deepEqual(w.sent, []);
});

test('"Export everything again": a source\'s last exports forgotten, its next run reads everything, its first day aside', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = world({ ends: { 'example.example-broker': async (r) => { await gate; return reportOf(r.adapter); } } });
  await withSources(w);
  await w.exporter.start({ ilconto: true, files: true });
  // Not while an export goes on.
  await assert.rejects(w.exporter.again('bundled:example.example-bank'), (e) => e.code === 'busy');
  release();
  await w.exporter.settled();
  const NOW = '2026-11-24T10:00:00.000Z';
  assert.deepEqual((await w.exporter.sources()).map((s) => s.last.ilconto), [NOW, NOW, NOW]);
  w.tick(10 * 86_400_000);
  // One source at a time: the others keep theirs.
  const bank = await w.exporter.again('bundled:example.example-bank');
  assert.deepEqual([bank.key, bank.last, bank.again], ['bundled:example.example-bank', { ilconto: null, files: null }, true]);
  const store = await w.exporter.again('bundled:example.example-store');
  assert.deepEqual(store.last, { ilconto: null, files: null });
  assert.deepEqual((await w.exporter.sources()).map((s) => s.last.ilconto), [null, NOW, null]);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  // Its whole history, the store's first day (2026-10-01) aside (amended 2026-12-21: it must recover what that day left out);
  // the broker from a week before its last.
  assert.deepEqual(w.runs.slice(-3).map((r) => r.since), [undefined, '2026-11-17', undefined]);
  // Once it reached Il Conto, "Export everything again" is done: its pages no longer say it is to come.
  assert.deepEqual((await w.exporter.sources()).map((s) => s.again), [false, false, false]);
  // Once that reached Il Conto, the usual rule again: the first day the person chose stays the lower bound.
  w.kept[exporter.SOURCES][2].last = { ilconto: null, files: null };
  await w.exporter.start({ ilconto: true, keys: ['bundled:example.example-store'] });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, '2026-10-01');
  await assert.rejects(w.exporter.again('bundled:nope'), (e) => e.code === 'no_source');
});

test('files and Il Conto keep their own last export: rows only saved as files still reach Il Conto', async () => {
  const w = world();
  await withSources(w, ['example.example-store']);
  // Files only, saved: Il Conto got nothing yet.
  const first = await w.exporter.start({ files: true });
  await w.exporter.settled();
  await w.exporter.saved('bundled:example.example-store', first.started_at);
  assert.deepEqual((await w.exporter.sources())[0].last, { ilconto: null, files: '2026-11-24T10:00:00.000Z' });
  w.tick(30 * 86_400_000);
  // Then to Il Conto: from the source's first day, not a week before the files' export.
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.deepEqual(w.runs.map((r) => r.since), ['2026-10-01', '2026-10-01']);
  // Files saved by hand from a run that wasn't for files don't count as an export to files.
  const third = await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  await w.exporter.saved('bundled:example.example-store', third.started_at);
  assert.equal((await w.exporter.sources())[0].last.files, '2026-11-24T10:00:00.000Z');
  // Nor do a partial run's.
  w.env.runner.start = async (request) => reportOf(request.adapter, 'partial');
  const fourth = await w.exporter.start({ files: true });
  await w.exporter.settled();
  await w.exporter.saved('bundled:example.example-store', fourth.started_at);
  assert.equal((await w.exporter.sources())[0].last.files, '2026-11-24T10:00:00.000Z');
  assert.equal(exporter.sinceFor({ from: null, last: { ilconto: '2026-11-24T00:00:00Z', files: '2026-11-10T00:00:00Z' } }, { ilconto: true, files: true }), '2026-11-03');
  assert.equal(exporter.sinceFor({ from: '2026-01-01' }, { ilconto: true }), '2026-01-01');
});

test('a file bigger than a message is given in parts of a multiple of four characters', async () => {
  const big = Buffer.alloc(exporter.PART_CHARS).fill(7).toString('base64');
  const w = world({ ends: { 'example.example-bank': (r) => ({ ...reportOf(r.adapter), outputs: {}, files: [{ id: 'f', name: 'big.pdf', media_type: 'application/pdf', bytes: big }] }) } });
  await withSources(w, ['example.example-bank']);
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  const [file] = w.exporter.files('bundled:example.example-bank');
  assert.equal(file.parts, Math.ceil(big.length / exporter.PART_CHARS));
  const parts = Array.from({ length: file.parts }, (_, i) => w.exporter.filePart('bundled:example.example-bank', 0, i));
  assert.equal(exporter.PART_CHARS % 4, 0);
  assert.ok(parts.every((p) => p.length <= exporter.PART_CHARS));
  assert.equal(parts.join(''), big);
  assert.equal(Buffer.concat(parts.map((p) => Buffer.from(p, 'base64'))).length, exporter.PART_CHARS, 'each part decodes alone');
});

test("Export all copies a tab of the person's open on a source's site, as the popup's run does; else it opens the source's page", async () => {
  const w = world();
  await withSources(w);
  // A sign-in kept in the tab's sessionStorage comes with the copy (ADR-1002, amendment of 2026-11-27).
  w.env.tabs = async () => [
    { id: 1, url: 'https://cdn.bank.example/x' },
    { id: 2, url: 'https://bank.example/home' },
    { id: 3, url: 'http://broker.example/' },
    { url: 'https://broker.example/' },
    { id: 4, url: 'chrome://newtab/' },
    { id: 5 },
    { id: 6, url: 'https://api.store.example/orders' },
  ];
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  // The broker, with no tab of the person's on its site, likely asks to sign in: first (ADR-1351).
  assert.deepEqual(w.runs.map((r) => [r.tabId, r.url, r.trigger]), [
    [undefined, 'https://broker.example/portfolio', 'all'],
    [2, undefined, 'all'],
    [6, undefined, 'all'],
  ]);
  // Another host of its site when none is on its page's; tabs that can't be listed: its page.
  w.runs.length = 0;
  w.env.tabs = async () => [{ id: 1, url: 'https://cdn.bank.example/x' }];
  await w.exporter.start({ files: true, keys: ['bundled:example.example-bank'] });
  await w.exporter.settled();
  w.env.tabs = async () => { throw new Error('no tabs'); };
  await w.exporter.start({ files: true, keys: ['bundled:example.example-bank'] });
  await w.exporter.settled();
  assert.deepEqual(w.runs.map((r) => [r.tabId, r.url]), [[1, undefined], [undefined, 'https://bank.example/accounts']]);
});

test("Export all never navigates a tab already on a source's site: of several, the one on its page's host, then the active one, then the last used", async () => {
  const w = world();
  await withSources(w, ['example.example-bank']);
  const runOf = async (tabs) => {
    w.runs.length = 0;
    w.env.tabs = async () => tabs;
    await w.exporter.start({ files: true });
    await w.exporter.settled();
    return w.runs.map((r) => [r.tabId, r.url]);
  };
  // The page's host wins over another host of the site, whatever is active.
  assert.deepEqual(await runOf([
    { id: 1, url: 'https://cdn.bank.example/x', active: true, lastAccessed: 9 },
    { id: 2, url: 'https://bank.example/old', lastAccessed: 1 },
  ]), [[2, undefined]]);
  // Then the active one, then the one used last; a tab without a time counts as never used.
  assert.deepEqual(await runOf([
    { id: 1, url: 'https://bank.example/a', lastAccessed: 5 },
    { id: 2, url: 'https://bank.example/b', active: true, lastAccessed: 1 },
    { id: 3, url: 'https://bank.example/c', lastAccessed: 7 },
  ]), [[2, undefined]]);
  assert.deepEqual(await runOf([
    { id: 1, url: 'https://bank.example/a' },
    { id: 2, url: 'https://bank.example/b', lastAccessed: 3 },
    { id: 3, url: 'https://bank.example/c', lastAccessed: 2 },
  ]), [[2, undefined]]);
  // Another site's tab, signed in or not, is never used: the source's page in a new tab.
  assert.deepEqual(await runOf([{ id: 1, url: 'https://broker.example/portfolio', active: true }]), [[undefined, 'https://bank.example/accounts']]);
});

test('two "Export all" at once: the second is refused, and runs by hand too, from the first click', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = world({ server: { state: async () => { await gate; return { connected: true }; } } });
  await withSources(w, ['example.example-bank', 'example.example-store']);
  const first = w.exporter.start({ ilconto: true, files: true });
  // Still asking Il Conto whether it is connected: already going on.
  assert.equal(w.exporter.running, true);
  await assert.rejects(w.exporter.start({ ilconto: true, files: true }), (e) => e.code === 'busy');
  release();
  await first;
  await w.exporter.settled();
  assert.equal(w.exporter.running, false);
  assert.equal(w.runs.length, 2, 'each source once');
  assert.deepEqual(w.exporter.state().results.map((r) => r.status), ['complete', 'complete']);
  // A refused start lets the next one go.
  w.env.server.state = async () => ({ connected: false });
  await assert.rejects(w.exporter.start({ ilconto: true }), (e) => e.code === 'not_connected');
  assert.equal(w.exporter.running, false);
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  assert.equal(w.runs.length, 4);
});

test('a run with more than one batch: the runs Il Conto made are listed', async () => {
  const many = (adapter) => {
    const report = reportOf(adapter);
    report.outputs = { transactions: Array.from({ length: formats.LIMITS.records + 30 }, (_, i) => ({ canonical_id: `t${i}`, source: 'example.example-bank' })) };
    return report;
  };
  const w = world({ ends: { 'example.example-bank': many } });
  await withSources(w, ['example.example-bank']);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  const [bank] = w.exporter.state().results;
  assert.deepEqual([bank.sent.review_run_ids, bank.sent.run_ids], [['run-r', 'run-r'], ['run-c', 'run-c']]);
  // Each batch's counts, added up; why its rows wait, each reason once.
  const n = formats.LIMITS.records + 30;
  assert.deepEqual(bank.sent.records, { new: 2, matched: 0, filled_in: 0, duplicates: n - 6, refused: 0, unmapped: 0, waiting: 4, waiting_because: ['flagged', 'mystery'] });
  assert.equal(en(bank.sent_line), `Sent to Il Conto: 2 new, ${n - 6} already imported, 4 waiting for review (some rows look unusual; mystery).`);
  // One export: the batches name it alike, so Il Conto makes them one source run (ADR-0996).
  const batches = w.sent.filter((s) => s[0] === 'batch').map((s) => s[1]);
  assert.equal(batches.length, 2);
  assert.equal(batches[0].export, batches[1].export);
  assert.match(batches[0].export, /^[0-9a-f-]{36}$/);
  // The next export is another.
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.notEqual(w.sent.filter((s) => s[0] === 'batch').at(-1)[1].export, batches[0].export);
});

test("a run's report goes with its first batch only: its batches are one source run", async () => {
  const many = (r) => {
    const report = reportOf(r.adapter);
    report.outputs = { transactions: Array.from({ length: formats.LIMITS.records + 30 }, (_, i) => ({ canonical_id: `t${i}`, source: 'example.example-bank' })) };
    report.network = networkOf(BUNDLED[r.adapter.id].manifest);
    return report;
  };
  const w = world({ ends: { 'example.example-bank': many } });
  // Il Conto's one source run of the export, for each of its batches.
  const post = w.env.server.reviewBatch;
  w.env.server.reviewBatch = async (batch) => ({ ...(await post(batch)), source_run_id: 'source-1' });
  await withSources(w, ['example.example-bank']);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  const batches = w.sent.filter((s) => s[0] === 'batch').map((s) => s[1]);
  assert.deepEqual(batches.map((b) => b.network_report === undefined), [false, true]);
  const [bank] = w.exporter.state().results;
  assert.deepEqual([bank.sent.network, bank.sent.source_run_ids], ['kept', ['source-1']]);
});

test('signed out, site changed, failed, skipped, partial: said per source; only a complete one moves its last export', async () => {
  const w = world({
    ends: {
      'example.example-bank': (r) => reportOf(r.adapter, 'signed_out'),
      'example.example-broker': (r) => reportOf(r.adapter, 'partial'),
      'example.example-store': (r) => ({ ...reportOf(r.adapter), skipped: { reason: 'paused', message: 'paused by you in the extension' }, result: null }),
      'local.my-bank': () => { throw Object.assign(new Error('the extension may not reach bank.example'), { code: 'permission_missing' }); },
      recipe: (r) => reportOf(r.adapter, 'site_changed'),
    },
  });
  await withSources(w);
  await w.exporter.add({ kind: 'community', id: 'local.my-bank' }, 'https://bank.example/');
  await w.exporter.add({ kind: 'recipe', entry: RECIPE }, 'https://bank.example/');
  await w.exporter.start({ ilconto: true, files: false });
  // Signed out, the bank waits for the person (ADR-1351): skipped here, its last run still signed out.
  await until(() => w.exporter.state().results[0].reason === 'needs_you' && w.exporter.state().results.every((r) => r.status !== 'running'));
  await w.exporter.skip('bundled:example.example-bank');
  await w.exporter.settled();
  const results = w.exporter.state().results;
  assert.deepEqual(results.map((r) => r.status), ['skipped', 'partial', 'skipped', 'failed', 'site_changed']);
  assert.deepEqual([results[3].reason, en(results[3].detail)], ['unavailable', 'The extension may not reach bank.example.']);
  assert.deepEqual(results.map((r) => r.read), [false, true, false, false, false]);
  // A partial run's data still goes; nothing else's.
  assert.deepEqual(w.sent.map((s) => s[0]), ['batch', 'grants']);
  assert.deepEqual((await w.exporter.sources()).map((s) => s.last.ilconto), [null, null, null, null, null]);
  // Each source's last run, for its row (ADR-1041): how it ended, and why when the run said.
  assert.deepEqual((await w.exporter.sources()).map((s) => [s.row.last_run.outcome, s.row.last_run.reason, s.row.last_run.at]), [
    ['signed_out', null, '2026-11-24T10:00:00.000Z'],
    ['partial', null, '2026-11-24T10:00:00.000Z'],
    ['skipped', null, '2026-11-24T10:00:00.000Z'],
    ['failed', 'unavailable', '2026-11-24T10:00:00.000Z'],
    ['site_changed', null, '2026-11-24T10:00:00.000Z'],
  ]);
  assert.equal(w.exporter.state().one, false, 'Export all, not one source');
  // "Sign in": the source's page, in a tab of the person's own.
  await w.exporter.signIn('bundled:example.example-bank');
  assert.deepEqual(w.opened, ['https://bank.example/accounts']);
  await assert.rejects(w.exporter.signIn('bundled:nope'), (e) => e.code === 'no_source');
});

test("one source run alone: its row says it runs now, then how it ended and why; its source gone meanwhile keeps nothing", async () => {
  let during = null;
  const w = world({
    ends: {
      'example.example-bank': async (r) => {
        during = await w.exporter.sources();
        return { ...reportOf(r.adapter, 'failed'), result: { outcome: 'failed', reason: 'timeout', accounts: [], refusals: [], counts: {} } };
      },
      'example.example-broker': async (r) => {
        await w.exporter.remove('bundled:example.example-broker');
        return reportOf(r.adapter);
      },
    },
  });
  await withSources(w, ['example.example-bank', 'example.example-broker']);
  await w.exporter.start({ keys: ['bundled:example.example-bank'], files: true });
  assert.equal(w.exporter.state().one, true);
  await w.exporter.settled();
  assert.deepEqual(during.map((s) => s.row.updating), [true, false]);
  const [bank] = await w.exporter.sources();
  assert.deepEqual([bank.row.updating, bank.row.last_run.outcome, bank.row.last_run.reason], [false, 'failed', 'timeout']);
  assert.equal(w.exporter.state().results[0].reason, 'timeout');
  await w.exporter.start({ keys: ['bundled:example.example-broker'], files: true });
  await w.exporter.settled();
  assert.deepEqual((await w.exporter.sources()).map((s) => s.key), ['bundled:example.example-bank']);
});

test('"Sign in" opens the adapter\'s sign-in page when its manifest names one (ADR-1037), else the source\'s page', async () => {
  const signIn = { ...BUNDLED['example.example-bank'], manifest: { ...BUNDLED['example.example-bank'].manifest, sign_in_url: 'https://bank.example/login?next=accounts' } };
  const w = world();
  w.env.bundled = async () => ({ ...BUNDLED, 'example.example-bank': signIn });
  const again = exporter.createExporter(w.env);
  await again.add({ kind: 'bundled', id: 'example.example-bank' }, 'https://bank.example/accounts');
  await again.signIn('bundled:example.example-bank');
  assert.deepEqual(w.opened, ['https://bank.example/login?next=accounts']);
  // An adapter gone since: its source's page.
  w.env.bundled = async () => ({});
  await again.signIn('bundled:example.example-bank');
  assert.deepEqual(w.opened.at(-1), 'https://bank.example/accounts');
});

test("the run's network report goes once with what it read (ADR-1037): with the batches, else the grants, else after a receipts file", async () => {
  const withNetwork = (r) => ({ ...reportOf(r.adapter), network: networkOf(BUNDLED[r.adapter.id].manifest) });
  const w = world({ ends: { 'example.example-bank': withNetwork, 'example.example-broker': withNetwork, 'example.example-store': withNetwork } });
  await withSources(w);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  const [bank, broker, store] = w.exporter.state().results;
  // The batch carries it: Il Conto's report, the adapter's paths without their query.
  const [batch] = w.sent.filter((s) => s[0] === 'batch').map((s) => s[1]);
  const report = batch.network_report;
  assert.deepEqual(report, activity.report(networkOf(BUNDLED['example.example-bank'].manifest)));
  assert.deepEqual(report.requests.map((r) => `${r.method} ${r.host}${r.path} ${r.status}`), ['GET bank.example/api/accounts 200', 'GET bank.example/api/accounts/chq-1001/transactions 200']);
  assert.doesNotMatch(JSON.stringify(w.sent), /SYNTHETIC-QUERY/);
  assert.deepEqual(report.blocked.map((b) => [b.host, b.what]), [['tracker.example', { kind: 'other' }]]);
  assert.equal(bank.sent.network, 'kept');
  // The broker's batch kept it, its records held for mapping (no run for
  // the grants to come with): the grants go without it, or the run history
  // would show the same requests twice.
  const brokerBatch = w.sent.filter((s) => s[0] === 'batch')[1][1];
  assert.deepEqual(brokerBatch.network_report.allowed, BUNDLED['example.example-broker'].manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host)));
  assert.equal(w.sent.find((s) => s[0] === 'grants')[1].network_report, undefined);
  assert.equal(broker.sent.network, 'kept');
  // The store's receipts file has no room: sent after, with the file's run.
  const put = w.sent.filter((s) => s[0] === 'network');
  assert.deepEqual(put.map((s) => s[1]), ['run-s']);
  assert.equal(put[0][2].requests[0].host, 'www.store.example');
  assert.equal(store.sent.network, 'kept');
  assert.doesNotMatch(en(store.sent_line), /network/);

  // A batch that made a run: the grants and receipts come with it, and nothing is sent after.
  const big = (r) => {
    const base = withNetwork(r);
    const tx = base.outputs.transactions[0];
    return { ...base, outputs: { ...base.outputs, transactions: Array.from({ length: 25 }, (_, i) => ({ ...tx, external_id: `t-${i}` })), receipts: reportOf({ kind: 'bundled', id: 'example.example-store' }).outputs.receipts } };
  };
  const v = world({ ends: { 'example.example-broker': big } });
  await withSources(v, ['example.example-broker']);
  await v.exporter.start({ ilconto: true });
  await v.exporter.settled();
  assert.equal(v.sent.find((s) => s[0] === 'grants')[1].with_run, 'run-r');
  assert.equal(v.sent.find((s) => s[0] === 'receipts')[2].with_run, 'run-r');
  assert.equal(v.sent.some((s) => s[0] === 'network'), false, 'the records\' run kept it already');

  // Grants alone: they carry it.
  const grantsOnly = (r) => {
    const base = withNetwork(r);
    return { ...base, outputs: { grants: base.outputs.grants } };
  };
  const g = world({ ends: { 'example.example-broker': grantsOnly } });
  await withSources(g, ['example.example-broker']);
  await g.exporter.start({ ilconto: true });
  await g.exporter.settled();
  assert.deepEqual(g.sent.map((s) => s[0]), ['grants']);
  assert.equal(g.sent[0][1].network_report.requests.length, 2);
  assert.equal(g.exporter.state().results[0].sent.network, 'kept');

  // A report Il Conto wouldn't keep: the export goes on, and says so.
  const x = world({ ends: { 'example.example-store': withNetwork }, server: { network: async () => { throw new Error('Il Conto answered 404'); } } });
  await withSources(x, ['example.example-store']);
  await x.exporter.start({ ilconto: true });
  await x.exporter.settled();
  const [only] = x.exporter.state().results;
  assert.deepEqual([only.status, en(only.send_error), only.sent.network], ['complete', null, 'not kept: Il Conto answered 404']);
  assert.match(en(only.sent_line), /; its network report not kept: Il Conto answered 404\.$/);
  // An Il Conto that gave the receipts no run: nothing to keep it with.
  const y = world({ ends: { 'example.example-store': withNetwork }, server: { receipts: async () => ({ added: 1, updated: 0, unchanged: 0 }) } });
  await withSources(y, ['example.example-store']);
  await y.exporter.start({ ilconto: true });
  await y.exporter.settled();
  assert.equal(y.exporter.state().results[0].sent.network, null);
  // ...nor counts of receipts held or refused (an Il Conto before them): none, and the line says neither.
  assert.deepEqual([y.exporter.state().results[0].sent.receipts.held, y.exporter.state().results[0].sent.receipts.refused], [0, 0]);
  assert.equal(en(y.exporter.state().results[0].sent_line), 'Sent to Il Conto: receipts: 1 added, 0 updated, 0 unchanged.');
});

test("a report Il Conto refuses (its network_report) never fails the export: what it came with goes again without it", async () => {
  const withNetwork = (r) => ({ ...reportOf(r.adapter), network: networkOf(BUNDLED[r.adapter.id].manifest) });
  const refusing = (post) => async (body) => {
    if (body.network_report !== undefined) throw Object.assign(new Error('Il Conto answered 400: a run\'s network report'), { code: 'invalid', field: 'network_report' });
    return post(body);
  };
  // The batches refuse it: sent again without it, and nothing else carries it.
  const w = world({ ends: { 'example.example-broker': withNetwork } });
  w.env.server.reviewBatch = refusing(w.env.server.reviewBatch);
  w.env.server.grants = refusing(w.env.server.grants);
  await withSources(w, ['example.example-broker']);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  const [broker] = w.exporter.state().results;
  assert.deepEqual([broker.status, en(broker.send_error)], ['complete', null]);
  assert.equal(broker.sent.network, "not kept: Il Conto answered 400: a run's network report");
  assert.match(en(broker.sent_line), /its network report not kept: Il Conto answered 400/);
  assert.deepEqual(w.sent.map((s) => [s[0], s[1].network_report]), [['batch', undefined], ['grants', undefined]]);
  assert.equal(broker.sent.grants.grants_added, 2);
  // The grants refuse it: sent again without it.
  const grantsOnly = (r) => {
    const base = withNetwork(r);
    return { ...base, outputs: { grants: base.outputs.grants } };
  };
  const g = world({ ends: { 'example.example-broker': grantsOnly } });
  g.env.server.grants = refusing(g.env.server.grants);
  await withSources(g, ['example.example-broker']);
  await g.exporter.start({ ilconto: true });
  await g.exporter.settled();
  assert.match(g.exporter.state().results[0].sent.network, /^not kept: /);
  assert.equal(g.sent.length, 1);
  // Any other refusal still fails the send.
  const v = world({ ends: { 'example.example-bank': withNetwork }, server: { reviewBatch: async () => { throw Object.assign(new Error('Il Conto answered 400: one source per review batch'), { code: 'invalid', field: 'records' }); } } });
  await withSources(v, ['example.example-bank']);
  await v.exporter.start({ ilconto: true });
  await v.exporter.settled();
  assert.equal(en(v.exporter.state().results[0].send_error), 'Il Conto answered 400: one source per review batch');
});

test("an adapter no longer installed fails its source, and its source says so", async () => {
  const w = world();
  await w.exporter.add({ kind: 'community', id: 'local.my-bank' }, 'https://bank.example/');
  w.env.community.get = async () => undefined;
  assert.deepEqual((await w.exporter.sources()).map((s) => [s.name, s.gone]), [['My Bank (no longer installed)', true]]);
  w.env.bundled = async () => { throw new Error('unreadable'); };
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  assert.deepEqual([w.exporter.state().results[0].reason, en(w.exporter.state().results[0].detail)], ['gone', 'Its site script is no longer installed: remove the source, or add the site script again.']);
  assert.deepEqual(w.runs, []);
});

test("Il Conto's refusals: said for the source; a connection that stopped stops sending for the others", async () => {
  let n = 0;
  const w = world({
    server: {
      reviewBatch: async () => {
        n += 1;
        throw Object.assign(new Error(n === 1 ? 'your Il Conto refuses data from adapters nobody reviewed' : 'your Il Conto disconnected the extension: connect it again'), { code: n === 1 ? 'unreviewed_source' : 'signed_out' });
      },
    },
  });
  await withSources(w);
  await w.exporter.start({ ilconto: true, files: true });
  await w.exporter.settled();
  const [bank, broker, store] = w.exporter.state().results;
  assert.equal(en(bank.send_error), 'your Il Conto refuses data from adapters nobody reviewed');
  assert.equal(en(broker.send_error), 'your Il Conto disconnected the extension: connect it again');
  assert.equal(en(store.send_error), 'your Il Conto disconnected the extension: connect it again');
  assert.equal(store.files, 1, 'its files are still there');
  // With its code, for the page's own words: the stop's, for the sources after it.
  assert.deepEqual([bank, broker, store].map((r) => r.send_code), ['unreviewed_source', 'signed_out', 'signed_out']);
  // Not sent: failed, as Il Conto's own browsers say it, though each read; its last run too.
  assert.deepEqual([bank, broker, store].map((r) => [r.status, r.reason, r.read]), [['failed', 'import_failed', true], ['failed', 'import_failed', true], ['failed', 'import_failed', true]]);
  assert.deepEqual((await w.exporter.sources()).map((s) => [s.last.ilconto, s.row.last_run.outcome, s.row.last_run.reason]), [[null, 'failed', 'import_failed'], [null, 'failed', 'import_failed'], [null, 'failed', 'import_failed']]);
});

test("Il Conto not answering: the shared pages' unreachable, not import_failed (it never got the data); each source tries", async () => {
  const silent = async () => {
    throw Object.assign(new Error("Il Conto at https://money.example didn't answer within 90 seconds"), { code: 'unreachable' });
  };
  const w = world({ server: { reviewBatch: silent, grants: silent, receipts: silent } });
  await withSources(w);
  await w.exporter.start({ ilconto: true, files: true });
  await w.exporter.settled();
  const results = w.exporter.state().results;
  assert.deepEqual(results.map((r) => [r.status, r.reason, r.send_code, r.read]), results.map(() => ['failed', 'unreachable', 'unreachable', true]));
  assert.deepEqual((await w.exporter.sources()).map((s) => [s.last.ilconto, s.row.last_run.reason]), results.map(() => [null, 'unreachable']));
  // Said by the shared pages, apart from a refused import.
  assert.equal(formats.reasonText('en', 'unreachable'), "Il Conto didn't answer");
  assert.notEqual(formats.reasonText('en', 'unreachable'), formats.reasonText('en', 'import_failed'));
});

test('too many grant tranches are refused before anything is sent of them', async () => {
  const w = world({ ends: { 'example.example-broker': (r) => ({ ...reportOf(r.adapter), outputs: { grants: Array(formats.LIMITS.grants + 1).fill({}) } }) } });
  await withSources(w, ['example.example-broker']);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.match(en(w.exporter.state().results[0].send_error), /5001 grant tranches are more than Il Conto takes at once/);
});

test('an export needs a destination, a connection for Il Conto, sources, and no run going on', async () => {
  const w = world({ connected: false });
  await assert.rejects(w.exporter.start({}), (e) => e.code === 'no_destination');
  await assert.rejects(w.exporter.start({ ilconto: true }), (e) => e.code === 'not_connected');
  await assert.rejects(w.exporter.start({ files: true }), (e) => e.code === 'no_sources');
  await withSources(w, ['example.example-bank']);
  await assert.rejects(w.exporter.start({ files: true, keys: ['bundled:nope'] }), (e) => e.code === 'no_sources');
  w.env.runner.current = {};
  await assert.rejects(w.exporter.start({ files: true }), (e) => e.code === 'busy');
  w.env.runner.current = null;
  // A source removed while its export ran keeps no last export.
  w.env.runner.start = async (request) => {
    await w.exporter.remove('bundled:example.example-bank');
    return reportOf(request.adapter);
  };
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  assert.deepEqual(await w.exporter.sources(), []);
});

test("a recipe's rows go as unreviewed, whatever its entry says of itself", async () => {
  const withRows = (r) => ({ ...reportOf(r.adapter), outputs: { transactions: [{ canonical_id: 't1', source: 'recipe.bank.example' }] } });
  for (const entry of [RECIPE, { ...RECIPE, review: 'reviewed' }, { ...RECIPE, review: { state: 'reviewed', reviewers: ['someone'] } }]) {
    const w = world({ ends: { recipe: withRows } });
    await w.exporter.add({ kind: 'recipe', entry }, 'https://bank.example/');
    await w.exporter.start({ ilconto: true });
    await w.exporter.settled();
    const [[, batch]] = w.sent;
    assert.deepEqual(batch.provenance, { adapter_id: 'recipe.bank.example', adapter_name: 'Recipe Bank', adapter_version: '2.0.0', review: 'unreviewed' });
  }
});

test("each balance's outcome as Il Conto answers it (kept, riding the review, refused with its code); an older Il Conto's answer counted as before", async () => {
  const bank = async (answer) => {
    const w = world({ server: { reviewBatch: async (batch) => ({ accepted: false, summary: { held: batch.records.length }, results: [], balances: answer(batch), review_run_id: 'run-r', run_id: null }) } });
    await withSources(w, ['example.example-bank']);
    await w.exporter.start({ keys: ['bundled:example.example-bank'], ilconto: true });
    await w.exporter.settled();
    const [result] = w.exporter.state().results;
    const { balances_sent: sent, balances: kept, balances_review: review, balances_refused: refused, balance_codes: codes } = result.sent;
    return [{ sent, kept, review, refused, codes }, en(result.sent_line)];
  };
  // Today's Il Conto: one result per balance (its 8a0526e1a).
  const statuses = [['kept'], ['review'], ['review'], ['invalid', 'bad_position'], ['forbidden']];
  const [today, line] = await bank((batch) => ({ kept: 1, results: batch.balances.map((_, index) => ({ index, status: statuses[index][0], ...(statuses[index][1] ? { code: statuses[index][1] } : {}) })) }));
  assert.deepEqual(today, { sent: 5, kept: 1, review: 2, refused: 2, codes: ['bad_position', 'forbidden'] });
  assert.match(line, /; 5 balances sent: 1 kept, 2 waiting for review, 2 refused \(bad_position, forbidden\)\.$/);
  // An older one answered only the balances it kept at once or refused: the rest rode the run, counted kept.
  const [older, was] = await bank(() => ({ kept: 0, results: [{ index: 3, status: 'invalid', code: 'currency_mismatch' }] }));
  assert.deepEqual(older, { sent: 5, kept: 4, review: 0, refused: 1, codes: ['currency_mismatch'] });
  assert.match(was, /; 5 balances sent: 4 kept, 1 refused \(currency_mismatch\)\.$/);
});

test("what Il Conto did with a run, the balances' outcome among it, goes in the run's log too, the kept record's with it (the operator's Morgan Stanley run of 2026-12-23)", async () => {
  // A run with its kept record (its network report), and one without.
  const withNetwork = (r) => ({ ...reportOf(r.adapter), logs: ['3 releases, 3 tranches'], network: networkOf(BUNDLED[r.adapter.id].manifest) });
  const w = world({ ends: { 'example.example-bank': withNetwork } });
  const logged = [];
  w.env.runLog = (...args) => logged.push(args);
  await withSources(w, ['example.example-bank', 'example.example-broker']);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  const [bank, broker] = w.exporter.state().results;
  const line = en(bank.sent_line);
  assert.match(line, /; \d+ balances sent: \d+ kept/);
  assert.deepEqual(bank.logs, ['3 releases, 3 tranches', line], "the adapter's lines, then what Il Conto did, in English");
  assert.deepEqual(logged.shift(), ['example.example-bank', networkOf(BUNDLED['example.example-bank'].manifest).started, line]);
  // A run with no kept record: in its result's log only.
  assert.equal(broker.logs.at(-1), en(broker.sent_line));
  assert.match(broker.logs.at(-1), /balances sent: 2 kept, 1 refused \(invalid\)/);
  assert.deepEqual(logged, []);
  // Without a run log to write to (a page's own exporter), the result's log still has it.
  const bare = world();
  await withSources(bare, ['example.example-broker']);
  await bare.exporter.start({ ilconto: true });
  await bare.exporter.settled();
  assert.match(bare.exporter.state().results[0].logs.at(-1), /balances sent/);
});

test("the page's saved files and the background's run end, at once, never drop each other's change to the sources list", async () => {
  let armed = false;
  let saving;
  const w = world({
    server: {
      reviewBatch: async (batch) => {
        armed = true;
        return { accepted: false, summary: { held: batch.records.length }, results: [], balances: { kept: 0, results: [] }, review_run_id: null, run_id: null };
      },
    },
  });
  // A storage slow enough that two read-then-writes interleave unless they wait for each other.
  const slow = () => new Promise((resolve) => setImmediate(resolve));
  const { get, set } = w.env.local;
  w.env.local.get = async (key) => {
    // Once the bank's data went to Il Conto, the background reads the list to keep that; the page
    // saves the bank's files (both destinations) at that moment.
    if (armed) {
      armed = false;
      saving = w.exporter.saved('bundled:example.example-bank', w.exporter.state().started_at);
    }
    await slow();
    // A copy, as the browser's storage gives.
    const got = structuredClone(await get(key));
    await slow();
    return got;
  };
  w.env.local.set = async (values) => {
    for (let i = 0; i < 4; i += 1) await slow();
    await set(values);
  };
  await withSources(w, ['example.example-bank', 'example.example-store']);
  await w.exporter.start({ keys: ['bundled:example.example-bank'], ilconto: true, files: true });
  await w.exporter.settled();
  await saving;
  // Then, at once: a source removed and another added, as two pages might.
  await Promise.all([w.exporter.remove('bundled:example.example-store'), w.exporter.add({ kind: 'bundled', id: 'example.example-broker' }, 'https://broker.example/')]);
  const [bank, ...others] = (await w.exporter.sources());
  assert.deepEqual([bank.last.ilconto, bank.last.files, bank.row.last_run.outcome], ['2026-11-24T10:00:00.000Z', '2026-11-24T10:00:00.000Z', 'complete']);
  assert.deepEqual(others.map((s) => s.key), ['bundled:example.example-broker']);
  // A change that fails keeps nothing, and the next one still goes.
  await assert.rejects(w.exporter.again('bundled:nope'), (e) => e.code === 'no_source');
  await w.exporter.again('bundled:example.example-bank');
  assert.deepEqual((await w.exporter.sources())[0].last, { ilconto: null, files: null });
});

test('what serves a tab ("On this site", ADR-1002 decision 28): each bundled or installed adapter on its hosts, a source or not, with its last run', async () => {
  const w = world();
  assert.deepEqual(await w.exporter.here('http://bank.example/'), { host: null, adapters: [] }, 'an https page only');
  assert.deepEqual(await w.exporter.here('not a url'), { host: null, adapters: [] });
  assert.deepEqual(await w.exporter.here(null), { host: null, adapters: [] });
  assert.deepEqual(await w.exporter.here('https://elsewhere.example/'), { host: 'elsewhere.example', adapters: [] });
  // The bank's: its bundled adapter and the local copy, neither a source yet.
  assert.deepEqual((await w.exporter.here('https://bank.example/accounts')).adapters, [
    { kind: 'bundled', id: 'example.example-bank', key: 'bundled:example.example-bank', name: 'Example Bank', source: false, last_run: null, replaced_by: null, unsent: null, start: null },
    { kind: 'community', id: 'local.my-bank', key: 'community:local.my-bank', name: 'My Bank', source: false, last_run: null, replaced_by: null, unsent: null, start: null },
  ]);
  await withSources(w, ['example.example-bank']);
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  const [bank] = (await w.exporter.here('https://bank.example/accounts')).adapters;
  assert.deepEqual([bank.source, bank.last_run.outcome], [true, 'complete']);
  // A manifest that no longer reads serves nothing.
  w.env.community.all = async () => ({ broken: { manifest: { id: 'broken' } } });
  assert.deepEqual((await w.exporter.here('https://bank.example/')).adapters.map((a) => a.id), ['example.example-bank']);
});

test('"Add sources" (ADR-1350): why each adapter is ticked, from the tabs of the window, the receipts Il Conto has and the runs in this browser', async () => {
  const known = [];
  const w = world({ server: { known: async (manifest, kinds) => { known.push([manifest.id, kinds]); return { receipts: manifest.id === 'example.example-store' ? [{ store: 'store.example', id: 'R-1', complete: true, imported_at: '2026-11-20T10:00:00Z' }] : [] }; } } });
  w.env.tabs = async () => [
    { id: 1, windowId: 1, url: 'https://broker.example/portfolio' },
    { id: 2, windowId: 2, url: 'https://bank.example/accounts' },
    { id: 3, windowId: 1, url: 'about:blank' },
    { id: 4, windowId: 1, url: 'not a page' },
    { windowId: 1, url: 'https://bank.example/no-id' },
  ];
  // Not asked for: no reasons, nothing asked of Il Conto.
  assert.deepEqual((await w.exporter.choices()).map((c) => Object.keys(c)), [0, 1, 2, 3].map(() => ['kind', 'id', 'name', 'url', 'type', 'countries', 'outputs', 'terms']));
  w.kept[activity.KEY] = { runs: { 'local.my-bank': { ended: '2026-11-20T10:00:00.000Z' }, 'example.example-bank': { ended: null } } };
  const why = async (options) => (await w.exporter.choices({ suggest: true, ...options })).map((c) => [c.id, c.why, c.url]);
  assert.deepEqual(await why({ windowId: 1 }), [
    ['example.example-bank', null, 'https://bank.example/'],
    // Open in this window: that tab's page.
    ['example.example-broker', 'open', 'https://broker.example/portfolio'],
    ['example.example-store', 'receipts', 'https://www.store.example/'],
    ['local.my-bank', 'ran', 'https://bank.example/'],
  ]);
  assert.deepEqual(known, [['example.example-store', ['receipts']]], 'asked only of the one reading receipts');
  // Any window: the bank's tab in the other counts too.
  assert.equal((await why({}))[0][1], 'open');
  // Il Conto asked nothing while a run goes on (its guard holds the background's requests), nor when it fails, nor when not connected.
  known.length = 0;
  w.env.runner.current = { id: 'r' };
  assert.equal((await why({ windowId: 1 }))[2][1], null);
  w.env.runner.current = null;
  w.env.server.known = async () => { throw new Error('unreachable'); };
  assert.equal((await why({ windowId: 1 }))[2][1], null);
  w.env.server.known = async () => null;
  assert.equal((await why({ windowId: 1 }))[2][1], null);
  w.env.server.state = async () => ({ connected: false });
  assert.equal((await why({ windowId: 1 }))[2][1], null);
  assert.deepEqual(known, []);
  // No tabs to look at, a manifest that no longer reads: offered, never ticked.
  w.env.tabs = async () => { throw new Error('no tabs'); };
  w.env.community.all = async () => ({ broken: { manifest: { id: 'broken', name: 'Broken', hosts: ['bank.example'] } } });
  delete w.kept[activity.KEY];
  assert.deepEqual((await why({ windowId: 1 })).map((c) => c[1]), [null, null, null, null]);
});

test('"Add sources" (Il Conto\'s ADR-1352): the banks and brokers the person has accounts with are ticked, each first export after the last day Il Conto has', async () => {
  const asked = [];
  let answer = [{ domain: 'bank.example', last_day: '2026-11-30' }, { domain: 'broker.example', last_day: null }];
  const w = world({ server: { institutions: async (institutions, countries) => { asked.push([institutions, countries]); return answer; } } });
  const why = async () => (await w.exporter.choices({ suggest: true, windowId: 1 })).map((c) => [c.id, c.why, c.from]);
  assert.deepEqual(await why(), [
    // The bank's last day the 30th: its first export from the 1st.
    ['example.example-bank', 'account', '2026-12-01'],
    // An account with no day yet (not mapped): everything.
    ['example.example-broker', 'account', null],
    // A store's adapter isn't asked about, nor ticked by them.
    ['example.example-store', null, null],
    ['local.my-bank', 'account', '2026-12-01'],
  ]);
  // Every adapter reading accounts' institutions, once each, in their countries.
  assert.deepEqual(asked, [[[{ name: 'Example Bank', domain: 'bank.example' }, { name: 'Example Broker', domain: 'broker.example' }], ['CA']]]);
  // Adapters of other countries are asked apart, each answer its own: a bare name is found only in its adapter's countries.
  asked.length = 0;
  const elsewhere = { ...BUNDLED['example.example-broker'], manifest: { ...BUNDLED['example.example-broker'].manifest, countries: ['NZ', 'AU', 'AU'], institutions: [{ name: 'Example Broker', domain: 'broker.example', aliases: ['Synthetic Broker'] }] } };
  const plain = { ...BUNDLED['example.example-bank'], manifest: { ...BUNDLED['example.example-bank'].manifest, countries: undefined } };
  w.env.bundled = async () => ({ ...BUNDLED, 'example.example-broker': elsewhere, 'example.example-bank': plain });
  w.env.server.institutions = async (institutions, countries) => {
    asked.push([institutions, countries]);
    return countries.length === 0 ? [{ domain: 'bank.example', last_day: '2026-11-29' }] : [{ domain: 'broker.example', last_day: '2026-11-30' }];
  };
  assert.deepEqual((await why()).slice(0, 2), [['example.example-bank', 'account', '2026-11-30'], ['example.example-broker', 'account', '2026-12-01']]);
  assert.deepEqual(asked.map(([institutions, countries]) => [institutions.map((i) => i.domain), countries]), [[['bank.example'], []], [['broker.example'], ['AU', 'NZ']], [['bank.example'], ['CA']]]);
  assert.deepEqual(asked[1][0], [{ name: 'Example Broker', domain: 'broker.example', aliases: ['Synthetic Broker'] }]);
  w.env.bundled = async () => BUNDLED;
  w.env.server.institutions = async (institutions, countries) => { asked.push([institutions, countries]); return answer; };
  // An adapter of several institutions starts after the earliest of those found; a tab open on its site still says so first.
  w.env.bundled = async () => ({ ...BUNDLED, 'example.example-bank': { ...BUNDLED['example.example-bank'], manifest: { ...BUNDLED['example.example-bank'].manifest, institutions: [{ name: 'Example Bank', domain: 'bank.example' }, { name: 'Example, Bank Two', domain: 'two.example' }] } } });
  answer = [{ domain: 'bank.example', last_day: '2026-11-30' }, { domain: 'two.example', last_day: '2026-10-31' }];
  w.env.tabs = async () => [{ id: 1, windowId: 1, url: 'https://bank.example/accounts' }];
  assert.deepEqual((await why())[0], ['example.example-bank', 'open', '2026-11-01']);
  // An older Il Conto (no route: 404), or one that fails: ticked as before, every export from the start.
  w.env.server.institutions = async () => { throw new Error('404'); };
  w.env.tabs = async () => [];
  assert.deepEqual((await why()).map((c) => c.slice(1)), [[null, null], [null, null], [null, null], [null, null]]);
  // Not connected, or a run going on: not asked.
  asked.length = 0;
  w.env.server.institutions = async (institutions) => { asked.push(institutions); return answer; };
  w.env.server.state = async () => ({ connected: false });
  assert.deepEqual((await why())[0], ['example.example-bank', null, null]);
  assert.deepEqual(asked, []);
  // Only receipts adapters: nothing to ask.
  w.env.server.state = async () => ({ connected: true });
  w.env.bundled = async () => ({ 'example.example-store': BUNDLED['example.example-store'] });
  w.env.community.all = async () => ({});
  assert.deepEqual(await why(), [['example.example-store', null, null]]);
  assert.deepEqual(asked, []);
});

test('"Add sources" (Il Conto\'s ADR-1353): the adapters that brought the person\'s data are theirs, ticked first with the last day; one stopped is ticked by nothing; an older Il Conto says none', async () => {
  let answer = {
    used: [
      { adapter_id: 'example.example-bank', adapter_version: '1.0.0', package_sha256: 'a'.repeat(64), last_used: '2026-11-02' },
      { adapter_id: 'example.example-bank', adapter_version: '1.1.0', package_sha256: 'b'.repeat(64), last_used: '2026-12-01' },
      { adapter_id: 'example.example-bank', adapter_version: '0.9.0', package_sha256: 'c'.repeat(64), last_used: '2026-10-01' },
      { adapter_id: 'example.example-broker', adapter_version: '1.0.0', package_sha256: 'a'.repeat(64), last_used: '2026-12-02' },
    ],
    stopped: [{ adapter_id: 'example.example-broker', stopped_at: '2026-12-03T10:00:00Z' }, { adapter_id: 'local.my-bank', stopped_at: '2026-12-03T10:00:00Z' }],
  };
  const w = world({ server: { adapters: async () => answer, institutions: async () => [{ domain: 'bank.example', last_day: '2026-11-30' }, { domain: 'broker.example', last_day: null }] } });
  // The bank's tab open: still "yours" (its page the tab's); the broker's and the local bank's, stopped, ticked by nothing, though an account or a tab would.
  w.env.tabs = async () => [{ id: 1, windowId: 1, url: 'https://bank.example/accounts' }, { id: 2, windowId: 1, url: 'https://broker.example/portfolio' }];
  const why = async () => (await w.exporter.choices({ suggest: true, windowId: 1 })).map((c) => [c.id, c.why, c.last_used, c.stopped, c.url]);
  assert.deepEqual(await why(), [
    ['example.example-bank', 'yours', '2026-12-01', undefined, 'https://bank.example/accounts'],
    ['example.example-broker', null, undefined, true, 'https://broker.example/'],
    ['example.example-store', null, undefined, undefined, 'https://www.store.example/'],
    ['local.my-bank', null, undefined, true, 'https://bank.example/'],
  ]);
  // Its page as it is without a tab.
  w.env.tabs = async () => [];
  assert.deepEqual((await why())[0], ['example.example-bank', 'yours', '2026-12-01', undefined, 'https://bank.example/']);
  // An older Il Conto (null, no route), or one that fails: the other signals, as before.
  for (const older of [async () => null, async () => { throw new Error('unreachable'); }]) {
    w.env.server.adapters = older;
    assert.deepEqual((await why()).map((c) => c[1]), ['account', 'account', null, 'account']);
  }
  // Not connected: not asked.
  answer = null;
  w.env.server.state = async () => ({ connected: false });
  w.env.server.adapters = async () => assert.fail('asked');
  assert.deepEqual((await why()).map((c) => c[1]), [null, null, null, null]);
  // "Stop suggesting this" and its way back go to Il Conto.
  const said = [];
  w.env.server.stopSuggesting = async (id) => said.push(['stop', id]);
  w.env.server.suggestAgain = async (id) => said.push(['again', id]);
  await w.exporter.stopSuggesting('example.example-bank');
  await w.exporter.suggestAgain('example.example-bank');
  assert.deepEqual(said, [['stop', 'example.example-bank'], ['again', 'example.example-bank']]);
});

test("a run Il Conto took something of: its adapter and package said as the person's (Il Conto's ADR-1353); nothing taken, a refusal, or an Il Conto without the route changes nothing", async () => {
  const used = [];
  const w = world({ server: { adapterUsed: async (body) => { used.push(body); return body; } } });
  w.env.packageOf = async (adapter) => `${adapter.id.length.toString(16)}`.padStart(64, '0');
  await withSources(w);
  await w.exporter.start({ ilconto: true, files: true });
  await w.exporter.settled();
  const sum = (id) => `${id.length.toString(16)}`.padStart(64, '0');
  assert.deepEqual(used, ['example.example-bank', 'example.example-broker', 'example.example-store'].map((id) => ({ adapter_id: id, adapter_version: '1.0.0', package_sha256: sum(id) })));
  // To files only: nothing went to Il Conto, nothing said.
  used.length = 0;
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  assert.deepEqual(used, []);
  // A run that read nothing to send (no batch, grants or receipts): not one that brought data.
  w.env.runner.start = async (request) => ({ ...reportOf(request.adapter), outputs: {}, result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  await w.exporter.start({ ilconto: true, keys: ['bundled:example.example-bank'] });
  await w.exporter.settled();
  assert.deepEqual(used, []);
  // Refused: nothing taken.
  const refusing = world({ server: { adapterUsed: async (body) => used.push(body), reviewBatch: async () => { throw Object.assign(new Error('refused'), { code: 'unreviewed_source' }); } } });
  refusing.env.packageOf = w.env.packageOf;
  await withSources(refusing, ['example.example-bank']);
  await refusing.exporter.start({ ilconto: true });
  await refusing.exporter.settled();
  assert.deepEqual(used, []);
  // An Il Conto without the route (404), or a package that can't be read: the run is as it was.
  for (const broken of [{ adapterUsed: async () => { throw Object.assign(new Error('no such route'), { code: 'not_found' }); } }, {}]) {
    const older = world({ server: broken });
    older.env.packageOf = async () => { throw new Error('no adapter'); };
    await withSources(older, ['example.example-bank']);
    await older.exporter.start({ ilconto: true });
    await older.exporter.settled();
    assert.deepEqual(older.exporter.state().results.map((r) => [r.status, r.send_error || null]), [['complete', null]]);
  }
});

test('"Export now" on the person\'s tab: on that tab as it is, a source or not, alone; its source\'s days move, a non-source keeps nothing', async () => {
  const w = world();
  // Not a source: run on the tab, from as far back as the adapter goes, its data out; no source kept.
  const one = await w.exporter.start({ here: { tabId: 7, url: 'https://bank.example/accounts', adapter: { kind: 'bundled', id: 'example.example-bank' } }, files: true });
  assert.equal(one.one, true);
  await w.exporter.settled();
  assert.deepEqual(w.runs.map((r) => [r.tabId, r.url, r.since, r.trigger]), [[7, undefined, undefined, 'all']]);
  assert.equal(w.exporter.state().results[0].status, 'complete');
  assert.equal(w.exporter.files('bundled:example.example-bank').length > 0, true, 'its files, for Save files');
  assert.deepEqual(await w.exporter.sources(), [], 'Export now adds no source');
  // A source: its own days, run on the tab given (never another of its site's).
  await withSources(w, ['example.example-bank']);
  w.env.tabs = async () => [{ id: 9, url: 'https://bank.example/home', active: true }];
  await w.exporter.start({ here: { tabId: 7, url: 'https://bank.example/accounts', adapter: { kind: 'bundled', id: 'example.example-bank' } }, ilconto: true });
  await w.exporter.settled();
  assert.deepEqual(w.runs.at(-1).tabId, 7);
  const [source] = await w.exporter.sources();
  assert.notEqual(source.last.ilconto, null, 'its last export to Il Conto moved');
  assert.equal(source.url, 'https://bank.example/accounts');
  assert.equal(Object.prototype.hasOwnProperty.call((await w.env.local.get(exporter.SOURCES))[exporter.SOURCES][0], 'tabId'), false, 'the tab is never kept');
  // Refused: no such site script (or a recipe), no tab.
  for (const adapter of [{ kind: 'bundled', id: 'nope' }, { kind: 'recipe', entry: RECIPE }, null]) {
    await assert.rejects(w.exporter.start({ here: { tabId: 7, url: 'https://bank.example/', adapter }, files: true }), (e) => e.code === 'adapter_unknown');
  }
  await assert.rejects(w.exporter.start({ here: { tabId: undefined, url: 'https://bank.example/', adapter: { kind: 'bundled', id: 'example.example-bank' } }, files: true }), (e) => e.code === 'tab_gone');
  assert.equal(w.exporter.running, false);
});

test("to an Il Conto that doesn't list it takes the provenance's countries, none are sent (an older one refuses the field, and the batch)", async () => {
  for (const server of [{ capabilities: async () => [] }, { capabilities: undefined }]) {
    const w = world({ server });
    await withSources(w, ['example.example-bank']);
    await w.exporter.start({ ilconto: true });
    await w.exporter.settled();
    const [[, batch]] = w.sent;
    assert.deepEqual(batch.provenance, { adapter_id: 'example.example-bank', adapter_name: 'Example Bank', adapter_version: '1.0.0', review: 'reviewed' });
  }
  assert.equal(exporter.CAPABILITIES.countries, 'import.provenance.countries');
});

test("a run's blocked writes by path go in its report only to an Il Conto that lists them", async () => {
  const withWrites = (r) => {
    const manifest = BUNDLED[r.adapter.id].manifest;
    const network = networkOf(manifest);
    network.blocked.push({ host: 'bank.example', reads: 0, writes: 1, unknown: 0, first: network.started, last: network.started, blocked_writes: [{ method: 'POST', path: '/__page/x', query: true, count: 1, refused: false }] });
    return { ...reportOf(r.adapter), network };
  };
  for (const [capabilities, kept] of [[['import.provenance.countries', 'network.blocked_writes'], true], [['import.provenance.countries'], false]]) {
    const w = world({ ends: { 'example.example-bank': withWrites }, server: { capabilities: async () => capabilities } });
    await withSources(w, ['example.example-bank']);
    await w.exporter.start({ ilconto: true });
    await w.exporter.settled();
    const [[, batch]] = w.sent;
    const bank = batch.network_report.blocked.find((b) => b.host === 'bank.example');
    assert.equal(bank.writes, 1);
    assert.equal('blocked_writes' in bank, kept, String(capabilities));
  }
  assert.equal(exporter.CAPABILITIES.blockedWrites, 'network.blocked_writes');
});

test("a run's own files go in its report as `own_files` only to an Il Conto that lists it; an older one gets the institution's own site, as before", async () => {
  // The live failure of 2026-11-29: an Il Conto without the kind refused the report ("unknown variant `own_files`").
  const withOwnFiles = (r) => {
    const manifest = BUNDLED[r.adapter.id].manifest;
    const network = networkOf(manifest);
    network.own_domains = ['bank.example'];
    network.contacted.push({ host: 'assets.bank.example', reads: 2, writes: 0, first: network.started, last: network.started });
    return { ...reportOf(r.adapter), network };
  };
  const NEW = ['import.provenance.countries', 'network.blocked_writes', 'network.own_files'];
  for (const [capabilities, what] of [
    [NEW, { kind: 'own_files', domain: 'bank.example' }],
    [['import.provenance.countries', 'network.blocked_writes'], { kind: 'institution', name: 'Example Bank' }],
    [[], { kind: 'institution', name: 'Example Bank' }],
  ]) {
    const w = world({ ends: { 'example.example-bank': withOwnFiles }, server: { capabilities: async () => capabilities } });
    await withSources(w, ['example.example-bank']);
    await w.exporter.start({ ilconto: true });
    await w.exporter.settled();
    // The report rides the records' review batch: that batch is what an older Il Conto refused whole.
    const [[path, batch]] = w.sent;
    assert.equal(path, 'batch');
    assert.deepEqual(batch.network_report.contacted.find((c) => c.host === 'assets.bank.example').what, what, String(capabilities));
    const [result] = w.exporter.state().results;
    assert.deepEqual([result.status, result.sent.network], ['complete', 'kept']);
  }
  assert.equal(exporter.CAPABILITIES.ownFiles, 'network.own_files');
});

test("a page the adapter opened goes in its report as `navigation` only to an Il Conto that lists it; an older one gets a `fetch` of it, and the export goes through", async () => {
  // The deployed usable-2026-11-30c knows no `navigation` (Il Conto's ADR-1228, amended 2026-12-01).
  const withPages = (r) => {
    const manifest = BUNDLED[r.adapter.id].manifest;
    const network = networkOf(manifest);
    const host = network.requests[0].host;
    network.requests.push({ kind: 'navigation', method: 'GET', host, path: '/orders?year=2026', status: 200, size: 52000, at: network.started });
    return { ...reportOf(r.adapter), network };
  };
  const NAVIGATION = ['import.provenance.countries', 'network.blocked_writes', 'network.own_files', 'network.navigation'];
  for (const [capabilities, kind] of [
    [NAVIGATION, 'navigation'],
    [['import.provenance.countries', 'network.blocked_writes', 'network.own_files'], 'fetch'],
    [[], 'fetch'],
  ]) {
    // The records' batch carries the report (a bank), or it goes after the receipts file with its run (a store).
    for (const [id, path] of [['example.example-bank', 'batch'], ['example.example-store', 'network']]) {
      const w = world({ ends: { [id]: withPages }, server: { capabilities: async () => capabilities } });
      await withSources(w, [id]);
      await w.exporter.start({ ilconto: true });
      await w.exporter.settled();
      const sent = w.sent.find((s) => s[0] === path);
      const network = path === 'batch' ? sent[1].network_report : sent[2];
      const page = network.requests.find((q) => q.path === '/orders?year=2026');
      assert.deepEqual([page.kind, page.method, page.status, page.size], [kind, 'GET', 200, 52000], `${id} ${capabilities}`);
      assert.equal(page.host, network.requests[0].host);
      assert.equal(network.requests.length, 3, 'no request dropped');
      const [result] = w.exporter.state().results;
      assert.deepEqual([result.status, result.sent.network], ['complete', 'kept'], `${id} ${capabilities}`);
    }
  }
  assert.equal(exporter.CAPABILITIES.navigation, 'network.navigation');
});

test("a receipt's 1.1 fields go to an Il Conto only as it lists each; its files keep them all", async () => {
  // An older Il Conto holds a receipt with a field it doesn't know back (Il Conto's ADR-1200).
  const withNew = (r) => {
    const base = reportOf(r.adapter);
    const [first] = base.outputs.receipts;
    const receipt = {
      ...first,
      taxes: [{ code: null, label: 'VAT 19%', rate: '19', amount: '1.60', included: true }, { code: null, label: 'Fee tax', rate: null, amount: '0.10', included: false }],
      tenders: [
        { method: 'card', card_brand: 'VISA', card_last4: '4242', amount: '10.00', charged: { amount: '14.10', currency: 'CAD' }, paid_on: '2026-10-03' },
        { method: 'gift_card', card_brand: null, card_last4: null, amount: '1.00' },
      ],
    };
    return { ...base, outputs: { ...base.outputs, receipts: [receipt] } };
  };
  const ALL = ['receipts.tax_included', 'receipts.tender_charged', 'receipts.tender_paid_on'];
  const sentTo = async (capabilities, files = false) => {
    const w = world({ ends: { 'example.example-store': withNew }, server: { capabilities: async () => capabilities } });
    await withSources(w, ['example.example-store']);
    await w.exporter.start({ ilconto: true, files });
    await w.exporter.settled();
    const [, file] = w.sent.find((s) => s[0] === 'receipts');
    return { receipt: file.receipts[0], w };
  };
  const all = await sentTo(ALL, true);
  assert.deepEqual(all.receipt.taxes.map((t) => [t.label, t.included]), [['VAT 19%', true], ['Fee tax', false]]);
  assert.deepEqual(all.receipt.tenders[0].charged, { amount: '14.10', currency: 'CAD' });
  assert.equal(all.receipt.tenders[0].paid_on, '2026-10-03');
  // The file saved holds every field, whatever the server takes.
  const saved = JSON.parse(all.w.exporter.filePart('bundled:example.example-store', 0, 0)).receipts[0];
  assert.deepEqual([saved.taxes[0].included, saved.tenders[0].charged.currency, saved.tenders[0].paid_on], [true, 'CAD', '2026-10-03']);
  // None listed: a tax in the prices left out (as before 1.1), the other without `included`; no charge in another currency, no pay day.
  for (const capabilities of [[], ['import.provenance.countries']]) {
    const { receipt } = await sentTo(capabilities);
    assert.deepEqual(receipt.taxes, [{ code: null, label: 'Fee tax', rate: null, amount: '0.10' }], String(capabilities));
    assert.deepEqual(receipt.tenders, [
      { method: 'card', card_brand: 'VISA', card_last4: '4242', amount: '10.00' },
      { method: 'gift_card', card_brand: null, card_last4: null, amount: '1.00' },
    ]);
  }
  // Each on its own.
  const charged = (await sentTo(['receipts.tender_charged'])).receipt;
  assert.deepEqual([charged.taxes.length, charged.tenders[0].charged.amount, 'paid_on' in charged.tenders[0]], [1, '14.10', false]);
  const paid = (await sentTo(['receipts.tender_paid_on'])).receipt;
  assert.deepEqual(['charged' in paid.tenders[0], paid.tenders[0].paid_on], [false, '2026-10-03']);
  const taxed = (await sentTo(['receipts.tax_included'])).receipt;
  assert.deepEqual([taxed.taxes.length, taxed.taxes[0].included, 'charged' in taxed.tenders[0]], [2, true, false]);
  // A receipt without taxes or tenders goes as it is.
  assert.deepEqual(exporter.receiptsFor([{ id: 'r' }], []), [{ id: 'r' }]);
  assert.deepEqual([exporter.CAPABILITIES.taxIncluded, exporter.CAPABILITIES.tenderCharged, exporter.CAPABILITIES.tenderPaidOn], ALL);
});

test("a review batch's counts: the rows Il Conto attached to a line already there are matched, not new; the lines filled in come from its summary", () => {
  // CTFS, live 2026-12-04: Il Conto's counts.new had 20 rows attached to lines already there, none inserted.
  const answer = { counts: { new: 20, duplicates: 4, refused: 0, unmapped: 0, waiting: 0, waiting_because: [] }, summary: { inserted: 0, attached: 20, replaced: 0, duplicates: 4, filled_in: 4 } };
  assert.deepEqual(exporter.countsOf(answer), { new: 0, matched: 20, filled_in: 4, duplicates: 4, refused: 0, unmapped: 0, waiting: 0, waiting_because: [] });
  // Inserted and replaced rows stay new; without a summary, nothing is matched or filled in.
  assert.deepEqual([exporter.countsOf({ counts: { new: 5 }, summary: { inserted: 3, attached: 2 } }).new, exporter.countsOf({ counts: { new: 5 } }).matched, exporter.countsOf({ counts: { new: 5 } }).filled_in], [3, 0, 0]);
  // An Il Conto that splits them itself: its counts as they are, never matched taken out twice.
  const split = { counts: { new: 1, matched: 20, filled_in: 18, duplicates: 4, refused: 0, unmapped: 0, waiting: 0, waiting_because: [] }, summary: { inserted: 1, attached: 20, duplicates: 4, filled_in: 18 } };
  assert.deepEqual(exporter.countsOf(split), split.counts);
  // Its matched without filled_in: that from the summary.
  assert.deepEqual(exporter.countsOf({ counts: { new: 0, matched: 2 }, summary: { attached: 2, filled_in: 1 } }), { new: 0, matched: 2, filled_in: 1 });
  // An Il Conto that gives no counts: worked out from its summary, as before, attached ones matched.
  assert.deepEqual(exporter.countsOf({ summary: { inserted: 1, attached: 2, replaced: 1, duplicates: 3, held: 1, review: 0, filled_in: 1 } }), { new: 2, matched: 2, filled_in: 1, duplicates: 3, refused: 0, unmapped: 1, waiting: 0, waiting_because: [] });
});

test("a line's return day (receipts format 1.2) goes only to a server that lists receipts.line_return_by; the others get the line without it", () => {
  const receipt = { id: 'r', lines: [{ line_no: 1, kind: 'item', return_by: '2026-12-31' }, { line_no: 2, kind: 'fee' }] };
  const v11 = ['receipts.tax_included', 'receipts.tender_charged', 'receipts.tender_paid_on'];
  assert.equal(exporter.CAPABILITIES.lineReturnBy, 'receipts.line_return_by');
  // Every field taken: the receipts as they are.
  const all = [receipt];
  assert.equal(exporter.receiptsFor(all, [...v11, 'receipts.line_return_by', 'receipts.line_seller', 'receipts.line_department_path', 'receipts.store_document', 'receipts.document_only']), all);
  // Only it taken, or all but it.
  assert.equal(exporter.receiptsFor([receipt], ['receipts.line_return_by'])[0].lines[0].return_by, '2026-12-31');
  for (const takes of [v11, []]) {
    assert.deepEqual(exporter.receiptsFor([receipt], takes)[0].lines, [{ line_no: 1, kind: 'item' }, { line_no: 2, kind: 'fee' }], String(takes));
  }
  // The receipt itself unchanged.
  assert.equal(receipt.lines[0].return_by, '2026-12-31');
});

test("a line's seller and department path (receipts format 1.3) go only to a server that lists receipts.line_seller and receipts.line_department_path; the department itself always goes", () => {
  const receipt = { id: 'r', lines: [{ line_no: 1, kind: 'item', department: 'Books', department_path: ['Books', 'Fiction'], seller: 'A seller', return_by: '2026-12-31' }] };
  const v12 = ['receipts.tax_included', 'receipts.tender_charged', 'receipts.tender_paid_on', 'receipts.line_return_by'];
  assert.deepEqual([exporter.CAPABILITIES.lineSeller, exporter.CAPABILITIES.lineDepartmentPath], ['receipts.line_seller', 'receipts.line_department_path']);
  const lineOf = (takes) => exporter.receiptsFor([receipt], takes)[0].lines[0];
  assert.deepEqual(lineOf(v12), { line_no: 1, kind: 'item', department: 'Books', return_by: '2026-12-31' });
  assert.deepEqual(lineOf([...v12, 'receipts.line_seller']), { line_no: 1, kind: 'item', department: 'Books', return_by: '2026-12-31', seller: 'A seller' });
  assert.deepEqual(lineOf([...v12, 'receipts.line_department_path']), { line_no: 1, kind: 'item', department: 'Books', return_by: '2026-12-31', department_path: ['Books', 'Fiction'] });
  assert.deepEqual(lineOf(['receipts.line_seller', 'receipts.line_department_path']), { line_no: 1, kind: 'item', department: 'Books', seller: 'A seller', department_path: ['Books', 'Fiction'] });
});

test("a receipt's store document (Il Conto's ADR-1431) goes only to a server that lists receipts.store_document; a run to it is told so (ctx.extension.takes), one for files alone isn't; the file keeps it", async () => {
  assert.equal(exporter.CAPABILITIES.storeDocument, 'receipts.store_document');
  assert.deepEqual([...exporter.RUN_TAKES], ['receipts.store_document', 'receipts.document_only']);
  const document = { media_type: 'text/html', file_name: 'order.html', sha256: 'a'.repeat(64), data: 'PGh0bWw+' };
  const receipt = { id: 'r', lines: [{ line_no: 1, kind: 'item' }], document };
  assert.deepEqual(exporter.receiptsFor([receipt], ['receipts.store_document'])[0].document, document);
  assert.equal('document' in exporter.receiptsFor([receipt], ['receipts.line_seller'])[0], false);
  assert.equal('document' in exporter.receiptsFor([{ id: 'r', lines: [] }], ['receipts.store_document'])[0], false);
  assert.equal(receipt.document, document);
  const withDocument = (r) => {
    const base = reportOf(r.adapter);
    return { ...base, outputs: { ...base.outputs, receipts: base.outputs.receipts.map((x) => ({ ...x, document })) } };
  };
  const sentTo = async (capabilities, destinations) => {
    const w = world({ ends: { 'example.example-store': withDocument }, server: { capabilities: async () => capabilities } });
    await withSources(w, ['example.example-store']);
    await w.exporter.start(destinations);
    await w.exporter.settled();
    const sent = w.sent.find((x) => x[0] === 'receipts');
    return { run: w.runs.at(-1), receipt: sent && sent[1].receipts[0], w };
  };
  const taken = await sentTo(['receipts.store_document', 'receipts.line_seller'], { ilconto: true, files: true });
  assert.deepEqual([taken.run.takes, taken.receipt.document], [['receipts.store_document'], document]);
  assert.deepEqual(JSON.parse(taken.w.exporter.filePart('bundled:example.example-store', 0, 0)).receipts[0].document, document);
  const older = await sentTo(['receipts.line_seller'], { ilconto: true });
  assert.deepEqual(['takes' in older.run, 'document' in older.receipt], [false, false]);
  const files = await sentTo(['receipts.store_document'], { files: true });
  assert.equal('takes' in files.run, false);
});

test("a receipt's document alone (format 1.4, Il Conto's ADR-1454) goes only to a server that lists receipts.document_only and receipts.store_document; a run to it is told so; the others get the receipts without it", async () => {
  assert.equal(exporter.CAPABILITIES.documentOnly, 'receipts.document_only');
  const document = { media_type: 'text/html', sha256: 'a'.repeat(64), data: 'PGh0bWw+' };
  const receipt = { id: 'r', lines: [{ line_no: 1, kind: 'item' }] };
  const alone = { id: 'old', document_only: true, document };
  const both = ['receipts.store_document', 'receipts.document_only'];
  assert.deepEqual(exporter.receiptsFor([receipt, alone], both), [receipt, alone]);
  for (const takes of [['receipts.store_document'], ['receipts.document_only'], []]) {
    assert.deepEqual(exporter.receiptsFor([receipt, alone], takes), [receipt], String(takes));
  }
  const withAlone = (r) => {
    const base = reportOf(r.adapter);
    return { ...base, outputs: { ...base.outputs, receipts: [...base.outputs.receipts, alone] } };
  };
  const sentTo = async (capabilities) => {
    const w = world({ ends: { 'example.example-store': withAlone }, server: { capabilities: async () => capabilities } });
    await withSources(w, ['example.example-store']);
    await w.exporter.start({ ilconto: true });
    await w.exporter.settled();
    const sent = w.sent.find((x) => x[0] === 'receipts');
    return { run: w.runs.at(-1), receipts: sent ? sent[1].receipts : [] };
  };
  const taken = await sentTo([...both, 'receipts.line_seller']);
  assert.deepEqual(taken.run.takes, both);
  assert.deepEqual(taken.receipts.filter((r) => r.document_only), [alone]);
  const older = await sentTo(['receipts.store_document']);
  assert.deepEqual(older.run.takes, ['receipts.store_document']);
  assert.equal(older.receipts.some((r) => r.document_only), false);
});

test("each source's result holds its run's log (names and counts), for the export page's driver and the operator; none before it ran", async () => {
  const w = world({ ends: { 'example.example-bank': (r) => ({ ...reportOf(r.adapter), logs: ['Example Bank: 2 accounts read', "Example Bank: 1 statement couldn't be read"] }) } });
  await withSources(w, ['example.example-bank', 'example.example-broker']);
  const started = await w.exporter.start({ files: true });
  assert.deepEqual(started.results.map((r) => r.logs), [[], []]);
  await w.exporter.settled();
  assert.deepEqual(w.exporter.state().results.map((r) => r.logs), [['Example Bank: 2 accounts read', "Example Bank: 1 statement couldn't be read"], []]);
});

test("receipts held in the Inbox, refused ones and the store documents added are summed across the receipts files and said", async () => {
  // Two receipts too big for one file: two files, each answered with its own counts.
  const big = 'x'.repeat(formats.LIMITS.receiptsBytes / 2);
  const store = (r) => {
    const base = reportOf(r.adapter);
    const [first] = base.outputs.receipts;
    return { ...base, outputs: { ...base.outputs, receipts: [{ ...first, id: 'r-1', note: big }, { ...first, id: 'r-2', note: big }] } };
  };
  const answers = [{ added: 1, held: 2, refused: 0, documents_added: 1 }, { added: 0, updated: 1, held: 1, refused: 1, documents_added: 2 }];
  const files = [];
  const w = world({
    ends: { 'example.example-store': store },
    server: {
      receipts: async (text) => {
        files.push(JSON.parse(text).receipts.map((x) => x.id));
        return { source: 'store.example', run_id: `run-${files.length}`, updated: 0, unchanged: 0, edited_here: 0, not_yours: 0, receipts: [], ...answers[files.length - 1] };
      },
    },
  });
  await withSources(w, ['example.example-store']);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.deepEqual(files, [['r-1'], ['r-2']]);
  const [result] = w.exporter.state().results;
  assert.deepEqual(result.sent.receipts, { added: 1, updated: 1, unchanged: 0, edited_here: 0, not_yours: 0, held: 3, refused: 1, documents_added: 3 });
  assert.equal(en(result.sent_line), 'Sent to Il Conto: receipts: 1 added, 1 updated, 0 unchanged, 3 waiting in your Inbox, 1 refused, 3 documents added.');
});

test('signed out, a source waits for the person (ADR-1351): its sign-in page in front with its banner, the others run meanwhile, each load of its hosts tries again, then it carries on by itself', async () => {
  let bankTries = 0;
  const w = world({
    ends: {
      'example.example-bank': (r) => {
        bankTries += 1;
        // Signed out until its tab has loaded twice: its own sign-in page, then once signed in.
        return reportOf(r.adapter, bankTries < 3 ? 'signed_out' : 'complete');
      },
    },
  });
  await withSources(w);
  // The bank has a sign-in page of its own.
  BUNDLED['example.example-bank'].manifest.sign_in_url = 'https://bank.example/login';
  try {
    // The broker and the store have a tab open: the bank alone likely asks, and goes first.
    w.env.tabs = async () => [{ id: 1, url: 'https://broker.example/x' }, { id: 2, url: 'https://www.store.example/x' }];
    assert.deepEqual(await w.exporter.signIns(), { asks: 1, of: 3 });
    assert.deepEqual(await w.exporter.signIns(['bundled:example.example-store']), { asks: 0, of: 1 });
    await w.exporter.start({ files: true });
    await until(() => w.exporter.state().results.every((r) => r.status !== 'running' && r.status !== 'waiting') || w.exporter.state().results.slice(1).every((r) => r.status === 'complete'));
    const [bank, broker, store] = w.exporter.state().results;
    assert.deepEqual([bank.status, bank.reason, bank.tab_id, bank.waiting, en(bank.detail)], ['waiting', 'needs_you', 101, true, 'Waiting for you to sign in to Example Bank (1 of 3). Export all carries on by itself once you\'re in.']);
    assert.deepEqual([broker.status, store.status], ['complete', 'complete'], 'the others ran meanwhile');
    assert.deepEqual(w.signIns, [{ url: 'https://bank.example/login', active: true }]);
    assert.deepEqual(w.fronted, [101]);
    assert.deepEqual(w.banners, [[101, en(bank.detail)]]);
    assert.equal(w.exporter.running, true, 'it waits');
    // Other tabs' loads, and its own off the bank's hosts (a sign-in elsewhere), try nothing; each shows the banner again.
    w.exporter.tabLoaded(7, 'https://bank.example/accounts');
    w.exporter.tabLoaded(101, 'https://login.example/sso');
    w.exporter.tabLoaded(101, 'not a page');
    assert.equal(w.banners.length, 3);
    assert.equal(bankTries, 1);
    // Its sign-in page loaded on its hosts: tried again from that tab, still signed out, waiting on.
    w.exporter.tabLoaded(101, 'https://bank.example/login');
    await until(() => bankTries === 2 && w.exporter.state().results[0].waiting === true);
    assert.deepEqual(w.runs.at(-1).tabId, 101);
    assert.equal(w.exporter.state().results[0].tab_id, 101);
    // Signed in: the next load reads, the banner goes, the export ends.
    w.exporter.tabLoaded(101, 'https://bank.example/accounts');
    await w.exporter.settled();
    const ended = w.exporter.state().results;
    assert.deepEqual(ended.map((r) => [r.status, r.waiting]), [['complete', false], ['complete', false], ['complete', false]]);
    assert.deepEqual(w.banners.at(-1), [101, null]);
    assert.equal((await w.exporter.sources()).find((s) => s.key === 'bundled:example.example-bank').row.last_run.outcome, 'complete');
    // Its last run signed out next time: it likely asks again.
    await w.exporter.again('bundled:example.example-bank');
  } finally {
    delete BUNDLED['example.example-bank'].manifest.sign_in_url;
  }
});

test("signed out in the person's own tab (ADR-1002 decision 39): it waits on that tab, opening none, its banner saying to sign in there, and \"Sign in\" brings that tab to the front", async () => {
  let tries = 0;
  const w = world({
    ends: {
      'example.example-bank': (r) => {
        tries += 1;
        // Run in the person's tab 7, as an adapter that runs there: signed out, then signed in.
        return { ...reportOf(r.adapter, tries < 2 ? 'signed_out' : 'complete'), own_tab: 7 };
      },
    },
  });
  await withSources(w, ['example.example-bank']);
  w.env.tabs = async () => [{ id: 7, url: 'https://bank.example/accounts' }];
  await w.exporter.start({ files: true });
  await until(() => w.exporter.state().results[0].waiting === true);
  const [bank] = w.exporter.state().results;
  assert.deepEqual([bank.status, bank.tab_id, en(bank.detail)], ['waiting', 7, "Sign in to Example Bank in this tab (1 of 1). Export all carries on by itself once you're in."]);
  assert.deepEqual(w.signIns, [], 'no tab opened');
  assert.deepEqual(w.fronted, [7]);
  assert.deepEqual(w.banners, [[7, en(bank.detail)]]);
  // "Sign in": that tab to the front, never another of its site.
  await w.exporter.signIn('bundled:example.example-bank');
  assert.deepEqual([w.opened, w.fronted], [[], [7, 7]]);
  // Signed in there: its next load tries again, in that tab, and reads.
  w.exporter.tabLoaded(7, 'https://bank.example/accounts');
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).tabId, 7);
  assert.deepEqual(w.exporter.state().results.map((r) => r.status), ['complete']);
  assert.deepEqual(w.banners.at(-1), [7, null]);
  // Not waiting: "Sign in" opens its page as before.
  await w.exporter.signIn('bundled:example.example-bank');
  assert.deepEqual(w.opened, ['https://bank.example/accounts']);
});

test("a step-up (the adapter signed in, asked for a code: its last progress `needs_you: step_up`) waits with the adapter's words and Run again, never the sign-in words; a page load still resumes it", async () => {
  const SAID = "Bitstamp asks you to confirm it's you to read more than 90 days back: on its Transaction History, press Export selection. It lasts an hour: run this again within it.";
  let ends = ['step_up', 'step_up', 'step_up', 'complete'];
  const w = world({
    ends: {
      'example.example-bank': (r) => {
        const end = ends.shift();
        if (end === 'complete') return { ...reportOf(r.adapter, 'complete'), own_tab: 7 };
        const base = reportOf(r.adapter, 'signed_out');
        return { ...base, result: { ...base.result, reason: SAID }, progress: [{ message: 'Reading' }, ...(end === 'step_up' ? [{ message: SAID, needs_you: 'step_up' }] : [])], own_tab: 7 };
      },
    },
  });
  await withSources(w, ['example.example-bank']);
  w.env.tabs = async () => [{ id: 7, url: 'https://bank.example/accounts' }];
  await w.exporter.start({ files: true });
  await until(() => w.exporter.state().results[0].waiting === true);
  const [bank] = w.exporter.state().results;
  const words = "Example Bank needs you in its tab (1 of 1). Bitstamp asks you to confirm it's you to read more than 90 days back: on its Transaction History, press Export selection. It lasts an hour: run this again within it. Then press Run again.";
  assert.deepEqual([bank.status, bank.reason, bank.step_up, bank.tab_id, en(bank.detail)], ['waiting', null, true, 7, words], 'no reason: the shared line would say "to sign in"');
  assert.doesNotMatch(en(bank.detail), /sign in/i);
  assert.deepEqual(w.signIns, [], 'no sign-in tab opened');
  assert.deepEqual(w.banners, [[7, words, 'Run again']], 'its banner with Run again');
  // Run again: its run again from that tab, at once (Bitstamp's dialog loads no page); asked again, it waits on.
  await w.exporter.retry('bundled:example.example-bank');
  await until(() => w.runs.length === 2 && w.exporter.state().results[0].waiting === true);
  assert.equal(w.runs.at(-1).tabId, 7);
  assert.equal(w.exporter.state().results[0].step_up, true);
  assert.deepEqual(w.banners.at(-1), [7, words, 'Run again']);
  // The banner's Run again, heard from its tab only.
  await w.exporter.fromBanner(8, 'retry');
  assert.equal(w.runs.length, 2);
  await w.exporter.fromBanner(7, 'retry');
  await until(() => w.runs.length === 3 && w.exporter.state().results[0].waiting === true);
  // A page load of its hosts resumes it too, as a sign-in's does: confirmed, it reads.
  w.exporter.tabLoaded(7, 'https://bank.example/accounts');
  await w.exporter.settled();
  assert.deepEqual(w.exporter.state().results.map((r) => [r.status, r.step_up]), [['complete', false]]);
  assert.deepEqual(w.banners.at(-1), [7, null]);
  // Run again only for a step-up's wait: a sign-in's, or none, is refused.
  await assert.rejects(w.exporter.retry('bundled:example.example-bank'), { code: 'not_waiting' });
  ends = ['sign_in'];
  await w.exporter.start({ files: true });
  await until(() => w.exporter.state().results[0].waiting === true);
  assert.equal(w.exporter.state().results[0].step_up, false);
  assert.match(en(w.exporter.state().results[0].detail), /^Sign in to Example Bank in this tab/);
  assert.deepEqual(w.banners.at(-1).length, 2, 'no Run again on a sign-in');
  await assert.rejects(w.exporter.retry('bundled:example.example-bank'), { code: 'not_waiting' });
  await w.exporter.fromBanner(7, 'retry');
  assert.equal(w.exporter.state().results[0].waiting, true, 'the banner\'s retry of a sign-in does nothing');
  w.exporter.stop();
  await w.exporter.settled();
  // Not in a wait (Export now on the person's tab): signed out on a step-up, said with no Sign in.
  assert.equal(exporter.stepUpOf({ result: { outcome: 'signed_out', reason: SAID }, progress: [{ needs_you: 'step_up' }] }), SAID);
  for (const r of [{ result: { outcome: 'signed_out', reason: SAID }, progress: [] }, { result: { outcome: 'signed_out', reason: '' }, progress: [{ needs_you: 'step_up' }] }, { result: { outcome: 'complete' }, progress: [{ needs_you: 'step_up' }] }, { result: { outcome: 'signed_out', reason: SAID }, progress: [{ needs_you: 'step_up' }, { message: 'x' }] }, { result: null }, undefined]) {
    assert.equal(exporter.stepUpOf(r), null);
  }
  assert.deepEqual(exporter.stepOf({ needs_you: 'step_up' }), { message: null, done: null, total: null, needs_you: 'step_up' });
});

test("a run partial for want of a page of its site (its last progress `needs_you: page`) waits on the person's tab with Open <page>, loaded only at their press; that load runs it again from what was delivered, so it reads only the part it missed", async () => {
  const bank = 'example.example-bank';
  const key = `bundled:${bank}`;
  const SAID = "Example Bank's check holds back the history until its History page has loaded in this tab: press Open History, and the export then carries on.";
  const PAGE = { url: 'https://bank.example/history', title: 'History' };
  const GAP = { resumes: { history: ['2026-01-01', '2026-06-30'] } };
  let ends = ['page', 'page', 'complete'];
  let tab = 7;
  const w = world({
    ends: {
      [bank]: (request) => {
        const end = ends.shift();
        const base = reportOf(request.adapter);
        const page = end === 'page';
        return {
          ...base,
          result: { outcome: page ? 'partial' : 'complete', accounts: page ? [{ account_id: 'chq-1001', reason: SAID }] : [], refusals: [], counts: {} },
          progress: [{ message: 'Reading' }, ...(page ? [{ message: SAID, needs_you: 'page', page: PAGE }] : [])],
          ...(tab === null ? {} : { own_tab: tab }),
          kept: page ? GAP : { through: '2026-11-23' },
        };
      },
    },
    server: {
      institutions: async () => [{ domain: 'bank.example', last_day: '2026-11-20' }],
      reviewBatch: async (batch) => ({ accepted: true, summary: { inserted: batch.records.length }, results: batch.records.map((_, index) => ({ index, status: 'inserted' })), balances: { kept: 0, results: [] }, review_run_id: null, run_id: 'run-c', source_run_id: 'sr-1' }),
    },
  });
  await withSources(w, [bank]);
  w.env.tabs = async () => [{ id: 7, url: 'https://bank.example/accounts' }];
  const source = () => w.kept[exporter.SOURCES][0];
  const result = () => w.exporter.state().results[0];
  await w.exporter.start({ ilconto: true });
  await until(() => result().waiting === true);
  const words = `Example Bank stopped before reading everything (1 of 1); what it read is sent. ${SAID.slice(0, -1)}. Once History loads in its tab, it reads the rest by itself.`;
  assert.deepEqual([result().status, result().reason, result().step_up, result().page, result().tab_id, en(result().detail)], ['waiting', null, false, 'History', 7, words]);
  assert.deepEqual(w.banners.at(-1), [7, words, 'Open History'], 'its banner with Open History');
  // What it read went to Il Conto and counts as delivered (ADR-1005 decision 16), the part to read again kept.
  assert.ok(source().last.ilconto);
  assert.deepEqual(source().kept, GAP);
  // Nothing loads by itself: no page opened, no run, until the person presses.
  assert.deepEqual([w.runs.length, w.opened, w.signIns], [1, [], []]);
  await w.exporter.openPage(key);
  assert.deepEqual(w.opened, [[7, 'https://bank.example/history']]);
  assert.equal(w.fronted.at(-1), 7);
  assert.equal(w.runs.length, 1, 'the press loads the page; its load runs it');
  // Its load: run again from that tab, from its last export less a week, given the part it missed.
  w.exporter.tabLoaded(7, 'https://bank.example/history');
  await until(() => w.runs.length === 2 && result().waiting === true);
  assert.deepEqual([w.runs[1].tabId, w.runs[1].since, w.runs[1].kept], [7, '2026-11-17', GAP]);
  // Cut again: it waits again, its banner's Open heard from its tab only, never another page or host's load.
  assert.equal(result().page, 'History');
  await w.exporter.fromBanner(8, 'open');
  assert.equal(w.opened.length, 1);
  await w.exporter.fromBanner(7, 'open');
  assert.deepEqual(w.opened.at(-1), [7, 'https://bank.example/history']);
  w.exporter.tabLoaded(7, 'https://elsewhere.example/history');
  w.exporter.tabLoaded(8, 'https://bank.example/history');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(w.runs.length, 2);
  w.exporter.tabLoaded(7, 'https://bank.example/history');
  await w.exporter.settled();
  assert.deepEqual([w.runs.length, result().status, result().waiting, result().page], [3, 'complete', false, null]);
  assert.deepEqual(w.banners.at(-1), [7, null]);
  await assert.rejects(w.exporter.openPage(key), { code: 'not_waiting' });

  // Skipped (or stopped), it ends as its run did: partial, what it read sent, and why it no longer waits.
  ends = ['page'];
  await w.exporter.start({ ilconto: true });
  await until(() => result().waiting === true);
  await w.exporter.skip(key);
  await w.exporter.settled();
  assert.deepEqual([result().status, result().waiting, result().page, result().tab_id], ['partial', false, null, null]);
  assert.match(en(result().detail), /^You skipped it while it waited for its page to load/);
  assert.match(en(result().detail), /Example Bank's check holds back the history/);
  assert.equal(source().last_run.outcome, 'partial');
  ends = ['page'];
  await w.exporter.start({ ilconto: true });
  await until(() => result().waiting === true);
  await w.exporter.tabClosed(7);
  await w.exporter.settled();
  assert.equal(result().status, 'partial');
  assert.match(en(result().detail), /^Its tab was closed while it waited for its page to load/);

  // For files too, nothing it delivered would make the next run read only the part: it ends partial, no wait.
  ends = ['page'];
  await w.exporter.start({ ilconto: true, files: true });
  await w.exporter.settled();
  assert.deepEqual([result().status, result().waiting, result().page], ['partial', false, null]);

  // Run in a tab it opened (no tab of the person's on the site): it waits on none, and the press opens the page in a new one.
  ends = ['page', 'complete'];
  tab = null;
  w.env.tabs = async () => [];
  const banners = w.banners.length;
  await w.exporter.start({ ilconto: true });
  await until(() => result().waiting === true);
  assert.deepEqual([result().tab_id, w.banners.length, w.signIns.length], [null, banners, 0], 'no tab, no banner, nothing opened');
  await w.exporter.openPage(key);
  assert.deepEqual(w.signIns, [{ url: 'https://bank.example/history', active: true }]);
  assert.equal(result().tab_id, 101);
  w.exporter.tabLoaded(101, 'https://bank.example/history');
  await w.exporter.settled();
  assert.equal(result().status, 'complete');
});

test("a site check that stopped a run before it read (signed out, its last progress `needs_you: page`) waits for that page whatever the destinations, never asking to sign in; its load runs it again as the run would have gone", async () => {
  const bank = 'example.example-bank';
  const key = `bundled:${bank}`;
  const SAID = "Example Bank's site check stopped the read until its History page has loaded in this tab: press Open History, and the export then carries on.";
  const PAGE = { url: 'https://bank.example/history', title: 'History' };
  let ends = ['check', 'complete'];
  const w = world({
    ends: {
      [bank]: (request) => {
        const end = ends.shift();
        const check = end === 'check';
        return {
          ...reportOf(request.adapter, check ? 'signed_out' : 'complete'),
          ...(check ? { result: { outcome: 'signed_out', reason: SAID, accounts: [], refusals: [], counts: {} } } : {}),
          progress: [{ message: 'Its History page' }, ...(check ? [{ message: SAID, needs_you: 'page', page: PAGE }] : [])],
          own_tab: 7,
        };
      },
    },
  });
  await withSources(w, [bank]);
  w.env.tabs = async () => [{ id: 7, url: 'https://bank.example/history' }];
  const source = () => w.kept[exporter.SOURCES][0];
  const result = () => w.exporter.state().results[0];
  const words = `Example Bank stopped before reading anything (1 of 1); nothing was sent. ${SAID.slice(0, -1)}. Once History loads in its tab, it reads by itself.`;
  // To files, to Il Conto and files, to Il Conto alone: nothing was read or delivered, so it waits all the same.
  for (const destinations of [{ files: true }, { ilconto: true, files: true }, { ilconto: true }]) {
    ends = ['check', 'complete'];
    const runs = w.runs.length;
    await w.exporter.start(destinations);
    await until(() => result().waiting === true);
    assert.deepEqual([result().status, result().reason, result().step_up, result().page, result().tab_id, en(result().detail)], ['waiting', null, false, 'History', 7, words], JSON.stringify(destinations));
    assert.deepEqual(w.banners.at(-1), [7, words, 'Open History']);
    // Never a sign-in: no tab opened for one, no "Sign in" words, nothing loaded until the press.
    assert.deepEqual([w.signIns, w.runs.length - runs], [[], 1]);
    assert.doesNotMatch(en(result().detail), /sign in/i);
    await w.exporter.openPage(key);
    assert.deepEqual(w.opened.at(-1), [7, 'https://bank.example/history']);
    assert.equal(w.runs.length - runs, 1, 'the press loads the page; its load runs it');
    w.exporter.tabLoaded(7, 'https://bank.example/history');
    await w.exporter.settled();
    // Run again as the stopped run would have gone: from the same day, given what it was given.
    assert.deepEqual([w.runs.at(-1).tabId, w.runs.at(-1).since, w.runs.at(-1).kept], [7, w.runs.at(-2).since, w.runs.at(-2).kept]);
    assert.deepEqual([result().status, result().waiting, result().page], ['complete', false, null]);
    assert.deepEqual(w.banners.at(-1), [7, null]);
  }
  assert.ok(source().last.ilconto, 'what its run after the load read reached Il Conto');
  // Stopped again by the check on its try: it waits on, with the same words.
  ends = ['check', 'check', 'complete'];
  await w.exporter.start({ ilconto: true });
  await until(() => result().waiting === true);
  w.exporter.tabLoaded(7, 'https://bank.example/history');
  await until(() => w.runs.length >= 2 && result().waiting === true && ends.length === 1);
  assert.deepEqual([result().status, result().page, en(result().detail)], ['waiting', 'History', words]);
  w.exporter.tabLoaded(7, 'https://bank.example/history');
  await w.exporter.settled();
  assert.equal(result().status, 'complete');
  // Skipped, or its tab closed: skipped, nothing read, said so in its own words, never as a sign-in's.
  ends = ['check'];
  await w.exporter.start({ files: true });
  await until(() => result().waiting === true);
  await w.exporter.skip(key);
  await w.exporter.settled();
  assert.deepEqual([result().status, result().waiting, result().page, result().tab_id], ['skipped', false, null, null]);
  assert.match(en(result().detail), /^You skipped it while it waited for its page to load, so nothing was read\./);
  ends = ['check'];
  await w.exporter.start({ ilconto: true });
  await until(() => result().waiting === true);
  await w.exporter.tabClosed(7);
  await w.exporter.settled();
  assert.equal(result().status, 'skipped');
  assert.match(en(result().detail), /^Its tab was closed while it waited for its page to load, so nothing was read\./);
  // "Export now" on its tab: it waits there too.
  ends = ['check', 'complete'];
  await w.exporter.start({ here: { tabId: 7, url: 'https://bank.example/history', adapter: { kind: 'bundled', id: bank } }, files: true });
  await until(() => result().waiting === true);
  assert.deepEqual([result().page, result().tab_id], ['History', 7]);
  w.exporter.tabLoaded(7, 'https://bank.example/history');
  await w.exporter.settled();
  assert.equal(result().status, 'complete');
  // Stopped meanwhile by Stop: skipped, as a sign-in's wait is.
  ends = ['check'];
  await w.exporter.start({ files: true });
  await until(() => result().waiting === true);
  w.exporter.stop();
  await w.exporter.settled();
  assert.equal(result().status, 'skipped');
});

test('the page a partial run names to load (pageOf): an https page of its own hosts, with its name and words, as its last progress; anything else none', () => {
  const allowed = (host) => host === 'bank.example';
  const SAID = 'Press Open History';
  const of = (page, extra = {}) => exporter.pageOf({ result: { outcome: 'partial' }, progress: [{ message: 'Reading' }, { message: SAID, needs_you: 'page', page, ...extra }] }, allowed);
  assert.deepEqual(of({ url: 'https://bank.example/history?x=1', title: ' History ' }), { url: 'https://bank.example/history?x=1', title: 'History', reason: SAID });
  // Off its hosts, not https, with credentials, unnamed, named too long, not a URL: refused.
  for (const page of [
    { url: 'https://elsewhere.example/history', title: 'History' },
    { url: 'https://bank.example.elsewhere.example/', title: 'History' },
    { url: 'http://bank.example/history', title: 'History' },
    { url: 'javascript:alert(1)', title: 'History' },
    { url: 'https://user:pw@bank.example/history', title: 'History' },
    { url: 'https://bank.example/history', title: '' },
    { url: 'https://bank.example/history', title: 'x'.repeat(exporter.PAGE_TITLE_CHARS + 1) },
    { url: 'https://bank.example/history' },
    { url: 'not a url', title: 'History' },
    { url: 7, title: 'History' },
    null,
  ]) assert.equal(of(page), null, JSON.stringify(page));
  assert.equal(of({ url: 'https://bank.example/history', title: 'History' }, { message: ' ' }), null, 'no words of what to do');
  // Only a partial run's last progress, or a signed-out one's (a site check before it read).
  const page = { url: 'https://bank.example/history', title: 'History' };
  assert.deepEqual(exporter.pageOf({ result: { outcome: 'signed_out' }, progress: [{ message: SAID, needs_you: 'page', page }] }, allowed), { ...page, reason: SAID });
  for (const outcome of ['complete', 'failed', 'site_changed']) assert.equal(exporter.pageOf({ result: { outcome }, progress: [{ message: SAID, needs_you: 'page', page }] }, allowed), null, outcome);
  assert.equal(exporter.pageOf({ result: { outcome: 'partial' }, progress: [{ message: SAID, needs_you: 'page', page }, { message: 'after' }] }, allowed), null);
  assert.equal(exporter.pageOf({ result: { outcome: 'partial' }, progress: [{ message: SAID, needs_you: 'step_up', page }] }, allowed), null);
  for (const r of [{ result: { outcome: 'partial' } }, { result: null }, undefined]) assert.equal(exporter.pageOf(r, allowed), null);
  // While the run goes on it waits for no one: the page is asked for once it ended.
  assert.equal(exporter.stepOf({ needs_you: 'page' }), null);
  assert.deepEqual(exporter.stepOf({ message: SAID, needs_you: 'page' }), { message: SAID, done: null, total: null, needs_you: null });
});

test('waiting sources (ADR-1351): the second waits behind the first, Skip and a closed tab skip them, the banner\'s buttons are heard only from their tabs, Stop skips what is left', async () => {
  const w = world({ ends: { 'example.example-bank': (r) => reportOf(r.adapter, 'signed_out'), 'example.example-broker': (r) => reportOf(r.adapter, 'signed_out') } });
  await withSources(w);
  // Its run's own tab, for "Go to its tab".
  let release;
  w.env.runner.start = ((start) => async (request, onProgress) => {
    w.env.runner.current = { tabId: 55 };
    onProgress({ step: 'reading' });
    if (request.adapter.id === 'example.example-store') await new Promise((resolve) => { release = resolve; });
    w.env.runner.current = { tabId: 'starting' };
    onProgress({ step: 'reading' });
    w.env.runner.current = null;
    return start(request, () => {});
  })(w.env.runner.start);
  await w.exporter.start({ files: true });
  await until(() => release !== undefined);
  const live = w.exporter.state().results;
  assert.deepEqual(live.map((r) => [r.key, r.status, r.tab_id]), [
    ['bundled:example.example-bank', 'waiting', 101],
    ['bundled:example.example-broker', 'waiting', 102],
    ['bundled:example.example-store', 'running', 55],
  ]);
  // The first in front, the second opened behind it.
  assert.deepEqual(w.signIns.map((t) => t.active), [true, false]);
  assert.deepEqual(w.fronted, [101]);
  await w.exporter.front('bundled:example.example-store');
  await w.exporter.front('bundled:example.example-broker');
  assert.deepEqual(w.fronted, [101, 55, 102]);
  await assert.rejects(w.exporter.front('bundled:nope'), (e) => e.code === 'no_tab');
  release();
  await until(() => w.exporter.state().results[2].status === 'complete');
  await assert.rejects(w.exporter.front('bundled:example.example-store'), (e) => e.code === 'no_tab', 'its run tab is gone');
  // The banner's Skip, from another tab: not heard. From the first's: it is skipped, the second comes to the front.
  await w.exporter.fromBanner(7, 'skip');
  assert.equal(w.exporter.state().results[0].status, 'waiting');
  await w.exporter.fromBanner(101, 'skip');
  await w.exporter.fromBanner(102, 'other');
  const [bank] = w.exporter.state().results;
  assert.deepEqual([bank.status, en(bank.detail), bank.tab_id], ['skipped', 'You skipped it while it waited for you to sign in.', null]);
  assert.deepEqual(w.fronted.at(-1), 102);
  assert.deepEqual(w.banners.filter((b) => b[1] === null).map((b) => b[0]), [101]);
  // Skipped, its last run is how it ended: signed out.
  assert.equal((await w.exporter.sources())[0].row.last_run.outcome, 'signed_out');
  await assert.rejects(w.exporter.skip('bundled:example.example-bank'), (e) => e.code === 'not_waiting');
  // The second's tab closed: skipped too, and the export ends.
  await w.exporter.tabClosed(7);
  await w.exporter.tabClosed(102);
  await w.exporter.settled();
  assert.deepEqual(w.exporter.state().results.map((r) => r.status), ['skipped', 'skipped', 'complete']);
  assert.equal(en(w.exporter.state().results[1].detail), 'Its sign-in tab was closed, so it was skipped.');
  // Stop, from the banner: what waits and what is left are skipped, no tab brought to the front.
  w.env.runner.start = async (request) => reportOf(request.adapter, request.adapter.id === 'example.example-store' ? 'complete' : 'signed_out');
  await w.exporter.start({ files: true });
  await until(() => w.exporter.state().results.slice(0, 2).every((r) => r.waiting === true) && w.exporter.state().results[2].status === 'complete');
  const fronts = w.fronted.length;
  await w.exporter.fromBanner(w.exporter.state().results[1].tab_id, 'stop');
  await w.exporter.settled();
  assert.deepEqual(w.exporter.state().results.map((r) => [r.status, en(r.detail)]), [
    ['skipped', 'Export all was stopped before it was done.'],
    ['skipped', 'Export all was stopped before it was done.'],
    ['complete', null],
  ]);
  assert.equal(w.fronted.length, fronts);
  w.exporter.stop();
  // Stopped while one runs: it ends as it ended, signed out, and nothing after it runs.
  w.env.runner.start = async (request) => {
    w.exporter.stop();
    return reportOf(request.adapter, 'signed_out');
  };
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  assert.deepEqual(w.exporter.state().results.map((r) => r.status), ['signed_out', 'skipped', 'skipped']);
  // Stopped while it tries again from its tab: it ends signed out.
  let tries = 0;
  w.env.runner.start = async (request) => {
    tries += 1;
    if (tries === 2) w.exporter.stop();
    return reportOf(request.adapter, request.adapter.id === 'example.example-bank' ? 'signed_out' : 'complete');
  };
  await w.exporter.start({ files: true, keys: ['bundled:example.example-bank'] });
  await until(() => w.exporter.state().results[0].waiting === true);
  w.exporter.tabLoaded(w.exporter.state().results[0].tab_id, 'https://bank.example/accounts');
  await w.exporter.settled();
  assert.deepEqual(w.exporter.state().results.map((r) => r.status), ['signed_out']);
});

test('a waiting source skipped while it tries again (ADR-1351): skipped once the try ends, saying what its run said; signed in by then, it ends as it read', async () => {
  let signedInNow = false;
  const w = world({
    ends: {
      'example.example-bank': (r) => {
        const report = reportOf(r.adapter, signedInNow ? 'complete' : 'signed_out');
        if (!signedInNow) report.result.reason_words = 'The page holds no session';
        return report;
      },
    },
  });
  await withSources(w);
  const start = w.env.runner.start;
  for (const [signed, ends, said] of [
    [false, 'skipped', 'You skipped it while it waited for you to sign in. The page holds no session.'],
    [true, 'complete', null],
  ]) {
    w.env.runner.start = start;
    signedInNow = false;
    await w.exporter.start({ files: true, keys: ['bundled:example.example-bank'] });
    await until(() => w.exporter.state().results[0].waiting === true);
    const tab = w.exporter.state().results[0].tab_id;
    // Its tab loads: it tries again, held there; Skip pressed meanwhile.
    let release;
    w.env.runner.start = async (request, onProgress) => {
      await new Promise((resolve) => { release = resolve; });
      return start(request, onProgress);
    };
    w.exporter.tabLoaded(tab, 'https://bank.example/accounts');
    await until(() => release !== undefined);
    await w.exporter.skip('bundled:example.example-bank');
    assert.equal(w.exporter.running, true, 'the try goes on');
    signedInNow = signed;
    release();
    await w.exporter.settled();
    const [bank] = w.exporter.state().results;
    assert.deepEqual([bank.status, bank.detail === null ? null : en(bank.detail), bank.waiting], [ends, said, false]);
  }
});

test('a waiting source whose tab closes as it tries again (ADR-1351): the try fails on the closed tab before the browser says so, and it is skipped as closed; a failure on a tab still open is said', async () => {
  const w = world({
    ends: {
      'example.example-bank': (r) => {
        const report = reportOf(r.adapter, 'signed_out');
        report.result.reason_words = 'The page holds no session';
        return report;
      },
    },
  });
  await withSources(w);
  const start = w.env.runner.start;
  for (const [tabs, ends, said] of [
    // Closed: gone from the browser's tabs.
    [async () => [], 'skipped', 'Its sign-in tab was closed, so it was skipped. The page holds no session.'],
    // Still open, or the browser can't tell: the failure is said.
    [async (tab) => [{ id: tab }], 'failed', 'No tab with id: 7.'],
    [async () => { throw new Error('no tabs'); }, 'failed', 'No tab with id: 7.'],
    [undefined, 'failed', 'No tab with id: 7.'],
  ]) {
    w.env.runner.start = start;
    await w.exporter.start({ files: true, keys: ['bundled:example.example-bank'] });
    await until(() => w.exporter.state().results[0].waiting === true);
    const tab = w.exporter.state().results[0].tab_id;
    w.env.tabs = tabs === undefined ? undefined : () => tabs(tab);
    w.env.runner.start = async () => { throw new Error('No tab with id: 7.'); };
    w.exporter.tabLoaded(tab, 'https://bank.example/accounts');
    if (ends === 'failed') {
      await until(() => w.exporter.state().results[0].status === 'failed');
      w.exporter.stop();
    }
    await w.exporter.settled();
    const [bank] = w.exporter.state().results;
    assert.deepEqual([bank.status, en(bank.detail), bank.waiting], [ends, said, false]);
  }
});

test("a waiting source whose tab has left its page when the try reads it (ADR-1351): nothing ran, it waits on, and its tab closed then skips it, never failed as couldn't run here", async () => {
  // Firefox, X-1's full runs: the sign-in tab's page of the bank loaded, the try began, and by the time
  // the run read the tab it was on its way to a sign-in page elsewhere, or closing (not an https page).
  const w = world({
    ends: {
      'example.example-bank': (r) => {
        const report = reportOf(r.adapter, 'signed_out');
        report.result.reason_words = 'The page holds no session';
        return report;
      },
    },
  });
  await withSources(w);
  const start = w.env.runner.start;
  const refused = (code) => async (request) => ({
    ...reportOf(request.adapter, 'failed'),
    result: { outcome: 'failed', reason: code, accounts: [], refusals: [{ code, message: `refused: ${code}` }], counts: {} },
  });
  for (const code of ['url_invalid', 'tab_not_on_hosts']) {
    w.env.runner.start = start;
    await w.exporter.start({ files: true, keys: ['bundled:example.example-bank'] });
    await until(() => w.exporter.state().results[0].waiting === true);
    const tab = w.exporter.state().results[0].tab_id;
    // The browser still lists the tab: it hasn't said it closed yet.
    w.env.tabs = async () => [{ id: tab }];
    let tries = 0;
    w.env.runner.start = async (request) => {
      tries += 1;
      return refused(code)(request);
    };
    w.exporter.tabLoaded(tab, 'https://bank.example/accounts');
    await until(() => tries === 1 && w.exporter.state().results[0].status === 'waiting');
    const waiting = w.exporter.state().results[0];
    assert.deepEqual([waiting.status, waiting.reason, waiting.waiting, waiting.tab_id, en(waiting.detail)], ['waiting', 'needs_you', true, tab, 'Waiting for you to sign in to Example Bank (1 of 1). Export all carries on by itself once you\'re in.'], code);
    assert.equal(w.exporter.running, true, 'it waits on');
    // Then the browser says the tab closed: skipped, saying what its signed-out run said.
    await w.exporter.tabClosed(tab);
    await w.exporter.settled();
    const [bank] = w.exporter.state().results;
    assert.deepEqual([bank.status, bank.reason, en(bank.detail), bank.waiting], ['skipped', null, 'Its sign-in tab was closed, so it was skipped. The page holds no session.', false], code);
  }
  // Another refusal on a tab still open is said, as before.
  w.env.runner.start = start;
  await w.exporter.start({ files: true, keys: ['bundled:example.example-bank'] });
  await until(() => w.exporter.state().results[0].waiting === true);
  const open = w.exporter.state().results[0].tab_id;
  w.env.tabs = async () => [{ id: open }];
  w.env.runner.start = refused('permission_missing');
  w.exporter.tabLoaded(open, 'https://bank.example/accounts');
  await w.exporter.settled();
  assert.deepEqual(w.exporter.state().results.map((r) => [r.status, r.reason]), [['failed', 'unavailable']]);
});

test('"Export now" signed out ends signed out (ADR-1351): it runs on the person\'s own tab, so nothing waits', async () => {
  const w = world({ ends: { 'example.example-bank': (r) => reportOf(r.adapter, 'signed_out') } });
  await w.exporter.start({ here: { tabId: 7, url: 'https://bank.example/accounts', adapter: { kind: 'bundled', id: 'example.example-bank' } }, files: true });
  await w.exporter.settled();
  assert.deepEqual([w.exporter.state().results[0].status, w.signIns.length], ['signed_out', 0]);
});

test('what a running source does now, from its adapter\'s progress: its message, else its steps, and what it waits for the person to do', () => {
  assert.equal(exporter.stepOf(null), null);
  assert.equal(exporter.stepOf('reading'), null);
  assert.equal(exporter.stepOf({ step: 'reading' }), null);
  assert.equal(exporter.stepOf({ message: '  ', done: 1 }), null);
  assert.deepEqual(exporter.stepOf({ message: ' Account 3 of 7 ', done: 2, total: 7 }), { message: 'Account 3 of 7', done: 2, total: 7, needs_you: null });
  assert.deepEqual(exporter.stepOf({ done: 9, total: 7 }), { message: null, done: 7, total: 7, needs_you: null });
  // Counts that aren't whole and positive, or without the other, are no steps.
  for (const odd of [{ done: 1 }, { done: -1, total: 3 }, { done: 1.5, total: 3 }, { done: 0, total: 0 }, { done: '1', total: 3 }]) assert.equal(exporter.stepOf(odd), null, JSON.stringify(odd));
  assert.equal(exporter.stepOf({ message: 'x'.repeat(500) }).message.length, 200);
  assert.deepEqual(exporter.stepOf({ needs_you: 'sign_in' }), { message: null, done: null, total: null, needs_you: 'sign_in' });
  assert.equal(exporter.stepOf({ message: 'Robot check', needs_you: 'check' }).needs_you, 'check');
  assert.equal(exporter.stepOf({ needs_you: 'a one-time code' }).needs_you, 'you');
  assert.equal(exporter.stepOf({ message: 'm', needs_you: false }).needs_you, null);
});

test('while a source runs, what it does now, the rows read so far and when there was news of it; each run\'s real start and end on its line, and to an Il Conto that takes them', async () => {
  let progress;
  let finish;
  const w = world({
    ends: {
      'example.example-bank': (r) => new Promise((resolve) => {
        finish = () => resolve(reportOf(r.adapter));
      }),
    },
  });
  // The runner's run: its tab, what it read so far, and its adapter's progress.
  const start = w.env.runner.start;
  w.env.runner.start = (request, onProgress) => {
    progress = onProgress;
    w.env.runner.current = { tabId: 42, outputs: {} };
    return start(request, onProgress);
  };
  await withSources(w, ['example.example-bank']);
  await w.exporter.start({ ilconto: true });
  await until(() => finish !== undefined);
  let [bank] = w.exporter.state().results;
  assert.equal(bank.status, 'running');
  assert.equal(bank.started_at, '2026-11-24T10:00:00.000Z');
  assert.equal(bank.ended_at, null);
  assert.deepEqual(bank.reading, { step: null, since: null, rows: 0, news_at: '2026-11-24T10:00:00.000Z' });
  // Its adapter says what it reads; then rows come in between two progresses: news each time.
  w.tick(5000);
  progress({ message: 'Account 1 of 2', done: 0, total: 2 });
  w.tick(5000);
  w.env.runner.current.outputs = { accounts: [{}, {}], transactions: [{}, {}, {}], balances: [{}] };
  [bank] = w.exporter.state().results;
  assert.equal(bank.tab_id, 42);
  assert.deepEqual(bank.reading, { step: { message: 'Account 1 of 2', done: 0, total: 2, needs_you: null }, since: null, rows: 4, news_at: '2026-11-24T10:00:10.000Z' });
  // No news meanwhile: when there last was some stays.
  w.tick(60_000);
  assert.equal(w.exporter.state().results[0].reading.news_at, '2026-11-24T10:00:10.000Z');
  // It ends 3 minutes after it began: its line, and its review batches, say so.
  w.tick(110_000);
  w.env.runner.current = null;
  finish();
  await w.exporter.settled();
  [bank] = w.exporter.state().results;
  assert.deepEqual([bank.status, bank.started_at, bank.ended_at], ['complete', '2026-11-24T10:00:00.000Z', '2026-11-24T10:03:00.000Z']);
  // Today's Il Conto doesn't take them (it refuses fields it doesn't know): none sent.
  const batches = () => w.sent.filter((s) => s[0] === 'batch').map((s) => s[1]);
  assert.ok(batches().length > 0);
  assert.ok(batches().every((b) => !('started_at' in b) && !('ended_at' in b)));

  // One that takes them: each batch of the run carries its start and end; its next run, from a week before.
  w.env.server.capabilities = async () => ['import.provenance.countries', 'network.blocked_writes', 'import.run_times'];
  w.env.runner.start = start;
  w.sent.length = 0;
  w.tick(3_600_000);
  const at = '2026-11-24T11:03:00.000Z';
  w.env.runner.start = (request, onProgress) => {
    w.tick(45_000);
    return start(request, onProgress);
  };
  finish = undefined;
  await w.exporter.start({ ilconto: true });
  await until(() => finish !== undefined && w.exporter.state().results[0].reading.since !== null);
  [bank] = w.exporter.state().results;
  assert.deepEqual([bank.started_at, bank.reading.since], [at, '2026-11-17']);
  finish();
  await w.exporter.settled();
  [bank] = w.exporter.state().results;
  assert.deepEqual([bank.started_at, bank.ended_at], [at, '2026-11-24T11:03:45.000Z']);
  assert.ok(batches().length > 0);
  for (const b of batches()) assert.deepEqual([b.started_at, b.ended_at], [at, '2026-11-24T11:03:45.000Z']);
});

test('a source whose run couldn\'t start, or whose adapter is gone, still has when it began and ended', async () => {
  const w = world();
  await withSources(w, ['example.example-bank']);
  w.env.runner.start = async () => {
    w.tick(2000);
    throw Object.assign(new Error('no permission'), { code: 'permission_missing' });
  };
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  let [bank] = w.exporter.state().results;
  assert.deepEqual([bank.status, bank.started_at, bank.ended_at], ['failed', '2026-11-24T10:00:00.000Z', '2026-11-24T10:00:02.000Z']);
  const kept = BUNDLED['example.example-bank'];
  delete BUNDLED['example.example-bank'];
  try {
    await w.exporter.start({ files: true });
    await w.exporter.settled();
  } finally {
    BUNDLED['example.example-bank'] = kept;
  }
  [bank] = w.exporter.state().results;
  assert.deepEqual([bank.status, bank.reason, bank.started_at, bank.ended_at], ['failed', 'gone', '2026-11-24T10:00:02.000Z', '2026-11-24T10:00:02.000Z']);
});

/** A synthetic store's run (the operator's finding of 2026-12-19: Amazon.ca read 145 orders, Il Conto got none): its example's receipts. */
const STORE = 'example.example-store';
const storeKey = `bundled:${STORE}`;

test('a store run whose sending fails ends failed, never "complete", and what it read is kept in this browser to send again', async () => {
  let down = true;
  const w = world({
    server: {
      async receipts(text, query) {
        if (down) throw Object.assign(new Error("Il Conto at https://ic.example didn't answer"), { code: 'unreachable' });
        w.sent.push(['receipts', JSON.parse(text), query]);
        return { source: 'store.example', run_id: 'run-s', added: 2, updated: 0, unchanged: 0, edited_here: 0, not_yours: 0, held: 0, refused: 0, receipts: [] };
      },
    },
  });
  await withSources(w, [STORE]);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  const [store] = w.exporter.state().results;
  // Not sent: failed as Il Conto didn't answer, with what it read kept (its rows, when it ended).
  assert.deepEqual([store.status, store.reason, store.send_code, store.read], ['failed', 'unreachable', 'unreachable', true]);
  const read = reportOf({ kind: 'bundled', id: STORE }).outputs.receipts;
  assert.deepEqual(store.unsent, { at: '2026-11-24T10:00:00.000Z', rows: read.length, why: store.send_error, code: 'unreachable' });
  const held = w.kept[exporter.UNSENT][storeKey];
  assert.deepEqual(held.report.outputs.receipts, read, 'its receipts, whole, in storage.local');
  assert.deepEqual([held.status, held.manifest.id, held.run_source, held.why, held.code], ['complete', STORE, 'plugin_example_example-store', "Il Conto at https://ic.example didn't answer", 'unreachable']);
  // Its row says so; its last export to Il Conto doesn't move.
  const [row] = await w.exporter.sources();
  assert.deepEqual([row.last.ilconto, row.row.last_run.outcome, row.unsent.rows], [null, 'failed', read.length]);
  // "Send again": the same receipts, with no run of the site, and it ends as the run did.
  down = false;
  const runs = w.runs.length;
  w.tick(60_000);
  const started = await w.exporter.sendAgain(storeKey);
  assert.deepEqual([started.running, started.one, started.destinations], [true, true, { ilconto: true, files: false }]);
  assert.deepEqual([w.exporter.state().results[0].status, w.exporter.state().results[0].reading.sending], ['running', true], 'sending, said so');
  await w.exporter.settled();
  assert.equal(w.runs.length, runs, 'the site not read again');
  const [again] = w.exporter.state().results;
  assert.deepEqual([again.status, again.reason, again.unsent, again.send_error], ['complete', null, null, null]);
  assert.equal(en(again.sent_line), 'Sent to Il Conto: receipts: 2 added, 0 updated, 0 unchanged.');
  const [, file, query] = w.sent.find((s) => s[0] === 'receipts');
  assert.deepEqual(file.receipts.map((r) => r.id), [...read].sort((a, b) => `${a.date}${a.time || ''}`.localeCompare(`${b.date}${b.time || ''}`)).map((r) => r.id));
  assert.equal(file.exported_at, '2026-11-24T10:00:00.000Z', 'dated by the run that read it');
  assert.equal(query.run_source, 'plugin_example_example-store');
  // Nothing waits; its last export to Il Conto is when the run that read it ended.
  assert.deepEqual(w.kept[exporter.UNSENT], {});
  const [after] = await w.exporter.sources();
  assert.deepEqual([after.last.ilconto, after.row.last_run.outcome, after.unsent], ['2026-11-24T10:00:00.000Z', 'complete', null]);
  // Nothing left to send: said.
  await assert.rejects(w.exporter.sendAgain(storeKey), (e) => e.code === 'nothing_unsent' && en(I18n.coded(e.word)) === 'nothing of it waits to be sent: export it again');
});

test('while a store run sends it says it runs, never "complete"; a background that stops meanwhile loses nothing', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = world({ server: { async receipts() { await gate; return { added: 2, updated: 0, unchanged: 0 }; } } });
  await withSources(w, [STORE]);
  await w.exporter.start({ ilconto: true, files: true });
  await until(() => w.kept[exporter.UNSENT] && w.kept[exporter.UNSENT][storeKey]);
  const [sending] = w.exporter.state().results;
  assert.deepEqual([sending.status, sending.read, sending.files, sending.reading.sending], ['running', true, 1, true]);
  // The background stops while it sends (a browser's service worker): a new one finds it waiting, with "Send again".
  const restarted = exporter.createExporter(w.env);
  const [row] = await restarted.sources();
  assert.deepEqual([row.unsent.at, row.unsent.why, row.last.ilconto], ['2026-11-24T10:00:00.000Z', null, null]);
  release();
  await w.exporter.settled();
  assert.equal(w.exporter.state().results[0].status, 'complete');
  assert.deepEqual(w.kept[exporter.UNSENT], {});
});

test('"Send again" refused while anything runs, unconnected, and failing again keeps it waiting, with why', async () => {
  let fails = 2;
  const w = world({ server: { async receipts() { if (fails > 0) { fails -= 1; throw Object.assign(new Error('Il Conto answered 500'), { code: 'failed' }); } return { added: 1, updated: 0, unchanged: 0 }; } } });
  await withSources(w, [STORE]);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.equal(w.exporter.state().results[0].reason, 'import_failed');
  w.env.runner.current = { id: 'r' };
  await assert.rejects(w.exporter.sendAgain(storeKey), (e) => e.code === 'busy');
  w.env.runner.current = null;
  w.env.server.state = async () => ({ connected: false });
  await assert.rejects(w.exporter.sendAgain(storeKey), (e) => e.code === 'not_connected');
  w.env.server.state = async () => ({ connected: true });
  await w.exporter.sendAgain(storeKey);
  await assert.rejects(w.exporter.sendAgain(storeKey), (e) => e.code === 'busy', 'one at a time');
  await w.exporter.settled();
  const [again] = w.exporter.state().results;
  assert.deepEqual([again.status, again.reason, again.unsent.why.word || again.unsent.why, again.unsent.code], ['failed', 'import_failed', 'Il Conto answered 500', 'failed']);
  assert.equal(w.kept[exporter.UNSENT][storeKey].code, 'failed');
  assert.equal((await w.exporter.sources())[0].row.last_run.reason, 'import_failed');
  // A partial run sent again ends partial, and doesn't move its last export.
  w.kept[exporter.UNSENT][storeKey].status = 'partial';
  await w.exporter.sendAgain(storeKey);
  await w.exporter.settled();
  assert.equal(w.exporter.state().results[0].status, 'partial');
  assert.equal((await w.exporter.sources())[0].last.ilconto, null);  // Sent, though its row's dates couldn't be kept (storage refused them): it still ends as it read.
  w.env.server.receipts = async () => { throw Object.assign(new Error('no'), { code: 'failed' }); };
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  w.env.server.receipts = async () => ({ added: 1, updated: 0, unchanged: 0 });
  const set = w.env.local.set;
  w.env.local.set = async (values) => {
    if (exporter.SOURCES in values) throw new Error('storage is gone');
    return set(values);
  };
  await w.exporter.sendAgain(storeKey);
  await w.exporter.settled();
  assert.equal(w.exporter.state().results[0].status, 'complete');
  assert.deepEqual(w.kept[exporter.UNSENT], {});
});

test('whatever fails once a run read says so: never a silent "complete" (its files, the sending, storage)', async () => {
  const w = world();
  await withSources(w, [STORE]);
  const files = formats.files;
  w.env.formats = { ...formats, files: () => { throw new Error('out of memory'); } };
  const broken = exporter.createExporter(w.env);
  await broken.start({ files: true });
  await broken.settled();
  assert.deepEqual(((r) => [r.status, r.reason, r.detail])(broken.state().results[0]), ['failed', null, 'out of memory']);
  await broken.start({ ilconto: true });
  await broken.settled();
  assert.deepEqual(((r) => [r.status, r.reason, en(r.send_error)])(broken.state().results[0]), ['failed', 'import_failed', 'out of memory']);
  w.env.formats = { ...formats, files };
  // Storage refusing what it read (too large, or a quota): sent all the same, and said not kept when it fails.
  const set = w.env.local.set;
  w.env.local.set = async (values) => {
    if (exporter.UNSENT in values && Object.keys(values[exporter.UNSENT]).length > 0) throw new Error('QUOTA_BYTES quota exceeded');
    return set(values);
  };
  w.env.server.receipts = async () => { throw Object.assign(new Error('Il Conto answered 500'), { code: 'failed' }); };
  const quota = exporter.createExporter(w.env);
  await quota.start({ ilconto: true });
  await quota.settled();
  assert.deepEqual(((r) => [r.status, r.unsent])(quota.state().results[0]), ['failed', null]);
  w.env.local.set = set;
  const big = (adapter) => ({ ...reportOf(adapter), outputs: { receipts: [{ id: 'R', note: 'x'.repeat(exporter.UNSENT_CHARS) }] } });
  const large = world({ ends: { [STORE]: big }, server: { receipts: async () => { throw Object.assign(new Error('too large'), { code: 'too_large' }); } } });
  await withSources(large, [STORE]);
  await large.exporter.start({ ilconto: true });
  await large.exporter.settled();
  assert.deepEqual([large.exporter.state().results[0].unsent, large.kept[exporter.UNSENT]], [null, undefined]);
  // A run that doesn't turn into JSON isn't kept either.
  const cyclic = (adapter) => {
    const report = reportOf(adapter);
    report.network = {};
    report.network.self = report.network;
    return report;
  };
  const odd = world({ ends: { [STORE]: cyclic }, server: { receipts: async () => { throw Object.assign(new Error('no'), { code: 'failed' }); } } });
  odd.env.activity = null;
  const oddExporter = exporter.createExporter(odd.env);
  await withSources({ exporter: oddExporter }, [STORE]);
  await oddExporter.start({ ilconto: true });
  await oddExporter.settled();
  assert.equal(oddExporter.state().results[0].unsent, null);
});

test('a connection that stopped keeps the sources after it waiting to send; removing a source takes it, undoing brings it back', async () => {
  const w = world({ server: { reviewBatch: async () => { throw Object.assign(new Error('your Il Conto disconnected the extension: connect it again'), { code: 'signed_out' }); } } });
  await withSources(w, ['example.example-bank', STORE]);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  const [, store] = w.exporter.state().results;
  assert.deepEqual([store.status, store.send_code, store.unsent.code], ['failed', 'signed_out', 'signed_out']);
  assert.deepEqual(Object.keys(w.kept[exporter.UNSENT]).sort(), ['bundled:example.example-bank', storeKey]);
  await w.exporter.remove(storeKey);
  assert.deepEqual(Object.keys(w.kept[exporter.UNSENT]), ['bundled:example.example-bank']);
  const back = await w.exporter.restore(storeKey);
  assert.equal(back.unsent.code, 'signed_out');
  // Removed with nothing waiting: nothing to bring back.
  await w.exporter.remove('bundled:example.example-bank');
  await w.exporter.remove('bundled:example.example-bank');
  // "On this site" says what waits, with where a store's first export would start.
  const [here] = (await w.exporter.here('https://www.store.example/orders')).adapters;
  assert.deepEqual([here.unsent.rows > 0, here.start], [true, null]);
});

test("where a store's first export starts: a week before the newest Il Conto has of it (storeStartOf)", () => {
  const start = exporter.storeStartOf;
  assert.equal(start(null, true), null);
  assert.equal(start({}, true), null);
  assert.deepEqual(start({ receipts: [] }, true), { day: null, basis: 'nothing' });
  const receipts = [
    { store: 'amazon.ca', id: '702-1', complete: true, imported_at: '2026-12-04T18:00:00Z', date: '2026-12-01' },
    { store: 'amazon.ca', id: '702-2', complete: true, imported_at: '2026-12-02T18:00:00Z', date: '2026-11-15' },
    null,
  ];
  // With the purchase days (`import.known.dates`): the newest order's, less a week.
  assert.deepEqual(start({ receipts }, true), { day: '2026-11-24', basis: 'order' });
  // Without: when Il Conto last got them, less a week (the user's Amazon.ca: had since 2026-12-04, from Nov 27).
  assert.deepEqual(start({ receipts }, false), { day: '2026-11-27', basis: 'imported' });
  assert.deepEqual(start({ receipts: [{ id: 'x', date: 'soon', imported_at: '2026-12-04T00:00:00Z' }] }, true), { day: '2026-11-27', basis: 'imported' });
  assert.equal(start({ receipts: [{ id: 'x' }] }, true), null);
  assert.equal(exporter.isStore({ outputs: ['receipts'] }), true);
  assert.equal(exporter.isStore({ outputs: ['receipts', 'transactions'] }), false);
  assert.equal(exporter.isStore({ outputs: [] }), false);
  assert.equal(exporter.isStore({}), false);
});

test("a store's first export to Il Conto in a new browser starts from what Il Conto has of it, not its whole history", async () => {
  const asked = [];
  let known = { stores: ['store.example'], receipts: [{ store: 'store.example', id: 'R-1', complete: true, imported_at: '2026-12-04T10:00:00Z', date: '2026-12-03' }] };
  let dates = false;
  const w = world({
    server: {
      known: async (manifest, kinds) => {
        asked.push([manifest.id, kinds]);
        if (known instanceof Error) throw known;
        return known;
      },
      capabilities: async () => (dates ? ['import.known.dates'] : []),
    },
  });
  // Added with no first day (the side panel's "Add as a source"): Il Conto says where it starts, on its row.
  const added = await w.exporter.add({ kind: 'bundled', id: STORE }, 'https://www.store.example/orders');
  assert.deepEqual(added.start, { day: '2026-11-27', basis: 'imported' });
  assert.deepEqual((await w.exporter.sources())[0].start, { day: '2026-11-27', basis: 'imported' }, 'asked once, then kept');
  assert.equal(asked.length, 1);
  // A run for files alone reads everything (a file holds what it read, whole).
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, undefined);
  // For Il Conto: from a week before.
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, '2026-11-27');
  assert.equal(w.exporter.state().results[0].reading.since, '2026-11-27');
  // Once it reached Il Conto, from its last export there, as ever; asked no more.
  const [row] = await w.exporter.sources();
  assert.deepEqual([row.last.ilconto, row.start], ['2026-11-24T10:00:00.000Z', null]);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, '2026-11-17');
  // "Export everything again": its whole history, not from what Il Conto has; once sent there, as ever.
  await w.exporter.again(storeKey);
  assert.equal((await w.exporter.sources())[0].start, null);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, undefined);
  assert.equal(w.kept[exporter.SOURCES][0].everything, undefined);
  // Il Conto asked again (what it said was let go once it was sent to), now with purchase days.
  dates = true;
  w.kept[exporter.SOURCES][0].last = { ilconto: null, files: null };
  assert.deepEqual((await w.exporter.sources())[0].start, { day: '2026-11-26', basis: 'order' });
  // Il Conto has none: everything, said so.
  await w.exporter.remove(storeKey);
  known = { stores: [], receipts: [] };
  w.env.server.known = async () => known;
  const fresh = exporter.createExporter(w.env);
  const none = await fresh.add({ kind: 'bundled', id: STORE }, 'https://www.store.example/orders');
  assert.deepEqual(none.start, { day: null, basis: 'nothing' });
  await fresh.start({ ilconto: true });
  await fresh.settled();
  assert.equal(w.runs.at(-1).since, undefined);
  // Il Conto not answering, or not connected: nothing said, and everything read.
  w.env.server.known = async () => { throw new Error('unreachable'); };
  const failing = exporter.createExporter(w.env);
  assert.equal((await failing.sources())[0].start, null);
  w.env.server.state = async () => ({ connected: false });
  assert.equal((await exporter.createExporter(w.env).sources())[0].start, null);
  // A first day the person chose wins; a bank's start is its own.
  w.env.server.state = async () => ({ connected: true });
  w.env.server.known = async () => known;
  const chosen = await fresh.add({ kind: 'bundled', id: STORE }, 'https://www.store.example/orders', '2026-10-01');
  assert.deepEqual([chosen.from, chosen.start], ['2026-10-01', null]);
  // "Add sources" and "On this site" say it too, asked again at each opening.
  w.env.server.known = async () => ({ receipts: [{ id: 'R-9', imported_at: '2026-12-10T00:00:00Z' }] });
  await fresh.remove(storeKey);
  const choice = (await fresh.choices({ suggest: true })).find((c) => c.id === STORE);
  assert.deepEqual([choice.why, choice.start, choice.from], ['receipts', { day: '2026-12-03', basis: 'imported' }, null]);
  const [here] = (await fresh.here('https://www.store.example/orders')).adapters;
  assert.deepEqual(here.start, { day: '2026-12-03', basis: 'imported' });
  w.env.server.known = async () => ({ receipts: [] });
  assert.equal((await fresh.choices({ suggest: true })).find((c) => c.id === STORE).why, null, 'none: not ticked for receipts');
});

test('where a run for Il Conto starts by what Il Conto has (startFor, lastDayOf)', () => {
  const { startFor, lastDayOf } = exporter;
  // Il Conto has less than the last export says (a run undone there): from a week before its newest day.
  assert.equal(startFor('2026-12-12', '2026-11-09', null), '2026-11-09');
  // It has as much or more: from the last export, as before.
  assert.equal(startFor('2026-12-12', '2026-12-13', null), '2026-12-12');
  // It has nothing of it: from the start, or the person's first day.
  assert.equal(startFor('2026-12-12', null, null), undefined);
  assert.equal(startFor('2026-12-12', null, '2026-10-01'), '2026-10-01');
  // Never before the person's first day.
  assert.equal(startFor('2026-12-12', '2026-11-09', '2026-11-20'), '2026-11-20');
  // It didn't answer, or the run reads from the start anyway: as before.
  assert.equal(startFor('2026-12-12', undefined, null), '2026-12-12');
  assert.equal(startFor(undefined, '2026-11-09', null), undefined);
  const bank = { institutions: [{ domain: 'bank.example' }, { domain: 'two.example' }] };
  assert.equal(lastDayOf(bank, new Map([['bank.example', '2026-11-18'], ['two.example', '2026-11-16']])), '2026-11-16');
  assert.equal(lastDayOf(bank, new Map([['bank.example', '2026-11-18']])), '2026-11-18', 'an institution the person has no account with is left out');
  assert.equal(lastDayOf(bank, new Map([['bank.example', '2026-11-18'], ['two.example', null]])), null);
  assert.equal(lastDayOf(bank, new Map()), null);
});

test("a bank's export to Il Conto after a run undone there starts from what Il Conto has, not from its last export", async () => {
  const asked = [];
  // ubank's run of yesterday undone in Il Conto: its accounts' newest rows there are of Nov 16 and Nov 18 (synthetic).
  let answer = [{ domain: 'bank.example', last_day: '2026-11-16' }];
  const w = world({ server: { institutions: async (institutions, countries) => { asked.push([institutions.map((i) => i.domain), countries]); if (answer instanceof Error) throw answer; return answer; } } });
  await withSources(w, ['example.example-bank']);
  const key = 'bundled:example.example-bank';
  // Its first export, no first day of the person's: the day after the last Il Conto has, asked as it runs
  // (never a day kept from when it was added, which goes stale).
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.deepEqual([w.runs.at(-1).since, asked.length], ['2026-11-17', 1]);
  // Il Conto has nothing of it, or doesn't answer: from the start; with files too, from the start (a file holds what it read).
  for (const [said, files] of [[[], false], [new Error('404'), false], [[{ domain: 'bank.example', last_day: '2026-11-16' }], true]]) {
    answer = said;
    w.kept[exporter.SOURCES][0].last = { ilconto: null, files: null };
    await w.exporter.start({ ilconto: true, files });
    await w.exporter.settled();
    assert.equal(w.runs.at(-1).since, undefined);
  }
  answer = [{ domain: 'bank.example', last_day: '2026-11-16' }];
  asked.length = 0;
  // Exported to Il Conto on Dec 19 (its last export less a week: Dec 12), rows up to Dec 18, then undone there.
  w.kept[exporter.SOURCES][0].last = { ilconto: '2026-12-19T10:00:00.000Z', files: null };
  w.kept[exporter.SOURCES][0].delivered = '2026-12-18';
  w.tick(25 * 86_400_000);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, '2026-11-09', 'a week before the last day Il Conto has of its accounts');
  assert.equal(w.exporter.state().results[0].reading.since, '2026-11-09');
  assert.deepEqual(asked, [[['bank.example'], ['CA']]], 'asked once, before the run, in its countries');
  const again = () => {
    w.kept[exporter.SOURCES][0].last = { ilconto: '2026-12-19T10:00:00.000Z', files: null };
    w.kept[exporter.SOURCES][0].delivered = '2026-12-18';
    return w.exporter.start({ ilconto: true }).then(() => w.exporter.settled()).then(() => w.runs.at(-1).since);
  };
  // Il Conto has as much as the last export says, or more: from its last export, as before.
  answer = [{ domain: 'bank.example', last_day: '2026-12-19' }];
  assert.equal(await again(), '2026-12-12');
  answer = [{ domain: 'bank.example', last_day: '2026-12-18' }];
  assert.equal(await again(), '2026-12-12', 'it has the newest day its exports delivered');
  answer = [{ domain: 'bank.example', last_day: '2026-12-17' }];
  assert.equal(await again(), '2026-12-10', 'a day short of it: from a week before its own');
  // An account not mapped yet (no day), or no account with it there: from the start, as a first export.
  answer = [{ domain: 'bank.example', last_day: null }];
  assert.equal(await again(), undefined);
  answer = [{ domain: 'other.example', last_day: '2026-11-16' }, null];
  assert.equal(await again(), undefined);
  answer = [{ domain: 'bank.example', last_day: 'soon' }];
  assert.equal(await again(), undefined, 'a day that is none: nothing to skip');
  // Il Conto not answering (an older one without the route, or a failure), or an answer that isn't one: as before.
  answer = new Error('404');
  assert.equal(await again(), '2026-12-12');
  answer = { domain: 'bank.example' };
  assert.equal(await again(), '2026-12-12');
  // Files alone: as before, Il Conto not asked.
  answer = [{ domain: 'bank.example', last_day: '2026-11-16' }];
  asked.length = 0;
  w.kept[exporter.SOURCES][0].last = { ilconto: '2026-12-19T10:00:00.000Z', files: '2026-12-19T10:00:00.000Z' };
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  assert.deepEqual([w.runs.at(-1).since, asked.length], ['2026-12-12', 0]);
  // Both: the earlier of the destinations' days and Il Conto's.
  w.kept[exporter.SOURCES][0].last = { ilconto: '2026-12-19T10:00:00.000Z', files: '2026-12-19T10:00:00.000Z' };
  w.kept[exporter.SOURCES][0].delivered = '2026-12-18';
  await w.exporter.start({ ilconto: true, files: true });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, '2026-11-09');
  // The person's first day stays the lower bound; one at or after the last export's day: Il Conto not asked.
  w.kept[exporter.SOURCES][0].from = '2026-11-20';
  assert.equal(await again(), '2026-11-20');
  asked.length = 0;
  w.kept[exporter.SOURCES][0].from = '2026-12-15';
  w.kept[exporter.SOURCES][0].last = { ilconto: '2026-12-19T10:00:00.000Z', files: null };
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.deepEqual([w.runs.at(-1).since, asked.length], ['2026-12-12', 0]);
  // "Export everything again": its whole history, as ever.
  w.kept[exporter.SOURCES][0].from = null;
  await w.exporter.again(key);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.deepEqual([w.runs.at(-1).since, asked.length], [undefined, 0]);
});

test('whether Il Conto lacks what a source delivered (lacks), and the newest day of a batch it took (newestTaken)', () => {
  const { lacks, newestTaken } = exporter;
  // Nothing ever sent: nothing to lack, whatever Il Conto has or says.
  assert.equal(lacks(null, '2025-10-22'), false);
  assert.equal(lacks(null, null), false);
  assert.equal(lacks(null, undefined), false);
  // A dormant account: its newest row there is the newest its exports delivered.
  assert.equal(lacks('2025-10-22', '2025-10-22'), false);
  assert.equal(lacks('2025-10-22', '2026-01-03'), false, 'more there (another source, a file): nothing lacking');
  // Less there than delivered (a run undone, still in review, rows deleted), or nothing: it lacks some.
  assert.equal(lacks('2026-12-20', '2026-11-18'), true);
  assert.equal(lacks('2026-12-20', null), true);
  // Either not known (an export from before it was kept; Il Conto can't say): as before.
  assert.equal(lacks(undefined, '2026-12-20'), true);
  assert.equal(lacks('2026-12-20', undefined), true);
  // Every record but those held for their account's mapping or refused; days as YYYY-MM-DD.
  const records = [{ date: '2026-12-01' }, { date: '2026-12-20T09:00:00Z' }, { date: '2026-12-22' }, { date: '2026-12-23' }, { date: 'soon' }, null];
  const results = [{ index: 0, status: 'duplicate' }, { index: 1, status: 'review' }, { index: 2, status: 'held' }, { index: 3, status: 'invalid' }, null];
  assert.equal(newestTaken(records, results), '2026-12-20');
  assert.equal(newestTaken(records, undefined), '2026-12-23', 'no results: every record');
  assert.equal(newestTaken([{ date: '2026-12-22' }], [{ index: 0, status: 'forbidden' }]), null);
  assert.equal(newestTaken([], []), null);
});

test("a dormant account's later export starts from its last export, not from its newest row in Il Conto; an undone export or a first one still goes back", async () => {
  const asked = [];
  // Synthetic: Il Conto's newest row of the bank's accounts, and the days of the rows each run reads.
  let lastDay = '2025-10-22';
  let rows = ['2025-10-20', '2025-10-22'];
  let statuses = [];
  const bank = 'example.example-bank';
  const transaction = (date, i) => ({ canonical_id: `t-${date}-${i}`, date, account_id: 'chq-1', amount: '-1.00', currency: 'CAD', status: 'posted', description: 'Synthetic', institution_name: 'Example Bank', source: 'x' });
  const w = world({
    ends: { [bank]: (request) => ({ ...reportOf(request.adapter), outputs: { transactions: rows.map(transaction), balances: [] } }) },
    server: {
      institutions: async (institutions) => { asked.push(institutions.map((i) => i.domain)); return [{ domain: 'bank.example', last_day: lastDay }]; },
      reviewBatch: async (batch) => ({ accepted: true, summary: { inserted: batch.records.length }, results: batch.records.map((_, index) => ({ index, status: statuses[index] || 'inserted' })), balances: { kept: 0, results: [] }, review_run_id: null, run_id: 'run-c', source_run_id: 'sr-1' }),
    },
  });
  await withSources(w, [bank]);
  const source = () => w.kept[exporter.SOURCES][0];
  const run = async () => {
    w.runs.length = 0;
    await w.exporter.start({ ilconto: true });
    await w.exporter.settled();
    return w.runs.at(-1).since;
  };
  // A first run: the day after the last Il Conto has, and what it delivered kept (the newest row it took).
  assert.equal(await run(), '2025-10-23');
  assert.equal(source().delivered, '2025-10-22');
  // Il Conto's newest rows are its exports' (a dormant account, unchanged since 2025), exported 2 days ago:
  // from its last export less a week, Dec 14, not Oct 15, 2025 (Bitstamp exports 90 days on the session alone).
  rows = [];
  source().last = { ilconto: '2026-12-21T10:00:00.000Z', files: null };
  w.tick(29 * 86_400_000);
  assert.equal(await run(), '2026-12-14');
  assert.equal(source().delivered, '2025-10-22', 'a run that sent nothing keeps what earlier ones delivered');
  // An export of new rows, then undone in Il Conto (its newest row there back to Oct 22, 2025): from a week before it.
  rows = ['2026-12-20'];
  source().last = { ilconto: '2026-12-21T10:00:00.000Z', files: null };
  assert.equal(await run(), '2026-12-14');
  assert.equal(source().delivered, '2026-12-20');
  source().last = { ilconto: '2026-12-21T10:00:00.000Z', files: null };
  assert.equal(await run(), '2025-10-15', 'Il Conto lacks the Dec 20 row it was sent');
  // Il Conto has it again (accepted): from its last export.
  lastDay = '2026-12-20';
  source().last = { ilconto: '2026-12-21T10:00:00.000Z', files: null };
  assert.equal(await run(), '2026-12-14');
  // Rows Il Conto held for their account's mapping or refused aren't what it lacks.
  rows = ['2026-12-22', '2026-12-23'];
  statuses = ['held', 'invalid'];
  source().last = { ilconto: '2026-12-21T10:00:00.000Z', files: null };
  await run();
  assert.equal(source().delivered, '2026-12-20');
  // Nothing of it there any more (the first export undone): from the start.
  lastDay = null;
  source().last = { ilconto: '2026-12-21T10:00:00.000Z', files: null };
  assert.equal(await run(), undefined);
  // A source exported before the extension kept what it delivered: as before, from Il Conto's newest day.
  lastDay = '2025-10-22';
  delete source().delivered;
  source().last = { ilconto: '2026-12-21T10:00:00.000Z', files: null };
  rows = [];
  statuses = [];
  assert.equal(await run(), '2025-10-15');
  assert.equal('delivered' in source(), false, 'still not known: it sent nothing');
  rows = ['2025-10-22'];
  source().last = { ilconto: '2026-12-21T10:00:00.000Z', files: null };
  assert.equal(await run(), '2025-10-15');
  assert.equal(source().delivered, '2025-10-22', 'known from its next run that sent a row');
  source().last = { ilconto: '2026-12-21T10:00:00.000Z', files: null };
  assert.equal(await run(), '2026-12-14');
  // "Export everything again": everything, and what it delivered counted from nothing.
  await w.exporter.again(`bundled:${bank}`);
  assert.equal('delivered' in source(), false);
  rows = [];
  assert.equal(await run(), undefined);
  assert.equal(source().delivered, null, 'it delivered nothing');
  source().last = { ilconto: '2026-12-21T10:00:00.000Z', files: null };
  assert.equal(await run(), '2026-12-14', 'nothing delivered: nothing lacking');
});

test('account by account (lacksBy, accountsIn, newestTakenBy): only an account behind what was delivered to it goes back', () => {
  const { lacksBy, accountsIn, newestTakenBy } = exporter;
  const at = (entries) => new Map(entries);
  // Two accounts whose newest days differ (a USD card purchase on the 23rd, the EUR cash's last row on the 22nd): none behind.
  const delivered = { 'bitstamp': '2025-10-23', 'cash-eur': '2025-10-22' };
  assert.deepEqual(lacksBy(delivered, at([['bitstamp', '2025-10-23'], ['cash-eur', '2025-10-22']])), { behind: false });
  assert.deepEqual(lacksBy(delivered, at([['bitstamp', '2025-10-24'], ['cash-eur', '2025-10-22'], ['other', null]])), { behind: false }, 'more there, or an account it never delivered to');
  // One account behind: from the earliest of the behind ones; one with nothing there (unmapped, empty, or not listed): from the start.
  assert.deepEqual(lacksBy(delivered, at([['bitstamp', '2025-10-20'], ['cash-eur', '2025-10-22']])), { behind: true, newest: '2025-10-20' });
  assert.deepEqual(lacksBy(delivered, at([['bitstamp', '2025-10-23'], ['cash-eur', null]])), { behind: true, newest: null });
  assert.deepEqual(lacksBy(delivered, at([['bitstamp', '2025-10-23']])), { behind: true, newest: null });
  // Nothing delivered (or no day): nothing lacking; not known either way: undefined, as before.
  assert.deepEqual(lacksBy({}, at([])), { behind: false });
  assert.deepEqual(lacksBy({ a: null, b: 'soon' }, at([])), { behind: false });
  assert.equal(lacksBy(undefined, at([])), undefined);
  assert.equal(lacksBy(delivered, undefined), undefined);
  // The latest of the accounts' days (an upgraded source's newest row is set against it), null with none.
  assert.equal(exporter.latestOf(at([['eur', '2025-10-22'], ['usd', '2025-10-23'], ['x', null]])), '2025-10-23');
  assert.equal(exporter.latestOf(at([['x', null]])), null);
  assert.equal(exporter.latestOf(at([])), null);
  // Il Conto's accounts at the manifest's institutions, by id: the earlier of two listings, none if either has none.
  const manifest = { institutions: [{ domain: 'bitstamp.net' }, { domain: 'bitstamp.example' }] };
  const got = [
    { domain: 'bitstamp.net', last_day: '2025-10-22', accounts: [{ account_id: 'bitstamp', last_day: '2025-10-23' }, { account_id: 'x', last_day: null }, { account_id: 7 }, null] },
    { domain: 'bitstamp.example', last_day: null, accounts: [{ account_id: 'bitstamp', last_day: '2025-10-21' }, { account_id: 'x', last_day: '2025-10-01' }, { account_id: 'y', last_day: 'soon' }] },
    { domain: 'elsewhere.example', accounts: [{ account_id: 'z', last_day: '2025-01-01' }] },
    null,
  ];
  assert.deepEqual([...accountsIn(manifest, got)], [['bitstamp', '2025-10-21'], ['x', null], ['y', null]]);
  assert.deepEqual([...accountsIn(manifest, [{ domain: 'bitstamp.net', last_day: '2025-10-22', accounts: [{ account_id: 'b', last_day: '2025-10-23' }, { account_id: 'b', last_day: null }] }])], [['b', null]]);
  assert.equal(accountsIn(manifest, [{ domain: 'bitstamp.net', last_day: '2025-10-22' }]), undefined, 'an Il Conto from before accounts');
  assert.deepEqual([...accountsIn(manifest, [])], []);
  // The newest day taken of each account: not those held or refused, nor a record without a day or an id.
  const records = [{ date: '2025-10-23T08:00:00Z', account_id: 'bitstamp' }, { date: '2025-10-20', account_id: 'bitstamp' }, { date: '2025-10-24', account_id: 'cash' }, { date: '2025-10-22', account_id: 'cash' }, { date: 'soon', account_id: 'cash' }, { date: '2025-10-25' }, null];
  assert.deepEqual(newestTakenBy(records, [{ index: 2, status: 'held' }, null]), { bitstamp: '2025-10-23', cash: '2025-10-22' });
  assert.deepEqual(newestTakenBy(records, undefined), { bitstamp: '2025-10-23', cash: '2025-10-24' });
});

test("Il Conto's accounts each with its own last day: two accounts whose days differ don't send the run back; one genuinely behind does", async () => {
  // Synthetic: Bitstamp-like, one account id per currency's cash, a USD card purchase newer than the EUR cash's last row.
  let accounts = null;
  let rows = [['usd', '2025-10-23'], ['eur', '2025-10-22']];
  const bank = 'example.example-bank';
  const transaction = ([account, date], i) => ({ canonical_id: `t-${account}-${date}-${i}`, date, account_id: account, amount: '-1.00', currency: 'CAD', status: 'posted', description: 'Synthetic', institution_name: 'Example Bank', source: 'x' });
  const institution = () => ({ domain: 'bank.example', last_day: '2025-10-22', ...(accounts === null ? {} : { accounts }) });
  const w = world({
    ends: { [bank]: (request) => ({ ...reportOf(request.adapter), outputs: { transactions: rows.map(transaction), balances: [] } }) },
    server: {
      institutions: async () => [institution()],
      reviewBatch: async (batch) => ({ accepted: true, summary: { inserted: batch.records.length }, results: batch.records.map((_, index) => ({ index, status: 'inserted' })), balances: { kept: 0, results: [] }, review_run_id: null, run_id: 'run-c', source_run_id: 'sr-1' }),
    },
  });
  await withSources(w, [bank]);
  const source = () => w.kept[exporter.SOURCES][0];
  const run = async () => {
    w.runs.length = 0;
    source().last = source().last && source().last.ilconto ? { ilconto: '2026-12-21T10:00:00.000Z', files: null } : source().last;
    await w.exporter.start({ ilconto: true });
    await w.exporter.settled();
    return w.runs.at(-1).since;
  };
  // Its first export: what it delivered, as a whole and to each account.
  await run();
  assert.equal(source().delivered, '2025-10-23');
  assert.deepEqual(source().deliveredBy, { usd: '2025-10-23', eur: '2025-10-22' });
  w.tick(29 * 86_400_000);
  rows = [];
  // An Il Conto from before `accounts`: the institution's earliest day against the newest row, back every run (the bug).
  assert.equal(await run(), '2025-10-15');
  // Each account with its own day: both as delivered, though they differ: from the last export.
  accounts = [{ account_id: 'eur', last_day: '2025-10-22' }, { account_id: 'usd', last_day: '2025-10-23' }];
  assert.equal(await run(), '2026-12-14');
  // The USD account genuinely behind (its row undone in Il Conto): from a week before its own day.
  accounts = [{ account_id: 'eur', last_day: '2025-10-22' }, { account_id: 'usd', last_day: '2025-10-01' }];
  assert.equal(await run(), '2025-09-24');
  // An account it delivered to that Il Conto has nothing of (not mapped yet): from the start.
  accounts = [{ account_id: 'eur', last_day: '2025-10-22' }, { account_id: 'usd', last_day: null }];
  assert.equal(await run(), undefined);
  accounts = [{ account_id: 'eur', last_day: '2025-10-22' }];
  assert.equal(await run(), undefined);
  // A source kept before the extension kept days per account: its newest row against the latest of the accounts'
  // days, like with like (the institution's earliest sent Bitstamp's upgraded source back, 2026-12-24).
  accounts = [{ account_id: 'eur', last_day: '2025-10-22' }, { account_id: 'usd', last_day: '2025-10-20' }];
  delete source().deliveredBy;
  assert.equal(await run(), '2025-10-15', 'every account before its newest row: back, from the institution\'s day');
  delete source().deliveredBy;
  accounts = [{ account_id: 'eur', last_day: null }];
  assert.equal(await run(), '2025-10-15', 'none of its days there');
  delete source().deliveredBy;
  accounts = [{ account_id: 'eur', last_day: '2025-10-22' }, { account_id: 'usd', last_day: '2025-10-23' }];
  assert.equal(await run(), '2026-12-14', 'the later account as its newest row: not behind');
  assert.deepEqual(source().deliveredBy, {}, 'it sent nothing: nothing per account yet');
  assert.equal(await run(), '2026-12-14', 'nothing delivered to any account since: nothing lacking');
  // "Export everything again" counts afresh.
  await w.exporter.again(`bundled:${bank}`);
  assert.equal('deliveredBy' in source(), false);
});

test('what an adapter keeps for its source goes to its next run for Il Conto, kept once Il Conto took a complete run; "Export everything again" drops it', async () => {
  const bank = 'example.example-bank';
  let keeps = { through: '2026-11-19', subcent: { 'a EUR': 2 } };
  let outcome = 'complete';
  const w = world({
    ends: { [bank]: (request) => ({ ...reportOf(request.adapter), result: { outcome, accounts: outcome === 'partial' ? [{ account_id: 'a', reason: 'x' }] : [], refusals: [], counts: {} }, ...(keeps === undefined ? {} : { kept: keeps }) }) },
  });
  await withSources(w, [bank]);
  const source = () => w.kept[exporter.SOURCES][0];
  const run = async (destinations = { ilconto: true }) => {
    w.runs.length = 0;
    await w.exporter.start(destinations);
    await w.exporter.settled();
    return w.runs.at(-1);
  };
  // Its first export: nothing kept to give; what it kept is kept once Il Conto took it.
  assert.equal('kept' in await run(), false);
  assert.deepEqual(source().kept, { through: '2026-11-19', subcent: { 'a EUR': 2 } });
  // The next run gets it; one that keeps nothing leaves it; a partial one's isn't kept.
  keeps = undefined;
  assert.deepEqual((await run()).kept, { through: '2026-11-19', subcent: { 'a EUR': 2 } });
  assert.deepEqual(source().kept, { through: '2026-11-19', subcent: { 'a EUR': 2 } });
  outcome = 'partial';
  keeps = { through: '2026-12-01', subcent: {} };
  await run();
  assert.deepEqual(source().kept, { through: '2026-11-19', subcent: { 'a EUR': 2 } });
  outcome = 'complete';
  // A run for files alone gets none and keeps none.
  assert.equal('kept' in await run({ files: true }), false);
  assert.deepEqual(source().kept, { through: '2026-11-19', subcent: { 'a EUR': 2 } });
  // "Export everything again": dropped, and not given until Il Conto took the whole history.
  await w.exporter.again(`bundled:${bank}`);
  assert.equal('kept' in source(), false);
  keeps = undefined;
  assert.equal('kept' in await run(), false);
  assert.equal('kept' in source(), false, 'a first export that kept nothing drops what was kept');
});

test("what an adapter caches of its site's answers is kept as its run ends, Il Conto taking it or not; what it keeps only once Il Conto took it (the Loblaw run Il Conto refused 409, 2026-12-27)", async () => {
  let down = true;
  let keeps = { owed: ['2026-11-01', '1'] };
  let caches = { found: 'a:1' };
  const w = world({
    ends: { [STORE]: (request) => ({ ...reportOf(request.adapter), kept: keeps, cached: caches }) },
    server: {
      async receipts() {
        if (down) throw Object.assign(new Error('Il Conto answered 409'), { code: 'conflict' });
        return { added: 2, updated: 0, unchanged: 0 };
      },
    },
  });
  await withSources(w, [STORE]);
  const source = () => w.kept[exporter.SOURCES][0];
  const run = async () => {
    w.runs.length = 0;
    await w.exporter.start({ ilconto: true });
    await w.exporter.settled();
    return w.runs.at(-1);
  };
  // Its first export, refused: nothing given; the answers cached, nothing kept.
  const first = await run();
  assert.deepEqual(['kept' in first, 'cached' in first], [false, false]);
  assert.equal(w.exporter.state().results[0].status, 'failed');
  assert.deepEqual([source().cached, 'kept' in source()], [{ found: 'a:1' }, false]);
  // Taken: kept too; then refused again: the answers move on, what it kept stays.
  down = false;
  keeps = { owed: null };
  caches = { found: 'a:1 b:2' };
  assert.deepEqual((await run()).cached, { found: 'a:1' });
  assert.deepEqual([source().kept, source().cached], [{ owed: null }, { found: 'a:1 b:2' }]);
  down = true;
  keeps = { owed: ['2026-11-20', '3'] };
  caches = { found: 'a:1 b:2 c:3' };
  const refused = await run();
  assert.deepEqual([refused.kept, refused.cached], [{ owed: null }, { found: 'a:1 b:2' }]);
  assert.deepEqual([source().kept, source().cached], [{ owed: null }, { found: 'a:1 b:2 c:3' }]);
  // The next run gets both: what Il Conto took, and every answer since.
  down = false;
  keeps = undefined;
  caches = undefined;
  assert.deepEqual(await run().then((r) => [r.kept, r.cached]), [{ owed: null }, { found: 'a:1 b:2 c:3' }]);
  // "Export everything again" drops what it kept, not the site's answers.
  await w.exporter.again(storeKey);
  assert.deepEqual(['kept' in source(), source().cached], [false, { found: 'a:1 b:2 c:3' }]);
  const fresh = await run();
  assert.deepEqual(['kept' in fresh, fresh.cached], [false, { found: 'a:1 b:2 c:3' }]);
});

test("a run partial only because a part of it stopped (its adapter keeps `resumes`) counts as delivered: Export everything again is over, the next run starts from since with the part kept; any other partial, or a failed run, changes nothing", async () => {
  const bank = 'example.example-bank';
  const transaction = (account, date) => ({ canonical_id: `t-${account}-${date}`, date, account_id: account, amount: '-1.00', currency: 'CAD', status: 'posted', description: 'Synthetic', institution_name: 'Example Bank', source: 'x' });
  let end = { outcome: 'partial', kept: { through: '2026-11-23', subcent: { 'bitstamp EUR': 21 }, resumes: { cards: ['2011-08-01', '2017-11-11'] } } };
  const w = world({
    ends: { [bank]: (request) => ({ ...reportOf(request.adapter), result: { outcome: end.outcome, accounts: end.outcome === 'partial' ? [{ account_id: 'bitstamp', reason: "Bitstamp's security check stopped the card history read" }] : [], refusals: [], counts: {} }, outputs: { transactions: [transaction('bitstamp', '2026-11-20'), transaction('cash', '2026-11-18')], balances: [] }, ...(end.kept === undefined ? {} : { kept: end.kept }) }) },
    server: {
      institutions: async () => [{ domain: 'bank.example', last_day: '2026-11-20', accounts: [{ account_id: 'bitstamp', last_day: '2026-11-20' }, { account_id: 'cash', last_day: '2026-11-18' }] }],
      reviewBatch: async (batch) => ({ accepted: true, summary: { inserted: batch.records.length }, results: batch.records.map((_, index) => ({ index, status: 'inserted' })), balances: { kept: 0, results: [] }, review_run_id: null, run_id: 'run-c', source_run_id: 'sr-1' }),
    },
  });
  await withSources(w, [bank]);
  const source = () => w.kept[exporter.SOURCES][0];
  const run = async () => {
    w.runs.length = 0;
    await w.exporter.start({ ilconto: true });
    await w.exporter.settled();
    return w.runs.at(-1);
  };
  // "Export everything again", cut by the card history's stop (the operator's Bitstamp 1.2.5 run of 2026-12-24).
  await run();
  await w.exporter.again(`bundled:${bank}`);
  assert.equal(source().everything, true);
  const cut = await run();
  assert.equal(cut.since, undefined, 'the whole history');
  assert.equal(w.exporter.state().results[0].status, 'partial');
  // Delivered as a complete run would be: everything over, what Il Conto took kept, and what the adapter counted with the part to read again.
  assert.equal('everything' in source(), false);
  assert.equal(source().last.ilconto, '2026-11-24T10:00:00.000Z');
  assert.equal(source().delivered, '2026-11-20');
  assert.deepEqual(source().deliveredBy, { bitstamp: '2026-11-20', cash: '2026-11-18' });
  assert.deepEqual(source().kept, end.kept);
  // The next run: from its last export less a week, given the part (it reads only that again), and no SCA for the whole history.
  end = { outcome: 'complete', kept: { through: '2026-11-23', subcent: { 'bitstamp EUR': 22 } } };
  const next = await run();
  assert.equal(next.since, '2026-11-17');
  assert.deepEqual(next.kept.resumes, { cards: ['2011-08-01', '2017-11-11'] });
  assert.deepEqual(source().kept, end.kept);
  // A partial for another reason (no `resumes` kept, or a failed run): nothing of the source changes, as before.
  await w.exporter.again(`bundled:${bank}`);
  for (const other of [{ outcome: 'partial', kept: { through: '2026-12-01', subcent: {} } }, { outcome: 'partial', kept: { resumes: null } }, { outcome: 'partial' }, { outcome: 'failed', kept: { resumes: { cards: ['2011-08-01', '2017-11-11'] } } }]) {
    end = other;
    assert.equal((await run()).since, undefined, JSON.stringify(other));
    assert.equal(source().everything, true, JSON.stringify(other));
    assert.deepEqual(source().kept, undefined);
  }
  assert.equal(exporter.delivers('complete', undefined), true);
  assert.equal(exporter.delivers('partial', { resumes: {} }), true);
  assert.equal(exporter.delivers('partial', 'resumes'), false);
});

test("a store's later export: back to its newest purchase in Il Conto only when that is before the receipts it delivered", async () => {
  let known = { receipts: [{ store: 'store.example', id: 'R-1', complete: true, imported_at: '2026-12-01T10:00:00Z', date: '2026-03-02' }] };
  let capabilities = ['import.known.dates'];
  const w = world({ server: { known: async () => known, capabilities: async () => capabilities } });
  await w.exporter.add({ kind: 'bundled', id: STORE }, 'https://www.store.example/orders');
  const source = () => w.kept[exporter.SOURCES][0];
  w.tick(25 * 86_400_000);
  const run = async () => {
    source().last = { ilconto: '2026-12-19T10:00:00.000Z', files: null };
    await w.exporter.start({ ilconto: true });
    await w.exporter.settled();
    return w.runs.at(-1).since;
  };
  // Its newest purchase there is the newest it delivered (a store not bought from since March): from its last export.
  source().delivered = '2026-03-02';
  assert.equal(await run(), '2026-12-12');
  // Its run sent the example's receipts: what it delivered is their newest day.
  const receipts = reportOf({ kind: 'bundled', id: STORE }).outputs.receipts;
  assert.equal(source().delivered, receipts.map((r) => r.date).sort().pop());
  // Less there than it delivered: from a week before its newest purchase there.
  source().delivered = '2026-12-10';
  assert.equal(await run(), '2026-02-23');
  // Il Conto without purchase days (its days are when it imported them): as before.
  capabilities = [];
  source().delivered = '2026-03-02';
  assert.equal(await run(), '2026-11-24');
  // No receipt of it there: from the start, as it delivered some.
  capabilities = ['import.known.dates'];
  known = { receipts: [] };
  source().delivered = '2026-03-02';
  assert.equal(await run(), undefined);
});

test("a store's later export to Il Conto starts from its newest purchase there when that is earlier than its last export", async () => {
  let known = { receipts: [{ store: 'store.example', id: 'R-1', complete: true, imported_at: '2026-11-17T10:00:00Z', date: '2026-11-16' }] };
  const w = world({ server: { known: async () => { if (known instanceof Error) throw known; return known; }, capabilities: async () => ['import.known.dates'] } });
  await w.exporter.add({ kind: 'bundled', id: STORE }, 'https://www.store.example/orders');
  w.kept[exporter.SOURCES][0].last = { ilconto: '2026-12-19T10:00:00.000Z', files: null };
  w.tick(25 * 86_400_000);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, '2026-11-09', 'a week before its newest order in Il Conto');
  // None there: from the start. Not known: from its last export, as before.
  known = { receipts: [] };
  w.kept[exporter.SOURCES][0].last = { ilconto: '2026-12-19T10:00:00.000Z', files: null };
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, undefined);
  known = new Error('unreachable');
  w.kept[exporter.SOURCES][0].last = { ilconto: '2026-12-19T10:00:00.000Z', files: null };
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.equal(w.runs.at(-1).since, '2026-12-12');
});

// Il Conto's ADR-1391: the extension's runs as they ran (each part only to an Il Conto listing its capability).
const TODAY = ['import.provenance.countries', 'network.blocked_writes'];
const CONTRACT = [...TODAY, 'import.run_times', 'import.source_runs', 'import.account_names', 'import.known.dates'];
const BASE_URL = 'https://money.example';

/** A world whose Il Conto (at BASE_URL) lists `capabilities`, and answers run reports, kept as ['report', body]. */
function contractWorld(capabilities = CONTRACT, { ends = {}, server = {} } = {}) {
  let reports = 0;
  const w = world({ ends, server: { capabilities: async () => capabilities, ...server } });
  w.env.server.state = async () => ({ connected: true, url: BASE_URL });
  w.env.server.sourceRun = server.sourceRun || (async (body) => {
    w.sent.push(['report', body]);
    reports += 1;
    return { source_run_id: `sr-${reports}`, review_path: `/imports?run=sr-${reports}` };
  });
  return w;
}
const reportsOf = (w) => w.sent.filter((s) => s[0] === 'report').map((s) => s[1]);

test('the run report\'s parts (ADR-1391): site accounts, accounts not read, how it ended, where Il Conto shows it', () => {
  // Each account's site name, its other fields left out; none without an id or institution; at most 1,000.
  const accounts = [
    { account_id: 'chq-1', institution_name: 'Example Bank', source: 's', name: ' Everyday (…7104) ', currency: 'CAD', kind: 'chequing' },
    { account_id: 'cc-2', institution_name: 'Example Bank', name: '  ' },
    { account_id: '', institution_name: 'Example Bank', name: 'x' },
    { account_id: 'y', name: 'no institution' },
    null,
  ];
  assert.deepEqual(exporter.siteAccounts({ accounts }), [
    { account_id: 'chq-1', institution_name: 'Example Bank', name: 'Everyday (…7104)' },
    { account_id: 'cc-2', institution_name: 'Example Bank', name: null },
  ]);
  assert.deepEqual(exporter.siteAccounts(undefined), []);
  // With `import.account_kinds`, each account's kind too, when it is a code Il Conto keeps (ADR-1404).
  const kinded = [...accounts, { account_id: 'sav-3', institution_name: 'Example Bank', name: 'Savings', kind: 'High Interest' }];
  assert.deepEqual(exporter.siteAccounts({ accounts: kinded }, true), [
    { account_id: 'chq-1', institution_name: 'Example Bank', name: 'Everyday (…7104)', kind: 'chequing' },
    { account_id: 'cc-2', institution_name: 'Example Bank', name: null },
    { account_id: 'sav-3', institution_name: 'Example Bank', name: 'Savings' },
  ]);
  const many = Array.from({ length: exporter.MAX_ACCOUNTS + 5 }, (_, i) => ({ account_id: `a${i}`, institution_name: 'I', name: `A ${i}` }));
  assert.equal(exporter.siteAccounts({ accounts: many }).length, 1000);
  // The accounts a partial run couldn't read: by id and the name it read, each problem a code; words never go.
  const report = { outputs: { accounts }, result: { accounts: [{ account_id: 'chq-1', reason: 'forbidden' }, { account_id: 'cc-2', reason: 'open the card first, 4520 0000 1234' }, { account_id: 'z' }, { reason: 'timeout' }, null] } };
  assert.deepEqual(exporter.failedAccounts(report), [
    { account_id: 'chq-1', label: 'Everyday (…7104)', problem: 'forbidden' },
    { account_id: 'cc-2', problem: 'unreadable' },
    { account_id: 'z', problem: 'unreadable' },
  ]);
  assert.deepEqual(exporter.failedAccounts({ outputs: {}, result: null }), []);
  assert.equal(exporter.failedAccounts({ result: { accounts: many.map((a) => ({ account_id: a.account_id, reason: 'timeout' })) } }).length, 1000);
  // How it ended: an aborted or paused run interrupted; a reason only when it is a code.
  assert.deepEqual(exporter.ranAs(report, 'partial', 'timeout', true, '2026-11-17'), {
    outcome: 'partial', reason: 'timeout', accounts_failed: exporter.failedAccounts(report), trigger: 'manual', since: '2026-11-17',
  });
  assert.deepEqual(exporter.ranAs(null, 'failed', 'aborted', false, undefined), { outcome: 'interrupted', reason: 'aborted', accounts_failed: [], trigger: 'update_all', since: null });
  assert.deepEqual(exporter.ranAs(null, 'failed', 'paused', false, 'soon').outcome, 'interrupted');
  assert.deepEqual(exporter.ranAs(null, 'partial', 'x', false).accounts_failed, []);
  for (const words of ['no session', 'Timeout', 'a'.repeat(65), 42, null]) assert.equal(exporter.ranAs(null, 'failed', words, false).reason, null, String(words));
  assert.equal(exporter.ranAs(null, 'failed', ' secret_in_output ', false).reason, 'secret_in_output');
  const ran = exporter.ranAs(null, 'signed_out', null, false);
  assert.deepEqual(exporter.runReport({ adapter_id: 'a' }, ran, { started_at: 's', ended_at: 'e' }, { export: 'x' }), { provenance: { adapter_id: 'a' }, outcome: 'signed_out', trigger: 'update_all', started_at: 's', ended_at: 'e', export: 'x' });
  // Where Il Conto shows it: its path from the web's root, on that Il Conto only.
  assert.equal(exporter.reviewUrl('https://money.example', '/import?run=r-1'), 'https://money.example/import?run=r-1');
  assert.equal(exporter.reviewUrl('https://money.example/finance/', '/imports?run=s-1'), 'https://money.example/finance/imports?run=s-1');
  for (const [base, p] of [['https://money.example', '//evil.example/x'], ['https://money.example', 'https://evil.example/'], ['https://money.example', null], [null, '/imports'], ['not a url', '/imports'], ['https://money.example', '/@evil.example']]) {
    assert.equal(exporter.reviewUrl(base, p), p === '/@evil.example' ? 'https://money.example/@evil.example' : null, `${base} ${p}`);
  }
});

test('to an Il Conto that takes them: each batch names the run\'s accounts by their site names, receipts carry the run\'s times, and the line links to where it shows', async () => {
  const both = (r) => {
    const report = reportOf(r.adapter);
    report.outputs = { ...report.outputs, receipts: reportOf({ kind: 'bundled', id: STORE }).outputs.receipts };
    return report;
  };
  for (const capabilities of [CONTRACT, TODAY]) {
    const w = contractWorld(capabilities, { ends: { 'example.example-bank': both } });
    const post = w.env.server.reviewBatch;
    w.env.server.reviewBatch = async (batch) => ({ ...(await post(batch)), review_path: '/imports/accounts' });
    const upload = w.env.server.receipts;
    w.env.server.receipts = async (text, query) => ({ ...(await upload(text, query)), source_run_id: 'source-1', review_path: '/imports?run=source-1' });
    await withSources(w, ['example.example-bank']);
    await w.exporter.start({ ilconto: true });
    await w.exporter.settled();
    const [, batch] = w.sent.find((s) => s[0] === 'batch');
    const [, , query] = w.sent.find((s) => s[0] === 'receipts');
    const [bank] = w.exporter.state().results;
    if (capabilities === CONTRACT) {
      assert.deepEqual(batch.accounts, reportOf({ kind: 'bundled', id: 'example.example-bank' }).outputs.accounts.map((a) => ({ account_id: a.account_id, institution_name: a.institution_name, name: a.name })));
      assert.deepEqual([batch.started_at, batch.ended_at, query.started_at, query.ended_at], Array(4).fill('2026-11-24T10:00:00.000Z'));
      // Account mapping, where its rows wait, says more than the receipts' history.
      assert.deepEqual([bank.sent.review_path, bank.review_url], ['/imports/accounts', `${BASE_URL}/imports/accounts`]);
    } else {
      assert.deepEqual(['accounts' in batch, 'started_at' in batch, 'started_at' in query, 'ended_at' in query], [false, false, false, false]);
      // A review path is Il Conto's answer, whatever it lists.
      assert.equal(bank.review_url, `${BASE_URL}/imports/accounts`);
    }
    // A complete run whose records went: no report.
    assert.deepEqual(reportsOf(w), [], String(capabilities));
  }
  // With `import.account_kinds` (Il Conto's ADR-1404), each named account's kind as the site gave it.
  const kinds = contractWorld([...CONTRACT, 'import.account_kinds']);
  await withSources(kinds, ['example.example-bank']);
  await kinds.exporter.start({ ilconto: true });
  await kinds.exporter.settled();
  const [, kinded] = kinds.sent.find((s) => s[0] === 'batch');
  assert.deepEqual(kinded.accounts, reportOf({ kind: 'bundled', id: 'example.example-bank' }).outputs.accounts.map((a) => ({ account_id: a.account_id, institution_name: a.institution_name, name: a.name, kind: a.kind })));
});

test('a run that found nothing is reported alone, with its network report; one refused is reported without it (ADR-1391)', async () => {
  const nothing = (r) => ({ ...reportOf(r.adapter), outputs: {}, network: networkOf(BUNDLED[r.adapter.id].manifest) });
  let refuse = false;
  const w = contractWorld(CONTRACT, {
    ends: { 'example.example-bank': nothing },
    server: {
      sourceRun: async (body) => {
        w.sent.push(['report', body]);
        if (refuse && body.network_report) throw Object.assign(new Error('Il Conto answered 400'), { code: 'invalid_body', field: 'network_report' });
        return { source_run_id: 'sr-1', review_path: '/imports?run=sr-1' };
      },
    },
  });
  await withSources(w, ['example.example-bank']);
  w.tick(30_000);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  let [report] = reportsOf(w);
  assert.deepEqual(Object.keys(report).sort(), ['ended_at', 'export', 'network_report', 'outcome', 'provenance', 'started_at', 'trigger']);
  assert.deepEqual([report.outcome, report.trigger, report.export, report.started_at], ['complete', 'update_all', '00000000-0000-4000-8000-000000000001', '2026-11-24T10:00:30.000Z']);
  assert.deepEqual(report.provenance, { adapter_id: 'example.example-bank', adapter_name: 'Example Bank', adapter_version: '1.0.0', review: 'reviewed', countries: BUNDLED['example.example-bank'].manifest.countries });
  assert.ok(report.network_report.contacted.length > 0);
  let [bank] = w.exporter.state().results;
  assert.deepEqual([bank.status, bank.sent.network, bank.review_url], ['complete', 'kept', `${BASE_URL}/imports?run=sr-1`]);
  // Its next one, from a day, alone; its network report refused: reported again without it.
  refuse = true;
  w.sent.length = 0;
  await w.exporter.start({ ilconto: true, keys: ['bundled:example.example-bank'] });
  await w.exporter.settled();
  const sent = reportsOf(w);
  assert.deepEqual(sent.map((r) => 'network_report' in r), [true, false]);
  [, report] = sent;
  assert.deepEqual([report.since, report.trigger], ['2026-11-17', 'manual']);
  [bank] = w.exporter.state().results;
  assert.deepEqual([bank.status, bank.sent.network.startsWith('not kept'), bank.review_url], ['complete', true, `${BASE_URL}/imports?run=sr-1`]);
  // An Il Conto without the route: nothing reported.
  const old = contractWorld(TODAY, { ends: { 'example.example-bank': nothing } });
  await withSources(old, ['example.example-bank']);
  await old.exporter.start({ ilconto: true });
  await old.exporter.settled();
  assert.deepEqual([reportsOf(old), old.exporter.state().results[0].review_url], [[], null]);
});

test('runs that ended without reading are reported between runs, each with its outcome and code, never words; paused ones and runs for files aren\'t (ADR-1391)', async () => {
  const failing = (outcome, reason, refusals = []) => (r) => ({ ...reportOf(r.adapter, outcome), result: { outcome, reason, accounts: [], refusals, counts: {} }, network: r.adapter.kind === 'bundled' ? networkOf(BUNDLED[r.adapter.id].manifest) : null });
  const ends = {
    'example.example-bank': failing('site_changed', 'step 2: accounts'),
    'example.example-broker': failing('failed', 'secret_in_output', [{ code: 'secret_in_output', message: 'transactions[3].description holds a token the adapter read' }]),
    'example.example-store': (r) => ({ ...reportOf(r.adapter), skipped: { reason: 'paused', message: 'paused by you in the extension' }, result: null }),
    'local.my-bank': () => { throw Object.assign(new Error('the extension may not reach bank.example'), { code: 'permission_missing' }); },
    recipe: failing('failed', 'aborted'),
  };
  let current = null;
  const w = contractWorld(CONTRACT, {
    ends,
    server: {
      // Never while a run goes on (the guard holds the background's requests).
      sourceRun: async (body) => {
        assert.equal(current, null);
        w.sent.push(['report', body]);
        if (body.outcome === 'interrupted') throw Object.assign(new Error('Il Conto answered 403'), { code: 'unreviewed_source' });
        return { source_run_id: `sr-${body.provenance.adapter_id}`, review_path: `/imports?run=sr-${body.provenance.adapter_id}` };
      },
    },
  });
  const start = w.env.runner.start;
  w.env.runner.start = async (request, onProgress) => {
    current = request;
    try {
      return await start(request, onProgress);
    } finally {
      current = null;
    }
  };
  await withSources(w);
  await w.exporter.add({ kind: 'community', id: 'local.my-bank' }, 'https://bank.example/');
  await w.exporter.add({ kind: 'recipe', entry: RECIPE }, 'https://bank.example/');
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  const reports = reportsOf(w);
  assert.deepEqual(reports.map((r) => [r.provenance.adapter_id, r.provenance.review, r.outcome, r.reason, 'network_report' in r, 'export' in r]), [
    ['example.example-bank', 'reviewed', 'site_changed', undefined, true, false],
    ['example.example-broker', 'reviewed', 'failed', 'secret_in_output', true, false],
    ['local.my-bank', 'local', 'failed', 'permission_missing', false, false],
    ['recipe.bank.example', 'unreviewed', 'interrupted', 'aborted', false, false],
  ]);
  // The one that couldn't start: its adapter as its manifest names it, its times its line's.
  assert.deepEqual([reports[2].provenance.adapter_version, reports[2].started_at, reports[2].ended_at], ['1.0.0', '2026-11-24T10:00:00.000Z', '2026-11-24T10:00:00.000Z']);
  assert.ok(reports.every((r) => !JSON.stringify(r).includes('step 2') && !JSON.stringify(r).includes('transactions[3]')), 'never words');
  // Each line links to its run; one Il Conto refused keeps none, and nothing else changed.
  assert.deepEqual(w.exporter.state().results.map((r) => [r.status, r.review_url]), [
    ['site_changed', `${BASE_URL}/imports?run=sr-example.example-bank`],
    ['failed', `${BASE_URL}/imports?run=sr-example.example-broker`],
    ['skipped', null],
    ['failed', `${BASE_URL}/imports?run=sr-local.my-bank`],
    ['failed', null],
  ]);
  // For files alone: Il Conto hears nothing.
  w.sent.length = 0;
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  assert.deepEqual(reportsOf(w), []);
  // A connection that stopped for the export: nothing more reported.
  const stopped = contractWorld(CONTRACT, {
    ends: { 'example.example-broker': ends['example.example-bank'] },
    server: { reviewBatch: async () => { throw Object.assign(new Error('your Il Conto disconnected the extension: connect it again'), { code: 'signed_out' }); } },
  });
  await withSources(stopped, ['example.example-bank', 'example.example-broker']);
  await stopped.exporter.start({ ilconto: true });
  await stopped.exporter.settled();
  assert.deepEqual(stopped.exporter.state().results.map((r) => r.status), ['failed', 'site_changed']);
  assert.deepEqual(reportsOf(stopped), []);
});

test('a partial run is reported after its batches, as their export, with the accounts it couldn\'t read; one sending only receipts isn\'t (ADR-1391)', async () => {
  const partial = (r) => {
    const report = reportOf(r.adapter, 'partial');
    report.result = { ...report.result, reason: null, accounts: [{ account_id: 'cc-2002', reason: 'forbidden' }, { account_id: 'sav-3003', reason: 'open the account first, then run again' }] };
    return report;
  };
  const w = contractWorld(CONTRACT, { ends: { 'example.example-bank': partial, [STORE]: (r) => reportOf(r.adapter, 'partial') } });
  const post = w.env.server.reviewBatch;
  w.env.server.reviewBatch = async (batch) => ({ ...(await post(batch)), review_path: '/import?run=r-1' });
  await withSources(w, ['example.example-bank', STORE]);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.deepEqual(w.sent.map((s) => s[0]), ['batch', 'report', 'receipts']);
  const [, batch] = w.sent[0];
  const [, report] = w.sent[1];
  assert.deepEqual(report, {
    provenance: batch.provenance,
    outcome: 'partial',
    trigger: 'update_all',
    started_at: '2026-11-24T10:00:00.000Z',
    ended_at: '2026-11-24T10:00:00.000Z',
    accounts_failed: [{ account_id: 'cc-2002', label: 'Example Rewards Card', problem: 'forbidden' }, { account_id: 'sav-3003', label: 'High Interest Savings', problem: 'unreadable' }],
    export: batch.export,
  });
  // Its line goes to its review (the batch's), not the history.
  assert.deepEqual(w.exporter.state().results.map((r) => [r.status, r.review_url]), [['partial', `${BASE_URL}/import?run=r-1`], ['partial', null]]);
});

test('Il Conto taking some batches, then failing: their run is reported failed with its code; "Send again" then reports the run as it ended (ADR-1391)', async () => {
  let down = true;
  const w = contractWorld(CONTRACT, {
    ends: { 'example.example-broker': (r) => reportOf(r.adapter, 'partial') },
    server: {
      grants: async (body) => {
        if (down) throw Object.assign(new Error('Il Conto answered 400'), { code: 'invalid_body' });
        w.sent.push(['grants', body]);
        return { grants_added: 1, grants_updated: 0, tranches_added: body.rows.length, tranches_updated: 0, tranches_unchanged: 0, tranches_missing: 0, invalid: 0, issues: [], unmapped_accounts: 0 };
      },
    },
  });
  await withSources(w, ['example.example-broker']);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.deepEqual(w.sent.map((s) => s[0]), ['batch', 'report']);
  const exportId = w.sent[0][1].export;
  assert.deepEqual([w.sent[1][1].outcome, w.sent[1][1].reason, w.sent[1][1].export, 'accounts_failed' in w.sent[1][1]], ['failed', 'invalid_body', exportId, false]);
  const key = 'bundled:example.example-broker';
  assert.equal(w.kept[exporter.UNSENT][key].ran.outcome, 'partial', 'how it ended, kept with it');
  assert.equal(w.exporter.state().results[0].status, 'failed');
  // Sent again: its batches and grants, then its report as the partial run it was, as their new export.
  down = false;
  w.sent.length = 0;
  await w.exporter.sendAgain(key);
  await w.exporter.settled();
  assert.deepEqual(w.sent.map((s) => s[0]), ['batch', 'grants', 'report']);
  assert.deepEqual([w.sent[2][1].outcome, w.sent[2][1].export], ['partial', w.sent[0][1].export]);
  assert.notEqual(w.sent[0][1].export, exportId);
  assert.deepEqual([w.exporter.state().results[0].status, w.exporter.state().results[0].review_url], ['partial', `${BASE_URL}/imports?run=sr-2`]);
  // A report Il Conto doesn't take, or one failing as the batches do: what it sent stands.
  const failing = contractWorld(CONTRACT, { ends: { 'example.example-bank': (r) => reportOf(r.adapter, 'partial') }, server: { sourceRun: async () => { throw new Error('down'); } } });
  await withSources(failing, ['example.example-bank']);
  await failing.exporter.start({ ilconto: true });
  await failing.exporter.settled();
  assert.deepEqual(failing.exporter.state().results.map((r) => [r.status, r.review_url]), [['partial', null]]);
});

test('a source signed out is reported once it stops waiting, as its last try ended; one that then reads isn\'t (ADR-1391)', async () => {
  let tries = 0;
  let outcomes = [];
  const w = contractWorld(CONTRACT, {
    ends: {
      'example.example-bank': (r) => {
        const outcome = outcomes[tries] || 'signed_out';
        tries += 1;
        if (outcome === 'off') return { ...reportOf(r.adapter, 'failed'), result: { outcome: 'failed', reason: 'tab_not_on_hosts', accounts: [], refusals: [], counts: {} } };
        return { ...reportOf(r.adapter, outcome), result: { ...reportOf(r.adapter, outcome).result, reason: outcome === 'signed_out' ? `auth_required_${tries}` : null } };
      },
    },
  });
  await withSources(w, ['example.example-bank']);
  // Signed out, tried again still signed out, then a try whose tab had left its page: then skipped.
  outcomes = ['signed_out', 'signed_out', 'off'];
  await w.exporter.start({ ilconto: true });
  await until(() => w.exporter.state().results[0].waiting === true);
  const tab = w.exporter.state().results[0].tab_id;
  for (const n of [2, 3]) {
    w.exporter.tabLoaded(tab, 'https://bank.example/accounts');
    await until(() => tries === n && w.exporter.state().results[0].status === 'waiting');
  }
  assert.deepEqual(reportsOf(w), [], 'nothing while it waits');
  await w.exporter.skip('bundled:example.example-bank');
  await w.exporter.settled();
  assert.deepEqual(reportsOf(w).map((r) => [r.outcome, r.reason]), [['signed_out', 'auth_required_2']]);
  assert.equal(w.exporter.state().results[0].review_url, `${BASE_URL}/imports?run=sr-1`);
  // Stopped while it waits: reported as it ended.
  w.sent.length = 0;
  tries = 0;
  outcomes = [];
  await w.exporter.start({ ilconto: true });
  await until(() => w.exporter.state().results[0].waiting === true);
  w.exporter.stop();
  await w.exporter.settled();
  assert.deepEqual(reportsOf(w).map((r) => [r.outcome, r.reason]), [['signed_out', 'auth_required_1']]);
  // Signed in then: its records go, and no signed-out run is reported.
  w.sent.length = 0;
  tries = 0;
  outcomes = ['signed_out', 'complete'];
  await w.exporter.start({ ilconto: true });
  await until(() => w.exporter.state().results[0].waiting === true);
  w.exporter.tabLoaded(w.exporter.state().results[0].tab_id, 'https://bank.example/accounts');
  await w.exporter.settled();
  assert.deepEqual([w.exporter.state().results[0].status, reportsOf(w)], ['complete', []]);
  assert.ok(w.sent.some((s) => s[0] === 'batch'));
});

test("a failed run's report whose network report Il Conto refuses goes again without it (ADR-1391)", async () => {
  const w = contractWorld(CONTRACT, {
    ends: { 'example.example-bank': (r) => ({ ...reportOf(r.adapter, 'failed'), result: { outcome: 'failed', reason: 'timeout', accounts: [], refusals: [], counts: {} }, network: networkOf(BUNDLED[r.adapter.id].manifest) }) },
    server: {
      sourceRun: async (body) => {
        w.sent.push(['report', body]);
        if (body.network_report) throw Object.assign(new Error('Il Conto answered 400: unknown variant'), { code: 'invalid_body', field: 'network_report' });
        return { source_run_id: 'sr-1', review_path: '/imports?run=sr-1' };
      },
    },
  });
  await withSources(w, ['example.example-bank']);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.deepEqual(reportsOf(w).map((r) => [r.outcome, r.reason, 'network_report' in r]), [['failed', 'timeout', true], ['failed', 'timeout', false]]);
  assert.equal(w.exporter.state().results[0].review_url, `${BASE_URL}/imports?run=sr-1`);
});

test("a waiting source whose try fails on its closing tab is reported as its signed-out try ended, not as that failure (ADR-1391)", async () => {
  for (const fails of ['throws', 'reports']) {
    const w = contractWorld(CONTRACT, { ends: { 'example.example-bank': (r) => ({ ...reportOf(r.adapter, 'signed_out'), result: { ...reportOf(r.adapter, 'signed_out').result, reason: 'auth_required' } }) } });
    await withSources(w, ['example.example-bank']);
    await w.exporter.start({ ilconto: true });
    await until(() => w.exporter.state().results[0].waiting === true);
    const tab = w.exporter.state().results[0].tab_id;
    // The tab closes as the try runs: it fails on it before the browser says it closed.
    w.env.tabs = async () => [];
    w.env.runner.start = async (request) => {
      if (fails === 'throws') throw new Error(`No tab with id: ${tab}.`);
      return { ...reportOf(request.adapter, 'failed'), result: { outcome: 'failed', reason: 'tab_closed', accounts: [], refusals: [], counts: {} } };
    };
    w.exporter.tabLoaded(tab, 'https://bank.example/accounts');
    await w.exporter.settled();
    assert.equal(w.exporter.state().results[0].status, 'skipped', fails);
    assert.deepEqual(reportsOf(w).map((r) => [r.outcome, r.reason]), [['signed_out', 'auth_required']], fails);
  }
  // Exported for files: nothing kept to report, and nothing reported.
  const w = contractWorld(CONTRACT, { ends: { 'example.example-bank': (r) => reportOf(r.adapter, 'signed_out') } });
  await withSources(w, ['example.example-bank']);
  await w.exporter.start({ files: true });
  await until(() => w.exporter.state().results[0].waiting === true);
  const tab = w.exporter.state().results[0].tab_id;
  w.env.tabs = async () => [];
  w.env.runner.start = async () => { throw new Error('No tab.'); };
  w.exporter.tabLoaded(tab, 'https://bank.example/accounts');
  await w.exporter.settled();
  assert.deepEqual(reportsOf(w), []);
});

test('a source skipped the moment it waits, as the export ends with it, is still reported (ADR-1391)', async () => {
  const w = contractWorld(CONTRACT, { ends: { 'example.example-bank': (r) => reportOf(r.adapter, 'signed_out') } });
  await withSources(w, ['example.example-bank']);
  // Its sign-in tab brought to the front slowly: it is skipped (its tab closed) before the export's loop looks again.
  let front;
  w.env.front = () => new Promise((resolve) => { front = resolve; });
  await w.exporter.start({ ilconto: true });
  await until(() => front !== undefined);
  // Its last run kept slowly too: the export ends before it is.
  const set = w.env.local.set;
  let kept;
  w.env.local.set = (values) => new Promise((resolve) => { kept = () => resolve(set(values)); });
  const skipped = w.exporter.skip('bundled:example.example-bank');
  front();
  await w.exporter.settled();
  await until(() => kept !== undefined);
  kept();
  await skipped;
  assert.equal(w.exporter.state().results[0].status, 'skipped');
  assert.deepEqual(reportsOf(w).map((r) => r.outcome), ['signed_out']);
});
