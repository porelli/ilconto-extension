// SPDX-License-Identifier: AGPL-3.0-or-later
// "Submit to Il Conto" in both browsers (ADR-1183 decisions 1 to 3): with
// the target as built in, closed, the publishing page says submissions open
// when the extension's repository is public and saves the submission (a
// bundled adapter's folder, its entry and its description); with a release's
// target set (a test build's catalogue/submit.json), signed in to GitHub
// with a SYNTHETIC token, it forks the extension's repository on a stand-in
// of GitHub's API the tests' proxy answers (never github.com) and opens a
// pull request whose folder is the one saved. A value of the live page in
// the synthetic site stops it with nothing sent. Synthetic only.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { getDomain } from 'tldts';

import { BROWSERS, suite } from './harness.mjs';
import { codeDraft } from '../helpers/drafts.mjs';
import { standInGitHub, TOKEN } from '../helpers/github.mjs';
import { load } from '../helpers/runner.mjs';

const community = load('runner/community.js');
const guard = load('runner/guard.js');
const Draft = load('runner/draft.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const PASS = 'correct horse battery';
const ID = 'local.example-bank-code';
const UPSTREAM = 'ilconto/ilconto-extension';
// Submit's target closed, as it was built in before the repository went public (2026-12-12).
const CLOSED = { open: false, forge: 'github', repository: null, catalogue: { address: null, key: null }, send_to: null };
const OPEN = { open: true, forge: 'github', repository: `https://github.com/${UPSTREAM}`, catalogue: { address: null, key: null }, send_to: null };
const ENTRIES = `${JSON.stringify({ adapters: {} }, null, 2)}\n`;
const MANIFESTS = {
  'manifests/chrome.json': `${JSON.stringify({ manifest_version: 3, host_permissions: [] }, null, 2)}\n`,
  'manifests/firefox.json': `${JSON.stringify({ manifest_version: 2, permissions: ['tabs'] }, null, 2)}\n`,
};
const ext = '(globalThis.browser || chrome)';

/** An adapter built with the AI, as the build keeps it (runner/community.js): its synthetic site, what its build saw. */
async function builtRecord() {
  const store = {};
  const api = { storage: { local: { get: async (key) => ({ [key]: store[key] }), set: async (values) => Object.assign(store, structuredClone(values)) } } };
  const registrable = (h) => getDomain(h, { allowPrivateDomains: true });
  const kept = community.createCommunity({ api, runtime, guard, guardEnv: { registrable }, now: () => '2026-12-01T00:00:00Z', diff: Draft.diffLines });
  const draft = Draft.checkDraft(codeDraft(), { domain: 'bank.example', hosts: [], requests: [], storageKeys: [], description: '', bundled: [], installed: [], repair: null }, { runtime, recipes: runtime.recipes, registrable }).draft;
  await kept.keepBuilt(draft, {}, ['bank.example'], null, ['Morgan Livepage']);
  return store['ilconto.adapters'][ID];
}

const until = async (check, what = 'the page never got there') => {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(what);
};

/** The publishing page with the person's adapter, set up and published once (its zip not followed). */
async function published(world, record, github = null) {
  const page = await world.browser.page('runner/publish.html');
  await until(async () => world.browser.evaluate(page, "document.getElementById('be-pub-setup').hidden === false"));
  await world.browser.evaluate(page, `${ext}.storage.local.set({ 'ilconto.adapters': { ${JSON.stringify(ID)}: ${JSON.stringify(record)} } }).then(() => true)`);
  assert.equal(await world.browser.evaluate(page, `(async () => {
    document.getElementById('be-pub-prefix').value = 'alice';
    document.getElementById('be-pub-name').value = "Alice's adapters";
    document.getElementById('be-pub-pass').value = ${JSON.stringify(PASS)};
    document.getElementById('be-pub-pass2').value = ${JSON.stringify(PASS)};
    return IlContoPublishPage.setup();
  })()`), true);
  if (github !== null) {
    assert.equal(await world.browser.evaluate(page, `(async () => {
      document.getElementById('be-gh-repo').value = 'alice/adapters';
      document.getElementById('be-gh-token').value = ${JSON.stringify(TOKEN)};
      document.getElementById('be-gh-pass').value = ${JSON.stringify(PASS)};
      return IlContoPublishPage.signIn();
    })()`), true);
  }
  const got = await world.browser.evaluate(page, `(async () => {
    await IlContoPublishPage.refresh();
    document.getElementById('be-pub-pick-${ID}').checked = true;
    document.getElementById('be-pub-passphrase').value = ${JSON.stringify(PASS)};
    const made = await IlContoPublishPage.publish(${github !== null});
    return Object.keys(made.files || {}).length;
  })()`);
  assert.ok(got > 0);
  return page;
}

/** "Submit <name>" chosen, the form filled in. */
const fill = (world, page) => world.browser.evaluate(page, `(() => {
  IlContoPublishPage.chooseSubmit(${JSON.stringify(ID)});
  document.getElementById('be-sub-desc').value = "Reads the Example Bank's accounts.";
  document.getElementById('be-sub-change-fr').value = 'Première version.';
  document.getElementById('be-sub-certify').checked = true;
  return document.getElementById('be-sub-name').value;
})()`);

for (const name of BROWSERS) {
  describe(`Submit to Il Conto, closed, in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name, { submit: CLOSED });
    });
    after(() => world.close());
    const text = (page, id) => world.browser.evaluate(page, `document.getElementById(${JSON.stringify(id)}).textContent`);

    test('it says submissions open when the repository is public, and saves the submission as a bundled adapter\'s folder', async () => {
      const page = await published(world, await builtRecord());
      try {
        assert.equal(await text(page, 'be-sub-state'), "Submissions open when the extension's repository is public. Until then you can save the submission (its files and description, as a zip) and keep it.");
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-sub-pull').hidden"), true);
        assert.equal(await fill(world, page), 'example-bank-code');
        const saved = JSON.parse(await world.browser.evaluate(page, 'IlContoPublishPage.submitSave().then((g) => JSON.stringify(g))'));
        assert.deepEqual(Object.keys(saved.files).sort(), [
          'SUBMISSION.md',
          ...['adapter.js', 'adapter.json', 'expected.json', 'harness.json', 'pages/accounts.html', 'pages/activity.html', 'pages/not-found.html', 'pages/site.json'].map((f) => `adapters/example-bank-code/${f}`),
          'catalogue/adapters-entry.json',
        ].sort());
        assert.equal(JSON.parse(saved.files['adapters/example-bank-code/adapter.json']).id, 'ilconto.example-bank-code');
        assert.equal(await text(page, 'be-sub-status'), 'Saved ilconto-submission-example-bank-code-0.1.0.zip. Where to send it is said here once submissions open.');
        assert.equal(await world.browser.evaluate(page, "document.querySelector('#be-sub-list li').lastChild.textContent"), 'Submission saved (0.1.0).');
      } finally {
        await world.browser.closeTab(page);
      }
    });
  });

  describe(`Submit to Il Conto, open, with GitHub, in ${name}`, { concurrency: false }, () => {
    let world;
    let github;
    before(async () => {
      world = await suite(name, { submit: OPEN });
      github = standInGitHub({ repo: 'alice/adapters', login: 'alice', id: 7001, others: { [UPSTREAM]: { push: false, files: { 'catalogue/adapters.json': ENTRIES, ...MANIFESTS } } } });
      world.sites.state.hosts.add('api.github.com');
      world.sites.state.handlers.set('api.github.com', (req, body, url) => {
        const got = github.respond(req.method, `${url.pathname}${url.search}`, body, req.headers.authorization);
        return { status: got.status, type: 'application/json', body: Buffer.from(JSON.stringify(got.json)) };
      });
    });
    after(() => world.close());
    const text = (page, id) => world.browser.evaluate(page, `document.getElementById(${JSON.stringify(id)}).textContent`);

    test('a fork, one commit signed off and a pull request whose folder is the saved one; a scan\'s finding sends nothing', async () => {
      const record = await builtRecord();
      const page = await published(world, record, 'github');
      try {
        assert.equal(await text(page, 'be-sub-state'), `Submissions are open: a pull request on ${UPSTREAM}, from your GitHub account.`);
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-sub-pull').hidden"), false);
        await fill(world, page);
        const opened = JSON.parse(await world.browser.evaluate(page, `(async () => {
          document.getElementById('be-sub-pass').value = ${JSON.stringify(PASS)};
          return JSON.stringify(await IlContoPublishPage.submitPull());
        })()`));
        assert.equal(await text(page, 'be-sub-status'), `Pull request #1 opened: https://github.com/${UPSTREAM}/pull/1`, await text(page, 'be-sub-status'));
        assert.equal(opened.repository, 'alice/ilconto-extension');
        const [pull] = github.pulls;
        assert.deepEqual([pull.repo, pull.from, pull.branch, pull.base], [UPSTREAM, 'alice/ilconto-extension', 'submit/example-bank-code-0.1.0', 'main']);
        assert.match(pull.message, /\nSigned-off-by: Alice's adapters <7001\+alice@users\.noreply\.github\.com>\n$/);
        assert.deepEqual(JSON.parse(pull.files['manifests/chrome.json']).host_permissions, ['https://bank.example/*']);
        assert.deepEqual(JSON.parse(pull.files['catalogue/adapters.json']).adapters['ilconto.example-bank-code'], { description: { en: "Reads the Example Bank's accounts." }, changes: [{ version: '0.1.0', summary: { en: "First version, submitted from Alice's adapters's repository.", fr: 'Première version.' } }] });
        // The same folder as saving gives.
        const saved = JSON.parse(await world.browser.evaluate(page, 'IlContoPublishPage.submitSave().then((g) => JSON.stringify(g))'));
        const folder = (files) => Object.fromEntries(Object.entries(files).filter(([f]) => f.startsWith('adapters/')));
        assert.deepEqual(folder(pull.files), folder(saved.files));
        assert.ok(github.state.calls.every((c) => c.auth === `Bearer ${TOKEN}`));

        // A value of the live page slipped into its synthetic site: found, nothing asked of GitHub.
        const leaky = { ...record, site: { ...record.site, 'pages/accounts.html': record.site['pages/accounts.html'].replace('Plain Synthetic', 'Morgan Livepage') } };
        await world.browser.evaluate(page, `${ext}.storage.local.get('ilconto.adapters').then((g) => ${ext}.storage.local.set({ 'ilconto.adapters': { ...g['ilconto.adapters'], ${JSON.stringify(ID)}: ${JSON.stringify(leaky)} } })).then(() => true)`);
        const calls = github.state.calls.length;
        const found = JSON.parse(await world.browser.evaluate(page, `(async () => {
          IlContoPublishPage.chooseSubmit(${JSON.stringify(ID)});
          document.getElementById('be-sub-certify').checked = true;
          document.getElementById('be-sub-pass').value = ${JSON.stringify(PASS)};
          return JSON.stringify(await IlContoPublishPage.submitPull());
        })()`));
        assert.deepEqual(found.findings.map((f) => [f.file, f.rule]), [['pages/accounts.html', 'seen']]);
        assert.match(await text(page, 'be-sub-status'), /^Nothing was submitted: the scans found what follows/);
        assert.equal(github.state.calls.length, calls);
      } finally {
        await world.browser.closeTab(page);
      }
    });
  });
}
