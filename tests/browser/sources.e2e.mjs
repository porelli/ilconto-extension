// SPDX-License-Identifier: AGPL-3.0-or-later
// The shared source pages in both browsers (ADR-1041):
// - the conformance fixtures (Il Conto's ADR-1038): every case drawn by the
//   extension's DOM renderer in the browser, with its own Intl, shows the
//   lines Il Conto's web app is held to, in English and French;
// - the panel in a tab (the redesign of 2026-12-19, step 5: the sources page
//   in a tab became it): Export all to Il Conto and as files, each from a
//   person's click, against the stand-in Il Conto on this computer, each
//   source's line saying it runs (one at a time), then how it ended; a
//   source's own export from its screen, where Settings › Updating says
//   (its choices in the shared words, each marked with its language); "Save
//   files" alone;
// - the side panel on a supported site not yet a source (the redesign of
//   2026-12-19, step 2): its screen offers "Add and export" and a quiet "Just
//   this once" (on that tab as it is, adding no source); off a supported
//   site, the home;
// - Remove in Settings › Sources, then Undo from the page's one status region.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, addSources, connect, home, key, screen, serve, signedIn, sleep, until } from './exporting.mjs';
import { fixture } from '../helpers/source-pages.mjs';

const { cases } = fixture('conformance.json');

for (const name of BROWSERS) {
  describe(`the shared source pages in ${name}`, { concurrency: false }, () => {
    let world;
    let ilconto;
    let examples;
    before(async () => {
      world = await suite(name);
      ilconto = await fakeIlConto();
      world.sites.state.loopback.add(ilconto.port);
      examples = serve(world);
      for (const ex of examples) await signedIn(world, ex);
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    test("every conformance case shows the fixtures' lines, drawn in the panel's page", async () => {
      const panel = await world.browser.page('sidepanel/panel.html');
      try {
        const drawn = await world.browser.evaluate(panel, `(() => {
          const ui = globalThis.IlContoSourcePagesUi;
          return ${JSON.stringify(cases)}.map((c) => ui.shownOf(ui.drawCase(document, c), c.part));
        })()`);
        assert.equal(drawn.length, cases.length);
        for (const [i, c] of cases.entries()) assert.deepEqual(drawn[i], c.lines, `${c.part}: ${c.name} (${c.language})`);
      } finally {
        await world.browser.closeTab(panel);
      }
    });

    /** Settings › Updating, as a person sets it: where Export all (and each source's own export) sends. */
    async function goesTo(to) {
      const settings = await world.browser.page('runner/settings.html#updating');
      try {
        await until(() => world.browser.evaluate(settings, "document.getElementById('be-to-files-label').textContent.length > 0 && /^Connected to /.test(document.getElementById('be-ic-state').textContent)"));
        for (const [id, on] of [['be-to-ilconto', to.ilconto], ['be-to-files', to.files]]) {
          await world.browser.evaluate(settings, `document.getElementById('${id}').scrollIntoView({ block: 'center' })`);
          if ((await world.browser.evaluate(settings, `document.getElementById('${id}').checked`)) !== on) await world.browser.click(settings, `#${id}`);
        }
        return world.browser.evaluate(settings, "['be-to-ilconto', 'be-to-files'].map((id) => document.getElementById(id).checked)");
      } finally {
        await world.browser.closeTab(settings);
      }
    }

    test("the panel in a tab: Export all to Il Conto and as files, each source's line saying it runs, then how it ended; a source's own export where Settings says; Save files alone", async () => {
      await connect(world, ilconto);
      await addSources(world, examples);
      // Where it goes, in Settings › Updating: the shared words, each marked with its language.
      const settings = await world.browser.page('runner/settings.html#updating');
      try {
        await until(() => world.browser.evaluate(settings, "document.getElementById('be-to-files-label').textContent.length > 0"));
        assert.deepEqual(await world.browser.evaluate(settings, "['be-to-ilconto-label', 'be-to-files-label'].map((id) => [document.getElementById(id).textContent, document.getElementById(id).lang])"), [['To Il Conto', 'en'], ['Save files', 'en']]);
        assert.equal(await world.browser.evaluate(settings, "document.getElementById('be-to-files-hint').textContent"), "What each source reads is saved as files on this device; nothing is imported.");
      } finally {
        await world.browser.closeTab(settings);
      }
      assert.deepEqual(await goesTo({ ilconto: true, files: true }), [true, true]);
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      const text = (id) => world.browser.evaluate(panel, `document.getElementById(${JSON.stringify(id)}).textContent`);
      const states = () => world.browser.evaluate(panel, "[...document.querySelectorAll('#be-home-list .be-home-source')].map((b) => [b.querySelector('.be-home-name').textContent, b.querySelector('.be-home-state').textContent])");
      // A person's click, the button scrolled into view first (Firefox's pointer stays in the viewport).
      const click = async (selector) => {
        await world.browser.evaluate(panel, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(panel, selector);
      };
      /** Until the export started after `since` ended and the home can export again: its state then. */
      const ended = (since) => until(async () => {
        const s = await action(world, { action: 'export-state' });
        return s.started_at !== since && !s.running && !(await world.browser.evaluate(panel, "document.getElementById('be-export-all').disabled")) && s;
      });
      const startedAt = async () => (await action(world, { action: 'export-state' })).started_at || null;
      try {
        // Its downloads recorded, as the page saves each file (an anchor's click).
        await world.browser.evaluate(panel, `(() => {
          window.__saved = [];
          HTMLAnchorElement.prototype.click = function () { window.__saved.push(this.download); };
          return true;
        })()`);
        await home(world, panel);
        // The sources, a line each; where Export all goes, as Settings says.
        assert.deepEqual((await until(async () => {
          const shown = await states();
          return shown.length === 3 && shown;
        })).map(([n]) => n), ['Example Bank', 'Example Broker', 'Example Store']);
        assert.equal(await until(async () => (await text('be-ex-goes')) === 'It goes to Il Conto and to files.'), true);
        assert.equal(await text('be-export-all'), 'Export all');
        // While it goes on, what the lines show: recorded at each change of the list.
        await world.browser.evaluate(panel, `(() => {
          window.__lines = [];
          const list = document.getElementById('be-home-list');
          new MutationObserver(() => {
            window.__lines.push(list.querySelectorAll('.be-home-source.be-tone-live').length);
          }).observe(list, { childList: true, subtree: true, attributes: true, characterData: true });
          return true;
        })()`);
        // Export all, to Il Conto and as files.
        let since = await startedAt();
        await click('#be-export-all');
        const all = await ended(since);
        assert.deepEqual(all.results.map((r) => [r.name, r.status]), [['Example Bank', 'complete'], ['Example Broker', 'complete'], ['Example Store', 'complete']], JSON.stringify(all.results));
        const seen = await world.browser.evaluate(panel, 'window.__lines');
        assert.ok(seen.some((n) => n === 1), JSON.stringify(seen));
        assert.ok(seen.every((n) => n <= 1), 'one source runs at a time');
        assert.equal(ilconto.sent('/api/v1/import/review-batches').length, 2, 'the bank and the broker');
        assert.equal(ilconto.sent('/api/v1/import/receipts').length, 1, 'the store');
        // Every source's files, the store's last (a bank read from its start saves several).
        const saved = await until(() => world.browser.evaluate(panel, "window.__saved.some((f) => /^example-example-store-.*receipts\\.json$/.test(f)) && window.__saved"));
        assert.ok(saved.some((f) => /^example-example-bank-\d{4}-\d\d-\d\d-transactions\.csv$/.test(f)), JSON.stringify(saved));
        assert.ok(saved.some((f) => /^example-example-store-\d{4}-\d\d-\d\d-receipts\.json$/.test(f)), JSON.stringify(saved));
        // Each line says how its last run ended now, none running.
        assert.ok((await until(async () => {
          const shown = await states();
          return shown.filter(([, l]) => /complete/i.test(l)).length === 3 && shown;
        })), JSON.stringify(await states()));
        assert.equal(await world.browser.evaluate(panel, "document.querySelectorAll('#be-home-list .be-tone-live').length"), 0);

        // A source's own export, from its screen: where Settings says, Il Conto alone now.
        assert.deepEqual(await goesTo({ ilconto: true, files: false }), [true, false]);
        const batches = ilconto.sent('/api/v1/import/review-batches').length;
        const files = await world.browser.evaluate(panel, 'window.__saved.length');
        await screen(world, panel, key(examples[0]));
        assert.equal(await until(() => world.browser.evaluate(panel, "document.querySelector('#be-now .be-screen-goes').textContent === 'It goes to your Il Conto, as Export all sends.'")), true);
        since = await startedAt();
        await click('#be-screen-go');
        const one = await ended(since);
        assert.deepEqual(one.results.map((r) => [r.name, r.status]), [['Example Bank', 'complete']]);
        assert.deepEqual([one.destinations.ilconto, one.destinations.files], [true, false]);
        assert.equal(ilconto.sent('/api/v1/import/review-batches').length, batches + 1);
        // Its result on the screen, in the shared line, with "Map them" for the rows that need an account.
        assert.match(await until(async () => {
          const t = await text('be-result');
          return /complete/.test(t) && t;
        }), /Map them/);
        await sleep(500);
        assert.equal(await world.browser.evaluate(panel, 'window.__saved.length'), files, 'no files saved');

        // Save files alone: nothing more sent to Il Conto.
        assert.deepEqual(await goesTo({ ilconto: false, files: true }), [false, true]);
        await home(world, panel);
        assert.equal(await until(async () => (await text('be-ex-goes')) === 'It goes to files on this computer.'), true);
        const sent = ilconto.requests.length;
        since = await startedAt();
        await click('#be-export-all');
        const own = await ended(since);
        assert.deepEqual([own.destinations.ilconto, own.destinations.files, own.results.length], [false, true, 3]);
        // Every source's files, whatever order the three runs save them in.
        const more = await until(() => world.browser.evaluate(panel, `(() => { const f = window.__saved.slice(${files}); return f.length >= 5 && f.some((n) => /grants\\.csv$/.test(n)) && f; })()`));
        assert.ok(more.some((f) => /grants\.csv$/.test(f)), JSON.stringify(more));
        assert.equal(ilconto.requests.filter((r) => r.path.startsWith('/api/v1/import/')).length, ilconto.requests.slice(0, sent).filter((r) => r.path.startsWith('/api/v1/import/')).length, 'nothing imported');
        const sources = await action(world, { action: 'export-sources' });
        assert.ok(sources.every((x) => x.last.files !== null), 'each source saved as files');
        assert.ok(sources.some((x) => x.key === key(examples[0])));
      } finally {
        await world.browser.closeTab(panel);
      }
    });

    test('the side panel on a supported site not yet a source: "Just this once" on that tab as it is (no source added), then "Add and export"; off a site, the home', async () => {
      const bankEx = examples[0];
      await action(world, { action: 'export-source-remove', key: key(bankEx) });
      // Where it sends, in Settings › Updating: files only.
      assert.deepEqual(await goesTo({ ilconto: false, files: true }), [false, true]);
      // The panel in a tab; the person's bank tab, opened after it, is the window's active tab.
      const panel = await world.browser.page('sidepanel/panel.html');
      const text = (id) => world.browser.evaluate(panel, `(document.getElementById(${JSON.stringify(id)}) || { textContent: '' }).textContent`);
      const results = () => world.browser.evaluate(panel, "[...document.querySelectorAll('#be-result [data-line]')].map((n) => n.textContent)");
      const tab = await world.browser.open(bankEx.setup.page.url);
      try {
        const { local, session } = bankEx.site.storage(bankEx.setup.page);
        await world.browser.evaluate(tab, `(() => {
          for (const [k, v] of Object.entries(${JSON.stringify({ ...session, ...local })})) sessionStorage.setItem(k, v);
          window.__ilcontoTestKept = 'still here';
          return true;
        })()`);
        // Example Bank's screen (the test build bundles more site scripts for the bank's host: each its own screen).
        await screen(world, panel, key(bankEx));
        assert.equal(await text('be-screen-name'), 'Example Bank');
        assert.match(await text('be-now'), /^Example Bank isn't one of your sources yet\./);
        // Its two buttons, named for what they do, reached by the keyboard; "Add and export" the one main action.
        assert.deepEqual(await world.browser.evaluate(panel, "['be-screen-go', 'be-screen-once'].map((id) => { const b = document.getElementById(id); return [b.type, b.textContent, b.getAttribute('aria-label'), b.tabIndex, b.classList.contains('primary')]; })"),
          [['button', 'Add and export', 'Add and export: Example Bank', 0, true], ['button', 'Just this once', 'Just this once: export Example Bank without adding it', 0, false]]);
        // Where it sends, as Settings › Updating says (set before the bank's tab opened): files only.
        assert.equal(await until(() => world.browser.evaluate(panel, "document.querySelector('#be-now .be-screen-goes').textContent === 'It saves files, as Export all does.'")), true);
        // Just this once: on this tab, which stays on its page, signed in, never loaded again.
        await world.browser.click(panel, '#be-screen-once');
        const done = await until(async () => {
          const shown = await results();
          return shown.length > 0 && /complete/.test(shown[0]) && shown;
        });
        assert.match(done[0], /complete/, JSON.stringify(done));
        assert.equal(await text('be-screen-name'), 'Example Bank', 'its screen stays, the result on it');
        const after = JSON.parse(await world.browser.evaluate(tab, "JSON.stringify({ href: location.href, kept: window.__ilcontoTestKept || null })"));
        assert.deepEqual(after, { href: bankEx.setup.page.url, kept: 'still here' });
        assert.equal((await action(world, { action: 'export-sources' })).some((s) => s.key === key(bankEx)), false, 'Just this once adds no source');
        // Add and export: a source with this tab's page, exported now.
        const once = await world.browser.evaluate(panel, 'IlContoExportPage.state.started_at');
        await world.browser.click(panel, '#be-screen-go');
        const added = await until(async () => (await action(world, { action: 'export-sources' })).find((s) => s.key === key(bankEx)));
        assert.equal(added.url, bankEx.setup.page.url);
        await until(async () => !(await action(world, { action: 'export-state' })).running);
        assert.equal(await until(async () => (await text('be-screen-go')) === 'Export Example Bank'), true);
        assert.equal(await until(() => world.browser.evaluate(panel, "!document.getElementById('be-screen-manage-row').hidden")), true, 'a source now: Remove and the rest in Settings');
        // The panel told that export ended too (else it follows the running source wherever the tab goes).
        assert.equal(await until(() => world.browser.evaluate(panel, `IlContoExportPage.state.started_at !== ${JSON.stringify(once)} && IlContoExportPage.state.running === false`)), true);
        // Another site's page: the home, nothing of the bank on it but its line.
        await world.browser.navigate(tab, 'https://driver.example/');
        assert.equal(await until(() => world.browser.evaluate(panel, "!document.getElementById('be-home').hidden && document.getElementById('be-source').hidden")), true);
      } finally {
        await world.browser.closeTab(tab);
        await world.browser.closeTab(panel);
      }
    });

    test('Remove a source in Settings › Sources, then Undo from a click: it is back as it was, its page, first day and last exports (the usability assessment of 2026-11-29)', async () => {
      const store = examples[2];
      const before = (await action(world, { action: 'export-sources' })).find((s) => s.key === key(store));
      assert.ok(before, 'the store is a source');
      const page = await world.browser.page('runner/settings.html#sources', { window: true });
      const click = async (selector) => {
        await world.browser.evaluate(page, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(page, selector);
      };
      try {
        const remove = `#be-src-list li[data-key="${key(store)}"] .be-destructive`;
        assert.equal(await until(() => world.browser.evaluate(page, `(document.querySelector(${JSON.stringify(remove)}) || {}).textContent || null`)), 'Remove Example Store from your sources');
        await click(remove);
        // Said in the page's one status region, its Undo focused.
        const said = await until(() => world.browser.evaluate(page, "(() => { const n = document.getElementById('be-status'); return n.querySelector('button') ? [n.textContent, n.getAttribute('role'), document.activeElement === n.querySelector('button')] : null; })()"));
        assert.deepEqual(said, ['Removed Example Store. Undo: put Example Store back', 'status', true]);
        assert.equal((await action(world, { action: 'export-sources' })).some((s) => s.key === key(store)), false);
        await click('#be-status button');
        await until(async () => (await action(world, { action: 'export-sources' })).some((s) => s.key === key(store)));
        const back = (await action(world, { action: 'export-sources' })).find((s) => s.key === key(store));
        assert.deepEqual([back.url, back.from, back.last], [before.url, before.from, before.last]);
        assert.equal(await until(() => world.browser.evaluate(page, `Boolean(document.querySelector('#be-src-list li[data-key="${key(store)}"]')) && document.getElementById('be-status').textContent === ''`)), true);
      } finally {
        await world.browser.closeTab(page);
      }
    });
  });
}
