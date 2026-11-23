// Il Conto extension: the bmo tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const plain = (v) => JSON.parse(JSON.stringify(v));
const ymd = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return ymd(d); };
const ACCT = { id: '0002 3684-257', name: 'Chequing', type: 'Banking', currency: 'CAD', _index: 0 };
const txn = (date, amt, descr = 'x') => ({ txnDate: date, txnAmount: String(amt), descr, code: 'CW' });

function setupBmo({ txns = [], docs = [], failPdf = null, statementLines = [] } = {}) {
  const calls = { details: [], list: 0, pdf: [] };
  const { BE, context } = loadBank(['content/common.js', 'content/bmo.js'], { hostname: 'www1.bmo.com', pathname: '/banking/digital/accounts' });
  const bmo = BE.banks.bmo;
  // DPoP-signed transport replaced by fixtures (signing is verified live)
  bmo.api = async (path, rqName, bodyRq) => {
    if (path.endsWith('getBankAccountDetails')) {
      calls.details.push(bodyRq);
      const rows = txns.filter(t => t.txnDate >= bodyRq.filterFromDate && t.txnDate <= bodyRq.filterToDate);
      return { bankAccountDetails: { moreTxns: 'N' }, bankAccountTransactions: rows };
    }
    if (path.endsWith('getEDocumentsJSONList')) { calls.list++; return { eDocuments: docs }; }
    return { ecryptedData: 'E' };
  };
  bmo.fetchStatementPdf = async (doc) => { calls.pdf.push(doc.date); if (doc.date === failPdf) throw new Error('HTTP 500'); return 'AAAA'; };
  context.chrome.runtime.sendMessage = (msg, cb) => cb(msg.action === 'parse-pdf' ? { text: statementLines.join('\n') } : null);
  const run = async (ranges) => {
    const logs = [];
    const out = await bmo.fetchTransactions([ACCT], m => logs.push(m), () => {}, ranges);
    return { recs: plain(out.records), status: plain(out.status), logs };
  };
  return { run, calls };
}

test('bmo: windows stop at range.from', async () => {
  const { run, calls } = setupBmo({ txns: [txn(daysAgo(10), 5)] });
  await run({ [ACCT.id]: { from: daysAgo(30), to: null } });
  assert.equal(calls.details.length, 1);
});

test('bmo: statements skipped when the API covers range.from', async () => {
  const { run, calls } = setupBmo({ txns: [txn(daysAgo(10), 5)], docs: [{ date: '2023-02-17', dummyParams: 'd', token: 't' }] });
  await run({ [ACCT.id]: { from: daysAgo(30), to: null } });
  assert.equal(calls.list, 0);
  assert.equal(calls.pdf.length, 0);
});

test('bmo: partial range returns only in-range rows and no adjustment rows', async () => {
  const { run } = setupBmo({ txns: [txn(daysAgo(10), 5), txn(daysAgo(60), 7)] });
  const { recs, status } = await run({ [ACCT.id]: { from: daysAgo(30), to: null } });
  assert.equal(recs.length, 1);
  assert.equal(recs.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT').length, 0);
  assert.deepEqual(status, { [ACCT.id]: 'complete' });
});

test('bmo: sub-failure marks the account partial', async () => {
  const { run } = setupBmo({
    txns: [txn(daysAgo(10), 5)],
    docs: [{ date: '2023-02-17', dummyParams: 'a', token: 't' }, { date: '2023-03-17', dummyParams: 'b', token: 't' }],
    failPdf: '2023-02-17',
  });
  const { status } = await run({});
  assert.deepEqual(status, { [ACCT.id]: 'partial' });
});

test('bmo: full range unchanged', async () => {
  const { run, calls } = setupBmo({ txns: [txn(daysAgo(10), 5)], docs: [{ date: '2023-02-17', dummyParams: 'a', token: 't' }] });
  const { status } = await run({});
  assert.equal(calls.details.length, 8);
  assert.equal(calls.list, 1);
  assert.deepEqual(status, { [ACCT.id]: 'complete' });
});

test('bmo: a range older than the API uses statements instead of aborting', async () => {
  const { BE, context } = loadBank(['content/common.js', 'content/bmo.js'], { hostname: 'www1.bmo.com' });
  const bmo = BE.banks.bmo;
  let listed = 0;
  // the API rejects windows older than its ~3-year horizon
  bmo.api = async (path) => {
    if (path.endsWith('getBankAccountDetails')) throw new Error('BMO error: date out of range');
    if (path.endsWith('getEDocumentsJSONList')) { listed++; return { eDocuments: [{ date: '2023-02-17', dummyParams: 'a', token: 't' }] }; }
    return { ecryptedData: 'E' };
  };
  bmo.fetchStatementPdf = async () => 'AAAA';
  context.chrome.runtime.sendMessage = (msg, cb) => cb({ text: '' });
  const out = await bmo.fetchTransactions([ACCT], () => {}, () => {}, { [ACCT.id]: { from: '2023-01-01', to: '2023-02-28' } });
  assert.deepEqual(plain(out.status), { [ACCT.id]: 'complete' });
  assert.equal(listed, 1);
});

test('bmo: a full-history window-0 failure fails that account without aborting the export', async () => {
  const { BE } = loadBank(['content/common.js', 'content/bmo.js'], { hostname: 'www1.bmo.com' });
  const bmo = BE.banks.bmo;
  bmo.api = async () => { throw new Error('BMO account details failed (HTTP 500)'); };
  const out = await bmo.fetchTransactions([ACCT], () => {}, () => {}, {});
  assert.deepEqual(plain(out.status), { [ACCT.id]: 'failed' });
});
