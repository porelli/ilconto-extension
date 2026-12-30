// Il Conto extension: the Amazon adapters' backfills (1.7.2, 1.7.3) the way a run
// gets what Il Conto already has: Il Conto's `GET /api/v1/import/known`
// answer through the runner (runner/runs.js asks it before the run, then
// answers the adapter's `known` from it), over the realm's Host
// (runner/host.js), into the pinned runtime's `ctx.known` and the adapter.
// The adapters' own tests hand the runtime `ctx.known`'s answer; this one
// holds the runner's mapping to what the adapter reads (`document`, dropped
// by 1.0.31's runner, so nothing was ever backfilled), and since 1.7.3 the
// older orders' documents alone (`document` and `date`, for an Il Conto that
// takes `receipts.document_only`).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getDomain } from 'tldts';

import { adapter, run } from './helpers/harness-x4.mjs';
import { load, tick } from './helpers/runner.mjs';
import { fakes, started } from './helpers/runs-world.mjs';

const hosts = load('runner/host.js');
const amazon = adapter('amazon-ca');

const rid = (n) => `amazon_111_000000${n}_000000${n}`;
/** A receipt as Il Conto lists it: with what the runner leaves out (its total). */
const had = (n, more = {}) => ({ store: 'amazon.ca', id: rid(n), complete: true, imported_at: '2026-11-01T00:00:00Z', total: '1.00', ...more });
const detailsOf = (report) => report.requests.filter((r) => r.url.includes('/order-details?')).map((r) => new URL(r.url).searchParams.get('orderID').slice(-1));

/**
 * A run of Amazon.ca's adapter to Il Conto alone, whose Il Conto answers
 * `answer` and keeps the store's documents: the runner's run, its realm's
 * Host relaying `known` to it, the adapter on its synthetic pages. Answers
 * the adapter's report and what the runner asked Il Conto.
 */
async function backfill(answer, { takes = ['receipts.store_document'], pages } = {}) {
  const asked = [];
  const world = fakes({
    bundled: async () => ({ [amazon.manifest.id]: { manifest: amazon.raw, file: `runner/adapters/${amazon.manifest.id}.js`, page: null } }),
    tab: async () => ({ url: 'https://www.amazon.ca/your-orders/orders' }),
    // The registrable domains the background's guard gives (tldts), for the manifest's third parties.
    guardEnv: { registrable: (host) => getDomain(host, { allowPrivateDomains: true }) },
    known: async (manifest, kinds) => {
      asked.push([manifest.id, kinds]);
      return answer;
    },
  });
  const { realm, say, report } = await started(world, { adapter: { kind: 'bundled', id: amazon.manifest.id }, known: true });
  // The realm's Host: each message to the runner, its answer back.
  const relay = hosts.createHost((m) => {
    const before = realm.posted.length;
    realm.onMessage.fire(JSON.stringify(m));
    (async () => {
      for (let i = 0; i < 100 && realm.posted.length === before; i += 1) await tick();
      for (const text of realm.posted.slice(before)) relay.answer(JSON.parse(text));
    })();
  });
  // Order 3 was sent with its document before (kept, ADR-1002 decision 41).
  const extension = { takes, kept: { v: 1, documents: '11100000030000003' }, keep: async () => {}, stay: () => {} };
  const adapted = await run(amazon, { knows: relay.host.known, extension, answer: pages });
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  assert.equal((await report).result.outcome, 'complete');
  return { adapted, asked };
}

test("Amazon.ca's backfill through the runner: what Il Conto has complete without the store's own document (its `document`) reaches ctx.known, so it is read again for it", async () => {
  // Order 1 owed, 2 has its document, 3 was sent with it before, 4 is before the run's days; 5 is new.
  const { adapted, asked } = await backfill({
    stores: ['amazon.ca'],
    receipts: [had(1, { document: false, date: '2026-10-14' }), had(2, { document: true, date: '2026-09-03' }), had(3, { document: false, date: '2026-02-11' }), had(4, { document: false, date: '2025-01-02' })],
    item_details: [],
  });
  assert.deepEqual(asked, [[amazon.manifest.id, ['receipts', 'item_details']]], 'asked once, before the run');
  assert.equal(adapted.result.outcome, 'complete');
  assert.deepEqual(detailsOf(adapted), ['1', '5']);
  // Order 1 sent again, now with its document (the seller's invoice); 5 with its printable summary.
  assert.deepEqual(adapted.outputs.receipts.map((r) => [r.id, r.document?.media_type ?? null]), [[rid(5), 'text/html'], [rid(1), 'application/pdf']]);
  for (const said of [
    'Amazon.ca: 2 orders Il Conto already has, complete, were not read again',
    "Amazon.ca: 1 orders Il Conto has without the store's own document were read again for it: 1 sent again with it",
  ]) assert.ok(adapted.logs.includes(said), adapted.logs.join('\n'));
});

test("Amazon.ca through the runner, from an Il Conto that doesn't say whether it keeps a document (an older one): nothing read again", async () => {
  const { adapted } = await backfill({ stores: ['amazon.ca'], receipts: [1, 2, 3, 4].map((n) => had(n)), item_details: [] });
  assert.equal(adapted.result.outcome, 'complete');
  assert.deepEqual(detailsOf(adapted), ['5']);
  assert.ok(adapted.logs.includes('Amazon.ca: 3 orders Il Conto already has, complete, were not read again'), adapted.logs.join('\n'));
  assert.equal(adapted.logs.some((l) => /without the store's own document|still lack/.test(l)), false, adapted.logs.join('\n'));
});

/** An older order (outside the run's days): its number, and Amazon's menu and printable summary of it. */
const oid = (n) => `222-${String(n).padStart(7, '0')}-${String(n).padStart(7, '0')}`;
const olderPages = (request) => {
  const url = new URL(request.url);
  const id = url.searchParams.get('orderId') ?? url.searchParams.get('orderID');
  if (!id?.startsWith('222-')) return undefined;
  const html = (text) => ({ status: 200, mediaType: 'text/html', headers: {}, body: new TextEncoder().encode(text) });
  if (url.pathname === '/your-orders/invoice/popover') return html(`<ul><li><a href="/your-orders/order-details/printable?orderID=${id}">Printable Order Summary</a></li></ul>`);
  if (url.pathname === '/your-orders/order-details/printable') return html(`<html><body><h1>Order #${id}</h1></body></html>`);
  return undefined;
};

test("Amazon.ca's older backfill through the runner: Il Conto's receipts without their document, outside the run's days, by their `date`, reach ctx.known, so the newest get theirs alone", async () => {
  const older = [3, 1, 2].map((n) => ({ store: 'amazon.ca', id: `amazon_${oid(n).replaceAll('-', '_')}`, complete: true, imported_at: '2025-06-01T00:00:00Z', total: '1.00', document: false, date: `2024-0${4 - n}-01` }));
  const { adapted } = await backfill({ stores: ['amazon.ca'], receipts: [had(1, { document: true }), had(2, { document: true }), ...older], item_details: [] }, { takes: ['receipts.store_document', 'receipts.document_only'], pages: olderPages });
  assert.equal(adapted.result.outcome, 'complete');
  const alone = adapted.outputs.receipts.filter((r) => r.document_only);
  // The newest first, by the day Il Conto has of each.
  assert.deepEqual(alone.map((r) => r.id), [1, 2, 3].map((n) => `amazon_${oid(n).replaceAll('-', '_')}`));
  assert.ok(alone.every((r) => r.document.media_type === 'text/html' && Object.keys(r).length === 3));
  assert.ok(adapted.logs.includes("Amazon.ca: 3 older orders Il Conto has without the store's own document were read for it, the newest first: 3 sent with it alone, their receipts as Il Conto has them"), adapted.logs.join('\n'));
  // From an Il Conto that doesn't take a document alone: none read.
  const { adapted: before } = await backfill({ stores: ['amazon.ca'], receipts: older, item_details: [] }, { pages: olderPages });
  assert.equal(before.outputs.receipts.some((r) => r.document_only), false);
  assert.equal(before.requests.some((r) => r.url.includes('222-')), false);
});
