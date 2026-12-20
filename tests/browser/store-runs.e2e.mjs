// SPDX-License-Identifier: AGPL-3.0-or-later
// A store's runs to Il Conto in both browsers (ADR-1005, amended 2026-12-19,
// the operator's findings from the user's retest: Amazon.ca read 145 orders,
// said complete two minutes before Il Conto had imported them; and its first
// export in a new browser read its whole history), on Il Conto's synthetic
// Example Store against the stand-in Il Conto on this computer:
// - "Just this once" on the store's screen in the side panel sends a
//   connected person's run to Il Conto by default (it went to files alone),
//   and says it sends while Il Conto imports slowly, never complete before;
// - a store's first export starts a week before the newest Il Conto has of
//   it, said on its screen before it runs;
// - a run whose sending fails ends failed, never complete, and what it read
//   is kept in this browser: its screen says so, and "Send again" sends the
//   same receipts once Il Conto is back, with no run of the site.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, connect, exportAll, key, screen, serve, signedIn, until } from './exporting.mjs';

const RECEIPTS = '/api/v1/import/receipts';

for (const name of BROWSERS) {
  describe(`a store's runs to Il Conto in ${name}`, { concurrency: false }, () => {
    let world;
    let ilconto;
    let store;
    before(async () => {
      world = await suite(name);
      ilconto = await fakeIlConto();
      world.sites.state.loopback.add(ilconto.port);
      [, , store] = serve(world);
      await signedIn(world, store);
      await connect(world, ilconto);
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    /** Export all's boxes (where a screen's Export sends too): To Il Conto, not files. */
    const TO_ILCONTO = "(() => { const i = document.getElementById('be-to-ilconto'); if (!i.checked) i.click(); const f = document.getElementById('be-to-files'); if (f.checked) f.click(); return i.checked && !f.checked; })()";

    test('"Just this once" on the store\'s screen in the side panel: to Il Conto as Export all\'s boxes say, its receipts there', async () => {
      // Il Conto has the store's orders since 2026-10-08: its run reads from a week before (the synthetic site's day).
      ilconto.known = { receipts: [{ store: 'store.example', id: 'R-SYNTHETIC-OLD', complete: true, imported_at: '2026-10-08T10:00:00Z' }] };
      const panel = await world.browser.page('sidepanel/panel.html');
      const tab = await world.browser.open(store.setup.page.url);
      try {
        await screen(world, panel, key(store));
        assert.equal(await until(() => world.browser.evaluate(panel, "Boolean(document.getElementById('be-screen-once'))")), true);
        // Export all's boxes say To Il Conto, not files: its screen says so.
        await until(() => world.browser.evaluate(panel, TO_ILCONTO));
        assert.equal(await until(() => world.browser.evaluate(panel, "document.querySelector('#be-now .be-screen-goes').textContent === 'It goes to your Il Conto, as Export all sends.'")), true);
        const sent = ilconto.sent(RECEIPTS).length;
        // Il Conto imports slowly (145 receipts took it two minutes, 2026-12-19): the run says it sends, never complete.
        let release;
        ilconto.holding.set(RECEIPTS, new Promise((resolve) => { release = resolve; }));
        assert.equal(await world.browser.evaluate(panel, "(() => { document.getElementById('be-screen-once').click(); return true; })()"), true);
        const sending = await until(async () => {
          const state = await action(world, { action: 'export-state' });
          return state.results.length === 1 && state.results[0].reading && state.results[0].reading.sending === true && state;
        });
        assert.deepEqual([sending.running, sending.results[0].status, sending.results[0].read], [true, 'running', true]);
        assert.match(await until(() => world.browser.evaluate(panel, "(() => { const t = document.getElementById('be-screen-status').textContent; return /sending what it read to Il Conto/.test(t) && t; })()")), /^Now: sending what it read to Il Conto/);
        const exportPage = await world.browser.page('runner/export.html');
        try {
          assert.equal(await until(async () => /Sending to Il Conto…/.test(await world.browser.evaluate(exportPage, "document.getElementById('be-results').textContent"))), true);
          assert.match(await world.browser.evaluate(exportPage, "document.getElementById('be-pinned-now').textContent"), /Now: sending what it read to Il Conto/);
        } finally {
          await world.browser.closeTab(exportPage);
        }
        ilconto.holding.delete(RECEIPTS);
        release();
        const done = await until(async () => {
          const state = await action(world, { action: 'export-state' });
          return !state.running && state.results.length === 1 && state.results[0].status !== 'waiting' && state;
        });
        assert.deepEqual([done.destinations, done.results[0].status, done.results[0].send_error], [{ ilconto: true, files: false }, 'complete', null]);
        assert.equal(ilconto.sent(RECEIPTS).length, sent + 1, 'its receipts reached Il Conto');
        assert.deepEqual(ilconto.sent(RECEIPTS).at(-1).receipts.map((r) => r.id).sort(), store.expected.outputs.receipts.map((r) => r.id).sort());
      } finally {
        await world.browser.closeTab(tab);
        await world.browser.closeTab(panel);
      }
    });

    test("a store's first export starts from what Il Conto has; its sending failing is kept, and Send again sends it", async () => {
      // A new browser's source, no first day chosen: Il Conto has the store's orders since 2026-10-08.
      await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: store.manifest.id }, url: store.setup.page.url });
      let panel = await world.browser.page('sidepanel/panel.html', { window: true });
      /** What the store's screen says it can do now (its start, what it kept), once the panel shows it. */
      const row = () => world.browser.evaluate(panel, `(() => {
        if (document.getElementById('be-source').hidden || IlContoPanelScreens.current !== ${JSON.stringify(key(store))}) return '';
        return document.getElementById('be-now').textContent;
      })()`);
      try {
        // Said on its screen before it runs (going to Il Conto).
        await screen(world, panel, key(store));
        await until(() => world.browser.evaluate(panel, TO_ILCONTO));
        assert.match(await until(async () => /a week before/.test(await row()) && row()), /From Oct 1(, 2026)?, a week before Il Conto last got your Example Store orders/);
        // Il Conto down when its receipts go: failed, not complete, what it read kept.
        ilconto.failing.add(RECEIPTS);
        const sent = ilconto.sent(RECEIPTS).length;
        const state = await exportAll(world, { keys: [key(store)], ilconto: true });
        const [result] = state.results;
        assert.deepEqual([result.status, result.reason, result.read, result.reading.since], ['failed', 'import_failed', true, '2026-10-01']);
        assert.equal(result.unsent.rows, store.expected.outputs.receipts.length);
        const [kept] = (await action(world, { action: 'export-sources' })).filter((s) => s.key === key(store));
        assert.deepEqual([kept.last.ilconto, kept.row.last_run.outcome, kept.unsent.rows], [null, 'failed', store.expected.outputs.receipts.length]);
        // Its screen, in a panel opened again (a browser that stopped its background meanwhile finds it
        // too): kept in this browser, with Send again; pressed once Il Conto is back.
        await world.browser.closeTab(panel);
        panel = await world.browser.page('sidepanel/panel.html', { window: true });
        await screen(world, panel, key(store));
        assert.match(await until(async () => /kept in this browser/.test(await row()) && row()), /Read on .* and kept in this browser: not in Il Conto yet/);
        ilconto.failing.delete(RECEIPTS);
        assert.equal(await world.browser.evaluate(panel, `(() => {
          const b = [...document.querySelectorAll('#be-now button')].find((x) => x.textContent === 'Send Example Store again');
          if (!b) return false;
          b.click();
          return true;
        })()`), true);
        const again = await until(async () => {
          const now = await action(world, { action: 'export-state' });
          return !now.running && now.results[0].status === 'complete' && now;
        });
        // The same receipts, with no run of the site (no day it read from: nothing read).
        assert.deepEqual([again.results[0].unsent, again.results[0].reading.since], [null, null]);
        assert.equal(ilconto.sent(RECEIPTS).length, sent + 1);
        assert.deepEqual(ilconto.sent(RECEIPTS).at(-1).receipts.map((r) => r.id).sort(), store.expected.outputs.receipts.map((r) => r.id).sort());
        const [after] = (await action(world, { action: 'export-sources' })).filter((s) => s.key === key(store));
        assert.deepEqual([after.unsent, after.row.last_run.outcome, Boolean(after.last.ilconto)], [null, 'complete', true]);
        assert.equal(await until(async () => !/kept in this browser/.test(await row())), true);
      } finally {
        await world.browser.closeTab(panel);
      }
    });
  });
}
