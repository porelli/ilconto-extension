// Tangerine's adapter (adapters/tangerine, ADR-1003) beyond its harness run:
// how it ends when the site signs out, changes or fails one account.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapterPackage, runPackage } from './helpers/harness-x3a.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Site } from './browser/sites.mjs';

const pkg = adapterPackage('tangerine');
const API = 'https://secure.tangerine.ca/web/rest/pfm/v1';
const Q = 'periodFrom=2026-09-01T00:00:00.000&periodTo=2026-11-20T23:59:59.999';

/** The package's site with `url` answered by `answer` ({status, body}). */
function answering(answers) {
  const site = new Site(pkg.pages);
  const respond = site.respond.bind(site);
  site.respond = (method, url, body, auth) => {
    const a = answers[url.href];
    if (a === undefined) return respond(method, url, body, auth);
    return { status: a.status, type: 'application/json', body: Buffer.from(JSON.stringify(a.body ?? {})) };
  };
  return site;
}

test('signed out when Tangerine refuses the session', async () => {
  for (const status of [401, 403]) {
    const report = await runPackage(pkg, { site: answering({ [`${API}/accounts`]: { status } }) });
    assert.equal(report.result.outcome, 'signed_out');
    assert.deepEqual(report.outputs, {});
  }
});

test('failed when the account list fails or says it did', async () => {
  let report = await runPackage(pkg, { site: answering({ [`${API}/accounts`]: { status: 500 } }) });
  assert.deepEqual([report.result.outcome, report.result.reason], ['failed', 'Tangerine answered 500']);
  report = await runPackage(pkg, { site: answering({ [`${API}/accounts`]: { status: 200, body: { response_status: { status_code: 'SESSION_EXPIRED' } } } }) });
  assert.deepEqual([report.result.outcome, report.result.reason], ['failed', "Tangerine's accounts answered SESSION_EXPIRED"]);
});

test('site changed when the account list has no accounts', async () => {
  const report = await runPackage(pkg, { site: answering({ [`${API}/accounts`]: { status: 200, body: { response_status: { status_code: 'SUCCESS' } } } }) });
  assert.equal(report.result.outcome, 'site_changed');
});

test('an account that fails is reported and the others still come (partial)', async () => {
  const report = await runPackage(pkg, { without: [`${API}/transactions?accountIdentifiers=tgr-acct-82c9&${Q}&skip=0&take=200`] });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: 'tgr-acct-82c9', reason: 'Tangerine answered 404' }]);
  assert.deepEqual([...new Set(report.outputs.transactions.map((t) => t.account_id))], ['tgr-acct-71f3', 'tgr-acct-a4e1']);
});

test('signed out in the middle of the accounts ends the run there', async () => {
  const report = await runPackage(pkg, { site: answering({ [`${API}/transactions?accountIdentifiers=tgr-acct-82c9&${Q}&skip=0&take=1`]: { status: 401 } }) });
  assert.equal(report.result.outcome, 'signed_out');
  assert.equal(report.outputs.transactions.length, 4, 'what came before stays');
});

test('without a last import it reads from 2018, and never before', async () => {
  const from = (since) => runPackage(pkg, { setup: { since } }).then((r) => r.requests.find((q) => q.url.includes('take=1')).url);
  assert.match(await from(undefined), /periodFrom=2018-01-01T00:00:00\.000/);
  assert.match(await from('2010-05-01'), /periodFrom=2018-01-01T00:00:00\.000/);
});

test('reads every page of a long history', async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ id: 70000 + i, posted_date: '2026-10-15T00:00:00', type: 'DEPOSIT', amount: 1, description: 'Synthetic', status: 'POSTED' }));
  const base = `${API}/transactions?accountIdentifiers=tgr-acct-71f3&${Q}`;
  const site = answering({
    [`${base}&skip=0&take=1`]: { status: 200, body: { meta: { totalCount: 250 } } },
    [`${base}&skip=0&take=200`]: { status: 200, body: { transactions: rows.slice(0, 200) } },
    [`${base}&skip=200&take=200`]: { status: 200, body: { transactions: rows.slice(200) } },
  });
  const report = await runPackage(pkg, { site });
  assert.equal(report.outputs.transactions.filter((t) => t.account_id === 'tgr-acct-71f3').length, 250);
});

test('the kinds of account Tangerine names', async () => {
  const accounts = ['CHEQUING', 'SAVINGS', 'CREDIT_CARD', 'TFSA_GIC', 'LINE_OF_CREDIT_PERSONAL', 'MORTGAGE', 'SOMETHING'].map((type, i) => ({ number: `n${i}`, type }));
  const site = answering({ [`${API}/accounts`]: { status: 200, body: { accounts } } });
  const report = await runPackage(pkg, { site });
  assert.deepEqual(report.outputs.accounts.map((a) => [a.name, a.kind]), [
    ['Chequing', 'chequing'], ['Savings', 'savings'], ['Credit Card', 'credit_card'], ['TFSA GIC', 'investment'],
    ['Line of Credit Personal', 'credit_card'], ['Mortgage', 'loan'], ['Something', 'other'],
  ]);
});

test('each account is named as the person knows it, with its type and only its masked number', async () => {
  const report = await runPackage(pkg);
  assert.deepEqual(report.outputs.accounts.map((a) => a.name), [
    'Juniper Chequing (…7104)', 'Bramble Savings (…2286)', 'Thistle RSP (RSP Savings …0937)', 'Rowan Rainy Day (TFSA Savings …0418)',
  ]);
  // The list's full numbers never leave the adapter, in any output.
  const out = JSON.stringify(report.outputs);
  assert.deepEqual(pkg.canaries.account_numbers.filter((n) => out.includes(n)), []);
  assert.ok(pkg.canaries.account_numbers.length > 0);
});

test('a name without a nickname or description, a masked number shown, a number too short to mask', async () => {
  const accounts = [
    { number: 'n0', type: 'SAVINGS', display_name: 'Orchard Fund' },
    { number: 'n1', type: 'CREDIT_CARD', display_name: '5300 **** **** 6620' },
    { number: 'n2', type: 'CHEQUING', description: 'Wicket Chequing', display_name: 'No. 12' },
    { number: 'n3' },
  ];
  const site = answering({ [`${API}/accounts`]: { status: 200, body: { accounts } } });
  const report = await runPackage(pkg, { site });
  assert.deepEqual(report.outputs.accounts.map((a) => a.name), [
    'Orchard Fund (Savings)', 'Credit Card (…6620)', 'Wicket Chequing', 'Tangerine account',
  ]);
});

test('a registered account\'s records name its wrapper, the others none', async () => {
  const types = ['TFSA_SAVINGS', 'RSP_GIC', 'RRIF_SAVINGS', 'FHSA', 'LIRA_GIC', 'CHEQUING'];
  const accounts = types.map((type, i) => ({ number: `w${i}`, type }));
  const answers = { [`${API}/accounts`]: { status: 200, body: { accounts } } };
  for (const [i] of types.entries()) {
    const base = `${API}/transactions?accountIdentifiers=w${i}&${Q}`;
    answers[`${base}&skip=0&take=1`] = { status: 200, body: { meta: { totalCount: 1 } } };
    answers[`${base}&skip=0&take=200`] = { status: 200, body: { transactions: [{ id: 900 + i, posted_date: '2026-10-01T00:00:00', amount: 1, description: 'Interest Paid' }] } };
  }
  const report = await runPackage(pkg, { site: answering(answers) });
  assert.deepEqual(report.outputs.transactions.map((t) => t.registered_type), ['ca.tfsa', 'ca.rrsp', 'ca.rrif', 'ca.fhsa', 'ca.lira', undefined]);
});

test('an e-Transfer names its other party, sent or received', async () => {
  const base = `${API}/transactions?accountIdentifiers=tgr-acct-71f3&${Q}`;
  const txns = [
    { id: 1, posted_date: '2026-10-01T00:00:00', amount: -5, description: 'INTERAC e-Transfer To: Orrin Vale' },
    { id: 2, posted_date: '2026-10-01T00:00:00', amount: 5, description: 'INTERAC e-Transfer Cancelled' },
  ];
  const site = answering({
    [`${base}&skip=0&take=1`]: { status: 200, body: { meta: { totalCount: 2 } } },
    [`${base}&skip=0&take=200`]: { status: 200, body: { transactions: txns } },
  });
  const report = await runPackage(pkg, { site });
  const mine = report.outputs.transactions.filter((t) => t.account_id === 'tgr-acct-71f3');
  assert.deepEqual(mine.map((t) => [t.e_transfer_name, t.activity_type, t.status]), [['Orrin Vale', '', 'posted'], [undefined, '', 'posted']]);
});
