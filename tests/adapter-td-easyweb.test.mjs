// TD EasyWeb's adapter (adapters/td-easyweb, ADR-1003) beyond its harness
// run: the app's headers, the cards' billing cycles, and how it ends when
// the site signs out, changes or has no card session.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapterPackage, runPackage } from './helpers/harness-x3a.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Site } from './browser/sites.mjs';

const pkg = adapterPackage('td-easyweb');
const LIST = 'https://easyweb.td.com/ms/uainq/v1/accounts/list';
const CYCLE = (n, key = 'tdk-c4') => `https://easyweb.td.com/waw/api/account/creditcard/transactions?accountKey=${key}&cycleId=${n}`;

/** The package's site, `answers` (by URL: {status, body}) first; records the headers sent. */
function answering(answers = {}) {
  const site = new Site(pkg.pages);
  const respond = site.respond.bind(site);
  site.respond = (method, url, body, auth) => {
    const a = answers[url.href];
    if (a === undefined) return respond(method, url, body, auth);
    return { status: a.status, type: 'application/json', body: Buffer.from(typeof a.body === 'string' ? a.body : JSON.stringify(a.body ?? {})) };
  };
  return site;
}

const cards = (posted, authorized = []) => ({ status: 200, body: { transactions: { posted, authorized } } });

test('signed out, failed or site changed, from the account list', async () => {
  for (const [answer, outcome] of [[{ status: 401 }, 'signed_out'], [{ status: 403 }, 'signed_out'], [{ status: 500 }, 'failed'], [{ status: 200, body: {} }, 'site_changed']]) {
    const report = await runPackage(pkg, { site: answering({ [LIST]: answer }) });
    assert.equal(report.result.outcome, outcome);
    assert.deepEqual(report.outputs, {});
  }
});

test("asks with the EasyWeb app's headers", async () => {
  const report = await runPackage(pkg);
  const [list, card] = report.requests;
  assert.equal(list.url, LIST);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.match(list.headers.traceabilityid, uuid);
  assert.match(list.headers.messageid, uuid);
  assert.notEqual(list.headers.traceabilityid, list.headers.messageid);
  assert.equal(list.headers.timestamp, '2026-11-20T12:00:00.000Z');
  assert.equal(list.headers['originating-channel-name'], 'EWP');
  assert.deepEqual([card.url, card.headers.accept], [CYCLE(0), 'application/json, text/plain, */*']);
});

test('a card without its EasyWeb session is reported, with what to do', async () => {
  const report = await runPackage(pkg, { site: answering({ [CYCLE(0)]: { status: 403 } }) });
  assert.deepEqual(report.result.accounts.at(-1), { account_id: 'tdk-c4', reason: 'open the card in EasyWeb first (click it on Accounts Overview), then run again' });
  assert.equal(report.outputs.transactions, undefined);
});

test('reads cycles back until one fails, is empty or has nothing', async () => {
  for (const stop of [{ status: 500 }, { status: 200, body: 'null' }, { status: 200, body: '' }, { status: 200, body: { other: 1 } }, cards([])]) {
    const report = await runPackage(pkg, { setup: { since: undefined }, site: answering({ [CYCLE(2)]: cards([{ transactionId: 'x', postedDt: '2026-07-01', debit: { amt: 1 } }]), [CYCLE(3)]: stop }) });
    const ids = report.outputs.transactions.map((t) => t.canonical_id);
    assert.deepEqual(ids, ['tdcc-9021', 'tdcc-9014', 'tdcc-9008', 'tdcc-8977', 'tdcc-8950', 'x']);
  }
});

test('without a last import, every cycle up to twenty', async () => {
  const answers = {};
  for (let n = 0; n < 25; n += 1) answers[CYCLE(n)] = cards([{ transactionId: `t${n}`, postedDt: '2026-01-01', debit: { amt: 1 } }]);
  const report = await runPackage(pkg, { setup: { since: undefined }, site: answering(answers) });
  assert.equal(report.outputs.transactions.length, 20);
});

test('a first cycle with nothing still reads the next', async () => {
  const report = await runPackage(pkg, { site: answering({ [CYCLE(0)]: cards([]) }) });
  assert.deepEqual(report.outputs.transactions.map((t) => t.canonical_id), ['tdcc-9008', 'tdcc-8977']);
});

test('a row with neither debit nor credit, and an account the list says little of', async () => {
  const list = { accountList: [{ accountKey: 'k1', accountType: 'MCA' }, { accountKey: 'k2', accountType: 'SMA', accountBalance: { ccy: 'USD' } }] };
  const report = await runPackage(pkg, { site: answering({ [LIST]: { status: 200, body: list }, [CYCLE(0, 'k1')]: cards([{ transactionId: 'z', transactionDt: '2026-10-10' }]) }) });
  assert.deepEqual(report.outputs.accounts.map((a) => [a.name, a.currency, a.kind, a.source]), [['MCA', 'CAD', 'credit_card', 'td_creditcard'], ['SMA', 'USD', 'savings', 'td_banking']]);
  assert.equal(report.outputs.balances, undefined, 'no balance listed, none sent');
  const [row] = report.outputs.transactions;
  assert.deepEqual([row.activity_type, row.amount, row.date, row.description], ['UNKNOWN', '0.00', '2026-10-10', '']);
});

test('an account of no type at all is named for TD', async () => {
  const report = await runPackage(pkg, { site: answering({ [LIST]: { status: 200, body: { accountList: [{ accountKey: 'k9' }] } } }) });
  assert.equal(report.outputs.accounts[0].name, 'TD account');
  assert.deepEqual(report.logs, ["account 1 is of a type this adapter doesn't read (undefined)"]);
});
