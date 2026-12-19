// BMO's adapter (adapters/bmo, ADR-1003) beyond its harness run: each
// request signed in the page with the app's own key (DPoP, RFC 9449), the
// session read from the app's own requests, its windows and statements, and
// how it ends when the site signs out, changes or fails.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapterPackage, answering, runPackage } from './helpers/harness-x3a.mjs';
import { bmoKey, bmoPage } from './helpers/pages.mjs';
import { STATEMENTS } from './fixtures/bmo-statements.mjs';
import { statementPdf } from './helpers/pdf.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';

const pkg = adapterPackage('bmo');
const ORIGIN = 'https://www1.bmo.com';
const ENTITLEMENTS = `${ORIGIN}/api/cdb/customer-access-entitlement/accounts/entitlements`;
const DETAILS = `${ORIGIN}/api/cdb/current-account/accountdetails/getBankAccountDetails`;
const ACCESS = `${ORIGIN}/api/cdb/document-services/estatements/getEStatementsEncryptedData`;
const TOKEN = 'at-synthetic-Rk8sQ2vLm4Xn7Tp1Wc9Za3';

const b64u = (bytes) => Buffer.from(bytes).toString('base64url');
const unb64u = (text) => JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
const ok = (name, body) => ({ status: 200, body: { [name]: { HdrRs: { callStatus: 'Success' }, BodyRs: body } } });
const details = (body) => body && body.GetBankAccountDetailsRq && body.GetBankAccountDetailsRq.BodyRq;
const CLOSED = { account_id: '0451 9903-604', reason: 'BMO: Account history is not available; its statements were saved as files' };
const run = async (options = {}) => runPackage(pkg, { pageGlobals: await bmoPage(options.page), ...options });
const NO_READER = "this runner reads no PDFs: BMO's statements are saved as files only, unread";
/** December's statement as BMO sends it: a synthetic PDF of its lines. */
const DECEMBER = Buffer.from(statementPdf(STATEMENTS['2025-12-15'])).toString();
/** The closed account's failure when its statements were read. */
const READ = { ...CLOSED, reason: `${CLOSED.reason} and read` };
/** A synthetic statement's lines (tests/fixtures/bmo-statements.mjs), as ctx.pdf.read answers them. */
const statement = (date) => structuredClone(STATEMENTS[date]);
/**
 * A fake ctx.pdf.read answering `answers` by the run's file ids (a function
 * answers by throwing), refusing any other file; `reads` the calls.
 */
function reader(answers) {
  const reads = [];
  const pdf = async (file, options) => {
    reads.push([file, options]);
    if (!Object.prototype.hasOwnProperty.call(answers, file)) throw new Error('not a file this run saved');
    const answer = answers[file];
    return typeof answer === 'function' ? answer() : structuredClone(answer);
  };
  return { pdf, reads };
}
const fromStatements = (report) => (report.outputs.transactions || []).filter((t) => t.source === 'bmo_estatement');

test('each request carries a DPoP proof the app\'s key signed, for its method, path and token', async () => {
  const key = await bmoKey();
  const report = await run({ page: { key } });
  const posts = report.requests.filter((r) => r.method === 'POST');
  assert.ok(posts.length > 5);
  for (const r of report.requests.filter((q) => q.headers.dpop)) {
    const [head, claims, signature] = r.headers.dpop.split('.');
    assert.deepEqual(unb64u(head), { typ: 'dpop+jwt', alg: 'PS256', jwk: key.jwk });
    const c = unb64u(claims);
    assert.deepEqual([c.htu, c.htm], [new URL(r.url).pathname, r.method]);
    assert.equal(c.ath, b64u(createHash('sha256').update(TOKEN).digest()));
    assert.match(c.jti, /^[0-9a-f-]{36}$/);
    const valid = await webcrypto.subtle.verify({ name: 'RSA-PSS', saltLength: 32 }, (await webcrypto.subtle.importKey('jwk', { ...key.jwk, alg: 'PS256' }, { name: 'RSA-PSS', hash: 'SHA-256' }, false, ['verify'])),
      Buffer.from(signature, 'base64url'), new TextEncoder().encode(`${head}.${claims}`));
    assert.ok(valid, `${r.url}: the proof verifies`);
  }
  const [first] = posts;
  assert.equal(first.url, ENTITLEMENTS);
  assert.equal(first.headers.authorization, `DPoP ${TOKEN}`);
  assert.equal(first.headers['x-bmo-mfa-device-token'], 'mfa-synthetic-Hd6Jq0Vb5Ns2');
  assert.equal(first.headers['x-xsrf-token'], 'xsrf-synthetic-4Lp');
  assert.match(first.headers['x-request-id'], /^REQ_[0-9a-f]{16}$/);
  assert.equal(first.headers['x-original-request-time'], 'Fri, 20 Nov 2026 12:00:00 GMT');
  const envelope = JSON.parse(first.body).EntitlementsRq;
  assert.deepEqual(envelope.BodyRq, {});
  assert.equal(envelope.HdrRq.mfaDeviceToken, 'mfa-synthetic-Hd6Jq0Vb5Ns2');
  assert.equal(envelope.HdrRq.userAgent, 'SyntheticBrowser/1.0');
  assert.equal(envelope.HdrRq.clientDate, '2026-11-20T12:00:00.000');
  assert.match(envelope.HdrRq.rqUID, /^REQ_[0-9a-f]{16}$/);
  // The statements' list is a signed GET; the files are plain downloads.
  const list = report.requests.find((r) => r.url.includes('getEDocumentsJSONList'));
  assert.equal(list.method, 'GET');
  assert.equal(unb64u(list.headers.dpop.split('.')[1]).htm, 'GET');
  assert.equal(report.requests.find((r) => r.url.includes('DownloadEStatement')).headers.dpop, undefined);
});

test('the key of the user the page names, else the first; PS256 when the key names none', async () => {
  const key = await bmoKey();
  const other = await bmoKey();
  const pick = async (records, dpopUserId) => {
    const report = await run({ page: { records }, setup: { page: { local_storage: { dpopUserId } } } });
    return unb64u(report.requests[0].headers.dpop.split('.')[0]).jwk.n;
  };
  const two = [{ userId: 'a', privateKey: other.pair.privateKey, jwk: other.jwk }, { userId: 'b', privateKey: key.pair.privateKey, jwk: key.jwk }];
  assert.equal(await pick(two, 'b'), key.jwk.n);
  assert.equal(await pick(two, 'nobody'), other.jwk.n);
  const report = await run({ page: { records: [{ privateKey: key.pair.privateKey, jwk: { ...key.jwk, alg: undefined } }] } });
  assert.equal(unb64u(report.requests[0].headers.dpop.split('.')[0]).alg, 'PS256');
});

test('signed out without the app\'s session or key', async () => {
  let waits = 0;
  const page = await bmoPage();
  page.setTimeout = (fn, ms) => {
    waits += ms;
    queueMicrotask(fn);
  };
  let report = await runPackage(pkg, { pageGlobals: page, setup: { page: { sent_headers: [] } } });
  assert.deepEqual([report.result.outcome, report.result.reason], ['signed_out', "BMO's page sent no session yet: open one of your accounts in BMO's tab, then run again"]);
  assert.deepEqual(report.requests, []);
  assert.equal(waits, 10_000, 'after waiting ten seconds for the app');
  for (const records of [[], [{ userId: 'user-synthetic-1', jwk: {} }]]) {
    report = await run({ page: { records } });
    assert.deepEqual([report.result.outcome, report.result.reason], ['signed_out', "BMO's signing key isn't in this page: sign in to BMO again"]);
  }
});

test('signed out when the app has no key store yet, failed when it can\'t be read', async () => {
  const page = await bmoPage();
  page.indexedDB = { open: () => { const r = { result: { objectStoreNames: { contains: () => false }, close() {} } }; queueMicrotask(() => r.onsuccess()); return r; } };
  let report = await runPackage(pkg, { pageGlobals: page });
  assert.equal(report.result.outcome, 'signed_out');
  for (const fail of ['open', 'read']) {
    report = await run({ page: { fail } });
    assert.equal(report.result.outcome, 'failed');
  }
});

test('signed out when BMO refuses the session, at any step', async () => {
  for (const at of [ENTITLEMENTS, DETAILS, ACCESS]) {
    const report = await run({ site: answering(pkg, (m, url) => (url === at ? { status: 401 } : undefined)) });
    assert.deepEqual([report.result.outcome, report.result.reason], ['signed_out', "BMO's session has expired: reload the BMO page"], at);
  }
});

test('failed or site changed when the account list fails or isn\'t BMO\'s envelope', async () => {
  let report = await run({ site: answering(pkg, (m, url) => (url === ENTITLEMENTS ? { status: 500 } : undefined)) });
  assert.deepEqual([report.result.outcome, report.result.reason], ['failed', 'the adapter stopped: BMO entitlements answered 500']);
  report = await run({ site: answering(pkg, (m, url) => (url === ENTITLEMENTS ? { status: 200, body: { Other: {} } } : undefined)) });
  assert.deepEqual([report.result.outcome, report.result.reason], ['site_changed', "BMO's entitlements answered something else"]);
  report = await run({ site: answering(pkg, (m, url) => (url === ENTITLEMENTS ? { status: 200, body: { UnknownRs: { BodyRs: { errorList: [] } } } } : undefined)) });
  assert.deepEqual([report.result.outcome, report.result.reason], ['failed', 'the adapter stopped: BMO: an unknown error']);
  report = await run({ site: answering(pkg, (m, url) => (url === ENTITLEMENTS ? ok('EntitlementsRs', {}) : undefined)) });
  assert.deepEqual([report.result.outcome, report.outputs.accounts], ['complete', []]);
});

test('without a last import: eight windows back, then the statements before the first transaction', async () => {
  const windows = [];
  const site = answering(pkg, (m, url, body) => {
    if (url.includes('dummyParams=st-2025-12')) return { status: 200, type: 'application/pdf', body: DECEMBER };
    const d = details(body);
    if (url !== DETAILS || d.accountIndex !== '0' || d.filterFromDate === '2026-11-19') return undefined;
    windows.push([d.filterFromDate, d.filterToDate]);
    const txns = windows.length === 1 ? [{ txnDate: '2026-01-20', code: 'PR', txnAmount: '-1.00', descr: 'Synthetic' }] : [];
    return ok('GetBankAccountDetailsRs', { bankAccountDetails: {}, bankAccountTransactions: txns });
  });
  const report = await run({ site, setup: { since: undefined } });
  assert.equal(windows.length, 8);
  assert.deepEqual(windows.slice(0, 2), [['2026-05-24', '2026-11-20'], ['2025-11-24', '2026-05-23']]);
  // Account 0's first transaction is 2026-01-20: its statements up to the first dated after it.
  const mine = report.outputs.statements.filter((s) => s.account_id === '0451 7720-118').map((s) => s.period_end);
  assert.deepEqual(mine, ['2025-12-15', '2026-01-15', '2026-02-15']);
  // The closed account has no history and no last import to read statements for.
  assert.deepEqual(report.result.accounts, [{ account_id: '0451 9903-604', reason: 'BMO: Account history is not available' }]);
  // The statements are read by the extension's reader: December's rows are before the first transaction.
  assert.ok(report.outputs.transactions.some((t) => t.account_id === '0451 7720-118' && t.source === 'bmo_estatement' && t.date === '2025-11-20'));
});

test('a later window that fails keeps what came and reports the rest', async () => {
  const site = answering(pkg, (m, url, body) => (url === DETAILS && details(body).filterFromDate === '2025-11-24' ? { status: 503 } : undefined));
  const report = await run({ site });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '0451 7720-118', reason: "its history before 2026-05-23 didn't load (BMO getBankAccountDetails answered 503)" }, READ]);
  assert.equal(report.outputs.transactions.filter((t) => t.source !== 'bmo_estatement').length, 5);
});

test('today\'s window that fails is reported, with a last import too, and its statements still saved, by a runner that reads no PDFs', async () => {
  const site = answering(pkg, (m, url, body) => (url === DETAILS && details(body).accountIndex === '0' && details(body).filterFromDate === '2026-05-24' ? { status: 503 } : undefined));
  // A runner with ctx.pdf and no reader answers pdf_unavailable, as Il Conto's apps do.
  const report = await run({ site, pdf: null });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [
    { account_id: '0451 7720-118', reason: 'BMO getBankAccountDetails answered 503; its statements were saved as files' },
    CLOSED,
  ]);
  assert.equal(report.outputs.transactions, undefined, 'no rows from either account');
  assert.deepEqual(report.logs.filter((l) => l === NO_READER).length, 1, 'said once, for both accounts');
  // Without the capability there is no ctx.pdf, and the run is the same.
  const raw = JSON.parse(JSON.stringify(pkg.manifest));
  delete raw.capabilities.pdf;
  const without = await runPackage({ ...pkg, manifest: raw }, { pageGlobals: await bmoPage(), site, pdf: null });
  assert.deepEqual([without.result, without.outputs, without.logs], [report.result, report.outputs, report.logs]);
  // No transaction to stop at: every statement since the last import.
  assert.deepEqual(report.outputs.statements.filter((s) => s.account_id === '0451 7720-118').map((s) => s.period_end), ['2026-01-15', '2026-02-15']);
  const none = await run({ site: answering(pkg, (m, url, body) => {
    if (url.includes('getEDocumentsJSONList')) return { status: 200, body: {} };
    return url === DETAILS && details(body).accountIndex === '0' && details(body).filterFromDate === '2026-05-24' ? { status: 503 } : undefined;
  }) });
  assert.deepEqual(none.result.accounts, [
    { account_id: '0451 7720-118', reason: 'BMO getBankAccountDetails answered 503' },
    { account_id: '0451 9903-604', reason: 'BMO: Account history is not available' },
  ]);
});

test('a statement that fails to download keeps the ones saved before it, as statements', async () => {
  const site = answering(pkg, (m, url) => (url.includes('dummyParams=st-2026-02') ? { status: 500 } : undefined));
  const report = await run({ site });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '0451 9903-604', reason: "BMO: Account history is not available; its statement of 2026-02-15 didn't load (download answered 500); statements saved before it: 1" }]);
  assert.deepEqual(report.outputs.statements.map((s) => [s.account_id, s.period_end]), [['0451 9903-604', '2026-01-15']]);
  const first = await run({ site: answering(pkg, (m, url) => (url.includes('dummyParams=st-2026-01') ? { status: 500 } : undefined)) });
  assert.deepEqual(first.result.accounts, [{ account_id: '0451 9903-604', reason: "BMO: Account history is not available; its statement of 2026-01-15 didn't load (download answered 500)" }]);
  assert.equal(first.outputs.statements, undefined);
});

test('an account whose history fails, without a last import to read statements for', async () => {
  const site = answering(pkg, (m, url, body) => (url === DETAILS && details(body).accountIndex === '1' ? { status: 500 } : undefined));
  const report = await run({ site, setup: { since: undefined }, without: [] });
  assert.deepEqual(report.result.accounts.find((a) => a.account_id === '0451 9903-604'), { account_id: '0451 9903-604', reason: 'BMO getBankAccountDetails answered 500' });
});

test('statements that don\'t load are reported for their account', async () => {
  for (const answer of [ok('EStatementsEncryptedDataRs', {}), ok('EStatementsEncryptedDataRs', null)]) {
    const report = await run({ site: answering(pkg, (m, url) => (url === ACCESS ? answer : undefined)) });
    assert.deepEqual(report.result.accounts, [{ account_id: '0451 9903-604', reason: "BMO: Account history is not available; its statements didn't load (BMO gave no access to its statements)" }]);
  }
  const report = await run({ site: answering(pkg, (m, url) => (url.includes('getEDocumentsJSONList') ? { status: 500 } : undefined)) });
  assert.deepEqual(report.result.accounts, [{ account_id: '0451 9903-604', reason: "BMO: Account history is not available; its statements didn't load (BMO getEDocumentsJSONList answered 500)" }]);
  const none = await run({ site: answering(pkg, (m, url) => (url.includes('getEDocumentsJSONList') ? { status: 200, body: {} } : undefined)) });
  assert.deepEqual([none.result.outcome, none.outputs.statements], ['partial', undefined]);
  assert.deepEqual(none.result.accounts, [{ account_id: '0451 9903-604', reason: 'BMO: Account history is not available' }]);
});

test('without the MFA token or the XSRF cookie, neither is sent', async () => {
  const report = await run({
    page: { cookie: 'theme=dark' },
    setup: { page: { sent_headers: [{ host: 'www1.bmo.com', name: 'authorization', value: `dpop ${TOKEN}` }] } },
  });
  const [first] = report.requests;
  assert.equal(first.headers['x-bmo-mfa-device-token'], undefined);
  assert.equal(first.headers['x-xsrf-token'], undefined);
  assert.equal(JSON.parse(first.body).EntitlementsRq.HdrRq.mfaDeviceToken, undefined);
  assert.equal(unb64u(first.headers.dpop.split('.')[1]).ath, b64u(createHash('sha256').update(TOKEN).digest()), 'the scheme in any case');
});

test('the kinds of BMO\'s codes, and e-Transfers sent and received', async () => {
  const txns = [
    { txnDate: '2026-11-01', code: 'CW', txnAmount: '-20.00', descr: 'CASH WITHDRAWAL' },
    { txnDate: '2026-11-01', code: 'ZZ', txnAmount: '1.00', descr: 'SOMETHING' },
    { txnDate: '2026-11-01', txnAmount: 'x', descr: 'INTERAC ETRNSFR' },
    { txnDate: '2026-11-01', code: 'CW', txnAmount: '-5.00', descr: 'INTERAC ETRNSFR SENT Orla Brine CB1Kp7Ws3Qe9' },
    { txnDate: '2026-11-01', code: 'CW', txnAmount: '5.00' },
  ];
  const site = answering(pkg, (m, url, body) => (url === DETAILS && details(body).accountIndex === '0' && details(body).filterFromDate === '2026-05-24' ? ok('GetBankAccountDetailsRs', { bankAccountDetails: {}, bankAccountTransactions: txns }) : undefined));
  const report = await run({ site });
  const rows = report.outputs.transactions.filter((t) => t.date === '2026-11-01');
  assert.deepEqual(rows.map((t) => [t.activity_type, t.amount, t.e_transfer_name]), [
    ['WITHDRAWAL', '-20.00', undefined], ['ZZ', '1.00', undefined], ['', '0.00', undefined], ['WITHDRAWAL', '-5.00', 'Orla Brine'], ['DEPOSIT', '5.00', undefined],
  ]);
});

test('an account BMO gives no plan or currency for', async () => {
  const site = answering(pkg, (m, url, body) => (url === DETAILS && details(body).accountIndex === '0' && details(body).filterFromDate === '2026-11-19'
    ? ok('GetBankAccountDetailsRs', { bankAccountDetails: { accountNumber: '7720-118' } }) : undefined));
  const report = await run({ site });
  assert.deepEqual([report.outputs.accounts[0].name, report.outputs.accounts[0].currency], ['Bank Account (7720-118)', 'CAD']);
  assert.deepEqual(report.logs, ["account 2's details didn't load: its number names it"]);
});

test('with a PDF reader: the statements\' rows and balances since the last import, each statement checked', async () => {
  const { pdf, reads } = reader({ 'file-1': statement('2026-01-15'), 'file-2': statement('2026-02-15') });
  const report = await run({ pdf });
  assert.deepEqual(reads, [['file-1', { layout: 'lines' }], ['file-2', { layout: 'lines' }]]);
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: '0451 9903-604', reason: 'BMO: Account history is not available; its statements were saved as files and read' }]);
  assert.deepEqual(report.logs, ["account 2's details didn't load: its number names it"], 'no word of a missing reader');
  // The closed account's history is its statements': none before the last import.
  assert.deepEqual(fromStatements(report), [
    ['bmo_stmt_2026-01-05_-200.00_Transfer to Chequing', '2026-01-05', '-200.00', 'WITHDRAWAL', 'Transfer to Chequing'],
    ['bmo_stmt_2026-01-08_-12.10_POS Purchase OSPREY ', '2026-01-08', '-12.10', 'WITHDRAWAL', 'POS Purchase OSPREY BAKERY'],
    ['bmo_stmt_2026-01-22_-12.10_POS Purchase OSPREY ', '2026-01-22', '-12.10', 'WITHDRAWAL', 'POS Purchase OSPREY BAKERY'],
    ['bmo_stmt_2026-01-22_-12.10_POS Purchase OSPREY _2', '2026-01-22', '-12.10', 'WITHDRAWAL', 'POS Purchase OSPREY BAKERY'],
    ['bmo_stmt_2026-02-02_300.00_Deposit from Chequin', '2026-02-02', '300.00', 'DEPOSIT', 'Deposit from Chequing'],
    ['bmo_stmt_2026-02-10_-64.00_Pre-Authorized Payme', '2026-02-10', '-64.00', 'WITHDRAWAL', 'Pre-Authorized Payment HARBOURLIGHT HYDRO BPY/FAC'],
  ].map(([canonical_id, date, amount, activity_type, description]) => ({
    canonical_id, date, account_id: '0451 9903-604', activity_type, amount, currency: 'CAD', status: 'posted', description, institution_name: 'BMO', source: 'bmo_estatement',
  })));
  // One balance a day: a statement's closing one is the next one's opening.
  assert.deepEqual(report.outputs.balances, [
    { institution_name: 'BMO', account_id: '0451 9903-604', source: 'bmo_estatement', date: '2026-01-15', amount: '788.74', currency: 'CAD' },
    { institution_name: 'BMO', account_id: '0451 9903-604', source: 'bmo_estatement', date: '2026-02-15', amount: '1000.54', currency: 'CAD' },
  ]);
  assert.equal(report.outputs.statements.length, 2, 'still saved as files');
  assert.deepEqual(report.result.refusals, []);
  // After a last import, no balance is where the history starts.
});

test('with a PDF reader: where the API and a statement both cover a period, the API\'s rows win', async () => {
  const site = answering(pkg, (m, url, body) => {
    if (url.includes('dummyParams=st-2025-12')) return { status: 200, type: 'application/pdf', body: DECEMBER };
    const d = details(body);
    if (url !== DETAILS || d.accountIndex !== '0' || d.filterFromDate === '2026-11-19') return undefined;
    const txns = d.filterFromDate === '2025-11-24' ? [{ txnDate: '2026-01-20', code: 'PR', txnAmount: '-1.00', descr: 'Synthetic' }] : [];
    return ok('GetBankAccountDetailsRs', { bankAccountDetails: {}, bankAccountTransactions: txns });
  });
  const { pdf } = reader({ 'file-1': statement('2025-12-15'), 'file-2': statement('2026-01-15'), 'file-3': statement('2026-02-15') });
  const report = await run({ site, pdf, setup: { since: undefined } });
  assert.deepEqual(report.result.accounts, [{ account_id: '0451 9903-604', reason: 'BMO: Account history is not available' }]);
  const api = report.outputs.transactions.filter((t) => t.source === 'bmo_banking').map((t) => t.date);
  assert.deepEqual(api, ['2026-01-20']);
  // Every statement row before 2026-01-20, none from then on (the February statement's two).
  assert.deepEqual(fromStatements(report).map((t) => [t.date, t.amount]), [
    ['2025-11-20', '316.45'], ['2025-12-18', '650.00'], ['2025-12-24', '-48.20'], ['2025-12-29', '-92.35'], ['2026-01-02', '-4.00'],
  ]);
  // A full run whose earliest statement reaches before the API's first row: its opening balance starts the history (ADR-1052).
  assert.deepEqual(report.outputs.balances.map((b) => [b.account_id, b.date, b.amount, b.opening === true]), [
    ['0451 7720-118', '2025-11-15', '2000.00', true], ['0451 7720-118', '2025-12-15', '2316.45', false], ['0451 7720-118', '2026-01-15', '2821.90', false], ['0451 7720-118', '2026-02-15', '2896.90', false],
  ]);
  // An API row before the earliest statement: the history starts before it, so no opening.
  const earlier = answering(pkg, (m, url, body) => {
    if (url.includes('dummyParams=st-2025-12')) return { status: 200, type: 'application/pdf', body: DECEMBER };
    const d = details(body);
    if (url !== DETAILS || d.accountIndex !== '0' || d.filterFromDate === '2026-11-19') return undefined;
    const txns = d.filterFromDate === '2025-11-24' ? [{ txnDate: '2025-11-01', code: 'PR', txnAmount: '-1.00', descr: 'Synthetic' }] : [];
    return ok('GetBankAccountDetailsRs', { bankAccountDetails: {}, bankAccountTransactions: txns });
  });
  const before = await run({ site: earlier, pdf: reader({ 'file-1': statement('2025-12-15'), 'file-2': statement('2026-01-15'), 'file-3': statement('2026-02-15') }).pdf, setup: { since: undefined } });
  assert.equal(before.outputs.balances.some((b) => b.opening), false);
});

test('with a PDF reader: a statement that doesn\'t add up or doesn\'t read fails its account, never the run, and the others are used', async () => {
  const wrong = statement('2026-02-15');
  wrong.pages[1].lines[3] = 'Jan 22 POS Purchase OSPREY BAKERY 12.10 776.00';
  const { pdf } = reader({ 'file-1': () => { throw new Error('it is a scanned PDF, with no text to read'); }, 'file-2': wrong });
  let report = await run({ pdf });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{
    account_id: '0451 9903-604',
    reason: 'BMO: Account history is not available; its statements were saved as files and read; '
      + "its statement of 2026-01-15 didn't read (it is a scanned PDF, with no text to read); "
      + "its statement of 2026-02-15 wasn't used: its line of 2026-01-22 is 12.10 but its balance moved 12.74 (a difference of 0.64)",
  }]);
  assert.deepEqual([fromStatements(report), report.outputs.balances], [[], undefined]);
  assert.deepEqual(report.result.refusals, []);
  // A file the run didn't save; one statement read, one refused.
  report = await run({ pdf: reader({ 'file-2': statement('2026-02-15') }).pdf });
  assert.deepEqual(report.result.accounts.map((a) => a.reason), [
    "BMO: Account history is not available; its statements were saved as files and read; its statement of 2026-01-15 didn't read (not a file this run saved)",
  ]);
  assert.equal(fromStatements(report).length, 4);
  assert.deepEqual(report.outputs.balances.map((b) => b.date), ['2026-01-15', '2026-02-15']);
});
