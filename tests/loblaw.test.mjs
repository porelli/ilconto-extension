// Il Conto extension: the loblaw tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/loblaw.js'];
const HOST = { hostname: 'www.loblaws.ca', pathname: '/en/order-dashboard' };
const plain = (v) => JSON.parse(JSON.stringify(v));
const BASE = 'https://api.pcexpress.ca/pcx-bff/api/v1/ecommerce/v2/loblaw/customers/historical-orders';
const TZ = 'America/Toronto';
const LOC = { storeId: '1234', name: 'Loblaws Main St', ownerName: 'Owner Person', orderContactNumber: '6045550000', timeZone: TZ, address: { formattedAddress: '1 Main St, Vancouver, BC V5T 0A1', line1: '1 Main St', town: 'Vancouver', region: 'British Columbia', postalCode: 'V5T 0A1', country: 'Canada' } };
const prod = (art, name, extra = {}) => ({ articleNumber: art, productName: name, brand: 'PC', productTitleSizeDetail: '500 g', isWeighted: false, weighted: false, sellingUnit: 'EA', baseUnit: 'EA', primaryImage: 'https://img/x.png', link: '/p/' + art, upcs: null, ...extra });
const entry = (p, q, unit, total, extra = {}) => ({ product: p, quantity: q, unitPrice: unit, totalPrice: total, totalPriceWithoutDiscount: total, weight: 0, depositFee1: null, depositFee2: null, ecologyFee: null, ...extra });
const ORDERS = {
  // 2026-11-10 18:34:52Z = 13:34 in Toronto
  '50001': { list: { id: '50001', total: 15.53, placed: '2026-11-10T18:34:52.000Z', orderType: 'Offline', bannerName: 'loblaws', store: 'Loblaws Main St' },
    detail: { orderDetails: { bannerName: 'loblaws', orderType: 'OFFLINE', booking: { pickupLocation: LOC }, user: { firstName: 'Secret', email: 'secret@example.com' },
      entries: [
        entry(prod('21234567_EA', 'Yogurt', { upcs: ['0060383000000'] }), 2, 3.5, 7),
        entry(prod('20112233_KG', 'Bananas', { isWeighted: true, weighted: true, baseUnit: 'KG', sellingUnit: 'KG', upcs: [] }), 1, 1.72, 2.03, { weight: 1.18 }),
        entry(prod('20999888_EA', 'Cheese'), 1, 6.99, 5.99, { totalPriceWithoutDiscount: 6.99 }),
      ],
      subTotal: 15.02, totalTax: 0.51, totalPriceWithTax: 15.53, totalPrice: 15.02, paymentInfo: null, taxEntries: null } } },
  // lines short of the subtotal (Loblaw's own data); qty × unit ≠ total on one line
  '40002': { list: { id: '40002', total: 12.0, placed: '2024-03-02T22:00:00.000Z', orderType: 'Offline', bannerName: 'no frills', store: 'NF' },
    detail: { orderDetails: { bannerName: 'no frills', booking: { pickupLocation: { ...LOC, storeId: '7777', name: 'No Frills Elm' } },
      entries: [entry(prod('1_EA', 'Bread'), 2, 3, 5), entry(prod('2_EA', 'Milk'), 1, 5, 5)],
      subTotal: 12.0, totalTax: 0, totalPriceWithTax: 12.0, totalPrice: 12.0 } } },
  // before the range in the ranged test
  '30003': { list: { id: '30003', total: 2.0, placed: '2023-05-18T16:00:00.000Z', orderType: 'Offline', bannerName: 'your independent grocer', store: 'YIG' },
    detail: { orderDetails: { bannerName: 'your independent grocer', booking: { pickupLocation: { ...LOC, storeId: '8888', name: 'YIG' } }, entries: [entry(prod('3_EA', 'Gum'), 1, 2, 2)], subTotal: 2, totalTax: 0, totalPriceWithTax: 2 } } },
};

function loblaw(over = {}) {
  const orders = over.orders || ORDERS;
  const responses = (url, opts) => {
    const h = opts.headers || {};
    if (over.expired) return { status: 401, body: {} };
    if (h.Authorization !== 'Bearer L' || h['x-apikey'] !== 'K') return { status: 401, body: {} };
    if (url === BASE) return { body: { offlineOrdersCount: Object.keys(orders).length, onlineOrdersCount: 0, orderHistory: Object.values(orders).map(o => o.list) } };
    const m = url.match(/historical-orders\/(\w+)$/);
    if (m && orders[m[1]]) return over.failDetail === m[1] ? { status: 500, body: {} } : { body: orders[m[1]].detail };
    return { status: 404, body: {} };
  };
  const env = loadBank(FILES, { ...HOST, responses });
  env.context.chrome.runtime.sendMessage = (msg, cb) => {
    if (msg.action === 'get-loblaw-auth') return cb(over.noAuth ? null : { headers: { Authorization: 'Bearer L', 'x-apikey': 'K', 'Site-Banner': 'loblaw' }, at: 1 });
    cb(null);
  };
  return { c: env.BE.banks.loblaw, BE: env.BE, calls: env.calls };
}
const collect = () => { const lines = []; const fn = (m) => lines.push(m); fn.lines = lines; return fn; };
const run = async (over = {}, ranges = {}) => { const f = loblaw(over); const accts = await f.c.fetchAccounts(() => {}); const lg = collect(); const res = await f.c.fetchTransactions(accts, lg, () => {}, ranges); return { ...res, lg, f }; };
const byId = (records) => Object.fromEntries(records.map(r => [r.id, r]));

test('loblaw: a receipts client with one pseudo-account', async () => {
  const { c } = loblaw();
  assert.equal(c.csvFormat, 'receipts');
  assert.equal(c.receiptSource, 'pcexpress.ca');
  assert.deepEqual(plain((await c.fetchAccounts(() => {})).map(a => [a.id, a.exportKey, a.currency])), [['receipts', 'receipts', 'CAD']]);
});

test('loblaw: a receipt with store, local date and time, one tax line and no tenders', async () => {
  const { records, status } = await run();
  assert.equal(status.receipts, 'complete');
  const r = byId(records).loblaw_50001;
  assert.deepEqual(plain([r.kind, r.date, r.time, r.merchant, r.store_id, r.store_name, r.store_address, r.currency, r.subtotal, r.total, r.amount_charged, r.return_of]),
    ['in_store', '2026-11-10', '13:34', 'Loblaws', '1234', 'Loblaws Main St', '1 Main St, Vancouver, BC V5T 0A1', 'CAD', '15.02', '15.53', '15.53', null]);
  assert.deepEqual(plain(r.taxes), [{ code: null, label: 'tax', rate: null, amount: '0.51' }]);
  assert.deepEqual(plain(r.tenders), []);
  assert.equal(r.source_notes, undefined);
});

test('loblaw: lines, weighted items, discounts and the product block', async () => {
  const { records } = await run();
  const r = byId(records).loblaw_50001;
  assert.deepEqual(plain(r.lines.map(l => [l.line_no, l.kind, l.item_code, l.gtin, l.description, l.quantity, l.unit, l.unit_price, l.amount, l.applies_to ?? null])), [
    [1, 'item', '21234567_EA', '0060383000000', 'Yogurt', '2', null, '3.50', '7.00', null],
    [2, 'item', '20112233_KG', null, 'Bananas', '1.18', 'kg', '1.72', '2.03', null],
    [3, 'item', '20999888_EA', null, 'Cheese', '1', null, '6.99', '6.99', null],
    [4, 'discount', '20999888_EA', null, 'Cheese discount', null, null, null, '-1.00', 3],
  ]);
  assert.deepEqual(plain(r.lines[0].product), { name: 'Yogurt', brand: 'PC', size: '500 g', gtins: ['0060383000000'], image_url: 'https://img/x.png', url: 'https://www.loblaws.ca/p/21234567_EA', weighted: false });
  assert.equal(r.lines[1].product.weighted, true);
});

test('loblaw: a receipt that does not add up is kept as given, with a note', async () => {
  const { records, status, lg } = await run();
  const r = byId(records).loblaw_40002;
  assert.equal(status.receipts, 'complete');
  assert.deepEqual(plain(r.lines.map(l => l.amount)), ['5.00', '5.00']);
  assert.equal(r.subtotal, '12.00');
  assert.deepEqual(plain(r.taxes), []);
  assert.equal(r.merchant, 'No Frills');
  assert.deepEqual(plain(r.source_notes), ['lines total 2.00 less than the subtotal', '1 line where quantity × unit price ≠ amount']);
  assert.ok(lg.lines.some(l => /2024-03-02/.test(l)));
});

// The findings of 2026-11-25 (Il Conto's note, section 7): what the format
// takes, from synthetic orders shaped as those were.
const ODD = {
  '70005': { list: { id: '70005', total: 14.62, placed: '2026-08-14T16:05:00.000Z', orderType: 'Offline', bannerName: 'no frills', store: 'NF' },
    detail: { orderDetails: { bannerName: 'no frills', booking: { pickupLocation: LOC },
      entries: [
        entry(prod('20777001_EA', 'Rolled Oats'), 1, 3.49, 3.49),
        // nothing of the item at all
        entry({ articleNumber: null, productName: null, brand: null, productTitleSizeDetail: null, upcs: [] }, 1, 1.99, 1.99, { depositFee1: 0.1 }),
        // no name, but a brand and size; then only an article number; then the entry's own name
        entry(prod('20777002_EA', null, { productTitleSizeDetail: '1 kg' }), 1, 5.99, 5.99),
        entry({ articleNumber: '20777004_EA' }, 1, 1, 1, { totalEcologyFee: 0.05 }),
        entry({ productName: '' }, 1, 1, 1, { name: 'Entry Name' }),
        // ordered, not supplied
        entry(prod('20777003_EA', 'Oat Milk'), 0, 4.29, 0),
        // weighed in grams, and in a unit the format has no name for
        entry(prod('20777005_G', 'Cherries', { isWeighted: true, baseUnit: 'G' }), 1, 0.02, 0.5, { weight: 455 }),
        entry(prod('20777006_EA', 'Melon', { isWeighted: true, baseUnit: 'EA' }), 1, 0.5, 0.5, { weight: 2 }),
      ],
      subTotal: 14.62, totalTax: 0, totalPriceWithTax: 14.62 } } },
};

test('loblaw: a count has no unit, a line without a name says so, an item not supplied is cancelled', async () => {
  const { records } = await run({ orders: ODD });
  const r = byId(records).loblaw_70005;
  assert.deepEqual(plain(r.lines.map(l => [l.line_no, l.kind, l.description, l.quantity, l.unit, l.unit_price, l.amount, l.status ?? null, l.applies_to ?? null])), [
    [1, 'item', 'Rolled Oats', '1', null, '3.49', '3.49', null, null],
    [2, 'item', 'Item without a name on loblaws.ca', '1', null, '1.99', '1.99', null, null],
    [3, 'deposit', 'item deposit', null, null, null, '0.10', null, null],
    [4, 'item', 'PC 1 kg', '1', null, '5.99', '5.99', null, null],
    [5, 'item', 'Item 20777004_EA', '1', null, '1.00', '1.00', null, null],
    [6, 'fee', 'Item 20777004_EA environmental fee', null, null, null, '0.05', null, null],
    [7, 'item', 'Entry Name', '1', null, '1.00', '1.00', null, null],
    [8, 'item', 'Oat Milk', null, null, '4.29', '0.00', 'cancelled', null],
    [9, 'item', 'Cherries', '0.455', 'kg', null, '0.50', null, null],
    [10, 'item', 'Melon', null, null, null, '0.50', null, null],
  ]);
  assert.deepEqual(plain(r.source_notes), [
    "line 2: Loblaw's order gives no name, code or size",
    "lines 4, 5: Loblaw's order gives no name; described by brand and size, or article number",
  ]);
  for (const l of r.lines) assert.ok(l.description.length > 0);
});

test('loblaw: many lines without a name make one note within 500 characters', async () => {
  const entries = Array.from({ length: 25 }, () => entry({}, 1, 1, 1));
  const orders = { '80006': { list: { id: '80006', total: 25, placed: '2026-08-15T16:05:00.000Z', bannerName: 'loblaws' },
    detail: { orderDetails: { bannerName: 'loblaws', product: null, entries, subTotal: 25, totalTax: 0, totalPriceWithTax: 25 } } } };
  const r = (await run({ orders })).records[0];
  assert.deepEqual(plain(r.source_notes), [`lines ${Array.from({ length: 20 }, (_, i) => i + 1).join(', ')} and 5 more: Loblaw's order gives no name, code or size`]);
  assert.ok(r.source_notes[0].length <= 500);
});

test('loblaw: never exports the user block or the store owner', async () => {
  const text = JSON.stringify((await run()).records);
  assert.ok(!/Secret|secret@example|Owner Person|6045550000/.test(text));
});

test('loblaw: a ranged export keeps receipts in range; oldest first', async () => {
  const { records } = await run({}, { receipts: { from: '2024-01-01', to: null } });
  assert.deepEqual(plain(records.map(r => r.id)), ['loblaw_40002', 'loblaw_50001']);
  const all = (await run()).records;
  assert.deepEqual(plain(all.map(r => [r.id, r.merchant])), [['loblaw_30003', 'Your Independent Grocer'], ['loblaw_40002', 'No Frills'], ['loblaw_50001', 'Loblaws']]);
});

test('loblaw: a failed detail leaves that receipt out and marks partial', async () => {
  const { records, status, lg } = await run({ failDetail: '40002' });
  assert.equal(records.length, 2);
  assert.equal(status.receipts, 'partial');
  assert.ok(lg.lines.some(l => /left out/.test(l)));
});

test('loblaw: missing headers or an expired session are fatal', async () => {
  await assert.rejects(loblaw({ noAuth: true }).c.fetchAccounts(() => {}), /Loblaw: open your orders page/);
  await assert.rejects(loblaw({ expired: true }).c.fetchAccounts(() => {}), /Loblaw: not logged in or session expired/);
});
