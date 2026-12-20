// SPDX-License-Identifier: AGPL-3.0-or-later
// One true state per row, tab and site (the usability review of 2026-12-17,
// Il Conto's docs/superpowers/notes/2026-12-17-usability-seams.md), in both
// browsers, on the synthetic sites against the stand-in Il Conto:
// - S13: while Export all waits for a sign-in, a source that ended says its
//   last run and export as the run that just ended, with no "This update"
//   tag beside "Not run yet"; the pinned bar counts once; a Run that is off
//   says why in sight;
// - S11: a source whose site changed says so where it ended, with the ways
//   on its adapter has (Report it, for one of the extension's own, to its
//   repository; its Details), and no "Export again", which would fail the
//   same way;
// - S16: after "Export now" on a site, with Il Conto not answering, "On this
//   site" still names the site's adapter beside the pause that says it runs
//   there, and the pinned bar names what failed; the popup's sites are the
//   tab its pause is over;
// - S27: the popup doesn't scroll sideways when it scrolls down, its
//   content all in sight;
// - S29: at 320 px, in French, the panel's name fits, the connection is said
//   beside it, and an icon's name shows on keyboard focus.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, eventually, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, addSources, connect, key, serve, signedIn } from './exporting.mjs';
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

    test('S13: while one source waits for its sign-in, the ended ones say their last run and export, counted once; Run off says why', async () => {
      const [bank, broker] = examples;
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      try {
        await world.browser.evaluate(panel, "(() => { IlContoPanelViews.show('sources'); return true; })()");
        await eventually(() => world.browser.evaluate(panel, "document.querySelectorAll('#be-src-list .be-source-run').length === 3"), 'the sources never showed');
        // Export all to Il Conto, from the panel as a person does it.
        await world.browser.evaluate(panel, "(() => { const b = document.getElementById('be-to-ilconto'); if (!b.checked) b.click(); const f = document.getElementById('be-to-files'); if (f.checked) f.click(); document.getElementById('be-export-all').scrollIntoView({ block: 'center' }); return true; })()");
        await world.browser.click(panel, '#be-export-all');
        // The bank waits for the person; the broker and the store ended.
        await eventually(async () => {
          const s = await action(world, { action: 'export-state' });
          return s.running && s.results.some((r) => r.waiting === true) && s.results.filter((r) => r.status === 'complete').length === 2;
        }, 'the export never waited for the sign-in with the others done');
        const row = `#be-src-list li[data-key="${key(broker)}"]`;
        const brokerRow = await eventually(async () => {
          const shown = await textOf(panel, row);
          return shown && /Last run .*complete/.test(shown) && shown;
        }, 'the broker\'s row never said its last run');
        assert.doesNotMatch(brokerRow, /This update|Not run yet|Not exported yet/, brokerRow);
        assert.match(brokerRow, /Last sent to Il Conto/);
        // The bank's row says only that it waits for you (the panel redraws it after the state says so).
        const bankRow = `#be-src-list li[data-key="${key(bank)}"]`;
        assert.match(await eventually(async () => {
          const shown = await textOf(panel, bankRow);
          return shown && /Waiting for you to sign in/.test(shown) && shown;
        }, 'the bank\'s row never said it waits for the sign-in'), /Waiting for you to sign in/);
        // One count: the pinned line says it, no second line repeats it.
        assert.equal(await eventually(async () => (await textOf(panel, '#be-pinned-text')) === '2 done · 1 to go', 'the pinned bar never counted the two done'), true);
        assert.equal(await textOf(panel, '#be-pinned-counts'), null);
        // Run off, and why, in sight.
        assert.equal(await world.browser.evaluate(panel, `document.querySelector(${JSON.stringify(`${row} .be-source-run`)}).disabled`), true);
        assert.equal(await textOf(panel, '#be-src-busy'), "Export all is running: each source's Run is off until it ends.");
        await action(world, { action: 'export-skip', key: key(bank) });
        await ended();
        assert.equal(await eventually(async () => (await textOf(panel, '#be-src-busy')) === null, 'the note stayed after the end'), true);
      } finally {
        const signIn = await world.browser.find('bank.example/');
        if (signIn) await world.browser.closeTab(signIn).catch(() => null);
        await world.browser.closeTab(panel);
      }
    });

    test('S11: a site that changed says so where it ended, with Report it and its Details, and no Export again', async () => {
      const [bank] = examples;
      await signedIn(world, bank, true);
      const before = world.sites.state.site;
      const changed = bank.site.changes().find((c) => /renamed-class/.test(c));
      world.sites.state.site = new Sites(before.sites.map((s) => (s === bank.site ? s.withChange(changed) : s)));
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      try {
        await world.browser.evaluate(panel, "(() => { IlContoPanelViews.show('sources'); return true; })()");
        // Its own Run, to files, as a person runs one source.
        const row = `#be-src-list li[data-key="${key(bank)}"]`;
        await eventually(() => world.browser.evaluate(panel, `(() => { const b = document.querySelector(${JSON.stringify(`${row} .be-source-run`)}); return Boolean(b && !b.disabled); })()`), 'the bank\'s Run was never there');
        await world.browser.evaluate(panel, `document.querySelector(${JSON.stringify(`${row} .be-source-run`)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(panel, `${row} .be-source-run`);
        await world.browser.click(panel, `${row} .be-run-menu [data-to="files"]`);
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
          const shown = await textOf(panel, '#be-results');
          return shown && /Report it/.test(shown) && shown;
        }, 'the changed site\'s line never offered Report it');
        assert.match(line, /Example Bank's site changed, so its site script can't read it/);
        assert.match(line, /the fixed version comes with an update of the extension/);
        assert.match(line, /Details of Example Bank/);
        assert.doesNotMatch(line, /Export Example Bank again/);
        assert.equal(await world.browser.evaluate(panel, "[...document.querySelectorAll('#be-results button')].find((b) => b.textContent === 'Report it').getAttribute('aria-label')"), "Report to Example Bank's maintainers that its site changed");
        // The pinned bar names it too, once the export ended.
        assert.match(await eventually(() => textOf(panel, '#be-pinned-unwell'), 'the pinned bar named nothing'), /^Example Bank: the site changed/);
      } finally {
        world.sites.state.site = before;
        await world.browser.closeTab(panel);
      }
    });

    test('S16: after Export now with Il Conto not answering, On this site still names the site\'s adapter; the bar names what failed; the popup\'s sites are its tab\'s', async () => {
      const broker = examples[1];
      const panel = await world.browser.page('sidepanel/panel.html');
      const tab = await world.browser.open(broker.setup.page.url);
      const here = `#be-here [data-key="${key(broker)}"]`;
      try {
        // The panel beside the broker's tab.
        await world.browser.front(tab);
        await world.browser.front(panel);
        await eventually(async () => /Example Broker/.test((await textOf(panel, here)) || ''), 'On this site never named the broker');
        await ilconto.close();
        await world.browser.evaluate(panel, "(() => { IlContoPanelViews.show('site'); const i = document.getElementById('be-here-to-ilconto'); if (!i.checked) i.click(); const f = document.getElementById('be-here-to-files'); if (f.checked) f.click(); return true; })()");
        await world.browser.evaluate(panel, `document.querySelector(${JSON.stringify(`${here} button`)}).click()`);
        await ended();
        // The run's copy of the tab closed: the panel is back on the broker's tab, every part of it.
        const said = await eventually(async () => {
          const item = await textOf(panel, here);
          return item && /Last run .*failed/.test(item) && item;
        }, 'On this site lost the broker after the run');
        assert.match(said, /^Example Broker/);
        assert.equal(await textOf(panel, '#be-here-none'), null, 'never "no adapter" beside it');
        assert.equal(await textOf(panel, '#be-pause-state'), 'The extension runs on Example Broker.');
        assert.match(await eventually(() => textOf(panel, '#be-pinned-unwell'), 'the pinned bar named nothing'), /^Example Broker: failed · /);
        // The popup over the broker's tab: its pause and the sites that tab reached, the same tab's.
        const popup = await world.browser.page('runner/popup.html');
        try {
          const tabId = (await world.browser.send({ ilcontoTest: 'tab', prefix: broker.setup.page.url })).value;
          await world.browser.evaluate(popup, `IlContoPopup.show({ id: ${tabId}, windowId: 0 }).then(() => true)`);
          assert.equal(await textOf(popup, '#be-pause-state'), 'The extension runs on Example Broker.');
          const sites = await eventually(() => textOf(popup, '#be-browsing-host'), 'the popup showed no sites');
          assert.doesNotMatch(sites, /isn't on a site an installed site script supports/, sites);
          assert.match(sites, /^Sites this tab reached ?Example Broker, since /);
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
        await world.browser.viewport(popup, 340, 300);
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
