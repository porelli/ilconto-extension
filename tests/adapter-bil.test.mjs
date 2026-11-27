// SPDX-License-Identifier: AGPL-3.0-or-later
// The BIL adapter (adapters/bil) beyond its synthetic run: what it sends,
// and how it ends when the session or the site isn't as it expects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { ADAPTERS, json, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'bil');
const KEY = 'oidc.user:https://external-sso-prd.bil.com/realms/customer:bilnet';
const ACCOUNTS = '/ms/t24-account-ms/accounts';
const EUR = `${ACCOUNTS}/0f3c2a10-0000-4000-8000-00000000e001/transactions`;
const USD = `${ACCOUNTS}/0f3c2a10-0000-4000-8000-00000000u002/transactions`;
const on = (pathname, answer) => (method, url) => (url.pathname === pathname ? answer(url) : undefined);
const row = (id, extra = {}) => ({ id, date: '2026-11-02', valueDate: '2026-11-02', label: 'Charge', amount: -1, currency: 'EUR', type: 'Charge', structuredInformation: {}, ...extra });

test("every request takes the page's access token as a Bearer token", async () => {
  const seen = [];
  await runAdapter(DIR, { answer: (method, url, body, headers) => { seen.push({ method, path: url.pathname, headers }); } });
  assert.ok(seen.length >= 4);
  for (const s of seen) {
    assert.equal(s.method, 'GET');
    assert.equal(s.headers.authorization, 'Bearer bil.SYNTHETIC-access-3f9a7c1e');
    assert.equal(s.headers.accept, 'application/json');
  }
});

test('without a session in the page, one that is not JSON, or one without a token, it asks to sign in', async () => {
  for (const session of [{}, { [KEY]: 'not json' }, { [KEY]: '{"refresh_token":"x"}' }, { [KEY]: '{"access_token":""}' }]) {
    const report = await runAdapter(DIR, { setup: { session_storage: session } });
    assert.equal(report.result.outcome, 'signed_out');
    assert.equal(report.result.reason, 'the BILnet page holds no session');
    assert.deepEqual(report.requests, []);
  }
});

const RENEW = 'open or reload BILnet so it renews your sign-in, then run it again';

test('a session refused twice ends the run signed out, at the accounts or later; once is tried again', async () => {
  for (const status of [401, 403]) {
    const report = await runAdapter(DIR, { answer: on(ACCOUNTS, () => json({}, status)) });
    assert.equal(report.result.outcome, 'signed_out');
    assert.equal(report.result.reason, `BILnet refused the session: ${RENEW}`);
    assert.equal(report.requests.filter((r) => new URL(r.url).pathname === ACCOUNTS).length, 2);
  }
  const later = await runAdapter(DIR, { answer: on(USD, () => json({}, 401)) });
  assert.equal(later.result.outcome, 'signed_out');
  let first = true;
  const once = await runAdapter(DIR, { answer: on(ACCOUNTS, () => { if (first) { first = false; return json({}, 401); } return undefined; }) });
  assert.equal(once.result.outcome, 'complete');
  assert.equal(once.outputs.accounts.length, 2);
});

test('a token already expired ends the run at once, asking to reload the page', async () => {
  const expired = { [KEY]: JSON.stringify({ access_token: 'bil.SYNTHETIC-access-old', expires_at: 1763500000 }) };
  const report = await runAdapter(DIR, { setup: { session_storage: expired } });
  assert.equal(report.result.outcome, 'signed_out');
  assert.equal(report.result.reason, `your BILnet sign-in has expired: ${RENEW}`);
  assert.deepEqual(report.requests, []);
  const forever = await runAdapter(DIR, { setup: { session_storage: { [KEY]: JSON.stringify({ access_token: 'bil.SYNTHETIC-access-x' }) } } });
  assert.equal(forever.result.outcome, 'complete');
});

test('a sign-in page instead of JSON ends the run signed out', async () => {
  const report = await runAdapter(DIR, { answer: on(EUR, () => text('<!doctype html><title>BILnet</title>', 200, 'text/html')) });
  assert.equal(report.result.outcome, 'signed_out');
  assert.equal(report.result.reason, `BILnet answered with its sign-in page: ${RENEW}`);
});

test("one account's failed history fails that account only", async () => {
  const report = await runAdapter(DIR, { answer: on(EUR, () => text('oops', 500)) });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '0f3c2a10-0000-4000-8000-00000000e001', reason: `${EUR.replace('/ms', '')} answered 500` }]);
  assert.deepEqual([...new Set(report.outputs.transactions.map((t) => t.account_id))], ['0f3c2a10-0000-4000-8000-00000000u002']);
});

test('a repeated page stops the paging and fails that account, keeping what it read', async () => {
  const page = { data: [row('SYN-LOOP')], page: { totalPages: 5 } };
  const report = await runAdapter(DIR, { answer: on(EUR, () => json(page)) });
  assert.equal(report.requests.filter((r) => r.url.includes('00000000e001/transactions')).length, 2);
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '0f3c2a10-0000-4000-8000-00000000e001', reason: "BILnet repeated a page of its history, so the rest of it wasn't read" }]);
  assert.deepEqual(report.outputs.transactions.filter((t) => t.account_id.endsWith('e001')).map((t) => t.canonical_id), ['bil_SYN-LOOP']);
});

test('the paging stops at its limit', async () => {
  let n = 0;
  const report = await runAdapter(DIR, {
    answer: on(EUR, () => { n += 1; return json({ data: [row(`SYN-P${n}`)], page: { totalPages: 1000 } }); }),
  });
  assert.equal(n, 400);
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '0f3c2a10-0000-4000-8000-00000000e001', reason: "its history is longer than 400 pages; the rest wasn't read" }]);
});

test('without a last import it reads every page, with no date filter', async () => {
  const urls = [];
  const report = await runAdapter(DIR, {
    since: undefined,
    answer: (m, url) => {
      urls.push(url.search);
      if (url.pathname === EUR || url.pathname === USD) return json({ data: [row(`SYN-${url.pathname.slice(-20, -13)}`, { date: '2019-03-04' })], page: { totalPages: 1 } });
      return undefined;
    },
  });
  assert.ok(urls.filter((u) => u.includes('page=')).every((u) => !u.includes('fromDate')));
  assert.equal(report.outputs.transactions.length, 2);
  assert.equal(report.outputs.transactions[0].date, '2019-03-04');
});

test('rows: before the last import left out, without an amount left out and said, details in order, the account currency by default', async () => {
  const rows = [
    row('A', { label: 'Payment order', structuredInformation: { Beneficiary: ' SYN PAYEE ', Communication: 'Ref 1' } }),
    row('B', { label: 'CREDIT', structuredInformation: { Remitter: 'SYN PAYER', Communication: '  ' }, currency: undefined, type: undefined }),
    row('C', { label: 'TRANSFER', structuredInformation: { Communication: 'TRANSFER' } }),
    row('D', { label: undefined, structuredInformation: undefined, date: undefined }),
    row('E', { amount: '12.00' }),
    row('F', { date: '2026-09-30' }),
  ];
  const report = await runAdapter(DIR, { answer: on(EUR, () => json({ data: rows, page: { totalPages: 1 } })) });
  const got = Object.fromEntries(report.outputs.transactions.filter((t) => t.account_id.endsWith('e001')).map((t) => [t.canonical_id, t]));
  assert.equal(got.bil_A.description, 'Payment order · SYN PAYEE · Ref 1');
  assert.deepEqual([got.bil_B.description, got.bil_B.currency, got.bil_B.activity_type], ['CREDIT · SYN PAYER', 'EUR', '']);
  assert.equal(got.bil_C.description, 'TRANSFER');
  assert.equal(got.bil_E, undefined);
  assert.equal(got.bil_F, undefined);
  assert.equal(got.bil_D, undefined, 'a row without a date is before any last import');
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '0f3c2a10-0000-4000-8000-00000000e001', reason: 'a transaction without an amount, left out' }]);
  const two = await runAdapter(DIR, { answer: on(EUR, () => json({ data: [row('X', { amount: null }), row('Y', { amount: Number.NaN })], page: { totalPages: 1 } })) });
  assert.match(two.result.accounts[0].reason, /^2 transactions without an amount/);
});

test('accounts: named by their own label, then the bank\'s, then the title; kinds by category; balances without a number left out', async () => {
  const base = { iban: 'LU00 0000 0000 0000 9999', currency: 'EUR', balanceUpdate: null };
  const data = [
    { ...base, resourceId: 'a1', customLabel: 'Mine', label: 'Current account', category: 'SAVING', balance: 1 },
    { ...base, resourceId: 'a2', label: 'Notice', category: 'NOTICE', balance: 'n/a' },
    { ...base, resourceId: 'a3', accountTitle: 'Title', category: 'INVEST' },
    { ...base, resourceId: 'a4', category: 'VOSTRO', iban: undefined },
    { label: 'no id' },
    null,
  ];
  const report = await runAdapter(DIR, { answer: (m, url) => (url.pathname === ACCOUNTS ? json({ data }) : json({ data: [], page: { totalPages: 0 } })) });
  assert.deepEqual(report.outputs.accounts.map((a) => [a.name, a.kind]), [['Mine 9999', 'savings'], ['Notice 9999', 'savings'], ['Title 9999', 'investment'], ['Account', 'other']]);
  assert.deepEqual(report.outputs.balances, [{ institution_name: 'BIL', account_id: 'a1', source: 'bil', date: '2026-11-20', amount: '1.00', currency: 'EUR' }]);
  assert.equal(report.outputs.transactions, undefined);
  const none = await runAdapter(DIR, { answer: on(ACCOUNTS, () => json({})) });
  assert.deepEqual(none.outputs.accounts, []);
  assert.equal(none.outputs.balances, undefined);
});

test('a history page without a list reads as empty', async () => {
  const report = await runAdapter(DIR, { answer: on(EUR, () => json({ page: {} })) });
  assert.equal(report.outputs.transactions.filter((t) => t.account_id.endsWith('e001')).length, 0);
  assert.equal(report.result.outcome, 'complete');
});

test('an answer that is not JSON fails the run', async () => {
  const report = await runAdapter(DIR, { answer: on(ACCOUNTS, () => text('{nope')) });
  assert.equal(report.result.outcome, 'failed');
});
