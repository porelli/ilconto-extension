// Il Conto extension: the common-range tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const load = () => loadBank(['content/common.js'], { hostname: 'www.ubank.com.au' });
const plain = (v) => JSON.parse(JSON.stringify(v));

test('inRange includes both bounds', () => {
  const { BE } = load();
  const r = { from: '2026-01-01', to: '2026-01-31' };
  assert.equal(BE.inRange('2026-01-01T00:00:00+00:00', r), true);
  assert.equal(BE.inRange('2026-01-31T23:59:59+00:00', r), true);
  assert.equal(BE.inRange('2025-12-31T23:59:59+00:00', r), false);
  assert.equal(BE.inRange('2026-02-01T00:00:00+00:00', r), false);
});

test('inRange ignores the time-zone offset', () => {
  const { BE } = load();
  assert.equal(BE.inRange('2026-01-01T00:00:00+00:00', { from: '2026-01-01', to: null }), true);
  assert.equal(BE.inRange('2026-01-01T23:30:00-05:00', { from: null, to: '2026-01-01' }), true);
});

test('rangeFor defaults to full', () => {
  const { BE } = load();
  assert.deepEqual(plain(BE.rangeFor({}, 'x')), { from: null, to: null });
  assert.deepEqual(plain(BE.rangeFor(undefined, 'x')), { from: null, to: null });
  assert.deepEqual(plain(BE.rangeFor({ x: { from: '2026-01-01', to: null } }, 'x')), { from: '2026-01-01', to: null });
});

test('isFullRange only when both bounds are null', () => {
  const { BE } = load();
  assert.equal(BE.isFullRange({ from: null, to: null }), true);
  assert.equal(BE.isFullRange({ from: '2026-01-01', to: null }), false);
  assert.equal(BE.isFullRange({ from: null, to: '2026-01-01' }), false);
});

test('localToday is the local calendar date', () => {
  const { BE } = load();
  assert.equal(BE.localToday(), new Date().toLocaleDateString('en-CA'));
});

test('filterRange keeps records by account range, honouring _rangeKey', () => {
  const { BE } = load();
  const recs = [
    { account_id: 'a', date: '2026-01-05T00:00:00+00:00' },
    { account_id: 'a', date: '2025-12-01T00:00:00+00:00' },
    { account_id: '1234', _rangeKey: 'card', date: '2025-12-01T00:00:00+00:00' },
  ];
  const out = BE.filterRange(recs, { a: { from: '2026-01-01', to: null }, card: { from: '2025-11-01', to: null } });
  assert.deepEqual(plain(out.map(r => r.date.slice(0, 10))), ['2026-01-05', '2025-12-01']);
});

async function drivePort(listeners, startMessage) {
  const posted = [];
  const port = { name: 'fetch-transactions', onMessage: { addListener(fn) { port._fn = fn; } }, postMessage(m) { posted.push(m); } };
  listeners.connect.forEach(fn => fn(port));
  await port._fn(startMessage);
  return posted;
}

test('port passes ranges and returns status', async () => {
  const { BE, listeners } = load();
  let lastArgs = null;
  BE.registerBank('ubank', { name: 'fake', async fetchTransactions(...args) { lastArgs = args; return { records: [{ id: 1 }], status: { a: 'complete' } }; } });
  const ranges = { a: { from: '2026-01-01', to: null } };
  const posted = await drivePort(listeners, { action: 'start', accountIds: ['a'], accounts: [{ id: 'a' }], ranges });
  assert.deepEqual(plain(lastArgs[lastArgs.length - 1]), ranges);
  const done = posted.find(m => m.type === 'done');
  assert.deepEqual(plain(done.status), { a: 'complete' });
  assert.equal(done.records.length, 1);
});

test('legacy array return still works', async () => {
  const { BE, listeners } = load();
  BE.registerBank('ubank', { name: 'fake', async fetchTransactions() { return [{ id: 1 }, { id: 2 }]; } });
  const posted = await drivePort(listeners, { action: 'start', accountIds: ['a'], accounts: [{ id: 'a' }] });
  const done = posted.find(m => m.type === 'done');
  assert.equal(done.records.length, 2);
  assert.deepEqual(plain(done.status), {});
});

test('download filename uses filenameSuffix', () => {
  const { BE, listeners } = load();
  let name = null;
  BE.downloadCsv = (csv, filename) => { name = filename; };
  let resp = null;
  listeners.message.forEach(fn => fn({ action: 'download-csv', records: [], bankId: 'td', filenameSuffix: '2026-11-14_to_2026-11-21' }, {}, r => { resp = r; }));
  assert.equal(name, 'td_transactions_2026-11-14_to_2026-11-21.csv');
  assert.equal(resp.filename, name);
});
