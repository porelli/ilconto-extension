// SPDX-License-Identifier: AGPL-3.0-or-later
// The side panel by source (the redesign of 2026-12-19, step 2), in both
// browsers, against the stand-in Il Conto on this computer and the synthetic
// examples:
// - over a source's tab the panel opens on that source's screen: its name the
//   screen's heading, Now (one main action, the pause of its site), its last
//   run, its history folded, one status region;
// - "All sources" goes back to the home: getting started (its steps ticked),
//   Your Il Conto until the extension is connected, one line per source (its
//   state in words), Export all the one main action; a line opens its screen,
//   by the keyboard too, the focus on its name;
// - a screen's "Export <name>" sends where Export all's boxes say: files
//   until connected, To Il Conto once it is;
// - the connection a chip beside the panel's name, opening the home at Your
//   Il Conto; once connected, Your Il Conto is one line at the home's foot,
//   with Disconnect.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, addSources, connect, home, key, screen, serve, signedIn, until } from './exporting.mjs';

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

    /** The panel, its page's helpers. */
    async function openPanel({ window = true } = {}) {
      const panel = await world.browser.page('sidepanel/panel.html', { window });
      const evaluate = (expression) => world.browser.evaluate(panel, expression);
      const click = async (selector) => {
        await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(panel, selector);
      };
      /** Until the screen's last run says it ended this time (`since`: the run before's result no longer shown). */
      const result = (since) => until(async () => {
        const shown = await evaluate("[...document.querySelectorAll('#be-result [data-line]')].map((n) => n.textContent)");
        return shown.length > 0 && /^complete/.test(shown[0]) && JSON.stringify(shown) !== since && shown;
      });
      return { panel, evaluate, click, result };
    }

    /** The primary buttons a person sees. */
    const PRIMARIES = "[...document.querySelectorAll('.be-action-btn.primary')].filter((b) => b.offsetParent !== null).map((b) => b.id || b.textContent)";
    const HEADINGS = "[...document.querySelectorAll('h1, h2, h3')].filter((n) => n.offsetParent !== null).map((n) => [n.tagName, n.textContent.trim()])";
    const SHOWN = "['be-home', 'be-source'].filter((id) => !document.getElementById(id).hidden)";

    test("fresh: over the bank's tab, its screen (Now, its last run, its history; one main action, one status region); All sources, the home with getting started; a line opens its screen; Export <name> saves files", async () => {
      // The panel in a tab, the bank's opened after it in its window: the active tab it follows (as a sidebar does).
      const { panel, evaluate, click, result } = await openPanel({ window: false });
      const bank = await world.browser.open(examples[0].setup.page.url);
      try {
        await until(() => evaluate(`globalThis.IlContoPanelScreens && IlContoPanelScreens.current === ${JSON.stringify(key(examples[0]))}`));
        assert.deepEqual(await evaluate(SHOWN), ['be-source']);
        // The connection, said beside the panel's name (S29 of 2026-12-17).
        assert.deepEqual(await evaluate("(() => { const c = document.getElementById('be-ic-chip'); return [c.hidden, c.textContent, c.getAttribute('aria-label')]; })()"), [false, 'Not connected', 'Your Il Conto: Not connected']);
        // Its screen: its name the heading, Now first, then its last run; the history folded.
        assert.deepEqual((await evaluate(HEADINGS)).slice(0, 3), [['H1', 'Il Conto'], ['H2', 'Example Bank'], ['H3', 'Last run']]);
        assert.deepEqual(await evaluate(PRIMARIES), ['be-screen-go'], 'one primary on the screen: Export Example Bank');
        assert.equal(await evaluate("document.getElementById('be-screen-go').textContent"), 'Export Example Bank');
        // One status region on the screen (the history's "Copy log" and "Who owns it?" answer only the button pressed there).
        assert.deepEqual(await evaluate("[...document.querySelectorAll('#be-source [role=status]')].filter((n) => !n.matches('.be-log-status, .be-owner-said')).map((n) => n.id)"), ['be-screen-status'], 'one status region on the screen');
        assert.deepEqual(await evaluate("[document.getElementById('be-history').open, document.getElementById('be-manage').hidden, document.getElementById('be-back').textContent]"), [false, false, '‹ All sources']);
        // The site's pause on its screen, its choice folded under "Pause…".
        assert.equal(await evaluate("document.getElementById('be-screen-pause').hidden"), false);
        assert.deepEqual(await evaluate("(() => { const m = document.getElementById('be-pause-more'); return [m.hidden, m.open, document.getElementById('be-pause-more-title').textContent]; })()"), [false, false, 'Pause…']);
        // All sources: the home, getting started, Your Il Conto, the sources and Export all.
        await click('#be-back');
        assert.deepEqual(await evaluate(SHOWN), ['be-home']);
        assert.equal(await evaluate('document.activeElement.getAttribute("data-key")'), key(examples[0]), 'the keyboard on the line of the screen it left');
        assert.deepEqual((await evaluate(HEADINGS)).filter(([tag]) => tag === 'H2').map(([, t]) => t).slice(0, 4), ['Get started', 'Your Il Conto', 'Your sources', 'Export all']);
        assert.equal(await evaluate("document.getElementById('be-ic-foot').hidden"), true);
        assert.match(await evaluate("document.getElementById('be-ic-state').textContent"), /^Not connected\./);
        assert.deepEqual(await evaluate("[...document.querySelectorAll('#be-setup li')].map((li) => [li.id, li.getAttribute('data-done'), li.querySelector('button').getAttribute('aria-label')])"), [
          ['be-setup-connect', 'false', 'Connect to your Il Conto'], ['be-setup-add', 'true', 'Add sources (done)'], ['be-setup-update', 'false', 'Export all'],
        ]);
        assert.deepEqual(await evaluate(PRIMARIES), ['be-export-all'], 'one primary on the home: Export all, a source being there');
        // Its line: its state in an icon (hidden from assistive technology) and words, a button.
        assert.deepEqual(await evaluate(`(() => {
          const b = document.querySelector('#be-home-list .be-home-source[data-key=${JSON.stringify(key(examples[0]))}]');
          return [b.tagName, b.type, [...b.children].map((n) => [n.className, n.getAttribute('aria-hidden')]), b.querySelector('.be-home-name').textContent, b.querySelector('.be-home-state').textContent];
        })()`), ['BUTTON', 'button', [['be-home-icon', 'true'], ['be-home-name', null], ['be-home-state', null], ['be-home-go', 'true']], 'Example Bank', 'Not run yet']);
        // By the keyboard: Enter on the line opens its screen, the focus on its name.
        await world.browser.front(panel);
        await world.browser.press(panel, 'Enter');
        assert.deepEqual([await evaluate(SHOWN), await evaluate('document.activeElement.id')], [['be-source'], 'be-screen-name']);
        // Not connected: Export Example Bank saves files.
        assert.equal(await evaluate("document.querySelector('#be-now .be-screen-goes').textContent"), 'It saves files, as Export all does.');
        await click('#be-screen-go');
        const done = await result(null);
        assert.match(done[0], /^complete/, JSON.stringify(done));
        // Its files saved by this panel (the background remembers): the next panel saves them no more.
        assert.equal(await until(async () => (await action(world, { action: 'export-state' })).results.every((r) => r.saved)), true);
        // The chip opens the home at Your Il Conto, from a screen.
        await click('#be-ic-chip');
        assert.deepEqual([await evaluate(SHOWN), await evaluate('document.activeElement.id')], [['be-home'], 'be-ic-url']);
      } finally {
        await world.browser.closeTab(panel);
        await world.browser.closeTab(bank);
      }
    });

    test("connected: Your Il Conto is one line at the home's foot, with Disconnect; a screen's Export sends to Il Conto", async () => {
      await connect(world, ilconto);
      const { panel, evaluate, click, result } = await openPanel();
      try {
        assert.equal(await until(() => evaluate("!document.getElementById('be-ic-foot').hidden")), true);
        // No supported tab in front: the home; the chip says connected; getting started goes once all is done.
        assert.deepEqual(await evaluate(SHOWN), ['be-home']);
        assert.equal(await until(() => evaluate("document.getElementById('be-ic-chip').textContent === 'Connected'")), true);
        assert.equal(await evaluate("document.getElementById('be-ic').hidden"), true);
        assert.equal(await evaluate("document.getElementById('be-ic-foot-text').textContent"), `Connected to ${ilconto.url}.`);
        assert.equal(await evaluate("document.getElementById('be-ic-disconnect').textContent"), 'Disconnect');
        // The foot comes after the sources and Export all, last of the home.
        assert.equal(await evaluate("[...document.getElementById('be-home').children].filter((n) => !n.hidden).at(-1).id"), 'be-ic-foot');
        // Its line says its last run; it opens its screen.
        assert.match(await evaluate(`document.querySelector('#be-home-list .be-home-source[data-key=${JSON.stringify(key(examples[0]))}] .be-home-state').textContent`), /complete/);
        await screen(world, panel, key(examples[0]));
        await evaluate("(() => { const i = document.getElementById('be-to-ilconto'); if (!i.checked) i.click(); const f = document.getElementById('be-to-files'); if (f.checked) f.click(); return true; })()");
        assert.equal(await until(() => evaluate("document.querySelector('#be-now .be-screen-goes').textContent === 'It goes to your Il Conto, as Export all sends.'")), true);
        const before = JSON.stringify(await evaluate("[...document.querySelectorAll('#be-result [data-line]')].map((n) => n.textContent)"));
        const batches = ilconto.sent('/api/v1/import/review-batches').length;
        await click('#be-screen-go');
        await result(before);
        // Sent there (the line may say how the run ended a moment before the send is done).
        assert.equal(await until(() => ilconto.sent('/api/v1/import/review-batches').length === batches + 1), true);
        // Disconnect, from the home's foot: Your Il Conto back.
        await home(world, panel);
        await click('#be-ic-disconnect');
        assert.equal(await until(() => evaluate("!document.getElementById('be-ic').hidden && document.getElementById('be-ic-foot').hidden")), true);
        assert.equal(await until(() => evaluate("document.getElementById('be-ic-chip').textContent === 'Not connected'")), true);
      } finally {
        await world.browser.closeTab(panel);
      }
    });
  });
}
