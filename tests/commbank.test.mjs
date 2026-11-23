// Il Conto extension: the commbank tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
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

// ---------- Client against a fake NetBank ----------

const ID_CSV = 'a'.repeat(42);
const ID_PDF = 'b'.repeat(42);
const ACCT = '4a8b2c3d-0000-4000-8000-000000000001';
const SAVER = '4a8b2c3d-0000-4000-8000-000000000002';
const CLOSED = '4a8b2c3d-0000-4000-8000-000000000003';

const homeRsc = (accounts) => '0:{"a":"$@1"}\n1:' + JSON.stringify(['$', 'div', null, { children: accounts.map(a => ({
  id: a.id, number: '06 2000 1234' + a.last4, numberHash: 'h-' + a.id, bsb: '062-000', accountName: a.name,
  productName: 'Smart Access', balances: [{ amount: a.balance, currency: 'AUD' }], isClosed: !!a.closed,
})) }]) + '\n';

const FYS = [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026].map(y => ({ label: `${y} - ${y + 1}`, value: { dateFrom: `${y}-07-01`, dateTo: `${y + 1}-06-30` } }));

// statement cells: rows [[ 'DD Mon', desc, cents ]], opening/closing cents
function stmtCells({ opening, rows, closing, open = '01 Jul', close = '30 Dec' }) {
  const fmt = (c) => `$${(Math.abs(c) / 100).toFixed(2)} ${c < 0 ? 'DR' : 'CR'}`;
  const amt = (c) => (Math.abs(c) / 100).toFixed(2);
  const lines = [HEADER(1, 437), line(1, 418, cell(58, open, 25), cell(89, 'OPENING BALANCE', 60), BAL(fmt(opening)))];
  let bal = opening, y = 400;
  for (const [d, desc, c] of rows) {
    bal += c;
    lines.push(line(1, y--, cell(58, d, 25), cell(89, desc, 40), c < 0 ? DEBIT(amt(c)) : CREDIT(amt(c)), BAL(fmt(bal))));
  }
  lines.push(line(1, 100, cell(58, close, 25), cell(89, 'CLOSING BALANCE', 60), BAL(fmt(closing === undefined ? bal : closing))));
  return lines;
}

function netbank(over = {}) {
  const csvRows = over.csvRows || [ // newest first, like NetBank
    ['18/11/2026', 'Salary', '+985.25', '+1,075.25'],
    ['02/06/2021', 'Coffee', '-10.00', '+90.00'],
  ];
  const statements = over.statements || {
    s1: { startDate: '2019-07-01', date: '2019-12-30', cells: stmtCells({ opening: 5000, rows: [['01 Aug', 'Deposit', 5000]] }) },
    s2: { startDate: '2019-12-31', date: '2020-06-30', cells: stmtCells({ opening: 10000, open: '31 Dec', close: '30 Jun', rows: [['04 Jan', 'Shop', -2025]] }) },
    s3: { startDate: '2020-07-01', date: '2020-12-30', cells: stmtCells({ opening: 7975, rows: [] }) },
    s4: { startDate: '2020-12-31', date: '2021-06-30', cells: stmtCells({ opening: 7975, open: '31 Dec', close: '30 Jun', rows: [['20 May', 'Refund', 2025], ['02 Jun', 'Coffee', -1000]] }) },
  };
  const accounts = over.accounts || [
    { id: ACCT, name: 'Personal account', last4: '5678', balance: 1075.25 },
    { id: CLOSED, name: 'Old account', last4: '9999', balance: 0, closed: true },
  ];
  const chunk = over.chunk !== undefined ? over.chunk :
    `let a=(0,t.createServerReference)("${ID_CSV}",t.callServer,void 0,t.findSourceMapURL,"downloadTransactionReport");` +
    `let b=(0,t.createServerReference)("${ID_PDF}",t.callServer,void 0,t.findSourceMapURL,"downloadStatementPDFBase64");`;
  const log = { csv: [], stmtLists: [], pdfs: [] };
  const rscRow = (obj) => '0:{"a":"$@1"}\n1:' + JSON.stringify(obj) + '\n';
  const textResult = (b64, extra) => `2:T${b64.length.toString(16)},${b64}0:{"a":"$@1"}\n1:` + JSON.stringify({ success: true, data: { content: '$2', ...extra } }) + '\n';
  const responses = (url, opts) => {
    const u = new URL(url, 'https://netbank.web.commbank.com.au');
    const h = opts.headers || {};
    if (over.loggedOut) return { status: 200, body: '<!DOCTYPE html><html>Log on to NetBank</html>' };
    if (opts.method === 'POST') {
      const [args] = JSON.parse(opts.body);
      if (h['next-action'] === ID_CSV) {
        log.csv.push({ from: args.fromDate, to: args.toDate, acct: args.arrangementId });
        const rows = csvRows.filter(r => { const iso = r[0].split('/').reverse().join('-'); return iso >= args.fromDate && iso <= args.toDate; });
        const csv = '"Transaction Date","Description","Amount","Balance"\r\n' + rows.map(r => r.map(x => `"${x}"`).join(',')).join('\r\n');
        return { body: textResult(btoa(csv), { filename: 'x.csv' }) };
      }
      if (h['next-action'] === ID_PDF) {
        log.pdfs.push(args.statement.id);
        if (over.failPdf === args.statement.id) return { body: rscRow({ success: false, error: 'Failed' }) };
        if (over.htmlPdf === args.statement.id) return { body: '<!DOCTYPE html><html>Log on to NetBank</html>' };
        return { body: textResult(btoa('PDF:' + args.statement.id), { filename: 's.pdf' }) };
      }
      return { body: 'Invalid Server Action request.' };
    }
    if (u.pathname.startsWith('/banking/_next/static/chunks/')) return { body: chunk };
    if (u.pathname === '/banking/accounts/statements' && h.RSC !== '1') return { body: '<html><script src="/banking/_next/static/chunks/x1.js"></script></html>' };
    if (u.pathname === '/banking/accounts/statements') {
      const fy = u.searchParams.get('financialYear');
      log.stmtLists.push(fy || 'list');
      const yr = FYS.find(f => f.label === fy);
      const list = yr ? Object.entries(statements).filter(([, s]) => s.date >= yr.value.dateFrom && s.date <= yr.value.dateTo)
        .map(([id, s]) => ({ id, date: s.date, startDate: s.startDate, monthYear: 'x', name: 'x' })) : [];
      return { body: rscRow({ financialYears: FYS, statements: list }) };
    }
    if (u.pathname === '/banking') return { body: homeRsc(accounts) };
    return { status: 404, body: '' };
  };
  const env = loadBank(FILES, { ...HOST, responses });
  env.context.chrome.runtime.sendMessage = (msg, cb) => {
    if (msg.action !== 'parse-pdf') return cb(null);
    const id = atob(msg.base64Data).slice(4);
    cb({ text: '', cells: statements[id].cells });
  };
  return { c: env.BE.banks.commbank, BE: env.BE, log };
}
const collect = () => { const lines = []; const fn = (m) => lines.push(m); fn.lines = lines; return fn; };

test('detectBank returns commbank', () => {
  assert.equal(loadBank(FILES, HOST).BE.detectBank(), 'commbank');
});

test('commbank: accounts from the home payload', async () => {
  const { c } = netbank();
  const accts = plain(await c.fetchAccounts(() => {}));
  assert.equal(accts.length, 1);
  assert.deepEqual(accts[0], { id: ACCT, exportKey: ACCT, type: 'Smart Access', name: 'Personal account …5678', currency: 'AUD', balance: 1075.25 });
});

test('commbank: csv windows step back 5 years and stop on empty', async () => {
  const { c, BE, log } = netbank();
  const accts = await c.fetchAccounts(() => {});
  await c.fetchTransactions(accts, () => {}, () => {}, {});
  const today = BE.localToday();
  assert.equal(log.csv[0].to, today);
  assert.equal(log.csv.length, 3);
  for (let i = 0; i < log.csv.length; i++) {
    const w = log.csv[i];
    const to = new Date(w.to + 'T00:00:00Z');
    const from = new Date(Date.UTC(to.getUTCFullYear() - 5, to.getUTCMonth(), to.getUTCDate() + 1));
    assert.equal(w.from, from.toISOString().slice(0, 10));
    if (i) {
      const prevFrom = new Date(log.csv[i - 1].from + 'T00:00:00Z');
      prevFrom.setUTCDate(prevFrom.getUTCDate() - 1);
      assert.equal(w.to, prevFrom.toISOString().slice(0, 10));
    }
  }
});

test('commbank: range limits csv windows and skips statements', async () => {
  const { c, log } = netbank();
  const accts = await c.fetchAccounts(() => {});
  const lg = collect();
  const { records, status } = await c.fetchTransactions(accts, lg, () => {}, { [ACCT]: { from: '2026-10-01', to: null } });
  assert.deepEqual(log.csv.map(w => w.from), ['2026-10-01']);
  assert.equal(log.pdfs.length, 0);
  assert.deepEqual(plain(records.map(r => r.date.slice(0, 10))), ['2026-11-18']);
  assert.equal(status[ACCT], 'complete');
  assert.ok(lg.lines.some(l => /balance check skipped \(partial export\)/.test(l)));
});

test('commbank: statements only fill before the CSV', async () => {
  const { c } = netbank();
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  const tx = records.filter(r => r.activity_type !== 'BALANCE_ADJUSTMENT');
  assert.deepEqual(plain(tx.map(r => [r.date.slice(0, 10), r.amount]).sort()), [
    ['2019-08-01', '50.00'], ['2020-01-04', '-20.25'], ['2021-05-20', '20.25'], ['2021-06-02', '-10.00'], ['2026-11-18', '985.25'],
  ]);
  assert.equal(status[ACCT], 'complete');
  assert.ok(tx.every(r => r.source === 'commbank' && r.currency === 'AUD' && /^cba_4a8b2c3d_\d{8}_-?\d+_-?\d+$/.test(r.canonical_id)));
});

test('commbank: full range adds labelled adjustment', async () => {
  const { c } = netbank();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  const adj = records.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT');
  assert.equal(adj.length, 1);
  assert.equal(adj[0].amount, '50.00');
  assert.equal(adj[0].date.slice(0, 10), '2019-08-01');
  assert.equal(adj[0].source, 'reconciliation');
  assert.equal(adj[0].description, 'Opening balance before the earliest statement CommBank publishes online');
});

test('commbank: seam mismatch marks partial', async () => {
  const base = { startDate: '2020-12-31', date: '2021-06-30' };
  const { c } = netbank({ statements: {
    s4: { ...base, cells: stmtCells({ opening: 8075, open: '31 Dec', close: '30 Jun', rows: [['20 May', 'Refund', 2025], ['02 Jun', 'Coffee', -1000]] }) },
  } });
  const accts = await c.fetchAccounts(() => {});
  const { status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.equal(status[ACCT], 'partial');
});

test('commbank: failed statement marks partial', async () => {
  const { c } = netbank({ failPdf: 's2' });
  const accts = await c.fetchAccounts(() => {});
  const { status, records } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.equal(status[ACCT], 'partial');
  assert.ok(records.some(r => r.date.startsWith('2026-11-18')));
});

test('commbank: session error is fatal', async () => {
  const { c } = netbank({ loggedOut: true });
  await assert.rejects(c.fetchAccounts(() => {}), /not logged in or session expired/);
  await assert.rejects(c.fetchTransactions([{ id: ACCT, name: 'x', currency: 'AUD', balance: 1 }], () => {}, () => {}, {}), /not logged in or session expired/);
});

test('commbank: missing action id is fatal', async () => {
  const { c } = netbank({ chunk: `let a=(0,t.createServerReference)("${ID_CSV}",t.callServer,void 0,t.findSourceMapURL,"downloadTransactionReport");` });
  const accts = await c.fetchAccounts(() => {});
  await assert.rejects(c.fetchTransactions(accts, () => {}, () => {}, {}), /NetBank changed \(server action downloadStatementPDFBase64 not found\)/);
});

test('commbank: repeated rows get distinct ids', async () => {
  const { c } = netbank({ csvRows: [
    ['18/11/2026', 'Fee reversal', '0.00', '+90.00'],
    ['18/11/2026', 'Fee reversal', '0.00', '+90.00'],
    ['02/06/2021', 'Coffee', '-10.00', '+90.00'],
  ], accounts: [{ id: ACCT, name: 'Personal account', last4: '5678', balance: 90 }] });
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions(accts, () => {}, () => {}, { [ACCT]: { from: '2026-11-01', to: null } });
  const ids = records.map(r => r.canonical_id);
  assert.equal(ids.length, 2);
  assert.equal(new Set(ids).size, 2);
  assert.ok(ids.some(i => i.endsWith('_2')));
});

// ---------- Real-layout quirks (synthetic values) ----------

test('parser reads $-prefixed amounts, split CR and Nil balances', () => {
  const cells = [
    HEADER(1, 442),
    line(1, 424, cell(58, '01 Jul', 25), cell(89, '2019 OPENING BALANCE', 80), cell(529, 'Nil', 10)),
    line(1, 400, cell(58, '01 Jul', 25), cell(89, 'Credit Interest', 50), cell(419, '$0.12', 21), cell(491, '$0.12 CR', 47)),
    line(1, 390, cell(58, '02 Jul', 25), cell(89, 'Deposit', 30), cell(402, '$1,000.00', 38), cell(490, '$1,000.12', 33), cell(526, 'CR', 12)),
    line(1, 300, cell(58, '30 Dec', 25), cell(89, '2019 CLOSING BALANCE', 80), cell(490, '$1,000.12 CR', 48)),
  ];
  const r = plain(client().parseStatementCells(cells, { startDate: '2019-07-01', endDate: '2019-12-30' }));
  assert.deepEqual(r.errors, []);
  assert.equal(r.opening, 0);
  assert.deepEqual(r.rows.map(x => [x.date, x.amountCents, x.balanceCents]), [['2019-07-01', 12, 12], ['2019-07-02', 100000, 100012]]);
});

test('parser strips the margin barcode merged into a row', () => {
  const cells = [
    HEADER(1, 442),
    line(1, 424, cell(58, '01 Jul', 25), cell(89, '2019 OPENING BALANCE', 80), BAL('$100.00 CR')),
    line(1, 410, cell(58, '03 Jul', 25), cell(89, 'Shop one', 40)),
    line(1, 400, cell(20, '0123.45678.9.1 ZZ123R4 0001 SL.R1.S123.D456.O V01.02.03Value Date: 02/07/2019', 160), DEBIT('10.00'), cell(396, '(', 2), BAL('$90.00 CR')),
    line(1, 390, cell(20, '*#*', 9), cell(58, '04 Jul', 25), cell(89, 'Shop two', 40), DEBIT('5.00'), DOLLAR_IN_CREDIT, BAL('$85.00 CR')),
    line(1, 380, cell(20, '0123.45678.9.1 ZZ123R4 0001 SL.R1.S123.D456.O V01.02.0305 Jul Shop three', 190)),
    line(1, 370, cell(89, 'Card xx1234', 40), DEBIT('1.00'), DOLLAR_IN_CREDIT, BAL('$84.00 CR')),
    line(1, 300, cell(58, '30 Dec', 25), cell(89, '2019 CLOSING BALANCE', 80), BAL('$84.00 CR')),
  ];
  const r = plain(client().parseStatementCells(cells, { startDate: '2019-07-01', endDate: '2019-12-30' }));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rows.map(x => [x.date, x.description, x.amountCents]), [
    ['2019-07-03', 'Shop one Value Date: 02/07/2019', -1000],
    ['2019-07-04', 'Shop two', -500],
    ['2019-07-05', 'Shop three Card xx1234', -100],
  ]);
});

test('commbank: statement listed under the next financial year still fills the gap', async () => {
  const { c } = netbank({
    accounts: [{ id: ACCT, name: 'Shared account', last4: '1397', balance: 1075.25 }],
    statements: {
      s1: { startDate: '2020-11-01', date: '2021-04-30', cells: stmtCells({ opening: 0, open: '01 Nov', close: '30 Apr', rows: [] }) },
      s2: { startDate: '2021-05-01', date: '2021-10-31', cells: stmtCells({ opening: 0, open: '01 May', close: '31 Oct', rows: [['10 May', 'Deposit', 10000], ['02 Jun', 'Coffee', -1000]] }) },
    },
  });
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.equal(status[ACCT], 'complete');
  assert.ok(records.some(r => r.date.startsWith('2021-05-10')));
  assert.equal(records.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT').length, 0);
});

// ---------- Final-review fixes ----------

test('commbank: a range starting before the CSV fetches statements', async () => {
  const { c } = netbank();
  const accts = await c.fetchAccounts(() => {});
  const r1 = await c.fetchTransactions(accts, () => {}, () => {}, { [ACCT]: { from: '2021-01-01', to: null } });
  assert.ok(r1.records.some(r => r.date.startsWith('2021-05-20')));
  assert.equal(r1.status[ACCT], 'complete');
  const r2 = await c.fetchTransactions(accts, () => {}, () => {}, { [ACCT]: { from: '2020-01-01', to: '2020-12-31' } });
  assert.deepEqual(plain(r2.records.map(r => r.date.slice(0, 10))), ['2020-01-04']);
});

test('commbank: full export with no statements listed is partial', async () => {
  const { c } = netbank({ statements: {} });
  const accts = await c.fetchAccounts(() => {});
  const { status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.equal(status[ACCT], 'partial');
});

test('parser reports a statement without header, opening or closing', () => {
  const c = client();
  assert.ok(c.parseStatementCells([line(1, 400, cell(58, '01 Jul', 25))], PERIOD).errors.length);
  const noClose = statement().slice(0, 7);
  assert.ok(c.parseStatementCells(noClose, PERIOD).errors.some(e => /closing/i.test(e)));
  const noOpen = statement().filter((_, i) => i !== 2);
  assert.ok(c.parseStatementCells(noOpen, PERIOD).errors.some(e => /opening/i.test(e)));
});

test('commbank: unreadable statement makes the account partial', async () => {
  const s = { startDate: '2020-12-31', date: '2021-06-30', cells: [line(1, 400, cell(58, '01 Jul', 25))] };
  const { c } = netbank({ statements: { s4: s } });
  const accts = await c.fetchAccounts(() => {});
  const { status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.equal(status[ACCT], 'partial');
});

test('commbank: adjustment that is not the opening balance marks partial', async () => {
  // CSV balance jumps by 100.00 without a row: a gap inside the covered span
  const { c } = netbank({
    csvRows: [['18/11/2026', 'Salary', '+985.25', '+1,175.25'], ['02/06/2021', 'Coffee', '-10.00', '+90.00']],
    accounts: [{ id: ACCT, name: 'Personal account', last4: '5678', balance: 1175.25 }],
  });
  const accts = await c.fetchAccounts(() => {});
  const { status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.equal(status[ACCT], 'partial');
});

test('commbank: network failure stops the export', async () => {
  const env = loadBank(FILES, { ...HOST });
  env.BE.pageFetch = async () => { throw new TypeError('Failed to fetch'); };
  const c = env.BE.banks.commbank;
  await assert.rejects(c.fetchTransactions([{ id: ACCT, name: 'x', currency: 'AUD', balance: 1 }], () => {}, () => {}, {}), /request failed/);
});

test('parseRsc counts text-row lengths in bytes', () => {
  const text = '2:T6,héllo0:{"a":"$@1"}\n1:{"success":true,"data":{"content":"$2"}}\n';
  const r = client().rscResult(text);
  assert.equal(r.data.content, 'héllo');
});

// ---------- Deferred review minors ----------

test('parser picks the year closest to the period for a date outside it', () => {
  const cells = [
    HEADER(1, 437),
    line(1, 418, cell(58, '01 Jan', 25), cell(89, '2021 OPENING BALANCE', 80), BAL('$100.00 CR')),
    line(1, 401, cell(58, '31 Dec', 25), cell(89, 'Late posting', 50), DEBIT('10.00'), DOLLAR_IN_CREDIT, BAL('$90.00 CR')),
    line(1, 300, cell(58, '30 Jun', 25), cell(89, '2021 CLOSING BALANCE', 80), BAL('$90.00 CR')),
  ];
  const r = client().parseStatementCells(cells, { startDate: '2021-01-01', endDate: '2021-06-30' });
  assert.equal(r.rows[0].date, '2020-12-31');
});

const NO_AMOUNT = () => [
  HEADER(1, 437),
  line(1, 418, cell(58, '01 Jul', 25), cell(89, '2019 OPENING BALANCE', 80), BAL('$100.00 CR')),
  line(1, 401, cell(58, '05 Jul', 25), cell(89, 'Credit Interest', 50), BAL('$105.00 CR')),
  line(1, 300, cell(58, '30 Dec', 25), cell(89, '2019 CLOSING BALANCE', 80), BAL('$105.00 CR')),
];

test('parser warns when an amount is taken from the balance change', () => {
  const r = plain(client().parseStatementCells(NO_AMOUNT(), { startDate: '2019-07-01', endDate: '2019-12-30' }));
  assert.deepEqual(r.errors, []);
  assert.equal(r.warnings.length, 1);
  assert.deepEqual(r.rows.map(x => [x.date, x.amountCents, x.balanceCents]), [['2019-07-05', 500, 10500]]);
});

test('commbank: statement warnings are logged as a count', async () => {
  const { c } = netbank({ statements: {
    s1: { startDate: '2019-07-01', date: '2019-12-30', cells: NO_AMOUNT() },
  }, csvRows: [['02/06/2021', 'Coffee', '-10.00', '+95.00']], accounts: [{ id: ACCT, name: 'Personal account', last4: '5678', balance: 95 }] });
  const accts = await c.fetchAccounts(() => {});
  const lg = collect();
  await c.fetchTransactions(accts, lg, () => {}, {});
  const w = lg.lines.filter(l => /statement ending 2019-12-30: 1 warning/.test(l));
  assert.equal(w.length, 1);
  assert.ok(!/Credit Interest|105|5\.00/.test(w[0]));
});

test('parser carries a row split across a page break', () => {
  const cells = [
    HEADER(1, 437),
    line(1, 418, cell(58, '01 Jul', 25), cell(89, '2019 OPENING BALANCE', 80), BAL('$100.00 CR')),
    line(1, 60, cell(58, '05 Jul', 25), cell(89, 'Transfer From Savings', 70)),
    line(2, 790, cell(400, 'Statement 2 (Page 2 of 6)', 80)),
    line(2, 770, cell(58, 'Account Number 06 2000 12345678', 120)),
    HEADER(2, 723),
    line(2, 707, cell(89, 'Rent share', 40), DOLLAR_IN_DEBIT, CREDIT('5.00'), BAL('$105.00 CR')),
    line(2, 300, cell(58, '30 Dec', 25), cell(89, '2019 CLOSING BALANCE', 80), BAL('$105.00 CR')),
  ];
  const r = plain(client().parseStatementCells(cells, { startDate: '2019-07-01', endDate: '2019-12-30' }));
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.rows, [{ date: '2019-07-05', description: 'Transfer From Savings Rent share', amountCents: 500, balanceCents: 10500 }]);
});

test('parseCsv rejects an empty or non-numeric amount', () => {
  const h = '"Transaction Date","Description","Amount","Balance"\r\n';
  assert.throws(() => client().parseCsv(h + '"01/06/2021","x","","+1.00"\r\n'), /unexpected amount in CSV export \(NetBank changed its export format\)/);
  assert.throws(() => client().parseCsv(h + '"01/06/2021","x","abc","+1.00"\r\n'), /unexpected amount in CSV export/);
});

test('parseCsv keeps a newline inside a quoted description', () => {
  const csv = '"Transaction Date","Description","Amount","Balance"\r\n"02/07/2021","Coffee\r\nshop","-10.00","+90.00"\r\n"01/07/2021","Tea\nhouse","+100.00","+100.00"\r\n';
  assert.deepEqual(plain(client().parseCsv(csv)), [
    { date: '2021-07-01', description: 'Tea house', amountCents: 10000, balanceCents: 10000 },
    { date: '2021-07-02', description: 'Coffee shop', amountCents: -1000, balanceCents: 9000 },
  ]);
});

test('parser joins a description wrapped over three lines', () => {
  const cells = [
    HEADER(1, 437),
    line(1, 418, cell(58, '01 Jul', 25), cell(89, '2019 OPENING BALANCE', 80), BAL('$100.00 CR')),
    line(1, 401, cell(58, '03 Jul', 25), cell(89, 'Transfer To', 40)),
    line(1, 391, cell(89, 'J Citizen', 40)),
    line(1, 381, cell(89, 'Reference rent', 50)),
    line(1, 371, cell(89, 'Value Date: 02/07/2019', 80), DEBIT('10.00'), DOLLAR_IN_CREDIT, BAL('$90.00 CR')),
    line(1, 300, cell(58, '30 Dec', 25), cell(89, '2019 CLOSING BALANCE', 80), BAL('$90.00 CR')),
  ];
  const r = client().parseStatementCells(cells, { startDate: '2019-07-01', endDate: '2019-12-30' });
  assert.deepEqual(plain(r.errors), []);
  assert.equal(r.rows[0].description, 'Transfer To J Citizen Reference rent Value Date: 02/07/2019');
});

test('commbank: session page from the statement action stops the export', async () => {
  const { c, log } = netbank({ htmlPdf: 's2' });
  const accts = await c.fetchAccounts(() => {});
  await assert.rejects(c.fetchTransactions(accts, () => {}, () => {}, {}), /not logged in or session expired/);
  assert.ok(!log.pdfs.includes('s3'));
});
