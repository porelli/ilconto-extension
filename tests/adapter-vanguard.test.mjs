// SPDX-License-Identifier: AGPL-3.0-or-later
// The Vanguard Australia adapter (adapters/vanguard-au, ADR-1003)
// beyond its synthetic run: the captured sign-in it sends, the cash and fund
// rows' mapping, the checks against Vanguard's balances and holdings, and
// how it ends without a session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { ADAPTERS, json, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'vanguard-au');
const ACCOUNTS = '/personal/vanguardonline/api/accounts';
const TX = '/invest/product/api/account-transactions/9876501';
const CASH = `${TX}/cash-transactions`;
const ORDERS = `${TX}/order-transactions`;
const PORTFOLIO = '/personal/vanguardonline/api/accounts/9876501/portfolio';
const on = (pathname, answer) => (m, url) => (url.pathname === pathname ? answer() : undefined);
const one = { accounts: [{ accountId: 9876501, accountNumber: 'V000012345', offering: 'IDPS', status: 'ACTIVE' }] };
const FUND = { apir: 'VAN0002AU', productName: 'Synthetic Fund' };
const order = (date, kind, quantity, value, n, extra = FUND) => ({ transactionDate: `${date}T00:00:00`, productTransactionType: kind, quantity, value: { value }, transactionNumber: n, ...extra });
const cash = (date, kind, amount, balance, ref) => ({ transactionDate: `${date}T00:00:00`, cashTransactionType: kind, amount, balance, referenceNumber: ref });

/** A run of one account with these cash rows, orders and holdings. */
function account(cashRows, orders, holdings = {}, extra = {}) {
  return runAdapter(DIR, {
    since: undefined,
    ...extra,
    answer: (m, url) => {
      if (url.pathname === ACCOUNTS) return json(one);
      if (url.pathname === CASH) return json(cashRows);
      if (url.pathname === ORDERS) return json(orders);
      if (url.pathname === PORTFOLIO) return json({ holdings });
      return undefined;
    },
  });
}

test('it sends the captured sign-in: x-xsrf-token to /personal, a correlation id to /invest', async () => {
  const seen = {};
  await runAdapter(DIR, { answer: (m, url, body, headers) => { seen[url.pathname] ??= headers; } });
  assert.equal(seen[ACCOUNTS].authorization, 'Bearer vg.SYNTHETIC-okta-access-5e0b13c7a9d2');
  assert.equal(seen[ACCOUNTS]['x-xsrf-token'], 'vg.SYNTHETIC-xsrf-8a2f6d41');
  assert.equal(seen[CASH]['x-xsrf-token'], undefined);
  assert.match(seen[CASH]['x-correlation-id'], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('without a captured sign-in, or one that is not a Bearer token, it asks to sign in', async () => {
  for (const sent of [[], [{ host: 'www.vanguard.com.au', name: 'authorization', value: 'Basic synthetic' }]]) {
    const report = await runAdapter(DIR, { setup: { sent_headers: sent } });
    assert.equal(report.result.outcome, 'signed_out');
    assert.match(report.result.reason, /sent no sign-in/);
    assert.deepEqual(report.requests, []);
  }
  const noXsrf = [];
  await runAdapter(DIR, {
    setup: { sent_headers: [{ host: 'www.vanguard.com.au', name: 'authorization', value: 'Bearer vg.SYNTHETIC-only-bearer-01' }] },
    answer: (m, url, body, headers) => { noXsrf.push(headers['x-xsrf-token']); },
  });
  assert.equal(noXsrf[0], '');
});

test('a refused session or a page instead of JSON ends the run signed out, wherever it comes', async () => {
  for (const answer of [on(ACCOUNTS, () => json({}, 401)), on(CASH, () => json({}, 403)), on(PORTFOLIO, () => text('<html></html>', 200, 'text/html'))]) {
    const report = await runAdapter(DIR, { answer });
    assert.equal(report.result.outcome, 'signed_out');
  }
});

test("an account's failed request fails that account only; a failed account list fails the run", async () => {
  const report = await runAdapter(DIR, { answer: on(ORDERS, () => json({}, 500)) });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '9876501', reason: `${ORDERS} answered 500` }]);
  const failed = await runAdapter(DIR, { answer: on(ACCOUNTS, () => json({}, 500)) });
  assert.equal(failed.result.outcome, 'failed');
});

test('cash rows: interest and fees as activity, deposits as cash, kinds it does not know kept as cash', async () => {
  const report = await account([
    cash('2026-01-01', 'DEPOSIT', 100, 100, 'r1'), cash('2026-01-02', 'CHARGE', -1, 99, 'r2'),
    cash('2026-01-03', 'BONUS', 5, 104, 'r3'), { ...cash('2026-01-04', 'INTEREST', 1, 105, ''), transactionId: 't4', description: 'Interest paid' },
  ], []);
  assert.deepEqual(report.outputs.transactions.map((t) => [t.canonical_id, t.activity_type, t.description]), [
    ['vg_9876501_cash_r1', 'deposit', 'Deposit'], ['vg_9876501_cash_r3', 'bonus', 'Bonus'],
  ]);
  assert.deepEqual(report.outputs.investments.map((t) => [t.canonical_id, t.activity_type, t.investment.kind, t.description]), [
    ['vg_9876501_cash_r2', 'fee', 'fee', 'Charge'], ['vg_9876501_cash_t4', 'interest', 'interest', 'Interest paid'],
  ]);
  assert.deepEqual(report.result.accounts.map((a) => a.reason), ["a cash row of a kind it doesn't know (BONUS), kept as cash"]);
  assert.equal(report.outputs.balances[0].amount, '105.00');
});

test("a day whose closing cash isn't one Vanguard printed is a gap in the history", async () => {
  const report = await account([cash('2026-01-01', 'DEPOSIT', 100, 90, 'r1')], []);
  assert.deepEqual(report.result.accounts.map((a) => a.reason), ["its cash balance differs from Vanguard's on 1 days; some history may be missing"]);
});

test('orders: buys paired with their settlements in date order; one without is paid straight in', async () => {
  const report = await account([
    cash('2026-01-01', 'DEPOSIT', 2000, 2000, 'r1'),
    cash('2026-01-03', 'BUY', -500, 1500, 'r2'),
    cash('2026-03-01', 'BUY', -500, 1000, 'r3'),
    cash('2026-06-01', 'BUY', -700, 300, 'r4'),
  ], [
    order('2026-01-02', 'MANAGED_FUND_TRANSACTION', 100, 500, 'n2'),
    order('2026-02-01', 'MANAGED_FUND_TRANSACTION', 100, 500, 'n1'),
    order('2026-02-28', 'MANAGED_FUND_TRANSACTION', 100, 500, 'n3'),
    order('2026-07-01', 'MANAGED_FUND_TRANSACTION', 140, 700, 'n4'),
  ], { a: { productType: 'MANAGED_FUND', productCode: 'VAN0002AU', quantity: 440, price: { value: { value: 5 } }, marketValue: { value: 2200 } } });
  // n2 settles with r2; r3 is a month after n1 and pairs with n3; n1 and n4 were paid straight in.
  assert.deepEqual(report.outputs.transactions.filter((t) => t.activity_type === 'deposit' && t.canonical_id.endsWith('_cash')).map((t) => t.canonical_id), ['vg_9876501_n1_cash', 'vg_9876501_n4_cash']);
  assert.ok(report.logs.includes('Vanguard Personal Investor 2345: 2 buys paid directly into a fund, added as deposits'));
  assert.equal(report.result.outcome, 'complete');
});

test('orders: reinvested distributions, transfers out, kinds it does not know; zero positions for funds sold out', async () => {
  const other = { ticker: 'VSYN.AU' };
  const report = await account([], [
    order('2026-01-01', 'DRP', 10, 20, 'n1'),
    order('2026-01-02', 'DIFFERENT_OWNER', -10, 20, 'n2'),
    order('2026-01-03', 'SWITCH', 5, 10, 'n3'),
    order('2026-01-04', undefined, 5, 10, 'n4'),
    order('2026-01-05', 'MANAGED_FUND_TRANSACTION', 0, 0, 'n5', other),
  ], { cash: { productType: 'CASH', productCode: 'VAN_CASH', quantity: 1 }, misc: { productCode: 'OTHER' } });
  assert.deepEqual(report.outputs.investments.map((t) => [t.canonical_id, t.investment.kind, t.amount, t.investment.price ?? null]), [
    ['vg_9876501_n1_dist', 'dividend', '20.00', null],
    ['vg_9876501_n1_buy', 'buy', '-20.00', '2.0000'],
    ['vg_9876501_n2', 'transfer_out', '0.00', '2.0000'],
    ['vg_9876501_n5', 'buy', '0.00', null],
  ]);
  assert.deepEqual(report.outputs.investments[3].investment.security, { symbol: 'VSYN', name: 'VSYN' });
  assert.deepEqual(report.result.accounts.map((a) => a.reason), [
    "a fund transaction of a kind it doesn't know (SWITCH), left out; a fund transaction of a kind it doesn't know (none), left out",
  ]);
  assert.deepEqual(report.outputs.balances[0].positions.map((p) => [p.security.symbol, p.quantity]), [['VAN0002AU', '0.0000'], ['VSYN', '0.0000']]);
});

test("units held that don't match the transactions are a gap in the history", async () => {
  const report = await account([], [order('2026-01-01', 'MANAGED_FUND_TRANSACTION', 10, 20, 'n1')], {
    a: { productType: 'MANAGED_FUND', productCode: 'VAN0002AU', productName: 'Held name', quantity: 12 },
  });
  assert.deepEqual(report.result.accounts.map((a) => a.reason), ["the units held in a fund don't match its transactions; some history may be missing"]);
  const [position] = report.outputs.balances[0].positions;
  assert.deepEqual(position, { security: { symbol: 'VAN0002AU', name: 'Synthetic Fund' }, quantity: '12.0000', price: null, value: '0.00' });
});

test('accounts: offerings named, closed ones marked, none at all', async () => {
  const accounts = { accounts: [{ accountId: 1, offering: 'OTHER', accountName: 'Super Saver', status: 'ACTIVE' }, { accountId: 2, offering: 'OTHER', status: 'CLOSED' }] };
  const report = await runAdapter(DIR, { answer: (m, url) => (url.pathname === ACCOUNTS ? json(accounts) : json([])) });
  assert.deepEqual(report.outputs.accounts.map((a) => a.name), ['Vanguard Super Saver', 'Vanguard Account (closed)']);
  const none = await runAdapter(DIR, { answer: on(ACCOUNTS, () => json({})) });
  assert.deepEqual(none.outputs.accounts, []);
  const empty = await runAdapter(DIR, { answer: (m, url) => (url.pathname === ACCOUNTS ? json(one) : json(null)) });
  assert.equal(empty.outputs.balances[0].amount, '0.00');
});

test('its log says how many rows it read and how many it sends, since the run\'s first day', async () => {
  const rows = [cash('2026-01-01', 'DEPOSIT', 100, 100, 'r1'), cash('2026-03-01', 'INTEREST', 1, 101, 'r2')];
  const orders = [order('2026-02-01', 'MANAGED_FUND_TRANSACTION', 10, 50, 'n1')];
  // Everything before its first day is left out: the log says so, not only what it read.
  const later = await account(rows, orders, {}, { since: '2026-11-23' });
  assert.deepEqual(later.outputs.transactions ?? [], []);
  assert.deepEqual(later.outputs.investments ?? [], []);
  assert.ok(later.logs.includes('Vanguard Personal Investor 2345: 2 cash rows and 1 fund transactions read, 0 rows since 2026-11-23'), later.logs.join('\n'));
  const some = await account(rows, orders, {}, { since: '2026-02-01' });
  assert.ok(some.logs.includes('Vanguard Personal Investor 2345: 2 cash rows and 1 fund transactions read, 3 rows since 2026-02-01'), some.logs.join('\n'));
  const all = await account(rows, orders);
  assert.ok(all.logs.includes('Vanguard Personal Investor 2345: 2 cash rows and 1 fund transactions read, 4 rows from its first one'), all.logs.join('\n'));
});
