// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic CommBank statements as the runtime's PDF reader answers them
// in its cells layout (ctx.pdf.read(file, {layout: "cells"}): pages of rows,
// y and x in points from the page's top left), written by hand on the
// layout content/commbank.js read: a header line naming the columns, amounts
// right-aligned under Debit or Credit, the margin's print code, a summary
// block after the closing balance. Made up, from no real statement. Keyed by
// each statement's last day (tests/adapter-commbank-statements.test.mjs):
// - 2019-12-30: a wrapped description, the margin's code merged into a row,
//   a row carried over a page break, the summary after the closing;
// - 2020-06-30: across the new year, $ amounts, a balance split from its CR,
//   a DR balance, a row without an amount, Nil;
// - 2020-12-30: no rows;
// - 2021-06-30: its last row also the CSV's first, which wins;
// - FIRST: an account's first statement (the operator's live one of
//   2026-11-29, its shape only): it opens at `Nil` in its opening row and its
//   summary, runs over three pages each repeating the column header with no
//   carried or brought-forward line, most rows print no date (the day's
//   date carried from the row that does), most have a running balance, no
//   closing balance row (the summary closes it), and a "Total" line of
//   counts and a fee after the summary.

export const STATEMENTS = {
  "2019-12-30": { pages: [
    { page: 1, rows: [
      {"y":52,"cells":[{"x":400,"end":490,"text":"Statement 1 (Page 1 of 2)"}]},
      {"y":72,"cells":[{"x":58,"end":178,"text":"Account Number 06 2000 0000 1111"}]},
      {"y":105,"cells":[{"x":58,"end":75,"text":"Date"},{"x":89,"end":130,"text":"Transaction"},{"x":362,"end":385,"text":"Debit"},{"x":411,"end":436,"text":"Credit"},{"x":499,"end":528,"text":"Balance"}]},
      {"y":124,"cells":[{"x":58,"end":83,"text":"01 Jul"},{"x":89,"end":169,"text":"2019 OPENING BALANCE"},{"x":484,"end":528,"text":"$50.00 CR"}]},
      {"y":141,"cells":[{"x":58,"end":83,"text":"01 Aug"},{"x":89,"end":169,"text":"Transfer From Synthetic"}]},
      {"y":151,"cells":[{"x":89,"end":119,"text":"Savings"},{"x":403,"end":406,"text":"$"},{"x":416,"end":436,"text":"50.00"},{"x":484,"end":528,"text":"$100.00 CR"}]},
      {"y":165,"cells":[{"x":20,"end":29,"text":"*#*"},{"x":58,"end":83,"text":"05 Aug"},{"x":89,"end":159,"text":"Synthetic Shop One"}]},
      {"y":175,"cells":[{"x":20,"end":180,"text":"0123.45678.9.1 ZZ123R4 0001 SL.R1.S123.D456.O V01.02.03Value Date: 03/08/2019"},{"x":365,"end":385,"text":"10.00"},{"x":396,"end":398,"text":"("},{"x":484,"end":528,"text":"$90.00 CR"}]},
      {"y":782,"cells":[{"x":58,"end":83,"text":"30 Sep"},{"x":89,"end":179,"text":"Transfer From Synthetic Saver"}]},
    ] },
    { page: 2, rows: [
      {"y":52,"cells":[{"x":400,"end":490,"text":"Statement 1 (Page 2 of 2)"}]},
      {"y":72,"cells":[{"x":58,"end":178,"text":"Account Number 06 2000 0000 1111"}]},
      {"y":105,"cells":[{"x":58,"end":75,"text":"Date"},{"x":89,"end":130,"text":"Transaction"},{"x":362,"end":385,"text":"Debit"},{"x":411,"end":436,"text":"Credit"},{"x":499,"end":528,"text":"Balance"}]},
      {"y":121,"cells":[{"x":89,"end":129,"text":"Rent share"},{"x":403,"end":406,"text":"$"},{"x":404,"end":436,"text":"1,005.50"},{"x":484,"end":528,"text":"$1,095.50 CR"}]},
      {"y":180,"cells":[{"x":58,"end":83,"text":"30 Dec"},{"x":89,"end":169,"text":"2019 CLOSING BALANCE"},{"x":484,"end":528,"text":"$1,095.50 CR"}]},
      {"y":640,"cells":[{"x":61,"end":121,"text":"Opening balance"},{"x":176,"end":216,"text":"Total debits"},{"x":300,"end":340,"text":"Total credits"},{"x":484,"end":528,"text":"Closing balance"}]},
      {"y":655,"cells":[{"x":61,"end":81,"text":"Fees"},{"x":208,"end":233,"text":"01 Jul"},{"x":254,"end":279,"text":"01 Sep"}]},
    ] },
  ] },
  "2020-06-30": { pages: [
    { page: 1, rows: [
      {"y":52,"cells":[{"x":400,"end":490,"text":"Statement 2 (Page 1 of 1)"}]},
      {"y":72,"cells":[{"x":58,"end":178,"text":"Account Number 06 2000 0000 1111"}]},
      {"y":105,"cells":[{"x":58,"end":75,"text":"Date"},{"x":89,"end":130,"text":"Transaction"},{"x":362,"end":385,"text":"Debit"},{"x":411,"end":436,"text":"Credit"},{"x":499,"end":528,"text":"Balance"}]},
      {"y":124,"cells":[{"x":58,"end":83,"text":"31 Dec"},{"x":89,"end":169,"text":"2019 OPENING BALANCE"},{"x":484,"end":528,"text":"$1,095.50 CR"}]},
      {"y":141,"cells":[{"x":58,"end":83,"text":"31 Dec"},{"x":89,"end":169,"text":"Synthetic Coffee SYDNEY"}]},
      {"y":151,"cells":[{"x":89,"end":129,"text":"Card xx0000"},{"x":365,"end":385,"text":"10.00"},{"x":396,"end":401,"text":"$"},{"x":484,"end":528,"text":"$1,085.50 CR"}]},
      {"y":165,"cells":[{"x":58,"end":158,"text":"04 Jan Synthetic Groceries"}]},
      {"y":175,"cells":[{"x":89,"end":169,"text":"Value Date: 02/01/2020"},{"x":365,"end":385,"text":"20.25"},{"x":396,"end":401,"text":"$"},{"x":484,"end":528,"text":"$1,065.25 CR"}]},
      {"y":189,"cells":[{"x":58,"end":83,"text":"02 Feb"},{"x":89,"end":139,"text":"Credit Interest"},{"x":419,"end":440,"text":"$0.12"},{"x":490,"end":523,"text":"$1,065.37"},{"x":526,"end":538,"text":"CR"}]},
      {"y":203,"cells":[{"x":58,"end":83,"text":"10 Mar"},{"x":89,"end":179,"text":"Synthetic Loan Repayment"},{"x":353,"end":385,"text":"1,100.00"},{"x":396,"end":401,"text":"$"},{"x":484,"end":528,"text":"$34.63 DR"}]},
      {"y":217,"cells":[{"x":58,"end":83,"text":"11 Mar"},{"x":89,"end":169,"text":"Synthetic Transfer In"},{"x":529,"end":539,"text":"Nil"}]},
      {"y":300,"cells":[{"x":58,"end":83,"text":"30 Jun"},{"x":89,"end":169,"text":"2020 CLOSING BALANCE"},{"x":529,"end":539,"text":"Nil"}]},
      {"y":640,"cells":[{"x":61,"end":121,"text":"Opening balance"},{"x":176,"end":216,"text":"Total debits"},{"x":300,"end":340,"text":"Total credits"},{"x":484,"end":528,"text":"Closing balance"}]},
      {"y":655,"cells":[{"x":61,"end":81,"text":"Fees"},{"x":208,"end":233,"text":"01 Jul"},{"x":254,"end":279,"text":"01 Sep"}]},
    ] },
  ] },
  "2020-12-30": { pages: [
    { page: 1, rows: [
      {"y":52,"cells":[{"x":400,"end":490,"text":"Statement 3 (Page 1 of 1)"}]},
      {"y":72,"cells":[{"x":58,"end":178,"text":"Account Number 06 2000 0000 1111"}]},
      {"y":105,"cells":[{"x":58,"end":75,"text":"Date"},{"x":89,"end":130,"text":"Transaction"},{"x":362,"end":385,"text":"Debit"},{"x":411,"end":436,"text":"Credit"},{"x":499,"end":528,"text":"Balance"}]},
      {"y":124,"cells":[{"x":58,"end":83,"text":"01 Jul"},{"x":89,"end":169,"text":"2020 OPENING BALANCE"},{"x":529,"end":539,"text":"Nil"}]},
      {"y":140,"cells":[{"x":58,"end":83,"text":"30 Dec"},{"x":89,"end":169,"text":"2020 CLOSING BALANCE"},{"x":529,"end":539,"text":"Nil"}]},
    ] },
  ] },
  "2021-06-30": { pages: [
    { page: 1, rows: [
      {"y":52,"cells":[{"x":400,"end":490,"text":"Statement 4 (Page 1 of 1)"}]},
      {"y":72,"cells":[{"x":58,"end":178,"text":"Account Number 06 2000 0000 1111"}]},
      {"y":105,"cells":[{"x":58,"end":75,"text":"Date"},{"x":89,"end":130,"text":"Transaction"},{"x":362,"end":385,"text":"Debit"},{"x":411,"end":436,"text":"Credit"},{"x":499,"end":528,"text":"Balance"}]},
      {"y":124,"cells":[{"x":58,"end":83,"text":"31 Dec"},{"x":89,"end":169,"text":"2020 OPENING BALANCE"},{"x":529,"end":539,"text":"Nil"}]},
      {"y":141,"cells":[{"x":58,"end":83,"text":"20 May"},{"x":89,"end":149,"text":"Synthetic Refund"},{"x":403,"end":406,"text":"$"},{"x":412,"end":436,"text":"100.00"},{"x":484,"end":528,"text":"$100.00 CR"}]},
      {"y":155,"cells":[{"x":58,"end":83,"text":"02 Jun"},{"x":89,"end":149,"text":"Synthetic Coffee"},{"x":365,"end":385,"text":"10.00"},{"x":396,"end":401,"text":"$"},{"x":484,"end":528,"text":"$90.00 CR"}]},
      {"y":300,"cells":[{"x":58,"end":83,"text":"30 Jun"},{"x":89,"end":169,"text":"2021 CLOSING BALANCE"},{"x":484,"end":528,"text":"$90.00 CR"}]},
    ] },
  ] },
};

/**
 * The statement CommBank's synthetic site serves for its Smart Access
 * account (adapters/commbank/pages, written by tests/statement-pdfs.test.mjs):
 * the half year before NetBank's CSV, closing at 963.78, where the CSV's
 * oldest row (-5.00, to 958.78) starts.
 */
export const SITE = { pages: [
  { page: 1, rows: [
    { y: 52, cells: [{ x: 400, end: 490, text: 'Statement 4 (Page 1 of 1)' }] },
    { y: 72, cells: [{ x: 58, end: 178, text: 'Account Number 06 2000 0000 1111' }] },
    { y: 105, cells: [{ x: 58, end: 75, text: 'Date' }, { x: 89, end: 130, text: 'Transaction' }, { x: 362, end: 385, text: 'Debit' }, { x: 411, end: 436, text: 'Credit' }, { x: 499, end: 528, text: 'Balance' }] },
    { y: 124, cells: [{ x: 58, end: 83, text: '31 Dec' }, { x: 99, end: 179, text: '2020 OPENING BALANCE' }, { x: 484, end: 528, text: '$912.40 CR' }] },
    { y: 141, cells: [{ x: 58, end: 83, text: '03 May' }, { x: 99, end: 179, text: 'Synthetic Pharmacy' }, { x: 360, end: 385, text: '18.62' }, { x: 484, end: 528, text: '$893.78 CR' }] },
    { y: 155, cells: [{ x: 58, end: 83, text: '20 May' }, { x: 99, end: 159, text: 'Synthetic Refund' }, { x: 406, end: 436, text: '70.00' }, { x: 484, end: 528, text: '$963.78 CR' }] },
    { y: 300, cells: [{ x: 58, end: 83, text: '30 Jun' }, { x: 99, end: 179, text: '2021 CLOSING BALANCE' }, { x: 484, end: 528, text: '$963.78 CR' }] },
  ] },
] };

const H = (y) => ({ y, cells: [{ x: 58, end: 75, text: 'Date' }, { x: 89, end: 130, text: 'Transaction' }, { x: 362, end: 385, text: 'Debit' }, { x: 411, end: 436, text: 'Credit' }, { x: 499, end: 528, text: 'Balance' }] });
const debit = (y, words, amount, balance) => ({ y, cells: [{ x: 89, end: 169, text: words }, { x: 385 - amount.length * 4, end: 385, text: amount }, ...(balance ? [{ x: 484, end: 528, text: balance }] : [])] });
const credit = (y, words, amount, balance) => ({ y, cells: [{ x: 89, end: 169, text: words }, { x: 436 - amount.length * 4, end: 436, text: amount }, ...(balance ? [{ x: 484, end: 528, text: balance }] : [])] });
const dated = (row, date) => ({ ...row, cells: [{ x: 58, end: 83, text: date }, ...row.cells] });

/** An account's first statement, 2026-07-01 to 2026-09-30: Nil to $1,234.56 CR. */
export const FIRST = { pages: [
  { page: 1, rows: [
    { y: 52, cells: [{ x: 400, end: 490, text: 'Statement 1 (Page 1 of 3)' }] },
    H(105),
    { y: 124, cells: [{ x: 58, end: 83, text: '14 Jul' }, { x: 89, end: 169, text: '2026 OPENING BALANCE' }, { x: 529, end: 539, text: 'Nil' }] },
    dated(credit(141, 'Synthetic Salary', '2,000.00', '$2,000.00 CR'), '15 Jul'),
    debit(155, 'Synthetic Grocer', '45.10', '$1,954.90 CR'),
    // A wrapped description, then its amount without a balance.
    { y: 169, cells: [{ x: 89, end: 169, text: 'Synthetic Transport' }] },
    debit(179, 'Card xx0000', '4.90'),
    debit(193, 'Synthetic Pharmacy', '20.00', '$1,930.00 CR'),
    { y: 780, cells: [{ x: 300, end: 400, text: 'Continued on next page' }] },
  ] },
  { page: 2, rows: [
    { y: 52, cells: [{ x: 400, end: 490, text: 'Statement 1 (Page 2 of 3)' }] },
    H(105),
    dated(debit(124, 'Synthetic Rent', '900.00', '$1,030.00 CR'), '01 Aug'),
    debit(138, 'Synthetic Phone', '30.00', '$1,000.00 CR'),
    credit(152, 'Synthetic Refund', '15.44', '$1,015.44 CR'),
    { y: 780, cells: [{ x: 300, end: 400, text: 'Continued on next page' }] },
  ] },
  { page: 3, rows: [
    { y: 52, cells: [{ x: 400, end: 490, text: 'Statement 1 (Page 3 of 3)' }] },
    H(105),
    dated(credit(124, 'Synthetic Salary', '2,000.00', '$3,015.44 CR'), '15 Sep'),
    debit(138, 'Synthetic Transfer Out', '1,780.88', '$1,234.56 CR'),
    { y: 640, cells: [{ x: 61, end: 121, text: 'Opening balance' }, { x: 176, end: 216, text: 'Total debits' }, { x: 300, end: 340, text: 'Total credits' }, { x: 484, end: 528, text: 'Closing balance' }] },
    { y: 655, cells: [{ x: 61, end: 81, text: 'Nil' }, { x: 176, end: 216, text: '$2,780.88' }, { x: 300, end: 340, text: '$4,015.44' }, { x: 484, end: 528, text: '$1,234.56 CR' }] },
    { y: 690, cells: [{ x: 61, end: 81, text: 'Total' }, { x: 120, end: 125, text: '3' }, { x: 160, end: 165, text: '6' }, { x: 200, end: 205, text: '0' }, { x: 240, end: 245, text: '1' }, { x: 280, end: 285, text: '2' }, { x: 420, end: 436, text: '$2.50' }] },
  ] },
] };
