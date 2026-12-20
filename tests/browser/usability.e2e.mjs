// SPDX-License-Identifier: AGPL-3.0-or-later
// The two findings of the usability review of 2026-12-11 that showed only in Firefox
// (docs/usability/2026-12-11-usability-review.md), held in both browsers with the
// harness's own audit (tests/browser/usability/audit.mjs: axe-core, focus over Tab):
// - the pairing's "Open the approval page" keeps its contrast in both themes when the
//   theme changes while the panel is behind another tab (Connect opens the approval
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
// focus seen.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, addSources, exportAll, key, screen, serve, signedIn, until } from './exporting.mjs';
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

    test('the pairing\'s "Open the approval page" keeps 4.5:1 in both themes, the panel behind another tab', async () => {
      const { browser } = world;
      const panel = await browser.page('sidepanel/panel.html');
      const evaluate = (expression) => browser.evaluate(panel, expression);
      await browser.viewport(panel, ...PANEL);
      await until(() => evaluate("typeof IlContoPanelScreens !== 'undefined'"));
      await evaluate(`(() => {
        IlContoPanelScreens.show(null, { person: true });
        const n = document.getElementById('be-ic-url');
        n.value = ${JSON.stringify(ilconto.url)};
        n.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await browser.click(panel, '#be-ic-go');
      assert.ok(await until(() => evaluate("document.getElementById('be-ic-code').textContent.trim()")), 'a code to approve');
      // Another tab in front of the panel, as the approval page Connect opened is.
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
        // A person's click on the panel before they Tab: the focus starts from there.
        await browser.click(panel, '#be-add-title');
        assert.equal(await evaluate("document.getElementById('be-add').open"), true);
        const found = await audit(browser, panel, { name: 'sources-focus', dir, width: PANEL[0], height: PANEL[1], tabs: 80 });
        assert.deepEqual(found.focusUnseen, [], `${found.focusUnseen.length} of ${found.focusReached} unseen`);
        // The header's controls, the sources' lines and Add sources: all of them reached.
        assert.ok(found.focusReached >= 15, `${found.focusReached} reached`);
      } finally {
        await browser.closeTab(panel);
      }
    });

    /**
     * What the audit found that breaks WCAG 2.2 AA at 320 px: axe's WCAG rules, small targets, sideways scrolling, a
     * focus unseen. A 20 px box with its label 6 px off passes 2.5.8 by its spacing (runner/export.css), so not counted.
     */
    const BOX = /^input#be-(to-ilconto|to-files) /;
    const failing = (found) => ({ axe: found.axe.filter((v) => v.wcag.length > 0), small: found.small.filter((s) => !BOX.test(s.what)), sideways: found.sideways, unseen: found.focusUnseen });
    const CLEAN = { axe: [], small: [], sideways: 0, unseen: [] };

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
        await evaluate("(() => { document.getElementById('be-history').open = true; document.getElementById('be-manage').open = true; return true; })()");
        await until(() => evaluate("document.querySelectorAll('#be-result [data-line]').length > 0"));
        for (const theme of ['light', 'dark']) assert.deepEqual(failing(await audit(browser, panel, { name: `screen-320-${theme}`, dir, width: 320, height: 700, theme, tabs: 40 })), CLEAN, `screen, ${theme}`);
        assert.deepEqual(await evaluate("[...document.querySelectorAll('#be-source [role=status]')].filter((n) => !n.matches('.be-log-status, .be-owner-said')).map((n) => n.id)"), ['be-screen-status']);
      } finally {
        await browser.closeTab(panel);
      }
    });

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
        await evaluate("(() => { const b = document.getElementById('be-to-ilconto'); if (b.checked) b.click(); const f = document.getElementById('be-to-files'); if (!f.checked) f.click(); HTMLAnchorElement.prototype.click = function () {}; document.getElementById('be-export-all').scrollIntoView({ block: 'center' }); return true; })()");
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
  });
}
