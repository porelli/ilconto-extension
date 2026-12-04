// Il Conto extension: the Amazon.ca adapter (adapters/amazon-ca, ADR-1004)
// on its synthetic pages, as Il Conto's harness runs adapters.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { adapter, canariesIn, expectedOf, hasCardNumber, run, runtime, scanned } from './helpers/harness-x4.mjs';
import { pathsSuite } from './helpers/amazon-store.mjs';

const amazon = adapter('amazon-ca');
const ORIGIN = 'https://www.amazon.ca';
const cents = (v) => Math.round(Number(v) * 100);
const byId = (report, id) => report.outputs.receipts.find((r) => r.id === `amazon_${id.replaceAll('-', '_')}`);

test('Amazon.ca gives what its expected.json holds', async () => {
  const report = await run(amazon);
  if (process.env.ILCONTO_BLESS === '1') fs.writeFileSync(path.join(amazon.dir, 'expected.json'), `${JSON.stringify(expectedOf(report), null, 2)}\n`);
  assert.deepEqual(expectedOf(report), amazon.expected);
  assert.equal(report.result.outcome, 'complete');
  // Oldest first; the order placed before `since` left out.
  assert.deepEqual(report.outputs.receipts.map((r) => [r.id, r.kind, r.date]), [
    ['amazon_111_0000005_0000005', 'online', '2025-07-04'],
    ['amazon_111_0000003_0000003', 'online', '2026-02-11'],
    ['amazon_111_0000002_0000002', 'online', '2026-09-03'],
    ['amazon_111_0000001_0000001', 'online', '2026-10-14'],
  ]);
});

test('each year\'s list, its next pages, the details of each order its list doesn\'t show placed before the day before, then Your Payments back to the day asked (its next page its own form\'s POST): www.amazon.ca only', async () => {
  const report = await run(amazon);
  assert.deepEqual(report.requests.map((r) => [r.method, r.url.replace(ORIGIN, '')]), [
    ['GET', '/your-orders/orders?timeFilter=year-2026'],
    ['GET', '/your-orders/orders?timeFilter=year-2026&startIndex=10&ref_=ppx_yo2ov_dt_b_pagination_1_2'],
    ['GET', '/your-orders/orders?timeFilter=year-2025'],
    ['GET', '/your-orders/order-details?orderID=111-0000001-0000001'],
    ['GET', '/your-orders/order-details?orderID=111-0000002-0000002'],
    ['GET', '/your-orders/order-details?orderID=111-0000003-0000003'],
    ['GET', '/your-orders/order-details?orderID=111-0000005-0000005'],
    // Its list shows 111-0000004-0000004 placed on May 20, 2025, before the day before `since`: not fetched.
    // Every page of Your Orders before Your Payments' first POST: an order list fetched after them came back without its orders.
    ['GET', '/cpe/yourpayments/transactions'],
    // Its second page reaches a day before `since` (2025-06-01): no third page.
    ['POST', '/cpe/yourpayments/transactions'],
    // Last, each ASIN's product page once, the newest orders' first, for its department.
    ['GET', '/dp/B0SYNTH001'],
    ['GET', '/dp/B0SYNTH002'],
    ['GET', '/dp/B0SYNTH003'],
    ['GET', '/dp/B0SYNTH004'],
    ['GET', '/dp/B0SYNTH005'],
    ['GET', '/dp/B0SYNTH007'],
  ]);
  // The form as the page posts it: its hidden fields and the next page's button, by its name.
  const post = report.requests.findLast((r) => r.method === 'POST');
  assert.equal(post.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.deepEqual([...new URLSearchParams(post.body)], [['ppw-widgetState', 'SYNTHETIC-state-1'], ['ie', 'UTF-8'], ['ppw-widgetEvent:DefaultNextPageNavigationEvent:{"nextPageKey":"SYNTHETIC-key-2"}', '']]);
  // Without a last import it reads every page: the third, the last.
  const all = await run(amazon, { since: null });
  assert.equal(all.requests.filter((r) => r.method === 'POST').length, 2);
});

test('each charge in Your Payments is a tender of its order\'s receipt, by card brand and last four digits, on the day it was charged: a split shipment two', async () => {
  const report = await run(amazon);
  const visa = (amount, paid_on) => ({ method: 'card', card_brand: 'VISA', card_last4: '4444', amount, paid_on });
  // Charged per shipment, oldest first, each on its own day; the pending charge left out.
  assert.deepEqual(byId(report, '111-0000001-0000001').tenders, [visa('14.20', '2026-10-15'), visa('12.49', '2026-10-17')]);
  // A refund is no tender of the order as paid.
  assert.deepEqual(byId(report, '111-0000003-0000003').tenders, [visa('45.34', '2026-02-12')]);
  assert.deepEqual(byId(report, '111-0000005-0000005').tenders, [visa('11.55', '2025-07-05')]);
  for (const r of report.outputs.receipts) {
    assert.equal(r.tenders.filter((t) => t.method === 'card').reduce((s, t) => s + cents(t.amount), 0), cents(r.amount_charged), r.id);
  }
});

test('its receipts make a valid ilconto.receipts file, each adding up as printed', async () => {
  const { outputs } = await run(amazon);
  const file = runtime.receiptsFile('amazon.ca', outputs.receipts, '2026-11-20T12:00:00-08:00');
  assert.equal(file.receipts.length, 4);
  for (const r of outputs.receipts) {
    const lines = r.lines.filter((l) => l.status !== 'cancelled').reduce((s, l) => s + cents(l.amount), 0);
    assert.equal(lines, cents(r.subtotal), r.id);
    assert.equal(cents(r.subtotal) + r.taxes.reduce((s, t) => s + cents(t.amount), 0), cents(r.total), r.id);
  }
});

test('items keep their ASIN, quantity, unit price, seller and product; the summary\'s discounts and fees are lines, its taxes taxes', async () => {
  const report = await run(amazon);
  const one = byId(report, '111-0000001-0000001');
  // The seller is the seller, never the department: that is Amazon's category, from the product page's breadcrumb.
  assert.deepEqual(one.lines.map((l) => [l.kind, l.item_code, l.description, l.quantity, l.unit_price, l.amount, l.department ?? null, l.seller ?? null]), [
    ['item', 'B0SYNTH001', 'Synthetic Oat Bars, 12 Count', '2', '6.49', '12.98', 'Home & Kitchen', 'Amazon.ca'],
    ['item', 'B0SYNTH002', 'Example Paper Towels, 6 Rolls', '1', '14.99', '14.99', null, 'Amazon.ca'],
    ['discount', null, 'Employee Discount', null, null, '-2.80', null, null],
    ['discount', null, 'Subscribe & Save', null, null, '-0.75', null, null],
  ]);
  assert.deepEqual(one.lines[0].department_path, ['Home & Kitchen', 'Kitchen & Dining', 'Small Appliances', 'Kettles']);
  // A page without a breadcrumb (B0SYNTH002), or one Amazon doesn't have (B0SYNTH004, 005): no department, no path.
  assert.equal('department_path' in one.lines[1], false);
  assert.deepEqual(one.lines[0].product, {
    name: 'Synthetic Oat Bars, 12 Count', brand: null, size: null, gtins: [],
    image_url: 'https://m.media-amazon.example/images/I/B0SYNTH001.jpg', url: `${ORIGIN}/dp/B0SYNTH001`, weighted: false,
  });
  assert.deepEqual(one.taxes.map((t) => [t.label, t.amount]), [['Estimated PST/RST/QST', '1.05'], ['Estimated GST/HST', '1.22']]);
  assert.deepEqual([one.subtotal, one.total, one.amount_charged, one.tenders.map((t) => t.method)], ['24.42', '26.69', '26.69', ['card', 'card']]);
  assert.equal(one.url, `${ORIGIN}/your-orders/order-details?orderID=111%2D0000001%2D0000001`);
  // A shipping charge and its free-shipping credit, and a third-party seller.
  const two = byId(report, '111-0000002-0000002');
  assert.deepEqual(two.lines.map((l) => [l.kind, l.description, l.amount]), [['item', 'Example USB-C Cable, 2 Pack', '11.99'], ['fee', 'Shipping & Handling', '5.99'], ['discount', 'FREE Shipping', '-5.99']]);
  assert.deepEqual([two.lines[0].seller, two.lines[0].department], ['Riverside Gadgets', 'Grocery & Gourmet Food']);
  // A coupon on an item bought three times.
  const five = byId(report, '111-0000005-0000005');
  assert.deepEqual(five.lines.map((l) => [l.kind, l.quantity, l.unit_price, l.amount]), [['item', '3', '4.00', '12.00'], ['discount', null, null, '-1.00']]);
});

test('a gift card pays part of an order: a tender, the grand total is what was charged', async () => {
  const two = byId(await run(amazon), '111-0000002-0000002');
  // The gift card Your Payments lists too is the summary's, not a second one; a gift card has no pay day.
  assert.deepEqual(two.tenders, [{ method: 'gift_card', card_brand: null, card_last4: null, amount: '5.00' }, { method: 'card', card_brand: 'MASTERCARD', card_last4: '5555', amount: '8.43', paid_on: '2026-09-04' }]);
  assert.deepEqual([two.subtotal, two.total, two.amount_charged], ['11.99', '13.43', '8.43']);
});

test('a cancelled item is written cancelled; a refund after the grand total stays out of the receipt, said in the log', async () => {
  const report = await run(amazon);
  const three = byId(report, '111-0000003-0000003');
  assert.deepEqual(three.lines.map((l) => [l.kind, l.description, l.amount, l.status ?? null]), [
    ['item', 'Synthetic Kettle 1.7 L', '39.99', null], ['item', 'Example Mug Set', '19.99', 'cancelled'], ['fee', 'Environmental Handling Fee', '0.50', null],
  ]);
  assert.deepEqual([three.subtotal, three.total, three.amount_charged], ['40.49', '45.34', '45.34']);
  assert.deepEqual(report.logs, [
    'Amazon.ca: 3 items have their department from their product page',
    'Amazon.ca: 3 product pages showed no department: their items have none',
    'Amazon.ca: 1 items were cancelled: written as cancelled',
    'Amazon.ca: 1 orders were refunded in part or in full after they were paid: each receipt is the order as paid, the refund comes in as its own transaction',
    'Amazon.ca: 1 refunds in Your Payments are of these orders: no tenders of their receipts, each the order as paid',
    'Amazon.ca: 2 items can still be returned: each with the day its order list says',
    "Amazon.ca: 1 items' return day, as their order list says it, is before their order or years after it: left out",
    'Amazon.ca: 1 charges in Your Payments are of orders not read here: left out',
    'Amazon.ca: 1 charges in Your Payments are pending: left out until they complete',
    'Amazon.ca: 1 orders were placed before the day asked: left out',
  ]);
});

test('an order number never reads as a card number: its id has underscores, its link encoded dashes', async () => {
  const report = await run(amazon);
  // Two of the synthetic order numbers pass the card check digit, as real ones do about once in ten.
  assert.deepEqual(['111-0000002-0000002', '111-0000005-0000005'].map(hasCardNumber), [true, true]);
  assert.equal(scanned(report.outputs).some(hasCardNumber), false);
  runtime.receiptsFile('amazon.ca', report.outputs.receipts, '2026-11-20T12:00:00-08:00');
});

test('no holder, address or card in any output; nothing of the pages in logs or progress', async () => {
  const report = await run(amazon);
  const out = JSON.stringify(report.outputs);
  assert.deepEqual(canariesIn(amazon.canaries, out, ['holder', 'addresses', 'account_numbers', 'secrets']), []);
  assert.equal(scanned(report.outputs).some(hasCardNumber), false);
  // The pages do hold them: the check is real.
  const pages = amazon.site.files().map((f) => fs.readFileSync(path.join(amazon.site.dir, f), 'utf8')).join('\n');
  assert.equal(canariesIn(amazon.canaries, pages, ['holder', 'addresses', 'account_numbers']).length, 5);
  assert.deepEqual(canariesIn(amazon.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees', 'amounts']), []);
});

test('Amazon\'s robot check stops the run, asking the person to answer it on amazon.ca; nothing is sent past it', async () => {
  const report = await run(amazon, { site: amazon.site.withChange('list-2026.check.html') });
  assert.deepEqual([report.result.outcome, report.result.reason], ['failed', "Amazon asked to confirm it's you (its robot check): open amazon.ca, answer it there, then run it again"]);
  assert.equal(report.requests.at(-1).url, `${ORIGIN}/your-orders/orders?timeFilter=year-2026`);
  assert.equal(report.requests.length, 1);
  assert.equal(report.outputs.receipts, undefined);
});

test('the robot check partway through the orders stops the run there, keeping the receipts read before it', async () => {
  const report = await run(amazon, { site: amazon.site.withChange('details-111-0000003-0000003.check.html') });
  assert.equal(report.result.outcome, 'failed');
  assert.deepEqual(report.outputs.receipts.map((r) => r.id), ['amazon_111_0000001_0000001', 'amazon_111_0000002_0000002']);
  assert.equal(report.requests.filter((r) => r.url.includes('order-details')).length, 3);
  // Your Payments comes after the orders: not reached, so those receipts come without their cards, said.
  assert.equal(report.requests.some((r) => r.url.includes('yourpayments')), false);
  assert.deepEqual(report.outputs.receipts.flatMap((r) => r.tenders).filter((t) => t.method === 'card'), []);
  assert.ok(report.logs.includes('Amazon.ca: the 2 orders read before it come without their cards (Your Payments is read after the orders)'), report.logs.join('\n'));
});

test('a year\'s list that doesn\'t open ends the run: busy on a rate limit\'s 429 or 503 (ADR-1185), else the page changed', async () => {
  const answer = (status) => (request) => (request.url.endsWith('timeFilter=year-2025') ? { status, mediaType: 'text/html', body: new TextEncoder().encode('<html></html>') } : undefined);
  for (const status of [429, 503]) {
    const report = await run(amazon, { answer: answer(status) });
    assert.deepEqual([report.result.outcome, report.result.reason, report.outputs.receipts], ['failed', 'Amazon.ca is busy or limiting requests: try later', undefined]);
    assert.ok(report.requests.at(-1).url.endsWith('timeFilter=year-2025'));
  }
  const report = await run(amazon, { answer: answer(502) });
  assert.deepEqual([report.result.outcome, report.result.reason], ['site_changed', "Amazon.ca's order list of 2025 didn't open (HTTP 502)"]);
});

test('an item without a price is left out of its receipt, said in the log', async () => {
  const report = await run(amazon, { site: amazon.site.withChange('details-111-0000002-0000002.unpriced.html') });
  // Its only item gone, the order has no lines: it is left out, and the run is partial.
  assert.equal(report.outputs.receipts.some((r) => r.id === 'amazon_111_0000002_0000002'), false);
  assert.ok(report.logs.includes('Amazon.ca: 1 items had no name or price on their order\'s page: left out of their receipt'));
  assert.equal(report.result.outcome, 'partial');
});

test('signed out: the sign-in page ends the run signed out', async () => {
  const report = await run(amazon, { site: amazon.site.withChange('list-2026.signed-out.html') });
  assert.deepEqual([report.result.outcome, report.result.reason], ['signed_out', 'Amazon.ca: sign in to amazon.ca and open Your Orders, then run it again']);
  assert.equal(report.requests.length, 1);
});

test('the page changed: the list no longer reads; an order without its date is left out, partial', async () => {
  const list = await run(amazon, { site: amazon.site.withChange('list-2026.changed.html') });
  assert.deepEqual([list.result.outcome, list.result.reason], ['site_changed', "Amazon.ca's order list changed: its year filter and orders weren't found"]);
  const order = await run(amazon, { site: amazon.site.withChange('details-111-0000001-0000001.dateless.html') });
  assert.equal(order.result.outcome, 'partial');
  assert.equal(order.result.reason, '1 of 5 Amazon.ca orders couldn\'t be read');
  assert.equal(order.outputs.receipts.length, 3);
  assert.ok(order.logs.includes('Amazon.ca: order 1 of 5 couldn\'t be read (HTTP 200): left out'));
});

test('without a last import it reads every year back to 2010', async () => {
  const report = await run(amazon, { since: null });
  const years = report.requests.filter((r) => r.url.includes('timeFilter=year-')).map((r) => Number(/year-(\d{4})/.exec(r.url)[1]));
  assert.deepEqual([...new Set(years)], Array.from({ length: 2026 - 2010 + 1 }, (_, i) => 2026 - i));
  assert.equal(report.outputs.receipts.length, 5);
});

test('the manifest: www.amazon.ca only, its pages opened in the run\'s tab its one capability, Your Payments\' next page its one POST', () => {
  assert.deepEqual(amazon.manifest.hosts.map((h) => h.host), ['www.amazon.ca']);
  assert.deepEqual(amazon.manifest.capabilities, { navigate: true });
  assert.deepEqual(amazon.raw.writes, [{ method: 'POST', url: 'https://www.amazon.ca/cpe/yourpayments/transactions' }]);
  assert.deepEqual(amazon.manifest.outputs, ['receipts']);
  assert.equal(amazon.manifest.id, 'ilconto.amazon-ca');
});

pathsSuite(amazon, amazon);

test("each item its order list says can still be returned has that day as its return_by, matched by its ASIN: not a closed window, nor a day before its order", async () => {
  const report = await run(amazon);
  const returnBy = (id) => byId(report, id).lines.map((l) => [l.item_code, l.return_by ?? null]);
  // Its list: B0SYNTH001 "Eligible through November 13, 2026", B0SYNTH002 "Return window closed".
  assert.deepEqual(returnBy('111-0000001-0000001').filter(([code]) => code), [['B0SYNTH001', '2026-11-13'], ['B0SYNTH002', null]]);
  // An order of several items, in the list's carousel: "Return items: Eligible through October 3, 2026".
  assert.deepEqual(returnBy('111-0000002-0000002').filter(([code]) => code), [['B0SYNTH003', '2026-10-03']]);
  // A day before the order's (2025-07-04): left out, and said.
  assert.deepEqual(returnBy('111-0000005-0000005').filter(([code]) => code), [['B0SYNTH007', null]]);
  // No return day but on an item line.
  for (const r of report.outputs.receipts) for (const l of r.lines) if (l.kind !== 'item') assert.equal('return_by' in l, false);
  assert.ok(report.logs.some((l) => l === 'Amazon.ca: 2 items can still be returned: each with the day its order list says'), report.logs.join('\n'));
  assert.ok(report.logs.some((l) => /1 items' return day, as their order list says it, is before their order or years after it: left out/.test(l)));
});
