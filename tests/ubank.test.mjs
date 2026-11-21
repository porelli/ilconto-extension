import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/ubank.js'];
const LOGGED_IN = {
  sessionStorage: { 'ib-session-store': JSON.stringify({ key: 'K' }) },
  localStorage: { 'device-id': 'D', 'tmp-hardware-id': 'H' },
};
const noLog = () => {};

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
  assert.deepEqual(accts.map(a => a.id), ['acc-normal', 'acc-savings']);
  assert.deepEqual(accts.map(a => a.balance), [0, 5225.32]);
  assert.deepEqual(accts.map(a => a.currency), ['AUD', 'AUD']);
  assert.deepEqual(accts.map(a => a.type), ['TRANSACTION', 'SAVINGS']);
  assert.equal(accts[0].openDate, '2019-04-30');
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
