// SPDX-License-Identifier: AGPL-3.0-or-later
// Export all waits for the person to sign in (ADR-1351), in both browsers,
// with Il Conto's three synthetic examples, saved as files. The bank's site
// signed out (its storage emptied), the broker's and the store's signed in
// and open in tabs:
// - before it starts, the panel says one of the three may ask to sign in;
// - the bank goes first, ends signed out, and waits: its tab comes to the
//   front with the banner, the panel says it waits for the person (1 of 3)
//   with "Go to its tab" and "Skip this one";
// - the broker and the store run meanwhile, to their end;
// - the person signs in (the synthetic site's storage set, the page loaded
//   again): the bank carries on by itself from that tab, and the export
//   ends with all three complete, the banner gone;
// - "Skip this one" answered only after the export ended (as a busy Firefox
//   delivered it): that older answer doesn't put "Export all is running" back
//   on the skipped source's screen.
// Every wait is on a condition, none on the clock.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { action, addSources, goesTo, key, serve, signedIn, until } from './exporting.mjs';

for (const name of BROWSERS) {
  describe(`waiting for the person to sign in in ${name}`, { concurrency: false }, () => {
    let world;
    let examples;
    before(async () => {
      world = await suite(name);
      examples = serve(world);
      const [bank, broker, store] = examples;
      await signedIn(world, bank, false);
      for (const ex of [broker, store]) await signedIn(world, ex);
      await addSources(world, examples);
    });
    after(async () => {
      await world.close();
    });

    test('a source signed out waits, its tab in front with the banner; the others run meanwhile; signed in, it carries on by itself and all end complete', async () => {
      const [bank, broker, store] = examples;
      const opened = [];
      for (const ex of [broker, store]) opened.push(await world.browser.open(ex.setup.page.url));
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      const evaluate = (expression) => world.browser.evaluate(panel, expression);
      const tabs = async () => (await world.browser.send({ ilcontoTest: 'tabs' })).value;
      let signInTab = null;
      try {
        // Said before it starts: the bank has no tab open, so it may ask.
        const ask = await until(() => evaluate("(() => { const n = document.getElementById('be-ex-ask'); return !n.hidden && n.textContent; })()"));
        assert.equal(ask, '1 of 3 may ask you to sign in: it goes first, so you sign in at the start and can then leave it.');
        // Files only, as Settings › Updating keeps it; nothing it saves is downloaded.
        assert.deepEqual(await goesTo(world, panel, { files: true }), { ilconto: false, files: true });
        await evaluate("(() => { HTMLAnchorElement.prototype.click = function () {}; return true; })()");
        await evaluate("document.getElementById('be-export-all').scrollIntoView({ block: 'center' })");
        await world.browser.click(panel, '#be-export-all');

        // The bank went first and waits for the person, on a tab of its own, in front.
        const waiting = await until(async () => {
          const state = await action(world, { action: 'export-state' });
          const first = state.results[0];
          return first.waiting === true && state;
        });
        assert.deepEqual(waiting.results.map((r) => r.key), [bank, broker, store].map(key), 'sign-ins first');
        const bankTab = waiting.results[0].tab_id;
        const shown = await until(async () => {
          const tab = (await tabs()).find((t) => t.id === bankTab);
          // Firefox shows a new tab active while its address is still about:blank: wait for the page's.
          return tab && tab.active === true && tab.url.startsWith('http') && tab;
        });
        assert.equal(new URL(shown.url).hostname, 'bank.example');
        signInTab = await until(() => world.browser.find('bank.example/accounts'));
        assert.equal(await until(() => world.browser.evaluate(signInTab, "document.querySelector('[data-ilconto-sign-in]') !== null")), true, 'the banner on its page');

        // The panel, on the bank's screen (it follows the source waiting for the person): said in its status region,
        // "1 of 3" in its header, Go to its tab the one main action, Skip; Stop while it goes on.
        const line = await until(() => evaluate(`(() => {
          if (document.getElementById('be-source').hidden || document.getElementById('be-screen-name').textContent !== 'Example Bank') return false;
          const t = document.getElementById('be-screen-status').textContent;
          return t.includes('Waiting for you to sign in to Example Bank (1 of 3).') && t;
        })()`));
        assert.match(line, /^Now: waiting for you\. /);
        assert.match(line, /Export all carries on by itself once you're in\./);
        assert.equal(await evaluate("document.getElementById('be-screen-of').textContent"), '1 of 3');
        assert.deepEqual(await evaluate("[...document.querySelectorAll('#be-now button:not(.be-screen-others button)')].map((b) => [b.getAttribute('aria-label') || b.textContent, b.classList.contains('primary')])"),
          [['Go to its tab: Example Bank', true], ['Skip this one: Example Bank', false], ['Stop Export all', false]]);
        assert.equal(await evaluate("document.getElementById('be-ex-stop').hidden"), false);
        // Its home line says so in words.
        assert.equal(await evaluate(`document.querySelector('#be-home-list .be-home-source[data-key=${JSON.stringify(key(bank))}] .be-home-state').textContent`), 'Waiting for you to sign in');

        // The broker and the store meanwhile, to their end; the bank still waiting.
        const others = await until(async () => {
          const state = await action(world, { action: 'export-state' });
          return state.results.slice(1).every((r) => r.status === 'complete') && state;
        });
        assert.equal(others.results[0].waiting, true);
        assert.equal(others.running, true);

        // The person signs in (synthetic): the site's storage set, the page loaded again.
        const { local, session } = bank.site.storage(bank.setup.page);
        await world.browser.evaluate(signInTab, `(() => {
          for (const [k, v] of Object.entries(${JSON.stringify(local)})) localStorage.setItem(k, v);
          for (const [k, v] of Object.entries(${JSON.stringify(session)})) sessionStorage.setItem(k, v);
          return true;
        })()`);
        await world.browser.reload(signInTab);

        // It carried on by itself: every source done.
        const done = await until(async () => {
          const state = await action(world, { action: 'export-state' });
          return !state.running && state;
        });
        assert.deepEqual(done.results.map((r) => [r.key, r.status, r.waiting]), [bank, broker, store].map((ex) => [key(ex), 'complete', false]));
        // Its screen, once it ended: how it ended, said once; every source's home line its last run.
        assert.match(await until(() => evaluate("(() => { const t = document.getElementById('be-screen-status').textContent; return /^Example Bank: complete/.test(t) && t; })()")), /^Example Bank: complete/);
        assert.match(await evaluate("document.querySelector('#be-result [data-line]').textContent"), /^complete/);
        assert.equal(await until(() => world.browser.evaluate(signInTab, "document.querySelector('[data-ilconto-sign-in]') === null")), true, 'the banner gone');
        assert.equal(await until(() => evaluate("document.getElementById('be-ex-stop').hidden")), true);
      } finally {
        if (signInTab !== null) await world.browser.closeTab(signInTab).catch(() => {});
        for (const tab of opened) await world.browser.closeTab(tab);
        await world.browser.closeTab(panel);
      }
    });

    test("Skip this one answered only after the export ended: the skipped source's screen says where its Export goes, not that Export all still runs (Firefox's states, 2026-12-20)", async () => {
      const [bank, broker, store] = examples;
      await signedIn(world, bank, false);
      // The broker's reads held until the bank is skipped, so the skip's answer says the export still runs.
      let release;
      const held = new Promise((resolve) => { release = resolve; });
      world.sites.state.handlers.set('broker.example', async (req, body, url) => {
        if (url.pathname.startsWith('/api/')) await held;
        return world.sites.state.site.respond(req.method, url, body, req.headers.authorization, req.headers['sec-fetch-mode'] === 'navigate');
      });
      const opened = [];
      for (const ex of [broker, store]) opened.push(await world.browser.open(ex.setup.page.url));
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      const evaluate = (expression) => world.browser.evaluate(panel, expression);
      try {
        await until(() => evaluate("typeof IlContoPanelScreens !== 'undefined' && document.querySelectorAll('#be-home-list .be-home-source').length === 3"));
        assert.deepEqual(await goesTo(world, panel, { files: true }), { ilconto: false, files: true });
        await evaluate("(() => { HTMLAnchorElement.prototype.click = function () {}; return true; })()");
        // The page's answers to Skip this one held until the test lets them go (as a busy Firefox delivered one late),
        // and every message it sends counted while its answer is awaited.
        assert.equal(await evaluate(`(() => {
          const api = globalThis.browser || globalThis.chrome;
          const send = api.runtime.sendMessage.bind(api.runtime);
          window.__waiting = 0;
          window.__skip = null;
          api.runtime.sendMessage = async (m) => {
            window.__waiting += 1;
            try {
              const answer = await send(m);
              if (m && m.action === 'export-skip') {
                window.__skip = answer;
                await new Promise((resolve) => { window.__letSkipGo = resolve; });
              }
              return answer;
            } finally {
              window.__waiting -= 1;
            }
          };
          return api.runtime.sendMessage !== send;
        })()`), true, 'the page\'s messages held');
        await evaluate("document.getElementById('be-export-all').scrollIntoView({ block: 'center' })");
        await world.browser.click(panel, '#be-export-all');
        // The bank waits for the person; the broker runs, held.
        await until(async () => {
          const state = await action(world, { action: 'export-state' });
          return state.results[0].waiting === true && state.results.find((r) => r.key === key(broker)).status === 'running' && state;
        });
        // Skip this one, on the bank's screen.
        await evaluate(`(() => { IlContoPanelScreens.show(${JSON.stringify(key(bank))}, { person: true }); return true; })()`);
        await until(() => evaluate("Boolean([...document.querySelectorAll('#be-now button')].find((b) => (b.getAttribute('aria-label') || '').startsWith('Skip')))"));
        await evaluate("([...document.querySelectorAll('#be-now button')].find((b) => (b.getAttribute('aria-label') || '').startsWith('Skip')).click(), true)");
        const skip = await until(() => evaluate('window.__skip'));
        assert.deepEqual([skip.value.running, skip.value.results[0].status], [true, 'skipped'], 'its answer: skipped, the export still running');
        // The broker let go: the export ends, and the panel draws its end.
        release();
        world.sites.state.handlers.delete('broker.example');
        await until(async () => !(await action(world, { action: 'export-state' })).running);
        await until(() => evaluate("!document.getElementById('be-export-all').disabled && IlContoExportPage.state.running === false"));
        // Then the skip's answer, late; once every answer is in, the bank's screen says where its Export goes.
        await evaluate('(window.__letSkipGo(), true)');
        await until(() => evaluate('window.__waiting === 0'));
        assert.deepEqual(await evaluate("[IlContoExportPage.state.running, document.getElementById('be-export-all').disabled, IlContoPanelScreens.current]"), [false, false, key(bank)]);
        assert.equal(await evaluate("document.querySelector('#be-now .be-screen-goes').textContent"), 'It saves files, as Export all does.');
        assert.equal(await evaluate("document.getElementById('be-screen-go').disabled"), false);
      } finally {
        release();
        world.sites.state.handlers.delete('broker.example');
        const signInTab = await world.browser.find('bank.example/accounts');
        if (signInTab) await world.browser.closeTab(signInTab).catch(() => {});
        for (const tab of opened) await world.browser.closeTab(tab);
        await world.browser.closeTab(panel);
      }
    });
  });
}
