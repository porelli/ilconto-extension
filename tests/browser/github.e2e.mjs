// SPDX-License-Identifier: AGPL-3.0-or-later
// GitHub publishing and "Works for me" in both browsers (ADR-1182 decision
// 3, ADR-1184), against a stand-in of GitHub's API the tests' proxy answers
// on 127.0.0.1 (no real GitHub): signed in from the publishing page with a
// SYNTHETIC fine-grained token kept under the passphrase, the person's
// adapter committed to the repository's default branch with the index's
// feedback address its issues, "Forget GitHub" deleting the token; an
// adapter naming GitHub's API refused, so no run reaches it; and "Works for
// me" on an adapter of someone's repository after a run that ended well,
// opening the prefilled issue only when pressed. Synthetic only.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { getDomain } from 'tldts';

import { BROWSERS, example, expectedOf, runOn, suite } from './harness.mjs';
import { adapterPack, minisignKeys, repositoryFiles } from '../helpers/catalogue.mjs';
import { codeDraft } from '../helpers/drafts.mjs';
import { standInGitHub, TOKEN } from '../helpers/github.mjs';
import { load } from '../helpers/runner.mjs';

const community = load('runner/community.js');
const guard = load('runner/guard.js');
const Draft = load('runner/draft.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const PASS = 'correct horse battery';
const ID = 'local.example-bank-code';
const FEEDBACK = 'https://feedback.example/adapters/';
const ISSUES = 'https://github.com/bob/adapters/issues';
const ext = '(globalThis.browser || chrome)';

async function builtRecord() {
  const store = {};
  const api = { storage: { local: { get: async (key) => ({ [key]: store[key] }), set: async (values) => Object.assign(store, structuredClone(values)) } } };
  const registrable = (h) => getDomain(h, { allowPrivateDomains: true });
  const kept = community.createCommunity({ api, runtime, guard, guardEnv: { registrable }, now: () => 'now', diff: Draft.diffLines });
  const draft = Draft.checkDraft(codeDraft(), { domain: 'bank.example', hosts: [], requests: [], storageKeys: [], description: '', bundled: [], installed: [], repair: null }, { runtime, recipes: runtime.recipes, registrable }).draft;
  await kept.keepBuilt(draft, {}, ['bank.example'], null, []);
  return store['ilconto.adapters'][ID];
}

const until = async (check, what = 'the page never got there') => {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(what);
};

for (const name of BROWSERS) {
  describe(`GitHub and "Works for me" in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
      await world.browser.allowUserScripts();
    });
    after(() => world.close());
    const text = (page, id) => world.browser.evaluate(page, `document.getElementById(${JSON.stringify(id)}).textContent`);

    test('published to GitHub from the publishing page, the token under the passphrase; "Forget GitHub" deletes it', async () => {
      const github = standInGitHub({ repo: 'alice/adapters', branch: 'main' });
      world.sites.state.hosts.add('api.github.com');
      world.sites.state.handlers.set('api.github.com', (req, body, url) => {
        const got = github.respond(req.method, url.pathname, body, req.headers.authorization);
        return { status: got.status, type: 'application/json', body: Buffer.from(JSON.stringify(got.json)) };
      });
      const record = await builtRecord();
      const page = await world.browser.page('runner/publish.html');
      try {
        await until(async () => world.browser.evaluate(page, "document.getElementById('be-pub-setup').hidden === false"));
        await world.browser.evaluate(page, `${ext}.storage.local.set({ 'ilconto.adapters': { ${JSON.stringify(ID)}: ${JSON.stringify(record)} } }).then(() => true)`);
        assert.equal(await world.browser.evaluate(page, `(async () => {
          document.getElementById('be-pub-prefix').value = 'alice';
          document.getElementById('be-pub-name').value = "Alice's adapters";
          document.getElementById('be-pub-pass').value = ${JSON.stringify(PASS)};
          document.getElementById('be-pub-pass2').value = ${JSON.stringify(PASS)};
          return IlContoPublishPage.setup();
        })()`), true);
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-gh').hidden"), false);
        // A token GitHub refuses, then the person's.
        const signIn = (token) => world.browser.evaluate(page, `(async () => {
          document.getElementById('be-gh-repo').value = 'alice/adapters';
          document.getElementById('be-gh-token').value = ${JSON.stringify(token)};
          document.getElementById('be-gh-pass').value = ${JSON.stringify(PASS)};
          return IlContoPublishPage.signIn();
        })()`);
        assert.equal(await signIn('github_pat_SYNTHETIC_wrong_0000000000'), false);
        assert.equal(await text(page, 'be-gh-status'), 'GitHub refused the token: make a new one');
        assert.equal(await signIn(TOKEN), true, await text(page, 'be-gh-status'));
        assert.equal(await text(page, 'be-gh-state'), 'Signed in to GitHub for alice/adapters: publishing commits to main.');
        const kept = await world.browser.evaluate(page, `${ext}.storage.local.get('ilconto.publishing').then((g) => JSON.stringify(g))`);
        assert.ok(!kept.includes(TOKEN), 'kept encrypted only');
        // Publish to GitHub: committed there.
        const got = await world.browser.evaluate(page, `(async () => {
          await IlContoPublishPage.refresh();
          document.getElementById('be-pub-pick-${ID}').checked = true;
          document.getElementById('be-pub-passphrase').value = ${JSON.stringify(PASS)};
          return IlContoPublishPage.publish(true);
        })()`);
        assert.match(got.commit, /^[0-9a-f]{40}$/);
        assert.match(await text(page, 'be-pub-status'), /^Committed 1 packs to GitHub/);
        const files = github.files();
        assert.deepEqual(Object.keys(files).sort(), ['adapters/alice.example-bank-code.json', 'index.json', 'index.json.minisig']);
        assert.equal(JSON.parse(files['index.json']).feedback, 'https://github.com/alice/adapters/issues');
        assert.match(await text(page, 'be-pub-give'), /Address: https:\/\/raw\.githubusercontent\.com\/alice\/adapters\/main\//);
        assert.ok(github.state.calls.every((c) => c.auth === `Bearer ${TOKEN}` || c.auth === 'Bearer github_pat_SYNTHETIC_wrong_0000000000'));
        // Forgotten.
        assert.equal(await world.browser.evaluate(page, 'IlContoPublishPage.forget()'), 'https://github.com/settings/personal-access-tokens');
        assert.equal(await text(page, 'be-gh-state'), 'Not signed in to GitHub.');
        assert.equal(await world.browser.evaluate(page, `${ext}.storage.local.get('ilconto.publishing').then((g) => g['ilconto.publishing'].github === undefined)`), true);
      } finally {
        await world.browser.closeTab(page);
        world.sites.state.handlers.delete('api.github.com');
        world.sites.state.hosts.delete('api.github.com');
      }
    });

    test("an adapter naming GitHub's API is refused: no run ever reaches it", async () => {
      const manifest = { ...JSON.parse(codeDraft().files[0].text), id: 'local.reaches-github', hosts: ['bank.example', 'api.github.com'] };
      const refused = await world.browser.send({ ilcontoTest: 'install', manifest, source: 'defineAdapter(async () => {});' });
      assert.equal(refused.ok, false);
      assert.match(refused.error, /api\.github\.com` is reached only by the publishing page, never by an adapter/);
    });

    test('"Works for me": after a run that ended well, on an adapter of a repository naming its feedback address; nothing opened or sent until pressed', async () => {
      const keys = minisignKeys();
      const pack = adapterPack('example-bank', { manifest: { id: 'catalogue.example-bank' } });
      for (const [url, body] of repositoryFiles(FEEDBACK, keys, [pack], { indexOver: (i) => ({ ...i, feedback: ISSUES }) }).files) world.sites.state.pages.set(url, { status: 200, type: 'application/json', body });
      const page = await world.browser.page('runner/catalogue.html');
      try {
        await until(async () => world.browser.evaluate(page, "document.getElementById('be-repos-empty') !== null"));
        await world.browser.evaluate(page, `(async () => {
          document.getElementById('be-repo-name').value = "Bob's adapters";
          document.getElementById('be-repo-url').value = ${JSON.stringify(FEEDBACK)};
          document.getElementById('be-repo-key').value = ${JSON.stringify(keys.publicKey)};
          await IlContoCataloguePage.addRepository();
          await IlContoCataloguePage.review({ repository: { id: document.querySelector('[data-id="catalogue.example-bank"]').dataset.repository }, id: 'catalogue.example-bank' });
          return IlContoCataloguePage.approve();
        })()`);
        assert.match(await text(page, 'be-approve-status'), /^Added Example Bank 1\.0\.0\./);
      } finally {
        await world.browser.closeTab(page);
      }
      const details = (id) => world.browser.page(`runner/adapter-details.html?id=${id}`);
      const button = (tab) => world.browser.evaluate(tab, "Boolean(document.getElementById('be-works'))");
      // Before any run: no button.
      let tab = await details('catalogue.example-bank');
      try {
        await until(async () => world.browser.evaluate(tab, "document.getElementById('be-details').hidden === false"));
        assert.equal(await button(tab), false);
      } finally {
        await world.browser.closeTab(tab);
      }
      const ex = example('example-bank');
      const report = await runOn(world, { site: ex.site, url: ex.setup.page.url, setup: ex.setup.page, adapter: { kind: 'community', id: 'catalogue.example-bank' }, since: ex.setup.since });
      assert.deepEqual(expectedOf(report), ex.expected);
      const from = world.sites.log.length;
      tab = await details('catalogue.example-bank');
      try {
        await until(async () => button(tab), 'no "Works for me" after a run that ended well');
        assert.equal(await text(tab, 'be-works'), 'Works for me');
        await new Promise((r) => setTimeout(r, 500));
        assert.deepEqual(world.sites.log.slice(from).filter((e) => /github\.com/.test(e.connect || e.url || '')), [], 'nothing sent before the press');
        // The press opens the prefilled issue in a tab of the browser's (caught here: the test's network has no GitHub).
        await world.browser.evaluate(tab, `(() => { const tabs = ${ext}.tabs; window.__opened = []; tabs.create = (d) => { window.__opened.push(d.url); return Promise.resolve({}); }; return true; })()`);
        await world.browser.click(tab, '#be-works');
        await until(async () => (await world.browser.evaluate(tab, 'window.__opened.length')) > 0, 'nothing opened');
        assert.deepEqual(await world.browser.evaluate(tab, 'window.__opened'), [`${ISSUES}/new?title=Works+for+me%3A+catalogue.example-bank+1.0.0&body=catalogue.example-bank+1.0.0`]);
      } finally {
        await world.browser.closeTab(tab);
      }
    });
  });
}
