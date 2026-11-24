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

const exporter = load('runner/export-all.js');
const formats = load('runner/formats.js');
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
  };
}

/** The exporter over fakes: `ends` maps an adapter id to its run's report (or a function of the request). */
function world({ ends = {}, connected = true, server = {} } = {}) {
  const kept = {};
  const runs = [];
  const sent = [];
  const opened = [];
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
  const fakeServer = {
    state: async () => ({ connected }),
    async reviewBatch(batch) {
      sent.push(['batch', batch]);
      const n = batch.records.length;
      return {
        accepted: false,
        summary: { inserted: 0, duplicates: 0, attached: 0, replaced: 0, held: n, invalid: 0, forbidden: 0, review: 0 },
        results: [],
        balances: { kept: batch.balances.length, results: batch.balances.map((_, index) => ({ index, status: index === 0 && batch.balances.length > 2 ? 'invalid' : 'kept' })) },
        review_run_id: n > 20 ? 'run-r' : null,
        run_id: n > 20 ? 'run-c' : null,
      };
    },
    async grants(rows) {
      sent.push(['grants', rows]);
      return { grants_added: 2, grants_updated: 0, tranches_added: rows.length, tranches_updated: 0, tranches_unchanged: 0, tranches_missing: 0, invalid: 0, issues: [], unmapped_accounts: 1 };
    },
    async receipts(text) {
      sent.push(['receipts', JSON.parse(text)]);
      return { source: 'store.example', added: 2, updated: 0, unchanged: 0, edited_here: 0, not_yours: 0, receipts: [] };
    },
    ...server,
  };
  const env = {
    runner,
    server: fakeServer,
    formats,
    runtime,
    recipes: runtime.recipes,
    bundled: async () => BUNDLED,
    community: { get: async (id) => (id === LOCAL.manifest.id ? LOCAL : undefined), all: async () => ({ [LOCAL.manifest.id]: LOCAL }) },
    local: { get: async (key) => ({ [key]: kept[key] }), set: async (values) => Object.assign(kept, structuredClone(values)) },
    now: () => clock,
    openTab: async (url) => opened.push(url),
    sha256: async (text) => createHash('sha256').update(text).digest('hex'),
  };
  return { env, kept, runs, sent, opened, exporter: exporter.createExporter(env), tick: (ms) => { clock += ms; } };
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
  const r = (result) => exporter.ended({ result });
  assert.deepEqual(r({ outcome: 'complete', counts: { accounts: 2, balances: 0 } }), { status: 'complete', message: 'Read 2 accounts.' });
  assert.deepEqual(r({ outcome: 'complete' }), { status: 'complete', message: 'Nothing new.' });
  assert.deepEqual(r({ outcome: 'partial', counts: { transactions: 3 }, accounts: [{ account_id: 'chq-1', reason: 'site_changed' }] }), { status: 'partial', message: 'Read 3 transactions; 1 account not read (chq-1: site_changed).' });
  assert.deepEqual(r({ outcome: 'partial', counts: {}, accounts: [] }), { status: 'partial', message: 'Read nothing; 0 accounts not read.' });
  assert.deepEqual(r({ outcome: 'partial', counts: {} }), { status: 'partial', message: 'Read nothing; 0 accounts not read.' });
  assert.deepEqual(r({ outcome: 'signed_out' }), { status: 'signed_out', message: 'Signed out of the site: sign in there, then export it again.' });
  assert.equal(r({ outcome: 'signed_out', reason: 'no session' }).message, 'Signed out of the site (no session): sign in there, then export it again.');
  assert.deepEqual(r({ outcome: 'site_changed', reason: 'step 2: accounts' }), { status: 'site_changed', message: 'The site changed (step 2: accounts): the adapter needs an update.' });
  assert.deepEqual(r({ outcome: 'site_changed' }), { status: 'site_changed', message: 'The site changed: the adapter needs an update.' });
  assert.deepEqual(r({ outcome: 'failed', reason: 'timeout' }), { status: 'failed', message: 'Failed: timeout.' });
  assert.deepEqual(r({ outcome: 'failed' }), { status: 'failed', message: 'Failed.' });
  assert.deepEqual(exporter.ended({ skipped: { message: 'paused by you in the extension' } }), { status: 'skipped', message: 'paused by you in the extension' });
  assert.equal(exporter.sentLine({ records: null, balances: 0, grants: null, receipts: null }), 'Nothing to send.');
  assert.equal(
    exporter.sentLine({ records: { inserted: 1, duplicates: 2, attached: 0, replaced: 0, held: 3, invalid: 1, forbidden: 0, review: 4 }, balances: 2, grants: { grants_added: 1, grants_updated: 2, unmapped_accounts: 0 }, receipts: { added: 1, updated: 0, unchanged: 3 } }),
    'Sent to Il Conto: 11 rows: 4 to review, 3 waiting for their account to be mapped, 1 added, 2 already there, 1 refused; 2 balances kept; grants: 1 added, 2 updated; receipts: 1 added, 0 updated, 3 unchanged.',
  );
  assert.equal(exporter.sentLine({ records: { inserted: 0, duplicates: 0, attached: 0, replaced: 0, held: 0, invalid: 0, forbidden: 0, review: 0 }, balances: 0 }), 'Nothing to send.');
  assert.equal(
    exporter.sentLine({ records: { inserted: 0, duplicates: 0, attached: 0, replaced: 0, held: 0, invalid: 2, forbidden: 0, review: 0 }, refused: ['bad_date', 'bad_amount'], balances: 0 }),
    'Sent to Il Conto: 2 rows: 0 to review, 0 waiting for their account to be mapped, 0 added, 0 already there, 2 refused (bad_date, bad_amount).',
  );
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
  assert.deepEqual(added, { key: 'bundled:example.example-bank', kind: 'bundled', name: 'Example Bank', url: 'https://bank.example/accounts', from: null, last_export: null, gone: false });
  assert.equal((await w.exporter.add({ kind: 'bundled', id: 'example.example-broker' }, 'https://broker.example/', '2026-09-01')).from, '2026-09-01');
  await w.exporter.remove('bundled:example.example-broker');
  for (const bad of ['2026-9-1', '2026-13-45', 'soon']) {
    await assert.rejects(w.exporter.add({ kind: 'bundled', id: 'example.example-bank' }, 'https://bank.example/', bad), (e) => e.code === 'date_invalid', bad);
  }
  await w.exporter.add({ kind: 'community', id: 'local.my-bank' }, 'https://bank.example/');
  const recipe = await w.exporter.add({ kind: 'recipe', entry: RECIPE }, 'https://bank.example/');
  assert.equal(recipe.key, 'recipe:recipe.bank.example');
  assert.equal(recipe.name, 'Recipe Bank');
  assert.deepEqual((await w.exporter.choices()).map((c) => c.id), ['example.example-broker', 'example.example-store']);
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
  assert.deepEqual([bank.status, bank.message], ['complete', 'Read 4 accounts, 4 balances, 14 transactions, 3 statements.']);
  assert.equal(bank.files, 4);
  assert.equal(bank.progress.step, 'reading');
  assert.match(bank.sent_line, /^Sent to Il Conto: 14 rows: 0 to review, 14 waiting for their account to be mapped/);
  // Rows and balances as one review batch, with the adapter's provenance.
  const batches = w.sent.filter((s) => s[0] === 'batch').map((s) => s[1]);
  assert.equal(batches.length, 2);
  assert.deepEqual(batches[0].provenance, { adapter_id: 'example.example-bank', adapter_name: 'Example Bank', adapter_version: '1.0.0', review: 'reviewed' });
  assert.equal(batches[0].records.length, 14);
  assert.equal(batches[0].balances.length, 4);
  // Under the source Il Conto's own runners give the adapter's rows.
  assert.ok([...batches[0].records, ...batches[0].balances].every((r) => r.source === 'plugin_example_example-bank'));
  assert.deepEqual(broker.sent.review_run_ids, []);
  assert.equal(broker.sent.balances, 2, 'one of three balances refused');
  assert.deepEqual(broker.sent.refused, ['invalid'], 'what Il Conto refused, by its code');
  // Grants, then receipts.
  const grants = w.sent.find((s) => s[0] === 'grants')[1];
  assert.equal(grants.length, 4);
  assert.match(broker.sent_line, /grants: 2 added, 0 updated, 1 accounts to map/);
  const receipts = w.sent.find((s) => s[0] === 'receipts')[1];
  assert.deepEqual([receipts.format, receipts.source, receipts.receipts.length], ['ilconto.receipts', 'store.example', 2]);
  assert.match(store.sent_line, /receipts: 2 added/);
  // Each source's last export is now; the next starts a week before it.
  const sources = await w.exporter.sources();
  assert.deepEqual(sources.map((s) => s.last_export), Array(3).fill('2026-11-24T10:00:00.000Z'));
  await w.exporter.start({ ilconto: false, files: true, keys: ['bundled:example.example-bank'] });
  await w.exporter.settled();
  assert.deepEqual(w.runs.at(-1).since, '2026-11-17');
  // Save files: the last run's files of a source.
  assert.deepEqual(w.exporter.files('bundled:example.example-store').map((f) => f.name), ['example-example-store-2026-11-24-receipts.json']);
  assert.throws(() => w.exporter.files('bundled:nope'), (e) => e.code === 'no_files');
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
  assert.equal(bank.sent.records.held, formats.LIMITS.records + 30);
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
  await w.exporter.settled();
  const results = w.exporter.state().results;
  assert.deepEqual(results.map((r) => r.status), ['signed_out', 'partial', 'skipped', 'failed', 'site_changed']);
  assert.equal(results[3].message, 'Failed: the extension may not reach bank.example.');
  // A partial run's data still goes; nothing else's.
  assert.deepEqual(w.sent.map((s) => s[0]), ['batch', 'grants']);
  assert.deepEqual((await w.exporter.sources()).map((s) => s.last_export), [null, null, null, null, null]);
  // "Sign in": the source's page, in a tab of the person's own.
  await w.exporter.signIn('bundled:example.example-bank');
  assert.deepEqual(w.opened, ['https://bank.example/accounts']);
  await assert.rejects(w.exporter.signIn('bundled:nope'), (e) => e.code === 'no_source');
});

test("an adapter no longer installed fails its source, and its source says so", async () => {
  const w = world();
  await w.exporter.add({ kind: 'community', id: 'local.my-bank' }, 'https://bank.example/');
  w.env.community.get = async () => undefined;
  assert.deepEqual((await w.exporter.sources()).map((s) => [s.name, s.gone]), [['My Bank (no longer installed)', true]]);
  w.env.bundled = async () => { throw new Error('unreadable'); };
  await w.exporter.start({ files: true });
  await w.exporter.settled();
  assert.match(w.exporter.state().results[0].message, /no longer installed/);
  assert.deepEqual(w.runs, []);
});

test("Il Conto's refusals: said for the source; a connection that stopped stops sending for the others", async () => {
  let n = 0;
  const w = world({
    server: {
      reviewBatch: async () => {
        n += 1;
        throw Object.assign(new Error(n === 1 ? 'your Il Conto refuses data from adapters nobody reviewed' : 'your Il Conto signed the extension out: connect it again'), { code: n === 1 ? 'unreviewed_source' : 'signed_out' });
      },
    },
  });
  await withSources(w);
  await w.exporter.start({ ilconto: true, files: true });
  await w.exporter.settled();
  const [bank, broker, store] = w.exporter.state().results;
  assert.equal(bank.send_error, 'your Il Conto refuses data from adapters nobody reviewed');
  assert.equal(broker.send_error, 'your Il Conto signed the extension out: connect it again');
  assert.equal(store.send_error, 'your Il Conto signed the extension out: connect it again');
  assert.equal(store.files, 1, 'its files are still there');
  assert.deepEqual((await w.exporter.sources()).map((s) => s.last_export), [null, null, null]);
});

test('too many grant tranches are refused before anything is sent of them', async () => {
  const w = world({ ends: { 'example.example-broker': (r) => ({ ...reportOf(r.adapter), outputs: { grants: Array(formats.LIMITS.grants + 1).fill({}) } }) } });
  await withSources(w, ['example.example-broker']);
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.match(w.exporter.state().results[0].send_error, /5001 grant tranches are more than Il Conto takes at once/);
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
