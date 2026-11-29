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
}
