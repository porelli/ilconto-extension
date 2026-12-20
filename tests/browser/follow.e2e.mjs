// SPDX-License-Identifier: AGPL-3.0-or-later
// An export started in one view is followed by every other view open (the
// redesign of 2026-12-19, step 3; the operator's question of 2026-12-20: in
// Firefox an open panel did not notice an Export all started elsewhere). In
// both browsers, with Il Conto's synthetic Example Bank saved as files, its
// site holding its first account's transactions until the test lets them
// go, so the export runs while the views are looked at:
// - started from the popup over the bank's tab ("Export Example Bank"), a
//   side panel open in another window follows it: the same export, the
//   bank's screen saying it runs, then how it ended;
// - started from a side panel's Export all, the popup open over the bank's
//   tab and the panel in a tab in another window follow it: the popup says
//   it reads, then how the run there ended (one extension page of each
//   address at a time: Firefox's driver finds a page by its address, so the
//   panel in a tab has a query of its own).
// Every wait is on a condition, none on the clock.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { action, addSources, key, serve, signedIn, until } from './exporting.mjs';

/** The request the test holds: the bank's first account's transactions, which the adapter asks for after its first progress. */
const HELD = 'https://bank.example/api/v2/accounts/chq-1001/transactions';
/** No download dialog: a page's "Save files" clicks a link, which does nothing here. */
const NO_SAVE = '(() => { HTMLAnchorElement.prototype.click = function () {}; return true; })()';

for (const name of BROWSERS) {
  describe(`an export followed by every open view, in ${name}`, { concurrency: false }, () => {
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

    /** Holds the bank's transactions until `release()`. */
    function hold() {
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      world.sites.state.pages.set(HELD, async (req, body) => {
        await held;
        return world.sites.state.site.respond(req.method, new URL(HELD), body, req.headers.authorization);
      });
      return () => {
        release();
        world.sites.state.pages.delete(HELD);
      };
    }
    const state = () => action(world, { action: 'export-state' });
    const ended = () => until(async () => {
      const s = await state();
      return !s.running && s;
    });
    /** A side panel (or `file`, the panel at another address) in a window of its own, its words loaded; nothing it saves is downloaded. */
    async function panelPage(file = 'sidepanel/panel.html') {
      const panel = await world.browser.page(file, { window: true });
      await until(() => world.browser.evaluate(panel, 'Boolean(globalThis.IlContoExportPage && IlContoExportPage.state !== undefined)'));
      await world.browser.evaluate(panel, NO_SAVE);
      return panel;
    }
    /** The popup over the bank's tab (the tab opened for it), shown. */
    async function popupOver() {
      const tab = await world.browser.open(bank.setup.page.url);
      const tabId = (await world.browser.send({ ilcontoTest: 'tab', prefix: bank.setup.page.url })).value;
      const popup = await world.browser.page('runner/popup.html');
      await world.browser.evaluate(popup, NO_SAVE);
      await world.browser.evaluate(popup, `IlContoPopup.show({ id: ${tabId}, windowId: 0 }).then(() => true)`);
      return { tab, popup };
    }
    /** What a panel follows: the export it shows, and whether the bank's home line says it runs. */
    const panelSees = (panel) => world.browser.evaluate(panel, `(() => {
      const s = IlContoExportPage.state;
      const line = document.querySelector('#be-home-list .be-home-source[data-key=${JSON.stringify(key(bank))}] .be-home-state');
      return { started_at: s ? s.started_at : null, running: Boolean(s && s.running), line: line ? line.textContent : null };
    })()`);

    test('started from the popup over the bank\'s tab, a side panel open in another window follows it to its end', async () => {
      const release = hold();
      const panel = await panelPage();
      const { tab, popup } = await popupOver();
      try {
        // The panel, idle: nothing followed.
        assert.equal((await panelSees(panel)).running, false);
        assert.equal(await until(() => world.browser.evaluate(popup, "(() => { const b = document.getElementById('be-popup-go'); return Boolean(b && !b.disabled && b.textContent === 'Export Example Bank'); })()")), true);
        await world.browser.click(popup, '#be-popup-go');
        const going = await until(async () => {
          const s = await state();
          return s.running && s;
        });
        // The panel follows the popup's export: the same one, its line saying it runs.
        const seen = await until(async () => {
          const got = await panelSees(panel);
          return got.running && got.started_at === going.started_at && /^Running/.test(got.line || '') && got;
        });
        assert.equal(seen.started_at, going.started_at);
        // So does the popup itself: its now says it reads.
        assert.match(await until(() => world.browser.evaluate(popup, "(document.querySelector('#be-popup-now .be-now-read') || {}).textContent")), /^(Nothing read yet|\d+ rows? read so far) · running for /);
        release();
        const done = await ended();
        assert.deepEqual(done.results.map((r) => [r.key, r.status]), [[key(bank), 'complete']]);
        assert.equal(await until(async () => !(await panelSees(panel)).running), true, 'the panel saw it end');
        assert.match(await until(() => world.browser.evaluate(popup, "(() => { const t = document.getElementById('be-popup-status').textContent; return /^Example Bank: complete/.test(t) && t; })()")), /^Example Bank: complete/);
      } finally {
        release();
        // The next test starts with no export going on.
        await action(world, { action: 'export-stop' }).catch(() => null);
        await ended();
        await world.browser.closeTab(popup);
        await world.browser.closeTab(panel);
        await world.browser.closeTab(tab);
      }
    });

    test("started from a side panel's Export all, the popup over the bank's tab and the panel in a tab in another window follow it", async () => {
      const release = hold();
      const panel = await panelPage();
      const other = await panelPage('sidepanel/panel.html?in-tab');
      const { tab, popup } = await popupOver();
      try {
        assert.equal(await world.browser.evaluate(popup, 'IlContoPopup.state === null || !IlContoPopup.state.running'), true);
        await until(() => world.browser.evaluate(panel, "!document.getElementById('be-export-all').disabled"));
        // Not connected: it goes to files, as Settings › Updating says (and the line under Export all).
        assert.equal(await until(() => world.browser.evaluate(panel, "document.getElementById('be-ex-goes').textContent === 'It goes to files on this computer.'")), true);
        await world.browser.evaluate(panel, "document.getElementById('be-export-all').scrollIntoView({ block: 'center' })");
        await world.browser.click(panel, '#be-export-all');
        const going = await until(async () => {
          const s = await state();
          return s.running && s;
        });
        // The popup follows: its state is the export, its now the bank's run read so far.
        assert.equal(await until(() => world.browser.evaluate(popup, `Boolean(IlContoPopup.state && IlContoPopup.state.running && IlContoPopup.state.started_at === ${JSON.stringify(going.started_at)})`)), true);
        assert.match(await until(() => world.browser.evaluate(popup, "(document.querySelector('#be-popup-now .be-now-read') || {}).textContent")), /^(Nothing read yet|\d+ rows? read so far) · running for /);
        // The panel in a tab in the other window too.
        const seen = await until(async () => {
          const got = await panelSees(other);
          return got.running && got.started_at === going.started_at && got;
        });
        assert.equal(seen.started_at, going.started_at);
        release();
        await ended();
        for (const [page, which] of [[panel, 'its panel'], [other, 'the panel in a tab']]) assert.equal(await until(async () => !(await panelSees(page)).running), true, which);
        assert.match(await until(() => world.browser.evaluate(popup, "(() => { const t = document.getElementById('be-popup-status').textContent; return /^Example Bank: complete/.test(t) && t; })()")), /^Example Bank: complete/);
      } finally {
        release();
        // The next test starts with no export going on.
        await action(world, { action: 'export-stop' }).catch(() => null);
        await ended();
        await world.browser.closeTab(popup);
        await world.browser.closeTab(other);
        await world.browser.closeTab(panel);
        await world.browser.closeTab(tab);
      }
    });
  });
}
