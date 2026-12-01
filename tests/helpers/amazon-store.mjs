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
 * its taxes' amounts (`"3.19 included"` for one in the prices), its total,
 * what was charged and its tenders' amounts (`"27.05 on 2026-03-14 charged
 * 41.20 AUD"` with its day and its charge in another currency).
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
      taxes: r.taxes.map((t) => (t.included ? `${t.amount} included` : t.amount)),
      total: r.total,
      charged: r.amount_charged,
      tenders: r.tenders.map((t) => [t.amount, t.paid_on && `on ${t.paid_on}`, t.charged && `charged ${t.charged.amount} ${t.charged.currency}`].filter(Boolean).join(' ')),
    })), want.receipts);
    for (const r of receipts) {
      assert.equal(r.currency, want.currency);
      assert.equal(r.merchant, want.merchant);
      assert.equal(r.kind, 'online');
      assert.match(r.id, /^amazon_\d{3}_\d{7}_\d{7}$/);
      assert.ok(r.url.startsWith(`${origin}/your-orders/order-details?orderID=`), r.url);
      for (const l of r.lines.filter((x) => x.kind === 'item')) assert.equal(l.product.url, `${origin}/dp/${l.item_code}`);
      assert.equal(r.lines.reduce((s, l) => s + cents(l.amount), 0), cents(r.subtotal), r.id);
      // A tax already in the prices (Europe's VAT) isn't added to them.
      assert.equal(cents(r.subtotal) + r.taxes.filter((t) => !t.included).reduce((s, t) => s + cents(t.amount), 0), cents(r.total), r.id);
    }
    assert.deepEqual(report.logs, want.logs);
  });

  test(`${a.manifest.name}: no holder, address or card in any output`, async () => {
    const report = await run(a);
    assert.deepEqual(canariesIn(a.canaries, JSON.stringify(report.outputs), ['holder', 'addresses', 'account_numbers']), []);
    assert.equal(scanned(report.outputs).some(hasCardNumber), false);
    assert.deepEqual(canariesIn(a.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees']), []);
  });

  test(`${a.manifest.name}: its own list as Amazon serves it since 2026-11-30 (cards without their order links, the orders in its scripts' data), with the account notice, and with no order number anywhere`, async () => {
    const name = a.manifest.name;
    const scripted = await run(a, { site: a.site.withChange('list-2026.scripted.html') });
    assert.deepEqual(expectedOf(scripted), a.expected);
    assert.ok(scripted.logs.includes(`${name}: 2 order cards had no order link: their orders were read from their page's data (its inline scripts)`), scripted.logs.join('\n'));
    // The day each was placed, as the store writes it in the data: since March 1, January 5's order isn't fetched.
    const details = (report) => report.requests.filter((r) => r.url.includes('/order-details?')).map((r) => new URL(r.url).searchParams.get('orderID'));
    assert.deepEqual(details(await run(a, { site: a.site.withChange('list-2026.scripted.html'), since: '2026-03-01' })), ['201-0000001-0000001']);
    const notice = await run(a, { site: a.site.withChange('list-2026.notice.html') });
    assert.deepEqual(expectedOf(notice), a.expected);
    assert.ok(notice.logs.includes(`${name}: the order lists showed alert boxes (1 error, 0 warning, 0 info, error headings: "Synthetic: Action is required on one or more of your orders."): Amazon's notices, read as usual`), notice.logs.join('\n'));
    const linkless = await run(a, { site: a.site.withChange('list-2026.linkless.html') });
    assert.deepEqual([linkless.result.outcome, linkless.result.reason, linkless.outputs.receipts, linkless.requests.length], ['site_changed', `${name}'s order list changed: its order cards have no order link, and no list of orders in the page's data matches them`, undefined, 1]);
    assert.match(linkless.logs[0], /: 2 order cards \(2 without an order link\), 0 order links, 0 links, .*; inline scripts: 1 \(0 with an order number\), the order lists in their data: none$/);
    for (const report of [scripted, notice, linkless]) assert.deepEqual(canariesIn(a.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees']), []);
  });

  test(`${a.manifest.name}: the same code as every Amazon store, its own manifest`, () => {
    assert.equal(fs.readFileSync(path.join(a.dir, 'adapter.js'), 'utf8'), fs.readFileSync(path.join(ADAPTERS, 'amazon-ca', 'adapter.js'), 'utf8'));
    assert.deepEqual(a.manifest.hosts, [{ host: `www.${domain}`, purpose: "Your orders: the list of each year and each order's details; Your Payments: each order's charges" }]);
    // Your Payments' next page is the page's own form, a POST that only reads.
    assert.deepEqual([a.manifest.capabilities, a.raw.writes, a.manifest.outputs], [{}, [{ method: 'POST', url: `${origin}/cpe/yourpayments/transactions` }], ['receipts']]);
    assert.equal(a.manifest.version, '1.2.5');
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
  const html = (text, status = 200, headers = {}) => ({ status, mediaType: 'text/html', headers, body: new TextEncoder().encode(text) });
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
    // A list without its year filter and without cards is a changed page, its shape said.
    const changed = await go({ site: ca.site.withChange('list-2026.changed.html') });
    assert.deepEqual([changed.result.outcome, changed.logs], ['site_changed', ['Amazon.ca: the order lists answered 1 pages (the first at /your-orders/orders, its title the order list\'s, 1 KB): 0 order cards (0 without an order link), 0 order links, 0 links, the year filter on 0 of them, alert boxes: 0 error, 0 warning, 0 info; shown: 0 error, 0 warning, 0 info, no error heading; inline scripts: 0 (0 with an order number), the order lists in their data: none']]);
    assert.equal((await go({ site: ca.site.withChange('details-111-0000001-0000001.dateless.html') })).result.outcome, 'partial');
    assert.equal((await go({ site: ca.site.withChange('details-111-0000002-0000002.unpriced.html') })).result.outcome, 'partial');
    // An answer other than a rate limit's (ADR-1185) is a list that didn't open: a changed site.
    const down = await go({ answer: (request) => (request.url.endsWith('timeFilter=year-2025') ? html('<html></html>', 500) : undefined) });
    assert.deepEqual(outcome(down), ['site_changed', "Amazon.ca's order list of 2025 didn't open (HTTP 500)"]);
    assert.equal((await go({ since: null })).outputs.receipts.length, 5);
  });

  test(`${name}'s code on incremental runs: only the orders its list shows placed from the day before \`since\` are fetched`, async () => {
    const details = (report) => report.requests.filter((r) => r.url.includes('/order-details?')).map((r) => new URL(r.url).searchParams.get('orderID'));
    // since 2026-09-04: October 14 is after it, September 3 the day before (fetched, then left out by
    // its page's own date), February 11 before that (not fetched); 2025's list isn't read.
    const report = await go({ since: '2026-09-04' });
    assert.deepEqual(details(report), ['111-0000001-0000001', '111-0000002-0000002']);
    assert.deepEqual(report.outputs.receipts.map((r) => r.id), ['amazon_111_0000001_0000001']);
    assert.ok(report.logs.includes('Amazon.ca: 2 orders were placed before the day asked: left out'), report.logs.join('\n'));
    // A list card that shows no date (or one it can't read) is fetched, its page's date the judge.
    const LIST = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026&startIndex=10&ref_=ppx_yo2ov_dt_b_pagination_1_2';
    const dateless = await go({ since: '2026-09-04', answer: (request) => (request.url === LIST ? html(page('list-2026-2.html').replace('February 11, 2026', '11 Smarch 2026')) : undefined) });
    assert.deepEqual(details(dateless), ['111-0000001-0000001', '111-0000002-0000002', '111-0000003-0000003']);
    assert.deepEqual(dateless.outputs.receipts.map((r) => r.id), ['amazon_111_0000001_0000001']);
    // Without a last import every order is fetched.
    assert.equal(details(await go({ since: null })).length, 5);
  });

  test(`${name}'s code: a store it doesn't know, a date written day first, an unknown month, a charge in another currency`, async () => {
    const unknown = await go({}, { manifest: { ...ca.manifest, institutions: [{ name: 'Example', domain: 'amazon.example' }] } });
    assert.deepEqual(outcome(unknown), ['failed', 'Amazon: no store is known for amazon.example']);
    const rewrite = (from, to) => (request) => (request.url === ONE ? html(page('details-111-0000001-0000001.html').replace(from, to)) : undefined);
    const dayFirst = await go({ answer: rewrite('October 14, 2026', '14 October 2026') });
    assert.equal(dayFirst.outputs.receipts.find((r) => r.id === 'amazon_111_0000001_0000001').date, '2026-10-14');
    const smarch = await go({ answer: rewrite('October 14, 2026', '14 Smarch 2026') });
    assert.equal(smarch.result.outcome, 'partial');
    const row = (amount) => `<li><span class="a-list-item"><div class="a-row od-line-item-row"><div class="a-column a-span7"><span><span>Payment Grand Total:</span></span></div><div class="a-column a-span5"><span>${amount}</span></div></div></span></li>`;
    // Order 1 was charged over two shipments: the summary says the whole order's charge in AUD, not each one's, so it is left out.
    const converted = await go({ answer: rewrite('</ul>', `${row('AUD 39.10')}</ul>`) });
    assert.ok(converted.logs.includes("Amazon.ca: 1 orders were charged in another currency the receipt can't hold (over several charges, without a card charge, or in an amount it couldn't read): each receipt is in CAD, as the order is, without it"), converted.logs.join('\n'));
    const split = converted.outputs.receipts.find((r) => r.id === 'amazon_111_0000001_0000001');
    assert.deepEqual([split.total, split.tenders.map((t) => 'charged' in t)], ['26.69', [false, false]]);
    // Order 5's one charge: its card's tender has what the card was charged in its own currency.
    const FIVE = 'https://www.amazon.ca/your-orders/order-details?orderID=111-0000005-0000005';
    const five = (amount, options = {}) => go({ ...options, since: '2025-06-01', answer: (request) => (request.url === FIVE ? html(page('details-111-0000005-0000005.html').replace('</ul>', `${row(amount)}</ul>`)) : undefined) });
    const tenderOf = (report) => report.outputs.receipts.find((r) => r.id === 'amazon_111_0000005_0000005').tenders.find((t) => t.method === 'card');
    const aud = await five('AUD 16.10');
    assert.deepEqual(tenderOf(aud), { method: 'card', card_brand: 'VISA', card_last4: '4444', amount: '11.55', paid_on: '2025-07-05', charged: { amount: '16.10', currency: 'AUD' } });
    assert.ok(aud.logs.includes('Amazon.ca: 1 orders were charged in another currency: each receipt is in CAD, as the order is, its card\'s tender with what it was charged in its own'), aud.logs.join('\n'));
    // Written after the amount, in a currency without cents, or by Amazon's own name of one.
    assert.deepEqual(tenderOf(await five('16,10 EUR')).charged, { amount: '16.10', currency: 'EUR' });
    assert.deepEqual(tenderOf(await five('JPY 1,800')).charged, { amount: '1800', currency: 'JPY' });
    // In the order's own currency (CDN$ is CAD), nothing was converted: no charge, nothing said.
    const own = await five('CDN$ 11.55');
    assert.deepEqual(['charged' in tenderOf(own), own.logs.some((l) => l.includes('another currency'))], [false, false]);
    // What it can't read: no currency code, cents in a currency without them, three decimals, nothing.
    for (const amount of ['A$16.10', 'JPY 1,800.50', 'KWD 3.125', 'AUD 0.00']) {
      const odd = await five(amount);
      assert.equal('charged' in tenderOf(odd), false, amount);
      assert.ok(odd.logs.some((l) => l.startsWith("Amazon.ca: 1 orders were charged in another currency the receipt can't hold")), amount);
    }
    // Without Your Payments, no card tender to carry it: said.
    const cardless = await five('AUD 16.10', { site: ca.site.withChange('payments-1.signed-out.html') });
    assert.ok(cardless.logs.some((l) => l.startsWith("Amazon.ca: 1 orders were charged in another currency the receipt can't hold")), cardless.logs.join('\n'));
    // A title and a seller longer than the format takes, and an image address too: cut, or left out.
    const long = await run({ ...ca, source: copy.source, file: copy.file }, { answer: (request) => (request.url === ONE ? html(page('details-111-0000001-0000001.html')
      .replace('Synthetic Oat Bars, 12 Count</a>', `${'Oat bars è '.repeat(60)}</a>`).replace('Sold by: Amazon.ca', `Sold by: ${'Riverside '.repeat(10)}`)
      .replace('https://m.media-amazon.example/images/I/B0SYNTH001.jpg', `https://m.media-amazon.example/${'x'.repeat(2100)}.jpg`)) : undefined) });
    const line = long.outputs.receipts.find((r) => r.id === 'amazon_111_0000001_0000001').lines[0];
    assert.deepEqual([[...line.description].length, line.description.endsWith('…'), line.product.name === line.description, [...line.department].length, line.product.image_url], [500, true, true, 50, null]);
    runtime.receiptsFile('amazon.ca', long.outputs.receipts, '2026-11-20T12:00:00Z');
  });

  test(`${name}'s code: Your Payments' robot check stops the run; signed out, missing, down or changed, the receipts come without their cards`, async () => {
    const PAY = 'https://www.amazon.ca/cpe/yourpayments/transactions';
    const check = await go({ site: ca.site.withChange('payments-1.check.html') });
    assert.deepEqual(outcome(check), ['failed', "Amazon asked to confirm it's you (its robot check): open amazon.ca, answer it there, then run it again"]);
    // After the orders: the run stops at it, nothing sent past it, no receipt without its cards.
    assert.deepEqual([check.requests.at(-1).url, check.requests.filter((r) => r.url === PAY).length, check.outputs.receipts], [PAY, 1, undefined]);
    const cardless = (report) => report.outputs.receipts.flatMap((r) => r.tenders).filter((t) => t.method === 'card').length;
    const signedOut = await go({ site: ca.site.withChange('payments-1.signed-out.html') });
    assert.deepEqual([signedOut.result.outcome, signedOut.outputs.receipts.length, cardless(signedOut)], ['complete', 4, 0]);
    assert.ok(signedOut.logs.includes('Amazon.ca: Your Payments asked to sign in again at its page 1: the receipts come without their cards'), signedOut.logs.join('\n'));
    const missing = await go({ answer: (request) => (request.url === PAY && request.method === 'GET' ? html(page('not-found.html'), 404) : undefined) });
    assert.deepEqual([missing.result.outcome, cardless(missing)], ['complete', 0]);
    assert.ok(missing.logs.includes("Amazon.ca: Your Payments didn't open (HTTP 404) at its page 1: the receipts come without their cards"));
    const changed = await go({ answer: (request) => (request.url === PAY ? html(page('list-empty.html')) : undefined) });
    assert.deepEqual([changed.result.outcome, cardless(changed)], ['complete', 0]);
    assert.ok(changed.logs.includes("Amazon.ca: Your Payments changed: its charges weren't found, the receipts come without their cards"));
    // Its second page down (not a rate limit's answer): the first page's charges kept, the orders charged before it without their cards.
    const second = await go({ answer: (request) => (request.url === PAY && request.method === 'POST' ? html('<html></html>', 500) : undefined) });
    assert.equal(second.result.outcome, 'complete');
    assert.ok(second.logs.includes("Amazon.ca: Your Payments didn't open (HTTP 500) at its page 2: the charges before it are left out"));
    assert.ok(second.logs.includes('Amazon.ca: 2 orders had no charge in Your Payments: their receipts come without their cards'));
    assert.equal(cardless(second), 3);
  });

  test(`${name}'s code: HTTP 429 or 503 on Your Payments' first or a later page (a rate limit, ADR-1185): busy, stopped at once, nothing kept, never complete without the cards`, async () => {
    const BUSY = ['failed', 'Amazon.ca is busy or limiting requests: try later'];
    const PAY = 'https://www.amazon.ca/cpe/yourpayments/transactions';
    const pays = (report) => report.requests.filter((r) => r.url === PAY).map((r) => r.method);
    for (const status of [429, 503]) {
      // Its first page (a GET): the orders were read, none kept; nothing asked after it.
      const first = await go({ answer: (request) => (request.url === PAY ? html('<html><body>Synthetic.</body></html>', status, { 'retry-after': '30' }) : undefined) });
      assert.deepEqual([outcome(first), first.outputs.receipts, pays(first), first.requests.at(-1).url], [BUSY, undefined, ['GET'], PAY], `${status}`);
      assert.deepEqual(first.logs, [`Amazon.ca: Your Payments answered HTTP ${status}, Retry-After 30 at its page 1: the 4 orders read are left out`]);
      // Its next page (the page's form, POSTed): the first page's charges not kept either.
      const later = await go({ answer: (request) => (request.url === PAY && request.method === 'POST' ? html('<html></html>', status) : undefined) });
      assert.deepEqual([outcome(later), later.outputs.receipts, pays(later), later.requests.at(-1).method], [BUSY, undefined, ['GET', 'POST'], 'POST'], `${status}`);
      assert.deepEqual(later.logs, [`Amazon.ca: Your Payments answered HTTP ${status} at its page 2: the 4 orders read are left out`]);
    }
  });

  test(`${name}'s code: an order list Amazon answers without its orders once Your Payments' next pages were POSTed (amazon.ca, 2026-12-01): every list read before them`, async () => {
    const PAY = 'https://www.amazon.ca/cpe/yourpayments/transactions';
    // The site as it answered live: after a POST of Your Payments, each order list has its year filter and a notice, no order.
    let posted = false;
    const afterPosts = (request) => {
      if (request.url === PAY && request.method === 'POST') posted = true;
      return posted && request.url.startsWith('https://www.amazon.ca/your-orders/orders?') ? html(page('changed/list-2026.ordersless.html')) : undefined;
    };
    const report = await go({ answer: afterPosts });
    // Before this fix Your Payments came first: no order read, "complete" with no receipt.
    assert.deepEqual(expectedOf(report), ca.expected);
    const firstPost = report.requests.findIndex((r) => r.method === 'POST');
    assert.ok(firstPost > 0 && report.requests.slice(firstPost).every((r) => r.url === PAY), report.requests.map((r) => `${r.method} ${r.url}`).join('\n'));
    assert.equal(report.logs.some((l) => l.includes('order lists answered')), false);
  });

  test(`${name}'s code: order lists with their year filter and no order while Your Payments names orders: the page changed, its shape said, never complete with nothing`, async () => {
    const PAY = 'https://www.amazon.ca/cpe/yourpayments/transactions';
    const ordersless = (request) => (request.url.startsWith('https://www.amazon.ca/your-orders/orders?') ? html(page('changed/list-2026.ordersless.html')) : undefined);
    const report = await go({ answer: ordersless });
    assert.deepEqual(outcome(report), ['site_changed', "Amazon.ca's order list showed no order, while Your Payments has 8 charges of 5 orders since the day asked: the list changed, or Amazon answered it without its orders"]);
    assert.equal(report.outputs.receipts, undefined);
    // What the lists answered, counted: no value of the pages.
    assert.deepEqual(report.logs, [
      'Amazon.ca: the order lists answered 2 pages (the first at /your-orders/orders, its title the order list\'s, 1 KB): 0 order cards (0 without an order link), 0 order links, 4 links, the year filter on 2 of them, alert boxes: 0 error, 0 warning, 2 info; shown: 0 error, 0 warning, 2 info, no error heading; inline scripts: 0 (0 with an order number), the order lists in their data: none',
    ]);
    assert.deepEqual(canariesIn(ca.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees', 'amounts']), []);
    assert.deepEqual(report.requests.filter((r) => r.url === PAY).map((r) => r.method), ['GET', 'POST']);
    // Its title another page's, or none, said as such.
    const titled = (title) => (request) => (request.url.startsWith('https://www.amazon.ca/your-orders/orders?')
      ? html(page('changed/list-2026.ordersless.html').replace('<title>Your Orders</title>', title)) : undefined);
    const other = await go({ answer: titled('<title>Example Page</title>') });
    assert.match(other.logs[0], /its title another page's/);
    const none = await go({ answer: titled('') });
    assert.match(none.logs[0], /its title none/);
    // No order in the lists and no charge either: nothing to read, complete.
    const quiet = await go({ answer: (request) => ordersless(request) ?? (request.url === PAY ? html(page('changed/payments-1.signed-out.html')) : undefined) });
    assert.deepEqual([quiet.result.outcome, quiet.outputs.receipts, quiet.logs.some((l) => l.includes('order lists answered'))], ['complete', undefined, false]);
  });

  test(`${name}'s code: an order list whose cards have no order link (Amazon builds them in the browser since 2026-11-30): its orders read from its inline scripts' data, the others' numbers not taken`, async () => {
    const LIST = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026';
    const NEXT = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026&startIndex=10&ref_=ppx_yo2ov_dt_b_pagination_1_2';
    const details = (report) => report.requests.filter((r) => r.url.includes('/order-details?')).map((r) => new URL(r.url).searchParams.get('orderID'));
    const scripted = ca.site.withChange('list-2026.scripted.html').withChange('list-2026-2.scripted.html');
    // The same receipts and requests as the linked pages give; no decoy's number asked for.
    const report = await go({ site: scripted });
    assert.deepEqual(expectedOf(report), ca.expected);
    assert.deepEqual(report.requests.map((r) => r.url), (await go()).requests.map((r) => r.url));
    assert.deepEqual(details(report), ['111-0000001-0000001', '111-0000002-0000002', '111-0000003-0000003', '111-0000005-0000005']);
    assert.ok(report.logs.includes("Amazon.ca: 3 order cards had no order link: their orders were read from their page's data (its inline scripts)"), report.logs.join('\n'));
    assert.deepEqual(canariesIn(ca.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees', 'amounts']), []);
    // The day each was placed from the data (page 2's card shows none, its data in milliseconds): February 11 isn't fetched since 2026-09-04.
    const since = await go({ site: scripted, since: '2026-09-04' });
    assert.deepEqual(details(since), ['111-0000001-0000001', '111-0000002-0000002']);
    assert.deepEqual(since.outputs.receipts.map((r) => r.id), ['amazon_111_0000001_0000001']);
    // A card with its link among cards without: its link, the data's order agreeing with it, the others' from the data.
    const SCRIPTED = page('changed/list-2026.scripted.html');
    const at = (text) => (request) => (request.url === LIST ? html(text) : undefined);
    const mixed = await go({ site: scripted, answer: at(SCRIPTED.replace('<span>$8.43</span>', '<span>$8.43</span><a href="/your-orders/order-details?orderID=111-0000002-0000002">View order details</a>')) });
    assert.deepEqual(expectedOf(mixed), ca.expected);
    assert.ok(mixed.logs.includes("Amazon.ca: 2 order cards had no order link: their orders were read from their page's data (its inline scripts)"), mixed.logs.join('\n'));
    // What the data says must agree with each card: its date (a day apart at most), its order number; else no list fits, a changed site.
    const SITE_CHANGED = ['site_changed', "Amazon.ca's order list changed: its order cards have no order link, and no list of orders in the page's data matches them"];
    const late = SCRIPTED.replaceAll('2026-10-14T18:22:05Z', '2026-10-16T18:22:05Z');
    assert.deepEqual(expectedOf(await go({ site: scripted, answer: at(late) })), ca.expected, 'the list of numbers alone still fits');
    assert.deepEqual(outcome(await go({ site: scripted, answer: at(late.replace(/<script>P\.when[^]*?<\/script>/, '')) })), SITE_CHANGED);
    // The list of numbers in another order than the cards' dated list: the dated one.
    const swapped = SCRIPTED.replace('["111-0000001-0000001", "111-0000002-0000002"]', '["111-0000002-0000002", "111-0000001-0000001"]');
    const sinceSwapped = await go({ site: scripted, since: '2026-09-04', answer: at(swapped) });
    assert.deepEqual(sinceSwapped.outputs.receipts.map((r) => r.id), ['amazon_111_0000001_0000001']);
    const numbered = SCRIPTED.replace('<span>$26.69</span>', '<span>$26.69</span><span>Order # 111-0000005-0000005</span>');
    const wrong = await go({ site: scripted, answer: at(numbered) });
    assert.deepEqual([outcome(wrong), wrong.requests.map((r) => r.url)], [SITE_CHANGED, [LIST]]);
    assert.deepEqual(wrong.logs, ["Amazon.ca: the order lists answered 1 pages (the first at /your-orders/orders, its title the order list's, 4 KB): 2 order cards (2 without an order link), 0 order links, 4 links, the year filter on 1 of them, alert boxes: 1 error, 0 warning, 0 info; shown: 0 error, 0 warning, 0 info, no error heading; inline scripts: 4 (3 with an order number), the order lists in their data: of 2, 1, 2, 3 orders"]);
    // Two lists as long as the cards that disagree: the one whose every order has its day; neither has one, nothing guessed.
    const decoy = '<script type="application/json">{"buyAgain": ["111-9999999-9999981", "111-9999999-9999982"]}</script></body>';
    assert.deepEqual(expectedOf(await go({ site: scripted, answer: at(SCRIPTED.replace('</body>', decoy)) })), ca.expected);
    const undated = SCRIPTED.replace(/<script type="a-state"[^]*?<\/script>/, '').replace('</body>', decoy);
    assert.deepEqual(outcome(await go({ site: scripted, answer: at(undated) })), SITE_CHANGED);
    // The data as an object keyed by order number, inside a JSON string of the data, a time in seconds, a day as the page writes it, an order of several numbers.
    const only = (data) => SCRIPTED.replace(/<script type="a-state"[^]*?<\/script>/, `<script type="a-state">${JSON.stringify(data)}</script>`).replace(/<script>P\.when[^]*?<\/script>/, '');
    const inString = await go({ site: scripted, since: '2026-09-04', answer: at(only({ state: JSON.stringify({ '111-0000001-0000001': { orderDate: 1792000000 }, '111-0000002-0000002': { purchase: { placedDate: 'September 3, 2026' }, shipDate: '2026-09-04' } }) })) });
    assert.deepEqual(details(inString), ['111-0000001-0000001', '111-0000002-0000002']);
    const deep = JSON.parse(`${'['.repeat(45)}"111-9999999-9999985"${']'.repeat(45)}`);
    const several = await go({ site: scripted, answer: at(only({ cards: [{ orderId: '111-0000001-0000001', parentOrderId: '111-0000005-0000005' }, { order: { orderId: '111-0000002-0000002' } }], other: [{ a: '111-9999999-9999983', b: '111-9999999-9999984' }, { a: 1 }, null], none: {}, flat: [], deep })) });
    assert.deepEqual(expectedOf(several), ca.expected);
    // A script whose JSON doesn't close, a bracket that closes wrong, JavaScript that isn't JSON: no list in them.
    const broken = await go({ site: scripted, answer: at(SCRIPTED.replace(/<script type="a-state"[^]*?<\/script>/, '<script>var a = {"x": ["111-9999999-9999986"}; var b = {"y": "111-9999999-9999987"; var c = [\'111-9999999-9999988\'];</script>').replace(/<script>P\.when[^]*?<\/script>/, '')) });
    assert.deepEqual(outcome(broken), SITE_CHANGED);
    assert.match(broken.logs[0], /inline scripts: 3 \(2 with an order number\), the order lists in their data: of 3 orders$/);
    // Its next page answered so: the first page's orders aren't read either.
    const second = await go({ answer: (request) => (request.url === NEXT ? html(page('changed/list-2026.linkless.html')) : undefined) });
    assert.deepEqual([outcome(second), second.requests.map((r) => r.url), second.outputs.receipts], [SITE_CHANGED, [LIST, NEXT], undefined]);
  });

  test(`${name}'s code: cards without an order link and no order number in the page's data: a changed site, its shape said (counts only), nothing kept`, async () => {
    const LIST = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026';
    const report = await go({ site: ca.site.withChange('list-2026.linkless.html') });
    assert.deepEqual(outcome(report), ['site_changed', "Amazon.ca's order list changed: its order cards have no order link, and no list of orders in the page's data matches them"]);
    assert.deepEqual([report.requests.map((r) => r.url), report.outputs.receipts], [[LIST], undefined]);
    // Counts, and the error box's heading in Amazon's words, its digits dropped; the hidden boxes counted, not shown.
    assert.deepEqual(report.logs, [
      'Amazon.ca: the order lists answered 1 pages (the first at /your-orders/orders, its title the order list\'s, 3 KB): 2 order cards (2 without an order link), 0 order links, 4 links, the year filter on 1 of them, alert boxes: 2 error, 1 warning, 0 info; shown: 1 error, 0 warning, 0 info, error headings: "Synthetic: there was a problem, error"; inline scripts: 1 (0 with an order number), the order lists in their data: none',
    ]);
    assert.deepEqual(canariesIn(ca.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees', 'amounts']), []);
  });

  test(`${name}'s code: an error box is Amazon's notice (live, amazon.ca, 2026-12-01: "Action is required on one or more of your orders."), never busy: the lists and details read as usual, its headings said`, async () => {
    const notice = await go({ site: ca.site.withChange('list-2026.notice.html') });
    assert.deepEqual(expectedOf(notice), ca.expected);
    assert.ok(notice.logs.includes('Amazon.ca: the order lists showed alert boxes (1 error, 0 warning, 0 info, error headings: "Synthetic: Action is required on one or more of your orders."): Amazon\'s notices, read as usual'), notice.logs.join('\n'));
    // On the list's next page too; a long heading cut, each heading once, at most three, digits dropped.
    const NEXT = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026&startIndex=10&ref_=ppx_yo2ov_dt_b_pagination_1_2';
    const heading = (text) => `<div class="a-box a-alert a-alert-error"><div class="a-box-inner a-alert-container"><h4 class="a-alert-heading">${text}</h4></div></div>`;
    const headings = ['Synthetic 1 ', 'Synthetic 2', `Synthetic ${'long '.repeat(20)}`, '42', 'Synthetic other', 'Synthetic fourth'].map(heading).join('');
    const later = await go({ answer: (request) => (request.url === NEXT ? html(page('list-2026-2.html').replace('</body>', `${headings}</body>`)) : undefined) });
    assert.deepEqual(expectedOf(later), ca.expected);
    assert.ok(later.logs.includes(`Amazon.ca: the order lists showed alert boxes (6 error, 0 warning, 0 info, error headings: "Synthetic", "Synthetic${' long'.repeat(10)}…", "Synthetic other"): Amazon's notices, read as usual`), later.logs.join('\n'));
    // An order's details page with one: read, said.
    const details = await go({ site: ca.site.withChange('details-111-0000003-0000003.notice.html') });
    assert.deepEqual(expectedOf(details), ca.expected);
    assert.ok(details.logs.includes('Amazon.ca: 1 orders\' details showed an error box (error headings: "Synthetic: Action is required on this order."): Amazon\'s notices, read as usual'), details.logs.join('\n'));
    const bare = await go({ answer: (request) => (request.url === ONE ? html(page('details-111-0000001-0000001.html').replace('</body>', '<div class="a-alert-error">Synthetic.</div></body>')) : undefined) });
    assert.ok(bare.logs.includes("Amazon.ca: 1 orders' details showed an error box (no error heading): Amazon's notices, read as usual"), bare.logs.join('\n'));
    for (const report of [notice, later, details]) assert.deepEqual(canariesIn(ca.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees', 'amounts']), []);
  });

  test(`${name}'s code: an order's details page whose date, items and summary are only in its inline scripts' data: read from it, the same receipt, its decoys not taken`, async () => {
    const TWO = 'https://www.amazon.ca/your-orders/order-details?orderID=111-0000002-0000002';
    const report = await go({ site: ca.site.withChange('details-111-0000002-0000002.scripted.html') });
    assert.deepEqual(expectedOf(report), ca.expected);
    assert.ok(report.logs.includes("Amazon.ca: 1 orders' details pages lacked their date, items or summary: those were read from the page's data (its inline scripts)"), report.logs.join('\n'));
    const SCRIPTED = page('changed/details-111-0000002-0000002.scripted.html');
    const at = (text) => (request) => (request.url === TWO ? html(text) : undefined);
    const two = (r) => r.outputs.receipts?.find((x) => x.id === 'amazon_111_0000002_0000002');
    // Amounts as numbers, or as `{ value }` without a currency, a quantity as text: what each says.
    const numbers = await go({ answer: at(SCRIPTED.replace('{"amount": 11.99, "currencyCode": "CAD"}', '{"value": "11.99"}').replace('"quantity": 1', '"quantity": "2"').replace('{"displayString": "$8.43"}', '8.43')) });
    // Two at 11.99 don't make its subtotal of 11.99: they share it, as on a page.
    assert.deepEqual([two(numbers).lines[0].quantity, two(numbers).lines[0].amount, two(numbers).lines[0].unit_price, two(numbers).amount_charged], ['2', '11.99', null, '8.43']);
    // Not in its data either (no order of this number, or no date or item in it): left out, as a page it can't read.
    const gone = await go({ answer: at(SCRIPTED.replaceAll('111-0000002-0000002', '111-9999999-9999989')) });
    assert.deepEqual([gone.result.outcome, two(gone)], ['partial', undefined]);
    const dateless = await go({ answer: at(SCRIPTED.replace('"orderPlacedDate": "2026-09-03T16:05:00Z", ', '')) });
    assert.deepEqual([dateless.result.outcome, two(dateless)], ['partial', undefined]);
    const itemless = await go({ answer: at(SCRIPTED.replace(/"items": \[.*?\}\], /, '"items": [], ')) });
    assert.deepEqual([itemless.result.outcome, two(itemless)], ['partial', undefined]);
    // An item without a name (left out, said), rows it can't read and arrays of other things (not taken): the same receipt.
    const odd = await go({ answer: at(SCRIPTED.replace('"imageUrl": "https://m.media-amazon.example/images/I/B0SYNTH003.jpg"}', '"imageUrl": "https://m.media-amazon.example/images/I/B0SYNTH003.jpg"}, {"asin": "B0SYNTH004", "title": 7, "price": "$1.00"}').replace('"charges": [', '"odd": [{"label": "Odd", "amount": [1]}, {"label": "Grand Total", "amount": {"amount": null}}], "charges": [').replace('"orderPlacedDate"', '"rows": [null], "flags": [1], "orderPlacedDate"')) });
    assert.deepEqual(expectedOf(odd), ca.expected);
    assert.ok(odd.logs.includes("Amazon.ca: 1 items had no name or price on their order's page: left out of their receipt"), odd.logs.join('\n'));
    // Its markup's own rows when it has them, its data's items: both.
    const rows = page('details-111-0000002-0000002.html').match(/<div data-component="chargeSummary">[^]*?<\/ul><\/div><\/div>/)[0];
    const rowsInMarkup = await go({ answer: at(SCRIPTED.replace('<div data-component="orderCard"', `${rows}<div data-component="orderCard"`)) });
    assert.deepEqual(expectedOf(rowsInMarkup), ca.expected);
  });

  test(`${name}'s code: HTTP 429 or 503 on an order list or an order's details (a rate limit, ADR-1185): busy, stopped at once, nothing kept, its Retry-After said, never waited on`, async () => {
    const BUSY = ['failed', 'Amazon.ca is busy or limiting requests: try later'];
    const LIST = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026';
    const NEXT = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026&startIndex=10&ref_=ppx_yo2ov_dt_b_pagination_1_2';
    const THREE = 'https://www.amazon.ca/your-orders/order-details?orderID=111-0000003-0000003';
    const urls = (report) => report.requests.map((r) => r.url);
    const at = (url, status, headers) => (request) => (request.url === url ? html('<html><body>Synthetic.</body></html>', status, headers) : undefined);
    for (const status of [429, 503]) {
      // The first list: nothing more asked, nothing kept, never a changed site.
      const first = await go({ answer: at(LIST, status, { 'retry-after': '120' }) });
      assert.deepEqual([outcome(first), urls(first), first.outputs.receipts], [BUSY, [LIST], undefined], `${status}`);
      assert.deepEqual(first.logs, [`Amazon.ca: the order list of 2026 answered HTTP ${status}, Retry-After 120`]);
      // Its next page: the first page's orders aren't read either.
      const next = await go({ answer: at(NEXT, status) });
      assert.deepEqual([outcome(next), urls(next), next.outputs.receipts, next.logs], [BUSY, [LIST, NEXT], undefined, [`Amazon.ca: the order list of 2026 answered HTTP ${status}`]], `${status}`);
      // An order's details: the orders read before it left out, Your Payments not reached.
      const details = await go({ answer: at(THREE, status, { 'retry-after': 'Tue, 01 Dec 2026 12:00:00 GMT' }) });
      assert.deepEqual([outcome(details), urls(details).at(-1), details.outputs.receipts], [BUSY, THREE, undefined], `${status}`);
      assert.equal(details.requests.some((r) => r.url.includes('yourpayments')), false);
      assert.deepEqual(details.logs, [`Amazon.ca: order 3 of 5's details answered HTTP ${status}, Retry-After Tue, 01 Dec 2026 12:00:00 GMT: the 2 orders read before it are left out`]);
      // Each page asked once: no request after the answer, so nothing waited on or asked again.
      for (const report of [first, next, details]) assert.equal(new Set(urls(report)).size, urls(report).length);
    }
    // A Retry-After cut to 40 printable characters.
    const long = await go({ answer: at(LIST, 429, { 'retry-after': `\u0007${'9'.repeat(60)}` }) });
    assert.deepEqual(long.logs, [`Amazon.ca: the order list of 2026 answered HTTP 429, Retry-After ${'9'.repeat(40)}`]);
    // Another 4xx or 5xx keeps its outcome: a details page that didn't open is an order left out.
    const gone = await go({ answer: at(THREE, 500) });
    assert.equal(gone.result.outcome, 'partial');
    assert.ok(gone.logs.includes("Amazon.ca: order 3 of 5 couldn't be read (HTTP 500): left out"), gone.logs.join('\n'));
  });

  test(`${name}'s code: Your Payments' odd charges: unread, another method, more than a receipt holds, past its last page`, async () => {
    const PAY = 'https://www.amazon.ca/cpe/yourpayments/transactions';
    const first = page('payments-1.html');
    const one = (report) => report.outputs.receipts.find((r) => r.id === 'amazon_111_0000001_0000001');
    const two = (report) => report.outputs.receipts.find((r) => r.id === 'amazon_111_0000002_0000002');
    // A charge without its amount, another without its order; a wallet that names no card brand.
    const odd = await go({ answer: (request) => (request.url === PAY && request.method === 'GET'
      ? html(first.replace('-$9.99', '').replace('Refund: Order #111-0000003-0000003', 'Refund').replace('href="https://www.amazon.ca/gp/css/summary/edit.html?orderID=111-0000003-0000003"', 'href="#"')
        .replace('Mastercard ****5555', 'Example Wallet ****5555')) : undefined) });
    assert.ok(odd.logs.includes("Amazon.ca: 2 charges in Your Payments couldn't be read: left out"), odd.logs.join('\n'));
    // A wallet's charge has its day, as a card's.
    assert.deepEqual(two(odd).tenders[1], { method: 'other', card_brand: 'EXAMPLE WALLET', card_last4: '5555', amount: '8.43', paid_on: '2026-09-04' });
    // A charge more than a year from its order's day has none (the format's: within 366 days).
    const late = await go({ answer: (request) => (request.url === PAY && request.method === 'POST' ? html(page('payments-2.html').replace('July 5, 2025', 'July 6, 2026')) : undefined) });
    const lateFive = late.outputs.receipts.find((r) => r.id === 'amazon_111_0000005_0000005').tenders;
    assert.deepEqual(lateFive, [{ method: 'card', card_brand: 'VISA', card_last4: '4444', amount: '11.55' }]);
    // Every page the first one again, past the last page read: each card's charges summed, what they make not what was charged.
    const endless = await go({ since: null, answer: (request) => (request.url === PAY ? html(first) : undefined) });
    assert.equal(endless.requests.filter((r) => r.url === PAY).length, 100);
    assert.ok(endless.logs.includes('Amazon.ca: Your Payments has more than 100 pages: the charges before them are left out'));
    // Summed, a card's charges have no one day.
    assert.deepEqual(one(endless).tenders, [{ method: 'card', card_brand: 'VISA', card_last4: '4444', amount: '2669.00' }]);
    assert.ok(endless.logs.includes('Amazon.ca: 2 orders had more charges than a receipt holds: each card\'s charges are summed into one tender'));
    assert.ok(endless.logs.includes("Amazon.ca: 2 orders' charges in Your Payments don't make what their summary says was charged: both kept, for Il Conto to flag"));
    runtime.receiptsFile('amazon.ca', endless.outputs.receipts, '2026-11-20T12:00:00Z');
  });

  test(`${name}'s code: the summary is the truth: a subtotal the items don't make, VAT only in the total, a promotion after it`, async () => {
    const li = (label, amount) => `<li><span class="a-list-item"><div class="a-row od-line-item-row"><div class="a-column a-span7"><span><span>${label}:</span></span></div><div class="a-column a-span5"><span>${amount}</span></div></div></span></li>`;
    const summary = (rows) => (request) => (request.url === ONE ? html(page('details-111-0000001-0000001.html').replace(/<ul class="a-unordered-list a-nostyle">[\s\S]*?<\/ul>/, `<ul class="a-unordered-list a-nostyle">${rows.map(([l, a]) => li(l, a)).join('')}</ul>`)) : undefined);
    const one = (report) => report.outputs.receipts.find((r) => r.id === 'amazon_111_0000001_0000001');
    // The summary's own tenders (the cards are Your Payments').
    const shape = (r) => [r.lines.map((l) => [l.kind, l.amount, l.unit_price ?? null]), r.subtotal, r.taxes.map((t) => [t.label, t.amount]), r.total, r.amount_charged, r.tenders.filter((t) => t.method !== 'card').map((t) => [t.method, t.amount])];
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
    // Outside Europe, a tax beside lines that don't make the total before it is no tax in the prices: left out, as before.
    const off = await run({ ...ca, source: copy.source, file: copy.file }, { answer: summary([['Item(s) Subtotal', '$27.97'], ['Total before tax', '$25.00'], ['Estimated GST/HST', '$1.25'], ['Grand Total', '$26.25']]) });
    assert.deepEqual([one(off).taxes, one(off).total], [[], '27.97']);
    // Items shown at nothing don't take a share of a subtotal.
    const free = await run({ ...ca, source: copy.source, file: copy.file }, { answer: (request) => (request.url === ONE ? html(page('details-111-0000001-0000001.html').replaceAll('$6.49', '$0.00').replaceAll('$14.99', '$0.00')) : undefined) });
    assert.deepEqual(one(free).lines.slice(0, 2).map((l) => l.amount), ['0.00', '0.00']);
  });
}
