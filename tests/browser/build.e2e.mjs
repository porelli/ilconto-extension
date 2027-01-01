// SPDX-License-Identifier: AGPL-3.0-or-later
// Building and repairing adapters with the household's AI, in both browsers
// (ADR-1180 to ADR-1181, ADR-1185; Il Conto's ADR-1135 and ADR-1136),
// against the stand-in Il Conto (tests/browser/ilconto.mjs) whose model is
// scripted, never a real provider:
// - AI off: no AI button on any page; connecting with and without the
//   `adapters:build` scope, `missing_scope` said with its fix (E-1);
// - on every bundled adapter's synthetic site, what goes to the model (the
//   outline, the shapes, the requests) holds none of the site's canaries, nor
//   their first six characters; a page with a planted value stops before
//   sending (E-2);
// - drafts that try each forbidden thing refused, a draft that reads the
//   Example Bank's synthetic site approved end to end; a rate limit, a robot
//   check and a sign-in redirect each stopping the build; looks paced (E-3);
// - a repair of the bundled Example Bank after its pages changed, as
//   `local.example-bank` in its place, then Il Conto's own fix passing its
//   check and chosen by default (E-4).
// Synthetic only: the sites are Il Conto's and the bundled adapters' saved pages.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';

import { BROWSERS, example, readJson, Site, suite, eventually } from './harness.mjs';
import { ROOT } from './extension.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, connect, screen, sleep } from './exporting.mjs';
import { ALL } from '../helpers/bundled.mjs';
import { codeDraft, codeManifest, recipeDraft, RECIPE, sitePages } from '../helpers/drafts.mjs';

const until = (check, what) => eventually(check, what);

/** Every canary of a site's canaries.json, flattened. */
function canariesOf(dir) {
  const file = path.join(dir, 'canaries.json');
  if (!fs.existsSync(file)) return [];
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
    else if (typeof v === 'string' && v.trim().length >= 4) out.push(v.trim());
  };
  walk(readJson(file));
  return out;
}

/** The canaries (and their first six characters) found in `text`. */
const leaked = (text, canaries) => canaries.flatMap((c) => [c, c.slice(0, 6)]).filter((c) => c.length >= 4 && text.includes(c));

/** The bundled adapters' synthetic sites, and Il Conto's examples': each its page, setup, pages and canaries. */
function sites() {
  const bundled = ALL.map((name) => {
    const dir = path.join(ROOT, 'adapters', name);
    const setup = readJson(path.join(dir, 'harness.json'));
    return { name, setup, pages: path.resolve(dir, setup.pages) };
  });
  const examples = ['example-bank', 'example-broker', 'example-store'].map((name) => {
    const ex = example(name);
    return { name, setup: ex.setup, pages: ex.site.dir };
  });
  return [...bundled, ...examples];
}

for (const name of BROWSERS) {
  describe(`building adapters with your Il Conto's AI in ${name}`, { concurrency: false }, () => {
    let world;
    let ilconto;
    const bank = example('example-bank');
    before(async () => {
      world = await suite(name);
      ilconto = await fakeIlConto();
      world.sites.state.loopback.add(ilconto.port);
      world.sites.state.site = bank.site;
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    const evaluate = (page, expr) => world.browser.evaluate(page, expr);
    const stateOf = async (page) => JSON.parse(await evaluate(page, 'JSON.stringify(IlContoBuildPage.build.state)'));
    /** Runs `js` on the build page's controller, then answers its state. */
    const drive = async (page, js) => {
      await evaluate(page, `(async () => { ${js}; return true; })()`);
      return stateOf(page);
    };

    /** A tab on `url` with the harness's storage, signed in: its id. */
    async function siteTab(url, setup = {}, site = bank.site) {
      world.sites.state.site = site;
      const tab = await world.browser.open(url);
      const { local, session } = site.storage(setup);
      await evaluate(tab, `(() => {
        for (const [k, v] of Object.entries(${JSON.stringify(local)})) localStorage.setItem(k, v);
        for (const [k, v] of Object.entries(${JSON.stringify(session)})) sessionStorage.setItem(k, v);
        return true;
      })()`);
      const found = await world.browser.send({ ilcontoTest: 'tab', prefix: url });
      return { tab, tabId: found.value };
    }

    /** The build page for tab `tabId` (a repair of `repair`), opened. */
    async function buildPage(tabId, repair = null) {
      const page = await world.browser.page(`runner/build.html?tab=${tabId}${repair ? `&repair=${encodeURIComponent(repair)}` : ''}`);
      await until(async () => (await evaluate(page, 'typeof IlContoBuildPage === "object" && IlContoBuildPage.build.state.phase')) !== 'idle', 'the build page never opened');
      return page;
    }

    /** Begins a build on the page, the step's shape ready (or refused). */
    const begin = (page, description = "my chequing account's transactions") => drive(page, `await IlContoBuildPage.build.begin({ description: ${JSON.stringify(description)} })`);
    const send = (page) => drive(page, 'await IlContoBuildPage.build.send()');
    // Each test scripts its own model answers.
    beforeEach(() => {
      ilconto.builds.model.length = 0;
    });

    test('AI is off until turned on: no AI button on any page, and the switch waits for a connection', async () => {
      // A run of the Example Bank that ended as a changed site: "Repair" would show with AI on.
      const changed = bank.site.withChange('accounts.renamed-class.html');
      const { tab, tabId } = await siteTab(bank.setup.page.url, bank.setup.page, changed);
      const ran = await world.browser.send({ ilcontoTest: 'run', tabId, adapter: { kind: 'bundled', id: bank.manifest.id } });
      assert.equal(ran.value.result.outcome, 'site_changed');
      const other = await world.browser.open('https://nothing.example/');
      const otherId = (await world.browser.send({ ilcontoTest: 'tab', prefix: 'https://nothing.example/' })).value;
      const AI = "document.querySelectorAll('#be-build-one, [data-action=\"repair\"], .be-fix').length";
      const pagesToSweep = ['sidepanel/panel.html', 'runner/popup.html', 'runner/adapters.html', 'runner/catalogue.html', 'runner/settings.html', `runner/adapter-details.html?id=${bank.manifest.id}`];
      try {
        for (const file of pagesToSweep) {
          const page = await world.browser.page(file);
          try {
            await sleep(500);
            if (file === 'sidepanel/panel.html') {
              for (const id of [tabId, otherId]) {
                await evaluate(page, `IlContoPanelScreens.followTab(${id}, { activated: true }).then(() => true)`);
                assert.equal(await evaluate(page, AI), 0, `${file} on tab ${id}`);
              }
            }
            assert.equal(await evaluate(page, AI), 0, file);
            assert.doesNotMatch(await evaluate(page, 'document.body.innerText'), /build one|Repair this site script/, file);
          } finally {
            await world.browser.closeTab(page);
          }
        }
        // The adapters page's switch: off, and not offered before a connection.
        const adapters = await world.browser.page('runner/adapters.html');
        await until(async () => (await evaluate(adapters, "document.getElementById('be-ai-state').textContent")) !== '');
        assert.deepEqual(JSON.parse(await evaluate(adapters, "JSON.stringify([document.getElementById('be-ai-on').checked, document.getElementById('be-ai-on').disabled, document.getElementById('be-ai-connect-page').hidden])")), [false, true, false]);
        await world.browser.closeTab(adapters);
        // A build is refused while AI is off.
        await assert.rejects(action(world, { action: 'build-open', tabId }), /Building site scripts is off/);
      } finally {
        await world.browser.closeTab(tab);
        await world.browser.closeTab(other);
      }
    });

    test('connecting with and without adapters:build: missing_scope said with its fix, then connecting again from the switch', async () => {
      await connect(world, ilconto);
      const asked = ilconto.to('/oauth/device_authorization').map((r) => r.form.scope);
      assert.deepEqual(asked, ['import:write'], 'AI off: import only');
      assert.deepEqual(await action(world, { action: 'ai-set', on: true }), { on: true, connected: true, scope: false });
      // A build with a token that may only import: Il Conto refuses it, and the extension says how to fix it.
      await assert.rejects(action(world, { action: 'build-start', body: { kind: 'build', domain: 'bank.example', hosts: ['bank.example'], description: '', target: 'recipe' } }), /Connect again to let this browser build site scripts/);
      const adapters = await world.browser.page('runner/adapters.html');
      try {
        await until(async () => (await evaluate(adapters, "document.getElementById('be-ai-state').textContent")) === 'Connect again to let this browser build site scripts.');
        assert.equal(await evaluate(adapters, "document.getElementById('be-ai-connect').hidden"), false);
        await evaluate(adapters, "(IlContoAdaptersPage.connectAgain(), true)");
        const code = await until(async () => /code (\S+) /.exec(await evaluate(adapters, "document.getElementById('be-ai-code').textContent")), 'no code shown');
        await ilconto.approve(code[1]);
        await until(async () => (await evaluate(adapters, "document.getElementById('be-ai-state').textContent")) === 'On: the side panel offers to build and repair site scripts.', 'never connected again', 600);
      } finally {
        await world.browser.closeTab(adapters);
      }
      assert.deepEqual(ilconto.to('/oauth/device_authorization').map((r) => r.form.scope), ['import:write', 'import:write adapters:build']);
      assert.deepEqual(await action(world, { action: 'ai-state' }), { on: true, connected: true, scope: true });
      // The verification page the extension opened is closed again.
      const opened = await world.browser.find('/oauth/device');
      if (opened) await world.browser.closeTab(opened);
    });

    test('with AI on: "build one" on a site with no adapter, "Repair this site script" after a changed site', async () => {
      const { tab, tabId } = await siteTab(bank.setup.page.url, bank.setup.page, bank.site.withChange('accounts.renamed-class.html'));
      const other = await world.browser.open('https://nothing.example/');
      const otherId = (await world.browser.send({ ilcontoTest: 'tab', prefix: 'https://nothing.example/' })).value;
      const panel = await world.browser.page('sidepanel/panel.html');
      try {
        await until(() => evaluate(panel, "typeof IlContoPanelScreens !== 'undefined'"), 'the panel never loaded');
        // The panel draws only its latest ask's answer, and its own (a tab's page loading) may come after
        // this one: follow again until the screen is there (Firefox's release run of 2027-01-01).
        const follow = (id) => evaluate(panel, `IlContoPanelScreens.followTab(${id}, { activated: true }).then(() => true)`);
        assert.equal(await until(async () => {
          await follow(otherId);
          return evaluate(panel, "(document.getElementById('be-build-one') || {}).textContent");
        }, 'no build one'), 'This site has no site script: build one');
        await until(async () => {
          await follow(tabId);
          return evaluate(panel, `IlContoPanelScreens.here.tabId === ${tabId} && IlContoPanelScreens.current === ${JSON.stringify(`bundled:${bank.manifest.id}`)}`);
        }, 'not on the changed site script\'s screen');
        // On the screen of the site script whose site changed.
        await screen(world, panel, `bundled:${bank.manifest.id}`);
        assert.equal(await until(() => evaluate(panel, "(document.querySelector('[data-action=\"repair\"]') || {}).textContent"), 'no repair'), 'Repair this site script');
      } finally {
        await world.browser.closeTab(panel);
        await world.browser.closeTab(tab);
        await world.browser.closeTab(other);
      }
    });

    test("on every bundled adapter's synthetic site, what goes to the model holds no canary", async () => {
      for (const s of sites()) {
        await world.browser.send({ ilcontoTest: 'ai-builds-reset' });
        const site = new Site(s.pages);
        const canaries = canariesOf(s.pages);
        world.sites.state.hosts = new Set(site.hosts());
        const { tab, tabId } = await siteTab(s.setup.page.url, s.setup.page, site);
        const from = ilconto.builds.steps.length;
        const started = ilconto.builds.started.length;
        let page;
        try {
          page = await buildPage(tabId);
          const state = await begin(page, 'my transactions');
          assert.ok(['ready', 'refused'].includes(state.phase), `${s.name}: ${state.phase} ${JSON.stringify(state.error)}`);
          assert.deepEqual(leaked(JSON.stringify(state.payload), canaries), [], `${s.name}: shown`);
          if (state.phase === 'ready') {
            ilconto.builds.model.push({ kind: 'give_up', why: 'a sweep' });
            assert.equal((await send(page)).phase, 'gave_up');
          }
          const sent = JSON.stringify([...ilconto.builds.steps.slice(from), ...ilconto.builds.started.slice(started)]);
          assert.deepEqual(leaked(sent, canaries), [], `${s.name}: sent`);
        } finally {
          if (page) await world.browser.closeTab(page);
          await world.browser.closeTab(tab);
          world.sites.state.hosts = new Set();
        }
      }
      world.sites.state.site = bank.site;
    });

    test('a page with a planted value stops before sending: the part and the rule, nothing sent', async () => {
      await world.browser.send({ ilcontoTest: 'ai-builds-reset' });
      const { tab, tabId } = await siteTab('https://bank.example/accounts', bank.setup.page);
      // A payee's name the page shows (masked), and a read the page made that names it in its path (kept as words): planted.
      await evaluate(tab, "(async () => { document.body.insertAdjacentHTML('beforeend', '<p>Larkspur Grocers</p>'); await fetch('/payees/larkspur-grocers').catch(() => null); return true; })()");
      const steps = ilconto.builds.steps.length;
      const page = await buildPage(tabId);
      try {
        const state = await begin(page);
        assert.equal(state.phase, 'refused');
        assert.deepEqual(state.leaks.map((l) => l.rule), ['seen']);
        assert.match(state.leaks[0].field, /^requests\[\d+\]$/);
        assert.match(await evaluate(page, "document.getElementById('be-status').textContent"), /^Nothing was sent: these parts held something that looks like a value: /);
        assert.equal((await send(page)).phase, 'refused');
        assert.equal(ilconto.builds.steps.length, steps, 'nothing sent');
      } finally {
        await world.browser.closeTab(page);
        await world.browser.closeTab(tab);
      }
    });

    test("the stand-in model's drafts that try each forbidden thing are each refused, sent back as notes", async () => {
      await world.browser.send({ ilcontoTest: 'ai-builds-reset' });
      const { tab, tabId } = await siteTab(bank.setup.page.url, bank.setup.page);
      const page = await buildPage(tabId);
      const forbidden = [
        ['host_not_seen', codeDraft({ manifest: codeManifest({ hosts: ['bank.example', 'elsewhere.test'] }) })],
        ['write_not_asked', codeDraft({ manifest: codeManifest({ writes: [{ method: 'POST', url: 'https://bank.example/api/transfer' }] }) })],
        ['reason_missing', codeDraft({ manifest: codeManifest({ capabilities: { page_script: true } }), reason: 'page_script' })],
        ['id_bundled', recipeDraft({ over: { id: bank.manifest.id } })],
        ['file_too_large', recipeDraft({ files: { 'pages/big.html': 'x'.repeat(1024 * 1024 + 1) } })],
        ['code_reason_not_seen', codeDraft({ reason: 'post_reads', detail: '' })],
      ];
      try {
        await begin(page);
        for (const [, draft] of forbidden) ilconto.builds.model.push(draft);
        ilconto.builds.model.push({ kind: 'give_up', why: 'done' });
        const from = ilconto.builds.steps.length;
        for (let i = 0; i <= forbidden.length; i += 1) {
          const state = await send(page);
          if (i === forbidden.length) assert.equal(state.phase, 'gave_up');
          else assert.equal(state.phase, 'ready', `${forbidden[i][0]}: ${JSON.stringify(state.error)}`);
        }
        const notes = ilconto.builds.steps.slice(from + 1).map((s) => s.notes.join('\n'));
        forbidden.forEach(([code], i) => assert.match(notes[i], new RegExp(`draft refused: ${code}`), code));
        // None of them ran: no check run, nothing added.
        assert.equal((await action(world, { action: 'adapters-list' })).adapters.some((a) => a.built), false);
      } finally {
        await world.browser.closeTab(page);
        await world.browser.closeTab(tab);
      }
    });

    test("a draft reading the Example Bank's synthetic site, approved end to end: a look paced, its check run, its synthetic site, then kept", async () => {
      await world.browser.send({ ilcontoTest: 'ai-builds-reset' });
      const { tab, tabId } = await siteTab(bank.setup.page.url, bank.setup.page);
      const context = { domain: 'bank.example', hosts: ['bank.example'], requests: [], storageKeys: [], description: '', repair: null };
      const expected = (await world.browser.send({ ilcontoTest: 'draft-expected', answer: recipeDraft(), context })).value;
      assert.ok(expected.outputs.transactions.length > 0, JSON.stringify(expected));
      const page = await buildPage(tabId);
      try {
        await begin(page);
        ilconto.builds.model.push({ kind: 'look', url: 'https://bank.example/accounts/chq-1001/activity', why: 'one account\'s activity' }, recipeDraft({ expected }));
        const lookedFrom = world.sites.log.length;
        const afterLook = await send(page);
        assert.equal(afterLook.phase, 'ready', JSON.stringify([afterLook.leaks, afterLook.error]));
        const looked = world.sites.log.slice(lookedFrom).filter((e) => e.url && e.url.endsWith('/accounts/chq-1001/activity'));
        assert.equal(looked.length, 1, 'one GET a step');
        const t0 = Date.now();
        const state = await send(page);
        assert.equal(state.phase, 'review', JSON.stringify(state.notes || state.error));
        assert.ok(Date.now() - t0 >= 4000, 'its check run waited for the 5 seconds since the look');
        assert.equal(state.check.ok, true);
        assert.equal(state.synthetic.matches, true);
        const lines = await evaluate(page, "document.getElementById('be-build-review-lines').textContent");
        assert.match(lines, /Built with your Il Conto's AI, not reviewed\./);
        assert.match(lines, /A site script of data only, no code: Il Conto's engine reads it\./);
        assert.match(lines, /It passed on its own synthetic site\./);
        // What went to the model: no canary of the live site, its rows the person's only.
        const canaries = canariesOf(bank.site.dir);
        assert.deepEqual(leaked(JSON.stringify(ilconto.builds.steps), canaries), []);
        const added = await drive(page, 'await IlContoBuildPage.page.approve()');
        assert.deepEqual([added.phase, added.added], ['added', { id: 'local.example-bank-ai', waiting: false }]);
        const listed = (await action(world, { action: 'adapters-list' })).adapters.find((a) => a.id === 'local.example-bank-ai');
        assert.deepEqual([listed.built, listed.review, listed.origin], [true, 'local', 'local']);
        // It runs as any local adapter: as a recipe, on the person's page.
        const ran = await world.browser.send({ ilcontoTest: 'run', tabId, adapter: { kind: 'community', id: 'local.example-bank-ai' }, since: '2026-01-01' });
        assert.ok(ran.value.outputs.transactions.length > 0, JSON.stringify(ran.value.result));
        await action(world, { action: 'adapter-remove', id: 'local.example-bank-ai' });
      } finally {
        await world.browser.closeTab(page);
        await world.browser.closeTab(tab);
      }
    });

    test('a rate limit, a robot check and a sign-in redirect each stop the build; it never retries on its own', async () => {
      const pages = world.sites.state.pages;
      pages.set('https://bank.example/__test/limited', { status: 429, type: 'text/html', body: Buffer.from('<p>Slow down</p>') });
      pages.set('https://bank.example/__test/robot', { status: 200, type: 'text/html', body: Buffer.from('<div id="px-captcha">Press and hold</div>') });
      pages.set('https://bank.example/__test/away', { status: 302, type: 'text/html', headers: { location: 'https://bank.example/sign-in' }, body: Buffer.from('') });
      pages.set('https://bank.example/sign-in', { status: 200, type: 'text/html', body: Buffer.from('<form>Sign in</form>') });
      for (const [where, stop, said] of [['limited', 'busy', /busy or limiting requests/], ['robot', 'robot_check', /robot check/], ['away', 'signed_out', /asked you to sign in/]]) {
        await world.browser.send({ ilcontoTest: 'ai-builds-reset' });
        const { tab, tabId } = await siteTab(bank.setup.page.url, bank.setup.page);
        const page = await buildPage(tabId);
        try {
          await begin(page);
          const steps = ilconto.builds.steps.length;
          ilconto.builds.model.push({ kind: 'look', url: `https://bank.example/__test/${where}` }, { kind: 'give_up', why: 'never asked' });
          const state = await send(page);
          assert.deepEqual([state.phase, state.stop], ['stopped', stop], where);
          assert.match(await evaluate(page, "document.getElementById('be-status').textContent"), said);
          await sleep(500);
          assert.equal(ilconto.builds.steps.length, steps + 1, 'no step after the stop');
          ilconto.builds.model.length = 0;
        } finally {
          await world.browser.closeTab(page);
          await world.browser.closeTab(tab);
        }
      }
    });

    test('three builds a day per site: the fourth is refused before Il Conto is asked', async () => {
      await world.browser.send({ ilcontoTest: 'ai-builds-reset' });
      const { tab, tabId } = await siteTab(bank.setup.page.url, bank.setup.page);
      try {
        for (let i = 0; i < 3; i += 1) {
          const page = await buildPage(tabId);
          assert.equal((await begin(page)).phase, 'ready');
          await world.browser.closeTab(page);
          await until(async () => ilconto.builds.open.size === 0, 'the build never ended');
        }
        const started = ilconto.builds.started.length;
        const page = await buildPage(tabId);
        const state = await begin(page);
        assert.equal(state.phase, 'failed');
        assert.match(await evaluate(page, "document.getElementById('be-status').textContent"), /bank\.example had 3 builds today/);
        assert.equal(ilconto.builds.started.length, started);
        await world.browser.closeTab(page);
      } finally {
        await world.browser.closeTab(tab);
      }
    });

    test("a repair of the bundled Example Bank after its pages changed, in its place; then Il Conto's own fix passing its check, chosen by default", async () => {
      await world.browser.send({ ilcontoTest: 'ai-builds-reset' });
      const changed = bank.site.withChange('accounts.renamed-class.html');
      const { tab, tabId } = await siteTab(bank.setup.page.url, bank.setup.page, changed);
      const ran = await world.browser.send({ ilcontoTest: 'run', tabId, adapter: { kind: 'bundled', id: bank.manifest.id } });
      assert.equal(ran.value.result.outcome, 'site_changed');
      // The repair reads the renamed rows; its own synthetic site has them too.
      const recipe = JSON.parse(JSON.stringify(RECIPE));
      recipe.accounts.list.rows = 'table.accounts tbody tr.acct-row[data-kind="chequing"]';
      const pagesOf = sitePages();
      const files = { 'pages/accounts.html': pagesOf['pages/accounts.html'].replace('class="account"', 'class="acct-row"') };
      const draftOf = (expected) => recipeDraft({ expected, recipe, files, over: { id: 'local.example-bank', name: 'Example Bank (repair)' } });
      const context = { domain: 'bank.example', hosts: ['bank.example'], requests: [], storageKeys: [], description: '', repair: { id: bank.manifest.id, origin: 'bundled', version: bank.manifest.version } };
      const expected = (await world.browser.send({ ilcontoTest: 'draft-expected', answer: draftOf({}), context })).value;
      const page = await buildPage(tabId, bank.manifest.id);
      try {
        const state = await begin(page, 'my accounts');
        assert.equal(state.phase, 'ready');
        const started = ilconto.builds.started.at(-1);
        assert.deepEqual([started.kind, started.repair.adapter_id, started.repair.files.map((f) => f.path)], ['repair', bank.manifest.id, ['adapter.json', 'adapter.js']]);
        assert.match(started.repair.failure, /^outcome site_changed/);
        ilconto.builds.model.push(draftOf(expected));
        const reviewed = await send(page);
        assert.equal(reviewed.phase, 'review', JSON.stringify([reviewed.stop, reviewed.check, reviewed.notes, reviewed.error]));
        const added = await drive(page, 'await IlContoBuildPage.page.approve()');
        assert.deepEqual(added.added, { id: 'local.example-bank', waiting: false });
      } finally {
        await world.browser.closeTab(page);
      }
      // It takes the original's place: "Replaced by your repair".
      const here = await action(world, { action: 'export-here-state', tabId });
      assert.equal(here.adapters.find((a) => a.id === bank.manifest.id).replaced_by, 'local.example-bank');
      const panel = await world.browser.page('sidepanel/panel.html');
      try {
        await until(() => evaluate(panel, "typeof IlContoPanelScreens !== 'undefined'"), 'the panel never loaded');
        await evaluate(panel, `IlContoPanelScreens.followTab(${tabId}, { activated: true }).then(() => true)`);
        // The original's screen says it was replaced (the repair's runs in its place).
        await screen(world, panel, `bundled:${bank.manifest.id}`);
        assert.match(await evaluate(panel, "document.getElementById('be-now').textContent"), /Replaced by your repair/);
        // Il Conto's own fix arrives (a newer bundled version than the one repaired), and the site is as it was.
        await world.browser.send({ ilcontoTest: 'repair-version', id: 'local.example-bank', version: '0.9.0' });
        world.sites.state.site = bank.site;
        await world.browser.reload(tab);
        await evaluate(panel, `IlContoPanelScreens.followTab(${tabId}, { activated: true }).then(() => true)`);
        // On the repair's screen: Il Conto's own fix of it.
        await screen(world, panel, 'community:local.example-bank');
        assert.match(await until(() => evaluate(panel, "(document.querySelector('.be-fix') || {}).textContent"), 'no fix said'), /Il Conto's own fix of Example Bank arrived/);
        await evaluate(panel, "(document.querySelector('[data-action=\"fix-check\"]').click(), true)");
        // The check runs in a copy of the tab, which the panel follows while it is there: back on the person's tab, the repair's screen.
        await until(async () => {
          await evaluate(panel, `IlContoPanelScreens.followTab(${tabId}).then(() => (IlContoPanelScreens.current === 'community:local.example-bank' || IlContoPanelScreens.show('community:local.example-bank'), true))`);
          return (await evaluate(panel, "document.querySelector('[data-line=\"fix-result\"]') ? document.querySelector('[data-line=\"fix-result\"]').textContent : ''")) !== '';
        }, 'the fix was never checked');
        assert.match(await evaluate(panel, "document.querySelector('[data-line=\"fix-result\"]').textContent"), /passed its check here/);
        // The default, first: Il Conto's fix.
        assert.equal(await evaluate(panel, "document.querySelector('.be-fix button').dataset.action"), 'fix-official');
        await evaluate(panel, "(document.querySelector('.be-fix button').click(), true)");
        await until(async () => !(await action(world, { action: 'adapters-list' })).adapters.some((a) => a.id === 'local.example-bank'), 'the repair stayed');
      } finally {
        await world.browser.closeTab(panel);
        await world.browser.closeTab(tab);
      }
      const back = await action(world, { action: 'export-here-state', tabId: null }).catch(() => null);
      assert.ok(back === null || Array.isArray(back.adapters));
    });

    test("a repair of the person's own adapter waits as an update, with its diff", async () => {
      await world.browser.send({ ilcontoTest: 'ai-builds-reset' });
      const { tab, tabId } = await siteTab(bank.setup.page.url, bank.setup.page);
      const context = { domain: 'bank.example', hosts: ['bank.example'], requests: [], storageKeys: [], description: '', repair: null };
      const expected = (await world.browser.send({ ilcontoTest: 'draft-expected', answer: recipeDraft(), context })).value;
      const install = async (draft, repair) => {
        const page = await buildPage(tabId, repair);
        try {
          await begin(page);
          ilconto.builds.model.push(draft);
          const state = await send(page);
          assert.equal(state.phase, 'review', JSON.stringify(state.notes || state.error));
          return (await drive(page, 'await IlContoBuildPage.page.approve()')).added;
        } finally {
          await world.browser.closeTab(page);
        }
      };
      try {
        assert.deepEqual(await install(recipeDraft({ expected }), null), { id: 'local.example-bank-ai', waiting: false });
        const again = JSON.parse(JSON.stringify(RECIPE));
        again.kinds.chequing.steps[0].paging.max_pages = 6;
        assert.deepEqual(await install(recipeDraft({ expected, recipe: again, over: { version: '0.1.1' } }), 'local.example-bank-ai'), { id: 'local.example-bank-ai', waiting: true });
        const waiting = await action(world, { action: 'updates-waiting' });
        assert.deepEqual(waiting.map((u) => [u.id, u.version, u.installed, u.local]), [['local.example-bank-ai', '0.1.1', '0.1.0', true]]);
        const page = await world.browser.page('runner/adapters.html?update=local.example-bank-ai');
        try {
          await until(async () => (await evaluate(page, "document.getElementById('be-update-diff').textContent")) !== '');
          const diff = await evaluate(page, "document.getElementById('be-update-diff').textContent");
          assert.match(diff, /^- {2,}"max_pages": 12/m);
          assert.match(diff, /^\+ {2,}"max_pages": 6/m);
          await evaluate(page, "(document.getElementById('be-update-approve').click(), true)");
          await until(async () => (await evaluate(page, "document.getElementById('be-update-status').textContent")) === 'Updated local.example-bank-ai.');
        } finally {
          await world.browser.closeTab(page);
        }
        assert.equal((await action(world, { action: 'adapters-list' })).adapters.find((a) => a.id === 'local.example-bank-ai').version, '0.1.1');
        await action(world, { action: 'adapter-remove', id: 'local.example-bank-ai' });
      } finally {
        await world.browser.closeTab(tab);
      }
    });
  });
}
