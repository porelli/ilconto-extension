// CTFS's adapter (adapters/ctfs, ADR-1003) beyond its harness run: the
// app's headers, each card's categories and billing periods, its
// statements saved from bytes (ADR-1009), and how it ends when the site
// signs out, changes or fails a part.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapterPackage, answering, runPackage } from './helpers/harness-x3a.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';

const pkg = adapterPackage('ctfs');
const API = 'https://www.ctfs.com';
const PROFILE = `${API}/bank/v1/profile/retrieveProfile`;
const TXNS = `${API}/dash/v1/account/retrieveTransactions`;
const DATES = `${API}/dash/v1/account/retrieveBillingDates`;
const STATEMENT = `${API}/dash/v1/account/retrieveStatement`;
const A = 'ctfs-tr-SYNTHETIC-a81f';

/** The package's site with `answer(url, body)` first ({status, body} or undefined). */
const site = (answer) => answering(pkg, (method, url, body) => answer(url, body || {}));

test("asks with the app's own CSRF header, and the literal 'undefined' without one", async () => {
  const report = await runPackage(pkg);
  const [profile] = report.requests;
  assert.deepEqual([profile.method, profile.url, profile.body], ['POST', PROFILE, '']);
  assert.equal(profile.headers.csrftoken, 'csrf-SYNTHETIC-ctfs-7Qm2');
  assert.equal(profile.headers['content-type'], 'application/json;charset=UTF-8');
  const none = await runPackage(pkg, { setup: { page: { sent_headers: [] } } });
  assert.equal(none.requests[0].headers.csrftoken, 'undefined');
  assert.equal(none.result.outcome, 'partial');
  assert.ok(none.logs.includes("CTFS's app sent no csrftoken header while the run waited: sending `undefined`, as the content script did without its cookie"), 'the miss is in the log');
  assert.ok(none.result.accounts.length > 0 && none.result.accounts.every((a) => a.reason.endsWith(" (CTFS's app sent no csrftoken header while the run waited, so the run sent `undefined`)")), 'and in what failed');
  assert.ok(!report.logs.some((l) => l.includes('csrftoken')), 'not when it was captured');
  const site401 = site((url) => (url === PROFILE ? { status: 401 } : undefined));
  const out = await runPackage(pkg, { setup: { page: { sent_headers: [] } }, site: site401 });
  assert.deepEqual([out.result.outcome, out.result.reason], ['signed_out', "CTFS wants you to sign in (CTFS's app sent no csrftoken header while the run waited, so the run sent `undefined`)"]);
  const broken = await runPackage(pkg, { setup: { page: { sent_headers: [] } }, site: site((url) => (url === PROFILE ? { status: 500 } : undefined)) });
  assert.equal(broken.result.outcome, 'failed');
  assert.match(JSON.stringify(broken.result), /retrieveProfile answered 500 \(CTFS's app sent no csrftoken header/);
});

test('signed out or changed, from the profile; a failure of it fails the run', async () => {
  for (const [answer, outcome, reason] of [
    [{ status: 401 }, 'signed_out', 'CTFS wants you to sign in'],
    [{ status: 200, body: '<!doctype html><p>Sign in</p>', type: 'text/html' }, 'signed_out', 'CTFS answered with its sign-in page'],
    [{ status: 200, body: {} }, 'site_changed', "CTFS's profile lists no cards"],
    [{ status: 500 }, 'failed', undefined],
  ]) {
    const report = await runPackage(pkg, { site: site((url) => (url === PROFILE ? answer : undefined)) });
    assert.equal(report.result.outcome, outcome);
    if (reason !== undefined) assert.equal(report.result.reason, reason);
    assert.deepEqual(report.outputs, {});
  }
});

test('a session that ends in any part of a card signs the run out', async () => {
  const parts = [
    (url, body) => url === TXNS && body.category === 'POSTED',
    (url) => url === DATES,
    (url, body) => url === TXNS && body.category === 'STATEMENTED',
    (url) => url === STATEMENT,
  ];
  for (const part of parts) {
    const report = await runPackage(pkg, { site: site((url, body) => (part(url, body) ? { status: 403 } : undefined)) });
    assert.equal(report.result.outcome, 'signed_out', String(part));
  }
});

test("a part of a card that fails fails the card, saying which; the rest still comes", async () => {
  const report = await runPackage(pkg, {
    site: site((url, body) => {
      if (url === TXNS && body.category === 'AUTHORIZED' && body.transientReference === A) return { status: 500 };
      if (url === TXNS && body.statementDate === '2026-09-14') return { status: 502 };
      if (url === STATEMENT && body.statementDate === '2026-10-14') return { status: 500 };
      return undefined;
    }),
  });
  assert.deepEqual(report.result.accounts, [
    { account_id: '4417', reason: "its authorized transactions didn't load (retrieveTransactions answered 500); its statement of 2026-10-14 didn't load (retrieveStatement answered 500); its statemented transactions of 2026-09-14 didn't load (retrieveTransactions answered 502)" },
    { account_id: '9035', reason: "its billing dates didn't load (retrieveBillingDates answered 404)" },
  ]);
  assert.deepEqual(report.outputs.transactions.map((t) => t.canonical_id), ['ctfs_71830442', 'ctfs_71830410', 'ctfs_71830301', 'ctfs_71830288']);
  assert.equal(report.outputs.statements, undefined);
});

test('without a last import, every billing period; rows any category lists, once; a card without its number', async () => {
  const report = await runPackage(pkg, {
    setup: { since: undefined },
    site: site((url, body) => {
      if (url === PROFILE) return { status: 200, body: { registeredCards: [{ transientReference: A, maskedCardNbr: '************4417' }, { transientReference: 'ctfs-tr-SYNTHETIC-x' }] } };
      if (url === DATES && body.transientReference !== A) return { status: 200, body: {} };
      if (url === TXNS && body.transientReference !== A) return { status: 200, body: {} };
      if (url === TXNS && body.statementDate === '2026-08-14') return { status: 200, body: { transactions: [{ type: 'FEE', referenceNumber: '1', merchant: 'ANNUAL FEE', amount: 'x' }, { referenceNumber: '2' }, { merchant: 'no reference' }] } };
      if (url === STATEMENT && body.statementDate === '2026-08-14') return { status: 200, body: {} };
      return undefined;
    }),
  });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(report.outputs.accounts.map((a) => [a.account_id, a.name]), [['4417', 'Mastercard (****4417)'], ['card-2', 'Mastercard 2']]);
  const ids = report.outputs.transactions.map((t) => t.canonical_id);
  assert.ok(ids.includes('ctfs_71830187'), 'the adjustment before the old import is in');
  const fee = report.outputs.transactions.find((t) => t.canonical_id === 'ctfs_1');
  assert.deepEqual([fee.activity_type, fee.sub_type, fee.amount, fee.date], ['FEE', 'FEE', '0.00', '']);
  const bare = report.outputs.transactions.find((t) => t.canonical_id === 'ctfs_2');
  assert.deepEqual([bare.activity_type, bare.sub_type, bare.description], ['', null, '']);
  assert.equal(report.logs.filter((l) => l.startsWith('no statement')).length, 2);
});
