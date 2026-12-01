// SPDX-License-Identifier: AGPL-3.0-or-later
// Publishing in both browsers (ADR-1182): an adapter built with the
// household's AI (made in Node as the build keeps one), published from the
// publishing page under a key made there (the browser's own Ed25519 and
// scrypt), its files scanned (a value the build saw on the live page stops
// it), signed and served by the tests' proxy as someone's repository;
// added on the catalogue page by its address and key, labelled "Not reviewed
// by Il Conto" with its name, address and key wherever it is named, installed
// once approved, updated (even asking nothing new, it waits for approval),
// its key changed with a statement the old key signed (followed, and said at
// the next update) and without one (nothing from it used until added again,
// a new repository whose adapter waits for approval again); and a
// repository offering a bundled adapter's id, never added. Synthetic only,
// throwaway keys.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { getDomain } from 'tldts';

import { BROWSERS, suite } from './harness.mjs';
import { adapterPack, minisignKeys, repositoryFiles } from '../helpers/catalogue.mjs';
import { codeDraft } from '../helpers/drafts.mjs';
import { load } from '../helpers/runner.mjs';

const community = load('runner/community.js');
const guard = load('runner/guard.js');
const Draft = load('runner/draft.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const BASE = 'https://alice.example/adapters/';
const BOB = 'https://bob.example/adapters/';
const PASS = 'correct horse battery';
const ID = 'local.example-bank-code';
const PUBLISHED = 'alice.example-bank-code';

/** An adapter built with the AI, as the build keeps it (runner/community.js): its synthetic site, what its build saw. */
async function builtRecord(id = ID, files = {}, seen = ['Morgan Livepage']) {
  const store = {};
  const api = { storage: { local: { get: async (key) => ({ [key]: store[key] }), set: async (values) => Object.assign(store, structuredClone(values)) } } };
  const registrable = (h) => getDomain(h, { allowPrivateDomains: true });
  const kept = community.createCommunity({ api, runtime, guard, guardEnv: { registrable }, now: () => '2026-12-01T00:00:00Z', diff: Draft.diffLines });
  const answer = codeDraft({ manifest: { ...JSON.parse(codeDraft().files[0].text), id }, files });
  const draft = Draft.checkDraft(answer, { domain: 'bank.example', hosts: [], requests: [], storageKeys: [], description: '', bundled: [], installed: [], repair: null }, { runtime, recipes: runtime.recipes, registrable }).draft;
  await kept.keepBuilt(draft, {}, ['bank.example'], null, seen);
  return store['ilconto.adapters'][id];
}

const until = async (check, what = 'the page never got there') => {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(what);
};
const ext = '(globalThis.browser || chrome)';

for (const name of BROWSERS) {
  describe(`publishing in ${name}`, { concurrency: false }, () => {
    let world;
    let record;
    before(async () => {
      world = await suite(name);
      record = await builtRecord();
    });
    after(() => world.close());

    const text = (page, id) => world.browser.evaluate(page, `document.getElementById(${JSON.stringify(id)}).textContent`);
    const entryText = (page, id) => world.browser.evaluate(page, `(document.querySelector('#be-entries [data-id="${id}"]') || { textContent: '' }).textContent`);
    const repoText = (page) => world.browser.evaluate(page, "(document.querySelector('#be-repos li') || { textContent: '' }).textContent");
    /** The person's adapter at `version`, kept as the build keeps it. */
    const keepVersion = (page, version) => world.browser.evaluate(page, `(async () => {
      const r = ${JSON.stringify(record)};
      const json = JSON.parse(r.json);
      json.version = ${JSON.stringify(version)};
      const kept = (await ${ext}.storage.local.get('ilconto.adapters'))['ilconto.adapters'] || {};
      kept[${JSON.stringify(ID)}] = { ...r, manifest: { ...r.manifest, version: ${JSON.stringify(version)} }, json: JSON.stringify(json) };
      await ${ext}.storage.local.set({ 'ilconto.adapters': kept });
      return true;
    })()`);
    /** "Publish" of the person's adapter: its files as the page made them (the zip's download not followed), served as the repository. */
    const publish = async (page) => {
      await world.browser.evaluate(page, 'IlContoPublishPage.refresh().then(() => true)');
      const got = await world.browser.evaluate(page, `(async () => {
        document.getElementById('be-pub-pick-${ID}').checked = true;
        document.getElementById('be-pub-passphrase').value = ${JSON.stringify(PASS)};
        const click = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = () => {};
        try { return await IlContoPublishPage.publish(); } finally { HTMLAnchorElement.prototype.click = click; }
      })()`);
      for (const url of [...world.sites.state.pages.keys()].filter((u) => u.startsWith(BASE))) world.sites.state.pages.delete(url);
      if (got.files) for (const [path, body] of Object.entries(got.files)) world.sites.state.pages.set(new URL(path, BASE).href, { status: 200, type: 'application/json', body: Buffer.from(body) });
      return got;
    };
    const refresh = (page) => world.browser.evaluate(page, `(async () => { document.querySelector('#be-repos li [aria-label^="Refresh "]').click(); return true; })()`);
    const review = (page, id) => world.browser.evaluate(page, `IlContoCataloguePage.review({ repository: { id: document.querySelector('[data-id="${id}"]').dataset.repository }, id: '${id}' }).then(() => document.getElementById('be-approve-lines').textContent)`);

    test("the publishing page makes a key here, stops at a value of the live page, and signs the person's adapter", async () => {
      const page = await world.browser.page('runner/publish.html');
      try {
        await until(async () => world.browser.evaluate(page, "document.getElementById('be-pub-setup').hidden === false"));
        // The person's adapter, and one whose synthetic site holds what its build saw on the live page.
        const leaky = await builtRecord('local.leaky', { 'pages/not-found.html': '<!doctype html><title>Example Bank</title><p>Signed in as Morgan Livepage</p>\n' });
        await world.browser.evaluate(page, `${ext}.storage.local.set({ 'ilconto.adapters': { ${JSON.stringify(ID)}: ${JSON.stringify(record)}, 'local.leaky': ${JSON.stringify(leaky)} } }).then(() => true)`);
        const made = await world.browser.evaluate(page, `(async () => {
          document.getElementById('be-pub-prefix').value = 'alice';
          document.getElementById('be-pub-name').value = "Alice's adapters";
          document.getElementById('be-pub-pass').value = ${JSON.stringify(PASS)};
          document.getElementById('be-pub-pass2').value = ${JSON.stringify(PASS)};
          return IlContoPublishPage.setup();
        })()`);
        assert.equal(made, true, await text(page, 'be-pub-setup-status'));
        assert.match(await text(page, 'be-pub-who'), /^Publishing as Alice's adapters: your adapters are alice\.<site>, signed with key [0-9A-F]{16}\.$/);
        // The leaky one stops the publish, naming its file and the rule.
        const stopped = await world.browser.evaluate(page, `(async () => {
          await IlContoPublishPage.refresh();
          document.getElementById('be-pub-pick-local.leaky').checked = true;
          document.getElementById('be-pub-passphrase').value = ${JSON.stringify(PASS)};
          return IlContoPublishPage.publish();
        })()`);
        assert.equal(stopped.files, undefined);
        assert.ok(stopped.findings.some((f) => f.id === 'local.leaky' && f.file === 'pages/not-found.html'), JSON.stringify(stopped.findings));
        assert.match(await text(page, 'be-pub-findings'), /local\.leaky, pages\/not-found\.html: /);
        await world.browser.evaluate(page, `${ext}.storage.local.get('ilconto.adapters').then((got) => { const k = got['ilconto.adapters']; delete k['local.leaky']; return ${ext}.storage.local.set({ 'ilconto.adapters': k }); }).then(() => true)`);
        // A wrong passphrase signs nothing.
        const wrong = await world.browser.evaluate(page, `(async () => {
          await IlContoPublishPage.refresh();
          document.getElementById('be-pub-pick-${ID}').checked = true;
          document.getElementById('be-pub-passphrase').value = 'wrong passphrase';
          return IlContoPublishPage.publish();
        })()`);
        assert.equal(wrong, null);
        assert.equal(await text(page, 'be-pub-status'), "the passphrase doesn't open your key");
        const got = await publish(page);
        assert.deepEqual(Object.keys(got.files).sort(), [`adapters/${PUBLISHED}.json`, 'index.json', 'index.json.minisig']);
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-pub-done').hidden"), false);
        // The address uploaded to: never a local folder.
        await world.browser.evaluate(page, "(() => { document.getElementById('be-pub-address').value = 'file:///home/me/adapters/'; return IlContoPublishPage.address(); })()");
        assert.match(await text(page, 'be-pub-address-status'), /a local folder is only where the files are prepared/);
        await world.browser.evaluate(page, `(() => { document.getElementById('be-pub-address').value = ${JSON.stringify(BASE)}; return IlContoPublishPage.address(); })()`);
        assert.match(await text(page, 'be-pub-give'), /^Give others:\nAddress: https:\/\/alice\.example\/adapters\/\nPublic key: RW/);
      } finally {
        await world.browser.closeTab(page);
      }
    });

    test("someone's repository: added by address and key, labelled wherever its adapter is named, every install and update approved, its key changes said", async () => {
      const publisher = await world.browser.page('runner/publish.html');
      const page = await world.browser.page('runner/catalogue.html');
      try {
        await until(async () => world.browser.evaluate(publisher, "document.getElementById('be-pub-key').hidden === false"));
        const firstKey = await world.browser.evaluate(publisher, "document.getElementById('be-pub-public').value");
        const keyId = (pub) => pub.split('\n')[0].split(' ').pop();
        await publish(publisher);
        await until(async () => world.browser.evaluate(page, "document.getElementById('be-repos-empty').hidden === false"));
        await world.browser.evaluate(page, `(async () => {
          document.getElementById('be-repo-name').value = "Alice's adapters";
          document.getElementById('be-repo-url').value = ${JSON.stringify(BASE)};
          document.getElementById('be-repo-key').value = ${JSON.stringify(firstKey)};
          return IlContoCataloguePage.addRepository();
        })()`);
        assert.equal(await text(page, 'be-repo-status'), "Alice's adapters: 1 entry, the signature checked.");
        const label = `Not reviewed by Il Conto: from Alice's adapters (https://alice.example/adapters/), key ${keyId(firstKey)}`;
        assert.ok((await entryText(page, PUBLISHED)).includes(label), await entryText(page, PUBLISHED));
        assert.match(await repoText(page), /Someone's repository: its adapters aren't reviewed by Il Conto/);
        // Installed once approved, the label first.
        assert.ok((await review(page, PUBLISHED)).startsWith(label));
        await world.browser.evaluate(page, 'IlContoCataloguePage.approve()');
        assert.match(await text(page, 'be-approve-status'), /^Added Example Bank \(AI code\) 0\.1\.0\./);
        // Labelled on the adapters page and its Details too.
        const adapters = await world.browser.page('runner/adapters.html');
        const details = await world.browser.page(`runner/adapter-details.html?id=${PUBLISHED}`);
        try {
          await until(async () => world.browser.evaluate(adapters, `!!document.querySelector('[data-id="${PUBLISHED}"]')`));
          assert.ok((await world.browser.evaluate(adapters, `document.querySelector('[data-id="${PUBLISHED}"]').textContent`)).includes(label));
          await until(async () => world.browser.evaluate(details, "document.getElementById('be-details').hidden === false"));
          assert.ok((await text(details, 'be-who')).includes(label));
        } finally {
          await world.browser.closeTab(adapters);
          await world.browser.closeTab(details);
        }

        // An update asking for nothing new still waits for approval.
        await keepVersion(publisher, '0.2.0');
        await publish(publisher);
        await refresh(page);
        await until(async () => /Version 0\.2\.0 waits for your approval/.test(await entryText(page, PUBLISHED)), 'no update waiting');
        assert.deepEqual((await world.browser.send({ ilcontoTest: 'catalogue-kept', id: PUBLISHED })).value.version, '0.1.0', 'the approved version still runs');
        assert.match(await review(page, PUBLISHED), /It asks for nothing new\./);
        await world.browser.evaluate(page, 'IlContoCataloguePage.approve()');
        assert.equal((await world.browser.send({ ilcontoTest: 'catalogue-kept', id: PUBLISHED })).value.version, '0.2.0');

        // A new key, the old passphrase given: the old key signs the change, which is followed and said.
        const changed = await world.browser.evaluate(publisher, `(async () => {
          document.getElementById('be-pub-old-pass').value = ${JSON.stringify(PASS)};
          document.getElementById('be-pub-new-pass').value = ${JSON.stringify(PASS)};
          return IlContoPublishPage.newKey();
        })()`);
        assert.equal(changed, true, await text(publisher, 'be-pub-key-status'));
        const secondKey = await world.browser.evaluate(publisher, "document.getElementById('be-pub-public').value");
        await keepVersion(publisher, '0.3.0');
        const signed = await publish(publisher);
        assert.ok(signed.files['key-change.json'] && signed.files['key-change.json.minisig']);
        await refresh(page);
        await until(async () => /This repository changed its key/.test(await repoText(page)), 'the key change not said');
        assert.match(await repoText(page), new RegExp(`This repository changed its key: from ${keyId(firstKey)} to ${keyId(secondKey)}`));
        assert.match(await review(page, PUBLISHED), new RegExp(`This repository changed its key: from ${keyId(firstKey)} to ${keyId(secondKey)}, said by a statement its old key signed\\.`));
        await world.browser.evaluate(page, 'IlContoCataloguePage.approve()');
        assert.equal((await world.browser.send({ ilcontoTest: 'catalogue-kept', id: PUBLISHED })).value.version, '0.3.0');

        // A new key without the old passphrase: no statement, nothing from it used until added again.
        await world.browser.evaluate(publisher, `(async () => {
          document.getElementById('be-pub-old-pass').value = '';
          document.getElementById('be-pub-new-pass').value = ${JSON.stringify(PASS)};
          return IlContoPublishPage.newKey();
        })()`);
        const thirdKey = await world.browser.evaluate(publisher, "document.getElementById('be-pub-public').value");
        await keepVersion(publisher, '0.4.0');
        const unsigned = await publish(publisher);
        assert.equal(unsigned.files['key-change.json'], undefined);
        await refresh(page);
        await until(async () => /nothing from it is used/.test(await text(page, 'be-repo-status')), 'not refused');
        await until(async () => (await entryText(page, PUBLISHED)) === '', 'still offered');
        // Added again with the new key: a new repository, its adapter waiting for approval again.
        await world.browser.evaluate(page, `(async () => {
          document.querySelector('#be-repos li [aria-label^="Add "]').click();
          document.getElementById('be-repo-key').value = ${JSON.stringify(thirdKey)};
          return IlContoCataloguePage.addRepository();
        })()`);
        await until(async () => /Alice's adapters: 1 entry/.test(await text(page, 'be-repo-status')), await text(page, 'be-repo-status'));
        assert.doesNotMatch(await repoText(page), /nothing from it is used/);
        const again = await review(page, PUBLISHED);
        assert.match(again, /It replaces the one from Alice's adapters\./);
        assert.ok(again.includes(`key ${keyId(thirdKey)}`));
      } finally {
        await world.browser.closeTab(page);
        await world.browser.closeTab(publisher);
      }
    });

    test("someone's repository never takes a bundled adapter's id: shown, never added", async () => {
      const keys = minisignKeys();
      for (const [url, body] of repositoryFiles(BOB, keys, [adapterPack('example-bank')]).files) world.sites.state.pages.set(url, { status: 200, type: 'application/json', body });
      const page = await world.browser.page('runner/catalogue.html');
      try {
        await until(async () => world.browser.evaluate(page, "document.getElementById('be-repos').children.length > 0"));
        await world.browser.evaluate(page, `(async () => {
          document.getElementById('be-repo-name').value = "Bob's adapters";
          document.getElementById('be-repo-url').value = ${JSON.stringify(BOB)};
          document.getElementById('be-repo-key').value = ${JSON.stringify(keys.publicKey)};
          return IlContoCataloguePage.addRepository();
        })()`);
        await until(async () => /Not offered: the extension has an adapter of that id/.test(await world.browser.evaluate(page, `[...document.querySelectorAll('#be-entries [data-id="example.example-bank"]')].map((e) => e.textContent).join('')`)), 'the clash not shown');
        assert.equal(await world.browser.evaluate(page, `[...document.querySelectorAll('#be-entries [data-id="example.example-bank"] button')].some((b) => /^Add/.test(b.textContent))`), false, 'no Add');
        const refused = await world.browser.evaluate(page, `${ext}.runtime.sendMessage({ action: 'catalogue-review', repository: document.querySelector('#be-entries [data-id="example.example-bank"]').dataset.repository, id: 'example.example-bank' })`);
        assert.equal(refused.ok, false);
        assert.match(refused.error.message, /example\.example-bank is an adapter the extension ships/);
      } finally {
        await world.browser.closeTab(page);
      }
    });
  });
}
