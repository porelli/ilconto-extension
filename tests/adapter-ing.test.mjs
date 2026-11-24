// SPDX-License-Identifier: AGPL-3.0-or-later
// The ING Australia adapter (adapters/ilconto.ing-au, ADR-1003) beyond its
// synthetic run: the signature made in the page, the export's form, its CSV,
// and how it ends when the session or the site isn't as it expects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { ADAPTERS, json, runAdapter, text } from './helpers/adapter-harness.mjs';

const DIR = path.join(ADAPTERS, 'ilconto.ing-au');
const DASHBOARD = '/api/Dashboard/Service/DashboardService.svc/json/Dashboard/loaddashboard';
const EXPORT = '/api/ExportTransactions/Service/ExportTransactionsService.svc/json/ExportTransactions/ExportTransactions';
const TOKEN = 'ing.SYNTHETIC-token-2b7e41f09c3d';
const HEADER = 'Date,Description,Credit,Debit,Balance\n';
const on = (pathname, answer) => (method, url, body) => (url.pathname === pathname ? answer(body) : undefined);
const onExport = (number, answer) => (method, url, body) => (url.pathname === EXPORT && new URLSearchParams(body).get('AccountNumber') === number ? answer(body) : undefined);
const csv = (rows) => text(HEADER + rows.join('\n'), 200, 'text/csv');

test("the dashboard call carries the page's token and its signature of the body; the export, the token in its form", async () => {
  const seen = [];
  await runAdapter(DIR, { answer: (method, url, body, headers) => { seen.push({ path: url.pathname, body, headers }); } });
  const dashboard = seen.find((s) => s.path === DASHBOARD);
  assert.equal(dashboard.body, '{}');
  assert.equal(dashboard.headers['x-authtoken'], TOKEN);
  assert.match(dashboard.headers['x-messagesignature'], /^ing\.SYNTHETIC-signature-[0-9a-f]+$/);
  const exports = seen.filter((s) => s.path === EXPORT);
  assert.deepEqual(exports.map((e) => new URLSearchParams(e.body).get('AccountNumber')), ['00001111', '00002222']);
  const form = new URLSearchParams(exports[0].body);
  assert.equal(form.get('X-AuthToken'), TOKEN);
  assert.equal(form.get('Format'), 'csv');
  assert.equal(form.get('FilterStartDate'), '');
  assert.equal(exports[0].headers['content-type'], 'application/x-www-form-urlencoded');
});

const FIELD = `var input = document.createElement('input');
input.setAttribute('name', 'X-AuthToken');
input.value = 'ing.SYNTHETIC-field-token-77';
document.documentElement.appendChild(input);`;
const STORE = `var store = document.createElement('ing-key-store');
store.signMessage = function (m) { return 'ing.SYNTHETIC-signature-' + m.length; };
document.documentElement.appendChild(store);`;

// The page's clock runs fast, so the wait for its session ends at once.
const FAST = 'var t = Date.now(); Date.now = function () { t += 20000; return t; };\n';

test('without a token in the page, or without its key store, after the wait it asks to sign in', async () => {
  for (const pageSource of ['', FIELD, STORE]) {
    const report = await runAdapter(DIR, { pageSource: FAST + pageSource });
    assert.equal(report.result.outcome, 'signed_out');
    assert.equal(report.result.reason, 'the ING page holds no session');
    assert.deepEqual(report.requests, []);
  }
});

test('the run waits for the app, loaded again in the run\'s tab, to hold its session and key', async () => {
  // The token comes first, the key store a little later, as the app starts.
  const pageSource = `setTimeout(function () {
  var globals = document.createElement('ing-globals');
  globals.client = { token: 'ing.SYNTHETIC-late-token-31' };
  document.documentElement.appendChild(globals);
}, 150);
setTimeout(function () { ${STORE} }, 350);`;
  const seen = [];
  const report = await runAdapter(DIR, { pageSource, answer: (m, url, body, headers) => { seen.push(headers['x-authtoken'] ?? new URLSearchParams(body).get('X-AuthToken')); } });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual([...new Set(seen)], ['ing.SYNTHETIC-late-token-31']);
});

test('the token from its form field when <ing-globals> has none', async () => {
  const seen = [];
  const report = await runAdapter(DIR, { pageSource: FIELD + STORE, answer: (m, url, body, headers) => { seen.push(headers['x-authtoken'] ?? new URLSearchParams(body).get('X-AuthToken')); } });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual([...new Set(seen)], ['ing.SYNTHETIC-field-token-77']);
});

test('the export asks the page for its token again, and stops when the session is gone', async () => {
  // A page whose session ends after the dashboard: its token goes.
  const pageSource = `${FAST}${STORE}
var globals = document.createElement('ing-globals');
var reads = 0;
globals.client = { get token() { reads += 1; return reads === 1 ? 'ing.SYNTHETIC-once-token-01' : null; } };
document.documentElement.appendChild(globals);`;
  const report = await runAdapter(DIR, { pageSource });
  assert.equal(report.result.outcome, 'signed_out');
  assert.deepEqual(report.requests.map((r) => new URL(r.url).pathname), [DASHBOARD]);
  assert.equal(report.outputs.accounts.length, 2);
});

test('a refused session, a page instead of JSON or an export answering with the sign-in page end the run signed out', async () => {
  for (const answer of [on(DASHBOARD, () => json({}, 401)), on(DASHBOARD, () => text('<html></html>', 200, 'text/html')), on(EXPORT, () => text('<html>Log in</html>', 200, 'text/html')), on(EXPORT, () => text('', 403))]) {
    const report = await runAdapter(DIR, { answer });
    assert.equal(report.result.outcome, 'signed_out');
  }
});

test('a dashboard without its result, or a changed CSV, is a changed site', async () => {
  const cases = [
    [on(DASHBOARD, () => json({ Result: false })), "ING's dashboard didn't answer"],
    [on(EXPORT, () => text('Date,Text,Amount\n01/01/2026,x,1')), 'the transaction export has another header'],
    [on(EXPORT, () => csv(['2026-01-01,x,1.00,,1.00'])), 'the transaction export has another date format'],
    [on(EXPORT, () => csv(['01/01/2026,x,,,1.00'])), 'the transaction export has another amount format'],
    [on(EXPORT, () => csv(['01/01/2026,x,abc,,1.00'])), 'the transaction export has another amount format'],
    [on(EXPORT, () => csv(['01/01/2026,x,1.00,,abc'])), 'the transaction export has another amount format'],
  ];
  for (const [answer, reason] of cases) {
    const report = await runAdapter(DIR, { answer });
    assert.equal(report.result.outcome, 'site_changed', reason);
    assert.equal(report.result.reason, reason);
  }
});

test("ING's error page, a failed export and a broken running balance fail that account only", async () => {
  const errorPage = await runAdapter(DIR, { answer: onExport('00001111', () => text('<p>The server encountered an error processing the request.</p>', 400, 'text/html')) });
  assert.equal(errorPage.result.outcome, 'partial');
  assert.deepEqual(errorPage.result.accounts.map((a) => a.reason), ['ING answered with its error page; try again later']);
  const failed = await runAdapter(DIR, { answer: onExport('00002222', () => text('busy', 500)) });
  assert.deepEqual(failed.result.accounts.map((a) => a.reason), ['its export answered 500']);
  assert.deepEqual([...new Set(failed.outputs.transactions.map((t) => t.account_id))], ['1111-d6326329']);
  const broken = await runAdapter(DIR, { answer: onExport('00002222', () => csv(['31/10/2026,Interest,1.00,,99.00', '15/10/2026,Opening,10.00,,10.00', '14/10/2026,No balance,1.00,,'])) });
  assert.deepEqual(broken.result.accounts.map((a) => a.reason), ["1 rows don't follow the running balance; some history may be missing"]);
});

test('the CSV: quotes, doubled quotes, an empty export, rows of one day kept apart; the whole history without a last import', async () => {
  const report = await runAdapter(DIR, {
    since: undefined,
    answer: (method, url, body) => {
      if (url.pathname !== EXPORT) return undefined;
      if (new URLSearchParams(body).get('AccountNumber') === '00002222') return text('');
      return csv(['02/01/2026,"Say ""hi"", twice",,5.00,10.00', '02/01/2026,"Say ""hi"", twice",,5.00,10.00', '01/01/2025,Old,15.00,,15.00']);
    },
  });
  const rows = report.outputs.transactions;
  assert.deepEqual(rows.map((r) => r.description), ['Old', 'Say "hi", twice', 'Say "hi", twice']);
  assert.deepEqual(rows.map((r) => r.canonical_id), ['ing_1111_20250101_1500_1500', 'ing_1111_20260102_-500_1000', 'ing_1111_20260102_-500_1000_2']);
  assert.equal(report.result.outcome, 'partial'); // the second row doesn't follow from the first
});

test('accounts: kinds by product, names without one, no balance when ING gives none', async () => {
  const dashboard = { Result: true, Response: { Categories: [{ Accounts: [
    { AccountNumber: '1', ProductName: 'Home Loan' }, { AccountNumber: '2', ProductName: 'Credit Card' },
    { AccountNumber: '3', ProductName: 'Super' }, { AccountNumber: '4' },
  ] }, {}] } };
  const report = await runAdapter(DIR, { answer: (m, url) => (url.pathname === DASHBOARD ? json(dashboard) : url.pathname === EXPORT ? text('') : undefined) });
  assert.deepEqual(report.outputs.accounts.map((a) => [a.name, a.kind]), [['Home Loan 1', 'loan'], ['Credit Card 2', 'credit_card'], ['Super 3', 'other'], ['Account 4', 'other']]);
  assert.equal(report.outputs.balances, undefined);
  const empty = await runAdapter(DIR, { answer: on(DASHBOARD, () => json({ Result: true })) });
  assert.deepEqual(empty.outputs.accounts, []);
});

test('an export that fails to send fails that account', async () => {
  const report = await runAdapter(DIR, { answer: onExport('00001111', () => { throw new TypeError('network down'); }) });
  assert.deepEqual(report.result.accounts.map((a) => a.reason), ['network down']);
});
