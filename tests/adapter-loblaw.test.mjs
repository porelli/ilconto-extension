// Il Conto extension: the Loblaw (PC Express) adapter (adapters/loblaw,
// ADR-1004) on its synthetic pages, as Il Conto's harness runs adapters.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { adapter, canariesIn, expectedOf, hasCardNumber, run, runtime, scanned } from './helpers/harness-x4.mjs';

const loblaw = adapter('loblaw');
const BASE = 'https://api.pcexpress.ca/pcx-bff/api/v1/ecommerce/v2/loblaw/customers/historical-orders';
const PRODUCTS = 'https://api.pcexpress.ca/pcx-bff/api/v1/products/';
/** A run's requests of its orders, without its products'. */
const ofOrders = (requests) => requests.filter((r) => !r.url.startsWith(PRODUCTS));
const json = (value, status = 200) => ({ status, mediaType: 'application/json', body: new TextEncoder().encode(JSON.stringify(value)) });
const page = (file) => JSON.parse(fs.readFileSync(path.join(loblaw.setup.pages, file), 'utf8'));
const at = (url) => (request) => request.url === url;
/** Answers `url` with `answer`, everything else as the site does. */
const only = (url, answer) => (request) => (at(url)(request) ? answer : undefined);

test('Loblaw gives what its expected.json holds', async () => {
  const report = await run(loblaw);
  if (process.env.ILCONTO_BLESS === '1') fs.writeFileSync(path.join(loblaw.dir, 'expected.json'), `${JSON.stringify(expectedOf(report), null, 2)}\n`);
  assert.deepEqual(expectedOf(report), loblaw.expected);
  // Oldest first, each at its store's local time; the one before `since` never asked for.
  assert.deepEqual(report.outputs.receipts.map((r) => [r.id, r.kind, r.merchant, r.date, r.time]), [
    ['loblaw_40002', 'in_store', 'No Frills', '2024-03-02', '14:00'],
    ['loblaw_91008', 'in_store', 'Loblaws', '2026-06-15', '16:12'],
    ['loblaw_90007', 'in_store', 'No Frills', '2026-07-20', '13:45'],
    ['loblaw_70005', 'in_store', 'No Frills', '2026-08-14', '12:05'],
    ['loblaw_80006', 'in_store', 'Loblaws', '2026-09-20', '11:10'],
    ['loblaw_60004', 'online', 'Real Canadian Superstore', '2026-10-05', '19:30'],
    ['loblaw_50001', 'in_store', 'Loblaws', '2026-11-10', '13:34'],
  ]);
  assert.equal(report.requests.some((r) => r.url.endsWith('/30003')), false);
  assert.equal(report.requests.filter((r) => r.url.startsWith(PRODUCTS)).length, 22);
  // Loblaw's own figures: the No Frills receipt doesn't add up, and is kept so;
  // what the format has no note for is counted in the log, fields by name only.
  assert.deepEqual(report.logs, [
    'Loblaw: 1 of 8 receipts don\'t add up as printed; kept as Loblaw gives them, for Il Conto to flag',
    'Loblaw: 1 lines have no name, code or size in Loblaw\'s order: described as an item without a name',
    'Loblaw: 1 lines have no name in Loblaw\'s order: described by their brand and size, or their article number',
    'Loblaw: 1 items were listed with nothing bought and nothing charged: written as cancelled',
    'Loblaw: 2 lines have a quantity of 0 or none in Loblaw\'s order: their quantity worked out from the amount and unit price',
    'Loblaw: 1 lines have no quantity Loblaw gives or the amount and unit price give: written without a quantity',
    'Loblaw: 2 lines were sold below their price (originalTotalPrice, activePrice or dynamicPrice): the reduction a line of its own',
    'Loblaw: 3 order-level discounts written as lines of their own, from appliedVouchers, totalDiscounts',
    'Loblaw: 1 receipts paid in part with PC Optimum points or a gift card: written as tenders, what was charged the rest',
    "Loblaw: 1 receipts' lines don't reach Loblaw's subtotal, the gap left for Il Conto to show; their orders' fields: bannerName, booking, entries, subTotal, totalPrice, totalPriceWithTax, totalTax; their entries' fields: depositFee1, depositFee2, ecologyFee, product, quantity, totalEcologyFee, totalPrice, totalPriceWithoutDiscount, unitPrice, weight",
    "Loblaw: the 1 receipts short of or over their subtotal, by shares of it: short 17%; their shape: [totalPointsToRedeem absent, no ratio to totalPriceWithTax; appliedVouchers absent; fees over their entry's quantity in whole cents: no carbon, electronic, hazardous or sugar fee; subTotal less the entries' totalPrice, within a cent, is totalDiscounts no, the entries' fees no, their totalPriceWithoutDiscount less totalPrice no (none of them); order fields: totalDiscounts absent, taxSavings absent, taxEntries absent; entry fields: promoSavingsBadgesForCartEntry absent, originalTotalPrice absent, activePrice absent, dynamicPrice absent]",
    'Loblaw: 1 orders had every item cancelled and nothing charged: left out',
    'Loblaw: weighed lines in units the adapter doesn\'t know (BNDL): read by their other units, else as counts',
    // Its synthetic site has no product: each answers 404 (the site's page), its unit the order's own.
    'Loblaw: asked Loblaw\'s product API for 22 products\' barcodes: 0 found, 0 produce codes (PLU), 22 not sold any more or without one',
  ]);
});

const sum = (lines) => lines.reduce((t, l) => t + Math.round(Number(l.amount) * 100), 0);
const centsOf = (v) => Math.round(Number(v) * 100);
/** What the tenders and `amount_charged` come to, in cents. */
const paid = (r) => r.tenders.reduce((t, x) => t + centsOf(x.amount), 0) + centsOf(r.amount_charged ?? 0);

test('the order\'s own discounts, the entries\' fees and reduced prices are lines of their own, so lines + fees + discounts = subtotal and tenders = total (the run log of 2026-11-29)', async () => {
  const report = await run(loblaw);
  assert.equal(report.result.outcome, 'complete');
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00-05:00');
  const of = (id) => report.outputs.receipts.find((x) => x.id === id);
  const shape = (r) => r.lines.map((l) => [l.kind, l.description, l.amount, l.applies_to ?? null, l.department ?? null]);
  // "2 for 6.00": each entry at its own price; `totalDiscounts` (4.00) holds the
  // named voucher (1.00, never its code) and the rest of the offer.
  assert.deepEqual(shape(of('loblaw_90007')), [
    ['item', 'Pasta Sauce 650 ml', '5.00', null, 'Pasta & Sauce'], ['item', 'Pasta Sauce Basil 650 ml', '5.00', null, 'Pasta & Sauce'],
    ['discount', 'Order discount', '-3.00', null, null], ['discount', 'Voucher: Save $1 on Pasta Sauce', '-1.00', null, null],
  ]);
  // Every entry fee; a price reduced three ways (originalTotalPrice, activePrice
  // below unitPrice, totalPriceWithoutDiscount); `totalDiscounts` (3.25) less the
  // entries' own 2.50; the aisle as the department, by name else by code.
  assert.deepEqual(shape(of('loblaw_91008')), [
    ['item', 'Apple Juice 1.89 L', '6.30', null, 'Juice'], ['deposit', 'Apple Juice 1.89 L deposit', '0.20', null, null],
    ['fee', 'Apple Juice 1.89 L sugar fee', '0.12', null, null],
    ['item', 'Paper Plates 50 pk', '9.00', null, '28100'], ['discount', 'Paper Plates 50 pk price reduction', '-1.00', 4, null],
    ['fee', 'Paper Plates 50 pk environmental fee', '0.05', null, null],
    ['item', 'AA Batteries 4 pk', '8.00', null, 'Batteries & Electrical'], ['discount', 'AA Batteries 4 pk price reduction', '-1.00', 7, null],
    ['fee', 'AA Batteries 4 pk electronic fee', '0.10', null, null], ['fee', 'AA Batteries 4 pk hazardous fee', '0.05', null, null],
    ['item', 'Charcoal Briquettes 4 kg', '6.50', null, 'Barbecue'], ['discount', 'Charcoal Briquettes 4 kg discount', '-0.50', 11, null],
    ['fee', 'Charcoal Briquettes 4 kg carbon fee', '0.20', null, null],
    ['discount', 'Order discount', '-0.75', null, null],
  ]);
  // Paid with 10,000 PC Optimum points ($10) and a 5.00 gift card: tenders, the
  // card charged the rest; `taxSavings` no tender, no line; the gift card's number never read.
  const r = of('loblaw_91008');
  assert.deepEqual([r.total, r.amount_charged, r.tenders], ['28.77', '13.77', [
    { method: 'voucher', card_brand: 'PC Optimum points', card_last4: null, amount: '10.00' },
    { method: 'gift_card', card_brand: null, card_last4: null, amount: '5.00' },
  ]]);
  // Every receipt adds up to Loblaw's subtotal but the No Frills one whose
  // order has no field for its gap: left, for Il Conto to show. What was paid is the total.
  for (const x of report.outputs.receipts) {
    if (x.id === 'loblaw_40002') assert.equal(sum(x.lines) - centsOf(x.subtotal), -200);
    else assert.equal(sum(x.lines), centsOf(x.subtotal), x.id);
    if (x.tenders.length) assert.equal(paid(x), centsOf(x.total), x.id);
    else assert.equal(x.amount_charged, null, x.id);
  }
  // Every item cancelled, total 0: asked for, no receipt, not a receipt missed.
  assert.ok(report.requests.some((x) => x.url.endsWith('/92009')));
  assert.equal(of('loblaw_92009'), undefined);
});

test('order-level discounts: totalDiscounts less the entries\' own, each voucher; only toward the subtotal, never past it; a gap names the fields only', async () => {
  const base = page('detail-50001.json').orderDetails;
  const list = page('list.json').orderHistory[0];
  const item = (amount, more = {}) => ({ product: { productName: 'Thing' }, quantity: 1, unitPrice: amount, totalPrice: amount, ...more });
  const tenth = (i) => ({ name: `Ten cents ${i}`, appliedValue: 0.1 });
  const orders = {
    // `{ value }`: less the entry's own discount, which it counts.
    d1: { entries: [item(10, { totalPriceWithoutDiscount: 11 })], subTotal: 9.5, totalDiscounts: { value: 1.5 } },
    // A total that doesn't count a reduced price (originalTotalPrice), only the entries' discounts.
    d2: { entries: [item(10, { originalTotalPrice: 12 }), item(5, { totalPriceWithoutDiscount: 6 })], subTotal: 14.5, totalDiscounts: '1.50' },
    // Vouchers alone: a number, an amount applied (text), a value that is an
    // amount; a percentage, one without an amount and null not written.
    d3: {
      entries: [item(20)], subTotal: 18.25,
      appliedVouchers: [1, { name: ' Spend  $20 ', appliedValue: '0.50', code: 'SYNTHETIC-VCHR-0042' }, { description: 'Weekly offer', value: 0.25 }, { name: 'Ten percent', value: 10, absolute: false }, { name: 'Nothing' }, null],
    },
    // A total that doesn't count the vouchers: both, each once.
    d4: { entries: [item(10)], subTotal: 8.5, totalDiscounts: 0.5, appliedVouchers: [{ name: 'V', appliedValue: { value: 1 } }] },
    // A total that counts them: the rest of it beside them.
    d5: { entries: [item(10)], subTotal: 8.5, totalDiscounts: 1.5, appliedVouchers: [{ name: 'V', appliedValue: { value: -1 } }] },
    // Short of the subtotal (a discount goes the wrong way), or past it: not written.
    d6: { entries: [item(10)], subTotal: 10.3, totalDiscounts: 1 },
    d7: { entries: [item(10)], subTotal: 9.5, totalDiscounts: 2, appliedVouchers: [{ name: 'Too much', appliedValue: 3 }] },
    // Already adds up, no subtotal, or no amount in the fields: nothing more.
    d8: { entries: [item(2)], subTotal: 2, totalDiscounts: 0.5 },
    d9: { entries: [item(2)], subTotal: undefined, totalDiscounts: 0.5 },
    // The first eight vouchers only: the ninth's ten cents stay a gap.
    da: { entries: [item(10)], subTotal: 9.1, appliedVouchers: Array.from({ length: 9 }, (_, i) => tenth(i + 1)) },
    // Every item cancelled but something charged: still a receipt.
    db: { entries: [item(0, { quantity: 0, unitPrice: 2 })], subTotal: 0, totalPriceWithTax: 0.5 },
  };
  const ids = Object.keys(orders);
  const answer = (request) => {
    if (request.url === BASE) return json({ orderHistory: ids.map((id, i) => ({ ...list, id, placed: `2026-06-${String(i + 1).padStart(2, '0')}T12:00:00.000Z` })) });
    const id = request.url.split('/').pop();
    const { bannerName, booking } = base;
    return json({ orderDetails: { bannerName, booking, totalTax: 0, totalPriceWithTax: orders[id].subTotal ?? 0, ...orders[id] } });
  };
  const report = await run(loblaw, { since: null, answer });
  assert.equal(report.result.outcome, 'complete');
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
  assert.deepEqual(canariesIn(loblaw.canaries, JSON.stringify(report.outputs), ['secrets']), []);
  const lines = Object.fromEntries(report.outputs.receipts.map((r) => [r.id.replace('loblaw_', ''), r.lines.slice(1).map((l) => [l.kind, l.description, l.amount])]));
  assert.deepEqual(lines.d1, [['discount', 'Thing discount', '-1.00'], ['discount', 'Order discount', '-0.50']]);
  assert.deepEqual(lines.d2, [
    ['discount', 'Thing price reduction', '-2.00'], ['item', 'Thing', '6.00'], ['discount', 'Thing discount', '-1.00'],
    ['discount', 'Order discount', '-0.50'],
  ]);
  assert.deepEqual(lines.d3, [['discount', 'Voucher', '-1.00'], ['discount', 'Voucher: Spend $20', '-0.50'], ['discount', 'Voucher: Weekly offer', '-0.25']]);
  assert.deepEqual(lines.d4, [['discount', 'Order discount', '-0.50'], ['discount', 'Voucher: V', '-1.00']]);
  assert.deepEqual(lines.d5, [['discount', 'Order discount', '-0.50'], ['discount', 'Voucher: V', '-1.00']]);
  assert.deepEqual([lines.d6, lines.d7, lines.d8, lines.d9], [[], [], [], []]);
  assert.equal(lines.da.length, 8);
  assert.deepEqual(report.outputs.receipts.find((r) => r.id === 'loblaw_db').lines.map((l) => l.status), ['cancelled']);
  for (const id of ['d1', 'd2', 'd3', 'd4', 'd5', 'd8']) {
    const r = report.outputs.receipts.find((x) => x.id === `loblaw_${id}`);
    assert.equal(sum(r.lines), centsOf(r.subtotal), id);
  }
  // d6, d7, d9 and da stay short: their fields named, never a value.
  const gap = report.logs.find((l) => l.includes("don't reach"));
  assert.equal(gap, "Loblaw: 4 receipts' lines don't reach Loblaw's subtotal, the gap left for Il Conto to show; their orders' fields: appliedVouchers, bannerName, booking, entries, subTotal, totalDiscounts, totalPriceWithTax, totalTax; their entries' fields: product, quantity, totalPrice, unitPrice; their vouchers' fields: appliedValue, name");
  assert.ok(report.logs.includes('Loblaw: 17 order-level discounts written as lines of their own, from appliedVouchers, totalDiscounts'), report.logs.join('\n'));
  assert.equal(report.logs.some((l) => /every item cancelled/.test(l)), false);
});

test('orders short of their subtotal: one log line for the run, their shares and the shapes that differ, types, keys, yes or no, ratios and shares, never a value (1.0.7 logged a line per order)', async () => {
  const base = page('detail-50001.json').orderDetails;
  const list = page('list.json').orderHistory[0];
  const item = (amount, more = {}) => ({ product: { productName: 'Synthetic Secret Item', articleNumber: '20999_EA' }, quantity: 1, unitPrice: amount, totalPrice: amount, ...more });
  const orders = {
    // Points as a number, a voucher of every shape, each fee over a quantity:
    // whole (of one item, of two), not whole, no quantity; the gap the fees.
    s1: {
      entries: [
        item(10, { quantity: 2, unitPrice: 5, carbonFee: 0.2, electronicFee: 0.1, promoSavingsBadgesForCartEntry: [{ text: 'SYNTHETIC badge 42', amount: 1 }], activePrice: { value: 4.25, 'currency-2': 'CAD' } }),
        item(3, { quantity: 3, unitPrice: 1, sugarFee: 0.1, originalTotalPrice: 3, dynamicPrice: null }),
        item(1, { hazardousFee: 0.05, activePrice: 1 }),
        item(2, { quantity: 0, unitPrice: 2, hazardousFee: { value: 0.07 }, promoSavingsBadgesForCartEntry: [] }),
      ],
      subTotal: 16.53, totalPriceWithTax: 28.77, totalPointsToRedeem: 10000,
      appliedVouchers: [{ name: 'Synthetic Secret Voucher', 'code-2': 'SYNTHETIC-VCHR-0042', appliedValue: { value: 0.01 }, tags: ['x'], absolute: true }],
      taxSavings: { value: 0.13 }, taxEntries: [{ code: 'SYNTHETIC-HST', value: 1.21 }], totalDiscounts: 0,
    },
    // totalDiscounts the gap, negated; points as text, the total 0; vouchers not objects.
    s2: { entries: [item(10)], subTotal: 9.01, totalDiscounts: 1, totalPriceWithTax: 0, totalPointsToRedeem: '5000', appliedVouchers: [1, 2], taxEntries: [] },
    // totalDiscounts the gap as Loblaw signs it; an empty voucher, vouchers in an array.
    s3: { entries: [item(10)], subTotal: 9.01, totalDiscounts: -1, appliedVouchers: [[{ name: 'Nested' }], {}] },
    // The entries' own discounts the gap; over a subtotal of zero; over a subtotal.
    s4: { entries: [item(10, { totalPriceWithoutDiscount: 11 })], subTotal: 11.01, appliedVouchers: [] },
    s5: { entries: [item(1)], subTotal: 0 },
    s6: { entries: [item(10)], subTotal: 8 },
  };
  const ids = Object.keys(orders);
  const answer = (request) => {
    if (request.url === BASE) return json({ orderHistory: ids.map((id, i) => ({ ...list, id, placed: `2026-06-${String(i + 1).padStart(2, '0')}T12:00:00.000Z` })) });
    if (request.url.startsWith(PRODUCTS)) return undefined;
    const id = request.url.split('/').pop();
    const { bannerName, booking } = base;
    return json({ orderDetails: { bannerName, booking, totalTax: 0, totalPriceWithTax: orders[id].subTotal, ...orders[id] } });
  };
  const report = await run(loblaw, { since: null, answer });
  assert.equal(report.result.outcome, 'complete');
  const shapes = report.logs.filter((l) => l.startsWith('Loblaw: the ') && l.includes('short of or over'));
  assert.deepEqual(shapes, [
    "Loblaw: the 6 receipts short of or over their subtotal, by shares of it: short 0%, over 11%, over 11%, short 9%, against a subtotal of zero, over 25%; their shape (2 of 6): [totalPointsToRedeem absent, no ratio to totalPriceWithTax; appliedVouchers absent; fees over their entry's quantity in whole cents: no carbon, electronic, hazardous or sugar fee; subTotal less the entries' totalPrice, within a cent, is totalDiscounts no, the entries' fees no, their totalPriceWithoutDiscount less totalPrice no (none of them); order fields: totalDiscounts absent, taxSavings absent, taxEntries absent; entry fields: promoSavingsBadgesForCartEntry absent, originalTotalPrice absent, activePrice absent, dynamicPrice absent]; 1 of 6 instead: [totalPointsToRedeem number, 347.58 times totalPriceWithTax; a voucher's fields: a field it can't name string, absolute boolean, appliedValue object {value}, name string, tags array; fees over their entry's quantity in whole cents: carbonFee yes, electronicFee yes, sugarFee no, hazardousFee yes (one item), hazardousFee no quantity; subTotal less the entries' totalPrice, within a cent, is totalDiscounts no, the entries' fees yes, their totalPriceWithoutDiscount less totalPrice no; order fields: totalDiscounts number, taxSavings object {value}, taxEntries array of object {code, value}; entry fields: promoSavingsBadgesForCartEntry absent or array of object {amount, text} or empty array, originalTotalPrice absent or number, activePrice absent or number or object {a field it can't name, value}, dynamicPrice absent or null]; 1 of 6 instead: [totalPointsToRedeem string, no ratio to totalPriceWithTax; appliedVouchers array of number; fees over their entry's quantity in whole cents: no carbon, electronic, hazardous or sugar fee; subTotal less the entries' totalPrice, within a cent, is totalDiscounts yes (negated), the entries' fees no, their totalPriceWithoutDiscount less totalPrice no; order fields: totalDiscounts number, taxSavings absent, taxEntries empty array; entry fields: promoSavingsBadgesForCartEntry absent, originalTotalPrice absent, activePrice absent, dynamicPrice absent]; 1 of 6 instead: [totalPointsToRedeem absent, no ratio to totalPriceWithTax; a voucher's fields: none; fees over their entry's quantity in whole cents: no carbon, electronic, hazardous or sugar fee; subTotal less the entries' totalPrice, within a cent, is totalDiscounts yes, the entries' fees no, their totalPriceWithoutDiscount less totalPrice no; order fields: totalDiscounts number, taxSavings absent, taxEntries absent; entry fields: promoSavingsBadgesForCartEntry absent, originalTotalPrice absent, activePrice absent, dynamicPrice absent]; 1 of 6 instead: [totalPointsToRedeem absent, no ratio to totalPriceWithTax; appliedVouchers empty array; fees over their entry's quantity in whole cents: no carbon, electronic, hazardous or sugar fee; subTotal less the entries' totalPrice, within a cent, is totalDiscounts no, the entries' fees no, their totalPriceWithoutDiscount less totalPrice yes; order fields: totalDiscounts absent, taxSavings absent, taxEntries absent; entry fields: promoSavingsBadgesForCartEntry absent, originalTotalPrice absent, activePrice absent, dynamicPrice absent]",
  ]);
  // One line for the run, as many orders as the count above; no digit but
  // the counts, the ratios and the shares, no value, name or code of the
  // orders, and no token or person.
  assert.equal(shapes[0].match(/^Loblaw: the (\d+) /)[1], report.logs.find((l) => l.includes("don't reach")).match(/^Loblaw: (\d+) /)[1]);
  const [line] = shapes;
  const counts = line.replace(/^Loblaw: the \d+ /, '').replace(/\d+ of \d+/g, '');
  assert.doesNotMatch(counts.replace(/-?\d+\.\d{2} times totalPriceWithTax/g, '').replace(/(short|over) \d+%/g, ''), /\d/, line);
  for (const value of ['Synthetic', 'Secret', 'SYNTHETIC', 'CAD', 'Nested', 'badge', 'HST', 'VCHR', 'Item']) assert.equal(line.includes(value), false, `${value} in ${line}`);
  assert.deepEqual(canariesIn(loblaw.canaries, JSON.stringify(report.logs)), []);
});

test('an entry\'s reduced price, fees and aisle: as Loblaw gives them, only when they say so', async () => {
  const base = page('detail-50001.json').orderDetails;
  const list = page('list.json').orderHistory[0];
  const item = (more) => ({ product: { productName: 'Thing' }, quantity: 2, unitPrice: 3, totalPrice: 5, ...more });
  const entries = [
    // Sold each below its price: at activePrice, else dynamicPrice.
    item({ activePrice: 2.5 }), item({ activePrice: null, dynamicPrice: { value: 2.5 } }),
    // Not a reduction: the price each not below unitPrice, or not what was charged; a weighed line.
    item({ activePrice: 3, dynamicPrice: 4 }), item({ activePrice: 2 }),
    item({ product: { productName: 'Thing', weighted: true, baseUnit: 'KG' }, weight: 1.5, activePrice: 2.5 }),
    // originalTotalPrice below what was charged, or of a return: as given.
    item({ originalTotalPrice: 4 }), item({ quantity: -1, unitPrice: 6, totalPrice: -5, originalTotalPrice: -6 }),
    // Fees as numbers, text or `{ value }`; an aisle name that isn't text, a long one.
    item({ carbonFee: { value: 0.2 }, electronicFee: '0.10', hazardousFee: 0, sugarFee: 'x', aisleName: { name: 'Odd' }, aisleCategoryCode: 28100 }),
    item({ aisleName: `${'Aisle '.repeat(10)}end` }),
  ];
  const answer = (request) => (request.url === BASE
    ? json({ orderHistory: [{ ...list, id: 'r1', placed: '2026-06-01T12:00:00.000Z' }] })
    : json({ orderDetails: { ...base, entries } }));
  const report = await run(loblaw, { since: null, answer });
  assert.equal(report.result.outcome, 'complete');
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
  assert.deepEqual(report.outputs.receipts[0].lines.map((l) => [l.kind, l.description, l.amount, l.applies_to ?? null, l.department ?? null]), [
    ['item', 'Thing', '6.00', null, null], ['discount', 'Thing price reduction', '-1.00', 1, null],
    ['item', 'Thing', '6.00', null, null], ['discount', 'Thing price reduction', '-1.00', 3, null],
    ['item', 'Thing', '5.00', null, null], ['item', 'Thing', '5.00', null, null], ['item', 'Thing', '5.00', null, null],
    ['item', 'Thing', '5.00', null, null], ['return', 'Thing', '-6.00', null, null], ['discount', 'Thing price reduction', '1.00', 9, null],
    ['item', 'Thing', '5.00', null, '28100'], ['fee', 'Thing carbon fee', '0.20', null, null], ['fee', 'Thing electronic fee', '0.10', null, null],
    ['item', 'Thing', '5.00', null, 'Aisle Aisle Aisle Aisle Aisle Aisle Aisle Aisle Ai'],
  ]);
  assert.ok(report.logs.includes('Loblaw: 3 lines were sold below their price (originalTotalPrice, activePrice or dynamicPrice): the reduction a line of its own'), report.logs.join('\n'));
});

test('PC Optimum points and gift cards are tenders, the card charged the rest; none past the total, none on a refund', async () => {
  const base = page('detail-50001.json').orderDetails;
  const list = page('list.json').orderHistory[0];
  const total = 32.45;
  const orders = {
    // 20,000 points ($20) and a gift card as text.
    p1: { totalPointsToRedeem: 20000, totalGiftCardAmount: '2.45' },
    // Points given as dollars ($10, `{ value }`); a gift card for the rest exactly.
    p2: { totalPointsToRedeem: { value: 10 }, totalGiftCardAmount: 22.45 },
    // Neither a whole number of points nor of $10, or past the total: not written.
    p3: { totalPointsToRedeem: 5000 },
    p4: { totalPointsToRedeem: 40, totalGiftCardAmount: 40 },
    p5: { totalPointsToRedeem: 40000, totalGiftCardAmount: 5 },
    // Nothing, or a refund: no tenders, nothing said of what was charged.
    p6: { totalPointsToRedeem: 0, totalGiftCardAmount: null, taxSavings: 0.3 },
    p7: { totalPriceWithTax: -4.51, totalPointsToRedeem: 10000, totalGiftCardAmount: 1 },
  };
  const ids = Object.keys(orders);
  const answer = (request) => {
    if (request.url === BASE) return json({ orderHistory: ids.map((id, i) => ({ ...list, id, placed: `2026-06-${String(i + 1).padStart(2, '0')}T12:00:00.000Z` })) });
    return json({ orderDetails: { ...base, totalPriceWithTax: total, ...orders[request.url.split('/').pop()] } });
  };
  const report = await run(loblaw, { since: null, answer });
  assert.equal(report.result.outcome, 'complete');
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
  const tenders = Object.fromEntries(report.outputs.receipts.map((r) => [r.id.replace('loblaw_', ''), [r.tenders.map((t) => [t.method, t.amount]), r.amount_charged]]));
  assert.deepEqual(tenders, {
    p1: [[['voucher', '20.00'], ['gift_card', '2.45']], '10.00'],
    p2: [[['voucher', '10.00'], ['gift_card', '22.45']], '0.00'],
    p3: [[], null],
    p4: [[], null],
    p5: [[['gift_card', '5.00']], '27.45'],
    p6: [[], null],
    p7: [[], null],
  });
  for (const r of report.outputs.receipts) if (r.tenders.length) assert.equal(paid(r), centsOf(r.total), r.id);
  assert.ok(report.logs.includes('Loblaw: 3 receipts paid in part with PC Optimum points or a gift card: written as tenders, what was charged the rest'), report.logs.join('\n'));
  assert.ok(report.logs.includes("Loblaw: 4 PC Optimum points or gift card amounts read as neither a whole number of points nor an amount within the receipt's total: not written"), report.logs.join('\n'));
});

test('a receipt\'s id is the one the earlier exporter gave it: loblaw_ and the order\'s id, the same every run', async () => {
  const [one, two] = [await run(loblaw), await run(loblaw)];
  const ids = (report) => report.outputs.receipts.map((r) => r.id);
  assert.deepEqual(ids(one), ids(two));
  assert.equal(one.outputs.receipts.find((r) => r.date === '2026-11-10').id, 'loblaw_50001');
  // The content script's scheme (content/loblaw.js before b5bc2da): `loblaw_${item.id}`, for any id the list gives.
  const list = page('list.json').orderHistory[0];
  const answer = (request) => (request.url === BASE
    ? json({ orderHistory: [{ ...list, id: 'A-1 2' }, { ...list, id: 9007, placed: '2026-11-11T18:34:52.000Z' }, { ...list, id: 'x'.repeat(94) }, { ...list, id: 'y'.repeat(93) }] })
    : json(page('detail-50001.json')));
  const report = await run(loblaw, { since: null, answer });
  assert.deepEqual(ids(report), ['loblaw_A-1 2', `loblaw_${'y'.repeat(93)}`, 'loblaw_9007']);
  assert.equal(report.requests.some((r) => r.url.endsWith('x'.repeat(94))), false);
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
});

test('a quantity of 0 with an amount: worked out from the amount and unit price, else none; never 0 (the live run of 2026-11-29)', async () => {
  const { outputs } = await run(loblaw);
  runtime.receiptsFile('pcexpress.ca', outputs.receipts, '2026-11-20T12:00:00-05:00');
  const r = outputs.receipts.find((x) => x.id === 'loblaw_80006');
  assert.deepEqual(r.lines.map((l) => [l.kind, l.description, l.quantity ?? null, l.unit ?? null, l.unit_price ?? null, l.amount, l.product?.weighted ?? null]), [
    // Cases of drinks sold as one unit, quantity "0" (the user's lines): the count is
    // the cases, 23.98 / 11.99, never the cans inside; no deposit given, no deposit line.
    ['item', 'Cola 24 x 355 ml', '2', null, '11.99', '23.98', false],
    // 16.47 / 5.49 is 3 cases; the deposit (1.20 + 0.60) is a line of its own,
    // not in the item's amount nor in the count.
    ['item', 'Sparkling Water 12 x 355 ml', '3', null, '5.49', '16.47', false],
    ['deposit', 'Sparkling Water 12 x 355 ml deposit', null, null, null, '1.80', null],
    // 4.99 / 3.33 is no whole number (rare): no quantity, the amount kept.
    ['item', 'Spring Water 24 x 500 ml', null, null, '3.33', '4.99', false],
    // Weighed (`weighted`, not `isWeighted`), its baseUnit EA: the unit from its sellingUnit.
    ['item', 'Red Peppers', '0.62', 'kg', '6.59', '4.09', true],
    // A baseUnit the adapter doesn't know, no sellingUnit: the unit from formattedDisplayUOM.
    ['item', 'Loose Carrots', '1.25', 'lb', '1.29', '1.61', true],
  ]);
  // The lines add up to the subtotal: each deposit counted once.
  assert.equal(r.lines.reduce((t, l) => t + Math.round(Number(l.amount) * 100), 0), Math.round(Number(r.subtotal) * 100));
  for (const x of outputs.receipts) for (const l of x.lines) assert.ok(l.quantity !== '0' || Number(l.amount) === 0, l.description);
});

test('Loblaw\'s unit forms; a quantity of 0 or none with an amount; a weight too small to write', async () => {
  const base = page('detail-50001.json').orderDetails;
  const list = page('list.json').orderHistory[0];
  const weighedIn = (units, weight, more = {}) => ({
    product: { productName: 'Produce', weighted: true, baseUnit: units[0], sellingUnit: units[1] }, formattedDisplayUOM: units[2],
    quantity: '0', unitPrice: 2, totalPrice: 4, weight, ...more,
  });
  const entries = [
    weighedIn(['EA', ' /KG '], 0.5), weighedIn(['EA', null, 'per lb'], 2), weighedIn(['each', 'LBS'], 2), weighedIn(['Kilograms'], 1),
    weighedIn(['pounds'], 1), weighedIn(['pc', 'grams'], 500), weighedIn(['units', '100 g'], 250), weighedIn([' $/100g '], 250),
    weighedIn(['KGM'], 1), weighedIn(['CASE', 'Box of 12'], 1), weighedIn(['EA', '{weird unit name}', 'ea'], 1),
    weighedIn([null, undefined, 'tray'], 1),
    // Too small a weight to write: no quantity rather than 0.
    weighedIn(['g'], 0.0001),
    // Counts: Loblaw's own; none or 0 worked out (a return too); none when no unit price or not whole.
    { product: { productName: 'Count' }, quantity: 3, unitPrice: 2, totalPrice: 6 },
    { product: { productName: 'Count' }, quantity: null, unitPrice: 2, totalPrice: 6.02 },
    { product: { productName: 'Count' }, quantity: '0', unitPrice: 2, totalPrice: -4 },
    { product: { productName: 'Count' }, quantity: '0', unitPrice: null, totalPrice: 4 },
    { product: { productName: 'Count' }, quantity: '0', unitPrice: 0, totalPrice: 4 },
    { product: { productName: 'Count' }, quantity: '0', unitPrice: 10, totalPrice: 4 },
    { product: { productName: 'Count' }, quantity: '0', unitPrice: 2, totalPrice: 4.05 },
    { product: { productName: 'Count' }, quantity: '0', unitPrice: 2, totalPrice: 0, totalPriceWithoutDiscount: 0.0 },
  ];
  const answer = (request) => (request.url === BASE
    ? json({ orderHistory: [{ ...list, id: 'u1', placed: '2026-06-01T12:00:00.000Z' }] })
    : json({ orderDetails: { ...base, entries } }));
  const report = await run(loblaw, { since: null, answer });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(report.outputs.receipts[0].lines.map((l) => [l.quantity, l.unit ?? null, l.unit_price]), [
    ['0.5', 'kg', '2.00'], ['2', 'lb', '2.00'], ['2', 'lb', '2.00'], ['1', 'kg', '2.00'],
    ['1', 'lb', '2.00'], ['0.5', 'kg', null], ['0.25', 'kg', null], ['0.25', 'kg', null],
    ['1', 'kg', '2.00'], ['2', null, '2.00'], ['2', null, '2.00'],
    ['2', null, '2.00'],
    [null, 'kg', null],
    ['3', null, '2.00'], ['3', null, '2.00'], ['-2', null, '2.00'], [null, null, null], [null, null, '0.00'], [null, null, '10.00'], [null, null, '2.00'],
    [null, null, '2.00'],
  ]);
  assert.equal(report.outputs.receipts[0].lines.at(-1).status, 'cancelled');
  // By name only, the units it read none of; never a weight, price or amount.
  assert.deepEqual(report.logs.filter((l) => /quantity of|quantity Loblaw|units/.test(l)), [
    'Loblaw: 5 lines have a quantity of 0 or none in Loblaw\'s order: their quantity worked out from the amount and unit price',
    'Loblaw: 5 lines have no quantity Loblaw gives or the amount and unit price give: written without a quantity',
    "Loblaw: weighed lines in units the adapter doesn't know (Box of 12, CASE, a unit it can't name): read by their other units, else as counts",
  ]);
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
});

test('a line without a name, an item not supplied, a count: as the format has them (findings of 2026-11-25)', async () => {
  const { outputs } = await run(loblaw);
  runtime.receiptsFile('pcexpress.ca', outputs.receipts, '2026-11-20T12:00:00-05:00');
  const r = outputs.receipts.find((x) => x.id === 'loblaw_70005');
  assert.deepEqual(r.lines.map((l) => [l.line_no, l.description, l.quantity, l.unit, l.unit_price, l.amount, l.status ?? null]), [
    [1, 'Rolled Oats 1 kg', '1', null, '3.49', '3.49', null],
    // Nothing of it in the order: still a description, saying so.
    [2, 'Item without a name on nofrills.ca', '1', null, '1.99', '1.99', null],
    // No name, but its brand and size.
    [3, 'PC 1 kg', '1', null, '5.99', '5.99', null],
    // Ordered, not supplied: cancelled, no quantity, counting for nothing.
    [4, 'Oat Milk 1.75 L', null, null, '4.29', '0.00', 'cancelled'],
  ]);
  // A count never has a unit: only kilograms and pounds, for a weight.
  for (const x of outputs.receipts) for (const l of x.lines) assert.ok([null, 'kg', 'lb'].includes(l.unit ?? null), l.description);
  assert.equal(r.lines[2].product.name, null);
  assert.equal(r.lines.reduce((t, l) => t + Math.round(Number(l.amount) * 100), 0), Math.round(Number(r.subtotal) * 100));
});

test('a name from the entry when the product has none; an article number; the API\'s host without a banner', async () => {
  const base = page('detail-50001.json').orderDetails;
  const list = page('list.json').orderHistory[0];
  const entries = [
    { product: { productName: null, name: 'Product Name' }, quantity: 1, unitPrice: 1, totalPrice: 1 },
    { name: 'Entry Name', quantity: 1, unitPrice: 1, totalPrice: 1 },
    { productName: 'Entry Product Name', quantity: 1, unitPrice: 1, totalPrice: 1 },
    { description: ' Entry  Description ', quantity: 1, unitPrice: 1, totalPrice: 1 },
    { product: { brand: 'PC' }, quantity: 1, unitPrice: 1, totalPrice: 1 },
    { product: { articleNumber: '20999_EA' }, quantity: 1, unitPrice: 1, totalPrice: 1, totalEcologyFee: 0.05 },
    { product: {}, quantity: 1, unitPrice: 1, totalPrice: 1, totalEcologyFee: 0.05 },
    // Quantity 0 with an amount: worked out from it; none with no amount stays none.
    { product: { productName: 'Charged' }, quantity: 0, unitPrice: 1, totalPrice: 1 },
    { product: { productName: 'No quantity' }, quantity: null, unitPrice: 1, totalPrice: 0 },
  ];
  const answer = (request) => (request.url === BASE
    ? json({ orderHistory: [{ ...list, id: 'n1', placed: '2026-06-01T12:00:00.000Z', bannerName: 'shoppers market' }] })
    : json({ orderDetails: { ...base, bannerName: undefined, entries } }));
  const report = await run(loblaw, { since: null, answer });
  assert.deepEqual(report.outputs.receipts[0].lines.map((l) => [l.kind, l.description, l.quantity ?? null, l.status ?? null]), [
    ['item', 'Product Name', '1', null], ['item', 'Entry Name', '1', null], ['item', 'Entry Product Name', '1', null],
    ['item', 'Entry Description', '1', null], ['item', 'PC', '1', null], ['item', 'Item 20999_EA', '1', null],
    ['fee', 'Item 20999_EA environmental fee', null, null],
    ['item', 'Item without a name on pcexpress.ca', '1', null], ['fee', 'item environmental fee', null, null],
    ['item', 'Charged', '1', null], ['item', 'No quantity', null, null],
  ]);
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
});

test('its receipts make a valid ilconto.receipts file, with the lines Loblaw prices give', async () => {
  const { outputs } = await run(loblaw);
  runtime.receiptsFile('pcexpress.ca', outputs.receipts, '2026-11-20T12:00:00-05:00');
  const r = outputs.receipts.find((x) => x.id === 'loblaw_50001');
  assert.deepEqual(r.lines.map((l) => [l.line_no, l.kind, l.description, l.quantity ?? null, l.unit ?? null, l.amount, l.applies_to ?? null]), [
    [1, 'item', 'Greek Yogurt Plain', '2', null, '7.00', null],
    [2, 'item', 'Bananas', '1.18', 'kg', '2.03', null],
    [3, 'item', 'Aged Cheddar', '1', null, '6.99', null],
    [4, 'discount', 'Aged Cheddar discount', null, null, '-1.00', 3],
    [5, 'item', 'Sparkling Water 12x355 ml', '1', null, '4.99', null],
    [6, 'deposit', 'Sparkling Water 12x355 ml deposit', null, null, '0.40', null],
    [7, 'item', 'AA Batteries 8 pk', '1', null, '9.99', null],
    [8, 'fee', 'AA Batteries 8 pk environmental fee', null, null, '0.10', null],
  ]);
  assert.deepEqual(r.lines[0].product, {
    name: 'Greek Yogurt Plain', brand: 'PC', size: '500 g', gtins: ['0060383000000'],
    image_url: 'https://assets.pcexpress.example/21234567_EA.png', url: 'https://www.loblaws.ca/p/21234567_EA', weighted: false,
  });
  assert.equal(r.lines[0].gtin, '0060383000000');
  assert.equal(r.lines[4].product.url, 'https://www.loblaws.ca/p/20555111_EA');
  assert.equal(r.lines[6].product.image_url, null);
  assert.deepEqual([r.subtotal, r.taxes, r.total, r.amount_charged, r.tenders], ['30.50', [{ code: null, label: 'tax', rate: null, amount: '1.95' }], '32.45', null, []]);
  const online = outputs.receipts.find((x) => x.id === 'loblaw_60004');
  assert.deepEqual(online.lines.map((l) => [l.kind, l.quantity, l.unit ?? null, l.amount, l.product.url]), [
    ['item', '1.5025', 'lb', '2.99', 'https://www.realcanadiansuperstore.ca/p/20333444_LB'],
    ['return', '-1', null, '-7.99', null],
  ]);
  assert.deepEqual(online.lines[0].product.gtins, []);
});

test('GETs of the API only, with the headers the page sends it and no cookie', async () => {
  const { requests } = await run(loblaw);
  assert.equal(ofOrders(requests).length, 9);
  const [auth, key] = [loblaw.setup.page.sent_headers[0].value, loblaw.setup.page.sent_headers[1].value];
  for (const r of requests) {
    assert.equal(r.method, 'GET');
    assert.ok(r.url.startsWith(`${BASE}`) || r.url.startsWith(PRODUCTS), r.url);
    assert.deepEqual(r.headers, {
      accept: 'application/json, text/plain, */*', 'accept-language': 'en', 'site-banner': 'loblaw',
      authorization: auth, 'x-apikey': key, 'business-user-agent': 'PCXWEB', 'x-application-type': 'Web', 'x-loblaw-tenant-id': 'SYNTHETIC-tenant-0042',
    });
  }
});

test('no token, key or person in any output; nothing of the pages in logs or progress', async () => {
  const report = await run(loblaw);
  assert.deepEqual(canariesIn(loblaw.canaries, JSON.stringify(report.outputs), ['holder', 'secrets']), []);
  assert.equal(scanned(report.outputs).some(hasCardNumber), false);
  const pages = fs.readdirSync(loblaw.setup.pages).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(loblaw.setup.pages, f), 'utf8')).join('\n');
  assert.equal(canariesIn(loblaw.canaries, pages, ['holder']).length, loblaw.canaries.holder.length);
  assert.deepEqual(canariesIn(loblaw.canaries, JSON.stringify([report.logs, report.progress, report.result])), []);
});

test('signed out: the page hasn\'t called its API, or the API refuses it', async () => {
  const none = await run(loblaw, { page: { sent_headers: [] } });
  assert.deepEqual([none.result.outcome, none.requests], ['signed_out', []]);
  // Which headers it didn't see, by name (never a value).
  assert.equal(none.result.reason, "Loblaw: the page hasn't called its API yet (no authorization header on its requests to api.pcexpress.ca, nor any of x-apikey, business-user-agent, x-application-type, x-loblaw-tenant-id): sign in on your banner's site and open your orders page, then run it again");
  const sent = loblaw.setup.page.sent_headers;
  const some = await run(loblaw, { page: { sent_headers: sent.filter((h) => ['x-apikey', 'x-application-type'].includes(h.name)) } });
  assert.deepEqual([some.result.outcome, some.requests], ['signed_out', []]);
  assert.match(some.result.reason, /^Loblaw: the page hasn't called its API yet \(no authorization header on its requests to api\.pcexpress\.ca, only x-apikey, x-application-type\): sign in/);
  assert.deepEqual(canariesIn(loblaw.canaries, JSON.stringify([none.result, some.result])), []);
  for (const answer of [only(BASE, json({}, 401)), only(`${BASE}/60004`, json({}, 403))]) {
    const refused = await run(loblaw, { answer });
    assert.deepEqual([refused.result.outcome, refused.outputs], ['signed_out', {}]);
    assert.match(refused.result.reason, /Loblaw refused the session/);
  }
});

test('a page that sends fewer of its headers: asked without those, which the log names', async () => {
  const sent = loblaw.setup.page.sent_headers.filter((h) => !['business-user-agent', 'x-loblaw-tenant-id'].includes(h.name));
  const report = await run(loblaw, { page: { sent_headers: sent } });
  assert.equal(report.result.outcome, 'complete');
  assert.equal(report.logs[0], "Loblaw: the page's requests to api.pcexpress.ca didn't carry business-user-agent, x-loblaw-tenant-id: asked without them");
  assert.ok(report.requests.every((r) => r.headers['x-loblaw-tenant-id'] === undefined && r.headers['business-user-agent'] === undefined));
  assert.deepEqual(canariesIn(loblaw.canaries, JSON.stringify(report.logs)), []);
});

test('the page changed or failed: the list, or a receipt, no longer reads', async () => {
  const renamed = await run(loblaw, { site: loblaw.site.withChange('list.renamed.json') });
  assert.deepEqual([renamed.result.outcome, renamed.result.reason], ['site_changed', 'Loblaw\'s receipts list changed or failed (HTTP 200)']);
  const html = await run(loblaw, { answer: only(BASE, { status: 200, mediaType: 'text/html', body: new TextEncoder().encode('<h1>Sign in</h1>') }) });
  assert.equal(html.result.outcome, 'site_changed');
  const down = await run(loblaw, { answer: only(BASE, json({}, 503)) });
  assert.deepEqual([down.result.outcome, down.result.reason], ['failed', 'Loblaw\'s receipts list changed or failed (HTTP 503)']);

  const gone = await run(loblaw, { site: loblaw.site.withChange('detail-60004.details-gone.json') });
  assert.deepEqual([gone.result.outcome, gone.result.reason], ['partial', '1 of 8 Loblaw receipts couldn\'t be read']);
  assert.ok(gone.logs.includes('Loblaw: receipt 2 of 8 couldn\'t be read (HTTP 200): left out'));
  const failed = await run(loblaw, { answer: only(`${BASE}/50001`, json({}, 500)) });
  assert.deepEqual([failed.result.outcome, failed.outputs.receipts.length], ['partial', 6]);
});

test('without a last import it reads every receipt; an order without an id is skipped', async () => {
  const report = await run(loblaw, { since: null });
  assert.deepEqual(report.outputs.receipts.map((r) => [r.id, r.merchant, r.date]), [
    ['loblaw_30003', 'Your Independent Grocer', '2023-05-18'], ['loblaw_40002', 'No Frills', '2024-03-02'],
    ['loblaw_91008', 'Loblaws', '2026-06-15'], ['loblaw_90007', 'No Frills', '2026-07-20'], ['loblaw_70005', 'No Frills', '2026-08-14'], ['loblaw_80006', 'Loblaws', '2026-09-20'],
    ['loblaw_60004', 'Real Canadian Superstore', '2026-10-05'], ['loblaw_50001', 'Loblaws', '2026-11-10'],
  ]);
  assert.equal(ofOrders(report.requests).length, 10);
});

test('a receipt bought the day before `since` in the store\'s time is asked for, then left out', async () => {
  // 2026-11-10 13:34 in Toronto: since the 11th, the list's day is close enough to ask.
  const report = await run(loblaw, { since: '2026-11-11', answer: only(BASE, json({ orderHistory: [page('list.json').orderHistory[0]] })) });
  assert.deepEqual([report.result.outcome, report.outputs, ofOrders(report.requests).length], ['complete', {}, 2]);
});

test('every banner, place, time and line shape Loblaw gives', async () => {
  const base = page('detail-50001.json').orderDetails;
  const list = page('list.json').orderHistory[0];
  const orders = [
    // A banner Loblaw adds later, at a store without its zone; a zone this browser doesn't know.
    [{ ...list, id: 'a1', placed: '2026-06-01T12:00:00.000Z', bannerName: 'shoppers market' }, { ...base, bannerName: undefined, booking: { pickupLocation: { timeZone: 'Mars/Olympus' } } }],
    [{ ...list, id: 'a2', placed: '2026-06-02T12:00:00.000Z', bannerName: undefined, store: 'Somewhere' }, { ...base, bannerName: null, booking: null, orderType: undefined }],
    // No date: left out.
    [{ ...list, id: 'a3', placed: 'yesterday' }, base],
    // No lines: left out.
    [{ ...list, id: 'a4' }, { ...base, entries: null }],
  ];
  const odd = {
    // The order's own codes: a store's own (an EAN-8 from 0, a GTIN from 2) is no barcode, never sent.
    product: { productName: '  ', upcs: ['00000000', 12345678901234, '20123451', '036000291452'], isWeighted: true, baseUnit: 'g', link: 'p/relative' },
    quantity: 3, unitPrice: null, totalPrice: 1.5, weight: 0, totalEcologyFee: 0.05,
  };
  orders[0][1] = { ...orders[0][1], entries: [...base.entries, odd, { quantity: 1, unitPrice: 1, totalPrice: -1, totalPriceWithoutDiscount: -1.25 }] };
  orders[1][1] = { ...orders[1][1], entries: [{ product: { link: '/p/x' }, quantity: 'many', totalPrice: 2 }] };
  const answer = (request) => {
    if (request.url === BASE) return json({ orderHistory: [...orders.map(([o]) => o), null, { id: 'x'.repeat(101) }] });
    const found = orders.find(([o]) => request.url === `${BASE}/${o.id}`);
    return found ? json({ orderDetails: found[1] }) : undefined;
  };
  const report = await run(loblaw, { since: null, answer });
  assert.deepEqual([report.result.outcome, report.result.reason], ['partial', '2 of 4 Loblaw receipts couldn\'t be read']);
  const [first, second] = report.outputs.receipts;
  assert.deepEqual([first.merchant, first.date, first.store_id, first.store_name, first.store_address], ['Shoppers Market', '2026-06-01', null, 'Loblaws Riverside', null]);
  const [l9, l10, l11, l12] = first.lines.slice(8);
  assert.deepEqual([l9.description, l9.gtin, l9.quantity, l9.unit, l9.unit_price, l9.product.url, l9.product.gtins, l9.product.name], ['Item without a name on pcexpress.ca', '036000291452', '3', null, null, null, ['036000291452'], null]);
  assert.deepEqual([l10.kind, l10.description, l10.amount], ['fee', 'item environmental fee', '0.05']);
  assert.deepEqual([l11.kind, l11.amount, l12.kind, l12.amount, l12.applies_to], ['return', '-1.25', 'discount', '0.25', 11]);
  assert.deepEqual([second.merchant, second.kind, second.store_name, second.lines[0].quantity, second.lines[0].product.url], ['Loblaw', 'in_store', 'Somewhere', null, null]);
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
});

test('a weighed line in kilograms or pounds as Loblaw gives it, grams as kilograms, another unit as a count', async () => {
  const base = page('detail-50001.json').orderDetails;
  const list = page('list.json').orderHistory[0];
  const weighedIn = (baseUnit, weight) => ({ product: { productName: 'Produce', isWeighted: true, baseUnit }, quantity: 1, unitPrice: 4.4, totalPrice: 2, weight });
  const entries = [weighedIn('KG', 0.455), weighedIn('lb', 1.5), weighedIn('G', 455), weighedIn(' g ', 1180), weighedIn('EA', 2), weighedIn(undefined, 2), weighedIn('KG', 0)];
  const answer = (request) => (request.url === BASE
    ? json({ orderHistory: [{ ...list, id: 'w1', placed: '2026-06-01T12:00:00.000Z' }] })
    : json({ orderDetails: { ...base, entries } }));
  const report = await run(loblaw, { since: null, answer });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(report.outputs.receipts[0].lines.map((l) => [l.quantity, l.unit, l.unit_price]), [
    ['0.455', 'kg', '4.40'], ['1.5', 'lb', '4.40'], ['0.455', 'kg', null], ['1.18', 'kg', null],
    ['1', null, '4.40'], ['1', null, '4.40'], ['1', null, '4.40'],
  ]);
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
});

test('the manifest: its banners\' sites and the API, GETs only, headers read from the page\'s calls to the API', () => {
  const m = loblaw.manifest;
  assert.equal(m.hosts.length, 14);
  assert.ok(m.hosts.every((h) => m.institutions.some((i) => h === `www.${i.domain}` || h === `api.${i.domain}`)));
  assert.deepEqual(m.writes, undefined);
  // PC iD, Loblaw's own sign-in (off its banners' domains), the ThreatMetrix check its
  // sign-in runs and its product pictures' host (images only), beside the site's third parties.
  assert.deepEqual(m.third_parties.map((p) => [p.domain, p.may ?? ['scripts']]), [
    ['p11.techlab-cdn.com', ['scripts']], ['cdn.cookielaw.org', ['scripts']], ['fonts.googleapis.com', ['styles']], ['fonts.gstatic.com', ['fonts']], ['*.pcid.ca', ['reads']],
    ['*.online-metrix.net', ['scripts']], ['dis-prod.assetful.loblaw.ca', ['images']],
  ]);
  assert.deepEqual(m.capabilities.capture_header.hosts, ['api.pcexpress.ca']);
  assert.ok(!m.capabilities.capture_header.headers.includes('site-banner'));
  const rules = { hosts: m.hosts, writes: runtime.writeRules(m) };
  assert.throws(() => runtime.checkRequest(rules, 'POST', BASE, {}, '{}'), /isn't a declared write/);
});

// Barcodes (1.0.12, ADR-1003 "Loblaw's barcodes"): synthetic orders whose
// article numbers come without their unit, as Il Conto holds them, and the
// product API answered by each test; every code is made up.
const QUERY = '?lang=en&date=20112026&pickupType=STORE&storeId=1234';
const productUrl = (code, banner = 'loblaw') => `${PRODUCTS}${code}${QUERY}&banner=${banner}`;
const booking = { pickupLocation: { storeId: '1234', name: 'Loblaws Riverside', timeZone: 'America/Toronto' } };
const good = (article, name = `Thing ${article}`) => ({ product: { productName: name, articleNumber: article }, quantity: 1, unitPrice: 2, totalPrice: 2 });
const day = (i) => `2026-${String(10 - Math.floor(i / 28)).padStart(2, '0')}-${String(28 - (i % 28)).padStart(2, '0')}T15:00:00.000Z`;
/** Orders `orders` (`{ id, placed, articles, banner?, details? }`), their products as `products` answers each code (a 404 without). */
function shop(orders, products = {}) {
  return (request) => {
    if (request.url === BASE) {
      return json({ orderHistory: orders.map(({ id, placed, banner = 'loblaws' }) => ({ id, placed, total: 2, orderType: 'Offline', bannerName: banner, store: 'Loblaws Riverside' })) });
    }
    if (request.url.startsWith(PRODUCTS)) {
      const code = new URL(request.url).pathname.split('/').pop();
      const answer = products[code];
      return typeof answer === 'function' ? answer(request) : answer ?? json({ code: 'NOT_FOUND' }, 404);
    }
    const o = orders.find((x) => request.url === `${BASE}/${x.id}`);
    if (o?.details !== undefined) return o.details;
    const entries = o.articles.map((a) => good(a));
    return json({ orderDetails: { bannerName: o.banner ?? 'loblaws', booking: o.booking ?? booking, entries, subTotal: entries.length * 2, totalTax: 0, totalPriceWithTax: entries.length * 2 } });
  };
}
const barcode = (gtin) => json({ code: 'SYNTHETIC', name: 'Synthetic product', gtin });
/** The extension's `ctx.extension` with `kept` and `cached`, recording its pauses and what it keeps and caches. */
function realm({ kept, cached } = {}) {
  const seen = { waits: [], kept: [], cached: [] };
  const copy = (value) => JSON.parse(JSON.stringify(value));
  return {
    seen,
    extension: {
      kept, cached, wait: async (ms) => { seen.waits.push(ms); },
      keep: async (value) => { seen.kept.push(copy(value)); },
      cache: async (value) => { seen.cached.push(copy(value)); },
    },
  };
}
/** What a run left for the next: what it kept (as if Il Conto took the run) and cached. */
const after = (seen) => ({ kept: seen.kept[0], cached: seen.cached[0] });
const productsAsked = (report) => report.requests.filter((r) => r.url.startsWith(PRODUCTS)).map((r) => r.url);
const linesOf = (report, id) => report.outputs.receipts.find((r) => r.id === `loblaw_${id}`).lines.map((l) => [l.item_code, l.gtin, l.plu ?? null, l.product.gtins]);

test('barcodes: each article asked once, `_EA` then `_KG`, a second apart and a half, with the order calls\' headers; the GTIN on the line and its product', async () => {
  const { seen, extension } = realm();
  const orders = [
    { id: '9001', placed: '2026-11-10T15:00:00.000Z', articles: ['21428818', '20070449001', '21428818', '20333444_LB'] },
    { id: '9002', placed: '2026-11-09T15:00:00.000Z', articles: ['20070449001', '20111111'], banner: 'no frills' },
  ];
  const report = await run(loblaw, { since: null, extension, answer: shop(orders, {
    '21428818_KG': barcode('00055000123457'),
    '20070449001_EA': barcode('00066666000013'),
    '20333444_LB': barcode('0067777000022'),
    // A check digit that is wrong: no barcode.
    '20111111_EA': barcode('00067777000023'),
  }) });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(productsAsked(report), [
    productUrl('21428818_EA'), productUrl('21428818_KG'), productUrl('20070449001_EA'), productUrl('20333444_LB'), productUrl('20111111_EA', 'nofrills'),
  ]);
  // Paced: every request but the first after the extension's pause.
  assert.deepEqual(seen.waits, [1500, 1500, 1500, 1500]);
  const sentHeaders = report.requests.find((r) => r.url.startsWith(PRODUCTS)).headers;
  assert.deepEqual(sentHeaders, report.requests.find((r) => r.url === BASE).headers);
  assert.deepEqual(linesOf(report, '9001'), [
    ['21428818', '00055000123457', null, ['00055000123457']], ['20070449001', '00066666000013', null, ['00066666000013']],
    ['21428818', '00055000123457', null, ['00055000123457']], ['20333444_LB', '00067777000022', null, ['00067777000022']],
  ]);
  assert.deepEqual(linesOf(report, '9002'), [['20070449001', '00066666000013', null, ['00066666000013']], ['20111111', null, null, []]]);
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
  assert.ok(report.logs.includes("Loblaw: asked Loblaw's product API for 4 products' barcodes: 3 found, 0 produce codes (PLU), 1 not sold any more or without one"));
  // Cached for the next run: the barcodes, the product without one; kept: nothing owed.
  const today = Math.floor(Date.parse('2026-11-20T12:00:00Z') / 86_400_000).toString(36);
  const b = (n) => Number(n).toString(36);
  assert.deepEqual(seen.cached, [{
    v: 1,
    found: `${b(21428818)}:${b('0005500012345')} ${b(20070449001)}:${b('0006666600001')} ${b(20333444)}:${b('0006777700002')}`,
    gone: `${b(20111111)}:${today}`,
  }]);
  assert.deepEqual(seen.kept, [{ v: 1, owed: null }]);
  assert.ok(JSON.stringify(seen.cached).length < 300);
});

test('barcodes: a produce code comes as the line\'s PLU, never a GTIN; an empty or all-zero code, or a store\'s own code outside 3000 to 4999, is none', async () => {
  const orders = [{ id: '9101', placed: '2026-11-10T15:00:00.000Z', articles: ['20112233', '20112234', '20112235', '20112236', '20112237'] }];
  const report = await run(loblaw, { since: null, answer: shop(orders, {
    '20112233_KG': barcode('00000000040113'),
    '20112234_EA': barcode('00000000000000'),
    '20112235_EA': json({ code: 'SYNTHETIC', gtin: 62891234568 }),
    '20112236_EA': json({ code: 'SYNTHETIC' }),
    '20112237_EA': barcode('00000000012345'),
  }) });
  assert.deepEqual(linesOf(report, '9101'), [['20112233', null, '4011', []], ['20112234', null, null, []], ['20112235', null, null, []], ['20112236', null, null, []], ['20112237', null, null, []]]);
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
  assert.ok(report.logs.includes("Loblaw: asked Loblaw's product API for 5 products' barcodes: 0 found, 1 produce codes (PLU), 4 not sold any more or without one"));
});

test('barcodes: a restricted-circulation number (GS1\'s store, region and coupon numbers, PC Express\' EAN-8s from 0 or 2, Il Conto\'s Gtin::restricted, ADR-0965) is no barcode: none on the line, nor in what is cached; one 1.0.13 cached is asked again', async () => {
  // Il Conto's own cases (crates/item-codes), as the product API gives a GTIN-14, each with its right check digit.
  const restricted = ['00212345000007', '02012345000001', '02912345000004', '00400000001012', '00512345678900', '09801234567892', '09812345678902', '09912345678909', '00000020123451', '00000000123457', '10212345000004', '00000000706865', '00000026012346'];
  const products = ['00036000291452', '04006381333931', '00000096385074', '10012345678902', '09781234567897', '09771234567003', '03012345678902', '09851234567897'];
  const articles = [...restricted, ...products].map((_, i) => String(20900000 + i));
  const orders = [{ id: '9901', placed: '2026-11-10T15:00:00.000Z', articles }];
  const answers = Object.fromEntries([...restricted, ...products].map((g, i) => [`${articles[i]}_EA`, barcode(g)]));
  const { seen, extension } = realm();
  const report = await run(loblaw, { since: null, extension, answer: shop(orders, answers) });
  assert.equal(report.result.outcome, 'complete');
  const lines = linesOf(report, '9901');
  assert.deepEqual(lines.slice(0, restricted.length).map((l) => [l[1], l[2], l[3]]), restricted.map(() => [null, null, []]));
  assert.deepEqual(lines.slice(restricted.length).map((l) => [l[1], l[3]]), products.map((g) => [g, [g]]));
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
  assert.ok(report.logs.includes(`Loblaw: asked Loblaw's product API for ${articles.length} products' barcodes: ${products.length} found, 0 produce codes (PLU), ${restricted.length} not sold any more or without one`));
  // Cached as products without one (asked again after 90 days), never as barcodes.
  const b = (n) => Number(n).toString(36);
  assert.equal(seen.cached[0].found.split(' ').length, products.length);
  for (const g of restricted) assert.ok(!seen.cached[0].found.includes(`:${b(g.slice(0, 13))}`), g);
  // A produce code is still a PLU, though its digits are an EAN-8 from 0.
  const plu = await run(loblaw, { since: null, answer: shop([{ id: '9902', placed: '2026-11-10T15:00:00.000Z', articles: ['20990001'] }], { '20990001_EA': barcode('00000000040113') }) });
  assert.deepEqual(linesOf(plu, '9902'), [['20990001', null, '4011', []]]);
  // A restricted number cached by 1.0.13 is dropped: its product asked again, and none now.
  const old = { v: 1, found: `${b(20990002)}:${b('0000000070686')} ${b(20990003)}:${b('0003600029145')}`, gone: '' };
  const again = realm({ cached: old });
  const next = await run(loblaw, { since: null, extension: again.extension, answer: shop([{ id: '9903', placed: '2026-11-10T15:00:00.000Z', articles: ['20990002', '20990003'] }], { '20990002_EA': barcode('00000000706865') }) });
  assert.deepEqual(productsAsked(next).map((u) => new URL(u).pathname.split('/').pop()), ['20990002_EA']);
  assert.deepEqual(linesOf(next, '9903'), [['20990002', null, null, []], ['20990003', '00036000291452', null, ['00036000291452']]]);
  assert.equal(again.seen.cached[0].found, `${b(20990003)}:${b('0003600029145')}`);
});

test('barcodes: what was found, and a product no longer sold (404), are remembered; the 404 is asked again after 90 days', async () => {
  const orders = [{ id: '9201', placed: '2026-11-10T15:00:00.000Z', articles: ['20200001', '20200002', '20200003'] }];
  const products = { '20200001_EA': barcode('00055000123457'), '20200003_KG': barcode('00000000040113') };
  const first = realm();
  await run(loblaw, { since: null, extension: first.extension, answer: shop(orders, products) });
  const kept = after(first.seen);
  const again = realm(kept);
  const second = await run(loblaw, { since: null, extension: again.extension, answer: shop(orders, products) });
  // Nothing asked: the barcode and the PLU from what was cached, the 404 not asked yet.
  assert.deepEqual(productsAsked(second), []);
  assert.deepEqual(linesOf(second, '9201'), [['20200001', '00055000123457', null, ['00055000123457']], ['20200002', null, null, []], ['20200003', null, '4011', []]]);
  assert.deepEqual(after(again.seen), kept);
  // 90 days on, the product no longer sold is asked again (and now sold).
  const later = realm(kept);
  const third = await run(loblaw, { since: null, today: '2027-02-18', extension: later.extension, answer: shop(orders, { ...products, '20200002_EA': barcode('00066666000013') }) });
  assert.deepEqual(productsAsked(third).map((u) => new URL(u).pathname.split('/').pop()), ['20200002_EA']);
  assert.equal(linesOf(third, '9201')[1][1], '00066666000013');
  assert.equal(later.seen.cached[0].gone, '');
  // 89 days on, it isn't.
  const sooner = await run(loblaw, { since: null, today: '2027-02-17', extension: realm(kept).extension, answer: shop(orders, products) });
  assert.deepEqual(productsAsked(sooner), []);
});

test('barcodes: at most 100 products asked a run, the rest logged as still lacking one on the receipts read; the next run reads them and sends the order again with them', async () => {
  const articles = Array.from({ length: 105 }, (_, i) => String(20300000 + i));
  const orders = [{ id: '9301', placed: '2026-11-10T15:00:00.000Z', articles }];
  const products = Object.fromEntries(articles.map((a, i) => [`${a}_EA`, barcode(`0005500${String(100000 + i).slice(1)}`.padEnd(13, '0').slice(0, 13) + '0')]));
  // Each code with its right check digit.
  for (const [code, answer] of Object.entries(products)) {
    const body = JSON.parse(new TextDecoder().decode(answer.body)).gtin.slice(0, 13);
    let sum = 0;
    for (let i = 0; i < 13; i++) sum += Number(body[12 - i]) * (i % 2 === 0 ? 3 : 1);
    products[code] = barcode(`${body}${(10 - (sum % 10)) % 10}`);
  }
  const first = realm();
  const report = await run(loblaw, { since: null, extension: first.extension, answer: shop(orders, products) });
  assert.equal(report.result.outcome, 'complete');
  assert.equal(productsAsked(report).length, 100);
  assert.ok(report.logs.includes("Loblaw: 5 products on the receipts read this run still lack a barcode"));
  assert.equal(linesOf(report, '9301').filter((l) => l[1] !== null).length, 100);
  const kept = after(first.seen);
  assert.deepEqual(kept.kept.owed, ['2026-11-10T15:00:00.000Z', '9301']);
  // The next run, from a later day: the order is one Il Conto has, read again, its last
  // five products asked, and it is sent again with every barcode, the rest as before.
  const next = realm(kept);
  const again = await run(loblaw, { since: '2026-11-15', extension: next.extension, answer: shop(orders, products) });
  assert.equal(again.result.outcome, 'complete');
  assert.equal(productsAsked(again).length, 5);
  const resent = again.outputs.receipts.find((r) => r.id === 'loblaw_9301');
  const before = report.outputs.receipts.find((r) => r.id === 'loblaw_9301');
  assert.ok(resent.lines.every((l) => l.gtin !== null));
  const bare = (r) => ({ ...r, lines: r.lines.map((l) => ({ ...l, gtin: null, product: { ...l.product, gtins: [] } })) });
  assert.deepEqual(bare(resent), bare(before));
  assert.ok(again.logs.includes('Loblaw: 1 receipts Il Conto already has sent again, their lines with the barcodes found since'));
  assert.equal(next.seen.kept[0].owed, null);
  // And the one after: nothing owed, nothing read again, nothing asked.
  const last = await run(loblaw, { since: '2026-11-15', extension: realm(after(next.seen)).extension, answer: shop(orders, products) });
  assert.deepEqual([ofOrders(last.requests).length, productsAsked(last), last.outputs], [1, [], {}]);
});

test('barcodes: on 401, 403, 429, a page in place of data, or three failures in a row, the lookups stop and the import goes on', async () => {
  const orders = [
    { id: '9401', placed: '2026-11-10T15:00:00.000Z', articles: ['20400001', '20400002', '20400003', '20400004'] },
    { id: '9402', placed: '2026-10-10T15:00:00.000Z', articles: ['20400005'] },
  ];
  const html = { status: 200, mediaType: 'text/html', body: new TextEncoder().encode('<html><title>Checking your browser</title></html>') };
  const cases = [
    [json({}, 401), 'HTTP 401'], [json({}, 403), 'HTTP 403'], [json({}, 429), 'HTTP 429'], [html, 'a page in place of data, a bot check maybe'],
  ];
  for (const [answer, why] of cases) {
    const { seen, extension } = realm();
    const report = await run(loblaw, { since: '2026-11-01', extension, answer: shop(orders, { '20400001_EA': barcode('00055000123457'), '20400002_EA': answer }) });
    assert.equal(report.result.outcome, 'complete', why);
    assert.deepEqual(report.outputs.receipts.map((r) => r.id), ['loblaw_9401']);
    assert.deepEqual(productsAsked(report).map((u) => new URL(u).pathname.split('/').pop()), ['20400001_EA', '20400002_EA'], why);
    assert.equal(linesOf(report, '9401')[0][1], '00055000123457');
    assert.ok(report.logs.includes(`Loblaw: the product API stopped answering (${why}): no more barcodes asked for this run, the receipts sent as they are`), why);
    assert.ok(report.logs.includes("Loblaw: 3 products on the receipts read this run still lack a barcode"));
    // The receipt Il Conto already has waits for the next run, which starts at this one.
    assert.ok(report.logs.includes('Loblaw: 1 receipts Il Conto already has still to read again for their barcodes, next run'));
    assert.equal(report.requests.some((r) => r.url === `${BASE}/9402`), false);
    assert.deepEqual(seen.kept[0].owed, ['2026-11-10T15:00:00.000Z', '9401']);
  }
  // Failures in a row (500, 502, 503) stop it; one between answers doesn't.
  const failing = { '20400001_EA': json({}, 500), '20400002_EA': barcode('00055000123457'), '20400003_EA': json({}, 500), '20400004_EA': json({}, 502), '20400005_EA': json({}, 503) };
  const flaky = await run(loblaw, { since: null, answer: shop([{ ...orders[0], articles: [...orders[0].articles, '20400005'] }], failing) });
  assert.equal(flaky.result.outcome, 'complete');
  assert.equal(productsAsked(flaky).length, 5);
  assert.ok(flaky.logs.includes('Loblaw: the product API stopped answering (3 failures in a row, the last HTTP 503): no more barcodes asked for this run, the receipts sent as they are'));
  assert.ok(flaky.logs.includes("Loblaw: 4 products on the receipts read this run still lack a barcode"));
});

test('barcodes: receipts Il Conto already has are read again, newest first, and sent again when a line took a barcode; at most 100 a run', async () => {
  const known = Array.from({ length: 103 }, (_, i) => ({ id: String(9600 + i), placed: day(i + 1), articles: ['20500001'] }));
  const orders = [
    { id: '9501', placed: '2026-11-10T15:00:00.000Z', articles: ['20500001'] },
    // Placed at the same time: by id. One with nothing found isn't sent again;
    // one that doesn't read, or was all cancelled, neither.
    { id: '9503', placed: day(0), articles: ['20500002'] },
    { id: '9502', placed: day(0), articles: ['20500001'] },
    { id: '9504', placed: day(0), details: json({}) },
    { id: '9505', placed: day(0), details: json({ orderDetails: { bannerName: 'loblaws', booking, entries: [{ ...good('20500001'), quantity: 0, totalPrice: 0 }], subTotal: 0, totalPriceWithTax: 0 } }) },
    ...known,
  ];
  const { seen, extension } = realm();
  const report = await run(loblaw, { since: '2026-11-01', extension, answer: shop(orders, { '20500001_EA': barcode('00055000123457') }) });
  assert.equal(report.result.outcome, 'complete');
  const ids = report.outputs.receipts.map((r) => r.id.slice(7));
  // 100 read again: 9503, 9502, 9504, 9505 and 96 of the others, newest first.
  assert.equal(ofOrders(report.requests).filter((r) => r.url.startsWith(`${BASE}/`) && r.url !== `${BASE}/9501`).length, 100);
  assert.deepEqual(ids.slice(-2), ['9502', '9501']);
  assert.equal(ids.length, 98);
  assert.ok(!ids.includes('9503') && !ids.includes('9504') && !ids.includes('9505'));
  assert.ok(report.outputs.receipts.every((r) => r.lines.every((l) => l.gtin === '00055000123457')));
  assert.ok(report.logs.includes('Loblaw: 97 receipts Il Conto already has sent again, their lines with the barcodes found since'));
  assert.ok(report.logs.includes('Loblaw: 7 receipts Il Conto already has still to read again for their barcodes, next run'));
  // Their lines counted only once in the run's log: this run's receipt has no odd line.
  assert.equal(report.logs.some((l) => /cancelled/.test(l)), false);
  assert.deepEqual(seen.kept[0].owed, [known[96].placed, known[96].id]);
  // One Il Conto has that doesn't read again: left for the next run, from it.
  const next = realm(after(seen));
  const failed = await run(loblaw, { since: '2026-11-01', extension: next.extension, answer: (r) => (r.url === `${BASE}/${known[98].id}` ? json({}, 500) : shop(orders, { '20500001_EA': barcode('00055000123457') })(r)) });
  // Oldest first: the two read again before it, then this run's.
  assert.deepEqual(failed.outputs.receipts.map((r) => r.id.slice(7)), [known[97].id, known[96].id, '9501']);
  assert.ok(failed.logs.includes("Loblaw: a receipt Il Conto already has couldn't be read again for its barcodes (HTTP 500): left for the next run"));
  assert.ok(failed.logs.includes('Loblaw: 5 receipts Il Conto already has still to read again for their barcodes, next run'));
  assert.deepEqual(next.seen.kept[0].owed, [known[98].placed, known[98].id]);
  // No product asked again: 20500002 is remembered as gone.
  assert.deepEqual(productsAsked(failed), []);
});

test('barcodes: a store without its number is never asked; what was kept that doesn\'t read is dropped; what is kept stays under the extension\'s 16 KiB', async () => {
  const orders = [{ id: '9701', placed: '2026-11-10T15:00:00.000Z', articles: ['20700001', 'ABC', '0123'], booking: { pickupLocation: { name: 'Somewhere' } } }];
  const report = await run(loblaw, { since: null, answer: shop(orders) });
  assert.deepEqual(productsAsked(report), []);
  assert.ok(report.logs.includes("Loblaw: 1 products on the receipts read this run still lack a barcode"));
  // Kept or cached by another version, or not read: as if nothing was.
  for (const kept of [null, 'text', { v: 2, owed: null, found: '5yc1s/4011', gone: '' }]) {
    const { seen, extension } = realm({ kept, cached: kept });
    const report = await run(loblaw, { since: '2026-11-15', extension, answer: shop([
      { id: '9702', placed: '2026-11-10T15:00:00.000Z', articles: ['20700002'] },
      { id: '9705', placed: '2026-11-09T15:00:00.000Z', articles: ['20700003'] },
    ]) });
    assert.equal(seen.cached[0].gone.split(' ').length, 2, JSON.stringify(kept));
    // Nothing owed known: every older order is read again.
    assert.ok(report.requests.some((r) => r.url === `${BASE}/9705`), JSON.stringify(kept));
  }
  // Entries that don't read are dropped, the rest kept; an owed order that isn't one is none.
  const odd = { v: 1, found: 'x zz:!! 5yc1s:1 5yc1s/4011 abc/40', gone: 'q 5yc1t:zzzzzzz' };
  const { seen, extension } = realm({ kept: { v: 1, owed: ['2026-11-10', 5] }, cached: odd });
  await run(loblaw, { since: null, extension, answer: shop([{ id: '9703', placed: '2026-11-10T15:00:00.000Z', articles: [] }]) });
  assert.deepEqual(after(seen), { kept: { v: 1, owed: null }, cached: { v: 1, found: '5yc1s/4011', gone: '' } });
  // Past 15,000 characters: the products gone longest ago first, then those seen longest ago.
  const big = Array.from({ length: 1200 }, (_, i) => `${(30000000 + i).toString(36)}:${(5500012345 + i).toString(36)}`);
  const today = Math.floor(Date.parse('2026-11-20T12:00:00Z') / 86_400_000);
  const gone = Array.from({ length: 50 }, (_, i) => `${(40000000 + i).toString(36)}:${(today - i).toString(36)}`);
  const full = realm({ kept: { v: 1, owed: null }, cached: { v: 1, found: big.join(' '), gone: gone.join(' ') } });
  await run(loblaw, { since: null, extension: full.extension, answer: shop([{ id: '9704', placed: '2026-11-10T15:00:00.000Z', articles: [String(30000000 + 1199)] }]) });
  const [kept] = full.seen.cached;
  assert.ok(JSON.stringify(kept).length <= 15000);
  assert.equal(kept.gone, '');
  const found = kept.found.split(' ');
  // The product this run saw first, then the others as they were, the last dropped.
  assert.equal(found[0], big[1199]);
  assert.deepEqual(found.slice(1, 4), big.slice(0, 3));
  assert.ok(found.length > 800 && found.length < 1200);
});

test('barcodes: a send Il Conto refused keeps PC Express\' answers but not where the walk got to; the next run asks nothing it knows and sends the same receipts again (1.0.13)', async () => {
  const orders = [
    { id: '9801', placed: '2026-11-18T15:00:00.000Z', articles: ['20800001', '20800002'] },
    { id: '9802', placed: '2026-11-01T15:00:00.000Z', articles: ['20800001', '20800003'] },
  ];
  const products = { '20800001_EA': barcode('00055000123457'), '20800003_KG': barcode('00000000040113') };
  // What the last export Il Conto took kept: 9802 still owed its barcodes.
  const kept = { v: 1, owed: ['2026-11-01T15:00:00.000Z', '9802'] };
  const first = realm({ kept });
  const report = await run(loblaw, { since: '2026-11-15', extension: first.extension, answer: shop(orders, products) });
  assert.deepEqual(report.outputs.receipts.map((r) => r.id), ['loblaw_9802', 'loblaw_9801']);
  assert.equal(productsAsked(report).length, 5);
  // The answers, found and 404, are cached; what the walk reached is only kept (by the extension, once Il Conto took the run).
  assert.deepEqual([first.seen.cached[0].found.split(' ').length, first.seen.cached[0].gone.split(' ').length], [2, 1]);
  assert.deepEqual(first.seen.kept, [{ v: 1, owed: null }]);
  // Il Conto refused the send (409): the extension caches the answers, and keeps what it kept before.
  const next = realm({ kept, cached: first.seen.cached[0] });
  const again = await run(loblaw, { since: '2026-11-15', extension: next.extension, answer: shop(orders, products) });
  assert.deepEqual(productsAsked(again), []);
  assert.equal(again.logs.some((l) => l.startsWith("Loblaw: asked Loblaw's product API")), false);
  // The same receipts sent again, 9802 read again from where the walk was, with the same barcodes.
  assert.deepEqual(again.outputs.receipts, report.outputs.receipts);
  assert.deepEqual(linesOf(again, '9802'), [['20800001', '00055000123457', null, ['00055000123457']], ['20800003', null, '4011', []]]);
  assert.deepEqual(after(next.seen), after(first.seen));
});
