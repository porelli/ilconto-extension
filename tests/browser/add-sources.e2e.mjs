// SPDX-License-Identifier: AGPL-3.0-or-later
// Adding sources in one screen (ADR-1350), in both browsers, with Il Conto's
// three synthetic examples (a bank, a broker, a store: three institutions)
// and the stand-in Il Conto on this computer. "Add sources" is in Settings ›
// Sources (the redesign of 2026-12-19, step 5; the panel's "Add sources"
// opens it there). Every click is a person's and counted from the moment the
// side panel is open (or, where the test opens it, Settings at Add sources):
// - "Add sources": the store ticked as Il Conto has its receipts, the bank
//   and the broker as they ran in this browser, each with its start page;
//   three sources take at most three clicks (two today: the panel's Add
//   sources, then Add); the adapters grouped by country, then by type,
//   Canada's (the examples') first and open;
// - "Remove N sources" on the ticked ones (Settings' rows), and one Undo
//   that puts them back;
// - the sites open in tabs beside Settings: ticked in "Add sources" as open
//   in this window, with their tabs' pages, added in one click;
// - an Il Conto that says which institutions the person has accounts with
//   (Il Conto's ADR-1352): the bank and the broker ticked for it, the bank's
//   first export from the day after the last Il Conto has. Before it, the
//   stand-in answers 404, as an Il Conto from before the route;
// - the search, the country and type filters and a group's "Tick all", by
//   pointer and keyboard: ticks kept on rows the search hides, counted in
//   "Add N sources", and the checklist without an axe-core violation;
// - a returning person (Il Conto's ADR-1353): the adapters that brought their
//   data are kept by Il Conto after an export, and "Add sources" opens on
//   "Yours", ticked, added in one click; "Stop suggesting this" with its
//   Undo, and "Suggest again" from "Stopped suggesting (n)".

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import fs from 'node:fs';
import { createRequire } from 'node:module';

import { BOUND_MS, BROWSERS, settled, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, addSources, connect, exportAll, key, serve, signedIn, until } from './exporting.mjs';

/** The most clicks adding the three examples may take, once the panel is open (the user's request, 2026-12-11). */
const MOST_CLICKS = 3;
/** axe-core, run on the checklist (WCAG 2.0 to 2.2 A and AA). */
const AXE = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
/** The checklist's ticked rows, each once, as [key, why, start page]. */
const TICKED = `(() => {
  const rows = new Map();
  for (const li of document.querySelectorAll('#be-add-list li')) {
    if (li.querySelector('input[type="checkbox"]').checked && !rows.has(li.dataset.key)) rows.set(li.dataset.key, [li.dataset.key, li.querySelector('p.be-note').textContent, li.querySelector('input[type="url"]').value]);
  }
  return [...rows.values()];
})()`;

for (const name of BROWSERS) {
  describe(`adding sources in one screen in ${name}`, { concurrency: false }, () => {
    let world;
    let ilconto;
    let examples;
    before(async () => {
      world = await suite(name);
      ilconto = await fakeIlConto();
      world.sites.state.loopback.add(ilconto.port);
      examples = serve(world);
      for (const ex of examples) await signedIn(world, ex);
      await connect(world, ilconto);
      // Il Conto has a receipt of the store's (synthetic): the store is ticked for it.
      ilconto.known = { receipts: [{ store: 'store.example', id: 'SYNTHETIC-R-1', complete: true, imported_at: '2026-11-20T10:00:00Z' }] };
      // The bank and the broker ran in this browser, then stopped being sources.
      const [bank, broker] = examples;
      await addSources(world, [bank, broker]);
      await exportAll(world, { files: true });
      for (const ex of [bank, broker]) await action(world, { action: 'export-source-remove', key: key(ex) });
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    /**
     * The sources once they are `n` (of those `keys` names, every one if
     * none), as the background lists them; else fails naming those there
     * were, rather than leaving the test a TypeError.
     */
    async function sourcesOnce(n, keys = null) {
      let seen = [];
      const found = await settled(async () => {
        const all = await action(world, { action: 'export-sources' });
        seen = keys === null ? all : all.filter((s) => keys.includes(s.key));
        return seen.length === n && seen;
      });
      if (!found) throw new Error(`the sources were never ${n} in ${BOUND_MS / 1000} s: ${JSON.stringify(seen.map((s) => s.key))}`);
      return found;
    }

    /** Settings at Add sources (or the page `panel` already is), and a person's clicks on it, counted from `clicks`. */
    async function opened(options, { panel = null, clicks = 0 } = {}) {
      if (panel === null) panel = await world.browser.page('runner/settings.html#add', options);
      const counted = { clicks };
      const click = async (selector) => {
        await world.browser.evaluate(panel, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(panel, selector);
        counted.clicks += 1;
      };
      const evaluate = (expression) => world.browser.evaluate(panel, expression);
      return { panel, counted, click, evaluate };
    }

    test(`"Add sources": the three examples ticked, each saying why, added in at most ${MOST_CLICKS} clicks; then removed at once and put back with one Undo`, async () => {
      // The panel's "Add sources": Settings, at Add sources, in a tab.
      const side = await world.browser.page('sidepanel/panel.html', { window: true });
      await until(() => world.browser.evaluate(side, "document.getElementById('be-home-add').offsetParent !== null"));
      await world.browser.click(side, '#be-home-add');
      const settings = await until(() => world.browser.find('runner/settings.html#add'));
      await until(() => world.browser.evaluate(settings, "Boolean(globalThis.IlContoExportPage) && document.readyState === 'complete'"));
      const { panel, counted, click, evaluate } = await opened({}, { panel: settings, clicks: 1 });
      try {
        // No source yet: "Add sources" is open, those Il Conto and this browser know of ticked.
        const ticked = await until(async () => {
          const rows = await evaluate(TICKED);
          return rows.length === 3 && rows;
        });
        const [bank, broker, store] = examples;
        assert.deepEqual(new Map(ticked.map(([k, why]) => [k, why])), new Map([
          [key(bank), 'You ran it in this browser'],
          [key(broker), 'You ran it in this browser'],
          [key(store), 'Your Il Conto has receipts from it'],
        ]));
        assert.equal(await evaluate("document.getElementById('be-add').open"), true);
        // By country, then by type: Canada first (the three's), open, its count; the other countries folded.
        const groups = await evaluate(`[...document.querySelectorAll('#be-add-list > details')].map((d) => [d.dataset.group, d.open, d.querySelector('.be-add-count').textContent])`);
        assert.deepEqual(groups[0].slice(0, 2), ['CA', true]);
        assert.match(groups[0][2], /^3 of \d+ ticked$/);
        assert.ok(groups.length > 1 && groups.slice(1).every(([, open]) => !open), JSON.stringify(groups));
        const types = await evaluate(`[...document.querySelectorAll('#be-add-list > details[data-group="CA"] details')].map((d) => d.dataset.group)`);
        assert.deepEqual(types.filter((g) => ['CA:bank', 'CA:investments', 'CA:store'].includes(g)), ['CA:bank', 'CA:investments', 'CA:store']);
        // The other adapters are listed, not ticked; the first day stays folded under "Change the start".
        assert.ok(await evaluate("document.querySelectorAll('#be-add-list li').length > 3"));
        assert.deepEqual(await evaluate("[document.getElementById('be-add-from-box').hidden, document.getElementById('be-add-start').getAttribute('aria-expanded')]"), [true, 'false']);
        assert.equal(await evaluate("document.getElementById('be-src-add').textContent"), 'Add 3 sources');
        await click('#be-src-add');
        const added = await sourcesOnce(3);
        assert.deepEqual(added.map((s) => s.key).sort(), examples.map(key).sort());
        // Each on its default start page, its first export from as far back as the site goes.
        assert.deepEqual(added.map((s) => [s.url.startsWith('https://'), s.from]), [[true, null], [true, null], [true, null]]);
        assert.ok(counted.clicks <= MOST_CLICKS, `${counted.clicks} clicks`);
        assert.equal(counted.clicks, 2, "two clicks: the panel's Add sources, then Add");
        assert.equal(await until(() => evaluate("document.getElementById('be-status').textContent === 'Added 3 sources: Export all exports them next time.'")), true);

        // Their lines on the panel's home.
        assert.equal(await until(() => world.browser.evaluate(side, "document.querySelectorAll('#be-home-list .be-home-source').length === 3")), true);
      } finally {
        await world.browser.closeTab(panel);
        await world.browser.closeTab(side);
      }
      // Remove N sources, in Settings › Sources (its rows' boxes; the panel's home has none): each ticked, then one click; Undo puts them back.
      const sourcesPage = await world.browser.page('runner/settings.html#sources', { window: true });
      const on = (expression) => world.browser.evaluate(sourcesPage, expression);
      const press = async (selector) => {
        await on(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(sourcesPage, selector);
      };
      try {
        const added = await action(world, { action: 'export-sources' });
        await until(() => on("document.querySelectorAll('#be-src-list .be-source-pick input').length === 3"));
        const boxes = await on(`[...document.querySelectorAll('#be-src-list .be-source-pick input')].map((b, i) => { b.id = 'test-pick-' + i; return b.getAttribute('aria-label'); })`);
        assert.deepEqual(boxes.sort(), examples.map((ex) => `Select ${ex.manifest.name}`).sort());
        for (const i of [0, 1, 2]) await press(`#test-pick-${i}`);
        assert.equal(await on("document.getElementById('be-src-remove-picked').textContent"), 'Remove 3 sources');
        await press('#be-src-remove-picked');
        await until(async () => (await action(world, { action: 'export-sources' })).length === 0);
        const said = await until(() => on("(() => { const n = document.getElementById('be-status'); return n.querySelector('button') && document.activeElement === n.querySelector('button') && n.textContent; })()"));
        assert.equal(said, 'Removed 3 sources. Undo: put the 3 sources back');
        await press('#be-status button');
        const back = await sourcesOnce(3);
        assert.deepEqual(back.map((s) => s.key), added.map((s) => s.key), 'each in its place');
      } finally {
        await world.browser.closeTab(sourcesPage);
      }
    });

    test('the sites open beside Settings: "Add sources" ticks them, "Open in this window", each with its tab\'s page, added in one click', async () => {
      for (const s of await action(world, { action: 'export-sources' })) await action(world, { action: 'export-source-remove', key: s.key });
      // The three sites open in tabs, then Settings in a tab of their window, in front.
      const [bank, broker, store] = examples;
      const tabs = [];
      for (const ex of [broker, store, bank]) tabs.push(await world.browser.open(ex.setup.page.url));
      const { panel, counted, click, evaluate } = await opened();
      try {
        await world.browser.front(panel);
        // No source: "Add sources" is open, the sites of the window's tabs ticked, each with its tab's page.
        const ticked = await until(async () => {
          const rows = Object.fromEntries((await evaluate(TICKED)).map(([k, why, url]) => [k, [why, url]]));
          return [bank, broker, store].every((ex) => rows[key(ex)] && rows[key(ex)][0] === 'Open in this window') && rows;
        });
        assert.ok(ticked, JSON.stringify(await evaluate(TICKED)));
        for (const ex of [bank, broker, store]) assert.deepEqual(ticked[key(ex)], ['Open in this window', ex.setup.page.url]);
        await click('#be-src-add');
        const added = await sourcesOnce(Object.keys(ticked).length);
        for (const ex of [bank, broker, store]) assert.equal(added.find((s) => s.key === key(ex)).url, ex.setup.page.url);
        assert.equal(counted.clicks, 1);
      } finally {
        for (const tab of tabs) await world.browser.closeTab(tab);
        await world.browser.closeTab(panel);
        for (const s of await action(world, { action: 'export-sources' })) if (!examples.some((ex) => key(ex) === s.key)) await action(world, { action: 'export-source-remove', key: s.key });
      }
    });

    test('an Il Conto with the person\'s accounts: the bank and the broker ticked for them, the bank\'s first export after the last day Il Conto has', async () => {
      for (const s of await action(world, { action: 'export-sources' })) await action(world, { action: 'export-source-remove', key: s.key });
      const [bank, broker, store] = examples;
      ilconto.institutions = [{ domain: 'bank.example', last_day: '2026-11-30' }, { domain: 'broker.example', last_day: null }];
      const { panel, click, evaluate } = await opened({ window: true });
      const keys = JSON.stringify([bank, broker, store].map(key));
      try {
        // The three examples ticked (another adapter of the bank's site may be too), each saying why.
        const ticked = await until(() => evaluate(`(() => {
          const rows = [...document.querySelectorAll('#be-add-list li')].filter((li) => ${keys}.includes(li.dataset.key) && li.querySelector('input[type="checkbox"]').checked);
          return rows.length === 3 && rows.map((li) => [li.dataset.key, [...li.querySelectorAll('p.be-note')].map((p) => p.textContent)]);
        })()`));
        assert.deepEqual(new Map(ticked), new Map([
          [key(bank), ['You have an account with it in Il Conto', 'Its first export starts on 2026-12-01, after the last day your Il Conto has']],
          [key(broker), ['You have an account with it in Il Conto']],
          [key(store), ['Your Il Conto has receipts from it', ticked.find(([k]) => k === key(store))[1][1]]],
        ]));
        // The store's first export a week before Il Conto last got its orders (2026-11-20; ADR-1005, amended 2026-12-19).
        assert.match(ticked.find(([k]) => k === key(store))[1][1], /^From Nov 13(, 2026)?, a week before Il Conto last got your Example Store orders$/);
        // Asked by each bank's and broker's domain and name, in its adapter's countries (a local adapter of none apart), never a store's.
        const questions = ilconto.to('/api/v1/import/institutions');
        const asked = questions.flatMap((q) => q.query.institutions.split(','));
        const named = (ex) => `${ex.manifest.institutions[0].domain}=${ex.manifest.institutions[0].name}`;
        assert.ok(asked.includes(named(bank)) && asked.includes(named(broker)), asked.join(','));
        assert.ok(!asked.some((a) => a.startsWith('store.example')), asked.join(','));
        const theirs = questions.filter((q) => q.query.institutions.split(',').includes(named(bank))).map((q) => q.query.countries);
        assert.ok(theirs.includes([...bank.manifest.countries].sort().join(',')), theirs.join(' '));
        // Every ticked row is added (the test adapters of the bank's site too, after the examples): the page
        // says so once the last is in. A test that ended before then left the page's next add to land
        // after the next test emptied the sources (2026-12-31: 3 sources where 2 were added).
        const all = Number((await evaluate("document.getElementById('be-src-add').textContent")).match(/^Add (\d+) sources$/)[1]);
        await click('#be-src-add');
        assert.equal(await until(() => evaluate(`document.getElementById('be-status').textContent === 'Added ${all} sources: Export all exports them next time.'`)), true, await evaluate("document.getElementById('be-status').textContent"));
        assert.equal((await action(world, { action: 'export-sources' })).length, all);
        const added = await sourcesOnce(3, [bank, broker, store].map(key));
        // No first day of the person's kept: where each starts is asked of Il Conto when it runs (a day kept now goes stale).
        assert.deepEqual(new Map(added.map((s) => [s.key, s.from])), new Map([[key(bank), null], [key(broker), null], [key(store), null]]));
      } finally {
        ilconto.institutions = null;
        await world.browser.closeTab(panel);
      }
    });

    test('the search, the filters and "Tick all", by pointer and keyboard: ticks the search hides kept and counted; no axe-core violation', async () => {
      for (const s of await action(world, { action: 'export-sources' })) await action(world, { action: 'export-source-remove', key: s.key });
      const [bank, broker, store] = examples;
      const { panel, counted, click, evaluate } = await opened({ window: true });
      /** A person typing `text` in `selector` (a field's input, as each key sends it). */
      const type = (selector, text) => evaluate(`(() => { const n = document.querySelector(${JSON.stringify(selector)}); n.focus(); n.value = ${JSON.stringify(text)}; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      const shown = () => evaluate("[...new Set([...document.querySelectorAll('#be-add-list li')].map((li) => li.dataset.key))]");
      const addText = () => evaluate("document.getElementById('be-src-add').textContent");
      try {
        assert.equal((await until(async () => {
          const rows = await evaluate(TICKED);
          return rows.length === 3 && rows;
        })).length, 3);
        // The search, as one types: by an institution's domain, the store alone, its group open.
        await type('#be-add-search', 'store.example');
        assert.deepEqual(await shown(), [key(store)]);
        assert.equal(await evaluate(`document.querySelector('#be-add-list li[data-key="${key(store)}"]').closest('details').open`), true);
        // The two ticks the search hides stay, counted in Add and said.
        assert.equal(await addText(), 'Add 3 sources');
        assert.match(await evaluate("document.getElementById('be-add-shown').textContent"), /^Site scripts shown: 1 of \d+\. 2 ticked site scripts aren't shown: they are still added\.$/);
        // Unticked where it shows; the type filter, then the country's, narrow as chosen.
        await click(`#be-add-list li[data-key="${key(store)}"] input[type="checkbox"]`);
        assert.equal(await addText(), 'Add 2 sources');
        await type('#be-add-search', '');
        await type('#be-add-type', 'investments');
        assert.ok((await shown()).includes(key(broker)));
        assert.ok(!(await shown()).includes(key(bank)) && !(await shown()).includes(key(store)));
        await type('#be-add-type', '');
        await type('#be-add-country', 'AU');
        assert.equal(await evaluate("[...document.querySelectorAll('#be-add-list > details')].map((d) => d.dataset.group).join()"), 'AU');
        assert.ok(!(await shown()).includes(key(bank)));
        // "Clear the search": everything again, the search focused.
        await click('#be-add-clear');
        assert.deepEqual(await evaluate("[document.getElementById('be-add-country').value, document.activeElement.id]"), ['', 'be-add-search']);
        // Canada's stores, by keyboard: its "Tick all" pressed with Space ticks them all, then "Untick all" unticks them.
        const all = '#be-add-list details[data-group="CA:store"] > .be-add-group-body > .be-add-all';
        const stores = `[...document.querySelectorAll('#be-add-list details[data-group="CA:store"] li input[type="checkbox"]')]`;
        assert.equal(await evaluate(`document.querySelector('${all}').getAttribute('aria-label')`), 'Tick all in Stores in Canada');
        await evaluate(`document.querySelector('${all}').focus(), true`);
        await world.browser.press(panel, 'Space');
        assert.equal(await until(() => evaluate(`${stores}.every((b) => b.checked)`)), true);
        assert.deepEqual(await evaluate(`[document.querySelector('${all}').textContent, document.querySelector('${all}').getAttribute('aria-label'), document.activeElement === document.querySelector('${all}')]`), ['Untick all', 'Untick all in Stores in Canada', true]);
        await world.browser.press(panel, 'Space');
        assert.equal(await until(() => evaluate(`${stores}.every((b) => !b.checked)`)), true);
        // The checklist has no axe-core violation (WCAG 2.0 to 2.2, A and AA), its groups open.
        await evaluate("[...document.querySelectorAll('#be-add-list details')].forEach((d) => { d.open = true; }), true");
        const violations = await evaluate(`(async () => {
          if (!globalThis.axe) (0, eval)(${JSON.stringify(AXE)});
          const found = await axe.run(document.getElementById('be-add'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
          return found.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).join(', '));
        })()`);
        assert.deepEqual(violations, []);
        // Add: the bank and the broker, as ticked.
        assert.equal(await addText(), 'Add 2 sources');
        await click('#be-src-add');
        const added = await sourcesOnce(2);
        assert.deepEqual(added.map((s) => s.key).sort(), [key(bank), key(broker)].sort());
        assert.equal(counted.clicks, 3, 'untick the store, clear the search, Add');
      } finally {
        await world.browser.closeTab(panel);
      }
    });

    test('a returning person: the adapters that brought their data are "Yours", ticked first, added in one click; Stop suggesting this and its Undo, Suggest again', async () => {
      for (const s of await action(world, { action: 'export-sources' })) await action(world, { action: 'export-source-remove', key: s.key });
      const [bank, broker, store] = examples;
      // Their Il Conto keeps the person's adapters: the bank and the broker bring data to it.
      ilconto.adapters = { used: [], stopped: [] };
      try {
        await addSources(world, [bank, broker]);
        await exportAll(world, { ilconto: true });
        const used = ilconto.adapters.used.map((u) => [u.adapter_id, u.adapter_version, /^[0-9a-f]{64}$/.test(u.package_sha256)]);
        assert.deepEqual(new Map(used.map(([id, ...rest]) => [id, rest])), new Map([bank, broker].map((ex) => [ex.manifest.id, [ex.manifest.version, true]])));
        for (const ex of [bank, broker]) await action(world, { action: 'export-source-remove', key: key(ex) });
        const today = ilconto.adapters.used[0].last_used;
        const { panel, counted, click, evaluate } = await opened({ window: true });
        const yoursIn = (on) => on(`[...document.querySelectorAll('#be-add-list > details[data-group="yours"] li')].map((li) => [li.dataset.key, li.querySelector('input[type="checkbox"]').checked, li.querySelector('p.be-note').textContent])`);
        let yours = () => yoursIn(evaluate);
        try {
          // "Yours" first and open: the two, ticked, each with its last day.
          const mine = await until(async () => {
            const rows = await yours();
            return rows.length === 2 && rows;
          });
          assert.deepEqual(new Map(mine.map(([k, ...rest]) => [k, rest])), new Map([bank, broker].map((ex) => [key(ex), [true, `It brought your data: last used ${today}`]])));
          assert.deepEqual(await evaluate("[...document.querySelectorAll('#be-add-list > details')].slice(0, 1).map((d) => [d.dataset.group, d.open])"), [['yours', true]]);
          // Their usual sources (theirs, and the store Il Conto has receipts from): one click once Add sources is open.
          assert.equal(await evaluate("document.getElementById('be-src-add').textContent"), 'Add 3 sources');
          await click('#be-src-add');
          const added = await sourcesOnce(3);
          assert.deepEqual(added.map((s) => s.key).sort(), [bank, broker, store].map(key).sort());
          assert.equal(counted.clicks, 1, 'one click: Add');
        } finally {
          await world.browser.closeTab(panel);
        }
        for (const s of await action(world, { action: 'export-sources' })) await action(world, { action: 'export-source-remove', key: s.key });

        // "Stop suggesting this" on the broker: said with an Undo, focused; no longer ticked; listed with the stopped.
        const again = await opened({ window: true });
        yours = () => yoursIn(again.evaluate);
        try {
          await until(async () => (await yours()).length === 2);
          const stop = `#be-add-list > details[data-group="yours"] li[data-key="${key(broker)}"] .be-add-stop`;
          assert.equal(await again.evaluate(`document.querySelector('${stop}').getAttribute('aria-label')`), `Stop suggesting this: ${broker.manifest.name}`);
          await again.click(stop);
          const said = await until(() => again.evaluate("(() => { const n = document.getElementById('be-status'); return n.querySelector('button') && document.activeElement === n.querySelector('button') && n.textContent; })()"));
          assert.equal(said, `${broker.manifest.name} is no longer suggested. Its sources and what it imported stay. Undo: suggest ${broker.manifest.name} again`);
          assert.deepEqual(ilconto.adapters.stopped.map((x) => x.adapter_id), [broker.manifest.id]);
          assert.deepEqual((await until(async () => {
            const rows = await yours();
            return rows.length === 1 && rows;
          })).map((r) => r[0]), [key(bank)]);
          assert.equal(await again.evaluate(`document.querySelector('#be-add-list > details[data-group="stopped"] > summary').textContent`), 'Stopped suggesting (1)');
          assert.equal(await again.evaluate(`[...document.querySelectorAll('#be-add-list li[data-key="${key(broker)}"] input[type="checkbox"]')].some((b) => b.checked)`), false);
          // Undo: Il Conto's way back; the broker yours again, ticked.
          await again.click('#be-status button');
          assert.equal((await until(async () => {
            const rows = await yours();
            return rows.length === 2 && rows;
          })).every((r) => r[1]), true);
          assert.deepEqual(ilconto.adapters.stopped, []);
          // Stopped again, then "Suggest again" from the stopped list, by keyboard.
          await again.click(stop);
          await until(async () => (await yours()).length === 1);
          await again.evaluate("document.querySelector('#be-add-list > details[data-group=\"stopped\"]').open = true, true");
          const back = `#be-add-list > details[data-group="stopped"] li[data-key="${key(broker)}"] .be-add-again`;
          assert.equal(await again.evaluate(`document.querySelector('${back}').getAttribute('aria-label')`), `Suggest again: ${broker.manifest.name}`);
          await again.evaluate(`document.querySelector('${back}').focus(), true`);
          await world.browser.press(again.panel, 'Enter');
          assert.equal(await until(() => again.evaluate(`document.getElementById('be-status').textContent === '${broker.manifest.name} is suggested again.'`)), true);
          await until(async () => (await yours()).length === 2);
          // "Yours" and the stopped list without an axe-core violation.
          await again.click(stop);
          await until(async () => (await yours()).length === 1);
          await again.evaluate("[...document.querySelectorAll('#be-add-list details')].forEach((d) => { d.open = true; }), true");
          const violations = await again.evaluate(`(async () => {
            if (!globalThis.axe) (0, eval)(${JSON.stringify(AXE)});
            const found = await axe.run(document.getElementById('be-add'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
            return found.violations.map((v) => v.id + ': ' + v.nodes.map((n) => n.target.join(' ')).join(', '));
          })()`);
          assert.deepEqual(violations, []);
        } finally {
          await world.browser.closeTab(again.panel);
        }
      } finally {
        ilconto.adapters = null;
      }
    });
  });
}
