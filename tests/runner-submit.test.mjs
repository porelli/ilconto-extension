// "Submit to Il Conto" (runner/submit.js, ADR-1183 decisions 1 to 3): the
// built-in target closed until the repository is public; a published code
// adapter as a bundled adapter's folder and catalogue entry, which the
// release's catalogue builder (scripts/build-catalogue.mjs) accepts as it
// is; the scans before anything leaves; saving the submission; and, open,
// the fork, branch and pull request through the GitHub token, against a
// stand-in of GitHub's API on 127.0.0.1 (no real GitHub). Synthetic only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getDomain } from 'tldts';

import { inBrowser, load, plain, ROOT } from './helpers/runner.mjs';
import { codeDraft, recipeDraft } from './helpers/drafts.mjs';
import { nodeKeys } from './helpers/keys.mjs';
import { serveGitHub, TOKEN } from './helpers/github.mjs';
import * as cat from '../scripts/build-catalogue.mjs';

const Submit = load('runner/submit.js');
const githubModule = load('runner/github.js');
const publishing = load('runner/publishing.js');
const packs = load('runner/packs.js');
const community = load('runner/community.js');
const guard = load('runner/guard.js');
const Draft = load('runner/draft.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const PASS = 'correct horse battery';
const ID = 'local.example-bank-code';
const UPSTREAM = 'ilconto/ilconto-extension';
const KEY = 'RWQYB/bl1MOyoVSYNTHETICKEYSYNTHETICKEYSYNTHETICKEY1234';
const OPEN = { open: true, forge: 'github', repository: `https://github.com/${UPSTREAM}`, catalogue: { address: 'https://catalogue.example/', key: KEY }, send_to: 'mailto:submissions@ilconto.example' };
/** The extension's repository as the stand-in holds it: the catalogue's entries, no adapter yet. */
const ENTRIES = `${JSON.stringify({ '//': 'Synthetic entries.', adapters: { 'ilconto.zz-other': { description: { en: 'Other.' }, changes: [{ version: '1.0.0', summary: { en: 'First.' } }] } } }, null, 2)}\n`;
/** The browsers' manifests as the stand-in repository holds them: the hosts their bundled adapters reach. */
const MANIFESTS = {
  'manifests/chrome.json': `${JSON.stringify({ manifest_version: 3, host_permissions: ['https://other.example/*'] }, null, 2)}\n`,
  'manifests/firefox.json': `${JSON.stringify({ manifest_version: 2, permissions: ['tabs', 'https://other.example/*'] }, null, 2)}\n`,
};
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const registrable = (h) => getDomain(h, { allowPrivateDomains: true });
const temps = [];
after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** A profile: its storage, the person's AI-built adapters, publishing set up and the code adapter published; Submit over `config` and `api` (GitHub's). */
async function world({ config = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalogue/submit.json'), 'utf8')), api = 'http://127.0.0.1:9', bundled = {}, publish = true, github = false, codeFiles = {} } = {}) {
  const store = {};
  const ext = { storage: { local: { get: async (key) => ({ [key]: structuredClone(store[key]) }), set: async (values) => Object.assign(store, structuredClone(values)) } } };
  const kept = community.createCommunity({ api: ext, runtime, guard, guardEnv: { registrable }, now: () => 'now', diff: Draft.diffLines });
  const checked = (answer) => Draft.checkDraft(answer, { domain: 'bank.example', hosts: [], requests: [], storageKeys: [], description: '', bundled: [], installed: [], repair: null }, { runtime, recipes: runtime.recipes, registrable }).draft;
  await kept.keepBuilt(checked(recipeDraft()), {}, ['bank.example', '*.bank.example'], null, ['Morgan Livepage']);
  const code = checked(codeDraft({ files: codeFiles, reasons: [] }));
  await kept.keepBuilt(code, {}, ['bank.example'], null, ['Morgan Livepage']);
  const keys = nodeKeys();
  const gh = githubModule.createGitHub({ fetch: (u, i) => fetch(u, i), api, sleep: async () => {} });
  const pub = publishing.createPublishing({
    api: ext, keys, packs, shape: runtime.recipes, draft: Draft, runtime, runtimeApi: async () => '0.1.0', github: gh, githubApi: githubModule,
    sha256: async (bytes) => sha256(bytes), now: () => '2026-12-01T10:00:00.000Z', seconds: () => 1795700000,
  });
  await pub.setup({ prefix: 'alice', name: "Alice's adapters", passphrase: PASS });
  if (github) await pub.signInGitHub({ token: TOKEN, repo: 'alice/adapters', passphrase: PASS });
  else await pub.setAddress('https://alice.example/adapters/');
  if (publish) await pub.prepare({ ids: [ID], passphrase: PASS });
  const submit = Submit.createSubmit({ api: ext, config: async () => structuredClone(config), publishing: pub, runtime, keys, github: gh, bundled: async () => bundled, now: () => '2026-12-01T11:00:00.000Z' });
  return { store, pub, submit, keys };
}

/** `files` (text by path) written into a new root with the pinned runtime and schemas, as the extension's repository holds them. */
function repositoryWith(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-submit-test-'));
  temps.push(root);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  fs.symlinkSync(path.join(ROOT, 'vendor'), path.join(root, 'vendor'));
  fs.mkdirSync(path.join(root, path.dirname(cat.SCHEMAS)), { recursive: true });
  fs.symlinkSync(path.join(ROOT, cat.SCHEMAS), path.join(root, cat.SCHEMAS));
  return root;
}

/** The catalogue the release would build of `root`: its packs by id. */
function built(root) {
  const out = path.join(root, 'out');
  return cat.build({ root, out, key: cat.readSecretKey(cat.newKey().key), maintainers: ['ilconto'], seconds: 1795700000 }).packs;
}

test('the target is configuration: built in open (the repository is public), open only with the repository, nothing else read as an address', () => {
  const closed = { open: false, forge: 'github', repository: null, url: null, catalogue: { address: null, key: null }, sendTo: null };
  assert.deepEqual(plain(Submit.configOf(JSON.parse(fs.readFileSync(path.join(ROOT, Submit.CONFIG), 'utf8')))), {
    open: true, forge: 'github', repository: 'porelli/ilconto-extension', url: 'https://github.com/porelli/ilconto-extension',
    catalogue: { address: 'https://porelli.github.io/ilconto-extension/', key: 'RWSbjDAwCVXB9DGb5pVpILai+WQCp4OGlq/HNK2qumRNC4fM2vtGplqV' },
    sendTo: 'https://github.com/porelli/ilconto-extension/issues/new',
  });
  for (const broken of [null, 'open', 7]) assert.deepEqual(plain(Submit.configOf(broken)), closed);
  assert.deepEqual(plain(Submit.configOf(OPEN)), { open: true, forge: 'github', repository: UPSTREAM, url: `https://github.com/${UPSTREAM}`, catalogue: { address: 'https://catalogue.example/', key: KEY }, sendTo: 'mailto:submissions@ilconto.example' });
  // Open without a repository, on another forge, or set to anything but true: closed.
  assert.equal(Submit.configOf({ ...OPEN, repository: null }).open, false);
  assert.equal(Submit.configOf({ ...OPEN, repository: 'https://gitlab.example/ilconto/x' }).open, false);
  assert.equal(Submit.configOf({ ...OPEN, forge: 'gitlab' }).open, false);
  assert.equal(Submit.configOf({ ...OPEN, open: 'yes' }).open, false);
  // Addresses over http, a user in one, a key that isn't one, or no catalogue: not set.
  assert.deepEqual(plain(Submit.configOf({ ...OPEN, catalogue: { address: 'http://catalogue.example/', key: 'not a key' }, send_to: 'https://u:p@ilconto.example/' })), { ...plain(Submit.configOf(OPEN)), catalogue: { address: null, key: null }, sendTo: null });
  assert.deepEqual(plain(Submit.configOf({ ...OPEN, catalogue: null, send_to: 'not an address' })).catalogue, { address: null, key: null });
  assert.equal(Submit.configOf({ ...OPEN, send_to: 'https://ilconto.example/submit' }).sendTo, 'https://ilconto.example/submit');
});

test('names: the published id after its prefix, as a folder name; the person\'s own checked', () => {
  assert.equal(Submit.nameOf('alice.example-bank-code'), 'example-bank-code');
  assert.equal(Submit.nameOf('alice.Bank.Example_x'), 'bank-example-x');
  assert.equal(Submit.nameOf('---'), '---'.replace(/./g, '') || 'adapter');
  assert.equal(Submit.nameOf('alice.example-bank', '  my-bank '), 'my-bank');
  for (const bad of ['My Bank', '-bank', 'bank.example', 'a'.repeat(64)]) assert.throws(() => Submit.nameOf('alice.x', bad), (e) => e.code === 'name_invalid' && /can't be a name in the catalogue/.test(e.message), bad);
  // The catalogue's entries keep their order; an id they hold is taken.
  assert.deepEqual(Object.keys(JSON.parse(Submit.withEntry(ENTRIES, 'ilconto.aa', { x: 1 })).adapters), ['ilconto.aa', 'ilconto.zz-other']);
  assert.throws(() => Submit.withEntry(ENTRIES, 'ilconto.zz-other', {}), (e) => e.code === 'id_taken' && /already has ilconto\.zz-other/.test(e.message));
  assert.throws(() => Submit.withEntry('{"adapters":null}', 'ilconto.aa', {}), (e) => e.code === 'answer_invalid');
  // A manifest grants a host once, after what it grants; one without its list isn't the extension's.
  assert.equal(Submit.withHosts('{"host_permissions":["https://a.example/*"]}', 'host_permissions', ['a.example', 'b.example']), '{\n  "host_permissions": [\n    "https://a.example/*",\n    "https://b.example/*"\n  ]\n}\n');
  assert.throws(() => Submit.withHosts('{}', 'host_permissions', ['a.example']), (e) => e.code === 'answer_invalid');
});

test('closed: the state says so; the submission saved is a bundled adapter\'s folder the release\'s catalogue builder accepts', async () => {
  const w = await world({ config: { open: false, forge: 'github', repository: null, catalogue: { address: null, key: null }, send_to: null } });
  const state = plain(await w.submit.state());
  assert.equal(state.config.open, false);
  assert.deepEqual(state.adapters.map((a) => [a.id, a.as, a.why, a.submitted]), [
    [ID, 'example-bank-code', null, null],
    ['local.example-bank-ai', 'example-bank-ai', 'error_submit_recipe', null],
  ]);
  // Closed: no pull request, whatever is said.
  await assert.rejects(w.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: PASS }), (e) => e.code === 'submit_closed' && /open when the extension's repository is public/.test(e.message));
  const saved = await w.submit.save({ id: ID, said: { description: 'Reads the Example Bank\'s accounts.', change: 'First version.', changeFr: 'Première version.' } });
  assert.deepEqual([saved.name, saved.id, saved.version, saved.sendTo], ['example-bank-code', 'ilconto.example-bank-code', '0.1.0', null]);
  const folder = Object.keys(saved.files).filter((f) => f.startsWith('adapters/')).sort();
  assert.deepEqual(folder, ['adapter.js', 'adapter.json', 'expected.json', 'harness.json', 'pages/accounts.html', 'pages/activity.html', 'pages/not-found.html', 'pages/site.json'].map((f) => `adapters/example-bank-code/${f}`));
  const manifest = JSON.parse(saved.files['adapters/example-bank-code/adapter.json']);
  assert.deepEqual([manifest.id, manifest.license, manifest.maintainer.name], ['ilconto.example-bank-code', 'AGPL-3.0-or-later', "Alice's adapters"]);
  assert.match(saved.files['adapters/example-bank-code/adapter.js'], /^\/\/ SPDX-License-Identifier: AGPL-3\.0-or-later\ndefineAdapter/);
  const entry = JSON.parse(saved.files['catalogue/adapters-entry.json']);
  assert.deepEqual(entry, { 'ilconto.example-bank-code': { description: { en: "Reads the Example Bank's accounts." }, changes: [{ version: '0.1.0', summary: { en: 'First version.', fr: 'Première version.' } }] } });
  // The description for the maintainers: what it reads, its domains, what needs trust, where it was published.
  const md = saved.files['SUBMISSION.md'];
  for (const line of ['## Example Bank (AI code) (`ilconto.example-bank-code` 0.1.0)', '- **What it reads:** accounts', '- **Its institutions:** Example Bank (`bank.example`)', '  - `bank.example`',
    '- **What it sends (writes):** nothing', '- **What needs trust, and why:** nothing', '- **Why code, not a recipe:** format_gap', '- **Works for me:** no feedback address']) assert.ok(md.includes(line), line);
  assert.match(md, /- \*\*Published at:\*\* https:\/\/alice\.example\/adapters\/, as `alice\.example-bank-code`, key [0-9A-F]{16}/);
  // As the repository would hold it: the release's catalogue builds it, unchanged.
  const root = repositoryWith({ ...Object.fromEntries(folder.map((f) => [f, saved.files[f]])), 'catalogue/adapters.json': `${JSON.stringify({ adapters: entry }, null, 2)}\n` });
  const pack = built(root)['ilconto.example-bank-code'];
  assert.equal(pack.code, saved.files['adapters/example-bank-code/adapter.js']);
  assert.deepEqual(Object.keys(pack.fixtures).sort(), ['expected.json', 'harness.json', 'pages/accounts.html', 'pages/activity.html', 'pages/not-found.html', 'pages/site.json']);
  // Kept as saved, for the page and for when it is accepted.
  assert.deepEqual(plain(w.store[Submit.KEY][ID]), { id: 'ilconto.example-bank-code', name: 'example-bank-code', version: '0.1.0', at: '2026-12-01T11:00:00.000Z', pull: null, saved: true });
  assert.equal(plain(await w.submit.state()).adapters[0].submitted.saved, true);
  // Without anything said: the summary and a first change of its own.
  const plainSaved = await w.submit.save({ id: ID });
  assert.deepEqual(JSON.parse(plainSaved.files['catalogue/adapters-entry.json'])['ilconto.example-bank-code'].changes[0].summary, { en: "First version, submitted from Alice's adapters's repository." });
});

test('the description says what needs trust and why, what it sends, its third parties and what it repairs', () => {
  const manifest = {
    name: 'Example Store', version: '1.2.0', outputs: ['receipts'], institutions: [{ name: 'Example Store', domain: 'store.example' }],
    hosts: ['www.store.example', { host: 'api.store.example', purpose: 'Its orders' }],
    third_parties: [{ domain: 'cdn.example', purpose: "The site's bot check" }],
    writes: [{ method: 'POST', url: 'https://api.store.example/graphql', graphql: true }, { method: 'POST', url: 'https://api.store.example/search' }],
    capabilities: { page_script: {}, capture_header: { headers: ['authorization'] }, read_cookie: { names: ['csrftoken'] }, read_storage: { keys: ['k'] }, download: {} },
  };
  const md = Submit.describe({
    manifest, name: 'example-store',
    record: { summary: '', reasons: [{ capability: 'page_script', reason: 'its orders are drawn by the page only' }, null], code_reason: 'page_only', repairs: { id: 'ilconto.example-store', version: '1.1.0' } },
    kept: { address: null, keyId: 'A1B2C3D4E5F60718', feedback: 'https://github.com/alice/adapters/issues' },
    published: 'alice.example-store',
  });
  for (const line of ['Example Store', '  - `www.store.example`', '  - `api.store.example`: Its orders', '  - `cdn.example`: The site\'s bot check',
    '  - POST `https://api.store.example/graphql` (GraphQL queries)', '  - POST `https://api.store.example/search`',
    '  - `page_script`: its orders are drawn by the page only', '  - `capture_header`: (no reason given)', '  - `read_cookie`: (no reason given)', '- **Other capabilities:** `read_storage`, `download`',
    '- **Published at:** (no address said), as `alice.example-store`, key A1B2C3D4E5F60718',
    '- **Works for me:** https://github.com/alice/adapters/issues (counted by the maintainer: the extension counts nothing)', '- **It repairs:** `ilconto.example-store` 1.1.0']) assert.ok(md.includes(line), line);
  const bare = Submit.describe({ manifest: { name: 'X', version: '1.0.0' }, name: 'x', record: {}, kept: { keyId: 'K' }, published: 'a.x' });
  assert.ok(bare.includes('- **What it reads:** \n') && bare.includes('- **Why code, not a recipe:** not said'));
});

test('what can\'t be submitted is refused, saying why; the scans stop a submission with a value of the live page', async () => {
  const unpublished = await world({ publish: false });
  await assert.rejects(unpublished.submit.save({ id: ID }), (e) => e.code === 'not_submittable' && /isn't published yet/.test(e.message));
  await assert.rejects(unpublished.submit.save({ id: 'local.example-bank-ai' }), (e) => e.code === 'not_submittable' && /is data only/.test(e.message));
  await assert.rejects(unpublished.submit.save({ id: 'local.gone' }), (e) => e.code === 'adapter_unknown');
  // An adapter from a repository isn't the person's.
  unpublished.store['ilconto.adapters']['catalogue.x'] = { ...unpublished.store['ilconto.adapters'][ID], origin: 'catalogue' };
  await assert.rejects(unpublished.submit.save({ id: 'catalogue.x' }), (e) => e.code === 'not_submittable' && /isn't yours/.test(e.message));
  assert.equal(plain(await unpublished.submit.state()).adapters.some((a) => a.id === 'catalogue.x'), false);
  // A name the bundled adapters already have.
  const clash = await world({ bundled: { 'ilconto.example-bank-code': {} } });
  await assert.rejects(clash.submit.save({ id: ID }), (e) => e.code === 'id_taken');
  assert.equal((await clash.submit.save({ id: ID, said: { name: 'example-bank-2' } })).id, 'ilconto.example-bank-2');
  // A manifest the runtime refuses under the new id.
  const broken = await world();
  broken.store['ilconto.adapters'][ID].json = JSON.stringify({ ...JSON.parse(broken.store['ilconto.adapters'][ID].json), outputs: ['nothing'] });
  await assert.rejects(broken.submit.save({ id: ID }), (e) => e.code === 'manifest_invalid');
  // The live page's value in a page of its synthetic site, after it was published: found, nothing saved.
  const leaky = await world();
  const site = leaky.store['ilconto.adapters'][ID].site;
  site['pages/accounts.html'] = site['pages/accounts.html'].replace('Plain Synthetic', 'Morgan Livepage');
  const found = await leaky.submit.save({ id: ID });
  assert.deepEqual(found.findings.map((f) => [f.file, f.rule]), [['pages/accounts.html', 'seen']]);
  assert.equal(leaky.store[Submit.KEY], undefined, 'nothing kept');
  // No publishing set up at all.
  const none = await world();
  delete none.store['ilconto.publishing'];
  assert.deepEqual(plain(await none.submit.state()).adapters, []);
  await assert.rejects(none.submit.save({ id: ID }), (e) => e.code === 'publishing_unset');
  await assert.rejects(none.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: PASS }), (e) => e.code === 'publishing_unset');
});

test('open, with GitHub: a fork of the repository, one commit signed off, a pull request whose files the catalogue builder accepts', async () => {
  const served = await serveGitHub({ repo: 'alice/adapters', login: 'alice', id: 7001, others: { [UPSTREAM]: { push: false, files: { 'catalogue/adapters.json': ENTRIES, 'README.md': '# Synthetic\n', ...MANIFESTS } } } });
  try {
    const w = await world({ config: OPEN, api: served.api, github: true });
    // What it needs first: the person's word on the licence, then the passphrase that opens the token.
    await assert.rejects(w.submit.pullRequest({ id: ID, said: {}, passphrase: PASS }), (e) => e.code === 'not_certified');
    await assert.rejects(w.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: 'wrong passphrase' }), (e) => e.code === 'passphrase_wrong');
    const got = await w.submit.pullRequest({ id: ID, said: { certify: true, description: 'Reads the accounts.' }, passphrase: PASS });
    assert.deepEqual([got.pull, got.branch, got.repository], [{ url: `https://github.com/${UPSTREAM}/pull/1`, number: 1 }, 'submit/example-bank-code-0.1.0', 'alice/ilconto-extension']);
    const [pull] = served.github.pulls;
    assert.deepEqual([pull.repo, pull.from, pull.base, pull.title], [UPSTREAM, 'alice/ilconto-extension', 'main', 'Submit Example Bank (AI code) (ilconto.example-bank-code 0.1.0)']);
    assert.match(pull.body, /^## Example Bank \(AI code\)/);
    assert.match(pull.message, /^feat\(adapters\): Add Example Bank \(AI code\) \(ilconto\.example-bank-code 0\.1\.0\)\n/);
    assert.match(pull.message, /\n\nSigned-off-by: Alice's adapters <7001\+alice@users\.noreply\.github\.com>\n$/);
    // The fork answered only once GitHub had made it; nothing was written to the repository itself.
    assert.ok(served.github.state.calls.filter((c) => c.method === 'GET' && c.path === '/repos/alice/ilconto-extension').length >= 2);
    assert.equal(served.github.repos.get(UPSTREAM).refs.size, 1);
    // Its files: the repository's, the folder, and the entry added in order; the catalogue builder accepts them.
    assert.deepEqual(Object.keys(pull.files).sort().filter((f) => !f.startsWith('adapters/')), ['README.md', 'catalogue/adapters.json', 'manifests/chrome.json', 'manifests/firefox.json']);
    // The builds granted its host, after what they grant.
    assert.deepEqual(JSON.parse(pull.files['manifests/chrome.json']).host_permissions, ['https://other.example/*', 'https://bank.example/*']);
    assert.deepEqual(JSON.parse(pull.files['manifests/firefox.json']).permissions, ['tabs', 'https://other.example/*', 'https://bank.example/*']);
    assert.deepEqual(Object.keys(JSON.parse(pull.files['catalogue/adapters.json']).adapters), ['ilconto.example-bank-code', 'ilconto.zz-other']);
    const root = repositoryWith(Object.fromEntries(Object.entries(pull.files).filter(([f]) => f.startsWith('adapters/') || f === 'catalogue/adapters.json')));
    // The other entry has no folder in this synthetic repository: only that is said.
    assert.throws(() => built(root), (e) => e instanceof cat.CatalogueBuildError && e.problems.join() === 'catalogue/adapters.json: ilconto.zz-other is no bundled adapter\'s');
    fs.writeFileSync(path.join(root, 'catalogue/adapters.json'), `${JSON.stringify({ adapters: { 'ilconto.example-bank-code': JSON.parse(pull.files['catalogue/adapters.json']).adapters['ilconto.example-bank-code'] } }, null, 2)}\n`);
    assert.equal(built(root)['ilconto.example-bank-code'].version, '0.1.0');
    const folder = (files) => Object.fromEntries(Object.entries(files).filter(([f]) => f.startsWith('adapters/')));
    assert.deepEqual(folder(pull.files), folder(got.files));
    assert.deepEqual(plain(w.store[Submit.KEY][ID].pull), got.pull);
    // Saved too, the same folder; the pull request it had stays said.
    assert.deepEqual(folder((await w.submit.save({ id: ID, said: { description: 'Reads the accounts.' } })).files), folder(got.files));
    assert.deepEqual(plain(w.store[Submit.KEY][ID]), { id: 'ilconto.example-bank-code', name: 'example-bank-code', version: '0.1.0', at: '2026-12-01T11:00:00.000Z', pull: got.pull, saved: true });
    // Submitted again: the branch name taken, the next one; the same fork.
    const again = await w.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: PASS });
    assert.deepEqual([again.branch, again.pull.number], ['submit/example-bank-code-0.1.0-2', 2]);
    // The token never left for anywhere but the stand-in, and was never kept in the clear.
    assert.ok(served.github.state.calls.every((c) => c.auth === `Bearer ${TOKEN}`));
    assert.ok(!JSON.stringify(w.store).includes(TOKEN));
  } finally {
    await served.close();
  }
});

test('a maintainer\'s token pushes the branch to the repository itself; a repository the token can\'t reach, or that has the adapter, is said', async () => {
  const served = await serveGitHub({ repo: 'alice/adapters', others: { [UPSTREAM]: { push: true, branch: 'trunk', files: { 'catalogue/adapters.json': ENTRIES, ...MANIFESTS } }, 'ilconto/no-manifests': { push: true, files: { 'catalogue/adapters.json': ENTRIES } } } });
  try {
    const w = await world({ config: OPEN, api: served.api, github: true });
    const got = await w.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: PASS });
    assert.equal(got.repository, UPSTREAM);
    assert.deepEqual([served.github.pulls[0].from, served.github.pulls[0].base], [UPSTREAM, 'trunk']);
    assert.equal(served.github.state.calls.some((c) => c.path.endsWith('/forks')), false, 'no fork');
    // Now the repository has it: taken.
    served.github.repos.get(UPSTREAM).refs.set('trunk', served.github.repos.get(UPSTREAM).refs.get(got.branch));
    await assert.rejects(w.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: PASS }), (e) => e.code === 'id_taken');
    // A repository without the catalogue's entries isn't the extension's.
    const elsewhere = await world({ config: { ...OPEN, repository: 'https://github.com/alice/adapters' }, api: served.api, github: true });
    await assert.rejects(elsewhere.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: PASS }), (e) => e.code === 'answer_invalid');
    // Nor one without the browsers' manifests.
    const bare = await world({ config: { ...OPEN, repository: 'https://github.com/ilconto/no-manifests' }, api: served.api, github: true });
    await assert.rejects(bare.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: PASS }), (e) => e.code === 'answer_invalid');
    // A repository the token can't see.
    const away = await world({ config: { ...OPEN, repository: 'https://github.com/ilconto/private' }, api: served.api, github: true });
    await assert.rejects(away.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: PASS }), (e) => e.code === 'denied' && /can't reach ilconto\/private: sign in to GitHub again/.test(e.message));
    // A token GitHub no longer takes: said as GitHub's refusal.
    const revoked = await world({ config: OPEN, api: served.api, github: true });
    revoked.store['ilconto.publishing'].github.token = await revoked.keys.seal(PASS, 'github_pat_SYNTHETIC_revoked_00000000');
    await assert.rejects(revoked.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: PASS }), (e) => e.code === 'token_refused');
    // Not signed in to GitHub.
    const out = await world({ config: OPEN, api: served.api });
    await assert.rejects(out.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: PASS }), (e) => e.code === 'not_signed_in');
    // A scan's finding: nothing asked of GitHub.
    const calls = served.github.state.calls.length;
    const leaky = await world({ config: OPEN, api: served.api, github: true });
    const site = leaky.store['ilconto.adapters'][ID].site;
    site['pages/activity.html'] = site['pages/activity.html'].replace('Made Up Grocer', 'Morgan Livepage');
    const before = served.github.state.calls.length;
    assert.equal((await leaky.submit.pullRequest({ id: ID, said: { certify: true }, passphrase: PASS })).findings.length, 1);
    assert.equal(served.github.state.calls.length, before);
    assert.ok(before > calls);
  } finally {
    await served.close();
  }
});

test("GitHub's answers a submission reads, held to their shapes; a fork that never comes and branches all taken give up", async () => {
  const answers = [];
  const gh = githubModule.createGitHub({
    api: 'https://stand-in.invalid',
    sleep: async () => {},
    fetch: async () => {
      const [status, body] = answers.shift();
      return { status, ok: status < 300, text: async () => JSON.stringify(body) };
    },
  });
  const one = (status, body) => answers.push([status, body]);
  one(200, { default_branch: '' });
  await assert.rejects(gh.about(TOKEN, 'a/b'), (e) => e.code === 'answer_invalid');
  one(200, { default_branch: 'main' });
  assert.deepEqual(plain(await gh.about(TOKEN, 'a/b')), { branch: 'main', push: false, private: false });
  one(200, { login: 'alice' });
  await assert.rejects(gh.user(TOKEN), (e) => e.code === 'answer_invalid');
  one(404, {});
  assert.equal(await gh.text(TOKEN, 'a/b', 'main', 'x/y z.json'), null);
  one(403, {});
  await assert.rejects(gh.text(TOKEN, 'a/b', 'main', 'x.json'), (e) => e.code === 'denied' && e.status === 403);
  one(200, { encoding: 'none', content: '' });
  await assert.rejects(gh.text(TOKEN, 'a/b', 'main', 'x.json'), (e) => e.code === 'answer_invalid');
  one(200, { encoding: 'base64', content: Buffer.from('Grüße\n').toString('base64') });
  assert.equal(await gh.text(TOKEN, 'a/b', 'main', 'x.json'), 'Grüße\n');
  one(202, {});
  await assert.rejects(gh.fork(TOKEN, 'a/b'), (e) => e.code === 'answer_invalid');
  one(202, { full_name: 'alice/b' });
  for (let i = 0; i < githubModule.FORK_TRIES; i += 1) one(404, {});
  await assert.rejects(gh.fork(TOKEN, 'a/b'), (e) => e.status === 404);
  one(202, { full_name: 'alice/b' });
  one(401, {});
  await assert.rejects(gh.fork(TOKEN, 'a/b'), (e) => e.code === 'token_refused');
  one(200, { object: {} });
  await assert.rejects(gh.head(TOKEN, 'a/b', 'main'), (e) => e.code === 'answer_invalid');
  one(201, { number: 'one' });
  await assert.rejects(gh.pull(TOKEN, 'a/b', { title: 't', body: 'b', head: 'h', base: 'main' }), (e) => e.code === 'answer_invalid');
  // A branch: every name taken, then GitHub refusing it otherwise.
  one(200, { tree: { sha: 't0' } });
  one(201, { sha: 'b1' });
  one(201, { sha: 't1' });
  one(201, { sha: 'c1' });
  for (let i = 0; i < githubModule.BRANCH_TRIES; i += 1) one(422, {});
  await assert.rejects(gh.branch(TOKEN, 'a/b', 'c0', { 'f.json': '{}' }, 'm', 'submit/x'), (e) => e.code === 'unprocessable');
  one(200, { tree: { sha: 't0' } });
  one(201, { sha: 't1' });
  one(201, { sha: 'c1' });
  one(403, {});
  await assert.rejects(gh.branch(TOKEN, 'a/b', 'c0', {}, 'm', 'submit/x'), (e) => e.code === 'denied');
  assert.equal(answers.length, 0);
});

test('in a page: the module stands alone, as the publishing page loads it', () => {
  const ctx = inBrowser(['runner/submit.js']);
  assert.equal(typeof ctx.IlContoSubmit.createSubmit, 'function');
  assert.equal(ctx.IlContoSubmit.CONFIG, 'catalogue/submit.json');
});
