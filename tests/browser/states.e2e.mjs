// SPDX-License-Identifier: AGPL-3.0-or-later
// One true state per row, tab and site (the usability review of 2026-12-17,
// Il Conto's docs/superpowers/notes/2026-12-17-usability-seams.md), in both
// browsers, on the synthetic sites against the stand-in Il Conto:
// - S13: while Export all waits for a sign-in, a source that ended says its
//   last run as the run that just ended, on its home line and its screen,
//   with no "Not run yet"; the source waiting says so, "1 of 3" in its
//   screen's header; a screen's Export that is off says why in sight;
// - S11: a source whose site changed says so on its screen, where it ended,
//   with the ways on its adapter has (Report it, for one of the extension's
//   own, to its repository; its Details), and no "Export again", which would
//   fail the same way;
// - S16: after an export from the screen of the tab's site, with Il Conto not
//   answering, the panel is back on that site's screen, beside the pause that
//   says it runs there, saying what failed; the popup over that tab names
//   the same source, with its pause and how its last run ended;
// - S27: the popup doesn't scroll sideways when it scrolls down, its
//   content all in sight;
// - S29: at 320 px, in French, the panel's name fits, the connection is said
//   beside it, and an icon's name shows on keyboard focus.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, eventually, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, addSources, connect, key, screen, serve, signedIn } from './exporting.mjs';
import { Sites } from './sites.mjs';

const FRENCH = { locale: 'fr-FR', prefs: { 'intl.accept_languages': 'fr', 'intl.locale.requested': 'fr' } };

for (const name of BROWSERS) {
  describe(`one true state per row, tab and site in ${name}`, { concurrency: false }, () => {
    let world;
    let ilconto;
    let examples;
    before(async () => {
      // The tests' own adapters left out: on Example Bank's site they would add their own.
      world = await suite(name, { testAdapters: false });
      ilconto = await fakeIlConto();
      world.sites.state.loopback.add(ilconto.port);
      examples = serve(world);
      const [bank, broker, store] = examples;
      await signedIn(world, bank, false);
      for (const ex of [broker, store]) await signedIn(world, ex);
      await connect(world, ilconto);
      const approval = await world.browser.find(`${ilconto.url}/`);
      if (approval) await world.browser.closeTab(approval);
      await addSources(world, examples);
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    const textOf = (page, selector) => world.browser.evaluate(page, `(() => { const n = document.querySelector(${JSON.stringify(selector)}); return n && !n.hidden ? n.textContent.replace(/\\s+/g, ' ').trim() : null; })()`);
    const ended = () => eventually(async () => {
      const state = await action(world, { action: 'export-state' });
      return !state.running && state;
    }, 'the export never ended');

    /** The home line of `ex`: its state's words. */
    const lineOf = (panel, ex) => textOf(panel, `#be-home-list .be-home-source[data-key="${key(ex)}"] .be-home-state`);

    test("S13: while one source waits for its sign-in, the ended ones say their last run, on their line and screen; the one waiting says so, \"1 of 3\"; a screen's Export off says why", async () => {
      const [bank, broker] = examples;
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      try {
        await eventually(() => world.browser.evaluate(panel, "document.querySelectorAll('#be-home-list .be-home-source').length === 3"), 'the sources never showed');
        // Export all to Il Conto, from the home as a person does it.
        await world.browser.evaluate(panel, "(() => { const b = document.getElementById('be-to-ilconto'); if (!b.checked) b.click(); const f = document.getElementById('be-to-files'); if (f.checked) f.click(); document.getElementById('be-export-all').scrollIntoView({ block: 'center' }); return true; })()");
        await world.browser.click(panel, '#be-export-all');
        // The bank waits for the person; the broker and the store ended.
        await eventually(async () => {
          const s = await action(world, { action: 'export-state' });
          return s.running && s.results.some((r) => r.waiting === true) && s.results.filter((r) => r.status === 'complete').length === 2;
        }, 'the export never waited for the sign-in with the others done');
        // The panel on the bank's screen, the source waiting: "1 of 3" in its header, nowhere else.
        assert.equal(await eventually(async () => (await textOf(panel, '#be-screen-of')) === '1 of 3' && (await textOf(panel, '#be-screen-name')) === 'Example Bank', 'the bank\'s screen never said 1 of 3'), true);
        // The home lines: the bank waits for you, the broker its last run, as the run that just ended.
        assert.equal(await eventually(async () => (await lineOf(panel, bank)) === 'Waiting for you to sign in', 'the bank\'s line never said it waits'), true);
        const brokerLine = await eventually(async () => {
          const shown = await lineOf(panel, broker);
          return shown && /complete/.test(shown) && shown;
        }, 'the broker\'s line never said its last run');
        assert.doesNotMatch(brokerLine, /Not run yet|Running|Up next/, brokerLine);
        // The broker's screen: its run ended, its Export off while Export all goes on, and why, in sight.
        await screen(world, panel, key(broker));
        assert.match(await eventually(() => textOf(panel, '#be-result [data-line]'), 'no result on the broker\'s screen'), /^complete/);
        assert.equal(await world.browser.evaluate(panel, "document.getElementById('be-screen-go').disabled"), true);
        assert.equal(await textOf(panel, '#be-now .be-screen-goes'), 'Export all is running: this export can start once it ends.');
        await action(world, { action: 'export-skip', key: key(bank) });
        await ended();
        assert.equal(await eventually(async () => (await world.browser.evaluate(panel, "document.getElementById('be-screen-go').disabled")) === false, 'its Export stayed off after the end'), true);
        assert.equal(await textOf(panel, '#be-now .be-screen-goes'), 'It goes to your Il Conto, as Export all sends.');
      } finally {
        const signIn = await world.browser.find('bank.example/');
        if (signIn) await world.browser.closeTab(signIn).catch(() => null);
        await world.browser.closeTab(panel);
      }
    });

    test('S11: a site that changed says so on its screen, where it ended, with Report it and its Details, and no Export again', async () => {
      const [bank] = examples;
      await signedIn(world, bank, true);
      const before = world.sites.state.site;
      const changed = bank.site.changes().find((c) => /renamed-class/.test(c));
      world.sites.state.site = new Sites(before.sites.map((s) => (s === bank.site ? s.withChange(changed) : s)));
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      try {
        // Its own screen's Export, to files, as a person exports one source.
        await screen(world, panel, key(bank));
        await world.browser.evaluate(panel, "(() => { const b = document.getElementById('be-to-ilconto'); if (b.checked) b.click(); const f = document.getElementById('be-to-files'); if (!f.checked) f.click(); return true; })()");
        await eventually(() => world.browser.evaluate(panel, "(() => { const b = document.getElementById('be-screen-go'); return Boolean(b && !b.disabled); })()"), 'the bank\'s Export was never there');
        await world.browser.click(panel, '#be-screen-go');
        await eventually(async () => (await action(world, { action: 'export-state' })).results.some((r) => r.key === key(bank)), 'the run never started');
        const state = await ended();
        assert.equal(state.results[0].status, 'site_changed', JSON.stringify(state.results[0]));
        // The way to report it: a new issue on the extension's repository naming the adapter and its version, nothing else.
        const help = await action(world, { action: 'export-site-changed', id: bank.manifest.id });
        assert.equal(help.origin, 'bundled');
        assert.equal(help.repository, null);
        assert.equal(new URL(help.report).searchParams.get('title'), `Site changed: ${bank.manifest.id} ${bank.manifest.version}`);
        assert.equal(new URL(help.report).searchParams.get('body'), `${bank.manifest.id} ${bank.manifest.version}`);
        const line = await eventually(async () => {
          const shown = await textOf(panel, '#be-result');
          return shown && /Report it/.test(shown) && shown;
        }, 'the changed site\'s line never offered Report it');
        assert.match(line, /Example Bank's site changed, so its site script can't read it/);
        assert.match(line, /the fixed version comes with an update of the extension/);
        assert.match(line, /Details of Example Bank/);
        assert.doesNotMatch(line, /Export Example Bank again/);
        assert.equal(await world.browser.evaluate(panel, "[...document.querySelectorAll('#be-result button')].find((b) => b.textContent === 'Report it').getAttribute('aria-label')"), "Report to Example Bank's maintainers that its site changed");
        // Its status region said how it ended, once.
        assert.match(await textOf(panel, '#be-screen-status'), /^Example Bank: the site changed/);
      } finally {
        world.sites.state.site = before;
        await world.browser.closeTab(panel);
      }
    });

    test("S16: after an export from the screen of the tab's site with Il Conto not answering, the panel is back on its screen beside its pause, saying what failed; the popup over that tab says the same", async () => {
      const broker = examples[1];
      const panel = await world.browser.page('sidepanel/panel.html');
      const tab = await world.browser.open(broker.setup.page.url);
      try {
        // The panel beside the broker's tab: the broker's screen.
        await world.browser.front(tab);
        await world.browser.front(panel);
        await eventually(async () => (await textOf(panel, '#be-screen-name')) === 'Example Broker' && (await textOf(panel, '#be-screen-pause')) !== null, 'the panel never showed the broker\'s screen');
        await ilconto.close();
        await world.browser.evaluate(panel, "(() => { const i = document.getElementById('be-to-ilconto'); if (!i.checked) i.click(); const f = document.getElementById('be-to-files'); if (f.checked) f.click(); return true; })()");
        await eventually(() => world.browser.evaluate(panel, "(() => { const b = document.getElementById('be-screen-go'); return Boolean(b && !b.disabled); })()"), 'no Export on the broker\'s screen');
        await world.browser.evaluate(panel, "(document.getElementById('be-screen-go').click(), true)");
        await ended();
        // The run's copy of the tab closed: the panel is back on the broker's screen, every part of it.
        const said = await eventually(async () => {
          const shown = await textOf(panel, '#be-result [data-line]');
          return shown && /^failed/.test(shown) && shown;
        }, 'the broker\'s screen lost its result after the run');
        assert.match(said, /^failed · /);
        assert.equal(await textOf(panel, '#be-screen-name'), 'Example Broker');
        assert.equal(await textOf(panel, '#be-pause-state'), 'The extension runs on Example Broker.');
        assert.match(await textOf(panel, '#be-screen-status'), /^Example Broker: failed · /);
        // The popup over the broker's tab: the same source, its pause, how its last run ended.
        const popup = await world.browser.page('runner/popup.html');
        try {
          const tabId = (await world.browser.send({ ilcontoTest: 'tab', prefix: broker.setup.page.url })).value;
          await world.browser.evaluate(popup, `IlContoPopup.show({ id: ${tabId}, windowId: 0 }).then(() => true)`);
          assert.equal(await textOf(popup, '#be-popup-name'), 'Example Broker');
          assert.equal(await textOf(popup, '#be-pause-state'), 'The extension runs on Example Broker.');
          assert.match(await textOf(popup, '#be-popup-last'), /: failed \(Il Conto didn't answer\)$/);
        } finally {
          await world.browser.closeTab(popup);
        }
      } finally {
        await world.browser.closeTab(tab);
        await world.browser.closeTab(panel);
      }
    });

    test('S27: the popup scrolls down without scrolling sideways', async () => {
      const popup = await world.browser.page('runner/popup.html');
      try {
        // Short enough to scroll whatever it shows (the popup over its own tab says the least: nothing to do here).
        await world.browser.viewport(popup, 340, 150);
        await eventually(() => world.browser.evaluate(popup, 'document.documentElement.scrollHeight > document.documentElement.clientHeight'), 'the popup never scrolled down');
        // Nothing to scroll sideways to: the popup keeps its width (it opens at it), what a scroll bar
        // takes comes out of its padding, and all its content is in sight.
        const seen = await world.browser.evaluate(popup, `(() => {
          const doc = document.documentElement;
          const parts = [...document.querySelectorAll('.be-header > *, .be-body > *')].filter((n) => n.offsetParent !== null);
          return { overflow: getComputedStyle(doc).overflowX, right: Math.ceil(Math.max(...parts.map((n) => n.getBoundingClientRect().right))), client: doc.clientWidth };
        })()`);
        assert.equal(seen.overflow, 'hidden');
        assert.ok(seen.right <= seen.client, `content to ${seen.right} px in ${seen.client}`);
      } finally {
        await world.browser.closeTab(popup);
      }
    });
  });

  describe(`the side panel at 320 px in a French ${name} (S29)`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name, { ...FRENCH, testAdapters: false });
    });
    after(async () => {
      await world.close();
    });

    test('the name fits, the connection is said beside it, and an icon says its name on focus', async () => {
      const panel = await world.browser.page('sidepanel/panel.html');
      try {
        await world.browser.viewport(panel, 320, 700);
        const chip = await eventually(() => world.browser.evaluate(panel, "(() => { const c = document.getElementById('be-ic-chip'); return !c.hidden && c.textContent; })()"), 'the connection was never said');
        assert.equal(chip, 'Non connectée');
        const layout = await world.browser.evaluate(panel, `(() => {
          const title = document.getElementById('be-title');
          const header = document.getElementById('be-header').getBoundingClientRect();
          const c = document.getElementById('be-ic-chip').getBoundingClientRect();
          const chip = document.getElementById('be-ic-chip');
          return { title: title.textContent, cut: title.scrollWidth > title.clientWidth || chip.scrollWidth > chip.clientWidth, inHeader: c.top >= header.top && c.bottom <= header.bottom, wide: document.documentElement.scrollWidth - document.documentElement.clientWidth };
        })()`);
        assert.deepEqual(layout, { title: 'Il Conto', cut: false, inHeader: true, wide: 0 }, await world.browser.evaluate(panel, "JSON.stringify([...document.querySelectorAll('#be-header, #be-header *')].map((n) => [n.id || n.className, Math.round(n.getBoundingClientRect().width), n.scrollWidth, n.clientWidth]))"));
        // From the connection, Tab to the first icon: its name shows under it.
        await world.browser.evaluate(panel, "(() => { document.getElementById('be-ic-chip').focus(); return true; })()");
        await world.browser.press(panel, 'Tab');
        // Its name drawn from its accessible name (Chromium computes the text, Firefox keeps `attr()`).
        const shown = await eventually(() => world.browser.evaluate(panel, "(() => { const a = document.activeElement; const tip = getComputedStyle(a, '::after').content; return a.id === 'be-export-page' && !['none', 'normal'].includes(tip) && [tip, a.getAttribute('aria-label')]; })()"), 'no name on focus');
        assert.ok(['"La page des sources, dans un onglet"', 'attr(aria-label)'].includes(shown[0]), shown[0]);
        assert.equal(shown[1], 'La page des sources, dans un onglet');
        // Not shown while nothing is on it.
        await world.browser.evaluate(panel, "(() => { document.activeElement.blur(); return true; })()");
        assert.equal(await world.browser.evaluate(panel, "getComputedStyle(document.getElementById('be-export-page'), '::after').content"), 'none');
      } finally {
        await world.browser.closeTab(panel);
      }
    });
  });
}
