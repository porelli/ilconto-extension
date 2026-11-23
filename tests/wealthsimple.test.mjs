// Il Conto extension: the wealthsimple tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/wealthsimple.js'];
const plain = (v) => JSON.parse(JSON.stringify(v));
const AUTH = { accessToken: 'T', identityId: 'identity-1' };
const CHQ = 'ca-cash-msb-AAA';
const act = (id, occurredAt, amount, extra = {}) => ({ canonicalId: id, accountId: CHQ, occurredAt, amount: String(amount), amountSign: amount < 0 ? 'negative' : 'positive', type: amount < 0 ? 'WITHDRAWAL' : 'DEPOSIT', subType: 'E_TRANSFER', status: 'completed', unifiedStatus: 'COMPLETED', ...extra });

function setup({ feed = [], spend = [], spendError = false, balance = 0 } = {}) {
  const ops = [];
  const { BE } = loadBank(FILES, {
    hostname: 'my.wealthsimple.com',
    responses: (url, opts) => {
      const b = JSON.parse(opts.body);
      ops.push(b);
      if (b.operationName === 'FetchActivityFeedItems') return { status: 200, body: { data: { activityFeedItems: { edges: feed.map(node => ({ node })), pageInfo: { hasNextPage: false, endCursor: null } } } } };
      if (b.operationName === 'SpendTransactions') return spendError ? { status: 200, body: { errors: [{ message: 'Forbidden' }] } } : { status: 200, body: { data: { spendTransactions: { nodes: spend, pageInfo: { hasNextPage: false } } } } };
      if (b.operationName === 'FetchCashBalance') return { status: 200, body: { data: { account: { id: CHQ, financials: { currentCombined: { netLiquidationValue: { amount: String(balance), currency: 'CAD' } } } } } } };
      return { status: 404, body: {} };
    },
  });
  const run = async (ranges) => {
    const logs = [];
    const out = await BE.banks.wealthsimple.fetchTransactions(AUTH, [CHQ], m => logs.push(m), () => {}, ranges);
    return { recs: plain(out.records), status: plain(out.status), logs };
  };
  return { run, ops };
}

test('wealthsimple: range sets startDate and endDate', async () => {
  const { run, ops } = setup();
  await run({ [CHQ]: { from: '2026-01-01', to: '2026-03-31' } });
  const feed = ops.find(o => o.operationName === 'FetchActivityFeedItems');
  assert.equal(feed.variables.condition.startDate, '2026-01-01T00:00:00.000Z');
  assert.equal(feed.variables.condition.endDate, '2026-04-01T23:59:59.999Z');
});

test('wealthsimple: full range sends no startDate', async () => {
  const { run, ops } = setup();
  await run({});
  const feed = ops.find(o => o.operationName === 'FetchActivityFeedItems');
  assert.equal(feed.variables.condition.startDate, undefined);
});

test('wealthsimple: rows outside the range are dropped', async () => {
  const { run } = setup({
    feed: [act('in', '2026-02-01T10:00:00.000000+00:00', 5), act('old', '2025-12-31T10:00:00.000000+00:00', 7)],
    spend: [{ id: 's1', postedAt: '2025-11-01T00:00:00.000000Z', merchantName: 'M', hasReward: true, rewardAmount: 50, rewardPayoutCustodianAccountType: 'ca_cash_msb' }],
  });
  const { recs } = await run({ [CHQ]: { from: '2026-01-01', to: null } });
  assert.deepEqual(recs.map(r => r.canonical_id), ['in']);
});

test('wealthsimple: partial range skips reconciliation', async () => {
  const { run } = setup({ feed: [act('in', '2026-02-01T10:00:00.000000+00:00', 5)], balance: 100 });
  const { recs, logs } = await run({ [CHQ]: { from: '2026-01-01', to: null } });
  assert.equal(recs.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT').length, 0);
  assert.ok(logs.some(l => /balance check skipped \(partial export\)/.test(l)));
});

test('wealthsimple: sub-failure marks the account partial', async () => {
  const { run } = setup({ feed: [act('in', '2026-02-01T10:00:00.000000+00:00', 5)], spendError: true, balance: 5 });
  const { status } = await run({});
  assert.deepEqual(status, { [CHQ]: 'partial' });
});

test('wealthsimple: full range unchanged', async () => {
  const { run } = setup({ feed: [act('in', '2026-02-01T10:00:00.000000+00:00', 5)], balance: 8 });
  const { recs, status } = await run({});
  const adj = recs.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT');
  assert.equal(adj.length, 1);
  assert.equal(adj[0].amount, '3.00');
  assert.deepEqual(status, { [CHQ]: 'complete' });
});
