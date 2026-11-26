// Il Conto extension: the costco tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/costco.js'];
const HOST = { hostname: 'www.costco.ca', pathname: '/myaccount/' };
const plain = (v) => JSON.parse(JSON.stringify(v));
const GQL = 'https://ecom-api.costco.com/ebusiness/order/v1/orders/graphql';
const ST = { aTaxPercent: 7, aTaxLegend: 'PST', aTaxAmount: 0.7, bTaxPercent: 5, bTaxLegend: 'GST', bTaxAmount: 0.64, cTaxLegend: null, dTaxLegend: null, uTaxLegend: 'GST/PST', uTaxAmount: null };
const item = (n, d1, d2, unit, up, amt, tf, extra = {}) => ({ itemNumber: n, itemDescription01: d1, frenchItemDescription1: d1 ? 'FR ' + d1 : null, itemDescription02: d2, frenchItemDescription2: null, itemDepartmentNumber: 65, unit, amount: amt, taxFlag: tf, itemUnitPriceAmount: up, fuelUnitQuantity: null, fuelUomCode: null, ...extra });
const STORE = { warehouseName: 'VANCOUVER BC', warehouseShortName: 'VANCOUVER BC', warehouseNumber: 552, warehouseAddress1: '605 EXPO BLVD', warehouseAddress2: null, warehouseCity: 'VANCOUVER', warehouseState: 'BC', warehouseCountry: 'CN', warehousePostalCode: 'V6B 1V4' };
const RECEIPTS = {
  // sale: a GST-only item, an untaxed item with an instant saving, a GST+PST item
  '21134300501122608181839': { ...STORE, receiptType: 'In-Warehouse', documentType: 'WarehouseReceiptDetail', transactionType: 'Sales', transactionDateTime: '2026-08-18T18:39:00', transactionDate: '2026-08-18', transactionBarcode: '21134300501122608181839',
    itemArray: [item(1265732, 'ICE CREAM C', null, 1, 2.89, 2.89, '2'), item(1254041, 'BURRATA', 'SL20 T9H5', 1, 17.99, 17.99, 'N'), item(366034, '/ 1254041', null, -1, 0, -4, null), item(1579298, 'GROWERS ASST', null, 1, 10, 10, 'B')],
    subTotal: 26.88, taxes: 1.34, total: 28.22, instantSavings: 4, membershipNumber: 111122223333,
    tenderArray: [{ tenderTypeCode: '062', tenderDescription: 'Master Card', tenderTypeName: 'Master Card', amountTender: 28.22, displayAccountNumber: '4321', approvalNumber: 'APPR99', tenderAuthorizationCode: 'AUTH' }],
    subTaxes: { ...ST, bTaxAmount: 0.64 } },
  // refund of a GST+PST item
  '21134300501122609201000': { ...STORE, receiptType: 'In-Warehouse', documentType: 'WarehouseReceiptDetail', transactionType: 'Refund', transactionDateTime: '2026-09-20T10:00:00', transactionDate: '2026-09-20', transactionBarcode: '21134300501122609201000',
    itemArray: [item(9999, 'KS BODYWASH', 'P312 L78                =', -1, 9.99, -9.99, 'B')], subTotal: -9.99, taxes: -1.2, total: -11.19, instantSavings: 0,
    tenderArray: [{ tenderTypeCode: '011', tenderDescription: 'Debit Card', tenderTypeName: 'Debit Card', amountTender: -11.19, displayAccountNumber: '8765' }],
    subTaxes: { ...ST, aTaxAmount: -0.7, bTaxAmount: -0.5 } },
  // untaxed, no tax block, paid by cash
  '21134300501122611151109': { ...STORE, receiptType: 'In-Warehouse', documentType: 'WarehouseReceiptDetail', transactionType: 'Sales', transactionDateTime: '2026-11-15T11:09:00', transactionDate: '2026-11-15', transactionBarcode: '21134300501122611151109',
    itemArray: [item(27003, 'STRAWBERRIES', '908 G / 2 LB', 2, 9.99, 19.98, 'N')], subTotal: 19.98, taxes: 0, total: 19.98, instantSavings: 0,
    tenderArray: [{ tenderTypeCode: '001', tenderDescription: 'Cash', tenderTypeName: 'Cash', amountTender: 20, displayAccountNumber: null }, { tenderTypeCode: '001', tenderDescription: 'Change', tenderTypeName: 'Cash', amountTender: -0.02, displayAccountNumber: null }],
    subTaxes: null },
};
// sale fixture: lines 2.89 + 17.99 − 4 + 10 = 26.88; GST 5% of 12.89 = 0.64, PST 7% of 10 = 0.70

function costco(over = {}) {
  const receipts = over.receipts || RECEIPTS;
  const responses = (url, opts) => {
    if (url !== GQL) return { status: 404, body: {} };
    const h = opts.headers || {};
    if (over.expired) return { status: 401, body: {} };
    if (h['costco-x-authorization'] !== 'Bearer ID1' || h['costco-x-wcs-clientid'] !== 'CID') return { status: 401, body: {} };
    const { query, variables } = JSON.parse(opts.body);
    if ('membershipNumber' in variables) throw new Error('membership number sent');
    if (variables.barcode) {
      if (variables.documentType !== 'warehouse') return { body: { data: null, errors: [{ message: 'Invalid document/subType combination' }] } };
      const r = receipts[variables.barcode];
      return { body: { data: { receiptsWithCounts: { receipts: r ? [r] : [] } } } };
    }
    assert.match(query, /receiptsWithCounts\(startDate/);
    const [m1, d1, y1] = variables.startDate.split('/').map(Number), [m2, d2, y2] = variables.endDate.split('/').map(Number);
    const from = `${y1}-${String(m1).padStart(2, '0')}-${String(d1).padStart(2, '0')}`, to = `${y2}-${String(m2).padStart(2, '0')}-${String(d2).padStart(2, '0')}`;
    const list = Object.values(receipts).filter(r => r.transactionDate >= from && r.transactionDate <= to).map(r => ({ receiptType: r.receiptType, documentType: r.documentType, transactionDateTime: r.transactionDateTime, transactionBarcode: r.transactionBarcode, transactionType: r.transactionType, total: r.total }));
    return { body: { data: { receiptsWithCounts: { inWarehouse: list.length, gasStation: 0, carWash: 0, receipts: list } } } };
  };
  const env = loadBank(FILES, { ...HOST, responses, localStorage: over.noToken ? {} : { idToken: 'ID1', clientID: 'CID' } });
  return { c: env.BE.banks.costco, BE: env.BE, calls: env.calls };
}
const collect = () => { const lines = []; const fn = (m) => lines.push(m); fn.lines = lines; return fn; };
const run = async (over = {}, ranges = {}) => { const f = costco(over); const accts = await f.c.fetchAccounts(() => {}); const lg = collect(); const res = await f.c.fetchTransactions(accts, lg, () => {}, ranges); return { ...res, lg, f, accts }; };
const byId = (records) => Object.fromEntries(records.map(r => [r.id, r]));

test('costco: a receipts client with one pseudo-account', async () => {
  const { c } = costco();
  assert.equal(c.csvFormat, 'receipts');
  assert.equal(c.receiptSource, 'costco.ca');
  assert.deepEqual(plain((await c.fetchAccounts(() => {})).map(a => [a.id, a.exportKey, a.currency])), [['receipts', 'receipts', 'CAD']]);
});

test('costco: a sale becomes a receipt with store, lines, taxes and tenders', async () => {
  const { records, status } = await run();
  assert.equal(status.receipts, 'complete');
  const r = byId(records).costco_21134300501122608181839;
  assert.deepEqual(plain([r.kind, r.date, r.time, r.merchant, r.store_id, r.store_name, r.currency, r.subtotal, r.total, r.amount_charged, r.return_of]), ['in_store', '2026-08-18', '18:39', 'Costco', '552', 'VANCOUVER BC', 'CAD', '26.88', '28.22', '28.22', null]);
  assert.equal(r.store_address, '605 EXPO BLVD, VANCOUVER, BC V6B 1V4');
  assert.deepEqual(plain(r.lines.map(l => [l.line_no, l.kind, l.item_code, l.description, l.quantity, l.unit_price, l.amount, l.department, l.tax_codes, l.applies_to ?? null])), [
    [1, 'item', '1265732', 'ICE CREAM C', '1', '2.89', '2.89', '65', ['B'], null],
    [2, 'item', '1254041', 'BURRATA SL20 T9H5', '1', '17.99', '17.99', '65', [], null],
    [3, 'discount', '366034', '/ 1254041', null, null, '-4.00', '65', [], 2],
    [4, 'item', '1579298', 'GROWERS ASST', '1', '10.00', '10.00', '65', ['A', 'B'], null],
  ]);
  assert.equal(r.lines[0].description_alt, 'FR ICE CREAM C');
  assert.deepEqual(plain(r.taxes), [{ code: 'A', label: 'PST', rate: '7', amount: '0.70' }, { code: 'B', label: 'GST', rate: '5', amount: '0.64' }]);
  assert.deepEqual(plain(r.tenders), [{ method: 'card', card_brand: 'mastercard', card_last4: '4321', amount: '28.22' }]);
});

test('costco: never exports the membership number, approval or auth codes', async () => {
  const { records } = await run();
  const text = JSON.stringify(records);
  assert.ok(!text.includes('111122223333'));
  assert.ok(!/APPR99|AUTH|membership/i.test(text));
});

test('costco: a refund has negative return lines and taxes', async () => {
  const { records } = await run();
  const r = byId(records).costco_21134300501122609201000;
  assert.deepEqual(plain([r.kind, r.subtotal, r.total, r.return_of]), ['in_store', '-9.99', '-11.19', null]);
  assert.deepEqual(plain(r.lines.map(l => [l.kind, l.quantity, l.unit_price, l.amount, l.tax_codes, l.description])), [['return', '1', '9.99', '-9.99', ['A', 'B'], 'KS BODYWASH P312 L78 =']]);
  assert.deepEqual(plain(r.taxes.map(t => [t.code, t.amount])), [['A', '-0.70'], ['B', '-0.50']]);
  assert.deepEqual(plain(r.tenders), [{ method: 'card', card_brand: 'interac', card_last4: '8765', amount: '-11.19' }]);
});

test('costco: no tax block means no taxes; cash with change nets to the total', async () => {
  const { records } = await run();
  const r = byId(records).costco_21134300501122611151109;
  assert.deepEqual(plain(r.taxes), []);
  assert.deepEqual(plain(r.lines.map(l => [l.quantity, l.unit_price, l.amount])), [['2', '9.99', '19.98']]);
  assert.deepEqual(plain(r.tenders), [{ method: 'cash', card_brand: null, card_last4: null, amount: '20.00' }, { method: 'cash', card_brand: null, card_last4: null, amount: '-0.02' }]);
  assert.equal(r.amount_charged, '19.98');
});

test('costco: receipts are searched in yearly windows back to 2015 and deduplicated', async () => {
  const { records, f } = await run();
  assert.equal(records.length, 3);
  const lists = f.calls.map(c => JSON.parse(c.opts.body).variables).filter(v => v.startDate);
  assert.equal(lists[0].startDate, '1/01/2015');
  assert.equal(lists[0].endDate, '12/31/2015');
  assert.ok(lists.every(v => v.documentType === 'all' && v.documentSubType === 'all'));
  assert.ok(lists.length >= 12);
});

test('costco: a ranged export only asks for the range', async () => {
  const { records, f } = await run({}, { receipts: { from: '2026-09-01', to: null } });
  assert.deepEqual(plain(records.map(r => r.id)), ['costco_21134300501122609201000', 'costco_21134300501122611151109']);
  const lists = f.calls.map(c => JSON.parse(c.opts.body).variables).filter(v => v.startDate);
  assert.equal(lists[0].startDate, '9/01/2026');
});

test('costco: a receipt that does not add up keeps its lines and gets a note (logged, export still complete)', async () => {
  const bad = JSON.parse(JSON.stringify(RECEIPTS));
  bad['21134300501122611151109'].subTotal = 21.98; bad['21134300501122611151109'].total = 21.98;
  const { records, status, lg } = await run({ receipts: bad });
  const r = byId(records).costco_21134300501122611151109;
  assert.equal(r.lines.length, 1);
  assert.equal(r.subtotal, '21.98');
  assert.match(r.source_notes[0], /lines total 2.00 less than the subtotal/);
  assert.equal(status.receipts, 'complete');
  assert.ok(lg.lines.some(l => /2026-11-15/.test(l)));
  assert.equal(byId(records).costco_21134300501122608181839.source_notes, undefined);
});

// The findings of 2026-11-25 (Il Conto's note, section 7), on synthetic
// receipts shaped as those were.
test('costco: an amount that is not quantity × unit price keeps the amount, drops the unit price, and says so', async () => {
  const folded = { ...RECEIPTS['21134300501122611151109'], transactionDateTime: '2026-09-05T15:30:00', transactionDate: '2026-09-05', transactionBarcode: '21134300501122609051530',
    itemArray: [item(1700001, 'KS PAPER TOWEL', null, 1, 10, 13, 'N'), item(1700002, 'AA BATTERIES', null, 1, 21.99, 23.05, 'N'), item(1700003, 'BANANAS', null, 2, 1.99, 3.98, 'N'), item(1700004, 'TIP', null, 1, 1, 1.01, 'N')],
    subTotal: 41.04, total: 41.04, tenderArray: [{ tenderDescription: 'Cash', tenderTypeName: 'Cash', amountTender: 41.04 }] };
  const { records } = await run({ receipts: { [folded.transactionBarcode]: folded } });
  const r = records[0];
  assert.deepEqual(plain(r.lines.map(l => [l.quantity, l.unit_price, l.amount])), [['1', null, '13.00'], ['1', null, '23.05'], ['2', '1.99', '3.98'], ['1', '1.00', '1.01']]);
  assert.deepEqual(plain(r.source_notes), ["lines 1, 2: the amount isn't quantity × unit price (a charge folded in, or a weight); Costco gives no split, so the unit price is left out"]);
  const many = { ...folded, itemArray: Array.from({ length: 21 }, (_, i) => item(1800000 + i, 'BOX', null, 1, 1, 2, 'N')), subTotal: 42, total: 42 };
  const m = (await run({ receipts: { [many.transactionBarcode]: many } })).records[0];
  assert.match(m.source_notes[0], /^lines 1, 2, .*, 20 and 1 more: /);
});

test('costco: fuel keeps its litres in the description, a line without text its item number', async () => {
  const gas = { ...RECEIPTS['21134300501122611151109'], receiptType: 'Gas Station', transactionDateTime: '2026-10-03T07:45:00', transactionDate: '2026-10-03', transactionBarcode: '21134300501122610030745',
    itemArray: [item(1, 'REGULAR', null, 1, 1.659, 70.2, 'B', { fuelUnitQuantity: 42.315, fuelUomCode: 'L' }), item(27004, null, null, null, 0, 1, 'N')],
    subTotal: 71.2, total: 71.2, tenderArray: [] };
  const r = (await run({ receipts: { [gas.transactionBarcode]: gas } })).records[0];
  assert.deepEqual(plain(r.lines.map(l => [l.description, l.quantity, l.unit, l.unit_price, l.amount])), [['REGULAR 42.315 L', null, null, null, '70.20'], ['27004', null, null, null, '1.00']]);
  const none = (await run({ receipts: { [gas.transactionBarcode]: { ...gas, itemArray: [item(null, null, null, 1, 1, 1, 'N')], subTotal: 1, total: 1 } } })).records[0];
  assert.equal(none.lines[0].description, 'item');
});

test('costco: no token or an expired session is fatal', async () => {
  await assert.rejects(costco({ noToken: true }).c.fetchAccounts(() => {}), /Costco: not logged in or session expired/);
  const f = costco({ expired: true });
  const accts = await f.c.fetchAccounts(() => {});
  await assert.rejects(f.c.fetchTransactions(accts, () => {}, () => {}, {}), /Costco: not logged in or session expired/);
});
