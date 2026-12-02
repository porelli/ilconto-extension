// CTFS's statements read (adapters/ctfs/statements.js, ADR-1003): the
// parser on synthetic statements as ctx.pdf.read(file, {layout: 'lines'})
// answers them, both as the module and as adapter.js's copy of it (which
// must be the module, ILCONTO_BLESS=1 copies it), and the adapter's use of
// it with a fake ctx.pdf: rows only before the API's first, balances, and
// a statement that doesn't add up or read failing its card's account. The
// statements are made up: modelled on the layout the content script's
// parser read (content/ctfs.js), never a real statement.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapterPackage, answering, fakeBrowser, runtime } from './helpers/harness-x3a.mjs';
import { load } from './helpers/runner.mjs';
import { OCTOBER, SEPTEMBER, statement } from './fixtures/ctfs-statements.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const pkg = adapterPackage('ctfs');
const MODULE = path.join(pkg.dir, 'statements.js');
const OPEN = '// ---- statements.js, copied: edit it there (ILCONTO_BLESS=1 node --test tests/adapter-ctfs-statements.test.mjs copies it) ----\n';
const CLOSE = '// ---- end of statements.js ----\n';

// adapter.js's copy: statements.js without its licence line.
const copyOf = (source) => source.slice(source.indexOf('\n') + 1);
test("adapter.js holds statements.js between its markers", () => {
  const source = fs.readFileSync(pkg.file, 'utf8');
  const start = source.indexOf(OPEN) + OPEN.length;
  const end = source.indexOf(CLOSE);
  assert.ok(start > OPEN.length && end > start, 'both markers, in order');
  const copy = copyOf(fs.readFileSync(MODULE, 'utf8'));
  if (process.env.ILCONTO_BLESS === '1') fs.writeFileSync(pkg.file, source.slice(0, start) + copy + source.slice(end));
  assert.equal(fs.readFileSync(pkg.file, 'utf8').slice(start, start + copy.length + CLOSE.length), copy + CLOSE);
});

/** The parser as statements.js gives it, and as adapter.js's copy does (its lines counted there). */
function parsers() {
  const module = vm.runInNewContext(`${fs.readFileSync(MODULE, 'utf8')}\n;CtfsStatements`, {}, { filename: MODULE });
  const source = fs.readFileSync(pkg.file, 'utf8');
  const start = source.indexOf(OPEN) + OPEN.length;
  const end = source.indexOf(CLOSE);
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  const only = blank(source.slice(0, start)) + source.slice(start, end) + blank(source.slice(end));
  const copy = vm.runInNewContext(`${only}\n;CtfsStatements`, {}, { filename: pkg.file });
  return [['statements.js', module], ['adapter.js', copy]];
}

/** A value of the parser's realm as this one's. */
const plain = (value) => JSON.parse(JSON.stringify(value));

for (const [where, parser] of parsers()) {
  test(`${where}: a statement's rows, ids and balances`, () => {
    const read = plain(parser.read(OCTOBER));
    assert.deepEqual([read.period_start, read.period_end, read.opening, read.closing], ['2026-09-15', '2026-10-14', '1240.18', '1063.19']);
    assert.deepEqual(read.transactions, [
      { type: 'PAYMENT', referenceNumber: 'pdf_20260921_PAYMENTTHANKYOU_50000', merchant: 'PAYMENT THANK YOU', amount: -500, postedDate: '2026-09-21' },
      { type: 'PURCHASE', referenceNumber: 'pdf_20260929_MAPLEWOODHARDWAREGUE_1999', merchant: 'MAPLEWOOD HARDWARE GUELPH ON', amount: -19.99, postedDate: '2026-09-29' },
      { type: 'PURCHASE', referenceNumber: 'pdf_20261003_OTTERCREEKBAKERYGUEL_1275', merchant: 'OTTER CREEK BAKERY GUELPH ON', amount: 12.75, postedDate: '2026-10-03' },
      { type: 'PURCHASE', referenceNumber: 'pdf_20261010_RIVERSIDEBOOKSTORONT_29070', merchant: 'RIVERSIDE BOOKS TORONTO ON', amount: 290.7, postedDate: '2026-10-10' },
      { type: 'PURCHASE', referenceNumber: 'pdf_20261011_COFFEECART_450', merchant: 'COFFEE CART', amount: 4.5, postedDate: '2026-10-11' },
      { type: 'PURCHASE', referenceNumber: 'pdf_20261011_COFFEECART_450_2', merchant: 'COFFEE CART', amount: 4.5, postedDate: '2026-10-11' },
      { type: 'PURCHASE', referenceNumber: 'pdf_20261013_SUMMITOUTFITTERSDENV_2745', merchant: 'SUMMIT OUTFITTERS DENVER CO USD 20.00 @ 1.372500', amount: 27.45, postedDate: '2026-10-13' },
      { type: 'INTEREST', referenceNumber: 'pdf_20261014_INTERESTCHARGES_310', merchant: 'Interest charges', amount: 3.1, postedDate: '2026-10-14' },
    ]);
  });

  test(`${where}: a statement without balances is checked against its totals, a sign or not`, () => {
    const read = plain(parser.read(SEPTEMBER));
    assert.deepEqual([read.period_start, read.period_end, read.opening, read.closing], ['2026-08-15', '2026-09-14', null, null]);
    assert.deepEqual(read.transactions.map((t) => [t.postedDate, t.amount]), [['2026-08-30', -5], ['2026-09-04', 8.4]]);
    const payments = plain(parser.read(statement([
      'For the period: Sept. 15, 2026 to Oct. 14, 2026',
      'Total purchases $9.99',
      'Payments received',
      'Oct 1 Oct 1 PAYMENT THANK YOU 1234.56',
      'Total payments received $1,234.56',
    ])));
    assert.deepEqual(payments.transactions.map((t) => [t.type, t.amount]), [['PAYMENT', -1234.56]]);
  });

  test(`${where}: a summary box beside the rows, which a reader sorting by height puts among them, changes nothing`, () => {
    // Its lines on the summary's and rows' baselines, after their figures, and between the summary's lines.
    const [first, second] = OCTOBER.pages.map((p) => [...p.lines]);
    const beside = (lines, i, text) => { lines[i] = `${lines[i]} ${text}`; };
    beside(first, 2, 'Credit limit $5,000.00');
    beside(first, 4, 'Available credit $3,936.81');
    beside(first, 6, 'Minimum payment $10.00');
    beside(first, 8, 'Payment due date Nov 5, 2026');
    beside(first, 11, 'Account ending 4417');
    beside(second, 2, 'Rewards summary');
    first.splice(3, 0, 'Customer service 1-800-459-6415');
    assert.deepEqual(plain(parser.read(statement(first, second))), plain(parser.read(OCTOBER)));
  });

  test(`${where}: a statement's year is its period's, across a new year; fees are a row`, () => {
    // Its second page has no lines.
    const read = plain(parser.read({ pages: [{ page: 1, lines: [
      'For the period: Dec 15, 2025 to Jan 14, 2026',
      'Previous balance $0.00',
      'Fees $25.00',
      'New balance $65.00',
      'Purchases - Card #XXXX XXXX XXXX 4417',
      'Dec 20 Dec 20 SNOWLINE SKI $30.00',
      'Jan 2 Jan 3 SNOWLINE SKI $10.00',
      'Total purchases $40.00',
    ] }, { page: 2 }] }));
    assert.deepEqual(read.transactions.map((t) => [t.type, t.postedDate, t.amount]), [
      ['PURCHASE', '2025-12-20', 30], ['PURCHASE', '2026-01-03', 10], ['FEE', '2026-01-14', 25],
    ]);
  });

  test(`${where}: a statement that doesn't add up or read is refused, saying why`, () => {
    const refused = (answer, message) => assert.throws(() => parser.read(answer), (e) => e instanceof parser.StatementError && e.message === message);
    const period = 'For the period: Sep 15, 2026 to Oct 14, 2026';
    refused(null, 'it read as no pages');
    refused({}, 'it read as no pages');
    refused({ pages: [] }, 'it read as no pages');
    refused(statement(['Previous balance $1.00']), 'it has no statement period');
    refused(statement(['For the period: Feb 30, 2026 to Mar 14, 2026']), 'it has no statement period');
    refused(statement(['For the period: Sep 15, 2026 to Feb 30, 2026']), 'it has no statement period');
    refused(statement(['For the period: Oct 14, 2026 to Sep 15, 2026']), 'it has no statement period');
    refused(statement([period, 'Purchases - Card #4417', 'Jul 1 Jul 2 EARLY $1.00', 'Total purchases $1.00']), 'a line is dated Jul 2, outside its period');
    refused(statement([period, 'Purchases - Card #4417', 'Feb 29 Feb 29 LEAP $1.00', 'Total purchases $1.00']), 'a line is dated Feb 29, outside its period');
    refused(statement([period, 'Purchases - Card #4417', 'Oct 1 Oct 1 NO AMOUNT', '', 'STILL NONE', 'Total purchases $1.00']), 'a line dated Oct 1 has no amount');
    refused(statement([period, 'Purchases - Card #4417', 'Oct 1 Oct 1 LAST LINE']), 'a line dated Oct 1 has no amount');
    refused(statement([period, 'Purchases - Card #4417', 'Oct 1 Oct 1 SHOP $1.00', 'Total purchases $11.00']), 'its purchases are 10.00 off their printed total');
    refused(statement([period, 'Payments received', 'Oct 1 Oct 1 PAYMENT -$1.00', 'Total payments received -$2.50']), 'its payments are 1.50 off their printed total');
    refused(statement([period, 'Previous balance $5.00', 'New balance $5.00', 'Purchases - Card #4417', 'Oct 1 Oct 1 SHOP $1.00']), 'its opening balance and lines are 1.00 off its closing balance');
    refused(statement([period, 'New balance $5.00', 'Purchases - Card #4417', 'Oct 1 Oct 1 SHOP $1.00']), 'it prints neither its balances nor its totals to check its lines against');
  });
}

// The adapter with a fake ctx.pdf: what it reads is the statements above,
// by the name it saved each file under.
const API = 'https://www.ctfs.com';
const TXNS = `${API}/dash/v1/account/retrieveTransactions`;
const STATEMENT = `${API}/dash/v1/account/retrieveStatement`;
const A = 'ctfs-tr-SYNTHETIC-a81f';
const PDF = { data: 'JVBERi0xLjQKJSBTWU5USEVUSUMgQ1RGUyBzdGF0ZW1lbnQsIG5vIHJlYWwgZGF0YQolJUVPRgo=' };
const scopes = load('runner/scope.js');

/**
 * Runs the adapter as tests/helpers/harness-x3a.mjs's runPackage does, its
 * ctx given `pdf` (reading `statements` by file name; an Error is thrown);
 * `since` replaces harness.json's, undefined for none.
 */
async function runWithPdf(options) {
  const { statements, site = pkg.site } = options;
  const since = 'since' in options ? options.since : pkg.setup.since;
  const manifest = runtime.readManifest(pkg.manifest);
  const run = runtime.loadAdapter((defineAdapter) => {
    vm.compileFunction(pkg.source, ['defineAdapter', 'Date'], { filename: pkg.file })(defineAdapter, scopes.fixedDate(Date, Date.parse(pkg.setup.now)));
  });
  const reads = [];
  const pdf = {
    read: async (file, options) => {
      reads.push([file.name, options]);
      const answer = statements[file.name];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const browser = fakeBrowser(site, manifest, pkg.setup, { file: pkg.file, adapterSource: pkg.source });
  const result = await runtime.runAdapter(manifest, (ctx) => run({ ...ctx, pdf }), browser.host, since === undefined ? {} : { since });
  return { result, outputs: browser.outputs, logs: browser.logs, reads };
}

/** CTFS's site, its card A's statemented rows none (so the API's first is November's) and September's statement there. */
const recent = answering(pkg, (method, url, body) => {
  if (url === TXNS && body.category === 'STATEMENTED') return { status: 200, body: { transactions: [] } };
  if (url === STATEMENT && body.transientReference === A && body.statementDate === '2026-09-14') return { status: 200, body: PDF };
  return undefined;
});
const NAMES = { october: 'ctfs-statement-1-2026-10-14.pdf', september: 'ctfs-statement-2-2026-09-14.pdf' };

const NO_READER = 'this runner reads no PDFs: the statements go to Il Conto as files only, their rows unread';

test('a runner that reads no PDFs (pdf_unavailable) or no ctx.pdf: the statements go as files only, and the log says so once', async () => {
  const { runPackage } = await import('./helpers/harness-x3a.mjs');
  // A runner with ctx.pdf and no reader answers pdf_unavailable, as Il Conto's apps do.
  const unavailable = await runPackage(pkg, { pdf: null });
  // Without the capability there is no ctx.pdf at all.
  const raw = JSON.parse(JSON.stringify(pkg.manifest));
  delete raw.capabilities.pdf;
  const without = await runPackage({ ...pkg, manifest: raw }, { pdf: null });
  for (const report of [unavailable, without]) {
    assert.equal(report.logs.filter((l) => l === NO_READER).length, 1);
    assert.equal(report.outputs.balances, undefined);
    assert.deepEqual(report.outputs.statements.map((s) => [s.period_start, s.period_end]), [['2026-09-10', '2026-10-14']]);
    assert.deepEqual(report.result.accounts.map((a) => a.account_id), ['9035']);
  }
});

test("each statement is read; its rows fill only before the API's first, after the last import; its balances", async () => {
  const report = await runWithPdf({ site: recent, statements: { [NAMES.october]: OCTOBER, [NAMES.september]: SEPTEMBER } });
  assert.deepEqual(report.reads, [[NAMES.october, { layout: 'lines' }], [NAMES.september, { layout: 'lines' }]]);
  assert.ok(!report.logs.includes(NO_READER));
  // Card B's billing dates fail, as on its pages.
  assert.deepEqual(report.result.accounts.map((a) => a.account_id), ['9035']);
  const ids = report.outputs.transactions.filter((t) => t.account_id === '4417').map((t) => [t.canonical_id, t.date, t.amount, t.activity_type, t.status]);
  assert.deepEqual(ids, [
    ['ctfs_71830442', '2026-11-13', '-64.18', 'PURCHASE', 'posted'],
    ['ctfs_71830410', '2026-11-05', '250.00', 'PAYMENT', 'posted'],
    ['ctfs_71830477', '2026-11-19', '-41.02', 'PURCHASE', 'pending'],
    ['ctfs_pdf_20260921_PAYMENTTHANKYOU_50000', '2026-09-21', '500.00', 'PAYMENT', 'posted'],
    ['ctfs_pdf_20260929_MAPLEWOODHARDWAREGUE_1999', '2026-09-29', '19.99', 'PURCHASE', 'posted'],
    ['ctfs_pdf_20261003_OTTERCREEKBAKERYGUEL_1275', '2026-10-03', '-12.75', 'PURCHASE', 'posted'],
    ['ctfs_pdf_20261010_RIVERSIDEBOOKSTORONT_29070', '2026-10-10', '-290.70', 'PURCHASE', 'posted'],
    ['ctfs_pdf_20261011_COFFEECART_450', '2026-10-11', '-4.50', 'PURCHASE', 'posted'],
    ['ctfs_pdf_20261011_COFFEECART_450_2', '2026-10-11', '-4.50', 'PURCHASE', 'posted'],
    ['ctfs_pdf_20261013_SUMMITOUTFITTERSDENV_2745', '2026-10-13', '-27.45', 'PURCHASE', 'posted'],
    ['ctfs_pdf_20261014_INTERESTCHARGES_310', '2026-10-14', '-3.10', 'INTEREST', 'posted'],
    // September's August row is before the last import (2026-09-01).
    ['ctfs_pdf_20260904_OTTERCREEKBAKERY_840', '2026-09-04', '-8.40', 'PURCHASE', 'posted'],
  ]);
  const row = report.outputs.transactions.find((t) => t.canonical_id === 'ctfs_pdf_20261003_OTTERCREEKBAKERYGUEL_1275');
  assert.deepEqual(row, {
    canonical_id: 'ctfs_pdf_20261003_OTTERCREEKBAKERYGUEL_1275', date: '2026-10-03', account_id: '4417', activity_type: 'PURCHASE', sub_type: 'PURCHASE',
    amount: '-12.75', currency: 'CAD', status: 'posted', description: 'OTTER CREEK BAKERY GUELPH ON', institution_name: 'CTFS', source: 'ctfs',
  });
  // The statements' own periods; October's balances (September prints none).
  assert.deepEqual(report.outputs.statements.map((s) => [s.file, s.period_start, s.period_end]), [['file-1', '2026-09-15', '2026-10-14'], ['file-2', '2026-08-15', '2026-09-14']]);
  assert.deepEqual(report.outputs.balances, [
    { institution_name: 'CTFS', account_id: '4417', source: 'ctfs', date: '2026-09-14', amount: '-1240.18', currency: 'CAD' },
    { institution_name: 'CTFS', account_id: '4417', source: 'ctfs', date: '2026-10-14', amount: '-1063.19', currency: 'CAD' },
  ]);
});

test("the API's rows win where both cover a day; without a last import, every row before them", async () => {
  // On its own pages the API's first row is 2026-08-30: October's statement adds nothing.
  const own = await runWithPdf({ statements: { [NAMES.october]: OCTOBER } });
  assert.ok(!own.outputs.transactions.some((t) => t.canonical_id.startsWith('ctfs_pdf_')));
  assert.equal(own.outputs.balances.length, 2);
  // After a last import, no balance is where the history starts (ADR-1052).
  assert.equal(own.outputs.balances.some((b) => b.opening), false);
  // An API with no rows: every statement row, the August one too without a last import.
  const none = answering(pkg, (method, url, body) => {
    if (url === TXNS) return { status: 200, body: { transactions: [] } };
    if (url === STATEMENT && body.statementDate === '2026-09-14') return { status: 200, body: PDF };
    return undefined;
  });
  const all = await runWithPdf({ site: none, since: undefined, statements: { [NAMES.october]: OCTOBER, [NAMES.september]: SEPTEMBER } });
  const ids = all.outputs.transactions.map((t) => t.canonical_id);
  assert.equal(ids.length, 10);
  assert.ok(ids.includes('ctfs_pdf_20260830_ANNUALFEEREBATE_500'));
  // September's statement prints no balances: the history starts before any balance read, so none is its opening.
  assert.equal(all.outputs.balances.some((b) => b.opening), false);
  // The earliest billing date's statement read with its balances: its opening balance starts the card's history (ADR-1052).
  const two = answering(pkg, (method, url, body) => {
    if (url === TXNS) return { status: 200, body: { transactions: [] } };
    if (url === 'https://www.ctfs.com/dash/v1/account/retrieveBillingDates') return { status: 200, body: { dates: ['2026-10-14', '2026-09-14'] } };
    if (url === STATEMENT && body.statementDate === '2026-09-14') return { status: 200, body: PDF };
    return undefined;
  });
  const first = await runWithPdf({ site: two, since: undefined, statements: { [NAMES.october]: OCTOBER, [NAMES.september]: OCTOBER } });
  assert.deepEqual(first.outputs.balances.filter((b) => b.opening), [{ institution_name: 'CTFS', account_id: '4417', source: 'ctfs', date: '2026-09-14', amount: '-1240.18', currency: 'CAD', opening: true }]);
});

test("a statement that can't be read or doesn't add up fails its card, saying why; the rest is used", async () => {
  const report = await runWithPdf({
    site: recent,
    statements: {
      [NAMES.october]: new Error('the PDF is a scan: it holds no text (no OCR)'),
      [NAMES.september]: statement(['For the period: Aug 15, 2026 to Sep 14, 2026', 'Purchases - Card #4417', 'Sep 3 Sep 4 SHOP $8.40', 'Total purchases $9.40']),
    },
  });
  assert.equal(report.result.outcome, 'partial');
  assert.deepEqual(report.result.accounts.find((a) => a.account_id === '4417'), {
    account_id: '4417',
    reason: "its statement of 2026-10-14 couldn't be read (the PDF is a scan: it holds no text (no OCR)); its statement of 2026-09-14 isn't used: its purchases are 1.00 off their printed total",
  });
  assert.ok(!report.outputs.transactions.some((t) => t.canonical_id.startsWith('ctfs_pdf_')));
  assert.equal(report.outputs.balances, undefined);
  // Both still go as files, with the periods the billing dates give.
  assert.deepEqual(report.outputs.statements.map((s) => s.period_start), ['2026-09-10', '2026-08-11']);
  const good = await runWithPdf({ site: recent, statements: { [NAMES.october]: OCTOBER, [NAMES.september]: SEPTEMBER } });
  assert.ok(good.outputs.transactions.some((t) => t.canonical_id.startsWith('ctfs_pdf_')));
});
