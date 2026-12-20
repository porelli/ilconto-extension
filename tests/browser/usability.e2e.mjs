// SPDX-License-Identifier: AGPL-3.0-or-later
// The two findings of the usability review of 2026-12-11 that showed only in Firefox
// (docs/usability/2026-12-11-usability-review.md), held in both browsers with the
// harness's own audit (tests/browser/usability/audit.mjs: axe-core, focus over Tab):
// - the pairing's "Open the approval page" (Settings › Your Il Conto since 2026-12-19)
//   keeps its contrast in both themes when the theme changes while the page is behind
//   another tab (Connect opens the approval
//   page in front of it). Firefox runs no transition in a tab out of sight, so a button
//   whose ground was animated kept the old theme's ground under the new theme's words
//   (1.28:1 light, 1.01:1 dark);
// - every control tabbed on the panel's home shows its focus, after a click on the panel
//   (a blur leaves the next Tab where the click was, part way down the page). Firefox
//   under WebDriver BiDi doesn't focus the page again when a Tab comes back to it from
//   the browser's own controls, so a walk that went past the page's end and on into it
//   found no :focus-visible anywhere; the walk now starts at the page's top and ends
//   where the focus leaves the page.
// And the panel by source (the redesign of 2026-12-19, step 2): its home and a
// source's screen at 320 px, ended and while Export all waits for the person, with no
// axe violation of WCAG 2.2 AA, no target under 24 px, no sideways scrolling, every
// focus seen. And the popup on the tab (step 3), in its states (over a source, over a
// site that isn't a source yet, on a page it doesn't run on) at its 340 px and at 200%
// zoom (400x300), in both themes: the same, and one status region. And Settings and
// the developer pages (step 5, the build page among them), at 320 px in both themes: the
// same, one status region, shown or hidden.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, addSources, exportAll, goesTo, key, screen, serve, signedIn, until } from './exporting.mjs';
import { audit } from './usability/audit.mjs';

const PANEL = [360, 860];

for (const name of BROWSERS) {
  describe(`the usability audit's Firefox findings in ${name}`, { concurrency: false }, () => {
    let world;
    let ilconto;
    let dir;
    before(async () => {
      world = await suite(name, { testAdapters: false });
      ilconto = await fakeIlConto();
      world.sites.state.loopback.add(ilconto.port);
      const examples = serve(world);
      for (const ex of examples) await signedIn(world, ex);
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-usability-'));
    });
    after(async () => {
      await world.close();
      await ilconto.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    test('the pairing\'s "Open the approval page" keeps 4.5:1 in both themes, Settings behind another tab', async () => {
      const { browser } = world;
      const panel = await browser.page('runner/settings.html#ilconto');
      const evaluate = (expression) => browser.evaluate(panel, expression);
      await browser.viewport(panel, ...PANEL);
      await until(() => evaluate("Boolean(globalThis.IlContoExportPage) && document.getElementById('be-ic-state').textContent.length > 0"));
      await evaluate(`(() => {
        const n = document.getElementById('be-ic-url');
        n.value = ${JSON.stringify(ilconto.url)};
        n.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await browser.click(panel, '#be-ic-go');
      assert.ok(await until(() => evaluate("document.getElementById('be-ic-code').textContent.trim()")), 'a code to approve');
      // Another tab in front of Settings, as the approval page Connect opened is.
      const other = await browser.open('https://driver.example/');
      try {
        assert.equal(await evaluate("getComputedStyle(document.getElementById('be-ic-pending')).display !== 'none'"), true);
        for (const theme of ['dark', 'light']) {
          const found = await audit(browser, panel, { name: `pairing-${theme}`, dir, width: PANEL[0], height: PANEL[1], theme, tabs: 0 });
          const contrast = found.axe.filter((v) => v.id === 'color-contrast');
          assert.deepEqual(contrast, [], `${theme}: ${JSON.stringify(contrast)}`);
        }
      } finally {
        await browser.closeTab(other);
        await browser.closeTab(panel);
      }
    });

    test("every control tabbed on the panel's home shows its focus, after a click on the panel", async () => {
      const { browser } = world;
      await addSources(world, serve(world));
      const panel = await browser.page('sidepanel/panel.html', { window: true });
      const evaluate = (expression) => browser.evaluate(panel, expression);
      try {
        await browser.viewport(panel, ...PANEL);
        await until(() => evaluate("document.querySelectorAll('#be-home-list > li').length === 3"));
        await browser.front(panel);
        // A person's click on the panel before they Tab (on the sources' heading): the focus starts from there.
        await browser.click(panel, '#be-src-title');
        const found = await audit(browser, panel, { name: 'sources-focus', dir, width: PANEL[0], height: PANEL[1], tabs: 80 });
        assert.deepEqual(found.focusUnseen, [], `${found.focusUnseen.length} of ${found.focusReached} unseen`);
        // The header's controls, getting started, the sources' lines, Export all, Add sources and Change: all of them reached.
        assert.ok(found.focusReached >= 10, `${found.focusReached} reached`);
      } finally {
        await browser.closeTab(panel);
      }
    });

    /**
     * What the audit found that breaks WCAG 2.2 AA at 320 px: axe's WCAG rules, small targets, sideways scrolling, a
     * focus unseen. Every box and radio is 24 px (runner/settings.css), so none is let off.
     */
    const failing = (found) => ({ axe: found.axe.filter((v) => v.wcag.length > 0), small: found.small, sideways: found.sideways, unseen: found.focusUnseen });
    const CLEAN = { axe: [], small: [], sideways: 0, unseen: [] };

    test('a source waiting for the person at 320 px: its screen in WCAG 2.2 AA, its home line in words', async () => {
      const { browser } = world;
      const examples = serve(world);
      await signedIn(world, examples[0], false);
      await addSources(world, examples);
      const panel = await browser.page('sidepanel/panel.html', { window: true });
      const evaluate = (expression) => browser.evaluate(panel, expression);
      try {
        await until(() => evaluate("document.querySelectorAll('#be-home-list > li').length === 3"));
        // Export all from the panel, as files (not saved by it: those of the ones that end meanwhile stay in the background).
        assert.deepEqual(await goesTo(world, panel, { files: true }), { ilconto: false, files: true });
        await evaluate("(() => { HTMLAnchorElement.prototype.click = function () {}; document.getElementById('be-export-all').scrollIntoView({ block: 'center' }); return true; })()");
        await browser.click(panel, '#be-export-all');
        assert.equal(await until(() => evaluate("/^Now: waiting for you\\. /.test(document.getElementById('be-screen-status').textContent)")), true, 'the screen of the source waiting');
        await browser.front(panel);
        assert.deepEqual(failing(await audit(browser, panel, { name: 'waiting-320', dir, width: 320, height: 700, tabs: 20 })), CLEAN);
      } finally {
        await action(world, { action: 'export-stop' }).catch(() => null);
        await until(async () => !(await action(world, { action: 'export-state' })).running);
        await signedIn(world, examples[0]);
        await browser.closeTab(panel);
      }
    });

    test("the home and a source's screen at 320 px, in both themes, its history open: WCAG 2.2 AA, every focus seen", async () => {
      const { browser } = world;
      const examples = serve(world);
      await addSources(world, examples);
      await exportAll(world, { ilconto: false, files: true });
      const panel = await browser.page('sidepanel/panel.html', { window: true });
      const evaluate = (expression) => browser.evaluate(panel, expression);
      try {
        await until(() => evaluate("document.querySelectorAll('#be-home-list > li').length === 3"));
        await browser.front(panel);
        for (const theme of ['light', 'dark']) assert.deepEqual(failing(await audit(browser, panel, { name: `home-320-${theme}`, dir, width: 320, height: 700, theme, tabs: 40 })), CLEAN, `home, ${theme}`);
        await screen(world, panel, key(examples[2]));
        await evaluate("(() => { document.getElementById('be-history').open = true; return true; })()");
        await until(() => evaluate("document.querySelectorAll('#be-result [data-line]').length > 0"));
        for (const theme of ['light', 'dark']) assert.deepEqual(failing(await audit(browser, panel, { name: `screen-320-${theme}`, dir, width: 320, height: 700, theme, tabs: 40 })), CLEAN, `screen, ${theme}`);
        assert.deepEqual(await evaluate("[...document.querySelectorAll('#be-source [role=status], #be-source [role=alert], #be-source [aria-live]')].map((n) => n.id)"), ['be-screen-status'], 'one status region on the screen');
      } finally {
        await browser.closeTab(panel);
      }
    });

    test("the popup's states, at its width and at 200% zoom, in both themes: WCAG 2.2 AA, every focus seen, one status region", async () => {
      const { browser } = world;
      const examples = serve(world);
      await addSources(world, [examples[0]]);
      // The broker's site, not a source: "Add and export".
      await action(world, { action: 'export-source-remove', key: key(examples[1]) }).catch(() => null);
      const tabs = [];
      const popup = await browser.page('runner/popup.html');
      const evaluate = (expression) => browser.evaluate(popup, expression);
      const over = async (ex) => {
        tabs.push(await browser.open(ex.setup.page.url));
        const tabId = (await browser.send({ ilcontoTest: 'tab', prefix: ex.setup.page.url })).value;
        await evaluate(`IlContoPopup.show({ id: ${tabId}, windowId: 0 }).then(() => true)`);
      };
      try {
        const states = [
          ['source', () => over(examples[0]), "document.getElementById('be-popup-go').textContent === 'Export Example Bank'"],
          ['not-a-source', () => over(examples[1]), "document.getElementById('be-popup-go').textContent === 'Add and export' && Boolean(document.getElementById('be-popup-once'))"],
          // Its own tab: a page it doesn't run on, not connected.
          ['off', () => evaluate('(globalThis.browser || globalThis.chrome).tabs.getCurrent().then((t) => IlContoPopup.show({ id: t.id, windowId: t.windowId })).then(() => true)'), "!document.getElementById('be-popup-off').hidden && Boolean(document.getElementById('be-popup-setup')) && document.getElementById('be-popup-pause').hidden"],
        ];
        for (const [state, show, ready] of states) {
          await show();
          assert.equal(await until(() => evaluate(ready)), true, state);
          // Its pause folded open, as a person would, where it shows.
          await evaluate("(() => { const m = document.getElementById('be-pause-more'); if (m && !m.hidden && m.offsetParent !== null) m.open = true; return true; })()");
          await browser.front(popup);
          for (const theme of ['light', 'dark']) {
            for (const [width, height] of [[340, 600], [400, 300]]) {
              assert.deepEqual(failing(await audit(browser, popup, { name: `popup-${state}-${width}-${theme}`, dir, width, height, theme, tabs: 20 })), CLEAN, `${state}, ${width}x${height}, ${theme}`);
            }
          }
          assert.deepEqual(await evaluate("[...document.querySelectorAll('[role=status]')].map((n) => n.id)"), ['be-popup-status'], `${state}: one status region`);
        }
      } finally {
        await browser.closeTab(popup);
        for (const tab of tabs) await browser.closeTab(tab);
      }
    });

    test('Settings and the developer pages at 320 px, in both themes: WCAG 2.2 AA, every focus seen, one status region', async () => {
      const { browser } = world;
      const pages = [
        // Settings, Add sources open (#add): every part a person sets up.
        ['settings', 'runner/settings.html#add', "Boolean(globalThis.IlContoSettings) && document.querySelectorAll('#be-add-list li').length > 0"],
        ['scripts', 'runner/adapters.html', "document.querySelectorAll('.be-dev-nav a').length === 4 && document.getElementById('be-build').textContent.length > 0"],
        ['catalogue', 'runner/catalogue.html', "document.getElementById('be-entries-empty') !== null && document.getElementById('be-build').textContent.length > 0"],
        ['publish', 'runner/publish.html', "document.getElementById('be-build').textContent.length > 0"],
        // The build page, opened without a site: its phase said in the one status region.
        ['build', 'runner/build.html', "document.getElementById('be-build').textContent.length > 0 && document.getElementById('be-status').textContent.length > 0"],
      ];
      for (const [which, file, ready] of pages) {
        const page = await browser.page(file);
        try {
          assert.equal(await until(() => browser.evaluate(page, ready)), true, which);
          for (const theme of ['light', 'dark']) assert.deepEqual(failing(await audit(browser, page, { name: `${which}-320-${theme}`, dir, width: 320, height: 700, theme, tabs: 60 })), CLEAN, `${which}, ${theme}`);
          // Shown or not (a hidden alert is a second region as soon as it shows), but the stale build's "Reload the extension", first on every surface.
          assert.deepEqual(await browser.evaluate(page, "[...document.querySelectorAll('[role=status], [role=alert]:not(#be-stale), [aria-live]')].map((n) => n.id)"), ['be-status'], `${which}: one status region`);
        } finally {
          await browser.closeTab(page);
        }
      }
    });
  });
}
