// Il Conto extension: the Costco adapter (adapters/costco, ADR-1004) on its
// synthetic pages, as Il Conto's harness runs adapters.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { adapter, canariesIn, expectedOf, hasCardNumber, run, runtime, scanned } from './helpers/harness-x4.mjs';

const costco = adapter('costco');
const GQL = 'https://ecom-api.costco.com/ebusiness/order/v1/orders/graphql';
const SALE = '21134300501122608181839';
const REFUND = '21134300501122609201000';
const CASH = '21134300501122611151109';
// Two items whose amount folds in a charge Costco doesn't split out (findings of 2026-11-25).
const FOLDED = '21134300501122609051530';
const UNPRICED = 'Costco: 2 lines\' amounts aren\'t their quantity times their unit price (a charge folded in, or a weight): kept with Costco\'s amount, without the unit price';
const json = (value, status = 200) => ({ status, mediaType: 'application/json', body: new TextEncoder().encode(JSON.stringify(value)) });
const sent = (request) => JSON.parse(typeof request.body === 'string' ? request.body : new TextDecoder().decode(request.body));
const receipts = (list) => ({ data: { receiptsWithCounts: { receipts: list } } });
const page = (file) => JSON.parse(fs.readFileSync(path.join(costco.setup.pages, file), 'utf8'));
const detail = (barcode) => page(`detail-${barcode}.json`).data.receiptsWithCounts.receipts[0];

test('Costco gives what its expected.json holds', async () => {
  const report = await run(costco);
  if (process.env.ILCONTO_BLESS === '1') fs.writeFileSync(path.join(costco.dir, 'expected.json'), `${JSON.stringify(expectedOf(report), null, 2)}\n`);
  assert.deepEqual(expectedOf(report), costco.expected);
  assert.equal(report.result.outcome, 'complete');
  // Each barcode once, in order, the one bought before `since` left out.
  assert.deepEqual(report.outputs.receipts.map((r) => [r.id, r.kind, r.date]), [
    [`costco_${SALE}`, 'in_store', '2026-08-18'], [`costco_${FOLDED}`, 'in_store', '2026-09-05'], [`costco_${REFUND}`, 'in_store', '2026-09-20'],
    ['costco_21134300501122610030745', 'fuel', '2026-10-03'], [`costco_${CASH}`, 'in_store', '2026-11-15'],
  ]);
});

test('a receipt\'s id is the one the earlier exporter gave it: costco_ and the transaction barcode, the same every run', async () => {
  const [one, two] = [await run(costco), await run(costco)];
  const ids = (report) => report.outputs.receipts.map((r) => r.id);
  assert.deepEqual(ids(one), ids(two));
  assert.equal(one.outputs.receipts.find((r) => r.date === '2026-08-18').id, 'costco_21134300501122608181839');
  // The content script's scheme (content/costco.js before b5bc2da): `costco_${r.transactionBarcode}`,
  // for any barcode the list gives; one whose id would pass the format's 100 characters is never asked for.
  const answer = (request) => {
    const { variables } = sent(request);
    if (variables.startDate) return json(receipts([{ transactionBarcode: ' A-1 2 ' }, { transactionBarcode: 'x'.repeat(94) }, { transactionBarcode: 'y'.repeat(93) }]));
    return json(receipts([detail(SALE)]));
  };
  const report = await run(costco, { answer });
  assert.deepEqual(ids(report), ['costco_A-1 2', `costco_${'y'.repeat(93)}`]);
  assert.equal(report.requests.some((r) => sent(r).variables.barcode === 'x'.repeat(94)), false);
  runtime.receiptsFile('costco.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');
});

test('its receipts make a valid ilconto.receipts file, each adding up as printed', async () => {
  const { outputs } = await run(costco);
  const file = runtime.receiptsFile('costco.ca', outputs.receipts, '2026-11-20T12:00:00-05:00');
  assert.equal(file.receipts.length, 5);
  for (const r of outputs.receipts) {
    const cents = (v) => Math.round(Number(v) * 100);
    assert.equal(r.lines.reduce((s, l) => s + cents(l.amount), 0), cents(r.subtotal), r.id);
    assert.equal(cents(r.subtotal) + r.taxes.reduce((s, t) => s + cents(t.amount), 0), cents(r.total), r.id);
  }
  const sale = outputs.receipts[0];
  assert.deepEqual(sale.tenders, [{ method: 'card', card_brand: 'MASTERCARD', card_last4: '4444', amount: '28.22' }]);
  assert.deepEqual(sale.taxes.map((t) => [t.code, t.label, t.rate, t.amount]), [['A', 'PST', '7', '0.70'], ['B', 'GST', '5', '0.64']]);
  assert.deepEqual(outputs.receipts[3].lines.map((l) => [l.description, l.quantity ?? null, l.unit ?? null, l.amount]), [['REGULAR 42.315 L', null, null, '70.20']]);
  assert.deepEqual(outputs.receipts[4].tenders.map((t) => [t.method, t.amount]), [['cash', '20.00'], ['cash', '-0.02']]);
  assert.equal(outputs.receipts[4].amount_charged, '19.98');
});

test('an amount that isn\'t quantity times unit price keeps Costco\'s amount, without the unit price', async () => {
  const { outputs, logs } = await run(costco);
  const r = outputs.receipts.find((x) => x.id === `costco_${FOLDED}`);
  // 1 × 10.00 charged 13.00, 1 × 21.99 charged 23.05: Costco gives no split, so none is made.
  assert.deepEqual(r.lines.map((l) => [l.description, l.quantity, l.unit_price ?? null, l.amount]), [
    ['KS PAPER TOWEL 12 ROLLS', '1', null, '13.00'],
    ['AA BATTERIES 48 PK', '1', null, '23.05'],
    ['BANANAS 1.36 KG', '2', '1.99', '3.98'],
  ]);
  assert.deepEqual(logs, [UNPRICED]);
  // Every line left with a unit price multiplies out, as Il Conto checks it (within 2 cents).
  for (const x of outputs.receipts) {
    for (const l of x.lines) {
      if (l.quantity && l.unit_price) assert.ok(Math.abs(Math.round(Number(l.quantity) * Number(l.unit_price) * 100) - Math.abs(Math.round(Number(l.amount) * 100))) <= 2, l.description);
    }
  }
});

test('it asks only for what a receipt holds, through its declared reads', async () => {
  const { requests } = await run(costco);
  assert.equal(requests.length, 7);
  for (const r of requests) {
    assert.deepEqual([r.method, r.url, r.status], ['POST', GQL, 200]);
    assert.doesNotMatch(r.body, /membership|approval|authorization|wallet/i);
    assert.doesNotMatch(sent(r).query, /^\s*(mutation|subscription)/);
    assert.equal(r.headers['costco-x-authorization'], `Bearer ${costco.setup.page.local_storage.idToken}`);
    assert.equal(r.headers['costco.service'], 'restOrders');
  }
  assert.deepEqual(sent(requests[0]).variables, { startDate: '8/01/2026', endDate: '11/20/2026', documentType: 'all', documentSubType: 'all' });
});

test('no membership number, card number, token or person in any output; nothing of the pages in logs or progress', async () => {
  const report = await run(costco);
  const out = JSON.stringify(report.outputs);
  assert.deepEqual(canariesIn(costco.canaries, out, ['holder', 'account_numbers', 'secrets']), []);
  assert.equal(scanned(report.outputs).some(hasCardNumber), false);
  // The pages do hold them, so the check would find them.
  const pages = fs.readdirSync(costco.setup.pages).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(costco.setup.pages, f), 'utf8')).join('\n');
  assert.deepEqual(canariesIn(costco.canaries, pages, ['account_numbers', 'holder']).length, 3);
  assert.ok(pages.includes(costco.canaries.secrets[2]), 'the membership number');
  assert.ok(hasCardNumber(pages));
  assert.deepEqual(canariesIn(costco.canaries, JSON.stringify([report.logs, report.progress, report.result])), []);
});

test('signed out: no token in the page, no request', async () => {
  const report = await run(costco, { page: { local_storage: {} } });
  assert.equal(report.result.outcome, 'signed_out');
  assert.match(report.result.reason, /sign in to costco\.ca/);
  assert.deepEqual(report.requests, []);
});

test('a token already expired when the run starts ends it signed out, asking to open costco.ca; one that says nothing, or not yet, runs', async () => {
  // A JWT's payload, base64url (no padding), and the run's clock (harness.json's today, noon UTC).
  const jwt = (payload) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.SYNTHETIC-sig`;
  const now = Date.parse(`${costco.setup.today}T12:00:00Z`) / 1000;
  const storage = (idToken) => ({ local_storage: { ...costco.setup.page.local_storage, idToken } });

  const expired = await run(costco, { page: storage(jwt({ sub: 'SYNTHETIC', exp: now - 60 })) });
  assert.deepEqual([expired.result.outcome, expired.result.reason], ['signed_out', 'Costco: your sign-in has expired: open or reload costco.ca so it renews your sign-in, then run it again']);
  assert.deepEqual(expired.requests, []);
  const atNow = await run(costco, { page: storage(jwt({ exp: now })) });
  assert.equal(atNow.result.outcome, 'signed_out');

  // Not yet expired, no `exp`, an `exp` that isn't a number, a payload that isn't JSON, no payload at all.
  const answer = (request) => (sent(request).variables.startDate ? json(receipts([])) : undefined);
  for (const token of [jwt({ exp: now + 600 }), jwt({ sub: 'SYNTHETIC' }), jwt({ exp: 'soon' }), jwt('SYNTHETIC'), 'SYNTHETIC.@@.x', 'SYNTHETIC-opaque']) {
    const report = await run(costco, { page: storage(token), answer });
    assert.deepEqual([report.result.outcome, report.requests.length], ['complete', 1], token);
  }
  // The fixture's own token (its payload isn't base64url JSON) runs: expected.json's test.
});

test('a refused call is sent again once the page renewed its token, else ends signed out', async () => {
  const renewed = 'eyJhbGciOiJSUzI1NiJ9.SYNTHETIC-costco-renewed-0a9b8c7d.c2ln';
  let refusals = 1;
  const renewing = (request, browser) => {
    if (refusals > 0 && sent(request).variables.barcode === SALE) {
      refusals--;
      browser.local.idToken = renewed;
      return json({}, 401);
    }
    if (request.headers['costco-x-authorization'] === `Bearer ${renewed}`) {
      return costco.site.respond({ ...request, headers: { ...request.headers, 'costco-x-authorization': `Bearer ${costco.setup.page.local_storage.idToken}` } });
    }
    return undefined;
  };
  const report = await run(costco, { answer: renewing });
  assert.equal(report.result.outcome, 'complete');
  assert.equal(report.outputs.receipts.length, 5);
  assert.equal(report.requests.filter((r) => r.status === 401).length, 1);

  // Not renewed: the same token isn't sent twice.
  const stale = await run(costco, { answer: (request) => (sent(request).variables.barcode === SALE ? json({}, 401) : undefined) });
  assert.equal(stale.result.outcome, 'signed_out');
  assert.match(stale.result.reason, /Costco refused the session/);
  assert.equal(stale.requests.filter((r) => r.status === 401).length, 1);

  // Renewed and still refused.
  const gone = await run(costco, {
    answer: (request, browser) => {
      browser.local.idToken = `${renewed}-${browser.requests.length}`;
      return sent(request).variables.startDate ? json({}, 403) : undefined;
    },
  });
  assert.equal(gone.result.outcome, 'signed_out');
  assert.equal(gone.requests.length, 2);
});

test('the page changed: the list, or a receipt, no longer reads', async () => {
  const list = await run(costco, { site: costco.site.withChange('list-2026.receipts-gone.json') });
  assert.deepEqual([list.result.outcome, list.result.reason], ['site_changed', "Costco's receipts list changed (HTTP 200)"]);
  assert.equal(list.outputs.receipts, undefined);

  const items = await run(costco, { site: costco.site.withChange(`detail-${REFUND}.items-gone.json`) });
  assert.deepEqual([items.result.outcome, items.result.reason], ['partial', '1 of 6 Costco receipts couldn\'t be read']);
  assert.deepEqual(items.logs, ['Costco: receipt 4 of 6 couldn\'t be read (HTTP 200): left out', UNPRICED]);
  assert.equal(items.outputs.receipts.length, 4);

  const notJson = await run(costco, { answer: (request) => (sent(request).variables.barcode === CASH ? { status: 502, mediaType: 'text/html', body: new TextEncoder().encode('<h1>Bad gateway</h1>') } : undefined) });
  assert.deepEqual([notJson.result.outcome, notJson.logs], ['partial', ['Costco: receipt 6 of 6 couldn\'t be read (HTTP 502): left out', UNPRICED]]);

  const uneven = await run(costco, { site: costco.site.withChange(`detail-${CASH}.uneven.json`) });
  assert.equal(uneven.result.outcome, 'complete');
  assert.deepEqual(uneven.logs, ['Costco: 1 of 6 receipts don\'t add up as printed; kept as Costco gives them, for Il Conto to flag', UNPRICED]);
  assert.equal(uneven.outputs.receipts[4].subtotal, '19.99');
});

test('without a last import it reads every year from 2015, a year at a time', async () => {
  const years = [];
  const report = await run(costco, {
    since: null,
    answer: (request) => {
      const { variables } = sent(request);
      if (!variables.startDate) return undefined;
      years.push([variables.startDate, variables.endDate]);
      return variables.startDate === '1/01/2026'
        ? costco.site.respond({ ...request, body: new TextEncoder().encode(JSON.stringify({ ...sent(request), variables: { ...variables, startDate: '8/01/2026' } })) })
        : json(receipts([]));
    },
  });
  assert.equal(years.length, 12);
  assert.deepEqual(years[0], ['1/01/2015', '12/31/2015']);
  assert.deepEqual(years[11], ['1/01/2026', '11/20/2026']);
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(report.outputs.receipts.map((r) => r.date)[0], '2026-07-31');
});

test('nothing to read: no output, complete', async () => {
  const report = await run(costco, { since: '2026-11-21' });
  assert.deepEqual([report.result.outcome, report.outputs, report.requests.length], ['complete', {}, 0]);
  const empty = await run(costco, { answer: (request) => (sent(request).variables.startDate ? json(receipts([])) : undefined) });
  assert.deepEqual([empty.result.outcome, empty.outputs, empty.requests.length], ['complete', {}, 1]);
});

test('every tender, tax flag, saving and line shape Costco gives', async () => {
  const base = detail(SALE);
  const shapes = {
    ...base,
    transactionDate: null,
    transactionDateTime: '2026-08-18T25:99:00',
    warehouseNumber: null,
    warehouseName: '  ',
    warehouseAddress1: null,
    warehouseCity: null,
    warehouseState: null,
    warehousePostalCode: null,
    itemArray: [
      { itemNumber: 11, itemDescription01: null, itemDescription02: null, itemDepartmentNumber: null, unit: 1, amount: 1, taxFlag: '1', itemUnitPriceAmount: 0 },
      { itemNumber: 12, itemDescription01: 'GADGET', unit: 'x', amount: 2, taxFlag: 'Z', itemUnitPriceAmount: 2 },
      { itemNumber: 13, itemDescription01: 'TPD/12', amount: -0.5, taxFlag: null },
      { itemNumber: 14, itemDescription01: '/ 99', amount: -0.25, taxFlag: 'N' },
      { itemNumber: null, itemDescription01: null, amount: 0, taxFlag: '' },
    ],
    subTaxes: { aTaxLegend: 'GST', aTaxAmount: 0.1, aTaxPercent: null, bTaxLegend: 'PST', bTaxAmount: null },
    tenderArray: [
      { tenderTypeName: 'American Express', amountTender: 1, displayAccountNumber: '***1005' },
      { tenderDescription: 'Costco Shop Card', amountTender: 1, displayAccountNumber: '6000 1234' },
      { tenderDescription: 'Credit Card', amountTender: 1, displayAccountNumber: '12' },
      { tenderDescription: 'Visa', amountTender: 1 },
      { tenderDescription: 'Executive Reward', amountTender: 1 },
    ],
  };
  const answer = (request) => {
    const { variables } = sent(request);
    if (variables.startDate) return json(receipts([{ transactionBarcode: SALE }, { transactionBarcode: 'x'.repeat(101) }, {}]));
    return json(receipts([shapes]));
  };
  const report = await run(costco, { answer });
  assert.equal(report.result.outcome, 'complete');
  const [r] = report.outputs.receipts;
  assert.deepEqual([r.date, r.time, r.store_id, r.store_name, r.store_address, r.amount_charged], ['2026-08-18', null, null, null, null, '5.00']);
  assert.deepEqual(r.lines.map((l) => [l.line_no, l.kind, l.item_code, l.description, l.department, l.quantity ?? null, l.unit_price ?? null, l.tax_codes, l.applies_to ?? null]), [
    [1, 'item', '11', '11', null, '1', null, ['A'], null],
    [2, 'item', '12', 'GADGET', null, null, '2.00', ['Z'], null],
    [3, 'discount', '13', 'TPD/12', null, null, null, ['Z'], 2],
    [4, 'discount', '14', '/ 99', null, null, null, [], null],
    [5, 'item', null, 'item', null, null, null, [], null],
  ]);
  assert.deepEqual(r.taxes, [{ code: 'A', label: 'GST', rate: null, amount: '0.10' }]);
  assert.deepEqual(r.tenders.map((t) => [t.method, t.card_brand, t.card_last4]), [
    ['card', 'AMEX', '1005'], ['gift_card', null, null], ['card', null, null], ['card', 'VISA', null], ['other', null, null],
  ]);
  runtime.receiptsFile('costco.ca', report.outputs.receipts, '2026-11-20T12:00:00Z');

  // No date, or no lines: that receipt is left out.
  for (const broken of [{ ...base, transactionDate: null, transactionDateTime: null }, { ...base, itemArray: null }]) {
    const left = await run(costco, { answer: (request) => (sent(request).variables.startDate ? json(receipts([{ transactionBarcode: SALE }])) : json(receipts([broken]))) });
    assert.deepEqual([left.result.outcome, left.result.reason], ['partial', '1 of 1 Costco receipts couldn\'t be read']);
  }
  // No tenders, no tax block, a missing clientID.
  const bare = await run(costco, {
    page: { local_storage: { idToken: costco.setup.page.local_storage.idToken } },
    answer: (request) => (sent(request).variables.startDate ? json(receipts([{ transactionBarcode: SALE }])) : json(receipts([{ ...base, tenderArray: null, subTaxes: null }]))),
  });
  assert.deepEqual([bare.outputs.receipts[0].amount_charged, bare.outputs.receipts[0].taxes, bare.requests[0].headers['costco-x-wcs-clientid']], [null, [], '']);
});

test('the manifest: its hosts, its storage keys, GraphQL queries and the site\'s own token refresh only', () => {
  const m = costco.manifest;
  assert.deepEqual(m.hosts, ['www.costco.ca', 'ecom-api.costco.com', 'signin.costco.com']);
  assert.deepEqual(m.capabilities, { read_storage: { keys: ['idToken', 'clientID'] } });
  assert.deepEqual(runtime.writeRules(m).map((w) => [w.host, w.graphql, w.refresh]), [['ecom-api.costco.com', true, false], ['signin.costco.com', false, true]]);
  const rules = { hosts: m.hosts, writes: runtime.writeRules(m) };
  assert.throws(() => runtime.checkRequest(rules, 'POST', GQL, {}, JSON.stringify({ query: 'mutation { x }' })), /mutation/);
  assert.throws(() => runtime.checkRequest(rules, 'POST', 'https://www.costco.ca/cart', {}, ''), /isn't a declared write/);
  assert.throws(() => runtime.checkRequest(rules, 'GET', 'https://tracker.example/x', {}, undefined), /host/);
});
