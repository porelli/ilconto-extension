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
const I18n = globalThis.IlContoI18n;
const en = (v) => (v === null || v === undefined ? v : I18n.word('en', v));

const MANIFEST = {
  manifest_version: 1, id: 'example.example-benefits', name: 'Example Benefits', version: '1.0.0', license: 'AGPL-3.0-or-later',
  maintainer: { name: 'x' }, institutions: [{ name: 'Example Insurer', domain: 'insurer.example' }], countries: ['CA'],
  hosts: ['insurer.example'], outputs: ['claims', 'transactions'],
};
const claim = (i) => ({ canonical_id: `SYN-${i}`, institution_name: 'Example Insurer', account_id: 'plan-1', benefit_code: 'DENTAL', relation: 'self', service_date: '2026-11-03', status: 'in_progress', currency: 'CAD', submitted: '10.00', lines: [] });

/** The exporter over fakes: the run reads `claims` (and `transactions`); Il Conto lists `capabilities`. */
function world({ claims = [claim(1)], transactions = [], capabilities = ['import.claims'] } = {}) {
  const kept = {};
  const sent = [];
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
  };
  const report = {
    adapter: { kind: 'bundled', id: MANIFEST.id, version: '1.0.0' },
    result: { outcome: 'complete', accounts: [], refusals: [], counts: {} },
    outputs: { claims, ...(transactions.length > 0 ? { transactions } : {}) },
    files: [], progress: [], logs: [], notice: null, network: null,
  };
  const env = {
    runner: { current: null, start: async (request, onProgress) => { onProgress({ step: 'reading' }); return report; } },
    server,
    formats,
    activity: null,
    runtime,
    bundled: async () => ({ [MANIFEST.id]: { manifest: MANIFEST, file: `runner/adapters/${MANIFEST.id}.js`, page: null } }),
    community: { get: async () => undefined, all: async () => ({}) },
    local: { get: async (key) => ({ [key]: kept[key] }), set: async (values) => Object.assign(kept, structuredClone(values)) },
    now: () => Date.parse('2026-11-24T10:00:00Z'),
    openTab: async () => {},
    signInTab: async () => ({ id: 101 }),
    front: async () => {},
    banner: async () => {},
    sha256: async (text) => createHash('sha256').update(text).digest('hex'),
    uuid: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`,
  };
  return { sent, exporter: exporter.createExporter(env) };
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
