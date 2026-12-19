// SPDX-License-Identifier: AGPL-3.0-or-later
// The pinned line of the source Export all runs (the retest of 2026-12-19:
// "Exporting 1 of 1 ... 0 done · 1 to go" for minutes, nothing else), in
// both browsers, with Il Conto's synthetic Example Bank saved as files. Its
// site holds the answer of its first account's transactions until the test
// lets it go, so the run stays on that step:
// - the status region says which source runs, once; under it (no status
//   region: its time changes each second), what the adapter reads now and
//   from which day, the rows it read so far, how long it has been running,
//   and "Go to its tab", which brings the run's own tab to the front;
// - let go, the run ends complete and the lines under it go.
// Every wait is on a condition, none on the clock.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { action, addSources, key, serve, signedIn, until } from './exporting.mjs';

/** The request the test holds: the bank's first account's transactions, which the adapter asks for after its first progress. */
const HELD = 'https://bank.example/api/v2/accounts/chq-1001/transactions';

for (const name of BROWSERS) {
  describe(`the source running, on the pinned line, in ${name}`, { concurrency: false }, () => {
    let world;
    let bank;
    before(async () => {
      world = await suite(name);
      [bank] = serve(world);
      await signedIn(world, bank);
      await addSources(world, [bank]);
    });
    after(async () => {
      await world.close();
    });

    test('what it reads now and since when, the rows read so far, how long it has been running and Go to its tab; gone once it ended', async () => {
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      world.sites.state.pages.set(HELD, async (req, body) => {
        await held;
        return world.sites.state.site.respond(req.method, new URL(HELD), body, req.headers.authorization);
      });
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      const evaluate = (expression) => world.browser.evaluate(panel, expression);
      const tabs = async () => (await world.browser.send({ ilcontoTest: 'tabs' })).value;
      try {
        await until(() => evaluate("!document.getElementById('be-export-all').disabled"));
        await evaluate("(() => { const b = document.getElementById('be-to-ilconto'); if (b.checked) b.click(); const f = document.getElementById('be-to-files'); if (!f.checked) f.click(); HTMLAnchorElement.prototype.click = function () {}; return true; })()");
        await evaluate("document.getElementById('be-export-all').scrollIntoView({ block: 'center' })");
        await world.browser.click(panel, '#be-export-all');

        // Held on its first account: its step, the day it reads from, and the rows it read before it (the balances).
        const read = "(() => { const n = document.getElementById('be-pinned-now'); return n.hidden ? null : [...n.children].map((c) => c.textContent); })()";
        const shown = await until(async () => {
          const lines = await evaluate(read);
          return lines && /rows read so far/.test(lines[1]) && lines;
        });
        assert.equal(await evaluate("document.getElementById('be-pinned-text').textContent"), 'Exporting 1 of 1: Example Bank');
        assert.match(shown[0], new RegExp(`^Now: step 1 of \\d+ \\(since ${bank.setup.since}\\)$`));
        assert.match(shown[1], /^\d+ rows read so far · running for \d+ s$/);
        assert.equal(shown[2], 'Go to its tab');
        // One status region, polite; the lines under it are none (their time changes each second).
        assert.deepEqual(await evaluate("[document.getElementById('be-pinned-text').getAttribute('aria-live'), document.getElementById('be-pinned-now').getAttribute('aria-live'), document.getElementById('be-pinned-now').querySelector('[aria-live], [role=status]')]"), ['polite', null, null]);
        // The time goes on, in the same nodes.
        await evaluate("window.__ilcontoNow = document.querySelector('#be-pinned-now .be-pinned-read'); true");
        const seconds = (line) => Number(/running for (\d+) s/.exec(line)?.[1]);
        const later = await until(async () => {
          const lines = await evaluate(read);
          return lines && seconds(lines[1]) > seconds(shown[1]) && lines;
        });
        assert.ok(seconds(later[1]) > seconds(shown[1]), later[1]);
        assert.equal(await evaluate("window.__ilcontoNow === document.querySelector('#be-pinned-now .be-pinned-read')"), true, 'not redrawn');

        // Go to its tab: the run's own tab, in front.
        const state = await action(world, { action: 'export-state' });
        const runTab = state.results[0].tab_id;
        assert.ok(Number.isInteger(runTab));
        await evaluate("document.querySelector('#be-pinned-now button').click(), true");
        const front = await until(async () => (await tabs()).find((t) => t.id === runTab && t.active === true));
        assert.ok(front, 'its tab in front');

        // Let go: it ends complete, and the lines under it go.
        release();
        const done = await until(async () => {
          const s = await action(world, { action: 'export-state' });
          return !s.running && s;
        });
        assert.deepEqual(done.results.map((r) => [r.key, r.status]), [[key(bank), 'complete']]);
        assert.ok(Date.parse(done.results[0].ended_at) > Date.parse(done.results[0].started_at), 'its run lasted');
        assert.equal(await until(() => evaluate("document.getElementById('be-pinned-now').hidden")), true);
      } finally {
        release();
        world.sites.state.pages.delete(HELD);
        await world.browser.closeTab(panel);
      }
    });
  });
}
