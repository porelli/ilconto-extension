import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/commbank.js'];
const HOST = { hostname: 'netbank.web.commbank.com.au', pathname: '/banking' };
const plain = (v) => JSON.parse(JSON.stringify(v));
const client = (opts = {}) => loadBank(FILES, { ...HOST, ...opts }).BE.banks.commbank;

// ---------- RSC ----------

test('parseRsc reads text rows by length', () => {
  const c = client();
  // text row first, with no newline after its payload, then JSON rows
  const text = '2:T5,hello0:{"a":"$@1"}\n1:{"success":true,"data":{"content":"$2","filename":"x.csv"}}\n';
  const rows = c.parseRsc(text);
  assert.equal(rows['2'], 'hello');
  assert.equal(rows['0'].a, '$@1');
  const r = c.rscResult(text);
  assert.equal(r.success, true);
  assert.equal(r.data.content, 'hello');
  assert.equal(r.data.filename, 'x.csv');
});

// ---------- CSV ----------

const CSV = [
  '"Transaction Date","Description","Amount","Balance"',
  '"03/07/2021","Salary, July","+1,000.00","+1,090.00"',
  '"02/07/2021","Coffee ""shop""","-10.00","+90.00"',
  '"01/06/2021","Opening deposit","+100.00","+100.00"',
].join('\r\n') + '\r\n';

test('parseCsv converts dates and cents, oldest first', () => {
  const rows = plain(client().parseCsv(CSV));
  assert.deepEqual(rows, [
    { date: '2021-06-01', description: 'Opening deposit', amountCents: 10000, balanceCents: 10000 },
    { date: '2021-07-02', description: 'Coffee "shop"', amountCents: -1000, balanceCents: 9000 },
    { date: '2021-07-03', description: 'Salary, July', amountCents: 100000, balanceCents: 109000 },
  ]);
});

test('parseCsv rejects an unknown header', () => {
  assert.throws(() => client().parseCsv('"Date","Amount"\n"01/01/2021","1.00"'), /unexpected CSV header/);
});

// ---------- Statement cells ----------

const cell = (x, text, w) => ({ x, end: x + (w || text.length * 4), text });
const line = (page, y, ...cells) => ({ page, y, cells });
const HEADER = (page, y) => line(page, y, cell(58, 'Date', 17), cell(89, 'Transaction', 41), cell(362, 'Debit', 23), cell(411, 'Credit', 25), cell(499, 'Balance', 29));
const DEBIT = (t) => cell(385 - t.length * 4, t, t.length * 4); // right-aligned at 385
const CREDIT = (t) => cell(436 - t.length * 4, t, t.length * 4); // right-aligned at 436
const BAL = (t) => cell(484, t, 44);
const DOLLAR_IN_CREDIT = cell(396, '$', 5);
const DOLLAR_IN_DEBIT = cell(403, '$', 3);

function statement() {
  return [
    line(1, 700, cell(400, 'Statement 1', 40)),
    HEADER(1, 437),
    line(1, 418, cell(58, '31 Dec', 25), cell(89, '2020 OPENING BALANCE', 80), BAL('$100.00 CR')),
    line(1, 401, cell(58, '31 Dec', 25), cell(89, 'Coffee shop SYDNEY', 70)),
    line(1, 391, cell(89, 'Card xx1234', 40), DEBIT('10.00'), DOLLAR_IN_CREDIT, BAL('$90.00 CR')),
    line(1, 377, cell(58, '04 Jan Groceries', 60)),
    line(1, 367, cell(89, 'Value Date: 02/01/2021', 80), DEBIT('20.25'), DOLLAR_IN_CREDIT, BAL('$69.75 CR')),
    line(2, 790, cell(400, '(Page 2 of 2)', 40)),
    HEADER(2, 723),
    line(2, 707, cell(58, '05 Jan', 25), cell(89, 'Transfer From Savings', 70)),
    line(2, 697, cell(89, 'Rent share', 40), DOLLAR_IN_DEBIT, CREDIT('1,005.50'), BAL('$1,075.25 CR')),
    line(2, 605, cell(58, '30 Jun', 25), cell(89, '2021 CLOSING BALANCE', 80), BAL('$1,075.25 CR')),
    line(2, 560, cell(61, 'Opening balance', 60), cell(176, '$100.00 CR', 40), cell(484, '$1,075.25 CR', 44)),
    line(2, 509, cell(61, 'Fees', 20), cell(208, '01 Jul', 25), cell(254, '01 Sep', 25)),
  ];
}
const PERIOD = { startDate: '2020-12-31', endDate: '2021-06-30' };

test('parser reads opening, rows and closing', () => {
  const r = plain(client().parseStatementCells(statement(), PERIOD));
  assert.equal(r.opening, 10000);
  assert.equal(r.closing, 107525);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rows.map(x => [x.date, x.amountCents, x.balanceCents]), [
    ['2020-12-31', -1000, 9000],
    ['2021-01-04', -2025, 6975],
    ['2021-01-05', 100550, 107525],
  ]);
});

test('parser joins wrapped descriptions', () => {
  const r = client().parseStatementCells(statement(), PERIOD);
  assert.equal(r.rows[0].description, 'Coffee shop SYDNEY Card xx1234');
  assert.equal(r.rows[1].description, 'Groceries Value Date: 02/01/2021');
  assert.equal(r.rows[2].description, 'Transfer From Savings Rent share');
});

test('parser assigns years across the new year', () => {
  const r = client().parseStatementCells(statement(), PERIOD);
  assert.equal(r.rows[0].date, '2020-12-31');
  assert.equal(r.rows[1].date, '2021-01-04');
});

test('parser reports a balance mismatch', () => {
  const cells = statement();
  cells[4] = line(1, 391, cell(89, 'Card xx1234', 40), DEBIT('11.00'), DOLLAR_IN_CREDIT, BAL('$90.00 CR'));
  const r = client().parseStatementCells(cells, PERIOD);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /2020-12-31/);
});

test('parser ignores the summary block after closing', () => {
  const r = client().parseStatementCells(statement(), PERIOD);
  assert.equal(r.rows.length, 3);
});

test('parser reads DR balances as negative', () => {
  const cells = [
    HEADER(1, 437),
    line(1, 418, cell(58, '01 Jul', 25), cell(89, '2019 OPENING BALANCE', 80), BAL('$5.00 CR')),
    line(1, 401, cell(58, '02 Jul', 25), cell(89, 'Fee', 20), DEBIT('7.00'), DOLLAR_IN_CREDIT, BAL('$2.00 DR')),
    line(1, 300, cell(58, '31 Dec', 25), cell(89, '2019 CLOSING BALANCE', 80), BAL('$2.00 DR')),
  ];
  const r = plain(client().parseStatementCells(cells, { startDate: '2019-07-01', endDate: '2019-12-30' }));
  assert.deepEqual(r.errors, []);
  assert.equal(r.closing, -200);
  assert.deepEqual(r.rows.map(x => [x.date, x.amountCents, x.balanceCents]), [['2019-07-02', -700, -200]]);
});
