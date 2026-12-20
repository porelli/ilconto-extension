// SPDX-License-Identifier: AGPL-3.0-or-later
// The catalogue in both browsers (stream X-6, Il Conto's ADR-0996): a local
// repository signed as Il Conto's CI signs one, added on the catalogue page;
// its code adapter added once the person approved what it may do, then run
// as a user script under the guard, reviewed as the signed index says, giving
// what Il Conto's harness gives; its recipe added and run by its id, ending
// as Il Conto's runner ends it; an update that widens what the adapter may do
// waits, the approved version still running, until the person approves it;
// an index someone's repository's key didn't sign leaves nothing of it used
// until its files verify again; and "Copy as a
// new adapter" adds a local, unreviewed copy and saves its files with the
// package an admin uploads; the release's catalogue, as
// scripts/build-catalogue.mjs builds and signs it (ADR-1016), verifies in the
// browser, its packs' adapter.js digests those the bundled adapters' Details
// show. Synthetic sites and packs only.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { unzipSync } from 'fflate';
import { parseTar } from 'nanotar';

import { BROWSERS, CASES, example, expectedOf, readJson, rustRecords, runOn, Site, suite, FIXTURES, eventually, settingsCatalogue, addRepository } from './harness.mjs';
import { adapterPack, manifestOf, minisignKeys, recipePack, repositoryFiles } from '../helpers/catalogue.mjs';
import { build as buildCatalogue, readSecretKey } from '../../scripts/build-catalogue.mjs';
import { ROOT } from '../helpers/runner.mjs';

const BASE = 'https://catalogue.example/adapters/';
/** Where the release's catalogue is served: built by scripts/build-catalogue.mjs with the rsign fixture key. */
const RELEASE = 'https://catalogue.example/ilconto-extension/';
const RSIGN = path.join(ROOT, 'tests/fixtures/catalogue/rsign-key');
let release;
after(() => release && fs.rmSync(path.dirname(release.out), { recursive: true, force: true }));
function releaseCatalogue() {
  if (release) return release;
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-release-catalogue-')), 'catalogue');
  const key = readSecretKey(fs.readFileSync(path.join(RSIGN, 'test.key'), 'utf8'));
  release = { out, ...buildCatalogue({ out, key, maintainers: ['a-maintainer'], reviewers: ['a-reviewer'] }) };
  return release;
}
/** Il Conto's Example Bank, as the catalogue offers it (an id of its own: the test build bundles the example). */
const ID = 'catalogue.example-bank';
const bankPack = (manifest = {}) => adapterPack('example-bank', { manifest: { id: ID, ...manifest } });
const text = (browser, page, id) => browser.evaluate(page, `document.getElementById(${JSON.stringify(id)}).textContent`);
const until = (check, what) => eventually(check, what);
/** An entry's text on the catalogue page. */
const entryText = (browser, page, id) => browser.evaluate(page, `(document.querySelector('#be-entries [data-id="${id}"]') || { textContent: '' }).textContent`);

for (const name of BROWSERS) {
  describe(`the catalogue in ${name}`, { concurrency: false }, () => {
    let world;
    let keys;
    /** Serves `packs` as the repository, signed by `keys` (or by `signer`). */
    const publish = (packs, signer = keys) => {
      for (const [url, body] of repositoryFiles(BASE, signer, packs).files) world.sites.state.pages.set(url, { status: 200, type: 'application/json', body });
    };
    before(async () => {
      world = await suite(name);
      keys = minisignKeys();
      await world.browser.allowUserScripts();
    });
    after(() => world.close());

    test('a signed repository is added and listed; its adapter and recipe are added once approved, and run', async () => {
      publish([bankPack(), recipePack()]);
      // Added in Settings › Catalogue; what it offers listed on the developer page.
      const settings = await settingsCatalogue(world);
      try {
        assert.equal(await world.browser.evaluate(settings, "document.getElementById('be-repos-empty').hidden"), false);
        assert.equal(await addRepository(world, settings, { name: 'Example adapters', url: BASE, key: keys.publicKey }), 'Example adapters: 2 entries, the signature checked.');
      } finally {
        await world.browser.closeTab(settings);
      }
      const page = await world.browser.page('runner/catalogue.html');
      try {
        await until(async () => (await entryText(world.browser, page, 'catalogue.example-bank')) !== '');
        const bank = await entryText(world.browser, page, 'catalogue.example-bank');
        assert.match(bank, /Example Bank 1\.0\.0/);
        assert.match(bank, /Site script for Example Bank \(CA\)/);
        assert.match(bank, /Reviewed by a-reviewer/);
        assert.match(bank, /Maintained by a-maintainer · from Example adapters/);
        assert.match(bank, /Reaches only bank\.example, cdn\.bank\.example/);
        assert.match(bank, /Changes per version/);
        assert.match(await entryText(world.browser, page, 'recipe.bank.example'), /Site script for Example Bank \(CA\), data only.*Data only, no code/);
        // The logo, as an image from its data: URL.
        assert.equal(await world.browser.evaluate(page, `document.querySelector('[data-id="catalogue.example-bank"] img').src.startsWith('data:image/svg+xml;base64,')`), true);

        // Add the adapter: what it may do, then approve.
        await world.browser.evaluate(page, `IlContoCataloguePage.review({ repository: { id: document.querySelector('[data-id="catalogue.example-bank"]').dataset.repository }, id: 'catalogue.example-bank' }).then(() => true)`);
        const lines = await text(world.browser, page, 'be-approve-lines');
        assert.match(lines, /Example Bank 1\.0\.0, from Example adapters\. Reviewed by a-reviewer\./);
        assert.match(lines, /It may reach only: bank\.example, cdn\.bank\.example\./);
        assert.match(lines, /It may send: POST https:\/\/bank\.example\/graphql \(GraphQL queries only\)\./);
        assert.match(lines, /It runs in the page, held to those sites\./);
        await world.browser.evaluate(page, 'IlContoCataloguePage.approve()');
        assert.equal(await text(world.browser, page, 'be-status'), 'Added Example Bank 1.0.0. Sign in to Example Bank to use it.');
        assert.equal(await text(world.browser, page, 'be-signin'), 'Sign in to Example Bank');
        assert.match(await entryText(world.browser, page, 'catalogue.example-bank'), /Added, version 1\.0\.0/);
        // Its Details: the code as added, its SHA-256 the catalogue's signed entry's.
        const shown = await world.browser.page(`runner/adapter-details.html?id=${ID}`);
        try {
          await until(async () => world.browser.evaluate(shown, "Boolean(document.getElementById('be-sum-code')) && document.getElementById('be-details').hidden === false"));
          assert.equal(await text(world.browser, shown, 'be-code-text'), bankPack().code);
          assert.equal(await text(world.browser, shown, 'be-sum-code'), bankPack().sha256);
          assert.match(await text(world.browser, shown, 'be-sums'), /It matches the catalogue's signed entry\./);
          assert.match(await text(world.browser, shown, 'be-who'), /From the catalogue repository Example adapters \(https:\/\/catalogue\.example\/adapters\/\), reviewed by a-reviewer\./);
        } finally {
          await world.browser.closeTab(shown);
        }

        // And the recipe.
        await world.browser.evaluate(page, `IlContoCataloguePage.review({ repository: { id: document.querySelector('[data-id="recipe.bank.example"]').dataset.repository }, id: 'recipe.bank.example' }).then(() => IlContoCataloguePage.approve())`);
        assert.match(await text(world.browser, page, 'be-status'), /^Added Example Bank 2026\.11\.0\./);
      } finally {
        await world.browser.closeTab(page);
      }

      // The adapter runs as a user script, reviewed as the signed index says.
      const ex = example('example-bank');
      const report = await runOn(world, { site: ex.site, url: ex.setup.page.url, setup: ex.setup.page, adapter: { kind: 'community', id: 'catalogue.example-bank' }, since: ex.setup.since });
      assert.deepEqual(expectedOf(report), ex.expected);
      assert.equal(report.result.outcome, 'complete');
      assert.deepEqual(report.adapter, { kind: 'community', id: 'catalogue.example-bank', version: '1.0.0', review: 'reviewed' });

      // The recipe, by its id, ends as Il Conto's runner ends it.
      const folder = readJson(path.join(CASES, 'cases.json')).folders.find((f) => f.name === 'template-bank');
      const want = readJson(path.join(CASES, `${folder.name}.json`)).run;
      const ran = await runOn(world, {
        site: new Site(path.join(FIXTURES, folder.pages)),
        url: 'https://bank.example/',
        adapter: { kind: 'recipe', id: 'recipe.bank.example' },
        since: folder.since,
        clock: { now: Date.parse(`${folder.today}T12:00:00Z`) },
      });
      const { transactions = [], investments = [], balances = [] } = ran.outputs;
      assert.deepEqual({ transactions, investments, balances }, rustRecords(want));
      assert.deepEqual(ran.adapter, { kind: 'recipe', id: 'recipe.bank.example', version: '2026.11.0' });

      // The adapters page lists both, from the catalogue.
      const adapters = await world.browser.page('runner/adapters.html');
      try {
        await until(async () => (await world.browser.evaluate(adapters, `!!document.querySelector('[data-id="recipe.bank.example"]')`)));
        assert.match(await world.browser.evaluate(adapters, `document.querySelector('[data-id="catalogue.example-bank"]').textContent`), /From Example adapters, reviewed by a-reviewer/);
        assert.match(await world.browser.evaluate(adapters, `document.querySelector('[data-id="recipe.bank.example"]').textContent`), /From Example adapters, data only/);
      } finally {
        await world.browser.closeTab(adapters);
      }
    });

    test('an update that widens what the adapter may do waits, the approved version still running, until the person approves it', async () => {
      const base = manifestOf(bankPack());
      publish([bankPack({ version: '1.1.0', hosts: [...base.hosts, 'api.bank.example'] }), recipePack()]);
      // Refreshed in Settings › Catalogue; the update listed on the developer page.
      const settings = await settingsCatalogue(world);
      try {
        await until(async () => (await world.browser.evaluate(settings, "document.getElementById('be-repos').children.length")) > 0);
        await world.browser.evaluate(settings, `(async () => { document.querySelector('#be-repos li [aria-label^="Refresh "]').click(); return true; })()`);
        await until(async () => /Example adapters: 2 entries/.test(await text(world.browser, settings, 'be-status')), 'not refreshed');
      } finally {
        await world.browser.closeTab(settings);
      }
      const page = await world.browser.page('runner/catalogue.html');
      try {
        await until(async () => /waits for your approval/.test(await entryText(world.browser, page, 'catalogue.example-bank')), 'no update waiting');
        assert.match(await entryText(world.browser, page, 'catalogue.example-bank'), /Added, version 1\.0\.0\. Version 1\.1\.0 waits for your approval: It adds domains: api\.bank\.example\./);
        // Still the approved version, with its domains.
        const kept = await world.browser.send({ ilcontoTest: 'catalogue-kept', id: 'catalogue.example-bank' });
        assert.deepEqual(kept.value, { version: '1.0.0', hosts: base.hosts });

        // Design C: said where a person looks, not only here. The badge counts it (a run's notice seen first: it comes before the count).
        await world.browser.evaluate(page, "(globalThis.browser || chrome).runtime.sendMessage({ action: 'notice-seen' }).then(() => true)");
        const badge = async () => (await world.browser.send({ ilcontoTest: 'badge' })).value;
        await until(async () => (await badge()) === '1', 'no count on the badge');
        const block = (tab) => world.browser.evaluate(tab, "(() => { const h = document.getElementById('be-waiting-host'); return h.hidden ? null : document.getElementById('be-waiting-text').textContent; })()");
        // The side panel says it (the popup, about its tab's source only since the redesign of 2026-12-19, doesn't).
        const panel = await world.browser.page('sidepanel/panel.html');
        const details = await world.browser.page(`runner/adapter-details.html?id=${ID}`);
        let reviewed = null;
        try {
          await until(async () => (await block(panel)) === '1 site script update waits for your approval: Example Bank.', 'not said in the panel');
          await until(async () => /^An update of Example Bank waits for your approval: version 1\.1\.0 asks for more than 1\.0\.0/.test(await block(details) || ''), 'not said on its Details');
          // Review, from the panel: the catalogue at that entry's approval, its button focused.
          await world.browser.click(panel, '#be-waiting-review');
          await until(async () => (reviewed = await world.browser.find('review=catalogue.example-bank')) !== null, 'Review opened nothing');
          await until(async () => world.browser.evaluate(reviewed, "document.getElementById('be-approve') && document.getElementById('be-approve').hidden === false"), 'the approval not open');
          assert.equal(await world.browser.evaluate(reviewed, 'document.activeElement.id'), 'be-approve-ok');
          const lines = await text(world.browser, reviewed, 'be-approve-lines');
          // Someone's repository first (ADR-1182 decision 6), then what it adds.
          assert.match(lines, /^Not reviewed by Il Conto: from Example adapters \(https:\/\/catalogue\.example\/adapters\/\), key [0-9A-F]{16}This updates Example Bank 1\.0\.0 to 1\.1\.0\.It asks for more, which needs your approval:It adds domains: api\.bank\.example\./, 'what it adds first');
          assert.equal(await text(world.browser, reviewed, 'be-approve-ok'), 'Approve and update');
          await world.browser.evaluate(reviewed, 'IlContoCataloguePage.approve()');
          assert.match(await text(world.browser, reviewed, 'be-status'), /^Updated Example Bank 1\.1\.0\./);
          assert.deepEqual((await world.browser.send({ ilcontoTest: 'catalogue-kept', id: 'catalogue.example-bank' })).value, { version: '1.1.0', hosts: [...base.hosts, 'api.bank.example'] });
          // Approved: gone from the badge, and from the pages still open.
          await until(async () => (await badge()) === '', 'the badge still counts it');
          for (const tab of [panel, details]) await until(async () => (await block(tab)) === null, 'still said after approval');
        } finally {
          for (const tab of [panel, details, reviewed]) if (tab) await world.browser.closeTab(tab);
        }
      } finally {
        await world.browser.closeTab(page);
      }
    });

    test("an index someone's repository's key didn't sign, with no signed key change: nothing from it is used, and the page says so", async () => {
      publish([bankPack({ version: '2.0.0' })], minisignKeys());
      // Settings › Catalogue says it, by the repository; the developer page offers nothing from it.
      const settings = await settingsCatalogue(world);
      const page = await world.browser.page('runner/catalogue.html');
      const refresh = () => world.browser.evaluate(settings, `(async () => { document.querySelector('#be-repos li [aria-label^="Refresh "]').click(); return true; })()`);
      const listed = () => world.browser.evaluate(page, 'IlContoCataloguePage.refresh().then(() => true)').then(() => entryText(world.browser, page, 'catalogue.example-bank'));
      try {
        await until(async () => (await world.browser.evaluate(settings, "document.getElementById('be-repos').children.length")) > 0);
        await refresh();
        await until(async () => /wasn't refreshed/.test(await text(world.browser, settings, 'be-status')));
        assert.match(await text(world.browser, settings, 'be-status'), /Example adapters wasn't refreshed: This repository's key changed or its files were altered: nothing from it is used/);
        await until(async () => (await listed()) === '', 'still offered');
        assert.match(await world.browser.evaluate(settings, "document.querySelector('#be-repos li').textContent"), /nothing from it is used.*Add it again with a new key/);
        // Its files as its key signed them again: it is read again.
        publish([bankPack({ version: '1.1.0', hosts: [...manifestOf(bankPack()).hosts, 'api.bank.example'] }), recipePack()]);
        await refresh();
        await until(async () => /Example Bank 1\.1\.0/.test(await listed()), 'not listed again');
      } finally {
        await world.browser.closeTab(page);
        await world.browser.closeTab(settings);
      }
    });

    test('"Copy as a new site script" adds a local, unreviewed copy once approved', async () => {
      publish([bankPack({ version: '1.1.0', hosts: [...manifestOf(bankPack()).hosts, 'api.bank.example'] }), recipePack()]);
      const page = await world.browser.page('runner/catalogue.html');
      try {
        await until(async () => (await entryText(world.browser, page, 'catalogue.example-bank')) !== '');
        await world.browser.evaluate(page, `IlContoCataloguePage.copy({ repository: { id: document.querySelector('[data-id="catalogue.example-bank"]').dataset.repository }, id: 'catalogue.example-bank', name: 'Example Bank', version: '1.1.0' }).then(() => true)`);
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-copy').hidden"), false);
        assert.match(await text(world.browser, page, 'be-copy-lines'), /Example Bank \(copy\) 0\.1\.0, id copy\.catalogue\.example-bank: a local, unreviewed site script of yours/);
        await world.browser.evaluate(page, 'IlContoCataloguePage.addCopy()');
        assert.equal(await text(world.browser, page, 'be-status'), 'Added copy.catalogue.example-bank, local and unreviewed: find it on the Site scripts page.');
        // Its folder as a zip, with the package an admin uploads as is (the download itself not followed).
        const saved = await world.browser.evaluate(page, `(() => {
          const click = HTMLAnchorElement.prototype.click;
          HTMLAnchorElement.prototype.click = () => {};
          try { return Array.from(IlContoCataloguePage.saveCopy()); } finally { HTMLAnchorElement.prototype.click = click; }
        })()`);
        const files = unzipSync(Uint8Array.from(saved));
        const folder = 'copy.catalogue.example-bank';
        const tar = parseTar(files[`${folder}/${folder}.ilconto-adapter`]);
        assert.deepEqual(tar.map((f) => f.name), ['adapter.json', 'adapter.js', 'SHA256SUMS']);
        for (const f of tar) assert.deepEqual(f.data, files[`${folder}/${f.name}`], f.name);
        assert.equal(JSON.parse(tar[0].text).id, folder);
      } finally {
        await world.browser.closeTab(page);
      }
      const adapters = await world.browser.page('runner/adapters.html');
      try {
        await until(async () => (await world.browser.evaluate(adapters, `!!document.querySelector('[data-id="copy.catalogue.example-bank"]')`)));
        assert.match(await world.browser.evaluate(adapters, `document.querySelector('[data-id="copy.catalogue.example-bank"]').textContent`), /Example Bank \(copy\) 0\.1\.0.*Local, unreviewed/);
      } finally {
        await world.browser.closeTab(adapters);
      }
    });

    test("the release's catalogue, as scripts/build-catalogue.mjs signs it, verifies here; its digests are the bundled adapters'", async () => {
      const { out, index, packs } = releaseCatalogue();
      for (const f of fs.readdirSync(out, { recursive: true })) {
        const full = path.join(out, f);
        if (fs.statSync(full).isFile()) world.sites.state.pages.set(new URL(f.split(path.sep).join('/'), RELEASE).href, { status: 200, type: 'application/json', body: fs.readFileSync(full) });
      }
      const settings = await settingsCatalogue(world);
      try {
        const said = await addRepository(world, settings, { name: "Il Conto's extension", url: RELEASE, key: fs.readFileSync(path.join(RSIGN, 'test.pub'), 'utf8') });
        assert.equal(said, `Il Conto's extension: ${index.packs.length} entries, the signature checked.`);
      } finally {
        await world.browser.closeTab(settings);
      }
      const page = await world.browser.page('runner/catalogue.html');
      try {
        await until(async () => (await world.browser.evaluate(page, "document.querySelectorAll('#be-entries [data-id=\"ilconto.costco\"]').length")) > 0);
        const costco = await world.browser.evaluate(page, `[...document.querySelectorAll('#be-entries [data-id="ilconto.costco"]')].map((e) => e.textContent).join('|')`);
        // The bundled adapter's own version, whichever it is now.
        const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'adapters/costco/adapter.json'), 'utf8'));
        assert.ok(costco.includes(`Costco ${version}`), costco);
        assert.match(costco, /Reviewed by a-reviewer/);
        assert.match(costco, /Maintained by a-maintainer · from Il Conto's extension/);
      } finally {
        await world.browser.closeTab(page);
      }
      // The bundled Costco's Details: its adapter.js's SHA-256 is the signed pack's.
      const shown = await world.browser.page('runner/adapter-details.html?id=ilconto.costco');
      try {
        await until(async () => world.browser.evaluate(shown, "Boolean(document.getElementById('be-sum-code')) && document.getElementById('be-details').hidden === false"));
        assert.equal(await text(world.browser, shown, 'be-sum-code'), packs['ilconto.costco'].sha256);
      } finally {
        await world.browser.closeTab(shown);
      }
    });
  });
}
