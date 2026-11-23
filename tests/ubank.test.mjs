// Il Conto extension: the ubank tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/ubank.js'];
const LOGGED_IN = {
  sessionStorage: { 'ib-session-store': JSON.stringify({ key: 'K' }) },
  localStorage: { 'device-id': 'D', 'tmp-hardware-id': 'H' },
};
const noLog = () => {};
// Values built inside the vm sandbox use its own Array/Object; copy them into
// this realm before strict deep comparison.
const plain = (v) => JSON.parse(JSON.stringify(v));

const ACCOUNTS_FIXTURE = {
  linkedBanks: [{
    bankId: 'b1', shortBankName: 'ubank', type: 'internal',
    accounts: [
      { id: 'acc-normal', nickname: 'Normal account', type: 'TRANSACTION', number: '131496741314', status: 'Active', openDate: '2019-04-30', balance: { currency: 'AUD', current: 0, available: 0 } },
      { id: 'acc-savings', nickname: 'Savings', type: 'SAVINGS', number: '131411112220', status: 'Active', openDate: '2019-04-23', balance: { currency: 'AUD', current: 5225.32, available: 5225.32 } },
    ],
  }],
  connectedAccounts: [
    { bankId: 'ext', shortBankName: 'Commonwealth', type: 'external', accounts: [{ id: 'acc-ext', nickname: 'CBA', type: 'TRANSACTION', balance: { currency: 'AUD', current: 99 } }] },
  ],
};

test('detectBank returns ubank on www.ubank.com.au', () => {
  const { BE } = loadBank(FILES, { ...LOGGED_IN, hostname: 'www.ubank.com.au' });
  assert.equal(BE.detectBank(), 'ubank');
});

test('getAuth reads key and device ids', () => {
  const { BE } = loadBank(FILES, LOGGED_IN);
  assert.deepEqual({ ...BE.banks.ubank.getAuth() }, { key: 'K', deviceId: 'D', hardwareId: 'H' });
});

test('getAuth throws a clear error when logged out', () => {
  const { BE } = loadBank(FILES, { localStorage: LOGGED_IN.localStorage });
  assert.throws(() => BE.banks.ubank.getAuth(), /not logged in or session expired/);
});

test('fetchAccounts returns internal accounts only', async () => {
  const { BE } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 200, body: ACCOUNTS_FIXTURE }) });
  const accts = await BE.banks.ubank.fetchAccounts(noLog);
  assert.equal(accts.length, 2);
  assert.deepEqual(plain(accts.map(a => a.id)), ['acc-normal', 'acc-savings']);
  assert.deepEqual(plain(accts.map(a => a.balance)), [0, 5225.32]);
  assert.deepEqual(plain(accts.map(a => a.currency)), ['AUD', 'AUD']);
  assert.deepEqual(plain(accts.map(a => a.type)), ['TRANSACTION', 'SAVINGS']);
  assert.equal(accts[0].openDate, undefined);
  assert.match(accts[0].name, /^Normal account .*1314$/);
});

test('fetchAccounts sends xsrf headers', async () => {
  const { BE, calls } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 200, body: ACCOUNTS_FIXTURE }) });
  await BE.banks.ubank.fetchAccounts(noLog);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^\/app\/v1\/accounts\?externalRefresh=false&refresh=false&type=all$/);
  const h = calls[0].opts.headers;
  assert.equal(h['x-xsrf-token'], 'K');
  assert.equal(h['x-api-version'], '37');
  assert.equal(h['x-device-id'], 'D');
  assert.equal(h['x-hardware-id'], 'H');
  assert.equal(h['Authorization'], undefined);
});

const NORMAL = { id: 'acc-normal', name: 'Normal account …1314', type: 'TRANSACTION', currency: 'AUD', balance: 0, openDate: '2019-04-30' };
const row = (id, amount, extra = {}) => ({ id, posted: '2026-01-01T00:00:00.000Z', completed: '2026-01-01T00:00:01Z', value: { amount: String(amount), currency: 'AUD' }, type: 'IncomingTransfer', debitOrCredit: amount < 0 ? 'DR' : 'CR', shortDescription: 'x', ...extra });

test('fetches all pages with paginationToken and nextPageRunningBalance', async () => {
  const { BE, calls } = loadBank(FILES, {
    ...LOGGED_IN,
    responses: (url) => url.includes('paginationToken=P2')
      ? { status: 200, body: { transactions: [row('t3', 5)], nextPageId: '' } }
      : { status: 200, body: { transactions: [row('t1', 1), row('t2', 2)], nextPageId: 'P2', nextPageRunningBalance: '100' } },
  });
  const rows = await BE.banks.ubank.fetchAccountTransactions(NORMAL, noLog, noLog);
  assert.deepEqual(plain(rows.map(r => r.id)), ['t1', 't2', 't3']);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /^\/api\/transactions\/accounts\/acc-normal\/transactions\?/);
  assert.match(calls[0].url, /fromDate=2008-01-01/);
  assert.match(calls[0].url, /limit=500/);
  assert.equal(calls[0].opts.headers['Authorization'], 'Bearer K');
  assert.match(calls[1].url, /paginationToken=P2/);
  assert.match(calls[1].url, /nextPageRunningBalance=100/);
});

test('stops when nextPageId repeats', async () => {
  const { BE, calls } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 200, body: { transactions: [row('t1', 1)], nextPageId: 'SAME' } }) });
  await BE.banks.ubank.fetchAccountTransactions(NORMAL, noLog, noLog);
  assert.equal(calls.length, 2);
});

test('rowToRecord maps a debit', () => {
  const { BE } = loadBank(FILES, LOGGED_IN);
  const r = BE.banks.ubank.rowToRecord({ id: 't1', posted: '2026-11-16T22:32:00.563Z', completed: '2026-11-16T22:32:01Z', value: { amount: '-2000', currency: 'AUD' }, type: 'OutgoingTransfer', debitOrCredit: 'DR', shortDescription: 'Transfer' }, NORMAL);
  assert.equal(r.amount, '-2000.00');
  assert.equal(r.status, 'posted');
  assert.equal(r.canonical_id, 'ubank_t1');
  assert.equal(r.description, 'Transfer');
  assert.equal(r.date, '2026-11-16T22:32:00+00:00');
  assert.equal(r.account_id, 'acc-normal');
  assert.equal(r.activity_type, 'OutgoingTransfer');
  assert.equal(r.sub_type, 'DR');
  assert.equal(r.currency, 'AUD');
  assert.equal(r.source, 'ubank');
});

test('401 maps to the session-expired message', async () => {
  const { BE } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 401, body: { error: 'unauthorized' } }) });
  await assert.rejects(BE.banks.ubank.api('/api/transactions/accounts/x/transactions', 'api'), /not logged in or session expired/);
});

test('api-version rejection is reported explicitly', async () => {
  const { BE } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 426, body: { error: 'unsupported api version' } }) });
  await assert.rejects(BE.banks.ubank.api('/app/v1/accounts', 'app'), /x-api-version/);
});

const acct = (id, balance) => ({ id, name: id, type: 'SAVINGS', currency: 'AUD', balance, openDate: '2019-04-23' });
const serve = (byAccount) => (url) => {
  const id = (url.match(/\/accounts\/([^/]+)\/transactions/) || [])[1];
  const v = byAccount[id];
  return typeof v === 'number' ? { status: v, body: { error: 'boom' } } : { status: 200, body: { transactions: v || [], nextPageId: '' } };
};
const run = async (accounts, byAccount, ranges) => {
  const logs = [];
  const { BE, calls } = loadBank(FILES, { ...LOGGED_IN, responses: serve(byAccount) });
  const out = await BE.banks.ubank.fetchTransactions(accounts, m => logs.push(m), noLog, ranges);
  return { recs: plain(out.records), status: plain(out.status), logs, calls };
};

test('reconciled account gets no adjustment', async () => {
  const { recs, logs } = await run([acct('A', 0)], { A: [row('t1', 100), row('t2', -100)] });
  assert.equal(recs.length, 2);
  assert.ok(recs.every(r => r.activity_type !== 'BALANCE_ADJUSTMENT'));
  assert.ok(logs.some(l => /reconciles/.test(l)));
});

test('mismatch adds one adjustment row', async () => {
  const { recs } = await run([acct('A', 100)], {
    A: [row('t1', 50, { posted: '2020-01-02T00:00:00.000Z' }), row('t2', 40, { posted: '2019-05-01T00:00:00.000Z' })],
  });
  const adj = recs.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT');
  assert.equal(adj.length, 1);
  assert.equal(adj[0].amount, '10.00');
  assert.equal(adj[0].source, 'reconciliation');
  assert.equal(adj[0].account_id, 'A');
  assert.equal(adj[0].date, '2019-05-01T00:00:00+00:00');
});

test('pending rows are excluded from reconciliation', async () => {
  const { recs } = await run([acct('A', 100)], { A: [row('t1', 100), row('t2', -40, { completed: null })] });
  assert.equal(recs.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT').length, 0);
  const pending = recs.find(r => r.canonical_id === 'ubank_t2');
  assert.equal(pending.status, 'pending');
});

test('empty account with zero balance reconciles', async () => {
  const { recs, logs } = await run([acct('A', 0)], { A: [] });
  assert.equal(recs.length, 0);
  assert.ok(logs.some(l => /reconciles/.test(l)));
});

test('one failing account does not abort the export', async () => {
  const { recs, logs } = await run([acct('A', 0), acct('B', 5)], { A: 500, B: [row('t9', 5)] });
  assert.deepEqual(recs.map(r => r.canonical_id), ['ubank_t9']);
  assert.ok(logs.some(l => /skipped A/.test(l)));
});

test('records are sorted newest first', async () => {
  const { recs } = await run([acct('A', 3)], {
    A: [row('old', 1, { posted: '2020-01-01T00:00:00.000Z' }), row('new', 2, { posted: '2026-01-01T00:00:00.000Z' })],
  });
  assert.deepEqual(recs.map(r => r.canonical_id), ['ubank_new', 'ubank_old']);
});

test('history starts before the reported openDate', async () => {
  // ubank reports the 2022 platform-migration date as openDate, but the API
  // serves history from before it (back to 2019 in the live account).
  const migrated = { ...NORMAL, openDate: '2022-10-30T19:21:00.000Z' };
  const { BE, calls } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 200, body: { transactions: [], nextPageId: '' } }) });
  await BE.banks.ubank.fetchAccountTransactions(migrated, noLog, noLog);
  assert.match(calls[0].url, /fromDate=2008-01-01&/);
});

test('session expiry during export fails the export', async () => {
  const { BE } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 401, body: { error: 'unauthorized' } }) });
  await assert.rejects(BE.banks.ubank.fetchTransactions([acct('A', 0), acct('B', 0)], noLog, noLog), /not logged in or session expired/);
});

test('api-version rejection during export fails the export', async () => {
  const { BE } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 400, body: { error: 'invalid api version' } }) });
  await assert.rejects(BE.banks.ubank.fetchTransactions([acct('A', 0)], noLog, noLog), /x-api-version/);
});

test('toDate is tomorrow (UTC) so local-time today is never cut off', async () => {
  const { BE, calls } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 200, body: { transactions: [], nextPageId: '' } }) });
  await BE.banks.ubank.fetchAccountTransactions(NORMAL, noLog, noLog);
  const d = new Date(); d.setUTCDate(d.getUTCDate() + 1);
  assert.match(calls[0].url, new RegExp(`toDate=${d.toISOString().slice(0, 10)}&`));
});

test('a repeated page does not duplicate rows', async () => {
  const { BE } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 200, body: { transactions: [row('t1', 1), row('t2', 2)], nextPageId: 'SAME' } }) });
  const rows = await BE.banks.ubank.fetchAccountTransactions(NORMAL, noLog, noLog);
  assert.deepEqual(plain(rows.map(r => r.id)), ['t1', 't2']);
});

test('page cap is logged when reached', async () => {
  let n = 0;
  const logs = [];
  const { BE } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 200, body: { transactions: [row('p' + n, 1)], nextPageId: 'T' + (n++) } }) });
  await BE.banks.ubank.fetchAccountTransactions(NORMAL, m => logs.push(m), noLog);
  assert.ok(logs.some(l => /page limit/.test(l)));
});

test('missing balance is logged as a skipped check', async () => {
  const { recs, logs } = await run([acct('A', null)], { A: [row('t1', 5)] });
  assert.equal(recs.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT').length, 0);
  assert.ok(logs.some(l => /balance check skipped/.test(l)));
});

test('an HTML page instead of JSON reports the session message', async () => {
  const { BE } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 200, body: '<!doctype html><html>login</html>' }) });
  await assert.rejects(BE.banks.ubank.api('/app/v1/accounts', 'app'), /not logged in or session expired/);
});

test('a row without an amount is skipped and logged, not exported as 0.00', async () => {
  const { recs, logs } = await run([acct('A', 5)], { A: [row('t1', 5), { ...row('t2', 0), value: {} }] });
  assert.deepEqual(recs.map(r => r.canonical_id), ['ubank_t1']);
  assert.ok(logs.some(l => /t2.*no amount/.test(l)));
});

test('ubank: range sets fromDate and toDate', async () => {
  const { calls } = await run([acct('A', 0)], { A: [] }, { A: { from: '2026-01-01', to: '2026-03-31' } });
  assert.match(calls[0].url, /fromDate=2026-01-01&toDate=2026-04-01&/);
});

test('ubank: rows outside the range are dropped', async () => {
  const { recs } = await run([acct('A', 0)], {
    A: [row('in', 1, { posted: '2026-02-01T10:00:00.000Z' }), row('before', 2, { posted: '2025-12-31T10:00:00.000Z' }), row('after', 3, { posted: '2026-04-01T10:00:00.000Z' })],
  }, { A: { from: '2026-01-01', to: '2026-03-31' } });
  assert.deepEqual(recs.map(r => r.canonical_id), ['ubank_in']);
});

test('ubank: partial range skips reconciliation', async () => {
  const { recs, logs } = await run([acct('A', 100)], { A: [row('t1', 5, { posted: '2026-02-01T00:00:00.000Z' })] }, { A: { from: '2026-01-01', to: null } });
  assert.equal(recs.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT').length, 0);
  assert.ok(logs.some(l => /balance check skipped \(partial export\)/.test(l)));
});

test('ubank: status complete / failed per account', async () => {
  const { status } = await run([acct('A', 0), acct('B', 5)], { A: 500, B: [row('t9', 5)] });
  assert.deepEqual(status, { A: 'failed', B: 'complete' });
});

test('ubank: accounts carry exportKey = id', async () => {
  const { BE } = loadBank(FILES, { ...LOGGED_IN, responses: () => ({ status: 200, body: ACCOUNTS_FIXTURE }) });
  const accts = await BE.banks.ubank.fetchAccounts(noLog);
  assert.deepEqual(plain(accts.map(a => a.exportKey)), ['acc-normal', 'acc-savings']);
});
