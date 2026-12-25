// SPDX-License-Identifier: AGPL-3.0-or-later
// A run whose site holds back part of it until one of its pages has loaded in
// the person's tab (ADR-1005 decision 17; the operator's Bitstamp finding of
// 2026-12-25: its card history answered its security page until Transaction
// History had loaded in the tab with its own scripts), in both browsers,
// against the stand-in Il Conto. The synthetic History Bank (the tests'
// adapter `test.open-page`, run in the person's own tab) answers its
// history's read with a redirect to its security page until its History page
// has loaded with its own script; the run's own requests never lift it:
// - exported to Il Conto, the run reads its recent rows, stops partial, sends
//   them, and waits on the person's tab: the panel's line says the site
//   script's words with "Open History" (its main action) and the banner on
//   the tab offers it too; nothing loads by itself meanwhile;
// - "Open History" pressed in the panel loads that page in that tab, and its
//   load runs the source again by itself, reading only the part it missed
//   (the history's days it kept), to its end: complete, the banner gone, both
//   runs' rows in Il Conto;
// - its first get of its History page answering its site check's script page
//   instead (Bitstamp's on a tab open for hours, the operator's 1.0.20 retest
//   of 2026-12-25), the run stops there, before any read, and waits the same
//   way whatever the destinations (here files alone), never asking to sign
//   in; the person loading the page in the tab themselves runs it again, and
//   it reads everything it would have.
// Every wait is on a condition, none on the clock.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, connect, until } from './exporting.mjs';

const HOME = 'https://history.example/';
const NAME = 'Test: a bank whose history needs its page loaded in your tab';
const SAID = "History Bank's security check holds back the history until its History page has loaded in this tab: press Open History, or open it in this tab, and the export then carries on";
const CHECKED = "History Bank's site check stopped the read until its History page has loaded in this tab: press Open History, or open it in this tab, and the export then carries on";

/** A synthetic transaction of History Bank's. */
const row = (id, date, amount) => ({ canonical_id: id, date, account_id: 'SYNTHETIC-H1', activity_type: 'pos', amount, currency: 'CAD', status: 'posted', description: `Synthetic ${id}`, institution_name: 'History Bank', source: 'history_bank' });

for (const name of BROWSERS) {
  describe(`a run that needs a page of its site loaded in the person's tab, in ${name}`, { concurrency: false }, () => {
    let world;
    let ilconto;
    // The bank: whether its History page has loaded with its script, each read of its history (its query), its
    // History page's loads in a tab, whether its site check holds back even that page's get, and the reads of its recent rows.
    const bank = { seen: false, history: [], pages: 0, check: false, recent: 0, checkFetched: false };
    before(async () => {
      world = await suite(name);
      ilconto = await fakeIlConto();
      world.sites.state.loopback.add(ilconto.port);
      world.sites.state.handlers.set('history.example', (req, body, url) => {
        const json = (value) => ({ status: 200, type: 'application/json', body: Buffer.from(JSON.stringify(value)) });
        const html = (text) => ({ status: 200, type: 'text/html', body: Buffer.from(`<!doctype html><html><head><title>History Bank</title></head><body>${text}</body></html>`) });
        if (url.pathname === '/') return html('<p>Accounts</p>');
        // Its History page, whose own script (asked for as the page loads, before it has loaded) lifts the check;
        // got by the run (no navigation), its site check's script page while the check holds.
        if (url.pathname === '/history') {
          if (req.headers['sec-fetch-mode'] !== 'navigate') {
            if (bank.check && !bank.seen) return { status: 200, type: 'text/html', body: Buffer.from('<html><head><meta name="robots" content="noindex,nofollow"><script src="/_check/SYNTHETIC.js"></script></head><body></body></html>') };
            return html('<p>History</p>');
          }
          bank.pages += 1;
          return html('<p>History</p><script src="/history.js"></script>');
        }
        if (url.pathname.startsWith('/_check/')) {
          bank.checkFetched = true;
          return { status: 404, type: 'text/plain', body: Buffer.from('not found') };
        }
        if (url.pathname === '/history.js') {
          bank.seen = true;
          return { status: 200, type: 'text/javascript', body: Buffer.from('document.body.dataset.history = "1";') };
        }
        if (url.pathname.startsWith('/security/')) return html('<p>Security check</p>');
        if (url.pathname === '/api/recent') {
          bank.recent += 1;
          return json({ transactions: [row('h-recent-1', '2026-12-20', '-12.00')] });
        }
        if (url.pathname === '/api/history') {
          bank.history.push(url.search);
          if (!bank.seen) return { status: 302, type: 'text/plain', headers: { location: '/security/request-token/' }, body: Buffer.from('') };
          return json({ transactions: [row('h-old-1', '2026-03-04', '-40.00')] });
        }
        return { status: 404, type: 'text/plain', body: Buffer.from('not found') };
      });
      // A page of its site first, as the person's browser has (the other export suites sign in first): the
      // background is up before the connection starts (Firefox's lost a connection asked for at once).
      await world.browser.closeTab(await world.browser.open(HOME));
      await connect(world, ilconto);
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    test('stopped partial, its line and banner offer Open History; pressed, the page loads in its tab and the run completes, reading only the part it missed', async () => {
      const tab = await world.browser.open(HOME);
      const added = await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: 'test.open-page' }, url: HOME });
      const from = (await world.browser.send({ ilcontoTest: 'banners' })).value.length;
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      const evaluate = (expression) => world.browser.evaluate(panel, expression);
      const result = async () => (await action(world, { action: 'export-state' })).results.find((r) => r.key === added.key);
      const batches = () => ilconto.sent('/api/v1/import/review-batches');
      try {
        await action(world, { action: 'export-all', keys: [added.key], ilconto: true, files: false });
        // Partial, what it read sent, and waiting on the person's tab for its History page.
        const waiting = await until(async () => {
          const r = await result();
          return r && r.waiting === true && r.status === 'waiting' && r.page === 'History' && r;
        });
        assert.equal(waiting.step_up, false);
        assert.ok(Number.isInteger(waiting.tab_id), 'it waits on a tab');
        assert.deepEqual(bank.history, [''], 'the whole history asked once, sent to the security page');
        assert.equal(bank.pages, 0, 'nothing loaded its History page');
        assert.deepEqual(batches().flatMap((b) => b.records.map((r) => r.canonical_id)), ['h-recent-1'], 'what it read went to Il Conto');
        // The banner on its tab: the site script's words, Open History first.
        const shown = await until(async () => {
          const words = (await world.browser.send({ ilcontoTest: 'banners', from })).value.filter((b) => b.tabId === waiting.tab_id && b.words !== null).map((b) => b.words);
          return words.length > 0 && words[words.length - 1];
        });
        assert.equal(shown.text, `${NAME} stopped before reading everything (1 of 1); what it read is sent. ${SAID}. Once History loads in its tab, it reads the rest by itself.`);
        assert.deepEqual([shown.open, shown.retry, shown.skip, shown.stop], ['Open History', undefined, 'Skip this one', 'Stop']);
        assert.equal(await until(() => world.browser.evaluate(tab, "document.querySelector('[data-ilconto-sign-in]') !== null")), true, 'the banner on its page');
        // The panel, on its screen: its words, Open History the main action, then Go to its tab, Skip, Stop.
        await evaluate(`(() => { IlContoPanelScreens.show(${JSON.stringify(added.key)}, { person: true }); return true; })()`);
        const line = await until(() => evaluate("(() => { const t = document.getElementById('be-screen-status').textContent; return t.includes('Once History loads in its tab') && t; })()"));
        assert.ok(line.includes(SAID), line);
        const buttons = () => evaluate("JSON.stringify([...document.querySelectorAll('#be-now button:not(.be-screen-others button)')].map((b) => [b.getAttribute('aria-label') || b.textContent, b.classList.contains('primary')]))").then(JSON.parse);
        assert.deepEqual(await until(async () => { const b = await buttons(); return b.length === 4 && b; }),
          [[`Open History in ${NAME}'s tab`, true], [`Go to its tab: ${NAME}`, false], [`Skip this one: ${NAME}`, false], ['Stop Export all', false]]);
        assert.equal(await evaluate(`document.querySelector('#be-home-list .be-home-source[data-key=${JSON.stringify(added.key)}] .be-home-state').textContent`), 'Waiting for you to open a page');
        assert.equal(bank.pages, 0, 'still nothing loaded by itself');

        // Pressed: its History page in that tab, whose load runs it again by itself, reading only the part it missed.
        await evaluate("document.querySelector('#be-now button.primary').scrollIntoView({ block: 'center' })");
        await world.browser.click(panel, '#be-now button.primary');
        const done = await until(async () => {
          const state = await action(world, { action: 'export-state' });
          return !state.running && state;
        });
        assert.deepEqual(done.results.map((r) => [r.key, r.status, r.waiting, r.page]), [[added.key, 'complete', false, null]]);
        assert.equal(bank.pages, 1, 'its page loaded once, at the press');
        assert.deepEqual(bank.history, ['', '?from=2026-01-01&to=2026-06-30'], 'then only the part it missed');
        assert.equal(new URL((await world.browser.send({ ilcontoTest: 'tabs' })).value.find((t) => t.id === waiting.tab_id).url).pathname, '/history', 'in its tab');
        assert.deepEqual(batches().flatMap((b) => b.records.map((r) => r.canonical_id)).sort(), ['h-old-1', 'h-recent-1', 'h-recent-1'], 'both runs sent');
        assert.equal(await until(() => world.browser.evaluate(tab, "document.querySelector('[data-ilconto-sign-in]') === null")), true, 'the banner gone');
      } finally {
        await action(world, { action: 'export-stop' }).catch(() => null);
        await until(async () => !(await action(world, { action: 'export-state' })).running);
        await action(world, { action: 'export-source-remove', key: added.key }).catch(() => null);
        await world.browser.closeTab(tab).catch(() => {});
        await world.browser.closeTab(panel);
      }
    });

    test("its site check on its page's first get: stopped before any read, it waits for Open History whatever the destinations; the person's own load of the page runs it again, reading everything", async () => {
      Object.assign(bank, { seen: false, history: [], pages: 0, check: true, recent: 0 });
      const tab = await world.browser.open(HOME);
      const added = await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: 'test.open-page' }, url: HOME });
      const from = (await world.browser.send({ ilcontoTest: 'banners' })).value.length;
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      const evaluate = (expression) => world.browser.evaluate(panel, expression);
      const result = async () => (await action(world, { action: 'export-state' })).results.find((r) => r.key === added.key);
      const sent = ilconto.sent('/api/v1/import/review-batches').length;
      try {
        // To files alone: nothing it read would be delivered, and yet it waits, as nothing was read.
        await action(world, { action: 'export-all', keys: [added.key], ilconto: false, files: true });
        const waiting = await until(async () => {
          const r = await result();
          return r && r.waiting === true && r.status === 'waiting' && r.page === 'History' && r;
        });
        assert.deepEqual([waiting.step_up, waiting.reason], [false, null], 'never a sign-in');
        assert.ok(Number.isInteger(waiting.tab_id), 'it waits on its tab');
        assert.deepEqual([bank.recent, bank.history, bank.pages], [0, [], 0], 'stopped before any read, nothing loaded by itself');
        const shown = await until(async () => {
          const words = (await world.browser.send({ ilcontoTest: 'banners', from })).value.filter((b) => b.tabId === waiting.tab_id && b.words !== null).map((b) => b.words);
          return words.length > 0 && words[words.length - 1];
        });
        assert.equal(shown.text, `${NAME} stopped before reading anything (1 of 1); nothing was sent. ${CHECKED}. Once History loads in its tab, it reads by itself.`);
        assert.deepEqual([shown.open, shown.retry, shown.skip, shown.stop], ['Open History', undefined, 'Skip this one', 'Stop']);
        assert.doesNotMatch(shown.text, /sign in/i);
        // The panel: its words, Open History the main action, the home's line waiting for a page.
        await evaluate(`(() => { IlContoPanelScreens.show(${JSON.stringify(added.key)}, { person: true }); return true; })()`);
        const line = await until(() => evaluate("(() => { const t = document.getElementById('be-screen-status').textContent; return t.includes('Once History loads in its tab') && t; })()"));
        assert.ok(line.includes(CHECKED) && !/sign in/i.test(line), line);
        const buttons = () => evaluate("JSON.stringify([...document.querySelectorAll('#be-now button:not(.be-screen-others button)')].map((b) => [b.getAttribute('aria-label') || b.textContent, b.classList.contains('primary')]))").then(JSON.parse);
        assert.deepEqual((await until(async () => { const b = await buttons(); return b.length === 4 && b; }))[0], [`Open History in ${NAME}'s tab`, true]);
        assert.equal(await until(() => evaluate(`(() => { const s = document.querySelector('#be-home-list .be-home-source[data-key=${JSON.stringify(added.key)}] .be-home-state'); return s !== null && s.textContent; })()`)), 'Waiting for you to open a page');

        // The person loads the page in that tab themselves: that load runs it again, reading all it would have.
        await world.browser.navigate(tab, 'https://history.example/history');
        const done = await until(async () => {
          const state = await action(world, { action: 'export-state' });
          return !state.running && state;
        });
        assert.deepEqual(done.results.map((r) => [r.key, r.status, r.waiting, r.page]), [[added.key, 'complete', false, null]]);
        assert.deepEqual([bank.pages, bank.recent, bank.history], [1, 1, ['']], 'its page loaded once, by the person; then the whole read');
        assert.equal(ilconto.sent('/api/v1/import/review-batches').length, sent, 'files alone: nothing sent to Il Conto');
        assert.equal(bank.checkFetched, false, "the site check's script never fetched by the run");
        assert.equal(await until(() => world.browser.evaluate(tab, "document.querySelector('[data-ilconto-sign-in]') === null")), true, 'the banner gone');
      } finally {
        bank.check = false;
        await action(world, { action: 'export-stop' }).catch(() => null);
        await until(async () => !(await action(world, { action: 'export-state' })).running);
        await action(world, { action: 'export-source-remove', key: added.key }).catch(() => null);
        await world.browser.closeTab(tab).catch(() => {});
        await world.browser.closeTab(panel);
      }
    });
  });
}
