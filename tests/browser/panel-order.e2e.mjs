// SPDX-License-Identifier: AGPL-3.0-or-later
// The side panel in the order of use (Design D, decided with the user
// 2026-11-29), in both browsers, against the stand-in Il Conto on this
// computer and the synthetic examples:
// - one "On this site" block, the pause and the site's export in it (one
//   landmark of that name), then "Your Il Conto" right under it until the
//   extension is connected, then the sources and Update all, headings in
//   order;
// - a source's Run opens its own menu, where this run sends: To Il Conto off
//   (and why) until connected, Save files; each runs only once chosen;
// - once connected, Your Il Conto is one line at the panel's foot, with
//   Disconnect, and a row's To Il Conto sends there.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, addSources, connect, key, serve, signedIn, until } from './exporting.mjs';

for (const name of BROWSERS) {
  describe(`the side panel in the order of use in ${name}`, { concurrency: false }, () => {
    let world;
    let ilconto;
    let examples;
    before(async () => {
      world = await suite(name);
      ilconto = await fakeIlConto();
      world.sites.state.loopback.add(ilconto.port);
      examples = serve(world);
      for (const ex of examples) await signedIn(world, ex);
      await addSources(world, [examples[0]]);
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    /** The panel in a window of its own, its page's helpers. */
    async function openPanel() {
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      const evaluate = (expression) => world.browser.evaluate(panel, expression);
      // The list may be drawn again between finding the Run and clicking it (a source's state
      // arriving late): its test ids are given again and the click tried again, a few times.
      const click = async (selector) => {
        for (let tries = 1; ; tries += 1) {
          try {
            await menu();
            await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
            await world.browser.click(panel, selector);
            return;
          } catch (error) {
            if (tries === 5) throw error;
            await new Promise((r) => setTimeout(r, 200));
          }
        }
      };
      /** The bank's Run, and its menu's choices, given ids a click can find. */
      const menu = () => evaluate(`(() => {
        const run = document.querySelector('#be-src-list li[data-key="${key(examples[0])}"] .be-source-run');
        if (!run) return null;
        run.id = 'test-run';
        const m = document.getElementById(run.getAttribute('aria-controls'));
        for (const b of m.querySelectorAll('button')) b.id = \`test-to-\${b.getAttribute('data-to')}\`;
        const why = m.querySelector('p');
        return { expanded: run.getAttribute('aria-expanded'), hidden: m.hidden, label: m.getAttribute('aria-label'), choices: [...m.querySelectorAll('button')].map((b) => [b.textContent, b.disabled]), why: why ? why.textContent : null };
      })()`);
      const progress = (first) => until(async () => {
        const shown = await evaluate("[...document.getElementById('be-results').querySelectorAll('[data-line]')].map((n) => n.textContent)");
        return shown[0] === first && shown.some((l) => l.startsWith('Done: ')) && shown;
      });
      return { panel, evaluate, click, menu, progress };
    }

    test('fresh: one On this site block, Your Il Conto right under it, then the sources and Update all; a row\'s Run says where it sends before it runs', async () => {
      const bank = await world.browser.open(examples[0].setup.page.url);
      const { panel, evaluate, click, menu, progress } = await openPanel();
      try {
        await until(() => evaluate("document.getElementById('be-ic-state').textContent.length > 0 && Boolean(document.querySelector('#be-src-list .be-source-run'))"));
        // The parts of the page as they show, top to bottom.
        const parts = await evaluate(`[...document.querySelector('main').children].filter((n) => !n.hidden && n.offsetParent !== null).map((n) => n.id || n.getAttribute('aria-labelledby') || n.className)`);
        assert.deepEqual(parts.filter((p) => ['be-site', 'be-ic', 'be-src-title', 'be-ex-title', 'be-ic-foot'].includes(p)), ['be-site', 'be-ic', 'be-src-title', 'be-ex-title']);
        assert.equal(await evaluate("document.getElementById('be-ic-foot').hidden"), true);
        assert.match(await evaluate("document.getElementById('be-ic-state').textContent"), /^Not connected\./);
        // One "On this site": the pause and the site's export in it.
        assert.deepEqual(await evaluate(`(() => {
          const named = (n) => document.getElementById(n.getAttribute('aria-labelledby')).textContent;
          const site = document.getElementById('be-site');
          const landmarks = [...document.querySelectorAll('section[aria-labelledby]')].filter((n) => n.offsetParent !== null).map(named);
          return [named(site), landmarks.filter((l) => l === 'On this site').length, site.contains(document.getElementById('be-pause')), site.contains(document.getElementById('be-here-host'))];
        })()`), ['On this site', 1, true, true]);
        assert.equal(await until(() => evaluate("(document.getElementById('be-here-title') || {}).textContent === 'Export this site'")), true);
        // Headings in order: one h1, then h2s, the site's parts h3.
        const headings = await evaluate("[...document.querySelectorAll('h1, h2, h3')].filter((n) => n.offsetParent !== null).map((n) => [n.tagName, n.textContent.trim()])");
        assert.deepEqual(headings.slice(0, 3), [['H1', 'Il Conto extension'], ['H2', 'On this site'], ['H3', 'Export this site']]);
        assert.deepEqual(headings.filter(([tag]) => tag === 'H2').map(([, t]) => t).slice(0, 4), ['On this site', 'Your Il Conto', 'Your sources', 'Update all']);
        // The row's Run: a menu, To Il Conto off and why, until connected.
        assert.deepEqual(await menu(), { expanded: 'false', hidden: true, label: 'Run Example Bank: where it sends', choices: [['To Il Conto', true], ['Save files', false]], why: 'Off until the extension is connected: connect it under "Your Il Conto".' });
        await click('#test-run');
        assert.deepEqual([(await menu()).expanded, (await menu()).hidden, await evaluate('document.activeElement.id')], ['true', false, 'test-to-files']);
        assert.equal(await evaluate("document.getElementById('be-results').children.length"), 0, 'nothing runs until chosen');
        await click('#test-to-files');
        const done = await progress('Run Example Bank: save files');
        assert.equal(done.at(-1), 'Done: 1 complete', JSON.stringify(done));
        // Its files saved by this panel (the background remembers): the next panel saves them no more.
        assert.equal(await until(async () => (await action(world, { action: 'export-state' })).results.every((r) => r.saved)), true);
      } finally {
        await world.browser.closeTab(panel);
        await world.browser.closeTab(bank);
      }
    });

    test('connected: Your Il Conto is one line at the foot, with Disconnect; a row\'s To Il Conto sends there', async () => {
      await connect(world, ilconto);
      const { panel, evaluate, click, menu, progress } = await openPanel();
      try {
        assert.equal(await until(() => evaluate("!document.getElementById('be-ic-foot').hidden")), true);
        assert.equal(await evaluate("document.getElementById('be-ic').hidden"), true);
        assert.equal(await evaluate("document.getElementById('be-ic-foot-text').textContent"), `Connected to ${ilconto.url}.`);
        assert.equal(await evaluate("document.getElementById('be-ic-disconnect').textContent"), 'Disconnect');
        // The foot comes after the sources, Update all and the domains.
        assert.equal(await evaluate("[...document.querySelector('main').children].filter((n) => !n.hidden).at(-1).id"), 'be-ic-foot');
        await until(menu);
        assert.deepEqual((await menu()).choices, [['To Il Conto', false], ['Save files', false]]);
        assert.equal((await menu()).why, null);
        const batches = ilconto.sent('/api/v1/import/review-batches').length;
        await click('#test-run');
        assert.equal(await evaluate('document.activeElement.id'), 'test-to-ilconto');
        await click('#test-to-ilconto');
        const done = await progress('Run Example Bank: to Il Conto');
        assert.equal(done.at(-1), 'Done: 1 complete', JSON.stringify(done));
        // Sent there (the line may say how the run ended a moment before the send is done).
        assert.equal(await until(() => ilconto.sent('/api/v1/import/review-batches').length === batches + 1), true);
        // Disconnect, from the foot: Your Il Conto back under the site.
        await click('#be-ic-disconnect');
        assert.equal(await until(() => evaluate("!document.getElementById('be-ic').hidden && document.getElementById('be-ic-foot').hidden")), true);
      } finally {
        await world.browser.closeTab(panel);
      }
    });
  });
}
