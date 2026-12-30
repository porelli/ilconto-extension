// Il Conto extension: the checks every Amazon store's adapter passes on its
// synthetic pages (adapters/amazon-*, one code for every store, ADR-1004).
// Each store's own test file names its adapter and what its two orders give.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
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

  test(`${a.manifest.name}: its lists opened in the run's tab (a fetch of one gets cards without their order links since 2026-11-30), details and Your Payments fetched, with the account notice, and a list opened without its links`, async () => {
    const name = a.manifest.name;
    const report = await run(a);
    const kinds = report.requests.map((r) => [new URL(r.url).pathname, Boolean(r.navigation)]);
    // Every order list a page of the tab, never a fetch; every details page and Your Payments a fetch.
    assert.ok(kinds.filter(([at]) => at === '/your-orders/orders').every(([, nav]) => nav), JSON.stringify(kinds));
    assert.ok(kinds.filter(([at]) => at !== '/your-orders/orders').every(([, nav]) => !nav), JSON.stringify(kinds));
    assert.ok(kinds.some(([at]) => at === '/your-orders/order-details'));
    // The site as Amazon answers it: a fetch of the list has cards, no order link and no order number.
    const LIST = `${origin}/your-orders/orders?timeFilter=year-2026`;
    const fetched = new TextDecoder().decode(a.site.respond({ method: 'GET', url: LIST, headers: {} }).body);
    const opened = new TextDecoder().decode(a.site.respond({ method: 'GET', url: LIST, headers: {}, navigation: true }).body);
    assert.match(fetched, /order-card/);
    assert.doesNotMatch(fetched, /orderI[Dd]=|\d{3}-\d{7}-\d{7}/);
    assert.match(opened, /order-details\?orderID=/);
    const notice = await run(a, { site: a.site.withChange('list-2026.notice.html') });
    assert.deepEqual(expectedOf(notice), a.expected);
    assert.ok(notice.logs.includes(`${name}: the order lists showed alert boxes (1 error, 0 warning, 0 info, error headings: "Synthetic: Action is required on one or more of your orders."): Amazon's notices, read as usual`), notice.logs.join('\n'));
    const linkless = await run(a, { site: a.site.withChange('list-2026.linkless.html') });
    assert.deepEqual([linkless.result.outcome, linkless.result.reason, linkless.outputs.receipts, linkless.requests.length], ['site_changed', `${name}'s order list changed: its order cards have no order link`, undefined, 1]);
    assert.match(linkless.logs[0], /: 2 order cards \(2 without an order link\), 0 order links, 0 links, .*; cards with a slot id: 0, popovers: 0$/);
    for (const r of [report, notice, linkless]) assert.deepEqual(canariesIn(a.canaries, JSON.stringify([r.logs, r.progress, r.result]), ['holder', 'addresses', 'account_numbers', 'payees']), []);
  });

  test(`${a.manifest.name}: Your Payments listing no charge (recent activity only, live 2026-12-01): said so, its receipts without their cards, the run as it was; a page that isn't Your Payments: changed`, async () => {
    const name = a.manifest.name;
    const PAY = `${origin}/cpe/yourpayments/transactions`;
    // A store whose synthetic Your Payments lists charges has the empty one as a changed page; else it is its Your Payments.
    const variant = path.join(a.site.dir, 'changed', 'payments-1.empty.html');
    const empty = fs.readFileSync(fs.existsSync(variant) ? variant : path.join(a.site.dir, 'payments-1.html'), 'utf8');
    assert.doesNotMatch(empty, /apx-transaction/);
    const html = (text) => ({ status: 200, mediaType: 'text/html', headers: {}, body: new TextEncoder().encode(text) });
    const on = (text) => run(a, { answer: (request) => (request.url === PAY ? html(text) : undefined) });
    const NONE = `${name}: Your Payments lists no charges for this period`;
    const CHANGED = `${name}: Your Payments changed: its charges weren't found, the receipts come without their cards`;
    const cards = (report) => report.outputs.receipts.flatMap((r) => r.tenders).filter((t) => t.method === 'card').length;
    const before = await run(a);
    const report = await on(empty);
    assert.deepEqual([report.result.outcome, report.outputs.receipts.length, cards(report)], [before.result.outcome, before.outputs.receipts.length, 0]);
    assert.ok(report.logs.includes(NONE), report.logs.join('\n'));
    assert.equal(report.logs.some((l) => l.includes('Your Payments changed') || l.includes('no charge in Your Payments')), false, report.logs.join('\n'));
    assert.deepEqual(report.requests.filter((r) => r.url === PAY).map((r) => r.method), ['GET']);
    assert.deepEqual(canariesIn(a.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees']), []);
    // Each sign alone: its title in the store's words, its heading, its form.
    const formless = empty.replace(/<form class="a-spacing-none"[\s\S]*?<\/form>/, '');
    const headless = formless.replace(/<h1[^>]*>[^<]*<\/h1>/, '');
    const untitled = (text) => text.replace(/<title>[^<]*<\/title>/, '<title>Example Page</title>');
    assert.notEqual(formless, empty);
    assert.notEqual(headless, formless);
    assert.ok((await on(headless)).logs.includes(NONE));
    assert.ok((await on(untitled(formless))).logs.includes(NONE));
    assert.ok((await on(untitled(empty.replace(/<h1[^>]*>[^<]*<\/h1>/, '')))).logs.includes(NONE));
    // None of them: not recognisably Your Payments, said as before.
    const other = await on(untitled(headless));
    assert.deepEqual([other.result.outcome, cards(other)], [before.result.outcome, 0]);
    assert.ok(other.logs.includes(CHANGED), other.logs.join('\n'));
    assert.equal(other.logs.includes(NONE), false);
  });

  test(`${a.manifest.name}: the same code as every Amazon store, its own manifest`, () => {
    assert.equal(fs.readFileSync(path.join(a.dir, 'adapter.js'), 'utf8'), fs.readFileSync(path.join(ADAPTERS, 'amazon-ca', 'adapter.js'), 'utf8'));
    assert.deepEqual(a.manifest.hosts, [{ host: `www.${domain}`, purpose: "Your orders: the list of each year, opened in the run's tab, each order's details, invoice menu, printable summary and seller's invoice; Your Payments: each order's charges" }]);
    // Your Payments' next page is the page's own form, a POST that only reads.
    assert.deepEqual([a.manifest.capabilities, a.raw.writes, a.manifest.outputs], [{ navigate: true }, [{ method: 'POST', url: `${origin}/cpe/yourpayments/transactions` }], ['receipts']]);
    assert.equal(a.manifest.version, '1.7.3');
    // Amazon's own file hosts, off the store's domain, which its pages (the sign-in
    // page's among them) draw with, and the sign-in page's encryption script.
    const files = ['scripts', 'styles', 'fonts'];
    assert.deepEqual(a.manifest.third_parties.map((p) => [p.domain, p.may ?? ['scripts']]), [
      ['*.media-amazon.com', files], ['*.ssl-images-amazon.com', files], ['static.siege-amazon.com', ['scripts']],
    ]);
    // Told what Il Conto already has of the store (Il Conto's ADR-1283, ADR-1329).
    assert.deepEqual(a.manifest.known, ['receipts', 'item_details']);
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
    assert.deepEqual([changed.result.outcome, changed.logs], ['site_changed', ['Amazon.ca: the order lists answered 1 pages (the first at /your-orders/orders, its title the order list\'s, 1 KB): 0 order cards (0 without an order link), 0 order links, 0 links, the year filter on 0 of them, alert boxes: 0 error, 0 warning, 0 info; shown: 0 error, 0 warning, 0 info, no error heading; cards with a slot id: 0, popovers: 0']]);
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
    // A title and a seller longer than the format takes, and an image address too: cut, or left out (the seller is its own field, never the department).
    const long = await run({ ...ca, source: copy.source, file: copy.file }, { answer: (request) => (request.url === ONE ? html(page('details-111-0000001-0000001.html')
      .replace('Synthetic Oat Bars, 12 Count</a>', `${'Oat bars è '.repeat(60)}</a>`).replace('Sold by: Amazon.ca', `Sold by: ${'Riverside '.repeat(30)}`)
      .replace('https://m.media-amazon.example/images/I/B0SYNTH001.jpg', `https://m.media-amazon.example/${'x'.repeat(2100)}.jpg`)) : undefined) });
    const line = long.outputs.receipts.find((r) => r.id === 'amazon_111_0000001_0000001').lines[0];
    assert.deepEqual([[...line.description].length, line.description.endsWith('…'), line.product.name === line.description, [...line.seller].length, line.seller.endsWith('…'), line.product.image_url], [500, true, true, 200, true, null]);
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
    assert.equal(changed.logs.includes('Amazon.ca: Your Payments lists no charges for this period'), false);
    // Recognisably Your Payments, listing no charge: said so instead, the receipts as without its cards.
    const empty = await go({ answer: (request) => (request.url === PAY ? html(page('changed/payments-1.empty.html')) : undefined) });
    assert.deepEqual([empty.result.outcome, empty.outputs.receipts.length, cardless(empty)], ['complete', 4, 0]);
    assert.ok(empty.logs.includes('Amazon.ca: Your Payments lists no charges for this period'), empty.logs.join('\n'));
    assert.deepEqual(empty.logs.filter((l) => !changed.logs.includes(l)), ['Amazon.ca: Your Payments lists no charges for this period']);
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
    // After them only Your Payments, and last the product pages (no order list).
    assert.ok(firstPost > 0 && report.requests.slice(firstPost).every((r) => r.url === PAY || r.url.startsWith('https://www.amazon.ca/dp/')), report.requests.map((r) => `${r.method} ${r.url}`).join('\n'));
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
      'Amazon.ca: the order lists answered 2 pages (the first at /your-orders/orders, its title the order list\'s, 1 KB): 0 order cards (0 without an order link), 0 order links, 4 links, the year filter on 2 of them, alert boxes: 0 error, 0 warning, 2 info; shown: 0 error, 0 warning, 2 info, no error heading; cards with a slot id: 0, popovers: 0',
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

  test(`${name}'s code: an order list opened in the tab whose cards have no order link: a changed site, on its first page or its next; one card without its link among others: its order left out, said, partial`, async () => {
    const LIST = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026';
    const NEXT = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026&startIndex=10&ref_=ppx_yo2ov_dt_b_pagination_1_2';
    const SITE_CHANGED = ['site_changed', "Amazon.ca's order list changed: its order cards have no order link"];
    const details = (report) => report.requests.filter((r) => r.url.includes('/order-details?')).map((r) => new URL(r.url).searchParams.get('orderID'));
    // Its next page so: the first page's orders aren't read either.
    const second = await go({ answer: (request) => (request.url === NEXT ? html(page('changed/list-2026.linkless.html')) : undefined) });
    assert.deepEqual([outcome(second), second.requests.map((r) => r.url), second.outputs.receipts], [SITE_CHANGED, [LIST, NEXT], undefined]);
    // The tab answered as a fetch is (cards without links): the same.
    const asFetched = await go({ answer: (request) => (request.url === LIST && request.navigation ? html(page('list-2026.fetched.html')) : undefined) });
    assert.deepEqual(outcome(asFetched), SITE_CHANGED);
    // One card of two without its link: the other read, the run partial, the card said.
    const LINK = /<a class="a-link-normal" href="\/your-orders\/order-details\?orderID=111-0000002-0000002[^"]*">View order details<\/a>\s*<a class="a-link-normal" href="\/your-orders\/invoice\/popover\?orderId=111-0000002-0000002[^"]*">Invoice<\/a>/;
    assert.match(page('list-2026.html'), LINK);
    const one = await go({ answer: (request) => (request.url === LIST ? html(page('list-2026.html').replace(LINK, '')) : undefined) });
    assert.deepEqual(outcome(one), ['partial', '1 of 5 Amazon.ca orders couldn\'t be read']);
    assert.ok(one.logs.includes('Amazon.ca: 1 order cards had no order link: their orders are left out'), one.logs.join('\n'));
    assert.deepEqual(details(one), ['111-0000001-0000001', '111-0000003-0000003', '111-0000005-0000005']);
    assert.deepEqual(canariesIn(ca.canaries, JSON.stringify([one.logs, one.progress, one.result]), ['holder', 'addresses', 'account_numbers', 'payees', 'amounts']), []);
  });

  test(`${name}'s code: cards without an order link: a changed site, its shape said (counts only), nothing kept`, async () => {
    const LIST = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026';
    const report = await go({ site: ca.site.withChange('list-2026.linkless.html') });
    assert.deepEqual(outcome(report), ['site_changed', "Amazon.ca's order list changed: its order cards have no order link"]);
    assert.deepEqual([report.requests.map((r) => r.url), report.outputs.receipts], [[LIST], undefined]);
    // Counts, and the error box's heading in Amazon's words, its digits dropped; the hidden boxes counted, not shown.
    assert.deepEqual(report.logs, [
      'Amazon.ca: the order lists answered 1 pages (the first at /your-orders/orders, its title the order list\'s, 3 KB): 2 order cards (2 without an order link), 0 order links, 4 links, the year filter on 1 of them, alert boxes: 2 error, 1 warning, 0 info; shown: 1 error, 0 warning, 0 info, error headings: "Synthetic: there was a problem, error"; cards with a slot id: 0, popovers: 0',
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

  test(`${name}'s code: a fetched details page without its date, items or summary: it and the ones after it opened in the tab, the same receipts; one incomplete there too, left out`, async () => {
    const TWO = 'https://www.amazon.ca/your-orders/order-details?orderID=111-0000002-0000002';
    const bare = html(page('changed/details-111-0000001-0000001.dateless.html'));
    // Fetched, order 2 comes without its date; opened in the tab, whole.
    const report = await go({ answer: (request) => (request.url === TWO && !request.navigation ? bare : undefined) });
    assert.deepEqual(expectedOf(report), ca.expected);
    const asked = report.requests.filter((r) => r.url.includes('/order-details?')).map((r) => [new URL(r.url).searchParams.get('orderID'), Boolean(r.navigation)]);
    assert.deepEqual(asked, [['111-0000001-0000001', false], ['111-0000002-0000002', false], ['111-0000002-0000002', true], ['111-0000003-0000003', true], ['111-0000005-0000005', true]]);
    assert.ok(report.logs.includes("Amazon.ca: an order's details page came without its date, items or summary when fetched: it and the 2 after it were opened in the tab"), report.logs.join('\n'));
    // Incomplete in the tab too: left out, the run partial.
    const both = await go({ answer: (request) => (request.url === TWO ? bare : undefined) });
    assert.equal(both.result.outcome, 'partial');
    assert.equal(both.outputs.receipts.some((r) => r.id === 'amazon_111_0000002_0000002'), false);
    // A robot check, or a rate limit, on a details page opened in the tab stops the run as on a fetched one.
    const check = await go({ answer: (request) => (request.url === TWO ? (request.navigation ? html(page('changed/details-111-0000003-0000003.check.html')) : bare) : undefined) });
    assert.deepEqual(outcome(check), ['failed', "Amazon asked to confirm it's you (its robot check): open amazon.ca, answer it there, then run it again"]);
    const busy = await go({ answer: (request) => (request.url === TWO ? (request.navigation ? html('<html></html>', 503) : bare) : undefined) });
    assert.deepEqual(outcome(busy), ['failed', 'Amazon.ca is busy or limiting requests: try later']);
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
    // A method that names no card brand is another method, by its last four digits only, never by its words; its charge has its day, as a card's.
    assert.deepEqual(two(odd).tenders[1], { method: 'other', card_brand: null, card_last4: '5555', amount: '8.43', paid_on: '2026-09-04' });
    // A brand is a whole word: a name holding one is none.
    const named = await go({ answer: (request) => (request.url === PAY && request.method === 'GET' ? html(first.replace('Mastercard ****5555', 'Visakh Example ****5555')) : undefined) });
    assert.deepEqual(two(named).tenders[1], { method: 'other', card_brand: null, card_last4: '5555', amount: '8.43', paid_on: '2026-09-04' });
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

  test(`${name}'s code: digital or subscription orders (D01-…, Amazon.com.au's Prime membership, 2026-12-22): each a receipt of what Your Payments shows, its refund one of its own, a card named by its holder sent by its last four digits only`, async () => {
    const PAY = 'https://www.amazon.ca/cpe/yourpayments/transactions';
    const digitalPage = page('changed/payments-1.digital.html');
    const report = await go({ site: ca.site.withChange('payments-1.digital.html') });
    assert.equal(report.result.outcome, 'complete');
    const D = report.outputs.receipts.filter((r) => r.id.startsWith('amazon_D'));
    assert.deepEqual(D.map((r) => [r.id, r.date, r.lines.map((l) => [l.kind, l.description, l.amount, l.item_code]), r.subtotal, r.taxes, r.total, r.amount_charged, r.tenders, r.return_of, r.url]), [
      ['amazon_D01_0000001_0000001', '2026-10-20', [['item', 'Example Prime Membership', '7.49', null]], '7.49', [], '7.49', '7.49',
        [{ method: 'other', card_brand: null, card_last4: '4444', amount: '7.49', paid_on: '2026-10-20' }], null, 'https://www.amazon.ca/gp/css/order-details?orderID=D01%2D0000001%2D0000001'],
      ['amazon_D01_0000002_0000002', '2026-10-20', [['item', 'Digital or subscription order', '3.29', null]], '3.29', [], '3.29', '3.29',
        [{ method: 'card', card_brand: 'MASTERCARD', card_last4: '5555', amount: '3.29', paid_on: '2026-10-20' }], null, 'https://www.amazon.ca/gp/css/order-details?orderID=D01%2D0000002%2D0000002'],
      ['amazon_D01_0000001_0000001_refund_20261102', '2026-11-02', [['return', 'Example Prime Membership', '-7.49', null]], '-7.49', [], '-7.49', '-7.49',
        [{ method: 'other', card_brand: null, card_last4: '4444', amount: '-7.49', paid_on: '2026-11-02' }], 'amazon_D01_0000001_0000001', 'https://www.amazon.ca/gp/css/order-details?orderID=D01%2D0000001%2D0000001'],
    ]);
    // The other orders as before; no details page of a digital order asked for; the receipts pass Il Conto's schema.
    const before = await go();
    assert.deepEqual(report.outputs.receipts.filter((r) => !r.id.startsWith('amazon_D')), before.outputs.receipts);
    assert.equal(report.requests.some((r) => /orderID=D/.test(r.url)), false);
    runtime.receiptsFile('amazon.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
    assert.deepEqual(report.logs.filter((l) => !before.logs.includes(l)), [
      'Amazon.ca: 3 digital/subscription charges sent from Your Payments (1 of them refunds, each a refund receipt of its order): their order\'s details page isn\'t read, so each receipt is Amazon\'s label for it as its one line, without its items or taxes',
      'Amazon.ca: 1 digital/subscription orders had no label in Your Payments: their line says "Digital or subscription order"',
    ]);
    // The holder's name is on the page, never in an output, a log or the progress.
    assert.match(digitalPage, /Juniper Oakhart \*\*\*\*4444/);
    assert.deepEqual(canariesIn(ca.canaries, JSON.stringify(report.outputs), ['holder', 'addresses', 'account_numbers']), []);
    assert.deepEqual(canariesIn(ca.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees']), []);
    assert.equal(scanned(report.outputs).some(hasCardNumber), false);
    // Two refunds on one day: the later one (above on the page, newest first) ends _2.
    const refund = /<div class="a-section a-spacing-base apx-transactions-line-item-component-container">\s*<div class="a-row pmts-portal-component pmts-portal-components-pp-SYNTH-D3[\s\S]*?Example Prime Membership<\/span>\s*<\/div><\/div><\/div>\s*<\/div>\n/.exec(digitalPage)[0];
    const twice = await go({ answer: (request) => (request.url === PAY && request.method === 'GET' ? html(digitalPage.replace(refund, refund + refund.replace('+$7.49', '+$1.00'))) : undefined) });
    assert.deepEqual(twice.outputs.receipts.filter((r) => r.return_of).map((r) => [r.id, r.total]), [['amazon_D01_0000001_0000001_refund_20261102', '-1.00'], ['amazon_D01_0000001_0000001_refund_20261102_2', '-7.49']]);
    // A digital order its list links to: never its details page; one Your Payments doesn't charge, said.
    const NEXT = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026&startIndex=10&ref_=ppx_yo2ov_dt_b_pagination_1_2';
    const links = '<a href="/gp/css/order-details?orderID=D01-0000001-0000001">Synthetic</a><a href="/gp/css/order-details?orderID=D01-0000003-0000003">Synthetic</a>';
    const listed = await go({ site: ca.site.withChange('payments-1.digital.html'), answer: (request) => (request.url === NEXT ? html(page('list-2026-2.html').replace('</body>', `${links}</body>`)) : undefined) });
    assert.deepEqual([listed.result.outcome, listed.outputs.receipts.map((r) => r.id)], ['complete', report.outputs.receipts.map((r) => r.id)]);
    assert.equal(listed.requests.some((r) => /orderID=D/.test(r.url)), false);
    assert.ok(listed.logs.includes("Amazon.ca: 1 digital/subscription orders in the order lists had no charge in Your Payments: left out (their details page isn't read)"), listed.logs.join('\n'));
    // Lists without an order and a Your Payments of digital orders only: no sign of a changed list, its receipts sent.
    const retailless = digitalPage.replace(/href="https:\/\/www\.amazon\.ca\/gp\/css\/summary\/edit\.html\?orderID=111-\d{7}-\d{7}">(Refund: )?Order #111-\d{7}-\d{7}/g, 'href="#">Synthetic');
    const ordersless = await go({ answer: (request) => {
      if (request.url.startsWith('https://www.amazon.ca/your-orders/orders?')) return html(page('changed/list-2026.ordersless.html'));
      if (request.url === PAY) return html(request.method === 'GET' ? retailless : page('payments-3.html'));
      return undefined;
    } });
    assert.deepEqual([ordersless.result.outcome, ordersless.outputs.receipts.map((r) => r.id)], ['complete', D.map((r) => r.id)]);
    runtime.receiptsFile('amazon.ca', ordersless.outputs.receipts, '2026-11-20T12:00:00Z');
  });

  test(`${name}'s code: an alert box Amazon nests in another (Amazon.com.au, 2026-12-22: each counted 4, 8 and 4 times over) is counted once, the outermost`, async () => {
    const nested = (kind, depth) => `<div class="a-box a-alert a-alert-${kind}">${'<div class="a-alert-container a-alert-' + kind + '">'.repeat(depth)}<h4 class="a-alert-heading">Synthetic ${kind}</h4>${'</div>'.repeat(depth)}</div>`;
    const LIST = 'https://www.amazon.ca/your-orders/orders?timeFilter=year-2026';
    const boxes = `${nested('error', 3)}${nested('warning', 7)}<div class="a-box a-alert a-alert-info"><div class="a-alert-warning">${nested('info', 2)}</div></div>`;
    const report = await go({ answer: (request) => (request.url === LIST ? html(page('changed/list-2026.changed.html').replace('</body>', `${boxes}</body>`)) : undefined) });
    assert.equal(report.result.outcome, 'site_changed');
    assert.match(report.logs[0], /alert boxes: 1 error, 1 warning, 1 info; shown: 1 error, 1 warning, 1 info, error headings: "Synthetic error";/);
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

  test(`${name}'s code: each item's department from its product page, once per ASIN, at most 50 pages a run, the newest orders' first; a busy page or the robot check stops them, the run's receipts kept`, async () => {
    const DP = 'https://www.amazon.ca/dp/';
    const dps = (report) => report.requests.filter((r) => r.url.startsWith(DP)).map((r) => r.url.slice(DP.length));
    // 55 more items on order 1, each its own ASIN (61 in all): 50 pages, order 1's first (the newest), 11 without one.
    const source = page('details-111-0000001-0000001.html');
    const start = source.indexOf('<div class="a-fixed-left-grid">');
    const block = source.slice(start, source.indexOf('<div class="a-fixed-left-grid">', start + 1));
    const many = Array.from({ length: 55 }, (_, i) => block.replaceAll('B0SYNTH001', `B0CAP${String(i).padStart(5, '0')}`)).join('');
    const capped = await go({ answer: (request) => (request.url === ONE ? html(source.replace(block, block + many)) : undefined) });
    assert.equal(capped.result.outcome, 'complete');
    assert.equal(dps(capped).length, 50);
    assert.deepEqual(dps(capped).slice(0, 2), ['B0SYNTH001', 'B0CAP00000']);
    assert.ok(capped.logs.includes("Amazon.ca: 11 items have no department: at most 50 product pages are read a run, the newest orders' first"), capped.logs.join('\n'));
    // A product page answered 429: the pages stop there; the receipts come, complete, the rest without a department.
    for (const status of [429, 503]) {
      const busy = await go({ answer: (request) => (request.url === `${DP}B0SYNTH002` ? html('<html></html>', status, { 'retry-after': '9' }) : undefined) });
      assert.deepEqual([busy.result.outcome, dps(busy)], ['complete', ['B0SYNTH001', 'B0SYNTH002']], `${status}`);
      const lines = busy.outputs.receipts.flatMap((r) => r.lines).filter((l) => l.kind === 'item');
      assert.deepEqual(lines.filter((l) => l.department).map((l) => [l.item_code, l.department]), [['B0SYNTH001', 'Home & Kitchen']], `${status}`);
      assert.ok(busy.logs.includes(`Amazon.ca: the product pages stopped (HTTP ${status}, Retry-After 9): 5 items have no department`), busy.logs.join('\n'));
    }
    // The robot check on one: the same, said without its words.
    const checked = await go({ answer: (request) => (request.url === `${DP}B0SYNTH003` ? html('<html><body><form action="/errors/validateCaptcha"></form></body></html>') : undefined) });
    assert.deepEqual([checked.result.outcome, dps(checked)], ['complete', ['B0SYNTH001', 'B0SYNTH002', 'B0SYNTH003']]);
    assert.ok(checked.logs.includes('Amazon.ca: the product pages stopped (the robot check or a sign-in): 4 items have no department'), checked.logs.join('\n'));
  });

  test(`${name}'s code: what Il Conto already has (its known, Il Conto's ADR-1283): a complete order's details and an item's product page with its department aren't read again; an incomplete one is, as one known only by its seller`, async () => {
    const DP = 'https://www.amazon.ca/dp/';
    const dps = (report) => report.requests.filter((r) => r.url.startsWith(DP)).map((r) => r.url.slice(DP.length));
    const details = (report) => report.requests.filter((r) => r.url.includes('/order-details?')).map((r) => new URL(r.url).searchParams.get('orderID'));
    const everything = await go();
    const known = {
      receipts: [
        { store: 'amazon.ca', id: 'amazon_111_0000001_0000001', complete: true, imported_at: '2026-11-01T00:00:00Z' },
        { store: 'amazon.ca', id: 'amazon_111_0000002_0000002', complete: false, imported_at: '2026-11-01T00:00:00Z' },
        // Another store's: never this one's (the runtime holds the adapter to its store).
        { store: 'amazon.com', id: 'amazon_111_0000003_0000003', complete: true, imported_at: '2026-11-01T00:00:00Z' },
      ],
      item_details: [
        { store: 'amazon.ca', code: 'B0SYNTH003', department: true, seller: true, picture: true, since: '2026-11-01T00:00:00Z' },
        { store: 'amazon.ca', code: 'B0SYNTH007', department: false, seller: true, picture: false, since: '2026-11-01T00:00:00Z' },
      ],
    };
    const report = await go({ known });
    assert.equal(report.result.outcome, 'complete');
    assert.deepEqual(report.browser.asked, [['receipts', 'item_details']], 'asked once a run, for what the manifest declares');
    // Order 1 (complete in Il Conto) isn't fetched nor sent; order 2 (incomplete) is, as order 3 (another store's).
    assert.deepEqual(details(report), details(everything).filter((id) => id !== '111-0000001-0000001'));
    assert.deepEqual(report.outputs.receipts.map((r) => r.id), everything.outputs.receipts.map((r) => r.id).filter((id) => id !== 'amazon_111_0000001_0000001'));
    // B0SYNTH003's department is known: its page isn't read, its line without one; B0SYNTH007's only by its seller: read.
    assert.deepEqual(dps(report), dps(everything).filter((asin) => !['B0SYNTH001', 'B0SYNTH002', 'B0SYNTH003'].includes(asin)));
    assert.ok(dps(report).includes('B0SYNTH007'));
    const line = (r, code) => r.outputs.receipts.flatMap((x) => x.lines).find((l) => l.item_code === code);
    assert.deepEqual([line(everything, 'B0SYNTH003').department, line(report, 'B0SYNTH003').department], ['Grocery & Gourmet Food', null]);
    assert.equal(line(report, 'B0SYNTH007').department, 'Books');
    for (const said of ['Amazon.ca: 1 orders Il Conto already has, complete, were not read again', "Amazon.ca: 1 items' departments Il Conto already has: their product pages were not read again"]) {
      assert.ok(report.logs.includes(said), report.logs.join('\n'));
    }
    // Its charges in Your Payments aren't counted as of orders not read.
    assert.deepEqual(report.logs.filter((l) => /charges in Your Payments are of orders not read here/.test(l)), everything.logs.filter((l) => /charges in Your Payments are of orders not read here/.test(l)));
    // Nothing known (a run for files, no Il Conto): every page, as before.
    assert.deepEqual(expectedOf(await go({ known: {} })), ca.expected);
  });

  test(`${name}'s code: a breadcrumb past the format's limits is cut to 8 levels of at most 50 characters, its first level the line's department, and Il Conto's schema takes it`, async () => {
    const level = (text, i) => `<li><span class="a-list-item"><a class="a-link-normal" href="/b/ref=dp_bc_${i}?node=${2000 + i}">\n ${text}\n </a></span></li><li aria-hidden="true" class="a-breadcrumb-divider"><span class="a-list-item">›</span></li>`;
    const levels = ['Électronique & '.repeat(6), '   ', ...Array.from({ length: 11 }, (_, i) => `Level ${i + 2}`)];
    const crumbs = `<html><body><div id="wayfinding-breadcrumbs_feature_div"><ul>${levels.map(level).join('')}</ul></div></body></html>`;
    const long = await go({ answer: (request) => (request.url === 'https://www.amazon.ca/dp/B0SYNTH001' ? html(crumbs) : undefined) });
    assert.equal(long.result.outcome, 'complete');
    const line = long.outputs.receipts.flatMap((r) => r.lines).find((l) => l.item_code === 'B0SYNTH001');
    assert.equal(line.department_path.length, 8);
    assert.ok(line.department_path.every((l) => l.trim() === l && [...l].length >= 1 && [...l].length <= 50), JSON.stringify(line.department_path));
    assert.deepEqual([[...line.department_path[0]].length, line.department_path[0].endsWith('…'), line.department_path[1], line.department_path[7]], [50, true, 'Level 2', 'Level 8']);
    assert.equal(line.department, line.department_path[0]);
    // Every line with a path has its first level as its department, and the receipts pass the pinned schema.
    for (const l of long.outputs.receipts.flatMap((r) => r.lines).filter((l) => l.department_path)) assert.equal(l.department, l.department_path[0]);
    runtime.receiptsFile('amazon.ca', long.outputs.receipts, '2026-11-20T12:00:00Z');
  });

  // The store's own documents (1.7.0, Il Conto's ADR-1431), for a run whose Il Conto keeps them.
  const STORE = 'receipts.store_document';
  const MENU = 'https://www.amazon.ca/your-orders/invoice/popover?orderId=';
  const PRINTABLE = (n) => `https://www.amazon.ca/your-orders/order-details/printable?orderID=111-000000${n}-000000${n}&ref_=ppx_od_dt_b_invoice`;
  const PDF = 'https://www.amazon.ca/documents/download/SYNTHETIC-0001-invoice/invoice.pdf';
  /** A run's `ctx.extension` as the realm gives it to a run whose Il Conto lists `takes`, recording what it keeps. */
  const realm = (takes = [STORE], kept = undefined) => {
    const seen = [];
    const stayed = [];
    return { seen, stayed, extension: { takes, kept, keep: async (value) => { seen.push(JSON.parse(JSON.stringify(value))); }, stay: (url) => { stayed.push(url); } } };
  };
  const later = (report) => report.requests.filter((r) => /\/(invoice\/popover|order-details\/printable|documents\/download)/.test(r.url) || r.url.startsWith('https://invoices.')).map((r) => r.url.replace('https://www.amazon.ca', ''));
  const docOf = (report, n) => report.outputs.receipts.find((r) => r.id === `amazon_111_000000${n}_000000${n}`).document;
  const bytesOf = (d) => Buffer.from(d.data, 'base64');
  const pdf = (size) => ({ status: 200, mediaType: 'application/pdf', headers: {}, body: new Uint8Array(Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(size - 9, 0x20)])) });

  test(`${name}'s code: each order's own document for an Il Conto that keeps it: the seller's invoice (a PDF) when its menu offers one, else the printable order summary saved inert; the newest first, kept as sent`, async () => {
    const { seen, extension } = realm();
    const report = await go({ extension });
    assert.equal(report.result.outcome, 'complete');
    // After the product pages: each order's menu (its link on its details page, a popover's url, or by its number), then its document.
    assert.deepEqual(later(report), [
      '/your-orders/invoice/popover?orderId=111-0000001-0000001&ref_=ppx_hzod_invoice_dt_b', '/documents/download/SYNTHETIC-0001-invoice/invoice.pdf',
      '/your-orders/invoice/popover?orderId=111-0000002-0000002', PRINTABLE(2).replace('https://www.amazon.ca', ''),
      '/your-orders/invoice/popover?orderId=111-0000003-0000003', PRINTABLE(3).replace('https://www.amazon.ca', ''),
      '/your-orders/invoice/popover?orderId=111-0000005-0000005', PRINTABLE(5).replace('https://www.amazon.ca', ''),
    ]);
    assert.ok(report.requests.findIndex((r) => r.url.startsWith(MENU)) > report.requests.findLastIndex((r) => r.url.includes('/dp/')));
    assert.ok(report.requests.every((r) => new URL(r.url).hostname === 'www.amazon.ca'), 'nothing off the store\'s host: the seller\'s invoice elsewhere is never fetched');
    // Order 1: its one seller's invoice, the PDF's bytes as they came.
    const one = docOf(report, 1);
    assert.deepEqual([one.media_type, one.file_name], ['application/pdf', 'amazon_111_0000001_0000001_invoice.pdf']);
    assert.deepEqual(bytesOf(one), fs.readFileSync(path.join(ca.site.dir, 'invoice-111-0000001-0000001.pdf')));
    // Orders 2 (no seller's invoice), 3 (two, one a shipment) and 5 (one on another host): the printable summary.
    for (const n of [2, 3, 5]) {
      const d = docOf(report, n);
      assert.deepEqual([d.media_type, d.file_name], ['text/html', `amazon_111_000000${n}_000000${n}_order_summary.html`]);
      assert.match(bytesOf(d).toString('utf8'), new RegExp(`Order #111-000000${n}-000000${n}`));
    }
    // The format's: a hash of the decoded bytes, base64 with its padding, no line break; Il Conto's schema takes them.
    for (const r of report.outputs.receipts) {
      assert.equal(r.document.sha256, crypto.createHash('sha256').update(bytesOf(r.document)).digest('hex'));
      assert.match(r.document.data, /^[A-Za-z0-9+/]+={0,2}$/);
      assert.equal(Buffer.from(r.document.data, 'base64').toString('base64'), r.document.data);
    }
    runtime.receiptsFile('amazon.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
    // Outside the documents, still no holder, address or card (the documents hold them, as Amazon prints them).
    const bare = report.outputs.receipts.map(({ document: _d, ...r }) => r);
    assert.deepEqual(canariesIn(ca.canaries, JSON.stringify(bare), ['holder', 'addresses', 'account_numbers']), []);
    assert.equal(scanned(bare).some(hasCardNumber), false);
    assert.deepEqual(canariesIn(ca.canaries, JSON.stringify([report.logs, report.progress, report.result]), ['holder', 'addresses', 'account_numbers', 'payees']), []);
    // Everything else as without documents.
    const plain = await go();
    assert.deepEqual(bare, plain.outputs.receipts);
    for (const said of [
      "Amazon.ca: 4 orders have the store's own document: 1 the seller's invoice (a PDF), 3 Amazon's printable order summary (saved without its scripts, forms, links, remote pictures and style sheets)",
      "Amazon.ca: 1 orders have several seller's invoices: their printable order summary, the whole order's, sent instead",
      "Amazon.ca: a seller's invoice was on or led to invoices.seller.example, which this adapter may not reach: its order's printable summary sent instead",
    ]) assert.ok(report.logs.includes(said), report.logs.join('\n'));
    // Kept: the orders sent with theirs, the newest first.
    assert.deepEqual(seen, [{ v: 1, documents: '11100000010000001 11100000020000002 11100000030000003 11100000050000005' }]);
    // The next run (Il Conto took this one): none fetched again.
    const next = realm([STORE], seen[0]);
    const again = await go({ extension: next.extension });
    assert.deepEqual([later(again), again.outputs.receipts.filter((r) => r.document).length], [[], 0]);
    assert.ok(again.logs.includes('Amazon.ca: 4 orders were sent with their document before: not fetched again'), again.logs.join('\n'));
    assert.deepEqual(next.seen, seen);
    // One of them not yet: only it; what was kept but doesn't read is no order.
    const some = await go({ extension: realm([STORE], { v: 1, documents: '11100000010000001 1110000003 x 11100000050000005' }).extension });
    assert.deepEqual(later(some).filter((u) => u.includes('popover')).map((u) => new URL(u, 'https://x').searchParams.get('orderId')), ['111-0000002-0000002', '111-0000003-0000003']);
    const unread = await go({ extension: realm([STORE], { v: 2, documents: '11100000010000001' }).extension });
    assert.equal(unread.outputs.receipts.filter((r) => r.document).length, 4);
    // Without a keep (a runner that keeps nothing): the same documents, nothing kept.
    const unkept = await go({ extension: { takes: [STORE], stay: () => {} } });
    assert.deepEqual(unkept.outputs.receipts, report.outputs.receipts);
  });

  test(`${name}'s code: the saved order summary runs, loads and submits nothing: no script, frame, embed, style sheet, form or field, event handler, data attribute, remote picture or address; its words, inline styles and data: pictures kept`, async () => {
    const report = await go({ extension: realm().extension });
    const saved = bytesOf(docOf(report, 2)).toString('utf8');
    assert.ok(saved.startsWith('<!doctype html>\n<html'), saved.slice(0, 80));
    // UTF-8, and the policy Il Conto serves it with, declared first.
    const head = /^<!doctype html>\n<html lang="en-ca"><head><meta charset="utf-8"><meta ([^>]*)><style>body\{/.exec(saved);
    assert.ok(head, saved.slice(0, 200));
    assert.deepEqual(head[1].match(/[a-z-]+="[^"]*"/g).sort(), ['content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; font-src data:; form-action \'none\'; base-uri \'none\'"', 'http-equiv="Content-Security-Policy"']);
    for (const gone of [/<script/i, /<noscript/i, /<iframe/i, /<object/i, /<link/i, /<base/i, /<form/i, /<input/i, /<button/i, /\son[a-z]+=/i, /\sdata-[a-z-]+=/i, /@import/i, /SYNTHETIC-(tracker|script|csrf|state|refresh|comment|pixel|amazon-logo|bg|h1|table|link|frame|object|sprite|submit|button|more|print|logo)/, /hidden template/, /<!--/, /javascript:/i, /https?:/i, /\s(src|href|action|formaction|background|srcset|imagesrcset|srcdoc|xlink:href)="(?!#|data:image\/)/i]) {
      assert.doesNotMatch(saved, gone);
    }
    // What a person reads is there: the order, its items and total, the address and the card as Amazon prints them.
    for (const kept of ['Final Details for Order #111-0000002-0000002', 'Example USB-C Cable', '$8.43', 'Juniper Oakhart, 100 Example Way', 'Mastercard ending in 4444', 'View order history', 'Print this page for your records.', 'Back to top']) {
      assert.ok(saved.includes(kept), kept);
    }
    // Its inline styles without what they load; a data: picture and a link to the page itself kept.
    assert.match(saved, /<h1 style="color: #c45500; background: none">/);
    assert.match(saved, /background-image: url\("data:image\/png;base64,iVBORw0KGgo="\)/);
    assert.match(saved, /<img src="data:image\/gif;base64,R0lGODlhAQABAAAAACw=" alt="dot">/);
    assert.match(saved, /<a href="#top">Back to top<\/a>/);
    assert.match(saved, /<use href="#local"/);
    assert.doesNotMatch(saved, /Request invoice/, 'a form\'s button goes with its field');
    assert.match(saved, /<table border="1">/);
  });

  test(`${name}'s code: a seller's invoice redirected off the hosts this adapter may reach (the guard blocks the hop, ctx.extension.stay) fails only its fetch: its host said, never its path, the printable summary sent instead, the run complete`, async () => {
    const { stayed, extension } = realm();
    const REDIRECTED = "redirected to invoices.elsewhere.example, a host the adapter doesn't declare";
    const report = await go({ extension, answer: (request) => {
      if (request.url !== PDF) return undefined;
      // Asked to stay before it was fetched, as the runner's ctx.extension.stay is.
      assert.deepEqual(stayed, [PDF]);
      throw Object.assign(new Error(REDIRECTED), { code: 'redirected_away', host: 'invoices.elsewhere.example' });
    } });
    assert.equal(report.result.outcome, 'complete');
    assert.deepEqual(stayed, [PDF], 'only the seller\'s invoice stays');
    const one = docOf(report, 1);
    assert.deepEqual([one.media_type, one.file_name], ['text/html', 'amazon_111_0000001_0000001_order_summary.html']);
    assert.ok(later(report).includes(PRINTABLE(1).replace('https://www.amazon.ca', '')));
    assert.ok(report.logs.includes("Amazon.ca: a seller's invoice was on or led to invoices.elsewhere.example, invoices.seller.example, which this adapter may not reach: its order's printable summary sent instead"), report.logs.join('\n'));
    assert.equal(report.logs.some((l) => /SYNTHETIC-0001|documents\/download|\.pdf/.test(l)), false, 'the host only, never the path');
    assert.ok(report.logs.includes("Amazon.ca: 4 orders have the store's own document: 0 the seller's invoice (a PDF), 4 Amazon's printable order summary (saved without its scripts, forms, links, remote pictures and style sheets)"), report.logs.join('\n'));
    // Another failure of its fetch is the run's, as any fetch's.
    const failed = await go({ extension: realm().extension, answer: (request) => {
      if (request.url === PDF) throw Object.assign(new Error('the request was blocked'), { code: 'request_blocked' });
      return undefined;
    } });
    assert.equal(failed.result.outcome, 'failed');
  });

  test(`${name}'s code: a server without receipts.store_document (an older Il Conto, a run for files, Il Conto's harness): no document fetched or sent, nothing kept`, async () => {
    // A runner without ctx.extension.stay too: no seller's invoice could be fetched safely.
    for (const extension of [undefined, realm([]).extension, realm(['receipts.line_seller']).extension, { takes: 'receipts.store_document' }, { takes: [STORE] }]) {
      const report = await go(extension === undefined ? {} : { extension });
      assert.deepEqual(expectedOf(report), ca.expected);
      assert.deepEqual(later(report), []);
      assert.equal(report.logs.some((l) => /document/.test(l)), false, report.logs.join('\n'));
      if (extension?.keep) assert.equal(extension.keep.length, 1);
    }
    const quiet = realm([]);
    await go({ extension: quiet.extension });
    assert.deepEqual(quiet.seen, []);
  });

  test(`${name}'s code: a document's limits: 10 MiB each (a larger invoice, its summary instead; a larger summary, none), 24 MiB a run (the rest left for the next, said)`, async () => {
    const big = pdf(10 * 1024 * 1024 + 1);
    const large = await go({ extension: realm().extension, answer: (request) => (request.url === PDF ? big : undefined) });
    assert.deepEqual([large.result.outcome, docOf(large, 1).media_type], ['complete', 'text/html']);
    assert.ok(large.logs.includes("Amazon.ca: 1 seller's invoices were larger than a receipt or the run holds (10 MiB each, 24 MiB a run): their order's printable summary sent instead"), large.logs.join('\n'));
    // At 10 MiB exactly, sent.
    const most = await go({ extension: realm().extension, answer: (request) => (request.url === PDF ? pdf(10 * 1024 * 1024) : undefined) });
    assert.equal(bytesOf(docOf(most, 1)).length, 10 * 1024 * 1024);
    // A summary over 10 MiB: no document for its order.
    const huge = `<html><body><h1>Order #111-0000002-0000002</h1><p>${'x'.repeat(10 * 1024 * 1024)}</p></body></html>`;
    const long = await go({ extension: realm().extension, answer: (request) => (request.url === PRINTABLE(2) ? html(huge) : undefined) });
    assert.equal(docOf(long, 2), undefined);
    assert.ok(long.logs.includes('Amazon.ca: 1 documents were larger than a receipt or the run holds (10 MiB each, 24 MiB a run): left out'), long.logs.join('\n'));
    // Each order a seller's invoice of 8 MiB: three make the run's 24 MiB, the fourth is left for the next run.
    const menu = (n) => html(`<ul><li><a href="/documents/download/SYNTHETIC-big-${n}/invoice.pdf">Invoice</a></li></ul>`);
    const eight = pdf(8 * 1024 * 1024);
    const { seen, extension } = realm();
    const full = await go({ extension, answer: (request) => {
      if (request.url.startsWith(MENU)) return menu(new URL(request.url).searchParams.get('orderId'));
      return request.url.includes('/SYNTHETIC-big-') ? eight : undefined;
    } });
    assert.deepEqual(full.outputs.receipts.filter((r) => r.document).map((r) => r.id), ['amazon_111_0000003_0000003', 'amazon_111_0000002_0000002', 'amazon_111_0000001_0000001']);
    assert.ok(full.logs.includes('Amazon.ca: 1 orders come without their document: at most 30 a run (24 MiB), the newest first'), full.logs.join('\n'));
    assert.deepEqual(seen, [{ v: 1, documents: '11100000010000001 11100000020000002 11100000030000003' }]);
  });

  test(`${name}'s code: documents stop at a rate limit or the robot check (the receipts kept, complete), or aren't fetched after the product pages stopped; a menu, invoice or summary that doesn't read leaves its order without one, or with its summary`, async () => {
    const LIMIT = (status) => html('<html></html>', status, { 'retry-after': '7' });
    const CHECK = html('<html><body><form action="/errors/validateCaptcha"></form></body></html>');
    for (const [at, answer, reason, left] of [
      [`${MENU}111-0000002-0000002`, LIMIT(429), 'HTTP 429, Retry-After 7', 3],
      [PDF, LIMIT(503), 'HTTP 503, Retry-After 7', 4],
      [PRINTABLE(3), CHECK, 'the robot check or a sign-in', 2],
    ]) {
      const { seen, extension } = realm();
      const report = await go({ extension, answer: (request) => (request.url === at ? answer : undefined) });
      assert.equal(report.result.outcome, 'complete', at);
      assert.equal(report.outputs.receipts.length, 4);
      assert.equal(report.outputs.receipts.filter((r) => r.document).length, 4 - left, at);
      assert.ok(report.logs.includes(`Amazon.ca: the documents stopped (${reason}): ${left} orders come without theirs`), report.logs.join('\n'));
      assert.equal(report.requests.at(-1).url, at, 'no request after it');
      assert.equal(seen[0].documents.split(' ').filter(Boolean).length, 4 - left);
    }
    // The product pages stopped: no document asked for.
    const stopped = await go({ extension: realm().extension, answer: (request) => (request.url === 'https://www.amazon.ca/dp/B0SYNTH001' ? LIMIT(429) : undefined) });
    assert.deepEqual(later(stopped), []);
    assert.ok(stopped.logs.includes('Amazon.ca: the documents stopped (HTTP 429, Retry-After 7): 4 orders come without theirs'), stopped.logs.join('\n'));
    // A menu that doesn't open, one without a summary, a summary that doesn't open or names another order, an invoice that isn't a PDF.
    const odd = await go({ extension: realm().extension, answer: (request) => {
      if (request.url === PDF) return html('<html><body>Not a PDF</body></html>');
      if (request.url === `${MENU}111-0000002-0000002`) return html('<html></html>', 404);
      if (request.url === `${MENU}111-0000003-0000003`) return html('<ul><li><a href="/gp/help/contact/contact.html">Request invoice</a></li><li><a href="https://www.amazon.ca/your-orders/order-details/printable?orderID=111-0000003-0000003">elsewhere</a></li><li><a href="http://www.amazon.ca/documents/download/x/invoice.pdf">http</a></li><li><a href="https://[">bad</a></li><li><a href="">none</a></li></ul>'.replace('https://www.amazon.ca/your-orders', 'https://smile.amazon.ca/your-orders'));
      if (request.url === PRINTABLE(5)) return html('<html><body><h1>Order #111-0000009-0000009</h1></body></html>');
      return undefined;
    } });
    assert.equal(odd.result.outcome, 'complete');
    assert.deepEqual(odd.outputs.receipts.filter((r) => r.document).map((r) => [r.id, r.document.media_type]), [['amazon_111_0000001_0000001', 'text/html']]);
    for (const said of [
      "Amazon.ca: 1 seller's invoices weren't a PDF when fetched: their order's printable summary sent instead",
      "Amazon.ca: 1 orders' invoice menu didn't open: they come without their document",
      "Amazon.ca: 1 orders' invoice menu offered no printable summary: they come without their document",
      "Amazon.ca: 1 printable order summaries didn't open or didn't name their order: those orders come without their document",
    ]) assert.ok(odd.logs.includes(said), odd.logs.join('\n'));
    const gone = await go({ extension: realm().extension, answer: (request) => (request.url === PRINTABLE(2) ? html('<html></html>', 404) : undefined) });
    assert.equal(docOf(gone, 2), undefined);
    // An invoice menu its details page links elsewhere, or in a popover that doesn't read: asked by the order's number.
    const ONE = 'https://www.amazon.ca/your-orders/order-details?orderID=111-0000001-0000001';
    const TWO = 'https://www.amazon.ca/your-orders/order-details?orderID=111-0000002-0000002';
    const links = await go({ extension: realm().extension, answer: (request) => {
      if (request.url === ONE) return html(page('details-111-0000001-0000001.html').replace('href="/your-orders/invoice/popover?orderId=111-0000001-0000001&amp;ref_=ppx_hzod_invoice_dt_b"', 'href="https://www.amazon.example/your-orders/invoice/popover?orderId=1"'));
      if (request.url === TWO) return html(page('details-111-0000002-0000002.html').replace('"url":"/your-orders', '"url":/your-orders'));
      if (request.url === `${MENU}111-0000001-0000001`) return html(page('invoice-menu-1.html'));
      return undefined;
    } });
    assert.deepEqual(later(links).filter((u) => u.includes('popover')).slice(0, 2), ['/your-orders/invoice/popover?orderId=111-0000001-0000001', '/your-orders/invoice/popover?orderId=111-0000002-0000002']);
    assert.equal(docOf(links, 1).media_type, 'application/pdf');
  });

  // The backfill (1.7.2): what Il Conto has complete without the store's own document (its `document`,
  // `import.known.documents`, Il Conto's ADR-1283 as amended 2026-12-28) is read again for it.
  const rid = (n) => `amazon_111_000000${n}_000000${n}`;
  const had = (n, more = {}) => ({ store: 'amazon.ca', id: rid(n), complete: true, imported_at: '2026-11-01T00:00:00Z', ...more });
  const detailsOf = (report) => report.requests.filter((r) => r.url.includes('/order-details?')).map((r) => new URL(r.url).searchParams.get('orderID').slice(-1));

  test(`${name}'s code: the backfill: a complete order Il Conto has without its document is read again for it, the newest first, and sent as it was with it; one with its document, one sent with it before, or one before the run's days isn't`, async () => {
    const plain = await go();
    // Order 1 owed, 2 has its document, 3 was sent with it before (kept), 4 is before the run's days; 5 is new.
    const known = { receipts: [had(1, { document: false }), had(2, { document: true }), had(3, { document: false }), had(4, { document: false })] };
    const { seen, extension } = realm([STORE], { v: 1, documents: '11100000030000003' });
    const report = await go({ known, extension });
    assert.equal(report.result.outcome, 'complete');
    assert.deepEqual(detailsOf(report), ['1', '5']);
    assert.deepEqual(report.outputs.receipts.map((r) => r.id), [rid(5), rid(1)]);
    // Order 1 as it was, now with its document (Il Conto takes it as `updated`, `changed: ["document"]`).
    const { document, ...bare } = report.outputs.receipts.find((r) => r.id === rid(1));
    assert.deepEqual(bare, plain.outputs.receipts.find((r) => r.id === rid(1)));
    assert.deepEqual([document.media_type, document.file_name], ['application/pdf', 'amazon_111_0000001_0000001_invoice.pdf']);
    runtime.receiptsFile('amazon.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
    for (const said of [
      'Amazon.ca: 2 orders Il Conto already has, complete, were not read again',
      "Amazon.ca: 1 orders Il Conto has without the store's own document were read again for it: 1 sent again with it",
      "Amazon.ca: 1 orders Il Conto has still lack the store's own document: at most 30 a run are read again for it, the newest first, of the days the run reads",
    ]) assert.ok(report.logs.includes(said), report.logs.join('\n'));
    // Its charges are of an order read here.
    assert.equal(report.logs.some((l) => /charges in Your Payments are of orders not read here/.test(l)), plain.logs.some((l) => /charges in Your Payments are of orders not read here/.test(l)));
    // Kept as sent: the next run fetches it no more.
    assert.deepEqual(seen, [{ v: 1, documents: '11100000010000001 11100000050000005 11100000030000003' }]);
    const next = await go({ known, extension: realm([STORE], seen[0]).extension });
    assert.deepEqual(detailsOf(next), ['5']);
    assert.equal(next.logs.some((l) => /without the store's own document/.test(l)), false, next.logs.join('\n'));
    // Order 4, before the run's days, is still owed: a run from an earlier day reads it.
    assert.ok(next.logs.some((l) => l.startsWith('Amazon.ca: 1 orders Il Conto has still lack')), next.logs.join('\n'));
    // Nothing owed: nothing more said.
    const done = await go({ known: { receipts: [had(1, { document: true })] }, extension: realm().extension });
    assert.deepEqual(detailsOf(done), ['2', '3', '5']);
    assert.equal(done.logs.some((l) => /without the store's own document|still lack/.test(l)), false, done.logs.join('\n'));
  });

  test(`${name}'s code: the backfill holds to the run's documents' limits (24 MiB a run here): an order read again whose document didn't fit isn't sent again, and is still owed`, async () => {
    const menu = (n) => html(`<ul><li><a href="/documents/download/SYNTHETIC-big-${n}/invoice.pdf">Invoice</a></li></ul>`);
    const eight = pdf(8 * 1024 * 1024);
    const known = { receipts: [1, 2, 3, 5].map((n) => had(n, { document: false })) };
    const { seen, extension } = realm();
    const report = await go({ known, extension, answer: (request) => {
      if (request.url.startsWith(MENU)) return menu(new URL(request.url).searchParams.get('orderId'));
      return request.url.includes('/SYNTHETIC-big-') ? eight : undefined;
    } });
    assert.equal(report.result.outcome, 'complete');
    assert.deepEqual(detailsOf(report), ['1', '2', '3', '5']);
    // Three make the run's 24 MiB, the newest first; the oldest isn't sent again without it.
    assert.deepEqual(report.outputs.receipts.map((r) => [r.id, Boolean(r.document)]), [[rid(3), true], [rid(2), true], [rid(1), true]]);
    for (const said of [
      "Amazon.ca: 4 orders Il Conto has without the store's own document were read again for it: 3 sent again with it",
      "Amazon.ca: 1 orders Il Conto has still lack the store's own document: at most 30 a run are read again for it, the newest first, of the days the run reads",
      'Amazon.ca: 1 orders come without their document: at most 30 a run (24 MiB), the newest first',
    ]) assert.ok(report.logs.includes(said), report.logs.join('\n'));
    assert.deepEqual(seen, [{ v: 1, documents: '11100000010000001 11100000020000002 11100000030000003' }]);
  });

  test(`${name}'s code: no backfill from an Il Conto that doesn't say whether it keeps a document (an older one), nor for a run whose Il Conto keeps none`, async () => {
    const without = { receipts: [1, 2, 3, 5].map((n) => had(n)) };
    const older = await go({ known: without, extension: realm().extension });
    assert.deepEqual([detailsOf(older), older.outputs.receipts ?? []], [[], []]);
    assert.ok(older.logs.includes('Amazon.ca: 4 orders Il Conto already has, complete, were not read again'), older.logs.join('\n'));
    assert.equal(older.logs.some((l) => /without the store's own document|still lack/.test(l)), false, older.logs.join('\n'));
    // One that says, for a run whose Il Conto takes no document (files, the harness): nothing read again either.
    const owed = { receipts: [1, 2, 3, 5].map((n) => had(n, { document: false })) };
    for (const extension of [undefined, realm([]).extension]) {
      const report = await go(extension === undefined ? { known: owed } : { known: owed, extension });
      assert.deepEqual([detailsOf(report), report.outputs.receipts ?? []], [[], []]);
      assert.equal(report.logs.some((l) => /document/.test(l)), false, report.logs.join('\n'));
    }
  });

  // The older backfill (1.7.3): orders outside the run's days get their document alone, from an Il Conto
  // that takes one (`receipts.document_only`, Il Conto's ADR-1454), a few a run, the newest first.
  const ALONE = 'receipts.document_only';
  const oid = (n) => `222-${String(n).padStart(7, '0')}-${String(n).padStart(7, '0')}`;
  const orid = (n) => `amazon_${oid(n).replaceAll('-', '_')}`;
  const digitsOf = (n) => oid(n).replaceAll('-', '');
  /** Il Conto's older receipts without their document: order `n` bought on day `n` days before 2025-05-31. */
  const old = (n, more = {}) => ({ store: 'amazon.ca', id: orid(n), complete: true, document: false, imported_at: '2025-06-01T00:00:00Z', date: new Date(Date.UTC(2025, 4, 31 - n)).toISOString().slice(0, 10), ...more });
  /** What Amazon answers of an older order: its "Invoice" menu, and its printable summary naming it. */
  const olderPages = (request) => {
    const url = new URL(request.url);
    const id = url.searchParams.get('orderId') ?? url.searchParams.get('orderID');
    if (!id?.startsWith('222-')) return undefined;
    if (url.pathname === '/your-orders/invoice/popover') return html(`<ul><li><a href="/your-orders/order-details/printable?orderID=${id}">Printable Order Summary</a></li></ul>`);
    if (url.pathname === '/your-orders/order-details/printable') return html(`<html><head><title>Order</title></head><body><h1>Order #${id}</h1><p>Synthetic order summary</p></body></html>`);
    return undefined;
  };
  const olderAsked = (report) => report.requests.filter((r) => r.url.includes('orderId=222-')).map((r) => new URL(r.url).searchParams.get('orderId'));

  test(`${name}'s code: the older backfill: orders Il Conto has without their document, outside the run's days, get it alone, at most 10 a run, the newest first, until none is owed`, async () => {
    const plain = await go();
    // Twelve older orders (listed out of order), and order 4, listed before the run's days, newest of them all.
    const receipts = [had(4, { document: false, date: '2025-06-02' }), ...[7, 2, 12, 1, 9, 4, 11, 3, 10, 6, 8, 5].map((n) => old(n))];
    const known = { receipts };
    const { seen, extension } = realm([STORE, ALONE]);
    const report = await go({ known, extension, answer: olderPages });
    assert.equal(report.result.outcome, 'complete');
    // The run's own orders as ever, each with its document.
    assert.deepEqual(detailsOf(report), detailsOf(plain));
    // Order 4's menu first (it isn't there: tried), then the nine newest older ones, each menu then its summary.
    assert.deepEqual(olderAsked(report), [1, 2, 3, 4, 5, 6, 7, 8, 9].map(oid));
    const asked = later(report).filter((u) => u.includes('111-0000004-0000004') || u.includes('222-'));
    assert.equal(asked[0], '/your-orders/invoice/popover?orderId=111-0000004-0000004');
    assert.deepEqual(asked.slice(1, 3), [`/your-orders/invoice/popover?orderId=${oid(1)}`, `/your-orders/order-details/printable?orderID=${oid(1)}`]);
    // Sent after the run's receipts, each as its document alone: the receipt as Il Conto has it.
    const alone = report.outputs.receipts.filter((r) => r.document_only);
    assert.deepEqual(report.outputs.receipts.slice(0, -alone.length).map((r) => r.id), plain.outputs.receipts.map((r) => r.id));
    assert.deepEqual(alone.map((r) => r.id), [1, 2, 3, 4, 5, 6, 7, 8, 9].map(orid));
    for (const entry of alone) {
      assert.deepEqual(Object.keys(entry), ['id', 'document_only', 'document']);
      assert.deepEqual([entry.document_only, entry.document.media_type, entry.document.file_name], [true, 'text/html', `${entry.id}_order_summary.html`]);
    }
    assert.ok(bytesOf(alone[0].document).toString().includes(`Order #${oid(1)}`));
    // The pinned runtime and Il Conto's format take them.
    runtime.receiptsFile('amazon.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
    for (const said of [
      "Amazon.ca: 10 older orders Il Conto has without the store's own document were read for it, the newest first: 9 sent with it alone, their receipts as Il Conto has them",
      "Amazon.ca: 4 orders Il Conto has still lack the store's own document: each run reads it for up to 10 older ones, the newest first, beside those of its own days",
    ]) assert.ok(report.logs.includes(said), report.logs.join('\n'));
    // The run's own documents' words count its own orders alone, as a run without the older backfill says them.
    const own = await go({ known, extension: realm([STORE]).extension, answer: olderPages });
    const words = (r) => r.logs.filter((l) => /have the store's own document:/.test(l));
    assert.equal(words(own).length, 1);
    assert.deepEqual(words(report), words(own));
    // Kept as sent; order 4, tried without it, last in line next run.
    assert.equal(seen.length, 1);
    const sentNow = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(digitsOf);
    assert.deepEqual(seen[0].documents.split(' ').slice(0, 9), sentNow);
    assert.equal(seen[0].tried, '11100000040000004');
    // The next run: the three left, then order 4 again; then nothing owed but order 4.
    const next = await go({ known: { receipts: receipts.map((r) => (sentNow.includes(r.id.slice(7).replaceAll('_', '')) ? { ...r, document: true } : r)) }, extension: realm([STORE, ALONE], seen[0]).extension, answer: olderPages });
    assert.deepEqual(olderAsked(next), [10, 11, 12].map(oid));
    assert.equal(later(next).filter((u) => u.includes('111-0000004-0000004')).length, 1);
    assert.deepEqual(next.outputs.receipts.filter((r) => r.document_only).map((r) => r.id), [10, 11, 12].map(orid));
    assert.ok(next.logs.includes("Amazon.ca: 4 older orders Il Conto has without the store's own document were read for it, the newest first: 3 sent with it alone, their receipts as Il Conto has them"), next.logs.join('\n'));
    assert.ok(next.logs.includes("Amazon.ca: 1 orders Il Conto has still lack the store's own document: each run reads it for up to 10 older ones, the newest first, beside those of its own days"), next.logs.join('\n'));
  });

  test(`${name}'s code: the older backfill stays inside the run's limits: none once the run's own documents took its 24 MiB, and a busy page or the robot check stops it, the run's receipts sent`, async () => {
    const known = { receipts: [1, 2, 3].map((n) => old(n)) };
    // The run's own orders' invoices fill its 24 MiB: no older order is read.
    const menu = (n) => html(`<ul><li><a href="/documents/download/SYNTHETIC-big-${n}/invoice.pdf">Invoice</a></li></ul>`);
    const eight = pdf(8 * 1024 * 1024);
    const full = await go({ known, extension: realm([STORE, ALONE]).extension, answer: (request) => {
      if (request.url.startsWith(`${MENU}111-`)) return menu(new URL(request.url).searchParams.get('orderId'));
      return request.url.includes('/SYNTHETIC-big-') ? eight : olderPages(request);
    } });
    assert.equal(full.result.outcome, 'complete');
    assert.deepEqual(olderAsked(full), []);
    assert.ok(full.logs.includes("Amazon.ca: 3 orders Il Conto has still lack the store's own document: each run reads it for up to 10 older ones, the newest first, beside those of its own days"), full.logs.join('\n'));
    // A rate limit's answer on an older order's menu stops them; what was read is sent, the rest wait.
    const { seen, extension } = realm([STORE, ALONE]);
    const busy = await go({ known, extension, answer: (request) => (request.url.includes(`orderId=${oid(2)}`) ? html('<html></html>', 503) : olderPages(request)) });
    assert.equal(busy.result.outcome, 'complete');
    assert.deepEqual(olderAsked(busy), [1, 2].map(oid));
    assert.deepEqual(busy.outputs.receipts.filter((r) => r.document_only).map((r) => r.id), [orid(1)]);
    assert.ok(busy.logs.some((l) => l.startsWith("Amazon.ca: the older orders' documents stopped (") && l.endsWith('): a later run reads them')), busy.logs.join('\n'));
    assert.deepEqual(seen.at(-1).documents.split(' ')[0], digitsOf(1));
    assert.equal('tried' in seen.at(-1), false);
    // Its run's own documents stopped first (the robot check): none read at all.
    const checked = await go({ known, extension: realm([STORE, ALONE]).extension, answer: (request) => (request.url.startsWith(`${MENU}111-`) ? html(page('list-2026.check.html')) : olderPages(request)) });
    assert.deepEqual(olderAsked(checked), []);
    // With nothing new in the run, the older ones are still read.
    const quiet = await go({ known: { receipts: [...[1, 2, 3, 5].map((n) => had(n, { document: true })), old(1)] }, extension: realm([STORE, ALONE]).extension, answer: olderPages });
    assert.deepEqual([olderAsked(quiet), quiet.outputs.receipts.map((r) => r.id)], [[oid(1)], [orid(1)]]);
  });

  test(`${name}'s code: no older backfill from an Il Conto that doesn't take a receipt's document alone (an older one), nor for a run whose Il Conto keeps no document`, async () => {
    const known = { receipts: [had(4, { document: false }), ...[1, 2].map((n) => old(n))] };
    for (const takes of [[STORE], [ALONE], []]) {
      const { seen, extension } = realm(takes);
      const report = await go({ known, extension, answer: olderPages });
      assert.equal(report.result.outcome, 'complete');
      assert.deepEqual(olderAsked(report), [], String(takes));
      assert.equal(report.outputs.receipts.some((r) => r.document_only), false);
      assert.equal(seen.some((k) => 'tried' in k), false);
      if (takes[0] === STORE) assert.ok(report.logs.includes("Amazon.ca: 3 orders Il Conto has still lack the store's own document: at most 30 a run are read again for it, the newest first, of the days the run reads"), report.logs.join('\n'));
    }
  });
}
