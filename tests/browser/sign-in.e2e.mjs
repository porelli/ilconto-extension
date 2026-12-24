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
// - a site that asks a signed-in person to confirm it's them, in a dialog
//   that loads no page (a step-up, amendment of 2026-12-24): its wait says
//   the site script's words, not a sign-in's, with "Run again" on the banner
//   and the panel; the banner's runs it again (asked again, it waits again),
//   and once confirmed the panel's runs it to its end.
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

    test("a step-up waits with its site script's words and Run again, on the banner and the panel, which run it again from its tab; no page load needed", async () => {
      const REASON = "Example Bank asks you to confirm it's you: confirm it on its page";
      const added = await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: 'test.step-up' }, url: 'https://bank.example/accounts' });
      const from = (await world.browser.send({ ilcontoTest: 'banners' })).value.length;
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      const evaluate = (expression) => world.browser.evaluate(panel, expression);
      const result = async () => (await action(world, { action: 'export-state' })).results.find((r) => r.key === added.key);
      let tab = null;
      try {
        await action(world, { action: 'export-all', keys: [added.key], files: true, ilconto: false });
        const waiting = await until(async () => {
          const r = await result();
          // Its tab's first page load tries it again at once (a sign-in's way back, kept): waiting once that try ended too.
          return r && r.waiting === true && r.step_up === true && r.status === 'waiting' && Number.isInteger(r.tab_id) && r;
        });
        tab = await until(() => world.browser.find('bank.example/accounts'));
        const runs = () => world.browser.evaluate(tab, "Number(localStorage.getItem('ilconto-test-step-up-runs') || 0)");
        assert.equal(await until(() => world.browser.evaluate(tab, "document.querySelector('[data-ilconto-sign-in]') !== null")), true, 'the banner on its page');
        // The banner: the site script's words and Run again first, never the sign-in's.
        const shown = await until(async () => {
          const words = (await world.browser.send({ ilcontoTest: 'banners', from })).value.filter((b) => b.tabId === waiting.tab_id && b.words !== null).map((b) => b.words);
          return words.length > 0 && words[words.length - 1];
        });
        assert.equal(shown.text, `Test: a site that asks you to confirm it's you needs you in its tab (1 of 1). ${REASON}. Then press Run again.`);
        assert.deepEqual([shown.retry, shown.skip, shown.stop], ['Run again', 'Skip this one', 'Stop']);
        // The panel, on its screen: its words, Run again, Skip, Stop; no Sign in.
        await evaluate(`(() => { IlContoPanelScreens.show(${JSON.stringify(added.key)}, { person: true }); return true; })()`);
        const line = await until(() => evaluate("(() => { const t = document.getElementById('be-screen-status').textContent; return t.includes('Then press Run again.') && t; })()"));
        assert.ok(line.includes(REASON), line);
        assert.doesNotMatch(line, /[Ss]ign in/);
        const buttons = () => evaluate("JSON.stringify([...document.querySelectorAll('#be-now .be-now-actions button')].map((b) => b.getAttribute('aria-label') || b.textContent))").then(JSON.parse);
        const NAME = "Test: a site that asks you to confirm it's you";
        assert.deepEqual(await until(async () => { const b = await buttons(); return b.length === 3 && b; }), [`Run ${NAME} again`, `Skip this one: ${NAME}`, 'Stop Export all']);
        assert.equal(await evaluate(`document.querySelector('#be-home-list .be-home-source[data-key=${JSON.stringify(added.key)}] .be-home-state').textContent`), "Waiting for you to confirm it's you");

        // The banner's Run again, not yet confirmed: run again from that tab, it waits again with its words.
        const before = await runs();
        assert.equal((await world.browser.send({ ilcontoTest: 'banner-press', tabId: waiting.tab_id, what: 'retry' })).value, true);
        assert.equal(await until(async () => (await runs()) > before), true, 'run again');
        const again = await until(async () => {
          const r = await result();
          return r.waiting === true && r.step_up === true && r.status === 'waiting' && r;
        });
        assert.equal(again.tab_id, waiting.tab_id, 'the same tab');

        // Confirmed in the page's dialog (synthetic: its storage set, no page loaded), then the panel's Run again: it ends.
        await world.browser.evaluate(tab, "(localStorage.setItem('ilconto-test-step-up', 'confirmed'), true)");
        await until(async () => (await buttons()).length === 3);
        await evaluate("document.querySelector('#be-now .be-now-actions button').scrollIntoView({ block: 'center' })");
        await world.browser.click(panel, '#be-now .be-now-actions button');
        const done = await until(async () => {
          const state = await action(world, { action: 'export-state' });
          return !state.running && state;
        });
        assert.deepEqual(done.results.map((r) => [r.key, r.status, r.waiting, r.step_up]), [[added.key, 'complete', false, false]]);
        assert.equal(await until(() => world.browser.evaluate(tab, "document.querySelector('[data-ilconto-sign-in]') === null")), true, 'the banner gone');
      } finally {
        await action(world, { action: 'export-stop' }).catch(() => null);
        await until(async () => !(await action(world, { action: 'export-state' })).running);
        if (tab !== null) {
          await world.browser.evaluate(tab, "(localStorage.removeItem('ilconto-test-step-up'), localStorage.removeItem('ilconto-test-step-up-runs'), true)").catch(() => {});
          await world.browser.closeTab(tab).catch(() => {});
        }
        await action(world, { action: 'export-source-remove', key: added.key }).catch(() => null);
        await world.browser.closeTab(panel);
      }
    });
  });
}
