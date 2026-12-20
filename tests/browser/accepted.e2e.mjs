// SPDX-License-Identifier: AGPL-3.0-or-later
// After a submission is accepted (ADR-1183 decision 6, as ADR-1181
// decision 3 does for repairs), in both browsers: the person's own copy of
// an adapter they submitted, and Il Conto's own catalogue (the one a test
// build's catalogue/submit.json names, signed by its key, served by the
// tests' proxy) gaining the accepted one under its proposed id. The side
// panel on the site says it is there to add; added from the catalogue
// page, the panel checks it on the person's page and offers to switch, the
// switch the default once it passed; switching removes the copy, its files
// saved as a zip. Synthetic only, throwaway keys.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { getDomain } from 'tldts';

import { BROWSERS, example, suite, eventually } from './harness.mjs';
import { adapterPack, minisignKeys, repositoryFiles } from '../helpers/catalogue.mjs';
import { codeDraft } from '../helpers/drafts.mjs';
import { load } from '../helpers/runner.mjs';
import { screen } from './exporting.mjs';

const community = load('runner/community.js');
const guard = load('runner/guard.js');
const Draft = load('runner/draft.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const BASE = 'https://catalogue.example/ilconto/';
const ID = 'local.example-bank-code';
const ACCEPTED = 'ilconto.example-bank-code';
const ext = '(globalThis.browser || chrome)';

/** The person's AI-built adapter for the Example Bank, as the build keeps it (runner/community.js). */
async function builtRecord() {
  const store = {};
  const api = { storage: { local: { get: async (key) => ({ [key]: store[key] }), set: async (values) => Object.assign(store, structuredClone(values)) } } };
  const registrable = (h) => getDomain(h, { allowPrivateDomains: true });
  const kept = community.createCommunity({ api, runtime, guard, guardEnv: { registrable }, now: () => '2026-12-01T00:00:00Z', diff: Draft.diffLines });
  const draft = Draft.checkDraft(codeDraft(), { domain: 'bank.example', hosts: [], requests: [], storageKeys: [], description: '', bundled: [], installed: [], repair: null }, { runtime, recipes: runtime.recipes, registrable }).draft;
  await kept.keepBuilt(draft, {}, ['bank.example'], null, []);
  return store['ilconto.adapters'][ID];
}

const until = (check, what) => eventually(check, what);

for (const name of BROWSERS) {
  describe(`a submission accepted, in ${name}`, { concurrency: false }, () => {
    const keys = minisignKeys();
    let world;
    before(async () => {
      world = await suite(name, { submit: { open: false, forge: 'github', repository: null, catalogue: { address: BASE, key: keys.publicKey }, send_to: null } });
      await world.browser.allowUserScripts();
    });
    after(() => world.close());
    const evaluate = (page, expression) => world.browser.evaluate(page, expression);

    test("Il Conto's catalogue gains the adapter the person submitted: added there, checked on their page, switched to; their copy saved and removed", async () => {
      const bank = example('example-bank');
      // Il Conto's own catalogue: the Example Bank's code, accepted under the proposed id.
      const pack = adapterPack('example-bank', { manifest: { id: ACCEPTED, name: 'Example Bank' } });
      for (const [url, body] of repositoryFiles(BASE, keys, [pack]).files) world.sites.state.pages.set(url, { status: 200, type: 'application/json', body });
      const record = await builtRecord();
      // The person's tab on the bank, signed in.
      world.sites.state.site = bank.site;
      const tab = await world.browser.open(bank.setup.page.url);
      const { local, session } = bank.site.storage(bank.setup.page);
      await evaluate(tab, `(() => {
        for (const [k, v] of Object.entries(${JSON.stringify(local)})) localStorage.setItem(k, v);
        for (const [k, v] of Object.entries(${JSON.stringify(session)})) sessionStorage.setItem(k, v);
        return true;
      })()`);
      const tabId = (await world.browser.send({ ilcontoTest: 'tab', prefix: bank.setup.page.url })).value;
      const catalogue = await world.browser.page('runner/catalogue.html');
      try {
        await until(async () => evaluate(catalogue, "document.getElementById('be-repos-empty') !== null"));
        // Their copy, and what they submitted of it (runner/submit.js's record).
        await evaluate(catalogue, `${ext}.storage.local.set({
          'ilconto.adapters': { ${JSON.stringify(ID)}: ${JSON.stringify(record)} },
          'ilconto.submissions': { ${JSON.stringify(ID)}: { id: ${JSON.stringify(ACCEPTED)}, name: 'example-bank-code', version: '0.1.0', at: 'now', pull: null, saved: true } },
        }).then(() => true)`);
        // Il Conto's own catalogue, added by its address and key: Il Conto's, by the key Submit's target names.
        await evaluate(catalogue, `(async () => {
          document.getElementById('be-repo-name').value = 'Il Conto';
          document.getElementById('be-repo-url').value = ${JSON.stringify(BASE)};
          document.getElementById('be-repo-key').value = ${JSON.stringify(keys.publicKey)};
          await IlContoCataloguePage.addRepository();
          return true;
        })()`);
        const repos = (await world.browser.send({ ilcontoTest: 'action', message: { action: 'catalogue-repositories' } })).value;
        assert.deepEqual(repos.map((r) => [r.name, r.official]), [['Il Conto', true]]);
        // The panel on the site: there to add.
        const panel = await world.browser.page('sidepanel/panel.html');
        try {
          const fix = () => evaluate(panel, "document.querySelector('.be-fix') ? document.querySelector('.be-fix').textContent : ''");
          // On the screen of the person's copy, the one the accepted adapter is theirs of.
          await evaluate(panel, `IlContoPanelScreens.followTab(${tabId}, { activated: true }).then(() => true)`);
          await screen(world, panel, `community:${ID}`);
          await until(async () => {
            await evaluate(panel, `IlContoPanelScreens.followTab(${tabId}).then(() => true)`);
            return /accepted from your submission: add it there/.test(await fix());
          }, 'the panel never said the accepted adapter is in the catalogue');
          assert.equal(await evaluate(panel, "document.querySelector('.be-fix button').dataset.action"), 'fix-catalogue');
          // Added from the catalogue page, approved as any install.
          await evaluate(catalogue, `(async () => {
            await IlContoCataloguePage.refresh();
            await IlContoCataloguePage.review({ repository: { id: document.querySelector('[data-id="${ACCEPTED}"]').dataset.repository }, id: ${JSON.stringify(ACCEPTED)} });
            return IlContoCataloguePage.approve();
          })()`);
          assert.match(await evaluate(catalogue, "document.getElementById('be-approve-status').textContent"), /^Added Example Bank 1\.0\.0\./);
          // Now arrived: checked on the person's page, passing; the switch first, the default.
          await evaluate(panel, `IlContoPanelScreens.followTab(${tabId}).then(() => true)`);
          await until(async () => /arrived/.test(await fix()), 'the arrival never said');
          assert.match(await fix(), /Il Conto's own Example Bank arrived \(1\.0\.0\), accepted from your submission: switch to it, or keep your copy\?/);
          await evaluate(panel, "(document.querySelector('[data-action=\"fix-check\"]').click(), true)");
          // The check runs in a tab of its own, which the panel follows while it is there: back on the person's tab, the copy's screen.
          await until(async () => {
            await evaluate(panel, `IlContoPanelScreens.followTab(${tabId}).then(() => (IlContoPanelScreens.current === ${JSON.stringify(`community:${ID}`)} || IlContoPanelScreens.show(${JSON.stringify(`community:${ID}`)}), true))`);
            return (await evaluate(panel, "document.querySelector('[data-line=\"fix-result\"]') ? document.querySelector('[data-line=\"fix-result\"]').textContent : ''")) !== '';
          }, 'never checked');
          assert.match(await evaluate(panel, "document.querySelector('[data-line=\"fix-result\"]').textContent"), /passed its check here/);
          assert.deepEqual(await evaluate(panel, "[...document.querySelectorAll('.be-fix button')].map((b) => b.dataset.action)"), ['fix-official', 'fix-keep']);
          await evaluate(panel, "(document.querySelector('.be-fix button').click(), true)");
          await until(async () => !(await world.browser.send({ ilcontoTest: 'action', message: { action: 'adapters-list' } })).value.adapters.some((a) => a.id === ID), 'the copy stayed');
          await until(async () => /Il Conto's Example Bank runs now; your copy's files were saved as a zip\./.test(await evaluate(panel, "document.getElementById('be-screen-status').textContent")), 'the switch was never said');
          // Il Conto's one stays, from its catalogue.
          const left = (await world.browser.send({ ilcontoTest: 'action', message: { action: 'adapters-list' } })).value.adapters;
          assert.deepEqual(left.filter((a) => a.id === ACCEPTED).map((a) => [a.origin, a.official]), [['catalogue', true]]);
        } finally {
          await world.browser.closeTab(panel);
        }
      } finally {
        await world.browser.closeTab(catalogue);
        await world.browser.closeTab(tab);
      }
    });
  });
}
