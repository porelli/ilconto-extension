// TD EasyWeb's eStatements read (adapters/td-easyweb, ADR-1003): with a
// fake `ctx.pdf` answering the synthetic text of tests/fixtures/td-easyweb-statements.mjs
// (a savings statement's cells, a Visa statement's lines, laid out as
// content/td.js's parsers expect), the rows and balances each statement
// gives once it adds up, the API's rows winning where both cover a day, and
// the account a statement that doesn't read or add up fails.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapterPackage, canariesIn, runPackage } from './helpers/harness-x3a.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Site } from './browser/sites.mjs';
import { SAVINGS, VISA } from './fixtures/td-easyweb-statements.mjs';

const pkg = adapterPackage('td-easyweb');
const ESTMT = (path) => `https://easyweb.td.com/waw/api/edelivery/estmt/${path}`;
const CYCLE0 = 'https://easyweb.td.com/waw/api/account/creditcard/transactions?accountKey=tdk-c4&cycleId=0';
const copy = (value) => JSON.parse(JSON.stringify(value));

/** The package's site, `answers` (by URL: {status, body}) first. */
function answering(answers = {}) {
  const site = new Site(pkg.pages);
  const respond = site.respond.bind(site);
  site.respond = (method, url, body, auth) => {
    const a = answers[url.href];
    if (a === undefined) return respond(method, url, body, auth);
    return { status: a.status, type: 'application/json', body: Buffer.from(JSON.stringify(a.body ?? {})) };
  };
  return site;
}

/**
 * A fake PDF reader: each saved file's text by the end of its name (`-2026-09-30.pdf`, or the
 * whole name), in the layout it was asked for. Every read is kept in `reads`.
 */
function reader(texts = {}) {
  const reads = [];
  const all = { '2026-09-30': { cells: SAVINGS }, '2026-10-08': { lines: VISA }, ...texts };
  const read = (file, options) => {
    reads.push({ file, options });
    const key = Object.keys(all).find((k) => file.name.endsWith(`-${k}.pdf`) || file.name === k);
    const answer = all[key][options.layout];
    if (answer instanceof Error) throw answer;
    return copy(answer);
  };
  return { read, reads };
}

const ofAccount = (report, id, source = 'td_estatement') => report.outputs.transactions.filter((t) => t.account_id === id && t.source === source);

test("the statements' rows before the API's first, their balances, each statement read in its layout", async () => {
  const pdf = reader();
  const report = await runPackage(pkg, { pdf: pdf.read });
  assert.deepEqual(report.result.accounts, []);
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(pdf.reads.map((r) => [r.file.id, r.file.name, r.options]), [
    ['file-1', 'td-statement-1-2026-09-30.pdf', { layout: 'cells' }],
    ['file-2', 'td-statement-2-2026-10-08.pdf', { layout: 'lines' }],
  ]);
  // Savings: the API's rows start 2026-10-02, so the whole statement fills before them.
  assert.deepEqual(ofAccount(report, 'tdk-b2').map((t) => [t.canonical_id, t.date, t.activity_type, t.amount, t.description]), [
    ['td_estmt_20260902_TFRFR0000_30000', '2026-09-02', 'DEPOSIT', '300.00', 'TFR-FR 0000'],
    ['td_estmt_20260915_SVCCHARGE_250', '2026-09-15', 'WITHDRAWAL', '-2.50', 'SVC CHARGE'],
    ['td_estmt_20260915_SVCCHARGEMONTHLY_1250', '2026-09-15', 'WITHDRAWAL', '-12.50', 'SVC CHARGE MONTHLY'],
    ['td_estmt_20260930_INTEREST_718', '2026-09-30', 'DEPOSIT', '7.18', 'INTEREST'],
  ]);
  // The Visa: the API's first row is 2026-09-14; rows from that day on are the API's.
  assert.deepEqual(ofAccount(report, 'tdk-c4').map((t) => [t.canonical_id, t.date, t.activity_type, t.amount, t.description]), [
    ['td_estmt_20260909_PAYMENTTHANKYOU_1730', '2026-09-09', 'PAYMENT', '17.30', 'PAYMENT - THANK YOU'],
    ['td_estmt_20260910_COBALTCAFEVANCOUVERB_1200', '2026-09-10', 'PURCHASE', '-12.00', 'COBALT CAFE VANCOUVER BC'],
  ]);
  const [row] = ofAccount(report, 'tdk-c4');
  assert.deepEqual(row, {
    canonical_id: 'td_estmt_20260909_PAYMENTTHANKYOU_1730', date: '2026-09-09', account_id: 'tdk-c4', activity_type: 'PAYMENT', amount: '17.30',
    currency: 'CAD', status: 'posted', description: 'PAYMENT - THANK YOU', institution_name: 'TD', source: 'td_estatement',
  });
  // The savings' opening (2026-08-28) is before the last import; a card's are owed, negative.
  assert.deepEqual(report.outputs.balances.filter((b) => b.source === 'td_estatement').map((b) => [b.account_id, b.date, b.amount]), [
    ['tdk-b2', '2026-09-30', '9292.18'],
    ['tdk-c4', '2026-09-08', '-17.30'],
    ['tdk-c4', '2026-10-08', '-68.45'],
  ]);
  assert.deepEqual(report.logs.filter((l) => l.startsWith('account history')), [
    "account history: TD's online history ends before 2026-09-20",
    'account history: the rest is in its 1 eStatements, read: 4 rows',
  ]);
  assert.deepEqual(canariesIn(pkg.canaries, JSON.stringify([report.logs, report.progress])), []);
  assert.deepEqual(report.result.refusals, []);
});

test("a full run: an account's earliest statement's opening balance starts its history, when it reaches before the API's rows (ADR-1052)", async () => {
  // The Visa's API rows reach 2026-08-28, before its statement's opening (2026-09-08): its history starts earlier.
  const full = await runPackage(pkg, { pdf: reader().read, setup: { since: undefined } });
  assert.deepEqual(full.outputs.balances.filter((b) => b.source === 'td_estatement').map((b) => [b.account_id, b.date, b.opening === true]), [['tdk-c4', '2026-09-08', false], ['tdk-c4', '2026-10-08', false]]);
  // Its API rows from 2026-09-14 on: the statement's opening balance starts it.
  const later = { transactions: { authorized: [], posted: [{ transactionId: 'tdcc-8977', postedDt: '2026-09-14', debit: { amt: 61.45 }, merchant: { name: 'Lumen Pharmacy' } }] } };
  const site = answering({ 'https://easyweb.td.com/waw/api/account/creditcard/transactions?accountKey=tdk-c4&cycleId=1': { status: 200, body: later } });
  const report = await runPackage(pkg, { site, pdf: reader().read, setup: { since: undefined } });
  assert.deepEqual(report.outputs.balances.filter((b) => b.source === 'td_estatement').map((b) => [b.account_id, b.date, b.amount, b.opening === true]), [
    ['tdk-c4', '2026-09-08', '-17.30', true],
    ['tdk-c4', '2026-10-08', '-68.45', false],
  ]);
  // After a last import (the harness's), none is.
  assert.equal((await runPackage(pkg, { site, pdf: reader().read })).outputs.balances.some((b) => b.opening), false);
});

test("a runner that reads no PDFs (pdf_unavailable) or no ctx.pdf: the statements are files only, and the log says so once", async () => {
  // A runner with ctx.pdf and no reader answers pdf_unavailable, as Il Conto's apps do.
  const unavailable = await runPackage(pkg, { pdf: null });
  // Without the capability there is no ctx.pdf at all.
  const raw = JSON.parse(JSON.stringify(pkg.manifest));
  delete raw.capabilities.pdf;
  const without = await runPackage({ ...pkg, manifest: raw }, { pdf: null });
  for (const report of [unavailable, without]) {
    assert.equal(report.outputs.transactions.filter((t) => t.source === 'td_estatement').length, 0);
    assert.equal(report.logs.filter((l) => l === 'eStatements: this runner reads no PDFs, so they are saved as files only, unread').length, 1);
    assert.equal(report.outputs.statements.length, 2);
    assert.deepEqual(report.outputs.balances.filter((b) => b.source === 'td_estatement'), []);
  }
  assert.deepEqual(unavailable.result, without.result);
});

test("an account the API gave no rows takes every statement row; ids repeat with _2", async () => {
  const visa = copy(VISA);
  visa.pages[0].lines.splice(8, 0, 'SEP 09 SEP 10 $12.00 COBALT CAFE', 'VANCOUVER BC');
  visa.pages[1].lines[2] = 'NEW BALANCE $80.45';
  const report = await runPackage(pkg, { site: answering({ [CYCLE0]: { status: 403 } }), pdf: reader({ '2026-10-08': { lines: visa } }).read });
  assert.deepEqual(report.result.accounts, [{ account_id: 'tdk-c4', reason: 'open the card last in EasyWeb (click it on Accounts Overview after any other page, Statements & Documents too), then run again' }]);
  assert.deepEqual(ofAccount(report, 'tdk-c4').map((t) => t.canonical_id), [
    'td_estmt_20260909_PAYMENTTHANKYOU_1730',
    'td_estmt_20260910_COBALTCAFEVANCOUVERB_1200',
    'td_estmt_20260910_COBALTCAFEVANCOUVERB_1200_2',
    'td_estmt_20260914_LUMENPHARMACY_6145',
    'td_estmt_20260921_COBALTCAFEREFUND_500',
  ]);
});

test('a statement that does not read fails its account, never the run', async () => {
  const pdf = reader({ '2026-09-30': { cells: new Error('the PDF has no text (a scanned statement?)') } });
  const report = await runPackage(pkg, { pdf: pdf.read });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts, [{ account_id: 'tdk-b2', reason: "its statement of 2026-09-30 didn't read (the PDF has no text (a scanned statement?))" }]);
  assert.equal(ofAccount(report, 'tdk-b2').length, 0);
  assert.equal(ofAccount(report, 'tdk-c4').length, 2, "the other account's statement still gives its rows");
});

/** The reason the savings account fails with `cells` (a changed copy of the fixture) and the name `name`. */
async function savingsFails(change, name = 'Savings_Aug_29-Sep_30_2026') {
  const cells = copy(SAVINGS);
  change(cells.pages);
  const list = { status: 200, body: { documentList: [{ documentId: 'tdd-b2-0930', name }] } };
  const report = await runPackage(pkg, {
    site: answering({ [ESTMT('documentlist?accountKey=tdk-b2&period=2026&documentType=ESTMT')]: list }),
    pdf: reader({ '2026-09-30': { cells }, 'td-statement-1.pdf': { cells } }).read,
  });
  const failed = report.result.accounts.find((a) => a.account_id === 'tdk-b2');
  return failed === undefined ? ofAccount(report, 'tdk-b2') : failed.reason;
}

const rowOf = (pages, text) => pages.flatMap((p) => p.rows).find((r) => r.cells.some((c) => c.text === text));

test("a bank statement's checks: its balances against its rows, its header, its starting balance, its period", async () => {
  assert.equal(await savingsFails((pages) => { rowOf(pages, 'INTEREST').cells[3].text = '9,293.18'; }),
    "its statement of 2026-09-30 doesn't add up: its balance of 2026-09-30 differs from its rows by 1.00");
  assert.equal(await savingsFails((pages) => { rowOf(pages, 'INTEREST').cells.pop(); }),
    "its statement of 2026-09-30 doesn't add up: its last rows, 7.18, come after its last balance");
  assert.equal(await savingsFails((pages) => { for (const p of pages) p.rows = p.rows.filter((r) => r.cells[0].text !== 'Description'); }),
    'its statement of 2026-09-30 has no column header');
  assert.equal(await savingsFails((pages) => { for (const p of pages) for (const r of p.rows) if (r.cells[0].text === 'Description') r.cells.splice(2, 1); }),
    'its statement of 2026-09-30 has no column header', 'a header without its Deposits column');
  assert.equal(await savingsFails((pages) => { rowOf(pages, 'STARTING BALANCE').cells[0].text = 'BALANCE'; }),
    'its statement of 2026-09-30 shows no starting balance');
  assert.equal(await savingsFails((pages) => { pages[0].rows = pages[0].rows.slice(0, 4); pages[1].rows = []; }),
    'its statement of 2026-09-30 shows no starting balance', 'a header and nothing after it');
  assert.equal(await savingsFails((pages) => { rowOf(pages, 'INTEREST').cells[2].text = 'FEB30'; }),
    'its statement of 2026-09-30 has a row of FEB30, outside its period');
  // A starting balance without its amount is no starting balance.
  assert.equal(await savingsFails((pages) => { rowOf(pages, 'STARTING BALANCE').cells.pop(); }),
    'its statement of 2026-09-30 shows no starting balance');
  // Its period from its own heading when its name has none; with neither, it has none.
  assert.equal((await savingsFails(() => {}, 'Statement')).length, 4);
  assert.equal(await savingsFails((pages) => { pages[0].rows.splice(2, 1); }, 'Statement'), 'its statement td-statement-1.pdf shows no period');
  assert.equal(await savingsFails((pages) => { pages[0].rows[2].cells[0].text = 'FOO 29/26 - SEP 30/26'; }, 'Statement'), 'its statement td-statement-1.pdf shows no period');
  // A reader answering no pages, or pages without rows or cells.
  assert.equal(await savingsFails((pages) => { pages.splice(0, 2, { page: 1 }, { page: 2, rows: [{ y: 1 }] }); }), 'its statement of 2026-09-30 has no column header');
});

/** The statement balances of a run (`setup` its harness setup) whose savings statement is `cells` changed by `change`, named `name`, read as `key`. */
async function savingsBalances(change, name, key, setup = {}) {
  const cells = copy(SAVINGS);
  change(cells.pages);
  const list = { status: 200, body: { documentList: [{ documentId: 'tdd-b2-0930', name }] } };
  const report = await runPackage(pkg, {
    site: answering({ [ESTMT('documentlist?accountKey=tdk-b2&period=2026&documentType=ESTMT')]: list }),
    pdf: reader({ [key]: { cells } }).read,
    setup,
  });
  return report.outputs.balances.filter((b) => b.source === 'td_estatement' && b.account_id === 'tdk-b2').map((b) => [b.date, b.amount]);
}

test("a statement's balances: the closing at its last day's end (its last row's when they run past its period); the opening at its first day's end, or before its first row when one is on that day or earlier", async () => {
  const whole = 'Savings_Aug_29-Sep_30_2026';
  // TD's periods share their boundary day, whose rows the previous statement holds: no row on Aug 29, so the opening is Aug 29's end.
  assert.deepEqual(await savingsBalances(() => {}, whole, '2026-09-30', { since: '2026-08-01' }), [['2026-08-29', '9000.00'], ['2026-09-30', '9292.18']]);
  // A row of its own on its first day: the opening is the day before's end.
  const first = (pages) => { rowOf(pages, 'TFR-FR 0000').cells[2].text = 'AUG29'; };
  assert.deepEqual(await savingsBalances(first, whole, '2026-09-30', { since: '2026-08-01' }), [['2026-08-28', '9000.00'], ['2026-09-30', '9292.18']]);
  // Its first row two days before its period: the day before that row.
  const earlier = (pages) => { rowOf(pages, 'TFR-FR 0000').cells[2].text = 'AUG27'; };
  assert.deepEqual(await savingsBalances(earlier, whole, '2026-09-30', { since: '2026-08-01' }), [['2026-08-26', '9000.00'], ['2026-09-30', '9292.18']]);
  // Named and headed to Sep 29, its last row (and the balance printed on it) is Sep 30.
  const later = (pages) => { pages[0].rows[2].cells[0].text = 'AUG 29/26 - SEP 29/26'; };
  assert.deepEqual(await savingsBalances(later, 'Savings_Aug_29-Sep_29_2026', '2026-09-29'), [['2026-09-30', '9292.18']]);
});

/** A changed copy of the Visa statement: the balances its run gives. */
async function visaBalances(change) {
  const lines = copy(VISA);
  change(lines.pages);
  const report = await runPackage(pkg, { pdf: reader({ '2026-10-08': { lines } }).read });
  return report.outputs.balances.filter((b) => b.source === 'td_estatement' && b.account_id === 'tdk-c4').map((b) => [b.date, b.amount]);
}

test("a card statement's row posted past its period dates its new balance that day", async () => {
  assert.deepEqual(await visaBalances((pages) => { pages[1].lines[1] = 'OCT 08 OCT 09 -$5.00 COBALT CAFE REFUND'; }), [['2026-09-08', '-17.30'], ['2026-10-09', '-68.45']]);
});

/** The reason the Visa fails with `lines` (a changed copy of the fixture) and the name `name`. */
async function visaFails(change, name = 'Visa_Oct_08-2026') {
  const lines = copy(VISA);
  change(lines.pages);
  const list = { status: 200, body: { documentList: [{ documentId: 'tdd-c4-1008', name }] } };
  const report = await runPackage(pkg, {
    site: answering({ [ESTMT('documentlist?accountKey=tdk-c4&period=2026&documentType=CCSTMT')]: list }),
    pdf: reader({ '2026-10-08': { lines }, 'td-statement-2.pdf': { lines } }).read,
  });
  const failed = report.result.accounts.find((a) => a.account_id === 'tdk-c4');
  return failed === undefined ? ofAccount(report, 'tdk-c4') : failed.reason;
}

test("a card statement's checks: its previous and new balance against its rows, its period", async () => {
  assert.equal(await visaFails((pages) => { pages[1].lines[2] = 'NEW BALANCE $70.45'; }),
    "its statement of 2026-10-08 doesn't add up: its rows and its balances differ by 2.00");
  assert.equal(await visaFails((pages) => { pages[1].lines.splice(2, 1); }), 'its statement of 2026-10-08 shows no previous or new balance');
  assert.equal(await visaFails((pages) => { pages[0].lines[6] = 'MAR 09 MAR 10 $12.00 COBALT CAFE'; }), 'its statement of 2026-10-08 has a row of MAR 10, outside its period');
  // A month it doesn't know isn't a row (and the balances then don't add up).
  assert.equal(await visaFails((pages) => { pages[0].lines[6] = 'ABC 09 SEP 10 $12.00 COBALT CAFE'; }),
    "its statement of 2026-10-08 doesn't add up: its rows and its balances differ by 12.00");
  // The period from its name (its end, and the 40 days before) when it prints none, or none it reads.
  const named = await visaFails((pages) => { pages[0].lines.splice(1, 1); });
  assert.deepEqual(named.map((t) => t.date), ['2026-09-09', '2026-09-10']);
  const unread = await visaFails((pages) => { pages[0].lines[1] = 'STATEMENT PERIOD: Foo 09, 2026 to October 08, 2026'; });
  assert.equal(unread.length, 2);
  assert.equal(await visaFails((pages) => { pages[0].lines.splice(1, 1); }, 'Statement'), 'its statement td-statement-2.pdf shows no period');
  // A payee's lines end at an empty line, and never go past the page.
  const cut = await visaFails((pages) => { pages[0].lines.splice(7, 0, ''); });
  assert.equal(cut.find((t) => t.date === '2026-09-10').description, 'COBALT CAFE');
  // A page without lines (its balances still on the next page's summary).
  assert.equal(await visaFails((pages) => { pages[0].lines = undefined; }), "its statement of 2026-10-08 doesn't add up: its rows and its balances differ by 56.15");
});

test('text beside the tables, which a reader sorting by height puts among the rows, is neither a figure nor a payee', async () => {
  // A box in the savings' margin, right of its balances: on rows' baselines and between them.
  const boxed = await savingsFails((pages) => {
    rowOf(pages, 'STARTING BALANCE').cells.push({ x: 560, end: 600, text: 'Overdraft' });
    rowOf(pages, 'TFR-FR 0000').cells.push({ x: 560, end: 590, text: '500.00' });
    pages[0].rows.splice(6, 0, { y: 237, cells: [{ x: 560, end: 595, text: '1,000.00' }] });
  });
  assert.deepEqual(boxed, await savingsFails(() => {}));
  // The Visa's summary beside its rows: its figures between a row and its payee's next line, and after a row.
  const beside = await visaFails((pages) => {
    pages[0].lines.splice(7, 0, 'Minimum Payment $10.00');
    pages[0].lines.splice(10, 0, 'Credit Limit $5,000.00');
  });
  assert.deepEqual(beside, await visaFails(() => {}));
});

test("a card statement printing the payee before the amount (an Aeroplan Visa Infinite's): figures after it, payees with dates, the balances choosing among two figures", async () => {
  const after = (pages) => {
    pages[0].lines[5] = 'SEP 09 SEP 09 PAYMENT - THANK YOU -$17.30';
    pages[0].lines[6] = 'SEP 09 SEP 10 COBALT CAFE MAY 2026 $12.00';
    // A figure before the charge's (a foreign amount): the balances say which is the row's.
    pages[0].lines[8] = 'SEP 12 SEP 14 LUMEN PHARMACY $44.50 USD $61.45';
    pages[1].lines[1] = 'SEP 20 SEP 21 COBALT CAFE REFUND -$5.00 3.5%';
  };
  assert.deepEqual((await visaFails(after)).map((t) => [t.date, t.amount, t.description]), [
    ['2026-09-09', '17.30', 'PAYMENT - THANK YOU'],
    ['2026-09-10', '-12.00', 'COBALT CAFE MAY 2026 VANCOUVER BC'],
  ]);
  // A summary box joined to a row's line after its figure is no part of the row; a word may stand between NEW BALANCE and its figure.
  const joined = (pages) => {
    after(pages);
    pages[0].lines[6] = 'SEP 09 SEP 10 COBALT CAFE MAY 2026 $12.00 PREVIOUS BALANCE $17.30';
    pages[1].lines[2] = 'NEW BALANCE OWING $68.45';
  };
  assert.deepEqual((await visaFails(joined)).map((t) => [t.date, t.amount, t.description]), [
    ['2026-09-09', '17.30', 'PAYMENT - THANK YOU'],
    ['2026-09-10', '-12.00', 'COBALT CAFE MAY 2026 VANCOUVER BC'],
  ]);
  // TD's page code glued to the front of a row, its dates unspaced: the row is read, and the rows after it.
  assert.deepEqual((await visaFails((pages) => {
    after(pages);
    pages[0].lines[6] = 'TDSTM12345_1234567_123SEP 09SEP 10 COBALT CAFE MAY 2026 $12.00';
    pages[0].lines.splice(9, 0, 'TDSTM12345_1234567_124');
  })).map((t) => [t.date, t.amount, t.description]), [
    ['2026-09-09', '17.30', 'PAYMENT - THANK YOU'],
    ['2026-09-10', '-12.00', 'COBALT CAFE MAY 2026 VANCOUVER BC'],
  ]);
  // A credit printed "- $" (a space after the minus): the balances and a row. A credit of 17.30 + the payment 17.30 - 12.00 - 61.45 + a refund of 78.45 = a credit of 39.60.
  assert.deepEqual((await visaFails((pages) => {
    after(pages);
    pages[0].lines[2] = 'PREVIOUS STATEMENT BALANCE - $17.30';
    pages[1].lines[1] = 'SEP 20 SEP 21 COBALT CAFE REFUND - $78.45';
    pages[1].lines[2] = 'NEW BALANCE - $39.60';
  })).map((t) => [t.date, t.amount, t.description]), [
    ['2026-09-09', '17.30', 'PAYMENT - THANK YOU'],
    ['2026-09-10', '-12.00', 'COBALT CAFE MAY 2026 VANCOUVER BC'],
  ]);
  // A box's text after a payee's lines ends them; a margin's column of dashes and days is left out; a payee's own dash stays.
  assert.deepEqual((await visaFails((pages) => {
    after(pages);
    pages[0].lines.splice(8, 0, 'Estimated Time to Pay', 'The estimated time to pay your New Balance in full');
    pages[0].lines[7] = 'VANCOUVER - - 12 - 13 - 14 - - BC';
  })).map((t) => [t.date, t.amount, t.description]), [
    ['2026-09-09', '17.30', 'PAYMENT - THANK YOU'],
    ['2026-09-10', '-12.00', 'COBALT CAFE MAY 2026 VANCOUVER BC'],
  ]);
  // Two choices that both add up: it can't tell, so it doesn't add up (by what the first figures give).
  assert.equal(await visaFails((pages) => {
    pages[0].lines[6] = 'SEP 09 SEP 10 COBALT CAFE $12.00 $61.45';
    pages[0].lines[8] = 'SEP 12 SEP 14 LUMEN PHARMACY $12.00 $61.45';
  }), "its statement of 2026-10-08 doesn't add up: its rows and its balances differ by 49.45");
  // More rows with a choice than it works out.
  assert.equal(await visaFails((pages) => {
    pages[0].lines[8] = 'SEP 12 SEP 14 LUMEN PHARMACY $1.00 $61.45';
    pages[1].lines.splice(2, 0, ...Array.from({ length: 10 }, (_, n) => `SEP 15 SEP 15 SHOP ${n} $0.00 $0.00`));
  }), "its statement of 2026-10-08 doesn't add up: its rows and its balances differ by 60.45");
  // Dates with a figure and no payee, or a payee and no figure, are no row.
  assert.equal(await visaFails((pages) => { pages[0].lines[8] = 'SEP 12 SEP 14 $61.45'; }), "its statement of 2026-10-08 doesn't add up: its rows and its balances differ by 61.45");
  assert.equal(await visaFails((pages) => { pages[0].lines[8] = 'SEP 12 SEP 14 LUMEN PHARMACY'; }), "its statement of 2026-10-08 doesn't add up: its rows and its balances differ by 61.45");
});

test('without a last import every row and balance; one balance a day across statements', async () => {
  const earlier = copy(SAVINGS);
  const rows = earlier.pages[0].rows;
  rows[2].cells[0].text = 'JUL 31/26 - AUG 29/26';
  rows.find((r) => r.cells[0].text === 'STARTING BALANCE').cells.splice(1, 2, { x: 401, end: 424, text: 'JUL31' }, { x: 470, end: 510, text: '9,000.00' });
  earlier.pages[0].rows = rows.filter((r) => !['OPEN ACCOUNT', 'TFR-FR 0000', 'SVC CHARGE', 'SVC CHARGE MONTHLY'].includes(r.cells[0].text));
  earlier.pages[1].rows = [];
  const twice = { status: 200, body: { documentList: [{ documentId: 'tdd-b2-0930', name: 'Savings_Aug_29-Sep_30_2026' }, { documentId: 'tdd-b2-0828', name: 'Savings_Jul_31-Aug_29_2026' }] } };
  const site = answering({
    [ESTMT('documentlist?accountKey=tdk-b2&period=2026&documentType=ESTMT')]: twice,
    [ESTMT('documentlist?accountKey=tdk-b2&period=2025&documentType=ESTMT')]: { status: 200, body: {} },
    [ESTMT('documentdetail?documentKey=tdd-b2-0828')]: { status: 200, body: { document: { content: 'JVBERi0xLjQK' } } },
  });
  const pdf = reader({ '2026-08-29': { cells: earlier } }).read;
  const savings = (report) => report.outputs.balances.filter((b) => b.account_id === 'tdk-b2' && b.source === 'td_estatement').map((b) => [b.date, b.amount]);
  const since = await runPackage(pkg, { setup: { since: '2026-08-01' }, site, pdf });
  assert.deepEqual(since.result.accounts, []);
  assert.deepEqual(savings(since), [['2026-08-29', '9000.00'], ['2026-09-30', '9292.18']], 'TD\'s periods share their boundary day: the second statement opens on the day the first closes');
  const all = await runPackage(pkg, { setup: { since: undefined }, site, pdf });
  // The chequing account has no eStatements to reach before TD's horizon.
  assert.deepEqual(all.result.accounts.map((a) => a.account_id), ['tdk-a1']);
  assert.deepEqual(savings(all).sort(), [['2026-07-31', '9000.00'], ['2026-08-29', '9000.00'], ['2026-09-30', '9292.18']]);
});
