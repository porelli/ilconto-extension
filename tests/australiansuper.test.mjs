// Il Conto extension: the australiansuper tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/australiansuper.js'];
const API = 'https://apis-v5.australiansuper.com';
const ACCT = '1234567890';
const plain = (v) => JSON.parse(JSON.stringify(v));
const day = (s) => String(s).slice(0, 10);

const tx = (date, cat, title, total, split) => ({
  transaction_category: cat, transaction_title: title, transaction_description: title, transaction_date: date + 'T00:00:00',
  transaction_total_amount: total,
  investments_additional: (split || []).map(([d, a]) => ({ investment_description: d, investment_amount: a, investments: [{ investment_description: d, investment_amount: a }] })),
});
const TXS = [
  tx('2019-12-10', 'TRANSFERS', 'Transfer - Rollover in', 5000, [['Balanced', 5000]]),
  tx('2020-01-15', 'CONTRIBUTIONS', 'Contribution - Employer', 1000, [['Balanced', 800], ['Socially Aware', 200]]),
  tx('2020-01-15', 'GOVERNMENT_TAXES', 'Tax - Contributions', -150, [['Balanced', -120], ['Socially Aware', -30]]),
  tx('2020-01-31', 'FEES', 'Fee - Flat administration fee', -4.5, [['Balanced', -4.5]]),
  tx('2020-01-31', 'FEES', 'Tax benefit - Flat administration fee', 0.68, [['Balanced', 0.68]]),
  tx('2020-02-01', 'INSURANCE', 'Insurance - Premium', 0, []),
  tx('2020-03-01', 'INVESTMENTS', 'Investments - Investment switch', 0, [['Balanced', -100], ['Socially Aware', 100]]),
  tx('2020-06-30', 'INVESTMENTS', 'Investments - Returns', 312.4, [['Balanced', 300], ['Socially Aware', 12.4]]),
  tx('2020-07-15', 'CONTRIBUTIONS', 'Contribution - Personal after-tax', 500, [['Balanced', 500]]),
];

function aus(over = {}) {
  const responses = (url) => {
    const u = new URL(url);
    if (over.expired) return { status: 401, body: { message: 'Unauthorized' } };
    if (u.pathname === '/account/v1/accounts') return { body: { data: { accounts: [{ account_number: ACCT, product_name: 'Accumulation', product_classification: 'Accumulation', account_status: 'ACTIVE', join_date: '2019-12-06' }] } } };
    if (u.pathname === `/exp-transaction/v1/view-transactions/Accumulation/${ACCT}`) {
      const from = u.searchParams.get('from_date'), to = u.searchParams.get('to_date');
      const rows = (over.txs || TXS).filter(t => day(t.transaction_date) >= from && day(t.transaction_date) <= to);
      return { body: { data: { transactions: [...rows].reverse() }, meta: { total_records: rows.length, total_pages: 1 } } };
    }
    return { status: 404, body: {} };
  };
  const env = loadBank(FILES, { hostname: 'portal.australiansuper.com', pathname: '/', responses });
  env.context.chrome.runtime.sendMessage = (msg, cb) => {
    if (msg.action === 'get-aus-auth') return cb(over.noAuth ? null : { headers: { Authorization: 'Bearer T', 'x-api-key': 'K', 'x-correlation-app': 'A' }, at: Date.now() });
    cb(null);
  };
  return { c: env.BE.banks.australiansuper, BE: env.BE, calls: env.calls };
}
const collect = () => { const lines = []; const fn = (m) => lines.push(m); fn.lines = lines; return fn; };

test('detectBank returns australiansuper', () => {
  assert.equal(loadBank(FILES, { hostname: 'portal.australiansuper.com' }).BE.detectBank(), 'australiansuper');
});

test('australiansuper: account and auth headers', async () => {
  const { c, calls } = aus();
  assert.equal(c.csvFormat, 'investment');
  const accts = plain(await c.fetchAccounts(() => {}));
  assert.deepEqual(accts.map(a => [a.id, a.exportKey, a.name]), [[ACCT, ACCT, 'AustralianSuper Accumulation …7890']]);
  const h = calls[0].opts.headers;
  assert.equal(h.Authorization, 'Bearer T');
  assert.equal(h['x-api-key'], 'K');
  assert.ok(h['x-correlation-id']);
  assert.match(calls[0].url, /^https:\/\/apis-v5\.australiansuper\.com\//);
});

test('australiansuper: transactions become cash_ rows, zero rows left out, oldest first', async () => {
  const { c } = aus();
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.equal(status[ACCT], 'complete');
  assert.deepEqual(plain(records.map(r => [day(r.date), r.activity_type, r.amount, r.balance])), [
    ['2019-12-10', 'cash_rollover_in', '5000.00', '5000.00'],
    ['2020-01-15', 'cash_contribution', '1000.00', ''],
    ['2020-01-15', 'cash_tax', '-150.00', '5850.00'],
    ['2020-01-31', 'cash_fee', '-4.50', ''],
    ['2020-01-31', 'cash_fee_rebate', '0.68', '5846.18'],
    ['2020-06-30', 'cash_return', '312.40', '6158.58'],
    ['2020-07-15', 'cash_contribution_personal', '500.00', '6658.58'],
  ]);
  assert.ok(records.every(r => r.registered_type === 'au.super' && r.institution_name === 'AustralianSuper' && r.currency === 'AUD' && r.security_name === ''));
  assert.equal(records.find(r => r.activity_type === 'cash_contribution').memo, 'Balanced 800.00; Socially Aware 200.00');
});

test('australiansuper: ids are stable and unique, repeats counted per day', async () => {
  const txs = [...TXS, tx('2020-01-31', 'FEES', 'Fee - Flat administration fee', -4.5, [['Balanced', -4.5]])];
  const run = async () => { const { c } = aus({ txs }); const a = await c.fetchAccounts(() => {}); return (await c.fetchTransactions(a, () => {}, () => {}, {})).records.map(r => r.canonical_id); };
  const a = await run(), b = await run();
  assert.deepEqual(plain(a), plain(b));
  assert.equal(new Set(a).size, a.length);
  assert.ok(a.some(i => /^as_7890_20200131_Fee-Flat-administration-fee_-450_2$/.test(i)));
});

test('australiansuper: range trims rows but keeps the running balance exact', async () => {
  const { c, calls } = aus();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions(accts, () => {}, () => {}, { [ACCT]: { from: '2020-06-01', to: null } });
  assert.deepEqual(plain(records.map(r => [day(r.date), r.balance])), [['2020-06-30', '6158.58'], ['2020-07-15', '6658.58']]);
  assert.match(calls.find(x => /view-transactions/.test(x.url)).url, /from_date=2000-01-01/);
});

test('australiansuper: unknown categories are kept and mark partial', async () => {
  const txs = [...TXS, tx('2020-08-01', 'BENEFITS', 'Benefit payment', -100, [['Balanced', -100]])];
  const { c } = aus({ txs });
  const accts = await c.fetchAccounts(() => {});
  const lg = collect();
  const { records, status } = await c.fetchTransactions(accts, lg, () => {}, {});
  assert.equal(status[ACCT], 'partial');
  assert.ok(records.some(r => r.activity_type === 'cash_benefits'));
  assert.ok(lg.lines.some(l => /unknown/.test(l)));
});

test('australiansuper: no captured session and expired session are fatal', async () => {
  await assert.rejects(aus({ noAuth: true }).c.fetchAccounts(() => {}), /AustralianSuper: open any page of the member portal/);
  await assert.rejects(aus({ expired: true }).c.fetchAccounts(() => {}), /AustralianSuper: not logged in or session expired/);
});
