// Il Conto extension: the tangerine-ctfs tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const plain = (v) => JSON.parse(JSON.stringify(v));

// -- Tangerine --
function setupTangerine(txns) {
  const urls = [];
  const { BE } = loadBank(['content/common.js', 'content/tangerine.js'], {
    hostname: 'www.tangerine.ca',
    responses: (url) => {
      urls.push(url);
      const q = new URL(url).searchParams;
      const from = q.get('periodFrom').slice(0, 10), to = q.get('periodTo').slice(0, 10);
      const rows = txns.filter(t => t.posted_date.slice(0, 10) >= from && t.posted_date.slice(0, 10) <= to);
      return { status: 200, body: { meta: { totalCount: rows.length }, transactions: rows } };
    },
  });
  BE.banks.tangerine.apiHeaders = () => ({});
  return { tg: BE.banks.tangerine, urls };
}
const tt = (id, date, amount) => ({ id, posted_date: date + 'T00:00:00', transaction_date: date + 'T00:00:00', amount, description: 'x', status: 'POSTED' });

test('tangerine: range sets periodFrom and periodTo', async () => {
  const { tg, urls } = setupTangerine([]);
  await tg.fetchTransactions([{ id: 'T1', name: 'Chq' }], () => {}, () => {}, { T1: { from: '2026-01-01', to: '2026-03-31' } });
  assert.match(urls[0], /periodFrom=2026-01-01T00:00:00\.000&periodTo=2026-03-31T23:59:59\.999/);
});

test('tangerine: rows outside the range are dropped and status reported', async () => {
  const { tg } = setupTangerine([tt('in', '2026-02-01', 5)]);
  const out = await tg.fetchTransactions([{ id: 'T1', name: 'Chq' }], () => {}, () => {}, { T1: { from: '2026-01-01', to: '2026-03-31' } });
  assert.equal(out.records.length, 1);
  assert.deepEqual(plain(out.status), { T1: 'complete' });
});

// -- CTFS --
function setupCtfs({ billingDates = [], stmtDates = [], failCategory = null } = {}) {
  const calls = { statemented: [], pdf: [] };
  const { BE } = loadBank(['content/common.js', 'content/ctfs.js'], { hostname: 'www.ctfs.com' });
  const ctfs = BE.banks.ctfs;
  ctfs.postApi = async (path, body) => {
    if (path.endsWith('retrieveProfile')) return { registeredCards: [{ transientReference: 'TR-xyz', maskedCardNbr: '5555********1234' }] };
    if (path.endsWith('retrieveAccount')) return {};
    if (path.endsWith('retrieveBillingDates')) return { dates: billingDates };
    if (path.endsWith('retrieveTransactions')) {
      if (body.category === failCategory) throw new Error('HTTP 500');
      if (body.category === 'STATEMENTED') calls.statemented.push(body.billingDate || body.statementDate || body.date);
      return { transactions: [] };
    }
    return {};
  };
  ctfs.fetchStatementDates = async () => stmtDates;
  ctfs.fetchAndParseStatement = async (id, d) => { calls.pdf.push(d); return []; };
  return { ctfs, calls };
}
const CARD = { id: 'TR-xyz', name: 'Mastercard (****1234)', _maskedCardNbr: '5555********1234' };

test('ctfs: only overlapping billing periods are fetched', async () => {
  const { ctfs, calls } = setupCtfs({ billingDates: ['2026-11-06', '2026-10-06', '2025-01-06'], stmtDates: ['2026-11-06', '2025-01-06'] });
  await ctfs.fetchTransactions([CARD], () => {}, () => {}, { 'TR-xyz': { from: '2026-10-01', to: null } });
  assert.equal(calls.statemented.length, 2);
  assert.deepEqual(plain(calls.pdf), ['2026-11-06']);
});

test('ctfs: exportKey is the card last 4', async () => {
  const { ctfs } = setupCtfs();
  const accts = await ctfs.fetchAccounts(() => {});
  assert.equal(accts[0].exportKey, '1234');
});

test('ctfs: sub-failure marks the account partial', async () => {
  const { ctfs } = setupCtfs({ failCategory: 'AUTHORIZED' });
  const out = await ctfs.fetchTransactions([CARD], () => {}, () => {}, {});
  assert.deepEqual(plain(out.status), { 'TR-xyz': 'partial' });
});

test('tangerine: full history ends on the UTC date, as before', async () => {
  const { tg, urls } = setupTangerine([]);
  await tg.fetchTransactions([{ id: 'T1', name: 'Chq' }], () => {}, () => {}, {});
  assert.match(urls[0], new RegExp(`periodFrom=2018-01-01T00:00:00\\.000&periodTo=${new Date().toISOString().slice(0, 10)}T23:59:59\\.999`));
});
