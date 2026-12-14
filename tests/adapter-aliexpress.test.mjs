// Il Conto extension: the AliExpress adapter (adapters/aliexpress, ADR-1004)
// on its synthetic site, as Il Conto's harness runs adapters: its My Orders
// page boots its app from its declared third parties' scripts, and the
// adapter asks that app's own client (lib.mtop) for the orders, as the page
// does (page_script). The synthetic client sends to acs.aliexpress.com
// through the same network layer as `ctx.fetch`, under the guard.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { adapter, canariesIn, expectedOf, hasCardNumber, run, runtime, scanned } from './helpers/harness-x4.mjs';

const ali = adapter('aliexpress');
const LIST = 'mtop.aliexpress.trade.buyer.order.list';
const DETAIL = 'mtop.aliexpress.trade.buyer.order.detail';
const ACS = 'https://acs.aliexpress.com/h5/';
// The synthetic orders, newest first: three on the first page, two on the second, two on the third.
const [A, B, C, D, E, F, G] = ['8170000000000106', '8170000000000101', '8170000000000102', '8170000000000114', '8170000000000103', '8170000000000104', '8170000000000105'];
// Paid with A in one checkout (another seller): their payment references share 22 digits.
const H = '8170000000000107';
const CHECKOUT = 'aliexpress_checkout_26110300_00000000_000000';
/** The site, with A and H (another seller) one checkout: the first list page as changed/list-1.checkout.json, H's details; then `more`. */
const paired = (more) => (request, browser) => {
  const { api, data } = called(request);
  if (api === LIST && data?.renderType === 'init') return json(page('changed/list-1.checkout.json'));
  if (api === DETAIL && data.tradeOrderId === H) return json(page('changed/detail-8170000000000101.checkout-h.json'));
  return more ? more(request, browser) : undefined;
};
const CHECK = "AliExpress asked to confirm it's you: open My Orders on aliexpress.com, answer it there, then run it again";
const SIGN_IN = 'AliExpress: sign in to aliexpress.com and open My Orders, then run it again';
const NO_CLIENT = "AliExpress's page didn't load its own client (lib.mtop)";
const cents = (v) => Math.round(Number(v) * 100);
const idOf = (order) => `aliexpress_${order.slice(0, 8)}_${order.slice(8)}`;
const byId = (report, order) => report.outputs.receipts.find((r) => r.id === idOf(order));
const page = (file) => JSON.parse(fs.readFileSync(path.join(ali.setup.pages, file), 'utf8'));
const json = (value, status = 200) => ({ status, mediaType: 'application/json', body: new TextEncoder().encode(JSON.stringify(value)) });
const outcome = (report) => [report.result.outcome, report.result.reason];

/** What a request to the client's API asks: its API and its data (the query's, or the form's). */
function called(request) {
  const url = new URL(request.url);
  if (!url.href.startsWith(ACS)) return { api: null, data: null };
  // A request as the site sees it (its body bytes) or as the run logged it (its body's text).
  const body = request.body === undefined || request.body === null || typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body);
  const form = body ? new URLSearchParams(body).get('data') : null;
  return { api: url.searchParams.get('api'), data: JSON.parse(url.searchParams.get('data') ?? form) };
}

/** An answer for the details of `order` changed by `change(answer)`, the rest as the site has it. */
const detail = (order, change) => (request) => {
  const { api, data } = called(request);
  return api === DETAIL && data.tradeOrderId === order ? json(change(page(`detail-${order}.json`))) : undefined;
};
const component = (answer, type) => Object.values(answer.data.data).find((v) => v.type === type).fields;

test('AliExpress gives what its expected.json holds', async () => {
  const report = await run(ali);
  if (process.env.ILCONTO_BLESS === '1') fs.writeFileSync(path.join(ali.dir, 'expected.json'), `${JSON.stringify(expectedOf(report), null, 2)}\n`);
  assert.deepEqual(expectedOf(report), ali.expected);
  assert.equal(report.result.outcome, 'complete');
  // Oldest first; the order placed before `since` ended the list, unasked.
  assert.deepEqual(report.outputs.receipts.map((r) => [r.id, r.kind, r.date, r.time, r.currency]), [
    [idOf(F), 'online', '2025-07-04', '15:15', 'CAD'],
    [idOf(E), 'online', '2025-08-20', '07:30', 'CAD'],
    [idOf(D), 'online', '2026-02-10', '12:00', 'CAD'],
    [idOf(C), 'online', '2026-07-01', '19:40', 'CAD'],
    [idOf(B), 'online', '2026-09-14', '08:05', 'CAD'],
    [idOf(A), 'online', '2026-11-03', '10:22', 'CAD'],
  ]);
});

test("the page boots its app from its declared third parties' scripts; an undeclared one and a lookalike stay blocked", async () => {
  const loads = (report) => report.requests.filter((r) => !r.url.startsWith(ACS)).map((r) => [r.url, r.status, r.blocked ?? null]);
  assert.deepEqual(loads(await run(ali)), [
    ['https://www.aliexpress.com/p/order/index.html', 200, null],
    ['https://assets.aliexpress-media.com/g/ae-fe/sec/lzd_sec.js', 200, null],
    ['https://assets.alicdn.com/g/ae-fe/order-list/app.js', 200, null],
  ]);
  const tagged = await run(ali, { site: ali.site.withChange('index.tagged.html') });
  assert.deepEqual(expectedOf(tagged), ali.expected);
  assert.deepEqual(loads(tagged).slice(3), [
    ['https://tags.undeclared.example/aliexpress/tag.js', 0, 'third_party'],
    ['https://assets.alicdn.com.evil.example/x.js', 0, 'third_party'],
  ]);
});

test("only the page's own client asks, as the page does: the list (its first page, then each next as \"View orders\" sends it), then each order's details, paced", async () => {
  const report = await run(ali);
  const asked = report.requests.filter((r) => r.url.startsWith(ACS));
  // No request of the adapter's own: every one is the page's, through the guard.
  assert.ok(report.requests.every((r) => r.initiator === 'page'));
  assert.deepEqual(asked.map((r) => [r.method, called(r).api, r.status]), [
    ['GET', LIST, 200], ['POST', LIST, 200], ['POST', LIST, 200],
    ...[A, B, C, D, E, F].map(() => ['GET', DETAIL, 200]),
  ]);
  assert.deepEqual(asked.filter((r) => called(r).api === DETAIL).map((r) => called(r).data.tradeOrderId), [A, B, C, D, E, F]);
  const base = { clientPlatform: 'pc', shipToCountry: 'CA', _lang: 'en_US', timeZone: 'GMT+0000' };
  assert.deepEqual(called(asked[0]).data, { statusTab: null, renderType: 'init', ...base });
  assert.deepEqual(called(asked[3]).data, { tradeOrderId: A, ...base });
  // The next page: the last answer's state sent back, its body component at the next page index.
  const first = page('list-1.json').data;
  const next = called(asked[1]).data;
  assert.deepEqual(Object.keys(next), ['params', 'shipToCountry', '_lang']);
  const params = JSON.parse(next.params);
  assert.equal(params.operator, 'pc_om_list_body_1');
  assert.deepEqual(JSON.parse(params.data), {
    pc_om_list_body_1: { ...first.data.pc_om_list_body_1, fields: { ...first.data.pc_om_list_body_1.fields, pageIndex: 2 } },
    pc_om_list_header_action_1: first.data.pc_om_list_header_action_1,
  });
  assert.deepEqual(JSON.parse(params.linkage), { common: first.linkage.common, signature: first.linkage.signature });
  assert.deepEqual(JSON.parse(params.hierarchy), { structure: first.hierarchy.structure });
  assert.deepEqual(JSON.parse(params.endpoint), first.endpoint);
  assert.equal(JSON.parse(JSON.parse(called(asked[2]).data.params).data).pc_om_list_body_1.fields.pageIndex, 3);
  // A pause before each request after the first, as a person reading would leave:
  // a second between pages of the list, a second and a half between orders.
  // Every call also waits at most 20 s for its answer (the site's check holds it open).
  assert.deepEqual(report.browser.pauses.filter((ms) => ms !== 20000), [1000, 1000, ...Array(6).fill(1500)]);
  assert.equal(report.browser.pauses.filter((ms) => ms === 20000).length, 9);
});

test("its one write is the list's next page, a read the manifest declares: the guard takes it, and no other", async () => {
  assert.deepEqual(ali.manifest.writes, [{ method: 'POST', url: `${ACS}${LIST}/1.0/` }]);
  const rules = runtime.writeRules(ali.manifest);
  assert.ok(runtime.findWrite(rules, new URL(`${ACS}${LIST}/1.0/?jsv=2.7.2&api=${LIST}`)));
  assert.equal(runtime.findWrite(rules, new URL(`${ACS}${DETAIL}/1.0/`)), undefined);
  assert.equal(runtime.findWrite(rules, new URL(`${ACS}mtop.aliexpress.trade.buyer.order.cancel/1.0/`)), undefined);
  // The same network layer the page's client sends through blocks any other POST, and every host but the two.
  const { browser } = await run(ali);
  assert.throws(() => browser.send({ method: 'POST', url: `${ACS}mtop.aliexpress.trade.buyer.order.cancel/1.0/`, headers: {}, body: new Uint8Array() }, 'page'), /is blocked/);
  assert.throws(() => browser.send({ method: 'GET', url: 'https://assets.alicdn.com/g/ae-fe/order-list/app.js', headers: {} }, 'page'), /is blocked/);
  assert.deepEqual(browser.requests.slice(-2).map((r) => r.blocked), ['write', 'host']);
});

test("a request the network fails leaves that order out, partial, said in the log", async () => {
  const report = await run(ali, { answer: (request) => {
    if (called(request).api !== DETAIL || called(request).data.tradeOrderId !== A) return undefined;
    throw new TypeError('Failed to fetch');
  } });
  assert.deepEqual(outcome(report), ['partial', '1 of 6 AliExpress orders couldn\'t be read']);
  assert.ok(report.logs.includes('AliExpress: order 1 of 6 couldn\'t be read: left out'));
});

test('the manifest: its pages and their API as hosts, AliExpress\'s own file hosts (its app, its security check, the sign-in page\'s files) and its company\'s domain as third parties, page code', () => {
  assert.equal(ali.manifest.id, 'ilconto.aliexpress');
  assert.equal(ali.manifest.version, '1.1.3');
  assert.deepEqual(ali.manifest.hosts.map((h) => h.host), ['www.aliexpress.com', 'acs.aliexpress.com']);
  // Its own CDNs, off aliexpress.com (the sign-in page draws from o.alicdn.com and
  // ae-pic-a1.aliexpress-media.com, among others): every host of theirs, never a lookalike.
  const files = ['scripts', 'styles', 'fonts', 'reads'];
  // And Alibaba International Digital Commerce's domain, which the sign-in page reaches
  // (Il Conto's browser refused it, 2026-12-14): scripts only during a run.
  assert.deepEqual(ali.manifest.third_parties.map((p) => [p.domain, p.may]), [['*.alicdn.com', files], ['*.aliexpress-media.com', files], ['*.aidcgroup.net', undefined]]);
  const parties = ali.manifest.third_parties.map((p) => p.domain);
  for (const host of ['assets.alicdn.com', 'o.alicdn.com', 'g.alicdn.com', 'assets.aliexpress-media.com', 'ae-pic-a1.aliexpress-media.com', 'ipp.aidcgroup.net']) assert.ok(runtime.hostAllowed(parties, host), host);
  for (const host of ['alicdn.com', 'assets.alicdn.com.evil.example', 'evil-alicdn.com', 'aidcgroup.net', 'evil-aidcgroup.net']) assert.equal(runtime.hostAllowed(parties, host), false, host);
  assert.deepEqual(ali.manifest.capabilities, { page_script: true });
  assert.deepEqual(ali.manifest.outputs, ['receipts']);
});

test('its receipts make a valid ilconto.receipts file, each adding up', async () => {
  const { outputs } = await run(ali);
  const file = runtime.receiptsFile('aliexpress.com', outputs.receipts, '2026-11-20T12:00:00Z');
  assert.equal(file.receipts.length, 6);
  for (const r of outputs.receipts) {
    assert.equal(r.lines.reduce((s, l) => s + cents(l.amount), 0), cents(r.subtotal), r.id);
    assert.equal(cents(r.subtotal) + r.taxes.reduce((s, t) => s + cents(t.amount), 0), cents(r.total), r.id);
    assert.equal(r.merchant, 'AliExpress');
    assert.equal(r.store_address, null);
  }
});

test('items keep their product, options and quantity; the order\'s shipping, discounts and coupons are lines, its taxes taxes; a card by its last four', async () => {
  const report = await run(ali);
  const a = byId(report, A);
  assert.deepEqual(a.lines.map((l) => [l.kind, l.item_code, l.description, l.quantity, l.unit_price, l.amount]), [
    ['item', '10050000_00000001', 'Synthetic USB-C Hub, 4 Ports (Color: Grey)', '1', '12.34', '12.34'],
    ['item', '10050000_00000002', 'Example Braided Cable (Length: 1 m)', '2', '3.99', '7.98'],
    ['fee', null, 'Shipping', null, null, '2.50'],
    ['discount', null, 'Store discount', null, null, '-1.00'],
  ]);
  assert.deepEqual(a.lines[0].product, {
    name: 'Synthetic USB-C Hub, 4 Ports', brand: null, size: 'Color: Grey', gtins: [],
    image_url: 'https://ae-pic-a1.aliexpress-media.com/kf/SYNTHETIC0001.jpg', url: 'https://www.aliexpress.com/item/1005000000000001.html', weighted: false,
  });
  assert.deepEqual([a.store_name, a.subtotal, a.taxes.map((t) => [t.label, t.amount]), a.total, a.amount_charged], ['Synthetic Gadget Store', '21.82', [['HST', '2.85']], '24.67', '24.67']);
  assert.deepEqual(a.tenders, [{ method: 'card', card_brand: 'VISA', card_last4: '4444', amount: '24.67' }]);
  // Its order number passes the card check digit: its link is left out; another's is kept.
  assert.equal(a.url, null);
  assert.equal(byId(report, B).url, `https://www.aliexpress.com/p/order/detail.html?orderId=${B}`);
  // A coupon printed as a positive amount is a discount; free shipping is no line; PayPal an "other" tender by its name,
  // charged the day after B was placed: its day.
  const b = byId(report, B);
  assert.deepEqual(b.lines.map((l) => [l.kind, l.description, l.quantity, l.unit_price, l.amount]), [['item', 'Example Silicone Spatula', '3', '4.00', '12.00'], ['discount', 'Coupon', null, null, '-1.50']]);
  assert.deepEqual([b.total, b.tenders], ['11.87', [{ method: 'other', card_brand: 'PAYPAL', card_last4: null, amount: '11.87', paid_on: '2026-09-15' }]]);
  // E, in CAD, charged in USD: its card's tender says what the card was charged.
  assert.deepEqual(byId(report, E).tenders, [{ method: 'card', card_brand: 'VISA', card_last4: '4444', amount: '16.95', charged: { amount: '12.31', currency: 'USD' } }]);
  assert.deepEqual(byId(report, C).tenders, [{ method: 'card', card_brand: 'MASTERCARD', card_last4: '1234', amount: '11.30' }]);
});

test("items that don't make the order's own subtotal share it; a total off by more than 2 cents is kept; an unpriced item and an old order's missing total are said in the log", async () => {
  const report = await run(ali);
  // C$5.55 and C$4.44 against a subtotal of C$10.00: by largest remainder, without unit prices.
  assert.deepEqual(byId(report, C).lines.map((l) => [l.amount, l.unit_price]), [['5.56', null], ['4.44', null]]);
  assert.deepEqual([byId(report, D).total, byId(report, D).amount_charged], ['6.78', '6.83']);
  assert.deepEqual(byId(report, E).lines.map((l) => l.description), ['Example Desk Lamp']);
  // An old order: its items at the prices shown, its currency from them, nothing charged.
  const f = byId(report, F);
  assert.deepEqual([f.currency, f.total, f.amount_charged, f.tenders, f.taxes], ['CAD', '3.21', null, [], []]);
  assert.deepEqual(report.logs, [
    "AliExpress: 1 orders' items, at the prices shown, don't make the order's own subtotal: their lines share it, without a unit price",
    "AliExpress: 1 orders' total is more than 2 cents from what their lines and taxes make: kept as AliExpress prints it, for Il Conto to flag",
    'AliExpress: 1 items had no name or price: left out of their receipt',
    'AliExpress: 1 old orders show no total any more: their receipts hold their items at the prices shown, without what was charged',
    'AliExpress: 1 orders were charged in another currency than theirs: each receipt is in its own, its tender with what it was charged',
  ]);
});

test('a wallet is an "other" tender by its name; a method it doesn\'t know, none; the day paid, on the tender when it isn\'t the day placed', async () => {
  const paidWith = (method, payTime) => detail(C, (a) => {
    Object.assign(component(a, 'detail_simple_order_info_component'), { paymentMethod: method, payTime });
    return a;
  });
  // Paid the day it was placed: no day on the tender.
  for (const [method, brand] of [['Apple Pay', 'APPLE PAY'], ['Google Pay', 'GOOGLE PAY'], ['Klarna', 'KLARNA'], ['Afterpay', 'AFTERPAY']]) {
    const report = await run(ali, { answer: paidWith(method, 'Jul 1, 2026') });
    assert.deepEqual(byId(report, C).tenders, [{ method: 'other', card_brand: brand, card_last4: null, amount: '11.30' }]);
  }
  // Paid days later, by card: its day.
  const later = await run(ali, { answer: paidWith('Mastercard ending in 1234', 'Jul 3, 2026') });
  assert.deepEqual(byId(later, C).tenders, [{ method: 'card', card_brand: 'MASTERCARD', card_last4: '1234', amount: '11.30', paid_on: '2026-07-03' }]);
  // No tender to say it, or more than a year apart (the format's bound): counted, the day placed kept.
  const LATER = "AliExpress: 1 orders were paid on another day than they were placed, without a tender to say it (a method it doesn't name, or a year apart): each receipt keeps the day it was placed";
  const unknown = await run(ali, { answer: paidWith('Bank transfer', 'Jul 3, 2026') });
  assert.deepEqual(byId(unknown, C).tenders, []);
  assert.ok(unknown.logs.includes(LATER), unknown.logs.join('\n'));
  const year = await run(ali, { answer: paidWith('PayPal', 'Jul 3, 2027') });
  assert.deepEqual(byId(year, C).tenders, [{ method: 'other', card_brand: 'PAYPAL', card_last4: null, amount: '11.30' }]);
  assert.ok(year.logs.includes(LATER));
  // The log counts, never says the day.
  assert.equal(JSON.stringify([unknown.logs, unknown.progress]).includes('Jul 3'), false);
  // A day paid that doesn't read is no day: nothing counted.
  const unread = await run(ali, { answer: paidWith('PayPal', 'soon') });
  assert.equal(unread.logs.some((l) => l.includes('another day')), false);
  assert.deepEqual(byId(unread, C).tenders, [{ method: 'other', card_brand: 'PAYPAL', card_last4: null, amount: '11.30' }]);
});

test('a charge in another currency than the order\'s is on its tender: from the price block\'s field or its details\' row; one it can\'t read, said', async () => {
  const UNCONVERTED = "AliExpress: 1 orders were charged in another currency the receipt can't hold (without a tender, or in an amount or currency it couldn't read): left out";
  const priced = (change, method) => detail(C, (a) => {
    change(component(a, 'detail_order_price_block'));
    if (method !== undefined) component(a, 'detail_simple_order_info_component').paymentMethod = method;
    return a;
  });
  const tenderOf = (report) => byId(report, C).tenders[0];
  // A field shaped as the total, its currency by its code or by its sign.
  const field = await run(ali, { answer: priced((p) => { p.payPrice = { value: 'US $8.25', currencyCode: 'USD' }; }) });
  assert.deepEqual(tenderOf(field), { method: 'card', card_brand: 'MASTERCARD', card_last4: '1234', amount: '11.30', charged: { amount: '8.25', currency: 'USD' } });
  assert.deepEqual(tenderOf(await run(ali, { answer: priced((p) => { p.actualPayPrice = { value: '€7.60' }; }) })).charged, { amount: '7.60', currency: 'EUR' });
  // A row of the details titled as a payment, never a fee of its own.
  const row = await run(ali, { answer: priced((p) => p.priceDetails.push({ title: 'Amount paid', value: 'US $8.25' })) });
  assert.deepEqual([tenderOf(row).charged, byId(row, C).lines.length], [{ amount: '8.25', currency: 'USD' }, 2]);
  // In a currency without cents.
  assert.deepEqual(tenderOf(await run(ali, { answer: priced((p) => { p.paidPrice = { value: '1,250', currencyCode: 'JPY' }; }) })).charged, { amount: '1250', currency: 'JPY' });
  // In the order's own currency, nothing was converted: no charge, nothing said; nor is a paid row there a line.
  const own = await run(ali, { answer: priced((p) => p.priceDetails.push({ title: 'Paid', value: 'C$11.30' })) });
  assert.deepEqual([tenderOf(own), byId(own, C).lines.length, own.logs.includes(UNCONVERTED)], [{ method: 'card', card_brand: 'MASTERCARD', card_last4: '1234', amount: '11.30' }, 2, false]);
  // What it can't read: no currency known, cents a currency doesn't have, three decimals, nothing; or no tender to carry it.
  for (const [paid, method] of [[{ value: '8.25' }], [{ value: '1,250.50', currencyCode: 'JPY' }], [{ value: '3.125', currencyCode: 'KWD' }], [{ value: 'US $0.00', currencyCode: 'USD' }], [{ value: 'US $8.25', currencyCode: 'USD' }, 'Bank transfer']]) {
    const report = await run(ali, { answer: priced((p) => { p.paidPrice = paid; }, method) });
    assert.equal(tenderOf(report)?.charged, undefined, JSON.stringify(paid));
    assert.ok(report.logs.includes(UNCONVERTED), JSON.stringify(paid));
  }
});

test('no number reads as a card: order and product ids in groups of eight, a link that would read as one left out, a title\'s card-like digits parted', async () => {
  const report = await run(ali);
  // Two order numbers and a product id pass the card check digit, as real ones do about once in ten;
  // the adapter's own check, stricter, also takes a product id holding 13 digits or more that do.
  assert.deepEqual([A, D, '1005000000000003', '1005000000000005'].map(hasCardNumber), [true, true, true, false]);
  assert.equal(scanned(report.outputs).some(hasCardNumber), false);
  assert.deepEqual([byId(report, B).lines[0].product.url, byId(report, C).lines[1].product.url], [null, null]);
  const d = byId(report, D).lines[0];
  assert.equal(hasCardNumber('Synthetic Screen Protector for 4000 1234 5678 9017 (Model: 4000555566667775)'), true);
  assert.deepEqual([d.description, d.product.name, d.product.size], [
    'Synthetic Screen Protector for 4000, 1234, 5678, 9017 (Model: 40005555_66667775)',
    'Synthetic Screen Protector for 4000, 1234, 5678, 9017',
    'Model: 40005555_66667775',
  ]);
  runtime.receiptsFile('aliexpress.com', report.outputs.receipts, '2026-11-20T12:00:00Z');
});

test('no holder, address, phone or card in any output; nothing of the answers in logs or progress', async () => {
  const report = await run(ali);
  const out = JSON.stringify(report.outputs);
  assert.deepEqual(canariesIn(ali.canaries, out, ['holder', 'addresses', 'account_numbers', 'secrets']), []);
  // The answers do hold them: the check is real.
  const pages = ali.site.files().map((f) => fs.readFileSync(path.join(ali.site.dir, f), 'utf8')).join('\n');
  assert.equal(canariesIn(ali.canaries, pages, ['holder', 'addresses', 'account_numbers', 'secrets']).length, 9);
  assert.deepEqual(canariesIn(ali.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees', 'amounts', 'secrets']), []);
  assert.deepEqual(report.progress.at(-1), { message: 'AliExpress: orders', done: 6, total: 6 });
});

test("AliExpress's security check stops the run at once, asking the person to answer it on the site; nothing is sent past it", async () => {
  const report = await run(ali, { site: ali.site.withChange('list-1.check.json') });
  assert.deepEqual(outcome(report), ['failed', CHECK]);
  assert.equal(report.requests.filter((r) => r.url.startsWith(ACS)).length, 1);
  assert.equal(report.outputs.receipts, undefined);
});

test('the security check partway through the orders stops the run there, keeping the receipts read before it', async () => {
  const report = await run(ali, { site: ali.site.withChange(`detail-${C}.check.json`) });
  assert.deepEqual(outcome(report), ['failed', CHECK]);
  assert.deepEqual(report.outputs.receipts.map((r) => r.id), [idOf(B), idOf(A)]);
  assert.equal(report.requests.filter((r) => called(r).api === DETAIL).length, 3);
});

test('signed out: an expired session, at once or partway, ends the run signed out', async () => {
  const report = await run(ali, { site: ali.site.withChange('list-1.signed-out.json') });
  assert.deepEqual(outcome(report), ['signed_out', SIGN_IN]);
  const partway = await run(ali, { answer: detail(B, (a) => ({ ...a, ret: ['FAIL_SYS_TOKEN_EXOIRED::synthetic: token expired'] })) });
  assert.deepEqual(outcome(partway), ['signed_out', SIGN_IN]);
  assert.deepEqual(partway.outputs.receipts.map((r) => r.id), [idOf(A)]);
});

test("its page's own client defined after the page loaded: the run waits for it, then reads every order", async () => {
  const report = await run(ali, { site: ali.site.withChange('app.after-load.js') });
  assert.deepEqual(expectedOf(report), ali.expected);
  // Looked for every tenth of a second until it came; then the run went on as ever.
  assert.ok(report.browser.pauses.includes(100));
  assert.deepEqual(report.browser.pauses.filter((ms) => ms !== 20000 && ms !== 100 && ms !== 1000), Array(6).fill(1500));
  assert.deepEqual(report.logs.filter((l) => /own client/.test(l)), ["AliExpress: the page's own client came 0.1 s after the run began"]);
});

test("a page whose client never came (its app didn't boot) ends the run failed, saying so, after waiting as long as a page load; nothing is asked", async () => {
  const report = await run(ali, { site: ali.site.withChange('index.no-app.html') });
  assert.deepEqual(outcome(report), ['failed', NO_CLIENT]);
  assert.notEqual(report.result.outcome, 'signed_out');
  assert.deepEqual(report.requests.map((r) => r.url), ['https://www.aliexpress.com/p/order/index.html']);
  // Looked for 30 s, a tenth of a second at a time.
  assert.deepEqual(report.browser.pauses, Array(300).fill(100));
  assert.deepEqual(report.logs, ['AliExpress: after 30 s the page (null) has no lib']);
  // What of the client the page has, said in the log: lib without lib.mtop, or lib.mtop without its request.
  for (const [lib, said] of [['{}', 'lib without lib.mtop'], ['{ mtop: {} }', 'lib.mtop without its request']]) {
    const partial = await run(ali, { answer: (request) => (request.url.endsWith('/app.js') ? { status: 200, mediaType: 'text/javascript', body: new TextEncoder().encode(`window.lib = ${lib};`) } : undefined) });
    assert.deepEqual(outcome(partial), ['failed', NO_CLIENT]);
    assert.deepEqual(partial.logs, [`AliExpress: after 30 s the page (null) has ${said}`]);
  }
});

test("a run on a page that isn't My Orders, without the client, ends the site changed", async () => {
  const report = await run(ali, { page: { url: 'https://www.aliexpress.com/item/1005000000000000.html' } });
  assert.deepEqual(outcome(report), ['site_changed', `${NO_CLIENT}: the run's page isn't My Orders`]);
});

test("the client gone partway (the page loaded again) ends the run failed, never signed out", async () => {
  const report = await run(ali, { answer: (request, browser) => {
    if (called(request).api === LIST && called(request).data?.renderType === 'init') browser.window.lib = undefined;
    return undefined;
  } });
  assert.equal(called(report.requests.find((r) => r.url.startsWith(ACS))).api, LIST);
  assert.deepEqual(outcome(report), ['failed', NO_CLIENT]);
});

test("a list page the API no longer answers as it did ends the run, the site changed", async () => {
  const report = await run(ali, { site: ali.site.withChange('list-2.changed.json') });
  assert.deepEqual(outcome(report), ['site_changed', "AliExpress's orders changed or failed: its answer wasn't one it gives"]);
  assert.equal(report.outputs.receipts, undefined);
});

test('without a last import it reads every page to the end, the oldest order in its own currency', async () => {
  const report = await run(ali, { since: null });
  assert.equal(report.result.outcome, 'complete');
  assert.equal(report.requests.filter((r) => called(r).api === DETAIL).length, 7);
  const g = byId(report, G);
  assert.deepEqual([g.date, g.currency, g.total, g.amount_charged], ['2019-03-02', 'USD', '2.50', null]);
  assert.ok(report.logs.includes('AliExpress: 2 old orders show no total any more: their receipts hold their items at the prices shown, without what was charged'));
});

test('an order it can\'t read is left out, partial: no date, no items, no currency', async () => {
  const dateless = (a) => {
    component(a, 'detail_simple_order_info_component').orderCreatTime = 'some day';
    return a;
  };
  // Its list entry has no date either: listed all the same, then left out.
  const list = (request) => {
    if (request.method !== 'GET' || called(request).api !== LIST) return undefined;
    const answer = page('list-1.json');
    delete answer.data.data[`pc_om_list_order_${A}`].fields.orderDateText;
    return json(answer);
  };
  const noDate = await run(ali, { answer: (request) => list(request) || detail(A, dateless)(request) });
  assert.deepEqual(outcome(noDate), ['partial', '1 of 6 AliExpress orders couldn\'t be read']);
  assert.equal(byId(noDate, A), undefined);
  const noItems = await run(ali, { answer: detail(B, (a) => {
    component(a, 'detail_product_block').productVOList = [{ itemTitle: ' ', itemPriceText: 'C$1.00' }];
    return a;
  }) });
  assert.equal(noItems.result.outcome, 'partial');
  assert.ok(noItems.logs.includes('AliExpress: 2 items had no name or price: left out of their receipt'));
  const noCurrency = await run(ali, { answer: detail(C, (a) => {
    const prices = component(a, 'detail_order_price_block');
    prices.totalPrice = { value: '11.30' };
    for (const p of component(a, 'detail_product_block').productVOList) p.itemPriceText = p.itemPriceText.replace('C$', '');
    return a;
  }) });
  assert.equal(noCurrency.result.outcome, 'partial');
  assert.ok(noCurrency.logs.includes('AliExpress: 1 orders say no currency: left out'));
});

test('every price, label, payment and shape AliExpress gives', async () => {
  const report = await run(ali, { answer: detail(A, (a) => {
    const products = component(a, 'detail_product_block');
    products.productVOList = [
      // A price only in its formatted info, a quantity it doesn't say, an image without its scheme (left out).
      { productId: 'not-a-number', itemTitle: 'Synthetic Hub', formatPriceInfo: 'US $1,234.5|tail', quantity: 0, skuAttrs: [{ text: ' ' }, { text: 'Size:  L' }], itemImgUrl: '//ae-pic-a1.aliexpress-media.com/kf/S.jpg' },
      { itemTitle: `${'Synthetic title '.repeat(40)}`, itemPriceText: 'US $2', quantity: '2' },
    ];
    delete products.sellerVO;
    const prices = component(a, 'detail_order_price_block');
    prices.totalPrice = { value: 'US $1,244.52', currencyCode: 'USD' };
    prices.priceDetails = [
      { title: 'Items subtotal', value: 'US $1,238.50' }, { title: 'Nothing', value: 'US $0.00' }, { title: 'No amount', value: 'n/a' },
      { title: 'Store credit', value: 'US $1.00' }, { title: 'Handling fee', value: '−US $0.50' }, { title: 'GST', value: 'US $3.00' }, { title: 'PST', value: 'US $3.52' }, { value: 'US $1.00' },
    ];
    component(a, 'detail_simple_order_info_component').paymentMethod = 'American Express ending in 0005';
    component(a, 'detail_simple_order_info_component').orderCreatTime = 'September 9 2026';
    return a;
  }) });
  const a = byId(report, A);
  assert.deepEqual([a.date, a.time, a.currency, a.store_name], ['2026-09-09', null, 'USD', 'Synthetic Gadget Store']);
  assert.deepEqual(a.lines.map((l) => [l.kind, l.item_code, l.quantity, l.unit_price, l.amount]), [
    ['item', null, '1', '1234.50', '1234.50'], ['item', null, '2', '2.00', '4.00'],
    ['discount', null, null, null, '-1.00'], ['discount', null, null, null, '-0.50'], ['fee', null, null, null, '1.00'],
  ]);
  assert.deepEqual(a.lines.slice(2).map((l) => l.description), ['Store credit', 'Handling fee', 'Charge']);
  assert.deepEqual([a.lines[0].description, a.lines[0].product.size, a.lines[0].product.url, a.lines[0].product.image_url], ['Synthetic Hub (Size: L)', 'Size: L', null, null]);
  assert.deepEqual([[...a.lines[1].description].length, a.lines[1].description.endsWith('…')], [500, true]);
  assert.deepEqual(a.taxes.map((t) => [t.label, t.amount]), [['GST', '3.00'], ['PST', '3.52']]);
  // Placed September 9 here, paid November 3 as the site says: its day.
  assert.deepEqual(a.tenders, [{ method: 'card', card_brand: 'AMERICANEXPRESS', card_last4: '0005', amount: '1244.52', paid_on: '2026-11-03' }]);
  runtime.receiptsFile('aliexpress.com', report.outputs.receipts, '2026-11-20T12:00:00Z');
  // A detail without its product block: the list's own lines, its own total and currency.
  const listed = await run(ali, { answer: detail(B, (a) => {
    delete a.data.data.detail_product_block_1;
    delete a.data.data.detail_order_price_block_1;
    return a;
  }) });
  const b = byId(listed, B);
  assert.deepEqual([b.store_name, b.lines.map((l) => [l.description, l.amount]), b.total, b.amount_charged], ['Example Kitchen Shop', [['Example Silicone Spatula', '12.00']], '12.00', '11.87']);
  // Items at nothing take no share of a subtotal.
  const free = await run(ali, { answer: detail(C, (a) => {
    for (const p of component(a, 'detail_product_block').productVOList) p.itemPriceText = 'C$0.00';
    return a;
  }) });
  assert.deepEqual(byId(free, C).lines.map((l) => l.amount), ['0.00', '0.00']);
  // Details that say nothing: the receipt is the list's entry, its lines and total.
  const empty = await run(ali, { answer: detail(C, (a) => ({ ret: a.ret })) });
  assert.deepEqual([byId(empty, C).lines.map((l) => l.amount), byId(empty, C).amount_charged, byId(empty, C).time], [['5.55', '4.44'], '11.30', null]);
});

test("a list with no next page, or one the page can't ask for, ends there; an order listed twice is read once", async () => {
  const twice = (request) => {
    const { api } = called(request);
    if (request.method !== 'POST' || api !== LIST) return undefined;
    const answer = page('list-2.json');
    answer.data.data[`pc_om_list_order_${A}`] = page('list-1.json').data.data[`pc_om_list_order_${A}`];
    delete answer.data.linkage;
    return json(answer);
  };
  const report = await run(ali, { answer: twice });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(report.requests.filter((r) => called(r).api === LIST).map((r) => r.method), ['GET', 'POST']);
  assert.deepEqual(report.requests.filter((r) => called(r).api === DETAIL).map((r) => called(r).data.tradeOrderId), [A, B, C, D, E]);
  // A first page without the header component, or without its page index: still asked as the page asks.
  const bare = await run(ali, { answer: (request) => {
    if (request.method !== 'GET' || called(request).api !== LIST) return undefined;
    const answer = page('list-1.json');
    delete answer.data.data.pc_om_list_header_action_1;
    delete answer.data.data.pc_om_list_body_1.fields.pageIndex;
    return json(answer);
  } });
  const post = bare.requests.find((r) => r.method === 'POST');
  assert.deepEqual(Object.keys(JSON.parse(JSON.parse(called(post).data.params).data)), ['pc_om_list_body_1']);
  assert.equal(JSON.parse(JSON.parse(called(post).data.params).data).pc_om_list_body_1.fields.pageIndex, 2);
});

test('a checkout split by seller is one receipt: every seller\'s items, their charges and taxes, a cent an order of rounding', async () => {
  const report = await run(ali, { answer: paired() });
  const r = report.outputs.receipts.find((x) => x.id === CHECKOUT);
  assert.deepEqual(r.lines.map((l) => [l.line_no, l.kind, l.department ?? null, l.amount]), [
    [1, 'item', 'Synthetic Gadget Store', '12.34'], [2, 'item', 'Synthetic Gadget Store', '7.98'], [3, 'fee', null, '2.50'], [4, 'discount', null, '-1.00'],
    [5, 'item', 'Example Cable Shop', '5.00'], [6, 'fee', null, '0.01'],
  ]);
  assert.equal(r.lines[5].description, 'Currency rounding');
  // Two sellers: no one store; the taxes of both; what both charged.
  assert.deepEqual([r.store_name, r.taxes.map((t) => t.amount), r.subtotal, r.total, r.amount_charged, r.url], [null, ['2.85', '0.65'], '26.83', '30.33', '30.33', null]);
  assert.ok(report.logs.includes('AliExpress: 2 orders were paid together, a checkout split by seller: each checkout is one receipt'));
  // One charge on the card: the orders' tenders of one card summed.
  assert.deepEqual(r.tenders, [{ method: 'card', card_brand: 'VISA', card_last4: '4444', amount: '30.33' }]);
  runtime.receiptsFile('aliexpress.com', report.outputs.receipts, '2026-11-20T12:00:00Z');
  // Charged a day later in USD, both orders: the one charge's day, and what it was charged, summed; said otherwise, neither.
  const charge = (a, h) => (request, browser) => {
    const { api, data } = called(request);
    const change = (answer, [paidPrice, payTime]) => {
      if (paidPrice) component(answer, 'detail_order_price_block').paidPrice = paidPrice;
      component(answer, 'detail_simple_order_info_component').payTime = payTime;
      return json(answer);
    };
    if (api === DETAIL && data.tradeOrderId === H) return change(page('changed/detail-8170000000000101.checkout-h.json'), h);
    if (api === DETAIL && data.tradeOrderId === A) return change(page(`detail-${A}.json`), a);
    return paired()(request, browser);
  };
  const usd = (value) => ({ value: `US $${value}`, currencyCode: 'USD' });
  const both = (await run(ali, { answer: charge([usd('18.00'), 'Nov 4, 2026'], [usd('4.10'), 'Nov 4, 2026']) })).outputs.receipts.find((x) => x.id === CHECKOUT);
  assert.deepEqual(both.tenders, [{ method: 'card', card_brand: 'VISA', card_last4: '4444', amount: '30.33', charged: { amount: '22.10', currency: 'USD' }, paid_on: '2026-11-04' }]);
  const apart = (await run(ali, { answer: charge([usd('18.00'), 'Nov 4, 2026'], [{ value: '€3.80', currencyCode: 'EUR' }, 'Nov 5, 2026']) })).outputs.receipts.find((x) => x.id === CHECKOUT);
  assert.deepEqual(apart.tenders, [{ method: 'card', card_brand: 'VISA', card_last4: '4444', amount: '30.33' }]);
  const one = (await run(ali, { answer: charge([usd('18.00'), 'Nov 4, 2026'], [null, 'Nov 3, 2026']) })).outputs.receipts.find((x) => x.id === CHECKOUT);
  assert.deepEqual(one.tenders, [{ method: 'card', card_brand: 'VISA', card_last4: '4444', amount: '30.33' }]);
  // More than a cent an order apart: no rounding written, kept for Il Conto to flag.
  const far = await run(ali, { answer: (request, browser) => {
    const { api, data } = called(request);
    if (api === DETAIL && data.tradeOrderId === H) { const a = page('changed/detail-8170000000000101.checkout-h.json'); component(a, 'detail_order_price_block').totalPrice.value = 'C$5.70'; return json(a); }
    return paired()(request, browser);
  } });
  const f = far.outputs.receipts.find((x) => x.id === CHECKOUT);
  assert.equal(f.lines.some((l) => l.description === 'Currency rounding'), false);
  assert.deepEqual([f.total, f.amount_charged], ['30.32', '30.37']);
});

test('AliExpress busy: one wait of 30 s, then asked again; busy again ends the run, asking to run it later', async () => {
  let busy = 1;
  const once = await run(ali, { answer: detail(B, (a) => (busy-- > 0 ? { ...a, ret: ['FAIL_SYS_FLOWLIMIT::synthetic: slow down'] } : a)) });
  assert.equal(once.result.outcome, 'complete');
  assert.ok(once.logs.includes("AliExpress said it's busy: waiting before asking again"));
  assert.ok(once.browser.pauses.includes(30000));
  const twice = await run(ali, { answer: detail(B, (a) => ({ ...a, ret: ['FAIL_SYS_FLOWLIMIT::synthetic: slow down'] })) });
  assert.deepEqual(outcome(twice), ['failed', 'AliExpress is busy and asked to slow down: run it again later']);
  assert.deepEqual(twice.outputs.receipts.map((r) => r.id), [idOf(A)]);
  // Stopped partway, a checkout read so far is still one receipt.
  const midway = await run(ali, { answer: paired(detail(B, (a) => ({ ...a, ret: ['FAIL_SYS_TOKEN_EXOIRED::synthetic: token expired'] }))) });
  assert.deepEqual(midway.outputs.receipts.map((r) => r.id), [CHECKOUT]);
});

// The live run of 2026-11-29 (orders since 2026-11-15) failed `secret_in_output`: AliExpress
// answers an item's picture as long addresses, its list's copy protocol-relative
// ("//ae-pic-a1..."), which the runtime takes for a token the page answered (one word of
// letters, digits, dots and slashes), so the receipt holding the https address was refused whole.
const LIVE_IMAGE = '//ae-pic-a1.aliexpress-media.com/kf/S8c2a1b0e4d6f4b7c9e3a5d8f1b2c4e6aQ.jpg_220x220q75.jpg_.avif';
const PICTURE = 'https://ae-pic-a1.aliexpress-media.com/kf/S8c2a1b0e4d6f4b7c9e3a5d8f1b2c4e6aQ.jpg';
/** The site with B's item's picture as the live answers give it: the list's copy protocol-relative, the details' https with its size and a query; `more` changes B's details further. */
const livePictures = (more = (p) => p) => (request) => {
  const { api, data } = called(request);
  if (api === LIST && data?.renderType === 'init') {
    const list = page('list-1.json');
    const line = list.data.data[`pc_om_list_order_${B}`].fields.orderLines[0];
    Object.assign(line, { itemImgUrl: LIVE_IMAGE, itemDetailUrl: `//www.aliexpress.com/item/${line.productId}.html` });
    return json(list);
  }
  if (api === DETAIL && data.tradeOrderId === B) {
    const a = page(`detail-${B}.json`);
    for (const p of component(a, 'detail_product_block').productVOList) more(Object.assign(p, { itemImgUrl: `https:${LIVE_IMAGE}?width=800&height=800` }));
    return json(a);
  }
  return undefined;
};

test("an item's picture as the live answers give it (long, sized, its list copy protocol-relative): the receipt keeps the picture's own address and the run completes", async () => {
  // The cause: the runtime keeps the list's protocol-relative copy as a token, and the https address as AliExpress gives it holds it.
  const secrets = new runtime.Secrets();
  secrets.addRead({ itemImgUrl: LIVE_IMAGE });
  assert.equal(secrets.holds(`https:${LIVE_IMAGE}?width=800&height=800`), true);
  assert.equal(secrets.holds(PICTURE), false);
  const report = await run(ali, { answer: livePictures() });
  assert.deepEqual(outcome(report), ['complete', undefined], JSON.stringify(report.result));
  const item = byId(report, B).lines[0];
  assert.equal(item.product.image_url, PICTURE, 'the picture, without its size or query');
  assert.equal(report.logs.some((l) => /links left out/.test(l)), false);
});

test("a link that still holds what the page answered as a token is left out, counted in the log: the receipt goes, never refused", async () => {
  // The picture's file named on its own too, and a product whose id reads as no card (12 digits), its link a page value.
  const report = await run(ali, { answer: livePictures((p) => Object.assign(p, { imgPath: '/kf/S8c2a1b0e4d6f4b7c9e3a5d8f1b2c4e6aQ.jpg', productId: '100500000001', productUrl: '//www.aliexpress.com/item/100500000001.html' })) });
  assert.equal(report.result.outcome, 'complete', JSON.stringify(report.result));
  const item = byId(report, B).lines[0];
  assert.deepEqual([item.product.image_url, item.product.url], [null, null]);
  assert.ok(report.logs.includes("AliExpress: 2 image or product links left out: AliExpress's answers hold them in a form the runtime takes for a token"), report.logs.join('\n'));
  // A picture under a credential's key, or in a JSON text, is the runtime's token too; an address that isn't one stays out.
  const keyed = await run(ali, { answer: livePictures((p) => Object.assign(p, { sessionToken: 'S8c2a1b0e4d6f4b7c9e3a5d8f1b2c4e6aQ', extra: JSON.stringify({ deep: [PICTURE.replace('https:', '')] }) })) });
  assert.equal(byId(keyed, B).lines[0].product.image_url, null);
  const odd = await run(ali, { answer: livePictures((p) => Object.assign(p, { itemImgUrl: 'ftp://ae-pic-a1.aliexpress-media.com/x.jpg' })) });
  assert.equal(byId(odd, B).lines[0].product.image_url, null);
});

test('a checkout of two orders paid with PayPal is one PayPal tender, their amounts summed', async () => {
  const paypal = (answer) => {
    component(answer, 'detail_simple_order_info_component').paymentMethod = 'PayPal';
    return answer;
  };
  const report = await run(ali, { answer: (request, browser) => {
    const { api, data } = called(request);
    if (api === DETAIL && data.tradeOrderId === H) return json(paypal(page('changed/detail-8170000000000101.checkout-h.json')));
    if (api === DETAIL && data.tradeOrderId === A) return json(paypal(page(`detail-${A}.json`)));
    return paired()(request, browser);
  } });
  const r = report.outputs.receipts.find((x) => x.id === CHECKOUT);
  assert.deepEqual([r.amount_charged, r.tenders], ['30.33', [{ method: 'other', card_brand: 'PAYPAL', card_last4: null, amount: '30.33' }]]);
  runtime.receiptsFile('aliexpress.com', report.outputs.receipts, '2026-11-20T12:00:00Z');
});
