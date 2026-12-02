// SPDX-License-Identifier: AGPL-3.0-or-later
// The BIL adapter's statement reading (adapters/bil/adapter.js): its pure
// functions on synthetic statements as ctx.pdf.read's "lines" give them,
// and the run's wiring on a minimal ctx. The run on its site's real
// synthetic PDFs, read by the extension's reader, is its expected.json and
// tests/adapter-bil.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { ADAPTERS } from './helpers/harness-x3b.mjs';

const source = fs.readFileSync(path.join(ADAPTERS, 'bil', 'adapter.js'), 'utf8');
const world = { defineAdapter: () => {}, URL };
vm.createContext(world);
vm.runInContext(source, world, { filename: path.join(ADAPTERS, 'bil', 'adapter.js') });
const { accountStatement, cardStatement, statementRecords, readStatements } = world;
const plain = (v) => JSON.parse(JSON.stringify(v));

// A synthetic statement of account, two pages, as BILnet prints them.
const STATEMENT = [
  'Votre contrat : 00000000',
  'INFORMATIONS DE COMPTE',
  'Date Communication Valeur Montant',
  'Ancien solde au 31.12.2015 1.000,00 +',
  '28.12 PAIEMENT CARTE DE DEBIT 27.12.15 10,00 -',
  'SYNTHETIC SHOP, LUXEMBOURG (LUX), 27.12.2015 12:00',
  'Référence C.00000001.ABC',
  '05.01 DOMICILIATION 05.01.16 120,50 -',
  'notre référence SYN0000000001',
  'communication MASTERCARD GOLD 0000XXXX4321',
  'RELEVE MASTERCARD AU 20/12/2015',
  'INFORMATIONS DE COMPTE',
  'Page : 2 / 2',
  'Date Communication Valeur Montant',
  '15.01 VIREMENT EN VOTRE FAVEUR 15.01.16 1.234,56 +',
  'SYNTHETIC EMPLOYER SARL',
  'Nouveau solde au 31.01.2016 2.104,06 +',
  'Communication',
  'Some news from the bank.',
];
const CARD = [
  'RELEVÉ CARTE',
  'Relevé de carte(s) au 20/01/2016',
  '02/01/2016 03/01/2016 SYNTHETIC CAFE LUXEMBOURG - 4,50',
  '05/01/2016 06/01/2016 SYNTHETIC STORE NEW YORK 12,00 USD',
  '(1,090909)',
  '- 11,00',
  '10/01/2016 11/01/2016 SYNTHETIC REFUND + 1,50',
  'Total des mouvements - 14,00',
  'Le montant de 14,00 EUR sera débité en date du 05/02/2016 du compte IBAN LU00 0000 0000 0000 0000.',
];

test('a statement of account: balances, rows with their details, the year of a December row', () => {
  const st = plain(accountStatement(STATEMENT));
  assert.deepEqual(st.opening, { date: '2015-12-31', cents: 100000 });
  assert.deepEqual(st.closing, { date: '2016-01-31', cents: 210406 });
  assert.equal(st.adds_up, true);
  assert.deepEqual(st.rows.map((r) => [r.date, r.label, r.cents]), [
    ['2015-12-28', 'PAIEMENT CARTE DE DEBIT', -1000],
    ['2016-01-05', 'DOMICILIATION', -12050],
    ['2016-01-15', 'VIREMENT EN VOTRE FAVEUR', 123456],
  ]);
  // The page header between them is not a detail.
  assert.deepEqual(st.rows[1].details, ['notre référence SYN0000000001', 'communication MASTERCARD GOLD 0000XXXX4321', 'RELEVE MASTERCARD AU 20/12/2015']);
});

test('a document without both balances is not a statement; one that does not add up says so', () => {
  assert.equal(accountStatement(['Arrêté de compte', 'Frais de clôture 5,00-']), null);
  const off = STATEMENT.map((l) => l.replace('1.234,56 +', '1.234,57 +'));
  assert.equal(accountStatement(off).adds_up, false);
});

test('a card statement: rows, a purchase in another currency, its total and its debit day', () => {
  const st = plain(cardStatement(CARD));
  assert.equal(st.total, -1400);
  assert.equal(st.debited, '2016-02-05');
  assert.equal(st.adds_up, true);
  assert.deepEqual(st.rows.map((r) => [r.date, r.label, r.cents, r.foreign ?? null, r.rate ?? null]), [
    ['2016-01-02', 'SYNTHETIC CAFE LUXEMBOURG', -450, null, null],
    ['2016-01-05', 'SYNTHETIC STORE NEW YORK', -1100, '12,00 USD', '1,090909'],
    ['2016-01-10', 'SYNTHETIC REFUND', 150, null, null],
  ]);
  assert.equal(cardStatement(['RELEVÉ CARTE']), null);
  // A foreign row whose amount in EUR never comes doesn't add up.
  assert.equal(cardStatement(CARD.filter((l) => l !== '- 11,00')).adds_up, false);
});

const EUR = { account_id: 'acc-eur', currency: 'EUR' };
const CARD_ACC = { account_id: 'acc-eur-card-4321', currency: 'EUR' };

test("a statement's records: transactions with stable ids and its closing balance", () => {
  const out = plain(statementRecords({ account_id: 'acc-eur', type: 'BIL504', date: '2016-01-31', gduid: 'g1' }, STATEMENT, EUR));
  assert.deepEqual(out.transactions.map((t) => [t.canonical_id, t.date, t.amount, t.description]), [
    ['bil_pdf_g1_1', '2015-12-28', '-10.00', 'PAIEMENT CARTE DE DEBIT · SYNTHETIC SHOP, LUXEMBOURG (LUX), 27.12.2015 12:00'],
    ['bil_pdf_g1_2', '2016-01-05', '-120.50', 'DOMICILIATION · communication MASTERCARD GOLD 0000XXXX4321 · RELEVE MASTERCARD AU 20/12/2015'],
    ['bil_pdf_g1_3', '2016-01-15', '1234.56', 'VIREMENT EN VOTRE FAVEUR · SYNTHETIC EMPLOYER SARL'],
  ]);
  assert.deepEqual(out.transactions[0], { account_id: 'acc-eur', institution_name: 'BIL', source: 'bil', currency: 'EUR', status: 'posted', sub_type: null, canonical_id: 'bil_pdf_g1_1', date: '2015-12-28', activity_type: 'PAIEMENT CARTE DE DEBIT', amount: '-10.00', description: out.transactions[0].description });
  assert.deepEqual(out.balances, [{ institution_name: 'BIL', account_id: 'acc-eur', source: 'bil', date: '2016-01-31', amount: '2104.06', currency: 'EUR' }]);
  assert.deepEqual([out.opening, out.closing], [100000, 210406]);
  // Its opening balance, for when it is its account's first statement: the end of the day before its period (ADR-1052).
  assert.deepEqual(out.opening_balance, { institution_name: 'BIL', account_id: 'acc-eur', source: 'bil', date: '2015-12-31', amount: '1000.00', currency: 'EUR', opening: true });
});

test('the statement that straddles the API keeps only its rows before the API, and no balance', () => {
  const out = plain(statementRecords({ account_id: 'acc-eur', type: 'BIL504', date: '2016-01-31', gduid: 'g1', before: '2016-01-10' }, STATEMENT, EUR));
  assert.deepEqual(out.transactions.map((t) => t.date), ['2015-12-28', '2016-01-05']);
  assert.deepEqual(out.balances, []);
  const early = plain(statementRecords({ account_id: 'acc-eur', type: 'BIL504', date: '2016-01-31', gduid: 'g1', before: '2016-03-01' }, STATEMENT, EUR));
  assert.equal(early.balances.length, 1, 'a statement wholly before the API keeps its balance');
});

test("a card statement's records: its rows, and its total paid from the current account", () => {
  const out = plain(statementRecords({ account_id: 'acc-eur-card-4321', type: 'BIL877', date: '2016-01-20', gduid: 'c1' }, CARD, CARD_ACC));
  assert.deepEqual(out.transactions.map((t) => [t.canonical_id, t.date, t.activity_type, t.amount, t.description]), [
    ['bil_pdf_c1_1', '2016-01-02', 'card', '-4.50', 'SYNTHETIC CAFE LUXEMBOURG'],
    ['bil_pdf_c1_2', '2016-01-05', 'card', '-11.00', 'SYNTHETIC STORE NEW YORK · 12,00 USD at 1,090909'],
    ['bil_pdf_c1_3', '2016-01-10', 'card', '1.50', 'SYNTHETIC REFUND'],
    ['bil_pdf_c1_payment', '2016-02-05', 'card_payment', '14.00', 'Paid from the current account'],
  ]);
  assert.deepEqual(out.balances, []);
  // A zero total is debited from nothing; a foreign row without its rate still reads.
  const zero = ['Total des mouvements + 0,00', 'Le montant de 0,00 EUR sera débité en date du 05/02/2016 du compte.'];
  assert.deepEqual(plain(statementRecords({ account_id: 'c', type: 'BIL877', date: '2016-01-20', gduid: 'c2' }, zero, CARD_ACC)).transactions, []);
  const norate = CARD.filter((l) => l !== '(1,090909)');
  assert.equal(plain(statementRecords({ account_id: 'c', type: 'BIL877', date: '2016-01-20', gduid: 'c3' }, norate, CARD_ACC)).transactions[1].description, 'SYNTHETIC STORE NEW YORK · 12,00 USD');
});

test('statements that are not statements are skipped; those that do not add up are problems', () => {
  assert.deepEqual(plain(statementRecords({ type: 'BIL504', date: 'd' }, ['Arrêté'], EUR)), { skipped: true });
  assert.deepEqual(plain(statementRecords({ type: 'BIL877', date: 'd' }, ['RELEVÉ CARTE'], CARD_ACC)), { skipped: true });
  const off = STATEMENT.map((l) => l.replace('1.234,56 +', '1.234,57 +'));
  assert.deepEqual(plain(statementRecords({ type: 'BIL504', date: 'd' }, off, EUR)), { problem: "the statement of 2016-01-31 doesn't add up, so it was left out" });
  assert.deepEqual(plain(statementRecords({ type: 'BIL877', date: '2016-01-20' }, CARD.filter((l) => l !== '- 11,00'), CARD_ACC)), { problem: "the card statement of 2016-01-20 doesn't add up, so it was left out" });
});

test('reading a run: records of every statement, a missing statement, an unreadable PDF', async () => {
  const next = STATEMENT.map((l) => l.replace('Ancien solde au 31.12.2015 1.000,00 +', 'Ancien solde au 31.01.2016 2.104,06 +').replace('Nouveau solde au 31.01.2016 2.104,06 +', 'Nouveau solde au 29.02.2016 3.208,12 +'));
  const gap = STATEMENT.map((l) => l.replace('Ancien solde au 31.12.2015 1.000,00 +', 'Ancien solde au 31.03.2016 9.000,00 +').replace('Nouveau solde au 31.01.2016 2.104,06 +', 'Nouveau solde au 30.04.2016 10.104,06 +'));
  const files = { f1: STATEMENT, f2: next, f3: gap, f4: ['Arrêté'], f6: CARD, f7: STATEMENT.map((l) => l.replace('1.234,56 +', '1.234,57 +')) };
  const read = async (file, options) => {
    assert.deepEqual(plain(options), { layout: 'lines' });
    if (file === 'f5') throw new Error('not a PDF');
    return { pages: [{ page: 1, lines: files[file].slice(0, 9) }, { page: 2, lines: files[file].slice(9) }] };
  };
  const saved = [
    { account_id: 'acc-eur', type: 'BIL504', date: '2016-01-31', gduid: 'g1', file: 'f1' },
    { account_id: 'acc-eur', type: 'BIL504', date: '2016-02-29', gduid: 'g2', file: 'f2' },
    { account_id: 'acc-eur', type: 'BIL504', date: '2016-04-30', gduid: 'g3', file: 'f3' },
    { account_id: 'acc-eur', type: 'BIL504', date: '2016-04-30', gduid: 'g4', file: 'f4' },
    { account_id: 'acc-eur-card-4321', type: 'BIL877', date: '2016-01-20', gduid: 'c5', file: 'f5' },
    { account_id: 'acc-eur-card-4321', type: 'BIL877', date: '2016-02-20', gduid: 'c6', file: 'f6' },
    { account_id: 'acc-eur', type: 'BIL504', date: '2016-05-31', gduid: 'g7', file: 'f7' },
  ];
  const read_ = await readStatements(read, saved, [EUR, CARD_ACC]);
  const got = { ...plain({ transactions: read_.transactions, balances: read_.balances }), problems: plain([...read_.problems]) };
  assert.equal(got.transactions.length, 3 + 3 + 3 + 4);
  // The account's first statement's opening balance starts its history; the card's statements have none.
  assert.deepEqual(got.balances.map((b) => [b.date, b.opening === true]), [['2015-12-31', true], ['2016-01-31', false], ['2016-02-29', false], ['2016-04-30', false]]);
  // A first statement left out: the next one read starts the history.
  const later = await readStatements(read, [saved[6], saved[1]], [EUR]);
  assert.deepEqual(plain(later.balances).map((b) => [b.date, b.amount, b.opening === true]), [['2016-01-31', '2104.06', true], ['2016-02-29', '3208.12', false]]);
  assert.deepEqual(got.problems, [
    ['acc-eur', ['a statement is missing before the one of 2016-04-30', "the statement of 2016-01-31 doesn't add up, so it was left out"]],
    ['acc-eur-card-4321', ["the statement of 2016-01-20 couldn't be read (not a PDF)"]],
  ]);
});

test("a full run with ctx.pdf reads its statements into transactions and balances", async () => {
  // The adapter's own run, on a minimal ctx: what the runtime gives it once ctx.pdf is pinned.
  let run;
  const own = { defineAdapter: (fn) => { run = fn; }, URL };
  vm.createContext(own);
  vm.runInContext(source, own, { filename: path.join(ADAPTERS, 'bil', 'adapter.js') });
  const KEY = 'oidc.user:https://external-sso-prd.bil.com/realms/customer:bilnet';
  const iban = 'LU280019400644750000';
  const answers = {
    '/ms/t24-account-ms/accounts': { data: [{ resourceId: 'acc-eur', iban, label: 'Current account', category: 'CASH', currency: 'EUR', balance: 1, balanceUpdate: '2026-11-19' }] },
    '/ms/t24-account-ms/accounts/acc-eur/transactions': { data: [{ id: 'API1', date: '2026-10-02', label: 'Charge', amount: -1, currency: 'EUR', structuredInformation: {} }], page: { totalPages: 1 } },
    '/ms/dms-services/dms-api/v1/customers/documents/bilnet/search': { data: { documentInformation: [
      { archivingReference: { gduid: 'g1', mainAssociationId: iban, documentType: { value: 'BIL504' }, issueDate: '2016-01-31T00:00:00Z' }, customerViewDetails: {} },
      { archivingReference: { gduid: 'c1', mainAssociationId: iban, documentType: { value: 'BIL877' }, issueDate: '2016-01-20T00:00:00Z' }, customerViewDetails: { refNumber: 'MASTERCARD GOLD ...4321' } },
      { archivingReference: { gduid: 'bad', mainAssociationId: iban, documentType: { value: 'BIL877' }, issueDate: '2016-02-20T00:00:00Z' }, customerViewDetails: { refNumber: 'MASTERCARD GOLD ...4321' } },
    ] }, page: { totalPages: 1 } },
  };
  const out = { transactions: [], balances: [], statements: [], failed: [], logs: [] };
  const ctx = {
    since: undefined,
    storage: { get: async (k) => (k === KEY ? JSON.stringify({ access_token: 'bil.SYNTHETIC-x' }) : null) },
    fetch: async (url) => { const body = answers[new URL(url).pathname]; return { status: 200, ok: true, text: () => JSON.stringify(body) }; },
    download: async (url) => ({ id: url.match(/documents\/([^/]+)\/versions/)[1] }),
    pdf: { read: async (file) => { if (file === 'bad') throw new Error('not a PDF'); return { pages: [{ page: 1, lines: file === 'g1' ? STATEMENT : CARD }] }; } },
    output: { accounts: async () => {}, balances: async (b) => out.balances.push(...b), transactions: async (t) => out.transactions.push(...t), statements: async (s) => out.statements.push(...s) },
    progress: () => {}, log: (line) => out.logs.push(line), status: (s, r) => out.failed.push([s, r]), accountFailed: (a, r) => out.failed.push([a, r]),
  };
  await run(ctx);
  assert.equal(out.statements.length, 3);
  assert.deepEqual(out.transactions.filter((t) => t.canonical_id.startsWith('bil_pdf_')).map((t) => t.canonical_id), ['bil_pdf_c1_1', 'bil_pdf_c1_2', 'bil_pdf_c1_3', 'bil_pdf_c1_payment', 'bil_pdf_g1_1', 'bil_pdf_g1_2', 'bil_pdf_g1_3']);
  assert.deepEqual(out.balances.map((b) => [b.date, b.opening === true]), [['2026-11-19', false], ['2015-12-31', true], ['2016-01-31', false]]);
  assert.deepEqual(out.failed, [['acc-eur-card-4321', "the statement of 2016-02-20 couldn't be read (not a PDF)"]]);
  // Without ctx.pdf the run only saves them.
  const before = out.transactions.length;
  out.transactions.length = 0; out.statements.length = 0; out.failed.length = 0;
  await run({ ...ctx, pdf: undefined });
  assert.equal(out.statements.length, 3);
  assert.ok(out.transactions.every((t) => !t.canonical_id.startsWith('bil_pdf_')));
  assert.ok(before > out.transactions.length);
  assert.deepEqual(out.failed, []);
  const NO_READER = "this runner reads no PDFs: BIL's statements are saved as files only, unread";
  assert.equal(out.logs.filter((l) => l === NO_READER).length, 1);
  // A runner that reads no PDFs (pdf_unavailable) is the same: no statement's fault, no account failed.
  out.transactions.length = 0; out.statements.length = 0; out.logs.length = 0;
  let asked = 0;
  const unavailable = Object.assign(new Error('this runner reads no PDFs'), { name: 'PdfUnreadable', code: 'pdf_unavailable' });
  await run({ ...ctx, pdf: { read: async () => { asked += 1; throw unavailable; } } });
  assert.equal(asked, 1, 'asked once, the rest left unread');
  assert.equal(out.statements.length, 3);
  assert.ok(out.transactions.every((t) => !t.canonical_id.startsWith('bil_pdf_')));
  assert.deepEqual(out.failed, []);
  assert.equal(out.logs.filter((l) => l === NO_READER).length, 1);
  // Any other refusal is the statement's account's failure.
  out.failed.length = 0;
  const scanned = Object.assign(new Error('the PDF is a scan'), { name: 'PdfUnreadable', code: 'pdf_scanned' });
  await run({ ...ctx, pdf: { read: async () => { throw scanned; } } });
  assert.deepEqual(out.failed.map(([a]) => a).sort(), ['acc-eur', 'acc-eur-card-4321']);
  assert.match(out.failed[0][1], /couldn't be read \(the PDF is a scan\)/);
});

test('the account box among the rows, as a reader sorting by height places it, neither ends the table nor joins a row', () => {
  // Pages read top to bottom: the box beside the rows, its heading merged onto a row's line.
  const sorted = [
    'Date Communication Valeur Montant',
    'Ancien solde au 31.12.2015 1.000,00 +',
    '28.12 PAIEMENT CARTE DE DEBIT 27.12.15 10,00 - INFORMATIONS DE COMPTE',
    'Votre contrat : 00000000 Date : 31.01.2016',
    'SYNTHETIC SHOP, LUXEMBOURG (LUX), 27.12.2015 12:00',
    'Titulaire : M SYNTHETIC HOLDER',
    'INFORMATIONS DE COMPTE',
    '05.01 DOMICILIATION 05.01.16 120,50 - a note beside the row',
    'Page : 1 / 2',
    'Extrait de compte N° 1',
    '15.01 VIREMENT EN VOTRE FAVEUR 15.01.16 1.234,56 +',
    'Nouveau solde au 31.01.2016 2.104,06 + INFORMATIONS DE COMPTE',
  ];
  const st = plain(accountStatement(sorted));
  assert.equal(st.adds_up, true);
  assert.deepEqual(st.rows.map((r) => [r.label, r.cents, r.details]), [
    ['PAIEMENT CARTE DE DEBIT', -1000, ['SYNTHETIC SHOP, LUXEMBOURG (LUX), 27.12.2015 12:00']],
    ['DOMICILIATION', -12050, ['a note beside the row']],
    ['VIREMENT EN VOTRE FAVEUR', 123456, []],
  ]);
});

test('card lines with text from beside them after their amounts still read', () => {
  const sorted = [
    '02/01/2016 03/01/2016 SYNTHETIC CAFE LUXEMBOURG - 4,50 RELEVÉ CARTE',
    '05/01/2016 06/01/2016 SYNTHETIC STORE NEW YORK 12,00 USD Page : 1 / 1',
    '(1,090909) beside',
    '- 11,00 beside',
    '10/01/2016 11/01/2016 SYNTHETIC REFUND + 1,50',
    'Total des mouvements - 14,00 beside',
  ];
  const st = plain(cardStatement(sorted));
  assert.equal(st.adds_up, true);
  assert.deepEqual(st.rows.map((r) => [r.label, r.cents, r.foreign ?? null, r.rate ?? null]), [
    ['SYNTHETIC CAFE LUXEMBOURG', -450, null, null],
    ['SYNTHETIC STORE NEW YORK', -1100, '12,00 USD', '1,090909'],
    ['SYNTHETIC REFUND', 150, null, null],
  ]);
});

test("a card statement's row in another currency says what was paid before conversion; the others don't", () => {
  const out = plain(statementRecords({ account_id: 'acc-eur-card-4321', type: 'BIL877', date: '2016-01-20', gduid: 'c1' }, CARD, CARD_ACC));
  assert.deepEqual(out.transactions.map((t) => [t.canonical_id, t.foreign_amount ?? null, t.foreign_currency ?? null]), [
    ['bil_pdf_c1_1', null, null],
    ['bil_pdf_c1_2', '-12.00', 'USD'],
    ['bil_pdf_c1_3', null, null],
    ['bil_pdf_c1_payment', null, null],
  ]);
  // A refund in another currency, thousands and all, takes its row's sign.
  const refund = [
    '05/01/2016 06/01/2016 SYNTHETIC STORE LONDON 1.200,00 GBP',
    '(0,800000)',
    '+ 1.500,00',
    'Total des mouvements + 1.500,00',
    'Le montant de 1.500,00 EUR sera crédité en date du 05/02/2016 sur le compte IBAN LU00 0000 0000 0000 0000.',
  ];
  const back = plain(statementRecords({ account_id: 'c', type: 'BIL877', date: '2016-01-20', gduid: 'c5' }, refund, CARD_ACC)).transactions[0];
  assert.deepEqual([back.amount, back.foreign_amount, back.foreign_currency], ['1500.00', '1200.00', 'GBP']);
  // A row printed in the card's own currency is no conversion: nothing is sent.
  const own = plain(statementRecords({ account_id: 'c', type: 'BIL877', date: '2016-01-20', gduid: 'c6' }, refund.map((l) => l.replace('GBP', 'EUR')), CARD_ACC)).transactions[0];
  assert.equal('foreign_amount' in own || 'foreign_currency' in own, false);
});

test('a card statement with more refunds than spending is credited to the current account', () => {
  const credit = [
    '02/01/2016 03/01/2016 SYNTHETIC CAFE LUXEMBOURG - 4,50',
    '10/01/2016 11/01/2016 SYNTHETIC REFUND + 10,00',
    'Total des mouvements + 5,50',
    'Le montant de 5,50 EUR sera crédité en date du 05/02/2016 sur le compte IBAN LU00 0000 0000 0000 0000.',
  ];
  const out = plain(statementRecords({ account_id: 'c', type: 'BIL877', date: '2016-01-20', gduid: 'c9' }, credit, CARD_ACC));
  assert.deepEqual(out.transactions.at(-1), { account_id: 'c', institution_name: 'BIL', source: 'bil', currency: 'EUR', status: 'posted', sub_type: null, canonical_id: 'bil_pdf_c9_payment', date: '2016-02-05', activity_type: 'card_payment', amount: '-5.50', description: 'Refunded to the current account' });
});
