// SPDX-License-Identifier: AGPL-3.0-or-later
// The Selfwealth adapter (adapters/selfwealth) beyond its synthetic run:
// what it sends, how cash account rows become records, and how it ends
// when the session or the site isn't as it expects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ADAPTERS, json, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'selfwealth');
const PORTFOLIOS = '/api/portfolio/getalluserportfolios';
const CASH = '/api/cash/searchtradingtransactions';
const ORDERS = '/api/orders/search';
const page = (f) => JSON.parse(fs.readFileSync(path.join(DIR, 'pages', f), 'utf8'));
const on = (pathname, answer) => (method, url) => (url.pathname === pathname ? answer(url) : undefined);
const row = (comment, credit, debit, when = '2021-03-04 10:00:00', running = 1) => ({ TransactionDate: when, CreditAmount: credit, DebitAmount: debit, Comment: comment, RunningBalanceAmount: running });

test('it sends the app header, the page cookies only, and reads the cash account page by page', async () => {
  const seen = [];
  await runAdapter(DIR, { answer: (method, url, body, headers) => { seen.push({ method, path: url.pathname, page: url.searchParams.get('pageNumber'), headers }); } });
  assert.ok(seen.every((s) => s.method === 'GET' && s.headers['x-requested-with'] === 'XMLHttpRequest' && s.headers.authorization === undefined));
  assert.deepEqual(seen.filter((s) => s.path === CASH).map((s) => s.page), ['1', '2']);
  assert.equal(seen.filter((s) => s.path === ORDERS).length, 1);
});

test('without a user id in the page, or one that is no id, it asks to sign in; a bare id is taken', async () => {
  for (const local of [{}, { luid: 'not json' }, { luid: '42' }, { luid: '""' }]) {
    const report = await runAdapter(DIR, { setup: { local_storage: local } });
    assert.equal(report.result.outcome, 'signed_out');
    assert.equal(report.result.reason, 'the Selfwealth page holds no session');
    assert.deepEqual(report.requests, []);
  }
  const ids = [];
  await runAdapter(DIR, { setup: { local_storage: { luid: '00000000-0000-4000-8000-0000000000a1' } }, answer: (m, url) => { if (url.pathname === PORTFOLIOS) ids.push(url.searchParams.get('UserId')); return url.pathname === PORTFOLIOS ? json([]) : undefined; } });
  assert.deepEqual(ids, ['00000000-0000-4000-8000-0000000000a1']);
});

test('a refused session or the sign-in page ends the run signed out', async () => {
  for (const answer of [json({}, 401), json({}, 403), text('<!doctype html><title>Log in</title>', 200, 'text/html')]) {
    const report = await runAdapter(DIR, { answer: on(PORTFOLIOS, () => answer) });
    assert.equal(report.result.outcome, 'signed_out');
  }
  const later = await runAdapter(DIR, { answer: on(CASH, () => json({}, 403)) });
  assert.equal(later.result.outcome, 'signed_out');
  assert.equal(later.result.reason, 'Selfwealth refused the session');
});

test("one portfolio's failed cash account fails that portfolio only", async () => {
  const report = await runAdapter(DIR, { answer: on(CASH, () => text('oops', 500)) });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '00000000-0000-4000-8000-00000000b0b0', reason: 'cash/searchtradingtransactions answered 500' }]);
});

test('the paging stops at its limit', async () => {
  let n = 0;
  const report = await runAdapter(DIR, { answer: on(CASH, () => { n += 1; return json({ Data: [], MoreRequired: true }); }) });
  assert.equal(n, 200);
  assert.equal(report.result.accounts[0].reason, "its cash account is longer than 200 pages; the rest wasn't read");
});

test('rows: buys and sells with their brokerage, dividends, interest, fees, money in and out', async () => {
  const rows = [
    row('Order 3: Sell 1,000 SYN @ $2.10', 2090.5, null, '2021-06-01 10:00:00'),
    row('Order 2: Buy 10 ABC @ $1.00', null, 9.0, '2021-05-01 10:00:00'),
    row('SYN DIVIDEND', 15, null), row('Interest paid', 0.4, null), row('Monthly fee', null, 1), row('Dividend reversal', null, 2),
    row('BPAY deposit', 100, null), row('Withdrawal to bank', null, 50),
  ];
  const report = await runAdapter(DIR, { answer: (m, url) => (url.pathname === CASH ? json({ Data: rows, MoreRequired: false }) : url.pathname === ORDERS ? json({ Data: [{ ProductCode: 'syn', ProductName: 'SYNTHETIC MINING LIMITED' }, { ProductCode: 'ABC' }], MoreRequired: false }) : undefined) });
  const inv = report.outputs.investments.map((i) => [i.activity_type, i.amount, i.investment.security?.symbol ?? null, i.investment.security?.name ?? null, i.investment.fee ?? null]);
  assert.deepEqual(inv, [
    ['sell', '2090.50', 'SYN', 'SYNTHETIC MINING LIMITED', '9.50'],
    ['buy', '-9.00', 'ABC', 'ABC', '0.00'],
    ['dividend', '15.00', null, null, null],
    ['interest', '0.40', null, null, null],
    ['fee', '-1.00', null, null, null],
  ]);
  assert.deepEqual(report.outputs.transactions.map((t) => [t.activity_type, t.amount, t.description]), [
    ['cash_withdrawal', '-2.00', 'Dividend reversal'], ['cash_deposit', '100.00', 'BPAY deposit'], ['cash_withdrawal', '-50.00', 'Withdrawal to bank'],
  ]);
  // A buy for less than its units at their price is said, its brokerage zero.
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts[0].reason, "a trade's amount is less than its units at their price (order 2)");
});

test('a last import keeps only the rows since; no trades, no orders read', async () => {
  const seen = [];
  const report = await runAdapter(DIR, { since: '2021-01-01', answer: (m, url) => { seen.push(url.pathname); return url.pathname === CASH ? json({ Data: [row('BPAY deposit', 1, null, '2020-12-31 23:00:00'), row('BPAY deposit', 2, null, '2021-01-01 00:00:01')], MoreRequired: false }) : undefined; } });
  assert.deepEqual(report.outputs.transactions.map((t) => t.amount), ['2.00']);
  assert.ok(!seen.includes(ORDERS));
});

test('portfolios: holdings held (cash only, said), no markets, no currency, names, an empty answer', async () => {
  const base = page('portfolios.json')[0];
  const portfolios = [
    { ...base, PortfolioMarketBalances: [{ ...base.PortfolioMarketBalances[0], HoldingsValue: 10 }] },
    { ...base, PortfolioId: 'p2', Nickname: '', Name: '', SubId: 2, PortfolioMarketBalances: undefined },
    { ...base, PortfolioId: 'p3', Nickname: null, Name: null, SubId: null, PortfolioMarketBalances: [{ ProductMarketGroupId: 2, CurrencyDisplayText: 'US$' }] },
    { Name: 'no id' },
    null,
  ];
  const groups = [];
  const report = await runAdapter(DIR, { answer: (m, url) => { if (url.pathname === PORTFOLIOS) return json(portfolios); if (url.pathname === CASH) { groups.push(`${url.searchParams.get('portfolioId')}:${url.searchParams.get('productMarketGroupId')}`); return text('', 200, 'application/json'); } return undefined; } });
  assert.deepEqual(report.outputs.accounts.map((a) => [a.name, a.currency]), [['Selfwealth Shares', 'AUD'], ['Selfwealth 2', 'AUD'], ['Selfwealth', 'AUD']]);
  assert.deepEqual(groups, ['00000000-0000-4000-8000-00000000b0b0:1', 'p2:1', 'p3:2']);
  assert.equal('positions' in report.outputs.balances[0], false, 'holdings held: cash only');
  assert.deepEqual(report.outputs.balances[1].positions, []);
  assert.equal(report.outputs.balances[1].amount, '0.00');
  assert.ok(report.logs.some((l) => /holdings aren't read yet/.test(typeof l === 'string' ? l : l.message)));
  const none = await runAdapter(DIR, { answer: on(PORTFOLIOS, () => text('', 200, 'application/json')) });
  assert.deepEqual(none.outputs.accounts, []);
});

test('an answer that is not JSON fails the run', async () => {
  const report = await runAdapter(DIR, { answer: on(PORTFOLIOS, () => text('{nope')) });
  assert.equal(report.result.outcome, 'failed');
});

test('a full run sends where the cash account starts; a partial or later one, and an empty one, none', async () => {
  const rows = [row('BPAY deposit', 50, null, '2021-02-01 10:00:00', 250), row('BPAY deposit', 100, null, '2021-01-01 09:00:00', 200)];
  const full = await runAdapter(DIR, { since: undefined, answer: on(CASH, () => json({ Data: rows, MoreRequired: false })) });
  const opening = full.outputs.balances.filter((b) => b.opening);
  assert.deepEqual(opening.map((b) => [b.date, b.amount, b.currency]), [['2020-12-31', '100.00', 'AUD']]);
  const later = await runAdapter(DIR, { since: '2021-01-01', answer: on(CASH, () => json({ Data: rows, MoreRequired: false })) });
  assert.ok(!later.outputs.balances.some((b) => b.opening));
  const empty = await runAdapter(DIR, { since: undefined, answer: on(CASH, () => json({ Data: [], MoreRequired: false })) });
  assert.ok(!empty.outputs.balances.some((b) => b.opening));
  const cut = await runAdapter(DIR, { since: undefined, answer: on(CASH, () => json({ Data: rows, MoreRequired: true })) });
  assert.ok(!(cut.outputs.balances ?? []).some((b) => b.opening));
});
