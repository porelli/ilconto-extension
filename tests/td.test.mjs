// Il Conto extension: the td tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const plain = (v) => JSON.parse(JSON.stringify(v));
const ymd = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return ymd(d); };
const SAV = { id: 'K1', type: 'PDA', name: 'Savings', currency: 'CAD', balance: 0 };
const txn = (id, date, amt) => ({ transactionId: id, date, depositAmt: amt > 0 ? amt : 0, withdrawalAmt: amt < 0 ? -amt : 0, description: 'x', transactionType: 'TRF' });

function setupTd({ txns = [], horizon = daysAgo(540), docs = {}, failDoc = null } = {}) {
  const calls = { banking: [], doclist: [], detail: [] };
  const { BE, context } = loadBank(['content/common.js', 'content/td.js'], {
    hostname: 'easyweb.td.com', pathname: '/ui/ew/fs',
    responses: (url, opts) => {
      if (url.includes('/transactions') && url.startsWith('/ms/')) {
        const b = JSON.parse(opts.body);
        calls.banking.push(b);
        if (b.startDt < horizon) return { status: 400, body: {} };
        return { status: 200, body: { transactionList: { transactions: txns.filter(t => t.date >= b.startDt && t.date <= b.endDt) } } };
      }
      if (url.includes('/estmt/accountlist')) return { status: 200, body: { estatementAccounts: [{ accountKey: 'K1', accountType: 'PDA', accountDisplayName: 'Savings' }] } };
      if (url.includes('/estmt/documentfilter')) return { status: 200, body: { estatementFilters: { period: Object.keys(docs), documentType: ['ESTMT'] } } };
      if (url.includes('/estmt/documentlist')) {
        const period = new URL('https://x' + url).searchParams.get('period');
        calls.doclist.push(period);
        return { status: 200, body: { documentList: (docs[period] || []).map(n => ({ name: n, documentId: n })) } };
      }
      if (url.includes('/estmt/documentdetail')) {
        const key = new URL('https://x' + url).searchParams.get('documentKey');
        calls.detail.push(key);
        return key === failDoc ? { status: 500, body: {} } : { status: 200, body: { document: { content: 'AAAA' } } };
      }
      return { status: 404, body: {} };
    },
  });
  // background PDF parser: empty statements
  context.chrome.runtime.sendMessage = (msg, cb) => { if (msg.action === 'parse-pdf') cb({ text: '', cells: [] }); else cb(null); };
  const run = async (accounts, ranges) => {
    const logs = [];
    const out = await BE.banks.td.fetchTransactions(accounts, m => logs.push(m), () => {}, ranges);
    return { recs: plain(out.records), status: plain(out.status), logs };
  };
  return { run, calls };
}

test('td: banking windows stop at range.from', async () => {
  const { run, calls } = setupTd({ txns: [txn('t1', daysAgo(10), 5)] });
  await run([SAV], { K1: { from: daysAgo(30), to: null } });
  assert.equal(calls.banking.length, 1);
});

test('td: statements outside the range are not downloaded', async () => {
  const { run, calls } = setupTd({
    txns: [txn('t1', daysAgo(100), 5)],
    horizon: daysAgo(200), // online history ends after 2025-12-01, so statements are needed
    docs: { 2025: ['TD_EPREMIUM_SAVINGS_ACCOUNT_1015-1_Nov_29-Dec_31_2025', 'TD_EPREMIUM_SAVINGS_ACCOUNT_1015-1_Jan_30-Feb_28_2025'], 2022: ['TD_EPREMIUM_SAVINGS_ACCOUNT_1015-1_Aug_18-Aug_31_2022'] },
  });
  await run([SAV], { K1: { from: '2025-12-01', to: null } });
  assert.deepEqual(calls.detail, ['TD_EPREMIUM_SAVINGS_ACCOUNT_1015-1_Nov_29-Dec_31_2025']);
  assert.ok(!calls.doclist.includes('2022'));
});

test('td: no statements when the API covers range.from', async () => {
  const { run, calls } = setupTd({ txns: [txn('t1', daysAgo(300), 5)], docs: { 2024: ['TD_X_1015-1_Nov_29-Dec_31_2024'] } });
  await run([SAV], { K1: { from: daysAgo(30), to: null } });
  assert.equal(calls.doclist.length, 0);
  assert.equal(calls.detail.length, 0);
});

test('td: partial range skips reconciliation', async () => {
  const { run } = setupTd({ txns: [txn('t1', daysAgo(10), 5)] });
  const { recs, logs } = await run([{ ...SAV, balance: 100 }], { K1: { from: daysAgo(30), to: null } });
  assert.equal(recs.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT').length, 0);
  assert.ok(logs.some(l => /balance check skipped \(partial export\)/.test(l)));
});

test('td: sub-failure marks the account partial', async () => {
  const { run } = setupTd({
    txns: [txn('t1', daysAgo(100), 5)],
    docs: { 2024: ['TD_X_1015-1_Oct_31-Nov_29_2024', 'TD_X_1015-1_Nov_29-Dec_31_2024'] },
    failDoc: 'TD_X_1015-1_Nov_29-Dec_31_2024',
  });
  const { status } = await run([SAV], {});
  assert.deepEqual(status, { K1: 'partial' });
});

test('td: full range unchanged', async () => {
  const { run } = setupTd({ txns: [txn('t1', daysAgo(10), 5)] });
  const { recs, status } = await run([{ ...SAV, balance: 8 }], {});
  const adj = recs.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT');
  assert.equal(adj.length, 1);
  assert.equal(adj[0].amount, '3.00');
  assert.deepEqual(status, { K1: 'complete' });
});

test('webbroker: range clamps to 24 months', async () => {
  const bodies = [];
  const { BE } = loadBank(['content/common.js', 'content/td-webbroker.js'], {
    hostname: 'webbroker.td.com',
    responses: (url, opts) => { bodies.push(JSON.parse(opts.body)); return { status: 200, body: { records: [], pagination: { restartToken: '' } } }; },
  });
  const out = await BE.banks.td_webbroker.fetchTransactions([{ id: 'W1', name: 'TFSA', currency: 'CAD' }], () => {}, () => {}, { W1: { from: '2020-01-01', to: '2026-03-31' } });
  const limit = new Date(); limit.setMonth(limit.getMonth() - 24);
  assert.ok(bodies[0].startDate.slice(0, 10) >= ymd(limit));
  assert.equal(bodies[0].endDate.slice(0, 10), '2026-03-31');
  assert.deepEqual(plain(out.status), { W1: 'complete' });
});

test('td: a range older than the online horizon uses statements instead of failing', async () => {
  const { run, calls } = setupTd({
    txns: [], horizon: daysAgo(200),
    docs: { 2024: ['TD_EPREMIUM_SAVINGS_ACCOUNT_1015-1_Oct_31-Nov_29_2024'] },
  });
  const { status } = await run([SAV], { K1: { from: '2024-11-01', to: '2024-11-30' } });
  assert.deepEqual(status, { K1: 'complete' });
  assert.equal(calls.detail.length, 1);
});

test('td: a statement filed under the next year is still read', async () => {
  const { run, calls } = setupTd({
    txns: [], horizon: daysAgo(200),
    docs: { 2025: ['TD_EPREMIUM_SAVINGS_ACCOUNT_1015-1_Dec_30-Jan_31_2025'] },
  });
  await run([SAV], { K1: { from: '2024-12-01', to: '2024-12-31' } });
  assert.equal(calls.detail.length, 1);
});
