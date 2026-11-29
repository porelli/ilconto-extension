// Il Conto extension: the checks every Amazon store's adapter passes on its
// synthetic pages (adapters/amazon-*, one code for every store, ADR-1004).
// Each store's own test file names its adapter and what its two orders give.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ADAPTERS, canariesIn, expectedOf, hasCardNumber, run, runtime, scanned } from './harness-x4.mjs';

const cents = (v) => Math.round(Number(v) * 100);

/**
 * The suite of store adapter `a`: `want` holds its currency and merchant,
 * and, per receipt in date order, its lines as [kind, description, amount],
 * its taxes' amounts, its total, what was charged and its tenders' amounts.
 */
export function storeSuite(a, want) {
  const domain = a.manifest.institutions[0].domain;
  const origin = `https://www.${domain}`;

  test(`${a.manifest.name} gives what its expected.json holds`, async () => {
    const report = await run(a);
    if (process.env.ILCONTO_BLESS === '1') fs.writeFileSync(path.join(a.dir, 'expected.json'), `${JSON.stringify(expectedOf(report), null, 2)}\n`);
    assert.deepEqual(expectedOf(report), a.expected);
    assert.equal(report.result.outcome, 'complete');
  });

  test(`${a.manifest.name}: its orders as the store prints them, each adding up, in its currency`, async () => {
    const report = await run(a);
    const receipts = report.outputs.receipts;
    runtime.receiptsFile(domain, receipts, '2026-11-20T12:00:00Z');
    assert.deepEqual(receipts.map((r) => ({
      lines: r.lines.map((l) => [l.kind, l.description, l.amount]),
      taxes: r.taxes.map((t) => t.amount),
      total: r.total,
      charged: r.amount_charged,
      tenders: r.tenders.map((t) => t.amount),
    })), want.receipts);
    for (const r of receipts) {
      assert.equal(r.currency, want.currency);
      assert.equal(r.merchant, want.merchant);
      assert.equal(r.kind, 'online');
      assert.match(r.id, /^amazon_\d{3}_\d{7}_\d{7}$/);
      assert.ok(r.url.startsWith(`${origin}/your-orders/order-details?orderID=`), r.url);
      for (const l of r.lines.filter((x) => x.kind === 'item')) assert.equal(l.product.url, `${origin}/dp/${l.item_code}`);
      assert.equal(r.lines.reduce((s, l) => s + cents(l.amount), 0), cents(r.subtotal), r.id);
      assert.equal(cents(r.subtotal) + r.taxes.reduce((s, t) => s + cents(t.amount), 0), cents(r.total), r.id);
    }
    assert.deepEqual(report.logs, want.logs);
  });

  test(`${a.manifest.name}: no holder, address or card in any output`, async () => {
    const report = await run(a);
    assert.deepEqual(canariesIn(a.canaries, JSON.stringify(report.outputs), ['holder', 'addresses', 'account_numbers']), []);
    assert.equal(scanned(report.outputs).some(hasCardNumber), false);
    assert.deepEqual(canariesIn(a.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees']), []);
  });

  test(`${a.manifest.name}: the same code as every Amazon store, its own manifest`, () => {
    assert.equal(fs.readFileSync(path.join(a.dir, 'adapter.js'), 'utf8'), fs.readFileSync(path.join(ADAPTERS, 'amazon-ca', 'adapter.js'), 'utf8'));
    assert.deepEqual(a.manifest.hosts, [{ host: `www.${domain}`, purpose: "Your orders: the list of each year and each order's details" }]);
    assert.deepEqual([a.manifest.capabilities, a.manifest.writes, a.manifest.outputs], [{}, [], ['receipts']]);
  });
}

/**
 * Every path of Amazon's one code, run as store adapter `copy`'s own file
 * (so each copy is covered where it lies) on Amazon.ca's synthetic site:
 * each answers as Amazon.ca's adapter does.
 */
export function pathsSuite(copy, ca) {
  // Amazon.ca's adapter with this copy's code (and `fields` changed), run with `options`.
  const go = (options = {}, fields = {}) => run({ ...ca, source: copy.source, file: copy.file, ...fields }, options);
  const page = (file) => fs.readFileSync(path.join(ca.site.dir, file), 'utf8');
  const html = (text, status = 200) => ({ status, mediaType: 'text/html', body: new TextEncoder().encode(text) });
  const ONE = 'https://www.amazon.ca/your-orders/order-details?orderID=111-0000001-0000001';
  const outcome = (report) => [report.result.outcome, report.result.reason];
  const name = copy.manifest.name;

  test(`${name}'s code on Amazon.ca's pages: the orders, the robot check, signed out, a changed page`, async () => {
    assert.deepEqual(expectedOf(await go()), ca.expected);
    const check = await go({ site: ca.site.withChange('list-2026.check.html') });
    assert.deepEqual(outcome(check), ['failed', "Amazon asked to confirm it's you (its robot check): open amazon.ca, answer it there, then run it again"]);
    const midway = await go({ site: ca.site.withChange('details-111-0000003-0000003.check.html') });
    assert.deepEqual([midway.result.outcome, midway.outputs.receipts.length], ['failed', 2]);
    assert.deepEqual(outcome(await go({ site: ca.site.withChange('list-2026.signed-out.html') })), ['signed_out', 'Amazon.ca: sign in to amazon.ca and open Your Orders, then run it again']);
    assert.equal((await go({ site: ca.site.withChange('list-2026.changed.html') })).result.outcome, 'site_changed');
    assert.equal((await go({ site: ca.site.withChange('details-111-0000001-0000001.dateless.html') })).result.outcome, 'partial');
    assert.equal((await go({ site: ca.site.withChange('details-111-0000002-0000002.unpriced.html') })).result.outcome, 'partial');
    const down = await go({ answer: (request) => (request.url.endsWith('timeFilter=year-2025') ? html('<html></html>', 503) : undefined) });
    assert.deepEqual(outcome(down), ['site_changed', "Amazon.ca's order list of 2025 didn't open (HTTP 503)"]);
    assert.equal((await go({ since: null })).outputs.receipts.length, 5);
  });

  test(`${name}'s code: a store it doesn't know, a date written day first, an unknown month, a charge in another currency`, async () => {
    const unknown = await go({}, { manifest: { ...ca.manifest, institutions: [{ name: 'Example', domain: 'amazon.example' }] } });
    assert.deepEqual(outcome(unknown), ['failed', 'Amazon: no store is known for amazon.example']);
    const rewrite = (from, to) => (request) => (request.url === ONE ? html(page('details-111-0000001-0000001.html').replace(from, to)) : undefined);
    const dayFirst = await go({ answer: rewrite('October 14, 2026', '14 October 2026') });
    assert.equal(dayFirst.outputs.receipts.find((r) => r.id === 'amazon_111_0000001_0000001').date, '2026-10-14');
    const smarch = await go({ answer: rewrite('October 14, 2026', '14 Smarch 2026') });
    assert.equal(smarch.result.outcome, 'partial');
    const row = '<li><span class="a-list-item"><div class="a-row od-line-item-row"><div class="a-column a-span7"><span><span>Payment Grand Total:</span></span></div><div class="a-column a-span5"><span>AUD 39.10</span></div></div></span></li>';
    const converted = await go({ answer: rewrite('</ul>', `${row}</ul>`) });
    assert.ok(converted.logs.includes('Amazon.ca: 1 orders were charged in another currency: each receipt is in CAD, as the order is'));
    assert.equal(converted.outputs.receipts.find((r) => r.id === 'amazon_111_0000001_0000001').total, '26.69');
    // A title and a seller longer than the format takes, and an image address too: cut, or left out.
    const long = await run({ ...ca, source: copy.source, file: copy.file }, { answer: (request) => (request.url === ONE ? html(page('details-111-0000001-0000001.html')
      .replace('Synthetic Oat Bars, 12 Count</a>', `${'Oat bars è '.repeat(60)}</a>`).replace('Sold by: Amazon.ca', `Sold by: ${'Riverside '.repeat(10)}`)
      .replace('https://m.media-amazon.example/images/I/B0SYNTH001.jpg', `https://m.media-amazon.example/${'x'.repeat(2100)}.jpg`)) : undefined) });
    const line = long.outputs.receipts.find((r) => r.id === 'amazon_111_0000001_0000001').lines[0];
    assert.deepEqual([[...line.description].length, line.description.endsWith('…'), line.product.name === line.description, [...line.department].length, line.product.image_url], [500, true, true, 50, null]);
    runtime.receiptsFile('amazon.ca', long.outputs.receipts, '2026-11-20T12:00:00Z');
  });

  test(`${name}'s code: the summary is the truth: a subtotal the items don't make, VAT only in the total, a promotion after it`, async () => {
    const li = (label, amount) => `<li><span class="a-list-item"><div class="a-row od-line-item-row"><div class="a-column a-span7"><span><span>${label}:</span></span></div><div class="a-column a-span5"><span>${amount}</span></div></div></span></li>`;
    const summary = (rows) => (request) => (request.url === ONE ? html(page('details-111-0000001-0000001.html').replace(/<ul class="a-unordered-list a-nostyle">[\s\S]*?<\/ul>/, `<ul class="a-unordered-list a-nostyle">${rows.map(([l, a]) => li(l, a)).join('')}</ul>`)) : undefined);
    const one = (report) => report.outputs.receipts.find((r) => r.id === 'amazon_111_0000001_0000001');
    const shape = (r) => [r.lines.map((l) => [l.kind, l.amount, l.unit_price ?? null]), r.subtotal, r.taxes.map((t) => [t.label, t.amount]), r.total, r.amount_charged, r.tenders.map((t) => [t.method, t.amount])];
    // Items shown at 12.98 and 14.99 (27.97), the order's own item subtotal 26.97: they share it, by largest remainder.
    const shared = await run({ ...ca, source: copy.source, file: copy.file }, { answer: summary([['Item(s) Subtotal', '$26.97'], ['Employee Discount', '-$2.80'], ['Subscribe & Save', '-$0.75'], ['Total before tax', '$23.42'], ['Estimated GST/HST', '$1.17'], ['Grand Total', '$24.59']]) });
    assert.deepEqual(shape(one(shared)), [[['item', '12.52', null], ['item', '14.45', null], ['discount', '-2.80', null], ['discount', '-0.75', null]], '23.42', [['Estimated GST/HST', '1.17']], '24.59', '24.59', []]);
    assert.ok(shared.logs.includes("Amazon.ca: 1 orders' items, at the prices their page shows, don't make the order's own item subtotal (today's prices, another country's tax, or before tax): their lines share that subtotal, without a unit price"));
    // A total before VAT, no VAT row: the VAT is what the total adds; a promotion after the total is a voucher; a charge there has no place.
    const vat = await run({ ...ca, source: copy.source, file: copy.file }, { answer: summary([['Item(s) Subtotal', '$27.97'], ['Employee Discount', '-$2.80'], ['Subscribe & Save', '-$0.75'], ['Total Before VAT', '$24.42'], ['Total', '$26.69'], ['Promotion Applied', '-$1.00'], ['Late Fee', '$0.50'], ['Grand Total', '$25.69']]) });
    assert.deepEqual(shape(one(vat)), [[['item', '12.98', '6.49'], ['item', '14.99', '14.99'], ['discount', '-2.80', null], ['discount', '-0.75', null]], '24.42', [['VAT', '2.27']], '26.69', '25.69', [['voucher', '1.00']]]);
    assert.ok(vat.logs.includes('Amazon.ca: 1 charges after an order\'s total had no place on its receipt: left out'));
    // What was charged isn't what its lines, taxes and gift cards make: kept as printed, said in the log.
    const uneven = await run({ ...ca, source: copy.source, file: copy.file }, { answer: summary([['Item(s) Subtotal', '$27.97'], ['Total before tax', '$27.97'], ['Estimated GST/HST', '$1.40'], ['Grand Total', '$30.00']]) });
    assert.deepEqual([one(uneven).total, one(uneven).amount_charged], ['29.37', '30.00']);
    assert.ok(uneven.logs.includes("Amazon.ca: 1 orders' summary charged other than its lines, taxes and gift cards make: kept as Amazon prints it, for Il Conto to flag"));
    // Items shown at nothing don't take a share of a subtotal.
    const free = await run({ ...ca, source: copy.source, file: copy.file }, { answer: (request) => (request.url === ONE ? html(page('details-111-0000001-0000001.html').replaceAll('$6.49', '$0.00').replaceAll('$14.99', '$0.00')) : undefined) });
    assert.deepEqual(one(free).lines.slice(0, 2).map((l) => l.amount), ['0.00', '0.00']);
  });
}
