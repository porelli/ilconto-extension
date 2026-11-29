// SPDX-License-Identifier: AGPL-3.0-or-later
// The ubank adapter (adapters/ubank, ADR-1003) beyond its synthetic
// run: what it sends, and how it ends when the session or the site isn't
// as it expects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { ADAPTERS, json, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'ubank');
const ACCOUNTS = '/app/v1/accounts';
const SPEND = '/api/transactions/accounts/ub-spend-0001/transactions';
const on = (pathname, answer) => (method, url) => (url.pathname === pathname ? answer(url) : undefined);

test('the app API takes the key as x-xsrf-token, the transactions API as a Bearer token', async () => {
  const seen = [];
  await runAdapter(DIR, { answer: (method, url, body, headers) => { seen.push({ path: url.pathname, headers }); } });
  const app = seen.find((s) => s.path === ACCOUNTS).headers;
  assert.equal(app['x-xsrf-token'], 'ub.SYNTHETIC-session-7d41c2a9e05b');
  assert.equal(app.authorization, undefined);
  assert.equal(app['x-api-version'], '37');
  assert.equal(app['x-device-id'], 'synthetic-device-01');
  assert.match(app['x-request-id'], /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const api = seen.find((s) => s.path === SPEND).headers;
  assert.equal(api.authorization, 'Bearer ub.SYNTHETIC-session-7d41c2a9e05b');
  assert.equal(api['x-xsrf-token'], undefined);
});

test('without a session in the page, or one that is not JSON, it asks to sign in', async () => {
  for (const session of [{}, { 'ib-session-store': 'not json' }, { 'ib-session-store': '{"other":1}' }]) {
    const report = await runAdapter(DIR, { setup: { session_storage: session } });
    assert.equal(report.result.outcome, 'signed_out');
    assert.equal(report.result.reason, 'the ubank page holds no session');
    assert.deepEqual(report.requests, []);
  }
});

test('missing device ids are sent empty', async () => {
  let headers;
  await runAdapter(DIR, { setup: { local_storage: {} }, answer: (m, url, b, h) => { if (url.pathname === ACCOUNTS) headers = h; } });
  assert.equal(headers['x-device-id'], '');
  assert.equal(headers['x-hardware-id'], '');
});

test('a refused session or a sign-in page ends the run signed out', async () => {
  for (const answer of [json({}, 401), json({}, 403), text('<!doctype html><title>Log on</title>', 200, 'text/html')]) {
    const report = await runAdapter(DIR, { answer: on(ACCOUNTS, () => answer) });
    assert.equal(report.result.outcome, 'signed_out');
  }
  const later = await runAdapter(DIR, { answer: on(SPEND, () => json({}, 401)) });
  assert.equal(later.result.outcome, 'signed_out');
  assert.equal(later.result.reason, 'ubank refused the session');
});

test('an API version ubank no longer takes is a changed site', async () => {
  const report = await runAdapter(DIR, { answer: on(ACCOUNTS, () => text('Unsupported x-api-version', 426)) });
  assert.equal(report.result.outcome, 'site_changed');
  assert.match(report.result.reason, /API version 37/);
});

test("one account's failed history fails that account only", async () => {
  const report = await runAdapter(DIR, { answer: on(SPEND, () => text('oops', 500)) });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: 'ub-spend-0001', reason: `${SPEND} answered 500` }]);
  assert.deepEqual(report.outputs.transactions.map((t) => t.account_id), ['ub-save-0002']);
});

test('a repeated page token stops the paging and fails that account, keeping what it read', async () => {
  const row = { id: 'r-loop', posted: '2026-11-01T00:00:00+11:00', value: { amount: '-1' } };
  const page = { transactions: [row], nextPageId: 'SYNTHETIC-LOOP', nextPageRunningBalance: 1 };
  const report = await runAdapter(DIR, { answer: on(SPEND, () => json(page)) });
  assert.equal(report.requests.filter((r) => r.url.includes('/ub-spend-0001/')).length, 2);
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: 'ub-spend-0001', reason: "ubank repeated a page of its history, so the rest of it wasn't read" }]);
  assert.deepEqual(report.outputs.transactions.filter((t) => t.account_id === 'ub-spend-0001').map((t) => t.canonical_id), ['ubank_r-loop']);
});

test('the paging stops at its limit', async () => {
  let n = 0;
  const report = await runAdapter(DIR, {
    answer: on(SPEND, () => {
      n += 1;
      return json({ transactions: [], nextPageId: `SYNTHETIC-P${n}` });
    }),
  });
  assert.equal(n, 200);
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: 'ub-spend-0001', reason: "its history is longer than 200 pages; the rest wasn't read" }]);
});

test('without a last import it reads from 2008; an unnamed account is named by its type', async () => {
  const accounts = { linkedBanks: [{ type: 'internal', accounts: [{ id: 'ub-x', type: 'MYSTERY' }] }, { type: 'internal' }] };
  const urls = [];
  const report = await runAdapter(DIR, {
    since: undefined,
    answer: (m, url) => {
      urls.push(url.href);
      if (url.pathname === ACCOUNTS) return json(accounts);
      return json({});
    },
  });
  assert.deepEqual(report.outputs.accounts.map((a) => [a.name, a.kind, a.currency]), [['MYSTERY', 'other', 'AUD']]);
  assert.match(urls[1], /fromDate=2008-01-01&toDate=2026-11-21/);
  assert.equal(report.outputs.balances, undefined);
  assert.equal(report.outputs.transactions, undefined);
  const nameless = await runAdapter(DIR, { answer: on(ACCOUNTS, () => json({ linkedBanks: [{ type: 'internal', accounts: [{ id: 'ub-y' }] }] })) });
  assert.equal(nameless.outputs.accounts[0].name, 'Account');
  const none = await runAdapter(DIR, { answer: on(ACCOUNTS, () => json({})) });
  assert.deepEqual(none.outputs.accounts, []);
});

test('rows: pending without a completion, the short description first, the account currency by default', async () => {
  const row = { id: 'r1', posted: '2026-11-01T00:00:00+11:00', value: { amount: '-1' } };
  const report = await runAdapter(DIR, {
    answer: on(SPEND, () => json({ transactions: [row, { ...row, id: 'r2', description: 'Mid', shortDescription: 'Short' }, { ...row, id: 'r3', shortDescription: 'Short', value: { amount: null } }, { ...row, id: 'r4', posted: undefined }] })),
  });
  const [r1, r2] = report.outputs.transactions;
  assert.deepEqual([r1.status, r1.description, r1.currency, r1.activity_type, r1.sub_type], ['pending', '', 'AUD', '', null]);
  assert.equal(r2.description, 'Short');
  assert.equal(report.outputs.transactions.filter((t) => t.account_id === 'ub-spend-0001').length, 2);
  // The row without an amount is left out, and the account says so.
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: 'ub-spend-0001', reason: 'a transaction without an amount, left out' }]);
});

test('a long description alone is cleaned: line breaks, literal \\n, empty fields and padding', async () => {
  const row = { id: 'r1', posted: '2026-11-01T00:00:00+11:00', value: { amount: '-1' }, completed: true };
  const report = await runAdapter(DIR, {
    answer: on(SPEND, () => json({ transactions: [
      { ...row, longDescription: 'SYNTHETIC CAFE\\n12345678|||SAV' },
      { ...row, id: 'r2', longDescription: 'Synthetic   Books\nSYDNEY      AU' },
    ] })),
  });
  assert.deepEqual(report.outputs.transactions.filter((t) => t.account_id === 'ub-spend-0001').map((t) => t.description), ['SYNTHETIC CAFE 12345678 SAV', 'Synthetic Books SYDNEY AU']);
});

test('an answer that is not JSON fails the run', async () => {
  const report = await runAdapter(DIR, { answer: on(ACCOUNTS, () => text('{nope')) });
  assert.equal(report.result.outcome, 'failed');
});
