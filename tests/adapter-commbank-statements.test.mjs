// SPDX-License-Identifier: AGPL-3.0-or-later
// The CommBank adapter's statement PDFs (adapters/commbank, ADR-1003): its
// parser of the PDF reader's cells layout, ported from content/commbank.js,
// on synthetic statements (tests/fixtures/commbank-statements.mjs, the
// reader's answers written by hand, modelled on the layout the content
// script read; no real statement), and its wiring: the statements listed, saved, read
// with `ctx.pdf` (the harness's reader answering those fixtures) and
// checked, or only saved when the runtime has no reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { FIRST, STATEMENTS as FIXTURES } from './fixtures/commbank-statements.mjs';
import { ADAPTERS, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'commbank');
const FILE = path.join(DIR, 'adapter.js');
const STATEMENTS = '/banking/accounts/statements';
const CHUNK = '/banking/_next/static/chunks/app/statements-synthetic.js';
const EXPORT_ID = `7f3a9c${'0'.repeat(34)}c0ffee01`;
const PDF_ID = `7f3a9c${'0'.repeat(34)}c0ffee02`;
const ACCOUNT = 'arr-0001-synth';
const plain = (v) => JSON.parse(JSON.stringify(v));
const fixture = (date) => structuredClone(FIXTURES[date]);

// The adapter's own functions: adapter.js evaluated as the realm does, its
// declarations read from its context.
const scope = vm.createContext({ defineAdapter: () => {}, URL, URLSearchParams, TextEncoder, TextDecoder });
vm.runInContext(fs.readFileSync(FILE, 'utf8'), scope, { filename: FILE });
const { statementLines, parseStatement, statementProblem, dateInPeriod } = scope;
const parse = (read, startDate, endDate) => plain(parseStatement(statementLines(read), { startDate, endDate }));
const cell = (x, t, w) => ({ x, end: x + (w ?? t.length * 4), text: t });
const HEADER = { y: 100, cells: [cell(58, 'Date', 17), cell(89, 'Transaction', 41), cell(362, 'Debit', 23), cell(411, 'Credit', 25), cell(499, 'Balance', 29)] };
const DEBIT = (t) => cell(385 - t.length * 4, t, t.length * 4);
const BAL = (t) => cell(484, t, 44);
const page = (...rows) => ({ pages: [{ page: 1, rows: [HEADER, ...rows.map((cells, i) => ({ y: 120 + i * 10, cells }))] }] });
const opening = (t) => [cell(58, '01 Jul', 25), cell(89, 'OPENING BALANCE', 60), BAL(t)];
const closing = (t) => [cell(58, '30 Dec', 25), cell(89, 'CLOSING BALANCE', 60), BAL(t)];
const H2 = ['2019-07-01', '2019-12-30'];

test('a statement: opening, rows wrapped and carried over a page break, closing; the summary after it ignored', () => {
  const r = parse(fixture('2019-12-30'), ...H2);
  assert.deepEqual([r.opening, r.closing, r.errors, r.warnings], [5000, 109550, [], []]);
  assert.deepEqual(r.rows, [
    { date: '2019-08-01', description: 'Transfer From Synthetic Savings', amount: 5000, balance: 10000 },
    { date: '2019-08-05', description: 'Synthetic Shop One Value Date: 03/08/2019', amount: -1000, balance: 9000 },
    { date: '2019-09-30', description: 'Transfer From Synthetic Saver Rent share', amount: 100550, balance: 109550 },
  ]);
  assert.equal(statementProblem(r), null);
});

test("an account's first statement: Nil opening in its row and summary, pages without carried lines, undated rows of the day before, closed by its summary, its Total line no row", () => {
  const r = parse(structuredClone(FIRST), '2026-07-01', '2026-09-30');
  assert.deepEqual([r.opening, r.closing, r.errors, r.warnings], [0, 123456, [], []]);
  assert.deepEqual(r.rows.map((x) => [x.date, x.description, x.amount, x.balance]), [
    ['2026-07-15', 'Synthetic Salary', 200000, 200000],
    ['2026-07-15', 'Synthetic Grocer', -4510, 195490],
    ['2026-07-15', 'Synthetic Transport Card xx0000', -490, 195000],
    ['2026-07-15', 'Synthetic Pharmacy', -2000, 193000],
    ['2026-08-01', 'Synthetic Rent', -90000, 103000],
    ['2026-08-01', 'Synthetic Phone', -3000, 100000],
    ['2026-08-01', 'Synthetic Refund', 1544, 101544],
    ['2026-09-15', 'Synthetic Salary', 200000, 301544],
    ['2026-09-15', 'Synthetic Transfer Out', -178088, 123456],
  ]);
  assert.equal(statementProblem(r), null);
  // Its opening "Nil" wherever the reader put it on its row (here, under Credit), never a later line's balance.
  const moved = structuredClone(FIRST);
  moved.pages[0].rows[2].cells[2] = { x: 425, end: 436, text: 'Nil' };
  assert.deepEqual([parse(moved, '2026-07-01', '2026-09-30').opening, statementProblem(parse(moved, '2026-07-01', '2026-09-30'))], [0, null]);
  // With no opening row, the summary's; a summary that disagrees with the row is said.
  const noRow = structuredClone(FIRST);
  noRow.pages[0].rows.splice(2, 1);
  assert.deepEqual([parse(noRow, '2026-07-01', '2026-09-30').opening, statementProblem(parse(noRow, '2026-07-01', '2026-09-30'))], [0, null]);
  const other = structuredClone(FIRST);
  other.pages[2].rows[5].cells[0].text = '$5.00';
  assert.match(statementProblem(parse(other, '2026-07-01', '2026-09-30')), /^its summary opens at 5\.00, its opening row at 0\.00$/);
  // A DR closing in the summary.
  const owed = structuredClone(FIRST);
  owed.pages[2].rows[5].cells[3].text = '$1,234.56 DR';
  assert.equal(parse(owed, '2026-07-01', '2026-09-30').closing, -123456);
});

test("an account's first statement with a wrong line still fails its check, with the difference", () => {
  const wrong = structuredClone(FIRST);
  // One amount misread (45.10 as 45.01), its balance unchanged: the row doesn't follow, and the total is off.
  wrong.pages[0].rows[4].cells[1].text = '45.01';
  const r = parse(wrong, '2026-07-01', '2026-09-30');
  assert.match(statementProblem(r), /^its opening balance 0\.00 and its lines make 1234\.65, its closing balance is 1234\.56 \(a difference of -0\.09\)$/);
  assert.ok(r.errors.includes("2026-07-15: its balance doesn't follow from the row before"));
});

test('across the new year: $ amounts, a balance split from its CR, DR, Nil, an amount from the balance change', () => {
  const r = parse(fixture('2020-06-30'), '2019-12-31', '2020-06-30');
  assert.deepEqual([r.opening, r.closing, r.errors], [109550, 0, []]);
  assert.deepEqual(r.rows.map((x) => [x.date, x.description, x.amount, x.balance]), [
    ['2019-12-31', 'Synthetic Coffee SYDNEY Card xx0000', -1000, 108550],
    ['2020-01-04', 'Synthetic Groceries Value Date: 02/01/2020', -2025, 106525],
    ['2020-02-02', 'Credit Interest', 12, 106537],
    ['2020-03-10', 'Synthetic Loan Repayment', -110000, -3463],
    ['2020-03-11', 'Synthetic Transfer In', 3463, 0],
  ]);
  assert.deepEqual(r.warnings, ['2020-03-11: amount taken from the balance change']);
  assert.equal(statementProblem(r), null);
  const none = parse(fixture('2020-12-30'), '2020-07-01', '2020-12-30');
  assert.deepEqual([none.opening, none.closing, none.rows], [0, 0, []]);
});

test('a box beside the table, which a reader sorting by height puts among the rows, is neither a balance nor a row', () => {
  // Right of the balances: on the balances' and rows' baselines, and between a row's lines.
  const BOX = (t) => cell(560, t, 30);
  const r = parse(page(
    [...opening('$50.00 CR'), BOX('$5,000.00')],
    [BOX('Overdraft limit')],
    [cell(58, '05 Aug', 25), cell(89, 'Synthetic Shop', 56)],
    [BOX('$1,000.00')],
    [cell(89, 'Value Date: 03/08/2019', 88), DEBIT('10.00'), BAL('$40.00 CR'), BOX('BSB 06 2000')],
    [...closing('$40.00 CR'), BOX('CR')],
  ), ...H2);
  assert.deepEqual([r.opening, r.closing, r.errors, r.warnings], [5000, 4000, [], []]);
  assert.deepEqual(r.rows, [{ date: '2019-08-05', description: 'Synthetic Shop Value Date: 03/08/2019', amount: -1000, balance: 4000 }]);
});

test("a date outside the period takes the year nearest it", () => {
  assert.equal(dateInPeriod(2, 'Jan', '2021-01-05', '2021-06-30'), '2021-01-02');
  assert.equal(dateInPeriod(28, 'Dec', '2021-01-05', '2021-06-30'), '2020-12-28');
});

test("what doesn't add up: the difference, a row that doesn't follow, no table, opening or closing", () => {
  const short = parse(page(opening('$100.00 CR'), [cell(58, '02 Jul', 25), cell(89, 'Fee', 20), DEBIT('10.00'), BAL('$90.00 CR')], closing('$95.00 CR')), ...H2);
  assert.equal(statementProblem(short), 'its opening balance 100.00 and its lines make 90.00, its closing balance is 95.00 (a difference of +5.00)');
  const over = parse(page(opening('$100.00 CR'), [cell(58, '02 Jul', 25), cell(89, 'Fee', 20), DEBIT('10.00'), BAL('$90.00 CR')], closing('$80.00 CR')), ...H2);
  assert.match(statementProblem(over), /\(a difference of -10\.00\)$/);
  // Two rows whose balances don't follow, adding up all the same.
  const wrong = parse(page(
    opening('$100.00 CR'),
    [cell(58, '02 Jul', 25), cell(89, 'One', 20), DEBIT('10.00'), BAL('$95.00 CR')],
    [cell(58, '03 Jul', 25), cell(89, 'Two', 20), DEBIT('5.00'), BAL('$85.00 CR')],
    closing('$85.00 CR'),
  ), ...H2);
  assert.equal(statementProblem(wrong), "2019-07-02: its balance doesn't follow from the row before");
  assert.equal(wrong.errors.length, 2);
  assert.equal(statementProblem(parse({ pages: [{ page: 1, rows: [{ y: 1, cells: [cell(58, 'Nothing here', 50)] }] }] }, ...H2)), 'no transaction table found');
  // Before any opening: a row without an amount, one without a balance.
  const open = parse(page(
    [cell(58, '01 Jul', 25), cell(89, 'Odd', 20), BAL('$1.00 CR')],
    [cell(58, '02 Jul', 25), cell(89, 'Fee', 20), DEBIT('1.00')],
    [cell(300, 'a line right of the dates', 20)],
    closing('$0.00 CR'),
  ), ...H2);
  assert.equal(statementProblem(open), '2019-07-01: a row without an amount');
  assert.deepEqual(open.rows, [{ date: '2019-07-02', description: 'Fee', amount: -100, balance: null }]);
  const cut = parse(page(opening('$100.00 CR'), [cell(58, '02 Jul', 25), cell(89, 'Fee', 20), DEBIT('10.00')]), ...H2);
  assert.equal(statementProblem(cut), 'no closing balance found (the statement is cut short?)');
  assert.deepEqual(cut.rows.map((x) => x.balance), [9000]);
});

test("the reader's answer: pages without rows and rows without cells are empty; no pages isn't one", () => {
  assert.deepEqual(plain(statementLines({ pages: [{ page: 1 }, { page: 2, rows: [{ y: 3 }] }] })), [{ page: 2, cells: [] }]);
  for (const answer of [null, {}, { pages: 'x' }]) assert.throws(() => statementLines(answer), /the PDF reader answered no pages/);
});

// ---------- The wiring ----------

const rsc = (value) => text(`0:{"a":"$@1"}\n1:${JSON.stringify(value)}\n`);
const csvOf = (rows) => Buffer.from(`Transaction Date,Description,Amount,Balance\n${rows.map((r) => r.join(',')).join('\n')}\n`).toString('base64');
const exported = (rows) => rsc({ success: true, data: { content: csvOf(rows), fileName: 'synthetic.csv' } });
/** The CSV, newest first, as NetBank answers it: from June 2021. */
const CSV = [['18/11/2026', 'Synthetic Salary', '+985.25', '+1075.25'], ['02/06/2021', 'Synthetic Coffee', '-10.00', '+90.00']];
const FYS = [2019, 2020, 2021].map((y) => ({ label: `${y} - ${y + 1}`, value: { dateFrom: `${y}-07-01`, dateTo: `${y + 1}-06-30` } }));
const LISTED = [
  { id: 'st-1', startDate: '2019-07-01', date: '2019-12-30' },
  { id: 'st-2', startDate: '2019-12-31', date: '2020-06-30' },
  { id: 'st-3', startDate: '2020-07-01', date: '2020-12-30' },
  { id: 'st-4', startDate: '2020-12-31', date: '2021-06-30' },
];
const pdfBytes = (id) => Buffer.from(`%PDF-1.4 synthetic statement ${id}`).toString('base64');
/** A PDF answered as NetBank does: base64 in a text row. */
const pdfAnswer = (id) => {
  const b64 = pdfBytes(id);
  return text(`2:T${b64.length.toString(16)},${b64}0:{"a":"$@1"}\n1:{"success":true,"data":{"content":"$2","fileName":"s.pdf"}}\n`);
};

/**
 * NetBank for a run over all its history: the first account's CSV, its
 * statements (`listed`, answered by `pdf`), none for the second.
 */
function netbank({ csv = CSV, listed = LISTED, pdf = (s) => pdfAnswer(s.id), chunk } = {}) {
  const asked = { lists: [], pdfs: [] };
  const answer = (m, url, body, headers) => {
    if (chunk !== undefined && m === 'GET' && url.pathname === CHUNK) return text(chunk);
    if (m === 'GET' && url.pathname === STATEMENTS && url.searchParams.has('accountId')) {
      const year = url.searchParams.get('financialYear');
      asked.lists.push(`${url.searchParams.get('accountId')} ${year ?? 'years'}`);
      if (url.searchParams.get('accountId') !== ACCOUNT) return rsc({ financialYears: [], statements: [] });
      const fy = FYS.find((f) => f.label === year);
      const statements = fy ? listed.filter((s) => s.date >= fy.value.dateFrom && s.date <= fy.value.dateTo).map((s) => ({ ...s, monthYear: 'synthetic', name: 'Statement' })) : [];
      return rsc({ financialYears: FYS, statements });
    }
    if (m !== 'POST' || url.pathname !== STATEMENTS) return undefined;
    const [args] = JSON.parse(body);
    if (headers['next-action'] === PDF_ID) {
      asked.pdfs.push(args.statement.id);
      return pdf(listed.find((s) => s.id === args.statement.id), args);
    }
    assert.equal(headers['next-action'], EXPORT_ID);
    if (args.arrangementId !== ACCOUNT) return exported([]);
    return exported(csv.filter((r) => { const iso = r[0].split('/').reverse().join('-'); return iso >= args.fromDate && iso <= args.toDate; }));
  };
  return { answer, asked };
}

/** The reader: each saved statement's fixture, by the id its synthetic bytes name. */
const DATES = { 'st-1': '2019-12-30', 'st-2': '2020-06-30', 'st-3': '2020-12-30', 'st-4': '2021-06-30' };
const reads = [];
const reader = (change = (read) => read) => (file, init) => {
  const id = Buffer.from(file.bytes).toString().split(' ').pop();
  reads.push([file.name, init.layout]);
  return change(fixture(DATES[id]), id);
};
const failure = (report) => Object.fromEntries(report.result.accounts.map((a) => [a.account_id, a.reason]));
const ids = (report) => (report.outputs.transactions || []).map((t) => t.canonical_id);
// The first account's rows dated before its CSV's first (2 June 2021): the statements'.
const fromStatements = (report) => ids(report).filter((i) => i.startsWith('cba_arr-0001_') && i.slice(13, 21) < '20210602');

test('over all its history: the statements before the CSV read as rows and balances, the CSV winning where both cover', async () => {
  const { answer, asked } = netbank();
  reads.length = 0;
  const report = await runAdapter(DIR, { since: undefined, answer, pdf: reader() });
  assert.equal(report.result.outcome, 'complete', JSON.stringify(report.result));
  assert.deepEqual(asked.lists, [`${ACCOUNT} years`, `${ACCOUNT} 2019 - 2020`, `${ACCOUNT} 2020 - 2021`, `${ACCOUNT} 2021 - 2022`, 'arr-0002-synth years']);
  assert.deepEqual(asked.pdfs, ['st-1', 'st-2', 'st-3', 'st-4']);
  assert.deepEqual(report.files.map((f) => [f.id, f.name, f.media_type, f.from]), [1, 2, 3, 4].map((n) => [`file-${n}`, `commbank-1-statement-${LISTED[n - 1].date}.pdf`, 'application/pdf', 'bytes']));
  assert.deepEqual(reads, report.files.map((f) => [f.name, 'cells']));
  // The CSV's rows, then the statements' before its first (2 June 2021): its row of that day is the CSV's.
  assert.deepEqual(ids(report), [
    'cba_arr-0001_20210602_-1000_9000', 'cba_arr-0001_20261118_98525_107525',
    'cba_arr-0001_20190801_5000_10000', 'cba_arr-0001_20190805_-1000_9000', 'cba_arr-0001_20190930_100550_109550',
    'cba_arr-0001_20191231_-1000_108550', 'cba_arr-0001_20200104_-2025_106525', 'cba_arr-0001_20200202_12_106537',
    'cba_arr-0001_20200310_-110000_-3463', 'cba_arr-0001_20200311_3463_0', 'cba_arr-0001_20210520_10000_10000',
  ]);
  const statementRow = report.outputs.transactions.find((t) => t.canonical_id === 'cba_arr-0001_20200310_-110000_-3463');
  assert.deepEqual(statementRow, {
    canonical_id: 'cba_arr-0001_20200310_-110000_-3463', date: '2020-03-10', account_id: ACCOUNT, activity_type: 'DEBIT', amount: '-1100.00',
    currency: 'AUD', status: 'posted', description: 'Synthetic Loan Repayment', institution_name: 'CommBank', source: 'commbank',
  });
  // Today's balances, then each statement's opening and closing, once a day.
  assert.deepEqual(report.outputs.balances.slice(2).map((b) => [b.account_id, b.date, b.amount, b.source]), [
    [ACCOUNT, '2019-06-30', '50.00', 'commbank'], [ACCOUNT, '2019-12-30', '1095.50', 'commbank'],
    [ACCOUNT, '2020-06-30', '0.00', 'commbank'], [ACCOUNT, '2020-12-30', '0.00', 'commbank'], [ACCOUNT, '2021-06-30', '90.00', 'commbank'],
  ]);
  assert.equal(report.outputs.statements, undefined, 'statements read as rows go as rows only');
  assert.ok(report.logs.includes('Smart Access 1111: 9 transactions from 4 statements'));
  assert.ok(report.logs.includes('Smart Access 1111: statement ending 2020-06-30: 1 amounts taken from the balance change'));
  assert.ok(report.logs.includes('NetBank Saver 2222: no statements listed before 2026-11-21'));
});

test("a statement row's id is the one content/commbank.js gave it, the CSV's form, the same every run", async () => {
  const { answer } = netbank();
  const [one, two] = [await runAdapter(DIR, { since: undefined, answer, pdf: reader() }), await runAdapter(DIR, { since: undefined, answer, pdf: reader() })];
  assert.deepEqual(ids(one), ids(two));
  // The content script's scheme (content/commbank.js before b5bc2da), for the
  // statements' rows as for the CSV's: `cba_<account id's first 8>_<date>_<cents>_<balance in cents>`.
  const row = one.outputs.transactions.find((t) => t.date === '2019-08-05');
  assert.equal(row.canonical_id, 'cba_arr-0001_20190805_-1000_9000');
  assert.equal(new Set(ids(one)).size, ids(one).length);
});

test('from a last import before the CSV: only the statements since then, their rows and balances since then', async () => {
  const { answer, asked } = netbank();
  const report = await runAdapter(DIR, { since: '2020-01-15', answer, pdf: reader() });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(asked.pdfs, ['st-2', 'st-3', 'st-4']);
  assert.deepEqual(fromStatements(report), [
    'cba_arr-0001_20200202_12_106537', 'cba_arr-0001_20200310_-110000_-3463', 'cba_arr-0001_20200311_3463_0', 'cba_arr-0001_20210520_10000_10000',
  ]);
  assert.deepEqual(report.outputs.balances.slice(2).map((b) => b.date), ['2020-06-30', '2020-12-30', '2021-06-30']);
  // A last import after the CSV's start reads no statements (the synthetic run's own).
  const recent = await runAdapter(DIR, { since: '2021-06-01', answer, pdf: reader() });
  assert.equal(recent.files.length, 0);
  assert.ok(!recent.requests.some((r) => new URL(r.url).searchParams.has('accountId')));
});

test('a runner that reads no PDFs (pdf_unavailable) or no ctx.pdf: the statements saved as files for Il Conto, and the log says so', async () => {
  // A runner with ctx.pdf and no reader answers pdf_unavailable, as Il Conto's apps do.
  const { answer } = netbank();
  const report = await runAdapter(DIR, { since: undefined, answer, pdf: null });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(ids(report), ['cba_arr-0001_20210602_-1000_9000', 'cba_arr-0001_20261118_98525_107525']);
  assert.deepEqual(report.outputs.statements, LISTED.map((s, i) => ({
    account_id: ACCOUNT, institution_name: 'CommBank', source: 'commbank_statement', file: `file-${i + 1}`, period_start: s.startDate, period_end: s.date,
  })));
  assert.equal(report.outputs.balances.length, 2);
  assert.ok(report.logs.includes('this runner reads no PDFs: 4 statements saved as files, their rows not read'));
  // A manifest without `pdf` has no ctx.pdf: the same run.
  const raw = JSON.parse(fs.readFileSync(path.join(DIR, 'adapter.json'), 'utf8'));
  const { pdf: _, ...capabilities } = raw.capabilities;
  const without = await runAdapter(DIR, { since: undefined, answer, pdf: reader(), manifest: { ...raw, capabilities } });
  assert.deepEqual([without.result, without.outputs, without.logs], [report.result, report.outputs, report.logs]);
});

test("a statement that doesn't add up fails its account with the difference, and goes as a file; the others still read", async () => {
  const { answer } = netbank();
  const broken = (read, id) => {
    if (id !== 'st-2') return read;
    const row = read.pages[0].rows.find((r) => r.cells.some((c) => c.text === 'Synthetic Loan Repayment'));
    row.cells.find((c) => c.text === '1,100.00').text = '1,000.00';
    return read;
  };
  const report = await runAdapter(DIR, { since: undefined, answer, pdf: reader(broken) });
  assert.equal(report.result.outcome, 'partial');
  assert.equal(failure(report)[ACCOUNT],
    "its statement ending 2020-06-30 doesn't add up: its opening balance 1095.50 and its lines make 100.00, its closing balance is 0.00 (a difference of -100.00); saved as a file");
  assert.deepEqual(report.outputs.statements.map((s) => s.period_end), ['2020-06-30']);
  assert.ok(!ids(report).some((i) => /^cba_.*_(20191231|20200[1-6]\d\d)_/.test(i)));
  assert.equal(fromStatements(report).length, 4);
});

test("a statement the reader refuses, or answers without pages, fails its account only", async () => {
  const { answer } = netbank();
  const refused = reader((read, id) => {
    if (id === 'st-1') throw Object.assign(new Error('the PDF is scanned: it has no text to read (no OCR)'), { name: 'Refused', code: 'pdf_unreadable' });
    return id === 'st-3' ? { nothing: true } : read;
  });
  const report = await runAdapter(DIR, { since: undefined, answer, pdf: refused });
  assert.equal(report.result.outcome, 'partial');
  assert.equal(failure(report)[ACCOUNT], [
    'its statement ending 2019-12-30 couldn\'t be read (the PDF is scanned: it has no text to read (no OCR)): saved as a file',
    "its statement ending 2020-12-30 couldn't be read (the PDF reader answered no pages): saved as a file",
  ].join('; '));
  assert.deepEqual(report.outputs.statements.map((s) => s.file), ['file-1', 'file-3']);
  assert.equal(fromStatements(report).length, 6);
});

test("a statement missing between two, and statements that don't join the CSV, fail the account; their rows stay", async () => {
  const { answer } = netbank({ listed: [LISTED[0], LISTED[3]] });
  const report = await runAdapter(DIR, { since: undefined, answer, pdf: reader() });
  assert.equal(failure(report)[ACCOUNT], 'its statement ending 2021-06-30 opens at 0.00, the one before closed at 1095.50: a statement between them is missing');
  assert.equal(fromStatements(report).length, 4);
  const seam = netbank({ csv: [CSV[0], ['02/06/2021', 'Synthetic Coffee', '-10.00', '+95.00']] });
  const joined = await runAdapter(DIR, { since: undefined, answer: seam.answer, pdf: reader() });
  assert.equal(failure(joined)[ACCOUNT], 'its statements end at 100.00, its export starts from 105.00 on 2021-06-02: history between them is missing');
});

test("a statement's download failing: NetBank's error, an error status, no file, the action refused; the next still read", async () => {
  const cases = [
    [rsc({ success: false, error: 'Synthetic failure' }), 'Synthetic failure'],
    [text('', 500), 'it answered 500'],
    [rsc({ success: true, data: { content: '' } }), 'it answered without a file'],
    [text('Error: Invalid Server Action'), 'NetBank refused the action downloadStatementPDFBase64'],
  ];
  for (const [failed, why] of cases) {
    const { answer } = netbank({ pdf: (s) => (s.id === 'st-3' ? failed : pdfAnswer(s.id)) });
    const report = await runAdapter(DIR, { since: undefined, answer, pdf: reader() });
    assert.equal(failure(report)[ACCOUNT], `its statement ending 2020-12-30 didn't load (${why})`);
    assert.equal(fromStatements(report).length, 9);
  }
});

test('the sign-in page in place of a statement, or of its list, ends the run signed out', async () => {
  const pdf = netbank({ pdf: () => text('<html>Log on</html>', 200, 'text/html') });
  assert.equal((await runAdapter(DIR, { since: undefined, answer: pdf.answer, pdf: reader() })).result.outcome, 'signed_out');
  const list = netbank();
  const answer = (m, url, ...rest) => (url.searchParams.has('accountId') ? text('<html>Log on</html>', 200, 'text/html') : list.answer(m, url, ...rest));
  assert.equal((await runAdapter(DIR, { since: undefined, answer, pdf: reader() })).result.outcome, 'signed_out');
});

test("a list that fails fails the account; the statements' action changed or gone fails only the accounts with statements", async () => {
  const list = netbank();
  const gone = (m, url, ...rest) => (url.searchParams.has('accountId') ? text('gone', 500) : list.answer(m, url, ...rest));
  const report = await runAdapter(DIR, { since: undefined, answer: gone, pdf: reader() });
  assert.equal(failure(report)[ACCOUNT], `its statements didn't load (${STATEMENTS} answered 500)`);
  assert.equal(ids(report).length, 2);
  const named = (pdfId) => `(0,r.createServerReference)("${EXPORT_ID}", r.callServer, void 0, r.findSourceMapURL, "downloadTransactionReport");`
    + (pdfId ? `(0,r.createServerReference)("${pdfId}", r.callServer, void 0, r.findSourceMapURL, "downloadStatementPDFBase64");` : '');
  for (const [chunk, why] of [
    [named(null), "NetBank's scripts no longer name downloadStatementPDFBase64"],
    [named('00bb00bb00bb00bb00bb00bb00bb00bb00bb00bb'), "NetBank's release changed its downloadStatementPDFBase64 action: the adapter needs an update with its new id"],
  ]) {
    const { answer, asked } = netbank({ chunk });
    const changed = await runAdapter(DIR, { since: undefined, answer, pdf: reader() });
    assert.equal(changed.result.outcome, 'partial');
    assert.deepEqual(changed.result.accounts, [{ account_id: ACCOUNT, reason: `its 4 statements weren't read: ${why}` }]);
    assert.deepEqual(asked.pdfs, []);
  }
});

test('an older export window failing leaves the statements for a run without the gap; an empty CSV fills from the statements alone', async () => {
  let n = 0;
  const { answer, asked } = netbank();
  const failing = (m, url, body, headers) => {
    if (m === 'POST' && headers['next-action'] === EXPORT_ID && JSON.parse(body)[0].arrangementId === ACCOUNT && (n += 1) === 2) {
      return rsc({ success: false });
    }
    return answer(m, url, body, headers);
  };
  const report = await runAdapter(DIR, { since: undefined, answer: failing, pdf: reader() });
  assert.equal(failure(report)[ACCOUNT], 'its export from 2016-11-21 to 2021-11-20 failed; older history not read');
  assert.deepEqual(asked.lists, ['arr-0002-synth years']);
  const empty = netbank({ csv: [] });
  const only = await runAdapter(DIR, { since: undefined, answer: empty.answer, pdf: reader() });
  assert.equal(only.result.outcome, 'complete');
  // Before tomorrow: every statement row, the 2 June 2021 one too.
  assert.equal(ids(only).length, 10);
  assert.ok(ids(only).includes('cba_arr-0001_20210602_-1000_9000'));
});
