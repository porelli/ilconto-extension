// SPDX-License-Identifier: AGPL-3.0-or-later
// The BIL adapter (adapters/bil) beyond its synthetic run: what it sends,
// and how it ends when the session or the site isn't as it expects. Its
// site's run is a full one (statements saved and read, its expected.json);
// these run from a last import, 2026-10-01, unless they say otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { ADAPTERS, adapterAt, json, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'bil');
const KEY = 'oidc.user:https://external-sso-prd.bil.com/realms/customer:bilnet';
const ACCOUNTS = '/ms/t24-account-ms/accounts';
const EUR = `${ACCOUNTS}/0f3c2a10-0000-4000-8000-00000000e001/transactions`;
const USD = `${ACCOUNTS}/0f3c2a10-0000-4000-8000-00000000u002/transactions`;
const on = (pathname, answer) => (method, url) => (url.pathname === pathname ? answer(url) : undefined);
/** A run from the last import of 2026-10-01 (`since: undefined` for a full one). */
const run = (options = {}) => runAdapter(DIR, { since: '2026-10-01', ...options });
const row = (id, extra = {}) => ({ id, date: '2026-11-02', valueDate: '2026-11-02', label: 'Charge', amount: -1, currency: 'EUR', type: 'Charge', structuredInformation: {}, ...extra });

test("every request takes the page's access token as a Bearer token", async () => {
  const seen = [];
  await run({ answer: (method, url, body, headers) => { seen.push({ method, path: url.pathname, headers }); } });
  assert.ok(seen.length >= 4);
  for (const s of seen) {
    assert.equal(s.method, 'GET');
    assert.equal(s.headers.authorization, 'Bearer bil.SYNTHETIC-access-3f9a7c1e');
    assert.equal(s.headers.accept, 'application/json');
  }
});

test('without a session in the page, one that is not JSON, or one without a token, it asks to sign in', async () => {
  for (const session of [{}, { [KEY]: 'not json' }, { [KEY]: '{"refresh_token":"x"}' }, { [KEY]: '{"access_token":""}' }]) {
    const report = await run({ setup: { session_storage: session } });
    assert.equal(report.result.outcome, 'signed_out');
    assert.equal(report.result.reason, 'the BILnet page holds no session');
    assert.deepEqual(report.requests, []);
  }
});

const RENEW = 'open or reload BILnet so it renews your sign-in, then run it again';

test('a session refused twice ends the run signed out, at the accounts or later; once is tried again', async () => {
  for (const status of [401, 403]) {
    const report = await run({ answer: on(ACCOUNTS, () => json({}, status)) });
    assert.equal(report.result.outcome, 'signed_out');
    assert.equal(report.result.reason, `BILnet refused the session: ${RENEW}`);
    assert.equal(report.requests.filter((r) => new URL(r.url).pathname === ACCOUNTS).length, 2);
  }
  const later = await run({ answer: on(USD, () => json({}, 401)) });
  assert.equal(later.result.outcome, 'signed_out');
  let first = true;
  const once = await run({ answer: on(ACCOUNTS, () => { if (first) { first = false; return json({}, 401); } return undefined; }) });
  assert.equal(once.result.outcome, 'complete');
  assert.equal(once.outputs.accounts.length, 2);
});

test('a token already expired ends the run at once, asking to reload the page', async () => {
  const expired = { [KEY]: JSON.stringify({ access_token: 'bil.SYNTHETIC-access-old', expires_at: 1763500000 }) };
  const report = await run({ setup: { session_storage: expired } });
  assert.equal(report.result.outcome, 'signed_out');
  assert.equal(report.result.reason, `your BILnet sign-in has expired: ${RENEW}`);
  assert.deepEqual(report.requests, []);
  const forever = await run({ setup: { session_storage: { [KEY]: JSON.stringify({ access_token: 'bil.SYNTHETIC-access-x' }) } } });
  assert.equal(forever.result.outcome, 'complete');
});

test('a sign-in page instead of JSON ends the run signed out', async () => {
  const report = await run({ answer: on(EUR, () => text('<!doctype html><title>BILnet</title>', 200, 'text/html')) });
  assert.equal(report.result.outcome, 'signed_out');
  assert.equal(report.result.reason, `BILnet answered with its sign-in page: ${RENEW}`);
});

test("one account's failed history fails that account only", async () => {
  const report = await run({ answer: on(EUR, () => text('oops', 500)) });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '0f3c2a10-0000-4000-8000-00000000e001', reason: `${EUR.replace('/ms', '')} answered 500` }]);
  assert.deepEqual([...new Set(report.outputs.transactions.map((t) => t.account_id))], ['0f3c2a10-0000-4000-8000-00000000u002']);
});

test('a repeated page stops the paging and fails that account, keeping what it read', async () => {
  const page = { data: [row('SYN-LOOP')], page: { totalPages: 5 } };
  const report = await run({ answer: on(EUR, () => json(page)) });
  assert.equal(report.requests.filter((r) => r.url.includes('00000000e001/transactions')).length, 2);
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '0f3c2a10-0000-4000-8000-00000000e001', reason: "BILnet repeated a page of its history, so the rest of it wasn't read" }]);
  assert.deepEqual(report.outputs.transactions.filter((t) => t.account_id.endsWith('e001')).map((t) => t.canonical_id), ['bil_SYN-LOOP']);
});

test('the paging stops at its limit', async () => {
  let n = 0;
  const report = await run({
    answer: on(EUR, () => { n += 1; return json({ data: [row(`SYN-P${n}`)], page: { totalPages: 1000 } }); }),
  });
  assert.equal(n, 400);
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '0f3c2a10-0000-4000-8000-00000000e001', reason: "its history is longer than 400 pages; the rest wasn't read" }]);
});

test('without a last import it reads every page, with no date filter', async () => {
  const urls = [];
  const report = await run({
    since: undefined,
    answer: (m, url) => {
      urls.push(url.search);
      if (url.pathname === EUR || url.pathname === USD) return json({ data: [row(`SYN-${url.pathname.slice(-20, -13)}`, { date: '2019-03-04' })], page: { totalPages: 1 } });
      return undefined;
    },
  });
  assert.ok(urls.filter((u) => u.includes('page=')).every((u) => !u.includes('fromDate')));
  // The API's rows (the statements' are the site's, read after them).
  const api = report.outputs.transactions.filter((t) => !t.canonical_id.startsWith('bil_pdf_'));
  assert.equal(api.length, 2);
  assert.equal(api[0].date, '2019-03-04');
});

test('rows: before the last import left out, without an amount left out and said, details in order, the account currency by default', async () => {
  const rows = [
    row('A', { label: 'Payment order', structuredInformation: { Beneficiary: ' SYN PAYEE ', Communication: 'Ref 1' } }),
    row('B', { label: 'CREDIT', structuredInformation: { Remitter: 'SYN PAYER', Communication: '  ' }, currency: undefined, type: undefined }),
    row('C', { label: 'TRANSFER', structuredInformation: { Communication: 'TRANSFER' } }),
    row('D', { label: undefined, structuredInformation: undefined, date: undefined }),
    row('E', { amount: '12.00' }),
    row('F', { date: '2026-09-30' }),
  ];
  const report = await run({ answer: on(EUR, () => json({ data: rows, page: { totalPages: 1 } })) });
  const got = Object.fromEntries(report.outputs.transactions.filter((t) => t.account_id.endsWith('e001')).map((t) => [t.canonical_id, t]));
  assert.equal(got.bil_A.description, 'Payment order · SYN PAYEE · Ref 1');
  assert.deepEqual([got.bil_B.description, got.bil_B.currency, got.bil_B.activity_type], ['CREDIT · SYN PAYER', 'EUR', '']);
  assert.equal(got.bil_C.description, 'TRANSFER');
  assert.equal(got.bil_E, undefined);
  assert.equal(got.bil_F, undefined);
  assert.equal(got.bil_D, undefined, 'a row without a date is before any last import');
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '0f3c2a10-0000-4000-8000-00000000e001', reason: 'a transaction without an amount, left out' }]);
  const two = await run({ answer: on(EUR, () => json({ data: [row('X', { amount: null }), row('Y', { amount: Number.NaN })], page: { totalPages: 1 } })) });
  assert.match(two.result.accounts[0].reason, /^2 transactions without an amount/);
});

test('accounts: named by their own label, then the bank\'s, then the title; kinds by category; balances without a number left out', async () => {
  const base = { iban: 'LU00 0000 0000 0000 9999', currency: 'EUR', balanceUpdate: null };
  const data = [
    { ...base, resourceId: 'a1', customLabel: 'Mine', label: 'Current account', category: 'SAVING', balance: 1 },
    { ...base, resourceId: 'a2', label: 'Notice', category: 'NOTICE', balance: 'n/a' },
    { ...base, resourceId: 'a3', accountTitle: 'Title', category: 'INVEST' },
    { ...base, resourceId: 'a4', category: 'VOSTRO', iban: undefined },
    { label: 'no id' },
    null,
  ];
  const report = await run({ answer: (m, url) => (url.pathname === ACCOUNTS ? json({ data }) : json({ data: [], page: { totalPages: 0 } })) });
  assert.deepEqual(report.outputs.accounts.map((a) => [a.name, a.kind]), [['Mine 9999', 'savings'], ['Notice 9999', 'savings'], ['Title 9999', 'investment'], ['Account', 'other']]);
  assert.deepEqual(report.outputs.balances, [{ institution_name: 'BIL', account_id: 'a1', source: 'bil', date: '2026-11-20', amount: '1.00', currency: 'EUR' }]);
  assert.equal(report.outputs.transactions, undefined);
  const none = await run({ answer: on(ACCOUNTS, () => json({})) });
  assert.deepEqual(none.outputs.accounts, []);
  assert.equal(none.outputs.balances, undefined);
});

test('a history page without a list reads as empty', async () => {
  const report = await run({ answer: on(EUR, () => json({ page: {} })) });
  assert.equal(report.outputs.transactions.filter((t) => t.account_id.endsWith('e001')).length, 0);
  assert.equal(report.result.outcome, 'complete');
});

test('an answer that is not JSON fails the run', async () => {
  const report = await run({ answer: on(ACCOUNTS, () => text('{nope')) });
  assert.equal(report.result.outcome, 'failed');
});

// A full run (no last import): the statements that reach further back than the API.
const SEARCH = '/ms/dms-services/dms-api/v1/customers/documents/bilnet/search';
const STREAM = /^\/ms\/dms-services\/dms-api\/v1\/resources\/documents\/([^/]+)\/versions\/current\/contents\/content\/stream$/;
const EUR_IBAN = 'LU280019400644750000';
const USD_IBAN = 'LU120019400644750001';
const doc = (gduid, type, iban, issueDate, extra = {}) => ({
  archivingReference: { gduid, mainAssociationId: iban, documentType: { value: type }, title: `${type}_20220930@SYNTHETIC`, issueDate, ...extra.ref },
  customerViewDetails: { refNumber: 'refNumber' in extra ? extra.refNumber : '1', currencyIso: extra.currency ?? null },
});
const DOCS = [
  doc('g-e1', 'BIL504', EUR_IBAN, '2016-02-29T00:00:00Z'),
  doc('g-e2', 'BIL504', EUR_IBAN, '2016-03-31T00:00:00Z'),
  doc('g-e3', 'BIL504', EUR_IBAN, '2026-10-31T00:00:00Z'), // the first on or after the API's first transaction: saved, its earlier rows fill the gap
  doc('g-e4', 'BIL504', EUR_IBAN, '2026-11-30T00:00:00Z'), // later: not saved
  doc('g-u1', 'BIL504', USD_IBAN, null, { ref: { title: 'BIL504_20170428@SYNTHETIC' } }), // its day from its title
  doc('g-c1', 'BIL877_HISTO', EUR_IBAN, '2016-05-20T00:00:00Z', { refNumber: 'MASTERCARD GOLD ...4321', currency: 'eur' }),
  doc('g-c2', 'BIL877', EUR_IBAN, '2016-06-20T00:00:00Z', { refNumber: 'MASTERCARD GOLD ...4321', currency: 'n/a' }),
  doc('g-p1', 'BIL802_HISTO', EUR_IBAN, '2018-04-03T00:00:00Z'), // a portfolio report: not saved (it holds the current accounts only)
  doc('g-x1', 'BIL897', EUR_IBAN, '2019-01-01T00:00:00Z'), // a statement of fees: not saved
  doc('g-x2', 'BIL504', 'LU000000000000000000', '2016-01-31T00:00:00Z'), // no listed account
  doc(null, 'BIL504', EUR_IBAN, '2016-01-31T00:00:00Z'), // no id
  doc('g-x3', 'BIL504', EUR_IBAN, null, { ref: { title: 'untitled', creationDate: 'soon' } }), // no day
  doc('g-x4', 'BIL504', EUR_IBAN, null, { ref: { title: 'untitled', creationDate: '2016-01-15T00:00:00Z' } }), // its creation day
];
const history = { data: [row('SYN-F1', { date: '2026-10-02' })], page: { totalPages: 1 } };
function full(overrides = {}) {
  const seen = { searches: [], downloads: [] };
  const answer = (method, url, body, headers) => {
    if (overrides.answer) { const a = overrides.answer(method, url, body, headers); if (a !== undefined) return a; }
    if (url.pathname === EUR || url.pathname === USD) return json(history);
    if (url.pathname === SEARCH) {
      seen.searches.push({ method, page: url.searchParams.get('page'), body: JSON.parse(body), headers });
      const page = Number(url.searchParams.get('page'));
      const docs = overrides.docs ?? DOCS;
      return json({ data: { documentInformation: page === 0 ? docs.slice(0, 6) : docs.slice(6) }, page: { totalPages: 2 } });
    }
    const m = STREAM.exec(url.pathname);
    if (m) { seen.downloads.push({ gduid: m[1], headers }); return text('%PDF-1.4 synthetic statement', 200, 'application/pdf'); }
    return undefined;
  };
  // A runner that reads no PDFs (these statements are no PDFs): saved as files only.
  return { seen, options: { since: undefined, answer, pdf: null } };
}

test('a full run saves the statements older than the API and card statements, no portfolio report', async () => {
  const { seen, options } = full();
  const report = await run(options);
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(seen.searches.map((s) => [s.method, s.page]), [['POST', '0'], ['POST', '1']]);
  assert.deepEqual(seen.searches[0].body, { bilNetSearchCriteriaList: [], onlyUnread: false, includeArchived: true, content: '' });
  assert.equal(seen.searches[0].headers.authorization, 'Bearer bil.SYNTHETIC-access-3f9a7c1e');
  assert.deepEqual(seen.downloads.map((d) => d.gduid).sort(), ['g-c1', 'g-c2', 'g-e1', 'g-e2', 'g-e3', 'g-u1', 'g-x4']);
  for (const d of seen.downloads) assert.equal(d.headers.authorization, 'Bearer bil.SYNTHETIC-access-3f9a7c1e');
  // Without the page's cookies: BIL's API answers CORS only without them (ADR-1002, amendment of 2026-11-27).
  const api = report.requests.filter((r) => r.url.startsWith('https://api.bilnet.lu.bil.com/'));
  assert.ok(api.length > 0 && api.every((r) => r.credentials === 'omit'));
  const eur = '0f3c2a10-0000-4000-8000-00000000e001';
  const extra = report.outputs.accounts.filter((a) => a.account_id.startsWith(`${eur}-`));
  assert.deepEqual(extra.map((a) => [a.account_id.slice(eur.length + 1), a.name, a.kind, a.currency]), [
    ['card-4321', 'MASTERCARD GOLD 4321', 'credit_card', 'EUR'],
  ]);
  const st = report.outputs.statements.map((s) => [s.account_id.replace(eur, 'EUR').replace('0f3c2a10-0000-4000-8000-00000000u002', 'USD'), s.period_start ?? null, s.period_end]);
  assert.deepEqual(st.sort((a, b) => (`${a[0]}${a[2]}` < `${b[0]}${b[2]}` ? -1 : 1)), [
    ['EUR-card-4321', null, '2016-05-20'],
    ['EUR-card-4321', '2016-05-21', '2016-06-20'],
    ['EUR', null, '2016-01-15'],
    ['EUR', '2016-01-16', '2016-02-29'],
    ['EUR', '2016-03-01', '2016-03-31'],
    ['EUR', '2016-04-01', '2026-10-31'],
    ['USD', null, '2017-04-28'],
  ]);
  assert.ok(report.outputs.statements.every((s) => typeof s.file === 'string' && s.source === 'bil' && s.institution_name === 'BIL'));
});

test('a run from a last import reads no documents', async () => {
  const report = await run();
  assert.ok(!report.requests.some((r) => r.url.includes('/dms-services/')));
  assert.equal(report.outputs.statements, undefined);
});

test("a statement that can't be saved fails its account, keeping the ones before it", async () => {
  const { options } = full({ answer: (m, url) => (url.pathname.includes('/g-e2/') ? text('nope', 500) : undefined) });
  const report = await run(options);
  assert.equal(report.result.outcome, 'partial');
  const eur = '0f3c2a10-0000-4000-8000-00000000e001';
  assert.deepEqual(report.result.accounts.map((a) => a.account_id), [eur]);
  assert.match(report.result.accounts[0].reason, /^a statement couldn't be saved/);
  assert.deepEqual(report.outputs.statements.filter((s) => s.account_id === eur).map((s) => s.period_end), ['2016-01-15', '2016-02-29']);
});

test('documents without a list, a card without its digits, an account with no transactions', async () => {
  const { options } = full({
    docs: [doc('g-z1', 'BIL877', USD_IBAN, '2016-05-20T00:00:00Z', { refNumber: undefined }), doc('g-z2', 'BIL504', USD_IBAN, '2025-01-31T00:00:00Z')],
    answer: (m, url) => (url.pathname === USD ? json({ data: [], page: { totalPages: 0 } }) : undefined),
  });
  const report = await run(options);
  const usd = '0f3c2a10-0000-4000-8000-00000000u002';
  assert.deepEqual(report.outputs.accounts.filter((a) => a.account_id.startsWith(`${usd}-`)).map((a) => [a.name, a.currency]), [['Card card', 'USD']]);
  // No transaction from the API: every statement of the account is saved.
  assert.deepEqual(report.outputs.statements.filter((s) => s.account_id === usd).map((s) => s.period_end), ['2025-01-31']);
  const empty = full({ answer: (m, url) => (url.pathname === SEARCH ? json({}) : undefined) });
  const none = await run(empty.options);
  assert.equal(none.outputs.statements, undefined);
  assert.equal(none.result.outcome, 'complete');
});

// The site's statements are real synthetic PDFs (tests/fixtures/bil-statements.mjs), read by the extension's reader.
const NO_READER = "this runner reads no PDFs: BIL's statements are saved as files only, unread";
const EUR_ID = '0f3c2a10-0000-4000-8000-00000000e001';

test('a runner that reads no PDFs saves the statements as files only, says so once, and fails no account', async () => {
  const report = await run({ since: undefined, pdf: null });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(report.result.accounts, []);
  assert.equal(report.outputs.statements.length, 4);
  assert.ok(report.outputs.transactions.every((t) => !t.canonical_id.startsWith('bil_pdf_')));
  assert.deepEqual(report.outputs.balances.map((b) => b.date), ['2026-11-19', '2026-11-19'], 'no statement balance');
  assert.equal(report.logs.filter((l) => l === NO_READER).length, 1);
  assert.ok(!report.logs.some((l) => /read from statements/.test(l)));
  // Without the capability there is no ctx.pdf, and the run is the same.
  const raw = JSON.parse(JSON.stringify(adapterAt(DIR).raw));
  delete raw.capabilities.pdf;
  const without = await run({ since: undefined, manifest: raw });
  assert.deepEqual([without.result, without.outputs, without.logs], [report.result, report.outputs, report.logs]);
  // A run that saves no statement has nothing to say about them.
  const none = await run({ since: undefined, pdf: null, answer: (m, url) => (url.pathname === SEARCH ? json({ data: { documentInformation: [] }, page: { totalPages: 1 } }) : undefined) });
  assert.ok(!none.logs.includes(NO_READER));
});

test("a statement the reader can't read fails its account only; the others are read", async () => {
  const report = await run({ since: undefined, answer: (m, url) => (url.pathname.includes('/syn-gduid-e2/') ? text('%PDF-1.4 not a synthetic statement', 200, 'application/pdf') : undefined) });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts.map((a) => a.account_id), [EUR_ID]);
  assert.match(report.result.accounts[0].reason, /^the statement of 2026-09-30 couldn't be read \(.+\); a statement is missing before the one of 2026-10-31$/);
  const read = report.outputs.transactions.filter((t) => t.canonical_id.startsWith('bil_pdf_')).map((t) => t.canonical_id);
  assert.ok(read.includes('bil_pdf_syn-gduid-e1_1') && read.includes('bil_pdf_syn-gduid-c1_payment'));
  assert.ok(!read.some((id) => id.startsWith('bil_pdf_syn-gduid-e2_')));
  assert.ok(!report.logs.includes(NO_READER));
});

test("BILnet's own writes it doesn't need are listed as known page writes: blocked, and failing no run", async () => {
  const { createRequire } = await import('node:module');
  const runtime = createRequire(import.meta.url)('./helpers/ilconto-runtime.cjs');
  const manifest = runtime.readManifest(JSON.parse((await import('node:fs')).readFileSync(path.join(DIR, 'adapter.json'), 'utf8')));
  const note = (method, url) => runtime.knownPageWrite(manifest, method, url)?.note;
  assert.equal(note('POST', 'https://bilnet.lu.bil.com/rb_3a9f?t=1'), "BILnet's own monitoring beacon, not needed, blocked");
  assert.equal(note('POST', 'https://api.bilnet.lu.bil.com/ms/payment-ms/payments/search'), "BILnet's page searching payments, not needed by the adapter, blocked");
  // Its own documents search is a declared write, never one of them.
  assert.equal(note('POST', 'https://api.bilnet.lu.bil.com/ms/dms-services/dms-api/v1/customers/documents/bilnet/search'), undefined);
  assert.equal(note('POST', 'https://bilnet.lu.bil.com/other'), undefined);
});
