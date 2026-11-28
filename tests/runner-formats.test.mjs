// What a run gives, as files and as Il Conto's import API takes it: the
// shared source pages' formats (Il Conto's adapters/source-pages, pinned as
// vendor/ilconto/source-pages.js, ADR-1041; the extension's own
// runner/formats.js moved there, Il Conto's ADR-1038), as the background
// loads them, on Il Conto's example adapters' expected outputs and the
// shared pages' synthetic run.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import fs from 'node:fs';
import path from 'node:path';

import { ROOT } from './helpers/runner.mjs';
import { fixture, pages as formats } from './helpers/source-pages.mjs';

const EXAMPLES = path.join(ROOT, 'tests', 'fixtures', 'ilconto', 'adapters', 'examples');
const example = (name) => ({
  manifest: JSON.parse(fs.readFileSync(path.join(EXAMPLES, name, 'adapter.json'), 'utf8')),
  expected: JSON.parse(fs.readFileSync(path.join(EXAMPLES, name, 'expected.json'), 'utf8')),
});
const AT = '2026-11-24T10:00:00.000Z';

/** A CSV's rows as objects (no quoted line breaks in these). */
function rows(text) {
  const parse = (line) => {
    const out = [];
    let cur = '';
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i];
      if (quoted && c === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (c === '"') quoted = !quoted;
      else if (c === ',' && !quoted) {
        out.push(cur);
        cur = '';
      } else cur += c;
    }
    out.push(cur);
    return out;
  };
  const [head, ...body] = text.split('\n').map(parse);
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

test("Save files writes what the extension wrote for the same run, byte for byte (the shared pages' fixture)", () => {
  const manifest = { id: 'example.example-store', institutions: [{ name: 'Example Store', domain: 'Store.Example' }] };
  const source = formats.runSource(manifest.id, 'ab'.repeat(32));
  const files = formats.files(fixture('files-report.json'), manifest, '2026-11-27T10:00:00.000Z', source);
  assert.deepEqual(JSON.parse(JSON.stringify(files)), fixture('files-expected.json'));
  assert.deepEqual([...formats.bytesOf({ name: 'a', type: 'text/csv', text: 'é' })], [0xc3, 0xa9]);
});

test('a CSV field is quoted only when it must be', () => {
  assert.equal(formats.field(null), '');
  assert.equal(formats.field(undefined), '');
  assert.equal(formats.field('-12.34'), '-12.34');
  assert.equal(formats.field('a, b'), '"a, b"');
  assert.equal(formats.field('say "hi"'), '"say ""hi"""');
  assert.equal(formats.field('two\nlines'), '"two\nlines"');
});

test("Example Bank's run: its transactions as the bank CSV, its statements as they are", () => {
  const { manifest, expected } = example('example-bank');
  const report = { outputs: expected.outputs, files: expected.files.map((f) => ({ ...f, bytes: Buffer.from(`file ${f.id}`).toString('base64') })) };
  const files = formats.files(report, manifest, AT, 'plugin_example_example-bank');
  assert.deepEqual(files.map((f) => f.name), [
    'example-example-bank-2026-11-24-transactions.csv',
    'example-example-bank-2026-11-24-2026-10.pdf',
    'example-example-bank-2026-11-24-2026-09.ofx',
    'example-example-bank-2026-11-24-2026-08.csv',
  ]);
  const csv = files[0];
  assert.equal(csv.type, 'text/csv');
  assert.equal(csv.text.split('\n')[0], formats.BANK_COLUMNS.join(','));
  const read = rows(csv.text);
  assert.equal(read.length, expected.outputs.transactions.length);
  const first = expected.outputs.transactions[0];
  assert.deepEqual({ id: read[0].canonical_id, amount: read[0].amount, source: read[0].source }, { id: first.canonical_id, amount: first.amount, source: 'plugin_example_example-bank' });
  assert.deepEqual(files[1], { name: 'example-example-bank-2026-11-24-2026-10.pdf', type: 'application/pdf', base64: Buffer.from('file file-1').toString('base64') });
});

test("Example Broker's run: activity as the investment CSV, tranches as the grants CSV", () => {
  const { manifest, expected } = example('example-broker');
  const files = formats.files({ outputs: expected.outputs }, manifest, AT, 'plugin_example_example-broker');
  assert.deepEqual(files.map((f) => f.name), [
    'example-example-broker-2026-11-24-transactions.csv',
    'example-example-broker-2026-11-24-investments.csv',
    'example-example-broker-2026-11-24-grants.csv',
  ]);
  const investments = rows(files[1].text);
  const line = expected.outputs.investments[0];
  assert.deepEqual(
    { kind: investments[0].activity_type, symbol: investments[0].symbol, name: investments[0].security_name, memo: investments[0].memo, amount: investments[0].amount },
    { kind: line.investment.kind, symbol: line.investment.security.symbol, name: line.investment.security.name, memo: line.description, amount: line.amount },
  );
  assert.equal(rows(files[0].text)[0].source, 'plugin_example_example-broker');
  // Interest on cash names no security.
  assert.equal(rows(formats.investmentCsv([{ ...line, investment: { kind: 'interest' } }]))[0].symbol, '');
  const grants = rows(files[2].text);
  assert.equal(files[2].text.split('\n')[0], formats.GRANT_COLUMNS.join(','));
  assert.deepEqual(grants[0], Object.fromEntries(formats.GRANT_COLUMNS.map((c) => [c, expected.outputs.grants[0][c] == null ? '' : String(expected.outputs.grants[0][c])])));
});

test("Example Store's run: one ilconto.receipts file, oldest first, named for the store's domain", () => {
  const { manifest, expected } = example('example-store');
  const [file] = formats.files({ outputs: expected.outputs }, manifest, AT);
  assert.equal(file.name, 'example-example-store-2026-11-24-receipts.json');
  assert.equal(file.type, 'application/json');
  const read = JSON.parse(file.text);
  assert.deepEqual({ format: read.format, version: read.version, source: read.source, exported_at: read.exported_at }, { format: 'ilconto.receipts', version: 1, source: 'store.example', exported_at: AT });
  const sorted = [...expected.outputs.receipts].sort((a, b) => `${a.date}${a.time || ''}`.localeCompare(`${b.date}${b.time || ''}`));
  assert.deepEqual(read.receipts.map((r) => r.id), sorted.map((r) => r.id));
  // Same day, no time: by id.
  const same = JSON.parse(formats.receiptsFile([{ id: 'b', date: '2026-01-01' }, { id: 'a', date: '2026-01-01' }], 'x.example', AT));
  assert.deepEqual(same.receipts.map((r) => r.id), ['a', 'b']);
  assert.equal(formats.receiptSource({ institutions: [{ domain: 'Store.Example' }] }), 'store.example');
});

test("a run that read nothing has no files; a file's name keeps to safe characters", () => {
  assert.deepEqual(formats.files({}, { id: 'a.b' }, AT), []);
  assert.equal(formats.safeName('../../etc/pass wd'), '__.._etc_pass_wd');
  assert.equal(formats.safeName('.hidden'), '_hidden');
  assert.equal(formats.safeName(''), 'file');
  assert.equal(formats.stem({ id: 'org.example.bank' }, '2026-01-02'), 'org-example-bank-2026-01-02');
});

test('review batches: one source each, within the limits, each with the provenance', () => {
  const { expected } = example('example-broker');
  const provenance = { adapter_id: 'example.example-broker', adapter_name: 'Example Broker', adapter_version: '1.0.0', review: 'reviewed' };
  const source = 'plugin_example_example-broker';
  const [batch, ...rest] = formats.reviewBatches({ outputs: expected.outputs }, provenance, source);
  assert.deepEqual(rest, []);
  assert.deepEqual(batch.records, formats.sourced([...expected.outputs.transactions, ...expected.outputs.investments], source));
  assert.deepEqual(batch.balances, formats.sourced(expected.outputs.balances, source));
  assert.ok([...batch.records, ...batch.balances].every((r) => r.source === source));
  assert.deepEqual(batch.provenance, provenance);
  assert.deepEqual(formats.reviewBatches({}, provenance, source), []);
  // More records than one batch takes, and more balances.
  const many = Array.from({ length: formats.LIMITS.records + 1 }, (_, i) => ({ canonical_id: `t${i}`, source: 'a.one' }));
  const balances = Array.from({ length: formats.LIMITS.balances + 1 }, (_, i) => ({ account_id: `b${i}` }));
  const split = formats.reviewBatches({ outputs: { transactions: many, balances } }, provenance, source);
  assert.deepEqual(split.map((b) => [b.records.length, b.balances.length]), [[formats.LIMITS.records, formats.LIMITS.balances], [1, 1]]);
  assert.deepEqual(formats.chunks([1, 2, 3], 2), [[1, 2], [3]]);
});

test('receipt files stay under the import API\'s size limit', () => {
  const big = 'x'.repeat(formats.LIMITS.receiptsBytes / 2);
  const files = formats.receiptFiles([{ id: '1', date: '2026-01-01', d: big }, { id: '2', date: '2026-01-02', d: big }, { id: '3', date: '2026-01-03' }], 'store.example', AT);
  assert.deepEqual(files.map((f) => JSON.parse(f).receipts.map((r) => r.id)), [['1'], ['2', '3']]);
  assert.deepEqual(formats.receiptFiles([], 'store.example', AT), []);
});

test("the import source of an adapter's rows, as Il Conto's own runners name it", () => {
  assert.equal(formats.runSource('example.example-bank', 'ff'), 'plugin_example_example-bank');
  const long = `org.example.${'a'.repeat(60)}`;
  const hash = 'ab'.repeat(32);
  assert.equal(formats.runSource(long, hash), `plugin_${hash.slice(0, 32)}`);
  assert.equal(formats.runSource('a'.repeat(43), hash), `plugin_${'a'.repeat(43)}`, 'exactly 50 characters');
  assert.equal(formats.runSource('a'.repeat(44), hash).length, 39);
});

test("an adapter's review state, as Il Conto's provenance names it", () => {
  assert.equal(formats.review('bundled'), 'reviewed');
  // A recipe entry saying it was reviewed is the extension's own data, not a signed catalogue's.
  assert.equal(formats.review('recipe', { review: 'reviewed' }), 'unreviewed');
  assert.equal(formats.review('recipe'), 'unreviewed');
  assert.equal(formats.review('community'), 'local');
});
