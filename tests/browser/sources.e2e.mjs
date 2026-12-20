// SPDX-License-Identifier: AGPL-3.0-or-later
// The shared source pages in both browsers (ADR-1041):
// - the conformance fixtures (Il Conto's ADR-1038): every case drawn by the
//   extension's DOM renderer in the browser, with its own Intl, shows the
//   lines Il Conto's web app is held to, in English and French;
// - the sources page (runner/export.html, the engine the side panel's home
//   and screens draw over) is the sources list with the three things: its sources
//   in the shared rows, "Export all" to Il Conto and as files (its choices
//   in the shared words, each marked with its language), "To Il Conto"
//   alone from a source's Run menu (Design D), and "Save files" alone, each a person's
//   click, against the stand-in Il Conto on this computer, the progress in
//   the shared view; while it goes on, the source it runs says so in its
//   row and no "Run" can be pressed;
// - the side panel on a supported site not yet a source (the redesign of
//   2026-12-19, step 2): its screen offers "Add and export" and a quiet "Just
//   this once" (on that tab as it is, adding no source); off a supported
//   site, the home.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, addSources, connect, key, screen, serve, signedIn, sleep, until } from './exporting.mjs';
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

    test('the sources page: the sources in the shared rows; Export all, To Il Conto and Save files, each from a click; a running source said in its row', async () => {
      await connect(world, ilconto);
      await addSources(world, examples);
      const panel = await world.browser.page('runner/export.html', { window: true });
      const text = (id) => world.browser.evaluate(panel, `document.getElementById(${JSON.stringify(id)}).textContent`);
      const lines = (id) => world.browser.evaluate(panel, `[...document.getElementById(${JSON.stringify(id)}).querySelectorAll('[data-line]')].map((n) => n.textContent)`);
      const set = (id, on) => world.browser.evaluate(panel, `(() => { const b = document.getElementById(${JSON.stringify(id)}); if (b.checked !== ${on}) b.click(); return b.checked; })()`);
      // A person's click, the button scrolled into view first (Firefox's pointer stays in the viewport).
      const click = async (selector) => {
        await world.browser.evaluate(panel, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(panel, selector);
      };
      /**
       * Until the export's progress (its first line `first`: this export's,
       * never the one before still shown) says it is done, its lines then.
       */
      // A result's "N rows need an account in Il Conto" and its "Map them" link (the source pages' map line).
      const MAP = /need an account in Il Conto|^Map them$/;
      const plain = (shown) => shown.filter((l) => !MAP.test(l));
      const ended = async (first) => until(async () => {
        const shown = await lines('be-results');
        return shown[0] === first && shown.some((l) => l.startsWith('Done: ')) && !(await world.browser.evaluate(panel, "document.getElementById('be-export-all').disabled")) && shown;
      });
      try {
        // Its downloads recorded, as the page saves each file (an anchor's click).
        await world.browser.evaluate(panel, `(() => {
          window.__saved = [];
          HTMLAnchorElement.prototype.click = function () { window.__saved.push(this.download); };
          return true;
        })()`);
        assert.match(await until(async () => /^Connected to /.test(await text('be-ic-state')) && text('be-ic-state')), /^Connected to /);
        // The sources in the shared rows: name, what it is, what it reads, where it runs, its last run, and its actions.
        const rows = await until(async () => {
          const shown = await lines('be-src-list');
          return shown.filter((l) => l === 'Run').length === 3 && shown;
        });
        const bank = rows.slice(0, rows.indexOf('Remove') + 1);
        // Compact (the usability review of 2026-12-11): no kind, places or countries; Details and Remove in its "..." menu.
        assert.deepEqual(bank, ['EB', 'Example Bank', 'Reads accounts, transactions, balances, and statements', 'Not run yet', 'Run', 'Details', 'Remove']);
        // Each shared line says its language; the choices are the shared words, with their hints.
        assert.deepEqual(await world.browser.evaluate(panel, "[...new Set([...document.querySelectorAll('#be-src-list [data-line]')].map((n) => n.lang))]"), ['en']);
        assert.deepEqual(await world.browser.evaluate(panel, "['be-to-ilconto-label', 'be-to-files-label'].map((id) => [document.getElementById(id).textContent, document.getElementById(id).lang])"), [['To Il Conto', 'en'], ['Save files', 'en']]);
        assert.equal(await text('be-to-files-hint'), "What each source reads is saved as files on this device; nothing is imported.");
        assert.equal(await text('be-export-all'), 'Export all');
        // While it goes on, what the rows show: recorded at each change of the list.
        await world.browser.evaluate(panel, `(() => {
          window.__rows = [];
          const list = document.getElementById('be-src-list');
          new MutationObserver(() => {
            const runs = [...list.querySelectorAll('.be-source-run')];
            const running = [...list.querySelectorAll('[data-line]')].filter((n) => n.textContent === 'Running now').length;
            window.__rows.push({ running, off: runs.length > 0 && runs.every((b) => b.disabled) });
          }).observe(list, { childList: true, subtree: true });
          return true;
        })()`);
        // Export all, to Il Conto and as files.
        assert.equal(await set('be-to-ilconto', true), true);
        assert.equal(await set('be-to-files', true), true);
        await click('#be-export-all');
        const all = await ended('All sources: to Il Conto');
        const seen = await world.browser.evaluate(panel, 'window.__rows');
        assert.ok(seen.some((r) => r.running === 1 && r.off), JSON.stringify(seen));
        assert.ok(seen.every((r) => r.running <= 1), 'one source runs at a time');
        assert.deepEqual(all.slice(0, 2), ['All sources: to Il Conto', '3 of 3 done'], JSON.stringify(all));
        // Each source's name and state; a source whose rows need an account in Il Conto says so under them, with "Map them".
        const done = plain(all.slice(2));
        assert.ok(all.some((l) => MAP.test(l)) && all.includes('Map them'), JSON.stringify(all));
        assert.deepEqual(done.slice(0, 6).filter((_, i) => i % 2 === 0), ['Example Bank', 'Example Broker', 'Example Store']);
        assert.ok(done.slice(0, 6).filter((_, i) => i % 2 === 1).every((l) => l.startsWith('complete')), JSON.stringify(all));
        assert.equal(all.at(-1), 'Done: 3 complete');
        assert.equal(ilconto.sent('/api/v1/import/review-batches').length, 2, 'the bank and the broker');
        assert.equal(ilconto.sent('/api/v1/import/receipts').length, 1, 'the store');
        const saved = await until(() => world.browser.evaluate(panel, 'window.__saved.length >= 5 && window.__saved'));
        assert.ok(saved.some((f) => /^example-example-bank-\d{4}-\d\d-\d\d-transactions\.csv$/.test(f)), JSON.stringify(saved));
        assert.ok(saved.some((f) => /^example-example-store-\d{4}-\d\d-\d\d-receipts\.json$/.test(f)), JSON.stringify(saved));
        // Each row says its last run now.
        assert.ok((await until(async () => {
          const shown = await lines('be-src-list');
          return shown.filter((l) => /^Last run .*: complete$/.test(l)).length === 3 && shown;
        })), 'each last run said');

        // Once it ended, no row runs and every Run can be pressed.
        assert.deepEqual(await world.browser.evaluate(panel, "[[...document.querySelectorAll('#be-src-list [data-line]')].some((n) => n.textContent === 'Running now'), [...document.querySelectorAll('.be-source-run')].some((b) => b.disabled)]"), [false, false]);
        // To Il Conto alone, from the bank's Run: its menu says where before it runs (Design D), whatever Export all's boxes say.
        const batches = ilconto.sent('/api/v1/import/review-batches').length;
        const files = (await world.browser.evaluate(panel, 'window.__saved.length'));
        assert.equal(await set('be-to-files', true), true);
        await world.browser.evaluate(panel, `(() => {
          const b = [...document.querySelectorAll('#be-src-list button')].find((x) => x.getAttribute('aria-label') === 'Run: Example Bank');
          b.id = 'test-run-bank';
          document.getElementById(b.getAttribute('aria-controls')).querySelector('[data-to="ilconto"]').id = 'test-run-bank-ilconto';
          return true;
        })()`);
        await click('#test-run-bank');
        assert.deepEqual(await world.browser.evaluate(panel, "(() => { const b = document.getElementById('test-run-bank'); const m = document.getElementById(b.getAttribute('aria-controls')); return [b.getAttribute('aria-expanded'), m.hidden, [...m.querySelectorAll('button')].map((x) => [x.textContent, x.disabled]), document.activeElement.id]; })()"),
          ['true', false, [['To Il Conto', false], ['Save files', false]], 'test-run-bank-ilconto'], 'the menu open, the focus on its first choice');
        assert.equal(ilconto.sent('/api/v1/import/review-batches').length, batches, 'nothing runs until a destination is chosen');
        await click('#test-run-bank-ilconto');
        const one = await ended('Run Example Bank: to Il Conto');
        assert.deepEqual(plain(one), ['Run Example Bank: to Il Conto', '1 of 1 done', 'Example Bank', one[3], 'Done: 1 complete']);
        assert.ok(one.includes('Map them'), JSON.stringify(one));
        assert.match(one[3], /^complete · \d+ rows? read$/);
        assert.equal(ilconto.sent('/api/v1/import/review-batches').length, batches + 1);
        await sleep(500);
        assert.equal(await world.browser.evaluate(panel, 'window.__saved.length'), files, 'no files saved');

        // Save files alone: nothing more sent to Il Conto.
        const sent = ilconto.requests.length;
        assert.equal(await set('be-to-ilconto', false), false);
        assert.equal(await set('be-to-files', true), true);
        await click('#be-export-all');
        const own = await ended('All sources: save files');
        assert.deepEqual(own.slice(0, 2), ['All sources: save files', '3 of 3 done']);
        // Every source's files, whatever order the three runs save them in.
        const more = await until(() => world.browser.evaluate(panel, `(() => { const f = window.__saved.slice(${files}); return f.length >= 5 && f.some((n) => /grants\\.csv$/.test(n)) && f; })()`));
        assert.ok(more.some((f) => /grants\.csv$/.test(f)), JSON.stringify(more));
        assert.equal(ilconto.requests.filter((r) => r.path.startsWith('/api/v1/import/')).length, ilconto.requests.slice(0, sent).filter((r) => r.path.startsWith('/api/v1/import/')).length, 'nothing imported');
        const sources = await action(world, { action: 'export-sources' });
        assert.ok(sources.every((s) => s.last.files !== null), 'each source saved as files');
        assert.ok(sources.some((s) => s.key === key(examples[0])));
      } finally {
        await world.browser.closeTab(panel);
      }
    });

    test('the side panel on a supported site not yet a source: "Just this once" on that tab as it is (no source added), then "Add and export"; off a site, the home', async () => {
      const bankEx = examples[0];
      await action(world, { action: 'export-source-remove', key: key(bankEx) });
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
        // Where it sends, as Export all's boxes say: files only.
        await world.browser.evaluate(panel, "(() => { const f = document.getElementById('be-to-files'); if (!f.checked) f.click(); const i = document.getElementById('be-to-ilconto'); if (i.checked) i.click(); return true; })()");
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
        assert.equal(await until(() => world.browser.evaluate(panel, "!document.getElementById('be-manage').hidden")), true, 'a source now: Manage');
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

    test('Remove a source, then Undo from a click: it is back as it was, its page, first day and last exports (the usability assessment of 2026-11-29)', async () => {
      const store = examples[2];
      const before = (await action(world, { action: 'export-sources' })).find((s) => s.key === key(store));
      assert.ok(before, 'the store is a source');
      const panel = await world.browser.page('runner/export.html', { window: true });
      const click = async (selector) => {
        await world.browser.evaluate(panel, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(panel, selector);
      };
      try {
        const row = `#be-src-list li[data-key="${key(store)}"]`;
        const remove = `${row} .be-more-item.be-destructive`;
        assert.equal(await until(() => world.browser.evaluate(panel, `(document.querySelector(${JSON.stringify(remove)}) || {}).ariaLabel || null`)), 'Remove: Example Store');
        // In its "..." menu: opened, then Remove.
        await click(`${row} .be-more-btn`);
        await click(remove);
        const said = await until(() => world.browser.evaluate(panel, "(() => { const n = document.getElementById('be-src-status'); return n.querySelector('button') ? [n.textContent, n.getAttribute('role'), document.activeElement === n.querySelector('button')] : null; })()"));
        assert.deepEqual(said, ['Removed Example Store. Undo: put Example Store back', 'status', true]);
        assert.equal((await action(world, { action: 'export-sources' })).some((s) => s.key === key(store)), false);
        await click('#be-src-status button');
        await until(async () => (await action(world, { action: 'export-sources' })).some((s) => s.key === key(store)));
        const back = (await action(world, { action: 'export-sources' })).find((s) => s.key === key(store));
        assert.deepEqual([back.url, back.from, back.last], [before.url, before.from, before.last]);
        assert.equal(await until(() => world.browser.evaluate(panel, `Boolean(document.querySelector('#be-src-list li[data-key="${key(store)}"]')) && document.getElementById('be-src-status').textContent === ''`)), true);
      } finally {
        await world.browser.closeTab(panel);
      }
    });
  });
}
