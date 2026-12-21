// SPDX-License-Identifier: AGPL-3.0-or-later
// The AustralianSuper adapter (adapters/australiansuper, ADR-1003)
// beyond its synthetic run: the captured headers it sends, each kind of
// ledger row, and how it ends without a session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { ADAPTERS, json, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'australiansuper');
const ACCOUNTS = '/account/v1/accounts';
const LEDGER = '/exp-transaction/v1/view-transactions/Accumulation/0000123456';
const on = (pathname, answer) => (m, url) => (url.pathname === pathname ? answer() : undefined);
const row = (category, title, amount, date = '2026-10-10') => ({ transaction_date: date, transaction_category: category, transaction_title: title, transaction_total_amount: amount });
const ledger = (rows, meta = {}) => on(LEDGER, () => json({ meta, data: { transactions: rows } }));

test("it sends the app's captured headers to apis-v5, with its own correlation id", async () => {
  let headers;
  await runAdapter(DIR, { answer: (m, url, body, h) => { headers ??= h; } });
  assert.equal(headers.authorization, 'Bearer as.SYNTHETIC-access-3c9e71b2d0f4');
  assert.equal(headers['x-api-key'], 'as.SYNTHETIC-apikey-6f2a');
  assert.equal(headers['x-correlation-app'], 'member-portal');
  assert.match(headers['x-correlation-id'], /^[0-9a-f-]{36}$/);
  const bare = [];
  await runAdapter(DIR, {
    setup: { sent_headers: [{ host: 'apis-v5.australiansuper.com', name: 'authorization', value: 'Bearer as.SYNTHETIC-only-bearer-02' }] },
    answer: (m, url, body, h) => { bare.push(h); },
  });
  assert.equal('x-api-key' in bare[0], false);
});

test('without a captured Bearer token it asks to sign in', async () => {
  for (const sent of [[], [{ host: 'apis-v5.australiansuper.com', name: 'authorization', value: 'Basic x' }]]) {
    const report = await runAdapter(DIR, { setup: { sent_headers: sent } });
    assert.equal(report.result.outcome, 'signed_out');
    assert.deepEqual(report.requests, []);
  }
});

test('a refused session or a page instead of JSON ends the run signed out', async () => {
  for (const answer of [on(ACCOUNTS, () => json({}, 401)), on(LEDGER, () => json({}, 403)), on(LEDGER, () => text('<html></html>', 200, 'text/html'))]) {
    const report = await runAdapter(DIR, { answer });
    assert.equal(report.result.outcome, 'signed_out');
  }
});

test('a failed or paged ledger fails the account; a failed account list, the run', async () => {
  const failed = await runAdapter(DIR, { answer: on(LEDGER, () => json({}, 500)) });
  assert.deepEqual(failed.result.accounts.map((a) => a.reason), [`${LEDGER} answered 500`]);
  const paged = await runAdapter(DIR, { answer: ledger([], { total_pages: 2 }) });
  assert.deepEqual(paged.result.accounts.map((a) => a.reason), ["its transactions come in more than one page, which this adapter doesn't read yet"]);
  const list = await runAdapter(DIR, { answer: on(ACCOUNTS, () => json({}, 500)) });
  assert.equal(list.result.outcome, 'failed');
});

test('each kind of ledger row, and those it does not know kept as cash', async () => {
  const rows = [
    row('CONTRIBUTIONS', 'Salary sacrifice', 1), row('CONTRIBUTIONS', 'Spouse contribution', 2), row('CONTRIBUTIONS', 'Mystery', 3),
    row('INVESTMENTS', 'Switch between options', 4), row('INVESTMENTS', 'Rebalance', 5), row('TRANSFERS', 'Rollover out', -6),
    row('TRANSFERS', 'Moved', 7), row('ADJUSTMENTS', 'Correction', 8), row('LOTTERY', 'Win', 9), row(undefined, undefined, 10),
    row('CONTRIBUTIONS', 'Non-concessional contribution', 11),
  ];
  const report = await runAdapter(DIR, { answer: ledger(rows) });
  assert.deepEqual(report.outputs.transactions.map((t) => t.activity_type), [
    'cash_contribution', 'cash_contribution_personal', 'cash_contributions', 'cash_switch', 'cash_investments',
    'cash_rollover_out', 'cash_transfers', 'cash_adjustment', 'cash_lottery', 'cash_other', 'cash_contribution_personal',
  ].reverse());
  assert.equal(report.outputs.transactions[1].description, 'Transaction');
  assert.equal(report.result.outcome, 'partial');
  assert.equal(report.result.accounts[0].reason, "transactions of a kind it doesn't know, kept as cash: undefined / undefined, LOTTERY / Win, TRANSFERS / Moved, INVESTMENTS / Rebalance, CONTRIBUTIONS / Mystery");
});

test('rows of one day keep their ids apart; no rows, no balance; no accounts at all', async () => {
  const same = await runAdapter(DIR, { answer: ledger([row('FEES', 'Admin fee', -1), row('FEES', 'Admin fee', -1)]) });
  assert.deepEqual(same.outputs.transactions.map((t) => t.canonical_id), ['as_3456_20261010_Admin-fee_-100', 'as_3456_20261010_Admin-fee_-100_2']);
  const none = await runAdapter(DIR, { answer: ledger([]) });
  assert.equal(none.outputs.balances, undefined);
  assert.equal(none.outputs.transactions, undefined);
  const missing = await runAdapter(DIR, { answer: on(LEDGER, () => json({})) });
  assert.equal(missing.result.outcome, 'complete');
  const nobody = await runAdapter(DIR, { answer: on(ACCOUNTS, () => json({})) });
  assert.deepEqual(nobody.outputs.accounts, []);
  const unnamed = await runAdapter(DIR, {
    since: undefined,
    answer: (m, url) => (url.pathname === ACCOUNTS ? json({ data: { accounts: [{ account_number: 77 }] } }) : json({ data: { transactions: [row('FEES', 'Fee', -1)] } })),
  });
  assert.equal(unnamed.outputs.accounts[0].name, 'AustralianSuper Account 77');
  assert.match(unnamed.requests[1].url, /view-transactions\/Accumulation\/77\?from_date=2000-01-01&to_date=2026-11-20$/);
  assert.equal(unnamed.outputs.transactions.length, 1);
});

test("its log says how many it read and how many it sends, since the run's first day", async () => {
  const rows = [row('FEES', 'Admin fee', -1, '2026-09-01'), row('FEES', 'Nothing', 0, '2026-09-15'), row('CONTRIBUTIONS', 'Salary sacrifice', 5, '2026-10-31'), row('FEES', 'Admin fee', -1, '2026-11-10')];
  // The rows before its first day are left out: the log says so, not only what it read.
  const later = await runAdapter(DIR, { since: '2026-10-31', answer: ledger(rows) });
  assert.equal(later.outputs.transactions.length, 2);
  assert.ok(later.logs.includes('AustralianSuper Accumulation 3456: 3 transactions read (1 of zero left out), 2 sent since 2026-10-31'), later.logs.join('\n'));
  const none = await runAdapter(DIR, { since: '2026-12-01', answer: ledger(rows) });
  assert.ok(none.logs.includes('AustralianSuper Accumulation 3456: 3 transactions read (1 of zero left out), 0 sent since 2026-12-01'), none.logs.join('\n'));
  const all = await runAdapter(DIR, { since: undefined, answer: ledger(rows) });
  assert.ok(all.logs.includes('AustralianSuper Accumulation 3456: 3 transactions read (1 of zero left out), 3 sent from its first one'), all.logs.join('\n'));
});
