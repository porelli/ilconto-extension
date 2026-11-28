// SPDX-License-Identifier: AGPL-3.0-or-later
// The shared source pages in both browsers (ADR-1041):
// - the conformance fixtures (Il Conto's ADR-1038): every case drawn by the
//   extension's DOM renderer in the browser, with its own Intl, shows the
//   lines Il Conto's web app is held to, in English and French;
// - the side panel is the sources list with the three things: its sources
//   in the shared rows, "Update all" to Il Conto and as files (its choices
//   in the shared words, each marked with its language), "To Il Conto"
//   alone from a source's Run, and "Save files" alone, each a person's
//   click, against the stand-in Il Conto on this computer, the progress in
//   the shared view; while it goes on, the source it runs says so in its
//   row and no "Run" can be pressed.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, addSources, connect, key, serve, signedIn, sleep, until } from './exporting.mjs';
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
          return ${JSON.stringify(cases)}.map((c) => ui.linesOf(ui.drawCase(document, c)));
        })()`);
        assert.equal(drawn.length, cases.length);
        for (const [i, c] of cases.entries()) assert.deepEqual(drawn[i], c.lines, `${c.part}: ${c.name} (${c.language})`);
      } finally {
        await world.browser.closeTab(panel);
      }
    });

    test('the side panel: the sources in the shared rows; Update all, To Il Conto and Save files, each from a click; a running source said in its row', async () => {
      await connect(world, ilconto);
      await addSources(world, examples);
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      const text = (id) => world.browser.evaluate(panel, `document.getElementById(${JSON.stringify(id)}).textContent`);
      const lines = (id) => world.browser.evaluate(panel, `[...document.getElementById(${JSON.stringify(id)}).querySelectorAll('[data-line]')].map((n) => n.textContent)`);
      const set = (id, on) => world.browser.evaluate(panel, `(() => { const b = document.getElementById(${JSON.stringify(id)}); if (b.checked !== ${on}) b.click(); return b.checked; })()`);
      // A person's click, the button scrolled into view first (Firefox's pointer stays in the viewport).
      const click = async (selector) => {
        await world.browser.evaluate(panel, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(panel, selector);
      };
      /** Until the export's progress says it is done, its lines then. */
      const ended = async () => until(async () => {
        const shown = await lines('be-results');
        return shown.some((l) => l.startsWith('Done: ')) && !(await world.browser.evaluate(panel, "document.getElementById('be-export-all').disabled")) && shown;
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
        const bank = rows.slice(0, rows.indexOf('Run') + 1);
        assert.deepEqual(bank, ['EB', 'Example Bank', 'Code adapter', 'Reads accounts, transactions, balances, and statements', 'Where it runs: the extension', 'For Canada', 'Not run yet', 'Sign in', 'Details', 'Run']);
        // Each shared line says its language; the choices are the shared words, with their hints.
        assert.deepEqual(await world.browser.evaluate(panel, "[...new Set([...document.querySelectorAll('#be-src-list [data-line]')].map((n) => n.lang))]"), ['en']);
        assert.deepEqual(await world.browser.evaluate(panel, "['be-to-ilconto-label', 'be-to-files-label'].map((id) => [document.getElementById(id).textContent, document.getElementById(id).lang])"), [['To Il Conto', 'en'], ['Save files', 'en']]);
        assert.equal(await text('be-to-files-hint'), "What each source reads is saved as files on this device; nothing is imported.");
        assert.equal(await text('be-export-all'), 'Update all');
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
        // Update all, to Il Conto and as files.
        assert.equal(await set('be-to-ilconto', true), true);
        assert.equal(await set('be-to-files', true), true);
        await click('#be-export-all');
        const all = await ended();
        const seen = await world.browser.evaluate(panel, 'window.__rows');
        assert.ok(seen.some((r) => r.running === 1 && r.off), JSON.stringify(seen));
        assert.ok(seen.every((r) => r.running <= 1), 'one source runs at a time');
        assert.deepEqual(all.slice(0, 2), ['Update all: to Il Conto', '3 of 3 done'], JSON.stringify(all));
        assert.deepEqual(all.slice(2, 8).filter((_, i) => i % 2 === 0), ['Example Bank', 'Example Broker', 'Example Store']);
        assert.ok(all.slice(2, 8).filter((_, i) => i % 2 === 1).every((l) => l.startsWith('complete')), JSON.stringify(all));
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
        // To Il Conto alone, from the bank's Run.
        const batches = ilconto.sent('/api/v1/import/review-batches').length;
        const files = (await world.browser.evaluate(panel, 'window.__saved.length'));
        assert.equal(await set('be-to-files', false), false);
        await world.browser.evaluate(panel, `(() => {
          const b = [...document.querySelectorAll('#be-src-list button')].find((x) => x.getAttribute('aria-label') === 'Run: Example Bank');
          b.id = 'test-run-bank';
          return true;
        })()`);
        await click('#test-run-bank');
        const one = await ended();
        assert.deepEqual(one, ['Run Example Bank: to Il Conto', '1 of 1 done', 'Example Bank', one[3], 'Done: 1 complete']);
        assert.match(one[3], /^complete · \d+ rows? read$/);
        assert.equal(ilconto.sent('/api/v1/import/review-batches').length, batches + 1);
        await sleep(500);
        assert.equal(await world.browser.evaluate(panel, 'window.__saved.length'), files, 'no files saved');

        // Save files alone: nothing more sent to Il Conto.
        const sent = ilconto.requests.length;
        assert.equal(await set('be-to-ilconto', false), false);
        assert.equal(await set('be-to-files', true), true);
        await click('#be-export-all');
        const own = await ended();
        assert.deepEqual(own.slice(0, 2), ['Update all: save files', '3 of 3 done']);
        const more = await until(() => world.browser.evaluate(panel, `window.__saved.length >= ${files + 5} && window.__saved.slice(${files})`));
        assert.ok(more.some((f) => /grants\.csv$/.test(f)), JSON.stringify(more));
        assert.equal(ilconto.requests.filter((r) => r.path.startsWith('/api/v1/import/')).length, ilconto.requests.slice(0, sent).filter((r) => r.path.startsWith('/api/v1/import/')).length, 'nothing imported');
        const sources = await action(world, { action: 'export-sources' });
        assert.ok(sources.every((s) => s.last.files !== null), 'each source saved as files');
        assert.ok(sources.some((s) => s.key === key(examples[0])));
      } finally {
        await world.browser.closeTab(panel);
      }
    });
  });
}
