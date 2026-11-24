// TD WebBroker's adapter (adapters/td-webbroker, ADR-1003) beyond its
// harness run: its 24-month window, the app's date format, and how it ends
// when the session expires, the site changes or one account fails.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapterPackage, runPackage } from './helpers/harness-x3a.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Site } from './browser/sites.mjs';

const pkg = adapterPackage('td-webbroker');
const API = 'https://webbroker.td.com/waw/brk/wb/services/rest/v2';
const BALANCES = `${API}/portfolio/aggregated-balances?aggregationType=ACCOUNT_DATA_GROUPED_BY_NUMBER_TYPE&AJAXREQUEST=1`;
const SEARCH = `${API}/accountsV2/activity/search-requests?AJAXREQUEST=1`;

/** The package's site, with `answer(method, url, body)` answering first (or undefined). */
function answering(answer) {
  const site = new Site(pkg.pages);
  const respond = site.respond.bind(site);
  const bodies = [];
  site.respond = (method, url, body, auth) => {
    if (method === 'POST') bodies.push(JSON.parse(body));
    const a = answer(method, url.href, body && JSON.parse(body));
    if (a === undefined) return respond(method, url, body, auth);
    return { status: a.status, type: a.type || 'application/json', body: Buffer.from(typeof a.body === 'string' ? a.body : JSON.stringify(a.body ?? {})) };
  };
  return { site, bodies };
}

test('searches from the last import to now, in the app\'s date format', async () => {
  const { site, bodies } = answering(() => undefined);
  await runPackage(pkg, { site });
  assert.deepEqual(bodies[0], { accountId: 'wb-7Hk2Lm9Q', restartToken: '', startDate: '2025-06-01T00:00:00+0000', endDate: '2026-11-20T12:00:00+0000', dateType: 'TRADE_DATE' });
  assert.equal(bodies[1].restartToken, 'page-2-of-tfsa');
});

test('never before the 24 months WebBroker serves, and says so when asked for more', async () => {
  for (const [since, logs] of [[undefined, []], ['2020-01-01', ['WebBroker serves activity from 2024-11-21 only (24 months)']]]) {
    const { site, bodies } = answering(() => undefined);
    const report = await runPackage(pkg, { site, setup: { since } });
    assert.equal(bodies[0].startDate, '2024-11-21T00:00:00+0000');
    assert.deepEqual(report.logs, logs);
  }
});

test('local time with its offset, as the app sends it', async () => {
  process.env.TZ = 'America/Toronto';
  try {
    const { site, bodies } = answering(() => undefined);
    await runPackage(pkg, { site });
    assert.equal(bodies[0].startDate, '2025-06-01T00:00:00-0400');
    assert.equal(bodies[0].endDate, '2026-11-20T07:00:00-0500');
  } finally {
    process.env.TZ = 'UTC';
  }
});

test('signed out when the session expired, however WebBroker says it', async () => {
  for (const a of [{ status: 401 }, { status: 200, type: 'text/xml', body: '<?xml version="1.0"?><Ajax-Response><redirect/></Ajax-Response>' }]) {
    const { site } = answering((m, url) => (url === BALANCES ? a : undefined));
    const report = await runPackage(pkg, { site });
    assert.deepEqual([report.result.outcome, report.result.reason], ['signed_out', "WebBroker's session has expired: open WebBroker again from EasyWeb"]);
  }
  const { site } = answering((m, url) => (url === SEARCH ? { status: 403 } : undefined));
  const report = await runPackage(pkg, { site });
  assert.equal(report.result.outcome, 'signed_out', 'in the middle of the accounts too');
  assert.equal(report.outputs.accounts.length, 3);
});

test('site changed when the account list or an answer isn\'t what the app gets', async () => {
  let { site } = answering((m, url) => (url === BALANCES ? { status: 200, body: { other: {} } } : undefined));
  let report = await runPackage(pkg, { site });
  assert.equal(report.result.outcome, 'site_changed');
  ({ site } = answering((m, url) => (url === BALANCES ? { status: 200, type: 'text/plain', body: 'maintenance' } : undefined)));
  report = await runPackage(pkg, { site });
  assert.deepEqual([report.result.outcome, report.result.reason], ['site_changed', "WebBroker /portfolio/aggregated-balances isn't JSON"]);
});

test('an account whose search fails is reported with WebBroker\'s code, the others still come', async () => {
  const { site } = answering((m, url, body) => (body && body.accountId === 'wb-3Pq8Rt1Z' ? { status: 500, body: { errors: [{ code: 'T24.ERROR.TRANSACTION_EOD_SEARCH' }] } } : undefined));
  const report = await runPackage(pkg, { site });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: 'wb-3Pq8Rt1Z', reason: 'WebBroker /accountsV2/activity/search-requests answered 500, T24.ERROR.TRANSACTION_EOD_SEARCH' }]);
  const plain = answering((m, url, body) => (body && body.accountId === 'wb-3Pq8Rt1Z' ? { status: 502, body: {} } : undefined));
  const again = await runPackage(pkg, { site: plain.site });
  assert.equal(again.result.accounts[0].reason, 'WebBroker /accountsV2/activity/search-requests answered 502');
});

test('a restart token that never ends stops after 200 pages', async () => {
  const { site, bodies } = answering((m, url, body) => (body && body.accountId === 'wb-5Vx4Nc6W' ? { status: 200, body: { pagination: { restartToken: 'again' } } } : undefined));
  const report = await runPackage(pkg, { site });
  assert.equal(bodies.filter((b) => b.accountId === 'wb-5Vx4Nc6W').length, 200);
  assert.equal(report.result.outcome, 'complete');
});

test('a row without an amount or an action', async () => {
  const { site } = answering((m, url, body) => (body && body.accountId === 'wb-5Vx4Nc6W' ? { status: 200, body: { records: [{ effectiveDate: '2026-08-01T00:00:00-0400' }] } } : undefined));
  const report = await runPackage(pkg, { site });
  const row = report.outputs.transactions.find((t) => t.account_id === 'wb-5Vx4Nc6W');
  assert.deepEqual([row.canonical_id, row.activity_type, row.amount, row.date], ['td_wb_5Vx4Nc6W___0', 'UNKNOWN', '0.00', '2026-08-01']);
});

test('an account without a type or currency', async () => {
  const body = { ACCOUNT_DATA_GROUPED_BY_NUMBER_TYPE: { result: { g: { t: { accounts: [{ id: 'wb-x' }] }, u: {} } } } };
  const { site } = answering((m, url, b) => (url === BALANCES ? { status: 200, body } : b ? { status: 200, body: {} } : undefined));
  const report = await runPackage(pkg, { site });
  assert.deepEqual(report.outputs.accounts[0], { account_id: 'wb-x', institution_name: 'TD', source: 'td_webbroker', name: 'Investment (…)', currency: 'CAD', kind: 'investment' });
});
