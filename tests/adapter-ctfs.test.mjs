// CTFS's adapter (adapters/ctfs, ADR-1003) beyond its harness run: the
// cards from the profile the app keeps in session storage (present,
// missing or not as the app keeps it), the csrftoken from the site's
// cookie (present or missing), the app's headers, each card's
// categories and billing periods, its statements saved from bytes
// (ADR-1009), and how it ends when the site signs out, changes or fails a
// part.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapterPackage, answering, runPackage } from './helpers/harness-x3a.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';

const pkg = adapterPackage('ctfs');
const API = 'https://www.ctfs.com';
const TXNS = `${API}/dash/v1/account/retrieveTransactions`;
const DATES = `${API}/dash/v1/account/retrieveBillingDates`;
const STATEMENT = `${API}/dash/v1/account/retrieveStatement`;
const A = 'ctfs-tr-SYNTHETIC-a81f';

/** The package's site with `answer(url, body)` first ({status, body} or undefined). */
const site = (answer) => answering(pkg, (method, url, body) => answer(url, body || {}));

/** The page's session storage with `profile` as the app would keep `value` (a string as is), or without it (undefined). */
const holding = (value) => ({
  page: { session_storage: value === undefined ? {} : { profile: typeof value === 'string' ? value : JSON.stringify(value) } },
});
/** The two synthetic cards the harness's profile lists. */
const CARDS = JSON.parse(pkg.setup.page.session_storage.profile).registeredCards;

test("reads the cards from the profile in session storage, and never calls retrieveProfile", async () => {
  const report = await runPackage(pkg);
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.outputs.accounts.map((a) => [a.account_id, a.name]), [['4417', 'Mastercard (****4417)'], ['9035', 'Mastercard (****9035)']]);
  assert.ok(!report.requests.some((r) => r.url.includes('/profile/')), 'no profile call');
  assert.deepEqual([...new Set(report.requests.map((r) => JSON.parse(r.body).transientReference))], CARDS.map((c) => c.transientReference));
  // Neither its references nor its numbers are logged.
  const said = JSON.stringify([report.logs, report.progress, report.result]);
  for (const card of CARDS) for (const value of [card.transientReference, card.maskedCardNbr]) assert.ok(!said.includes(value));
});

test('without the profile: failed, asking for the Account Summary, nothing sent', async () => {
  const report = await runPackage(pkg, { setup: holding(undefined) });
  assert.deepEqual([report.result.outcome, report.result.reason], ['failed', 'Open your Account Summary on CTFS, then run again']);
  assert.deepEqual(report.requests, []);
  assert.deepEqual(report.outputs, {});
  assert.deepEqual(report.logs, ["CTFS's profile isn't in this tab's session storage"]);
});

test("a profile not as the app keeps it: a changed site, saying what and asking for the Account Summary, no value said", async () => {
  const card = CARDS[0];
  for (const [value, problem] of [
    ['{"registeredCards":', "isn't JSON"],
    ['null', 'lists no registeredCards'],
    ['"profile"', 'lists no registeredCards'],
    [{}, 'lists no registeredCards'],
    [{ registeredCards: {} }, 'lists no registeredCards'],
    [{ registeredCards: [] }, 'lists no registeredCards'],
    [{ registeredCards: [card, null] }, "its card 2 of 2 isn't a card"],
    [{ registeredCards: [{ ...card, transientReference: undefined }] }, 'its card 1 of 1 has no transientReference'],
    [{ registeredCards: [{ ...card, transientReference: ' ' }] }, 'its card 1 of 1 has no transientReference'],
    [{ registeredCards: [{ ...card, transientReference: 7 }] }, 'its card 1 of 1 has no transientReference'],
    [{ registeredCards: [{ ...card, maskedCardNbr: undefined }] }, 'its card 1 of 1 has no masked card number'],
    [{ registeredCards: [{ ...card, maskedCardNbr: 5191000000004417 }] }, 'its card 1 of 1 has no masked card number'],
    // A whole number isn't a masked one: it is never used, nor said.
    [{ registeredCards: [{ ...card, maskedCardNbr: '5191000000004417' }] }, 'its card 1 of 1 has no masked card number'],
    [{ registeredCards: [{ ...card, maskedCardNbr: '***4417' }] }, 'its card 1 of 1 has no masked card number'],
    [{ registeredCards: [{ ...card, maskedCardNbr: '************' }] }, 'its card 1 of 1 has no masked card number'],
  ]) {
    const report = await runPackage(pkg, { setup: holding(value) });
    assert.deepEqual([report.result.outcome, report.result.reason], ['site_changed', `Open your Account Summary on CTFS, then run again (CTFS's profile in this tab ${problem})`], JSON.stringify(value));
    assert.deepEqual(report.requests, []);
    assert.deepEqual(report.outputs, {});
    assert.deepEqual(report.logs, [`CTFS's profile in session storage ${problem}`]);
    assert.ok(!JSON.stringify(report).includes('5191000000004417'));
  }
});

test('a masked number as CTFS may print it: X, dots or spaces, its last four kept', async () => {
  for (const masked of ['XXXX XXXX XXXX 4417', '•••• •••• •••• 4417', '519100******4417', '************4417']) {
    const report = await runPackage(pkg, { setup: holding({ registeredCards: [{ ...CARDS[0], maskedCardNbr: masked }] }) });
    assert.deepEqual(report.outputs.accounts.map((a) => a.account_id), ['4417'], masked);
  }
});

test("sends the csrftoken cookie's value as the app's CSRF header, each body as JSON", async () => {
  const report = await runPackage(pkg);
  assert.ok(report.requests.length > 0);
  for (const r of report.requests) {
    assert.equal(r.method, 'POST');
    assert.equal(r.headers.csrftoken, 'csrf-SYNTHETIC-ctfs-7Qm2');
    assert.equal(r.headers['csrf-token'], 'undefined', 'as the app sends it');
    // The runtime sends an object body as JSON text, with the app's own content type.
    assert.equal(r.headers['content-type'], 'application/json;charset=UTF-8');
    assert.equal(typeof JSON.parse(r.body), 'object');
  }
  const [first] = report.requests;
  assert.deepEqual([first.url, first.body], [TXNS, JSON.stringify({ category: 'POSTED', transientReference: A })]);
  // The cookie's value is a credential: never logged, output or put in a reason.
  assert.ok(!JSON.stringify([report.logs, report.progress, report.result, report.outputs]).includes('csrf-SYNTHETIC-ctfs-7Qm2'));
  assert.ok(!report.logs.some((l) => l.includes('csrftoken')));
});

test('without the csrftoken cookie: signed out, nothing sent, the value never needed', async () => {
  for (const cookies of [{}, { csrftoken: '' }, { other: 'csrf-SYNTHETIC-x' }]) {
    const report = await runPackage(pkg, { setup: { page: { cookies } } });
    assert.deepEqual([report.result.outcome, report.result.reason], ['signed_out', "CTFS's csrftoken cookie isn't set: sign in to CTFS again, then run again"], JSON.stringify(cookies));
    assert.deepEqual(report.requests, []);
    assert.deepEqual(report.outputs, {});
    assert.deepEqual(report.logs, ["CTFS's csrftoken cookie isn't set in this tab: nothing was sent"]);
  }
  // Without the profile too, the profile is said first: a signed-out tab holds neither.
  const neither = await runPackage(pkg, { setup: { page: { session_storage: {}, cookies: {} } } });
  assert.deepEqual([neither.result.outcome, neither.result.reason], ['failed', 'Open your Account Summary on CTFS, then run again']);
  assert.deepEqual(neither.requests, []);
});

test("signed out only from CTFS's own answers", async () => {
  for (const [answer, outcome, reason] of [
    [{ status: 401 }, 'signed_out', 'CTFS wants you to sign in'],
    [{ status: 200, body: '<!doctype html><p>Sign in</p>', type: 'text/html' }, 'signed_out', 'CTFS answered with its sign-in page'],
  ]) {
    const report = await runPackage(pkg, { site: site(() => answer) });
    assert.equal(report.result.outcome, outcome);
    assert.equal(report.result.reason, reason);
    assert.deepEqual(report.outputs.transactions, undefined);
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

test('without a last import, every billing period; rows any category lists, once', async () => {
  const report = await runPackage(pkg, {
    setup: { since: undefined, ...holding({ registeredCards: [{ transientReference: A, maskedCardNbr: '************4417' }, { transientReference: 'ctfs-tr-SYNTHETIC-x', maskedCardNbr: '************0001' }] }) },
    site: site((url, body) => {
      if (url === DATES && body.transientReference !== A) return { status: 200, body: {} };
      if (url === TXNS && body.transientReference !== A) return { status: 200, body: {} };
      if (url === TXNS && body.statementDate === '2026-08-14') return { status: 200, body: { transactions: [{ type: 'FEE', referenceNumber: '1', merchant: 'ANNUAL FEE', amount: 'x' }, { referenceNumber: '2' }, { merchant: 'no reference' }] } };
      if (url === STATEMENT && body.statementDate === '2026-08-14') return { status: 200, body: {} };
      return undefined;
    }),
  });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(report.outputs.accounts.map((a) => [a.account_id, a.name]), [['4417', 'Mastercard (****4417)'], ['0001', 'Mastercard (****0001)']]);
  const ids = report.outputs.transactions.map((t) => t.canonical_id);
  assert.ok(ids.includes('ctfs_71830187'), 'the adjustment before the old import is in');
  const fee = report.outputs.transactions.find((t) => t.canonical_id === 'ctfs_1');
  assert.deepEqual([fee.activity_type, fee.sub_type, fee.amount, fee.date], ['FEE', 'FEE', '0.00', '']);
  const bare = report.outputs.transactions.find((t) => t.canonical_id === 'ctfs_2');
  assert.deepEqual([bare.activity_type, bare.sub_type, bare.description], ['', null, '']);
  assert.equal(report.logs.filter((l) => l.startsWith('no statement')).length, 2);
});

test("a purchase's or refund's place is CTFS's city and province, when it states both; a payment's never", async () => {
  const report = await runPackage(pkg, {
    site: site((url, body) => {
      if (url === TXNS && body.transientReference === A && body.category === 'POSTED') {
        return { status: 200, body: { transactions: [
          { type: 'PURCHASE', referenceNumber: 'p1', merchant: 'SYNTHETIC CAFE', merchantCity: ' MONTREAL ', merchantStateProv: 'QC', amount: 4.5, postedDate: '2026-11-20' },
          { type: 'PURCHASE', referenceNumber: 'p2', merchant: 'SYNTHETIC KIOSK', merchantCity: 'MONTREAL', amount: 2, postedDate: '2026-11-20' },
          { type: 'PURCHASE', referenceNumber: 'p3', merchant: 'SYNTHETIC SHOP', merchantCity: ' ', merchantStateProv: 'QC', amount: 3, postedDate: '2026-11-20' },
          { type: 'PAYMENT', referenceNumber: 'p4', merchant: 'PAYMENT THANK YOU', merchantCity: 'WEB', merchantStateProv: 'ON', amount: -50, postedDate: '2026-11-20' },
        ] } };
      }
      return undefined;
    }),
  });
  const place = (id) => report.outputs.transactions.find((t) => t.canonical_id === `ctfs_${id}`).place ?? null;
  assert.deepEqual(['p1', 'p2', 'p3', 'p4'].map(place), ['MONTREAL, QC', null, null, null]);
  // The descriptions are as before.
  assert.equal(report.outputs.transactions.find((t) => t.canonical_id === 'ctfs_p1').description, 'SYNTHETIC CAFE ( MONTREAL , QC)');
  // The harness's pages: a purchase stating its city and province, one stating neither, a refund and a payment.
  const run = await runPackage(pkg);
  const byId = Object.fromEntries(run.outputs.transactions.map((t) => [t.canonical_id, t.place ?? null]));
  assert.deepEqual([byId.ctfs_71830442, byId.ctfs_71830477, byId.ctfs_71830288, byId.ctfs_71830301, byId.ctfs_71830410], ['GUELPH, ON', 'GUELPH, ON', 'GUELPH, ON', null, null]);
  assert.ok(run.outputs.transactions.every((t) => !('place_country' in t)), 'CTFS states no country');
});
