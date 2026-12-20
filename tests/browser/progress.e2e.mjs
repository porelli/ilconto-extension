// SPDX-License-Identifier: AGPL-3.0-or-later
// The live line of the source Export all runs, on its screen in the side
// panel (the retest of 2026-12-19: "Exporting 1 of 1 ... 0 done · 1 to go"
// for minutes, nothing else; the redesign of 2026-12-19, step 2), in
// both browsers, with Il Conto's synthetic Example Bank saved as files. Its
// site holds the answer of its first account's transactions until the test
// lets it go, so the run stays on that step:
// - the panel follows the source running to its screen; the screen's one
//   status region says what the adapter reads now and from which day; under
//   it (no status region: its time changes each second), the rows it read
//   so far and how long it has been running, then "Go to its tab", which
//   brings the run's own tab to the front; its home line says it runs;
// - let go, the run ends complete, said once, and the lines under it go.
// Every wait is on a condition, none on the clock.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { action, addSources, goesTo, key, serve, signedIn, until } from './exporting.mjs';

/** The request the test holds: the bank's first account's transactions, which the adapter asks for after its first progress. */
const HELD = 'https://bank.example/api/v2/accounts/chq-1001/transactions';

for (const name of BROWSERS) {
  describe(`the source running, on its screen, in ${name}`, { concurrency: false }, () => {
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
        // Files only, as Settings › Updating keeps it; nothing it saves is downloaded.
        assert.deepEqual(await goesTo(world, panel, { files: true }), { ilconto: false, files: true });
        await evaluate("(() => { HTMLAnchorElement.prototype.click = function () {}; return true; })()");
        await evaluate("document.getElementById('be-export-all').scrollIntoView({ block: 'center' })");
        await world.browser.click(panel, '#be-export-all');

        // Held on its first account: its step and the day it reads from, said; the rows it read before it (the balances), and for how long.
        const read = "(() => { const n = document.querySelector('#be-now .be-now-read'); return document.getElementById('be-source').hidden || !n ? null : [document.getElementById('be-screen-status').textContent, n.textContent]; })()";
        const shown = await until(async () => {
          const lines = await evaluate(read);
          return lines && /rows read so far/.test(lines[1]) && lines;
        });
        assert.equal(await evaluate("document.getElementById('be-screen-name').textContent"), 'Example Bank');
        assert.match(shown[0], new RegExp(`^Now: step 1 of \\d+ \\(since ${bank.setup.since}\\)$`));
        assert.match(shown[1], /^\d+ rows read so far · running for \d+ s$/);
        assert.deepEqual(await evaluate("[...document.querySelectorAll('#be-now button:not(.be-screen-others button)')].map((b) => b.textContent)"), ['Go to its tab', 'Stop']);
        assert.equal(await evaluate("document.getElementById('be-screen-of').textContent"), '', 'one source: no "1 of 1"');
        // One status region, polite; the lines under it are none (their time changes each second).
        assert.deepEqual(await evaluate("[document.getElementById('be-screen-status').getAttribute('role'), document.getElementById('be-screen-status').getAttribute('aria-live'), document.getElementById('be-now').getAttribute('aria-live'), document.getElementById('be-now').querySelector('[aria-live], [role=status]')]"), ['status', 'polite', null, null]);
        // Its home line: running, and for how long.
        assert.match(await evaluate(`document.querySelector('#be-home-list .be-home-source[data-key=${JSON.stringify(key(bank))}] .be-home-state').textContent`), /^Running · \d+:\d\d$/);
        // The time goes on, in the same nodes.
        await evaluate("window.__ilcontoNow = document.querySelector('#be-now .be-now-read'); true");
        const seconds = (line) => Number(/running for (\d+) s/.exec(line)?.[1]);
        const later = await until(async () => {
          const lines = await evaluate(read);
          return lines && seconds(lines[1]) > seconds(shown[1]) && lines;
        });
        assert.ok(seconds(later[1]) > seconds(shown[1]), later[1]);
        assert.equal(await evaluate("window.__ilcontoNow === document.querySelector('#be-now .be-now-read')"), true, 'not redrawn');

        // Go to its tab: the run's own tab, in front.
        const state = await action(world, { action: 'export-state' });
        const runTab = state.results[0].tab_id;
        assert.ok(Number.isInteger(runTab));
        await evaluate("document.querySelector('#be-now button').click(), true");
        const front = await until(async () => (await tabs()).find((t) => t.id === runTab && t.active === true));
        assert.ok(front, 'its tab in front');

        // Let go: it ends complete, said once, and the lines under it go.
        release();
        const done = await until(async () => {
          const s = await action(world, { action: 'export-state' });
          return !s.running && s;
        });
        assert.deepEqual(done.results.map((r) => [r.key, r.status]), [[key(bank), 'complete']]);
        assert.ok(Date.parse(done.results[0].ended_at) > Date.parse(done.results[0].started_at), 'its run lasted');
        assert.equal(await until(() => evaluate("document.querySelector('#be-now .be-now-read') === null")), true);
        assert.match(await until(() => evaluate("(() => { const t = document.getElementById('be-screen-status').textContent; return /^Example Bank: complete/.test(t) && t; })()")), /^Example Bank: complete/);
      } finally {
        release();
        world.sites.state.pages.delete(HELD);
        await world.browser.closeTab(panel);
      }
    });
  });
}
