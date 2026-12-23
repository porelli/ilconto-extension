// SPDX-License-Identifier: AGPL-3.0-or-later
// An adapter's benefit claims to the person's Il Conto (runner/export-all.js,
// Il Conto's ADR-1393): only to a server that lists `import.claims`, else
// nothing goes and the run waits to be sent again; 5,000 a request at most,
// as grants go (the adapter's provenance, its run source, the records' run,
// the run's report once), and what Il Conto did with them in the source's
// line. Over a fake runner and a fake Il Conto, synthetic claims only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { load } from './helpers/runner.mjs';
import { pages as formats } from './helpers/source-pages.mjs';

const exporter = load('runner/export-all.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');
const activity = load('runner/activity.js');
const I18n = globalThis.IlContoI18n;
const en = (v) => (v === null || v === undefined ? v : I18n.word('en', v));

const MANIFEST = {
  manifest_version: 1, id: 'example.example-benefits', name: 'Example Benefits', version: '1.0.0', license: 'AGPL-3.0-or-later',
  maintainer: { name: 'x' }, institutions: [{ name: 'Example Insurer', domain: 'insurer.example' }], countries: ['CA'],
  hosts: ['insurer.example'], outputs: ['claims', 'transactions'],
};
const claim = (i) => ({ canonical_id: `SYN-${i}`, institution_name: 'Example Insurer', account_id: 'plan-1', benefit_code: 'DENTAL', relation: 'self', service_date: '2026-11-03', status: 'in_progress', currency: 'CAD', submitted: '10.00', lines: [] });

/** The exporter over fakes: the run reads `claims` (and `transactions`); Il Conto lists `capabilities`. */
function world({ claims = [claim(1)], transactions = [], capabilities = ['import.claims'], manifests = [MANIFEST], server: more = {} } = {}) {
  const kept = {};
  const sent = [];
  const runs = [];
  let clock = Date.parse('2026-11-24T10:00:00Z');
  let ids = 0;
  const server = {
    state: async () => ({ connected: true }),
    capabilities: async () => capabilities,
    async reviewBatch(batch) {
      sent.push(['batch', batch]);
      return { accepted: true, summary: { inserted: batch.records.length }, results: [], balances: { kept: 0, results: [] }, review_run_id: null, run_id: 'run-records', source_run_id: 'source-1' };
    },
    async claims(body) {
      sent.push(['claims', body]);
      return { run_id: `run-claims-${sent.length}`, added: body.rows.length - 1, updated: 1, unchanged: 0, resized: 0, invalid: body.rows.length > 2 ? 2 : 0, issues: [] };
    },
    async grants() { throw new Error('no grants here'); },
    async receipts() { throw new Error('no receipts here'); },
    async network() { return null; },
    ...more,
  };
  const report = {
    adapter: { kind: 'bundled', id: MANIFEST.id, version: '1.0.0' },
    result: { outcome: 'complete', accounts: [], refusals: [], counts: {} },
    outputs: { claims, ...(transactions.length > 0 ? { transactions } : {}) },
    files: [], progress: [], logs: [], notice: null, network: null,
  };
  const env = {
    runner: {
      current: null,
      start: async (request, onProgress) => {
        runs.push(request);
        onProgress({ step: 'reading' });
        return { ...report, adapter: { ...report.adapter, id: request.adapter.id } };
      },
    },
    server,
    formats,
    activity,
    runtime,
    bundled: async () => Object.fromEntries(manifests.map((m) => [m.id, { manifest: m, file: `runner/adapters/${m.id}.js`, page: null }])),
    community: { get: async () => undefined, all: async () => ({}) },
    local: { get: async (key) => ({ [key]: kept[key] }), set: async (values) => Object.assign(kept, structuredClone(values)) },
    now: () => clock,
    openTab: async () => {},
    signInTab: async () => ({ id: 101 }),
    front: async () => {},
    banner: async () => {},
    sha256: async (text) => createHash('sha256').update(text).digest('hex'),
    uuid: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`,
  };
  return { sent, runs, kept, exporter: exporter.createExporter(env), tick: (ms) => { clock += ms; } };
}

async function exported(w) {
  await w.exporter.add({ kind: 'bundled', id: MANIFEST.id }, 'https://insurer.example/claims');
  await w.exporter.start({ ilconto: true, files: false });
  await w.exporter.settled();
  return w.exporter.state().results[0];
}

test('claims go to a server that takes them, with the provenance, run source and records\' run, said in the source\'s line', async () => {
  const transactions = [{ date: '2026-11-03', amount: '-10.00', description: 'SYNTHETIC CLINIC', account_id: 'chq-1', currency: 'CAD', status: 'posted', institution_name: 'Example Insurer', canonical_id: 'tx-1' }];
  const w = world({ claims: [claim(1), claim(2)], transactions });
  const result = await exported(w);
  assert.equal(result.status, 'complete', JSON.stringify(result));
  assert.deepEqual(w.sent.map((s) => s[0]), ['batch', 'claims']);
  const [, body] = w.sent[1];
  assert.deepEqual(body.rows.map((r) => r.canonical_id), ['SYN-1', 'SYN-2']);
  assert.deepEqual(body.provenance, { adapter_id: MANIFEST.id, adapter_name: 'Example Benefits', adapter_version: '1.0.0', review: 'reviewed' });
  assert.equal(body.run_source, 'plugin_example_example-benefits');
  assert.equal(body.with_run, 'run-records');
  assert.deepEqual(result.sent.claims, { added: 1, updated: 1, unchanged: 0, resized: 0, invalid: 0 });
  assert.match(en(result.sent_line), /claims: 1 added, 1 updated, 0 unchanged/);
  // A run's rows count its claims.
  assert.ok(exporter.ROWS.includes('claims'));
});

test('more than 5,000 claims go in several requests; those Il Conto refused are said', async () => {
  const w = world({ claims: Array.from({ length: 5003 }, (_, i) => claim(i)) });
  const result = await exported(w);
  assert.deepEqual(w.sent.map((s) => [s[0], s[1].rows.length, 'with_run' in s[1]]), [['claims', 5000, false], ['claims', 3, false]]);
  assert.deepEqual(result.sent.claims, { added: 5001, updated: 2, unchanged: 0, resized: 0, invalid: 4 });
  assert.match(en(result.sent_line), /claims: 5001 added, 2 updated, 0 unchanged, 4 refused/);
});

test("a server that doesn't list import.claims gets nothing of the run, which says to update Il Conto", async () => {
  const w = world({ capabilities: [], transactions: [{ date: '2026-11-03', amount: '-1.00', description: 'x', account_id: 'chq-1', currency: 'CAD', status: 'posted', institution_name: 'Example Insurer', canonical_id: 'tx-1' }] });
  const result = await exported(w);
  assert.deepEqual(w.sent, [], 'nothing sent, not even its records');
  assert.equal(result.status, 'failed');
  assert.equal(result.send_code, 'claims_not_taken');
  assert.equal(en(result.send_error), "Your Il Conto doesn't take benefit claims yet (1 read): update it, then send them again");
  // No claims: nothing asks for the capability.
  const none = world({ claims: [], capabilities: [], transactions: [{ date: '2026-11-03', amount: '-1.00', description: 'x', account_id: 'chq-1', currency: 'CAD', status: 'posted', institution_name: 'Example Insurer', canonical_id: 'tx-1' }] });
  assert.equal((await exported(none)).status, 'complete');
  assert.deepEqual(none.sent.map((s) => s[0]), ['batch']);
});

test("a claims adapter on a bank's domain: each export reads every claim, never from the bank's accounts' last day in Il Conto nor from its last export", async () => {
  // A synthetic bank and a synthetic benefits plan of the same institution (as Canada Life's retirement accounts
  // and its benefits, both canadalife.com): Il Conto has the bank's accounts up to Dec 18, none of the claims.
  const institutions = [{ name: 'Example Bank', domain: 'bank.example' }];
  const bank = { ...MANIFEST, id: 'example.example-bank', name: 'Example Bank', institutions, hosts: ['bank.example'], outputs: ['accounts', 'transactions', 'balances'] };
  const benefits = { ...MANIFEST, id: 'example.example-bank-benefits', name: 'Example Bank benefits', institutions, hosts: ['benefits.bank.example'], outputs: ['claims'] };
  const asked = [];
  let lastDay = '2026-12-18';
  const w = world({ manifests: [bank, benefits], server: { institutions: async (list, countries) => { asked.push([list.map((i) => i.domain), countries]); return [{ domain: 'bank.example', last_day: lastDay }]; } } });
  assert.deepEqual([exporter.readsAccounts(bank), exporter.readsAccounts(benefits), exporter.readsAccounts(MANIFEST)], [true, false, true]);
  // "Add sources": the bank's first export after its accounts' last day; the plan's from the start, and not ticked for the bank's accounts.
  const choices = Object.fromEntries((await w.exporter.choices({ suggest: true })).map((c) => [c.id, [c.why, c.from]]));
  assert.deepEqual(choices, { [bank.id]: ['account', '2026-12-19'], [benefits.id]: [null, null] });
  await w.exporter.add({ kind: 'bundled', id: bank.id }, 'https://bank.example/');
  await w.exporter.add({ kind: 'bundled', id: benefits.id }, 'https://benefits.bank.example/');
  asked.length = 0;
  await w.exporter.start({ ilconto: true, files: false });
  await w.exporter.settled();
  const since = Object.fromEntries(w.runs.map((r) => [r.adapter.id, r.since]));
  assert.deepEqual(since, { [bank.id]: '2026-12-19', [benefits.id]: undefined });
  assert.deepEqual(asked, [[['bank.example'], ['CA']]], "only the bank's run asks about the institution's accounts");
  const plan = w.exporter.state().results.find((r) => r.key === `bundled:${benefits.id}`);
  assert.deepEqual([plan.status, plan.reading.since], ['complete', null]);
  assert.deepEqual(w.sent.filter((s) => s[0] === 'claims').map((s) => s[1].rows.length), [1, 1], 'the plan sent its claim');
  // Its later exports: the bank's from its last export less a week, pulled back by its accounts in Il Conto
  // (a bank run undone there); the plan's from the start again, so a claim decided since, or read better by
  // a new version of its adapter, reaches Il Conto (which updates a claim that changed).
  w.runs.length = 0;
  lastDay = '2026-11-10';
  // What the bank's exports delivered (synthetic): newer than its accounts' last day there now.
  w.kept[exporter.SOURCES].find((s) => s.adapter.id === bank.id).delivered = '2026-12-18';
  w.tick(30 * 86_400_000);
  await w.exporter.start({ ilconto: true, files: false });
  await w.exporter.settled();
  assert.deepEqual(Object.fromEntries(w.runs.map((r) => [r.adapter.id, r.since])), { [bank.id]: '2026-11-03', [benefits.id]: undefined });
  assert.ok(w.kept[exporter.SOURCES].find((s) => s.adapter.id === benefits.id).last.ilconto, 'it reached Il Conto before');
  // Files too, or both: the plan's whole history.
  for (const destinations of [{ files: true }, { ilconto: true, files: true }]) {
    w.runs.length = 0;
    await w.exporter.start(destinations);
    await w.exporter.settled();
    assert.equal(w.runs.find((r) => r.adapter.id === benefits.id).since, undefined);
  }
  // A first day the person chose: from it, every run; "Export everything again": everything, that day aside.
  const planSource = w.kept[exporter.SOURCES].find((s) => s.adapter.id === benefits.id);
  planSource.from = '2026-10-01';
  w.runs.length = 0;
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.equal(w.runs.find((r) => r.adapter.id === benefits.id).since, '2026-10-01');
  assert.equal(w.exporter.state().results.find((r) => r.key === `bundled:${benefits.id}`).reading.since, '2026-10-01');
  await w.exporter.again(`bundled:${benefits.id}`);
  w.runs.length = 0;
  await w.exporter.start({ ilconto: true });
  await w.exporter.settled();
  assert.equal(w.runs.find((r) => r.adapter.id === benefits.id).since, undefined);
  assert.deepEqual([exporter.isClaims(benefits), exporter.isClaims(MANIFEST), exporter.isClaims({ outputs: [] })], [true, false, false]);
});
