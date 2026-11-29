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
    ['40002', 'in_store', 'No Frills', '2024-03-02', '14:00'],
    ['70005', 'in_store', 'No Frills', '2026-08-14', '12:05'],
    ['60004', 'online', 'Real Canadian Superstore', '2026-10-05', '19:30'],
    ['50001', 'in_store', 'Loblaws', '2026-11-10', '13:34'],
  ]);
  assert.equal(report.requests.some((r) => r.url.endsWith('/30003')), false);
  // Loblaw's own figures: the No Frills receipt doesn't add up, and is kept so;
  // what the format has no note for is counted in the log.
  assert.deepEqual(report.logs, [
    'Loblaw: 1 of 4 receipts don\'t add up as printed; kept as Loblaw gives them, for Il Conto to flag',
    'Loblaw: 1 lines have no name, code or size in Loblaw\'s order: described as an item without a name',
    'Loblaw: 1 lines have no name in Loblaw\'s order: described by their brand and size, or their article number',
    'Loblaw: 1 items were listed with nothing bought and nothing charged: written as cancelled',
  ]);
});

test('a line without a name, an item not supplied, a count: as the format has them (findings of 2026-11-25)', async () => {
  const { outputs } = await run(loblaw);
  runtime.receiptsFile('pcexpress.ca', outputs.receipts, '2026-11-20T12:00:00-05:00');
  const r = outputs.receipts.find((x) => x.id === '70005');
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
    // Quantity 0 with an amount, or none with no amount, stay as given.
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
    ['item', 'Charged', '0', null], ['item', 'No quantity', null, null],
  ]);
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
});

test('its receipts make a valid ilconto.receipts file, with the lines Loblaw prices give', async () => {
  const { outputs } = await run(loblaw);
  runtime.receiptsFile('pcexpress.ca', outputs.receipts, '2026-11-20T12:00:00-05:00');
  const r = outputs.receipts.find((x) => x.id === '50001');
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
  const online = outputs.receipts.find((x) => x.id === '60004');
  assert.deepEqual(online.lines.map((l) => [l.kind, l.quantity, l.unit ?? null, l.amount, l.product.url]), [
    ['item', '1.5025', 'lb', '2.99', 'https://www.realcanadiansuperstore.ca/p/20333444_LB'],
    ['return', '-1', null, '-7.99', null],
  ]);
  assert.deepEqual(online.lines[0].product.gtins, []);
});

test('GETs of the API only, with the headers the page sends it and no cookie', async () => {
  const { requests } = await run(loblaw);
  assert.equal(requests.length, 5);
  const [auth, key] = [loblaw.setup.page.sent_headers[0].value, loblaw.setup.page.sent_headers[1].value];
  for (const r of requests) {
    assert.equal(r.method, 'GET');
    assert.ok(r.url.startsWith(`${BASE}`));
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
  assert.deepEqual([gone.result.outcome, gone.result.reason], ['partial', '1 of 4 Loblaw receipts couldn\'t be read']);
  assert.ok(gone.logs.includes('Loblaw: receipt 2 of 4 couldn\'t be read (HTTP 200): left out'));
  const failed = await run(loblaw, { answer: only(`${BASE}/50001`, json({}, 500)) });
  assert.deepEqual([failed.result.outcome, failed.outputs.receipts.length], ['partial', 3]);
});

test('without a last import it reads every receipt; an order without an id is skipped', async () => {
  const report = await run(loblaw, { since: null });
  assert.deepEqual(report.outputs.receipts.map((r) => [r.id, r.merchant, r.date]), [
    ['30003', 'Your Independent Grocer', '2023-05-18'], ['40002', 'No Frills', '2024-03-02'],
    ['70005', 'No Frills', '2026-08-14'], ['60004', 'Real Canadian Superstore', '2026-10-05'], ['50001', 'Loblaws', '2026-11-10'],
  ]);
  assert.equal(report.requests.length, 6);
});

test('a receipt bought the day before `since` in the store\'s time is asked for, then left out', async () => {
  // 2026-11-10 13:34 in Toronto: since the 11th, the list's day is close enough to ask.
  const report = await run(loblaw, { since: '2026-11-11', answer: only(BASE, json({ orderHistory: [page('list.json').orderHistory[0]] })) });
  assert.deepEqual([report.result.outcome, report.outputs, report.requests.length], ['complete', {}, 2]);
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
    product: { productName: '  ', upcs: ['00000000', 12345678901234], isWeighted: true, baseUnit: 'g', link: 'p/relative' },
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
  assert.deepEqual([l9.description, l9.gtin, l9.quantity, l9.unit, l9.unit_price, l9.product.url, l9.product.gtins, l9.product.name], ['Item without a name on pcexpress.ca', '00000000', '3', null, null, null, ['00000000', '12345678901234'], null]);
  assert.deepEqual([l10.kind, l10.description, l10.amount], ['fee', 'item environmental fee', '0.05']);
  assert.deepEqual([l11.kind, l11.amount, l12.kind, l12.amount, l12.applies_to], ['return', '-1.25', 'discount', '0.25', 11]);
  assert.deepEqual([second.merchant, second.kind, second.store_name, second.lines[0].quantity, second.lines[0].product.url], ['Loblaw', 'in_store', 'Somewhere', null, null]);
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
});

test('a weighed line in kilograms or pounds as Loblaw gives it, grams as kilograms, another unit without a quantity', async () => {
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
    [null, null, null], [null, null, null], ['1', null, '4.40'],
  ]);
  runtime.receiptsFile('pcexpress.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
});

test('the manifest: its banners\' sites and the API, GETs only, headers read from the page\'s calls to the API', () => {
  const m = loblaw.manifest;
  assert.equal(m.hosts.length, 14);
  assert.ok(m.hosts.every((h) => m.institutions.some((i) => h === `www.${i.domain}` || h === `api.${i.domain}`)));
  assert.deepEqual(m.writes, undefined);
  assert.deepEqual(m.capabilities.capture_header.hosts, ['api.pcexpress.ca']);
  assert.ok(!m.capabilities.capture_header.headers.includes('site-banner'));
  const rules = { hosts: m.hosts, writes: runtime.writeRules(m) };
  assert.throws(() => runtime.checkRequest(rules, 'POST', BASE, {}, '{}'), /isn't a declared write/);
});
