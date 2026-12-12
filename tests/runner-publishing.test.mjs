// Publishing the person's own adapters (runner/publishing.js, ADR-1182
// decisions 1, 2, 4 and 5): set up once under a prefix, a name and a
// passphrase; the key exported, imported and changed (signed by the old
// key, or not); the packs as the catalogue's, held to Il Conto's pinned
// schemas and read back by the extension's own catalogue as someone's
// repository; and the scans that stop a publish: a canary, a value of the
// live page, a token without SYNTHETIC. Throwaway keys, synthetic only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { blake2b } from '@noble/hashes/blake2.js';
import { getDomain } from 'tldts';

import { inBrowser, load, plain } from './helpers/runner.mjs';
import { codeDraft, recipeDraft } from './helpers/drafts.mjs';
import { nodeKeys } from './helpers/keys.mjs';
import * as cat from '../scripts/build-catalogue.mjs';
import { runtimeApi } from '../scripts/build-adapters.mjs';

const publishing = load('runner/publishing.js');
const packs = load('runner/packs.js');
const community = load('runner/community.js');
const catalogue = load('runner/catalogue.js');
const guard = load('runner/guard.js');
const minisign = load('runner/minisign.js');
const Draft = load('runner/draft.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const PASS = 'correct horse battery';
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const registrable = (h) => getDomain(h, { allowPrivateDomains: true });
/** What the build saw on the person's live page and read in its check run: made up here, as a person's would be. */
/** The pinned adapter runtime API's version, which a code adapter's pack names. */
const RUNTIME_API = runtimeApi();
const SEEN = ['Morgan Livepage', 'CANARY-SYNTH-4417', 'Example Bank'];

/** A browser profile: its storage, the person's adapters (built with the AI), the publishing over Il Conto's pinned scans. */
function world({ store = {}, clock = 1795700000 } = {}) {
  const api = { storage: { local: { get: async (key) => ({ [key]: structuredClone(store[key]) }), set: async (values) => Object.assign(store, structuredClone(values)) } } };
  const kept = community.createCommunity({ api, runtime, guard, guardEnv: { registrable }, now: () => '2026-12-01T00:00:00Z', diff: Draft.diffLines });
  let seconds = clock;
  const pub = publishing.createPublishing({
    api,
    keys: nodeKeys(),
    packs,
    shape: runtime.recipes,
    draft: Draft,
    runtime,
    runtimeApi: async () => RUNTIME_API,
    sha256: async (bytes) => sha256(bytes),
    now: () => '2026-12-01T10:00:00.000Z',
    seconds: () => (seconds += 1),
  });
  return { api, store, kept, pub };
}

/** A draft checked as a build checks it (runner/draft.js). */
const checked = (answer) => Draft.checkDraft(answer, { domain: 'bank.example', hosts: [], requests: [], storageKeys: [], description: '', bundled: [], installed: [], repair: null }, { runtime, recipes: runtime.recipes, registrable }).draft;

/** The person's two AI-built adapters: a recipe and a code adapter, each with its synthetic site. */
async function built(w, { recipeFiles = {}, codeFiles = {} } = {}) {
  await w.kept.keepBuilt(checked(recipeDraft({ files: recipeFiles })), {}, ['bank.example', '*.bank.example'], null, SEEN);
  await w.kept.keepBuilt(checked(codeDraft({ files: codeFiles })), {}, ['bank.example'], null, SEEN);
}

const ready = async (w) => {
  await built(w);
  await w.pub.setup({ prefix: 'alice', name: "Alice's adapters", passphrase: PASS });
};

test('set up once: a prefix of letters and digits (not ours), a name, a passphrase of 8 characters; the key never shown', async () => {
  const w = world();
  assert.deepEqual(plain(await w.pub.state()), { set: false });
  for (const [prefix, why] of [['ilconto', /isn't a prefix you may take/], ['local', /isn't a prefix/], ['copy', /isn't a prefix/], ['Alice', /isn't a prefix/], ['a', /isn't a prefix/], ['al.ice', /isn't a prefix/]]) {
    await assert.rejects(w.pub.setup({ prefix, name: 'A', passphrase: PASS }), (e) => e.code === 'prefix_invalid' && why.test(e.message), prefix);
  }
  await assert.rejects(w.pub.setup({ prefix: 'alice', name: ' ', passphrase: PASS }), (e) => e.code === 'name_invalid');
  await assert.rejects(w.pub.setup({ prefix: 'alice', name: 'A', passphrase: 'short' }), (e) => e.code === 'passphrase_short');
  const state = plain(await w.pub.setup({ prefix: ' alice ', name: " Alice's adapters ", passphrase: PASS }));
  assert.deepEqual([state.set, state.prefix, state.name, state.keyChange, state.previous, state.address], [true, 'alice', "Alice's adapters", null, [], null]);
  assert.equal(minisign.readPublicKey(state.pub).keyId, state.keyId);
  assert.equal(JSON.stringify(state).includes('secret key'), false, 'the page never gets the key');
  assert.ok(!JSON.stringify(w.store).includes(PASS), 'the passphrase is never kept');
  await assert.rejects(w.pub.setup({ prefix: 'bob', name: 'B', passphrase: PASS }), (e) => e.code === 'publishing_set');
  // Nothing set up: nothing to export, change or publish.
  const empty = world();
  for (const call of [() => empty.pub.exportKey(), () => empty.pub.newKey({ passphrase: PASS }), () => empty.pub.setAddress('https://a.example/'), () => empty.pub.prepare({ ids: ['x'], passphrase: PASS })]) {
    await assert.rejects(call(), (e) => e.code === 'publishing_unset');
  }
});

test("a key exported and imported in another profile signs an index the catalogue's reader verifies; a wrong passphrase is refused", async () => {
  const w = world();
  await ready(w);
  const files = await w.pub.exportKey();
  assert.deepEqual(Object.keys(files), ['alice.key', 'alice.pub']);
  // The release's builder (Node, minisign's own format) opens the exported key with the passphrase.
  assert.equal(cat.readSecretKey(files['alice.key'], PASS).keyId, (await w.pub.state()).keyId);
  const other = world();
  await built(other);
  await assert.rejects(other.pub.importKey({ key: files['alice.key'], pub: files['alice.pub'], passphrase: 'wrong passphrase', prefix: 'alice', name: 'A' }), (e) => e.code === 'passphrase_wrong' && /doesn't open your key/.test(e.message));
  await assert.rejects(other.pub.importKey({ key: 'not a key', pub: files['alice.pub'], passphrase: PASS, prefix: 'alice', name: 'A' }), (e) => e.code === 'key_invalid' && /isn't a key the extension made/.test(e.message));
  const stranger = (await nodeKeys().make('another passphrase')).pub;
  await assert.rejects(other.pub.importKey({ key: files['alice.key'], pub: stranger, passphrase: PASS, prefix: 'alice', name: 'A' }), (e) => e.code === 'key_invalid' && /isn't this key's public half/.test(e.message));
  const imported = plain(await other.pub.importKey({ key: files['alice.key'], pub: files['alice.pub'], passphrase: PASS, prefix: 'alice', name: "Alice's adapters" }));
  assert.equal(imported.keyId, (await w.pub.state()).keyId);
  // Imported again where it is set up: the prefix and name stay.
  assert.equal(plain(await other.pub.importKey({ key: files['alice.key'], pub: files['alice.pub'], passphrase: PASS })).prefix, 'alice');
  await assert.rejects(other.pub.prepare({ ids: ['local.example-bank-ai'], passphrase: 'wrong passphrase' }), (e) => e.code === 'passphrase_wrong');
  const got = await other.pub.prepare({ ids: ['local.example-bank-ai'], passphrase: PASS });
  const verifier = { subtle: globalThis.crypto.subtle, blake2b: (bytes) => blake2b(bytes) };
  assert.match(await minisign.verify(minisign.readPublicKey(files['alice.pub']), new TextEncoder().encode(got.files['index.json']), got.files['index.json.minisig'], verifier), /^timestamp:\d+\tfile:index\.json\thashed$/);
});

test("published: the catalogue's packs under the person's prefix, unreviewed, each with its synthetic site, held to Il Conto's schemas", async () => {
  const w = world();
  await ready(w);
  const list = plain(await w.pub.publishable());
  assert.deepEqual(list.map((a) => [a.id, a.kind, a.as, a.why]).sort(), [
    ['local.example-bank-ai', 'recipe', 'bank.example', null],
    ['local.example-bank-code', 'code', 'alice.example-bank-code', null],
  ]);
  await assert.rejects(w.pub.prepare({ ids: [], passphrase: PASS }), (e) => e.code === 'nothing_chosen');
  await assert.rejects(w.pub.prepare({ ids: ['local.nobody'], passphrase: PASS }), (e) => e.code === 'adapter_unknown');
  const got = await w.pub.prepare({ ids: ['local.example-bank-ai', 'local.example-bank-code'], passphrase: PASS, details: { 'local.example-bank-code': { changes: 'Reads the accounts page.' } } });
  assert.deepEqual(Object.keys(got.files).sort(), ['adapters/alice.example-bank-code.json', 'index.json', 'index.json.minisig', 'site-recipes/bank.example.json']);
  const check = cat.validators();
  const index = JSON.parse(got.files['index.json']);
  assert.ok(check.index(index), JSON.stringify(check.index.errors));
  assert.deepEqual(index.packs.map((p) => [p.type, p.id, p.path]), [['adapters', 'alice.example-bank-code', 'adapters/alice.example-bank-code.json'], ['site-recipes', 'bank.example', 'site-recipes/bank.example.json']]);
  for (const p of index.packs) assert.equal(p.sha256, sha256(Buffer.from(got.files[p.path])));
  const code = JSON.parse(got.files['adapters/alice.example-bank-code.json']);
  assert.ok(check.adapters(code), JSON.stringify(check.adapters.errors));
  assert.deepEqual(catalogue.adapterPackProblems(code), []);
  const manifest = JSON.parse(code.manifest);
  assert.deepEqual([code.id, manifest.id, manifest.maintainer.name, code.maintainers, code.review], ['alice.example-bank-code', 'alice.example-bank-code', "Alice's adapters", ['alice'], { state: 'unreviewed' }]);
  // adapter.json's text as the installed copy holds it, the package hash of the two, the pinned runtime API (Il Conto's ADR-1357).
  assert.equal(code.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
  assert.equal(code.package_sha256, sha256(Buffer.from(packs.packageList(sha256(Buffer.from(code.code)), sha256(Buffer.from(code.manifest))))));
  assert.equal(code.runtime, RUNTIME_API);
  assert.deepEqual(code.changes, [{ version: '0.1.0', summary: { en: 'Reads the accounts page.' } }]);
  assert.deepEqual(Object.keys(code.fixtures).sort(), ['expected.json', 'harness.json', 'pages/accounts.html', 'pages/activity.html', 'pages/not-found.html', 'pages/site.json']);
  const recipe = JSON.parse(got.files['site-recipes/bank.example.json']);
  const recipes = new (await import('ajv/dist/2020.js')).default({ allErrors: true, strict: false }).compile(JSON.parse(await (await import('node:fs/promises')).readFile(new URL('./fixtures/ilconto/crates/datapacks/schema/site-recipes.schema.json', import.meta.url), 'utf8')));
  assert.ok(recipes(recipe), JSON.stringify(recipes.errors));
  assert.deepEqual([recipe.id, recipe.bank, recipe.country, recipe.account_kinds, recipe.maintainers], ['bank.example', 'Example Bank (AI)', 'CA', ['chequing'], ['alice']]);
  assert.deepEqual(catalogue.recipePackProblems(recipe), []);
  assert.ok(recipe.fixtures['pages/site.json']);

  // Read back by the extension's own catalogue, as someone's repository.
  const base = 'https://alice.example/adapters/';
  const reader = world();
  const env = {
    api: reader.api, runtime, recipes: runtime.recipes, minisign, crypto: { subtle: globalThis.crypto.subtle, blake2b: (b) => blake2b(b) },
    sha256: async (b) => sha256(b), now: () => '2026-12-01T11:00:00.000Z', nonce: () => 'repo-1', setTimeout, clearTimeout, guard, guardEnv: { registrable },
    fetch: async (url) => {
      const path = url.slice(base.length);
      if (!url.startsWith(base) || !Object.prototype.hasOwnProperty.call(got.files, path)) return { ok: false, status: 404, headers: { get: () => null } };
      const body = Buffer.from(got.files[path]);
      return { ok: true, status: 200, headers: { get: (h) => (h === 'content-length' ? String(body.length) : null) }, body: new Response(body).body };
    },
  };
  env.community = reader.kept;
  const readerCatalogue = catalogue.createCatalogue(env);
  const repo = await readerCatalogue.addRepository("Alice's adapters", base, (await w.pub.state()).pub);
  assert.deepEqual(plain(await readerCatalogue.refresh(repo.id)), { entries: 2, problems: [], updated: [] });
  const entries = plain(await readerCatalogue.entries());
  assert.deepEqual(entries.map((e) => [e.id, e.repository.official]), [['alice.example-bank-code', false], ['recipe.bank.example', false]]);
  const review = plain(await readerCatalogue.review(repo.id, 'alice.example-bank-code', {}));
  await readerCatalogue.install(repo.id, 'alice.example-bank-code', { ...review.approve, hosts: [...review.hosts, ...review.grants] }, {});
  assert.equal((await reader.kept.get('alice.example-bank-code')).review, 'unreviewed');
  assert.equal((await reader.kept.get('alice.example-bank-code')).json, code.manifest, 'installed as the pack\'s bytes');

  // Published again: the same version keeps its changes; a new one adds its own; an older one is refused.
  const again = JSON.parse((await w.pub.prepare({ ids: ['local.example-bank-code'], passphrase: PASS })).files['adapters/alice.example-bank-code.json']);
  assert.deepEqual(again.changes, code.changes);
  const record = w.store['ilconto.adapters']['local.example-bank-code'];
  w.store['ilconto.adapters']['local.example-bank-code'] = { ...record, manifest: { ...record.manifest, version: '0.2.0' }, json: JSON.stringify({ ...JSON.parse(record.json), version: '0.2.0' }) };
  const newer = JSON.parse((await w.pub.prepare({ ids: ['local.example-bank-code'], passphrase: PASS })).files['adapters/alice.example-bank-code.json']);
  assert.deepEqual(newer.changes.map((c) => [c.version, c.summary.en]), [['0.2.0', 'Version 0.2.0.'], ['0.1.0', 'Reads the accounts page.']]);
  w.store['ilconto.adapters']['local.example-bank-code'] = { ...record, manifest: { ...record.manifest, version: '0.0.9' }, json: JSON.stringify({ ...JSON.parse(record.json), version: '0.0.9' }) };
  await assert.rejects(w.pub.prepare({ ids: ['local.example-bank-code'], passphrase: PASS }), (e) => e.code === 'version_older' && /older than the 0\.2\.0 you published/.test(e.message));
  assert.deepEqual(Object.keys(plain(await w.pub.state()).published).sort(), ['alice.example-bank-code', 'bank.example']);
});

test('the scans stop a publish: a canary, a value seen on the live page, a token not marked SYNTHETIC; nothing is written', async () => {
  const w = world();
  const page = (text) => `<!doctype html><title>Example Bank</title><p>${text}</p>\n`;
  await built(w, {
    recipeFiles: { 'pages/not-found.html': page('Account of CANARY-SYNTH-4417') },
    codeFiles: {
      'pages/not-found.html': page('Signed in as Morgan Livepage'),
      'pages/site.json': JSON.stringify({ not_found: 'not-found.html', page_token: { name: 'eb_session', value: 'abc123realtoken' }, routes: [{ method: 'GET', url: 'https://bank.example/accounts', file: 'accounts.html' }] }),
    },
  });
  await w.pub.setup({ prefix: 'alice', name: "Alice's adapters", passphrase: PASS });
  const before = structuredClone(w.store['ilconto.publishing']);
  const got = plain(await w.pub.prepare({ ids: ['local.example-bank-ai', 'local.example-bank-code'], passphrase: PASS }));
  assert.equal(got.files, undefined, 'no file');
  const said = got.findings.map((f) => [f.id, f.file, f.rule]);
  assert.ok(said.some(([id, file, rule]) => id === 'local.example-bank-ai' && file === 'pages/not-found.html' && rule !== 'token_not_synthetic'), JSON.stringify(said));
  assert.ok(said.some(([id, file, rule]) => id === 'local.example-bank-code' && file === 'pages/not-found.html' && rule !== 'token_not_synthetic'), JSON.stringify(said));
  assert.ok(said.some(([id, file, rule]) => id === 'local.example-bank-code' && file === 'pages/site.json' && rule === 'token_not_synthetic'), JSON.stringify(said));
  assert.ok(got.findings.every((f) => typeof f.text === 'string'), 'each finding opens its file');
  assert.deepEqual(w.store['ilconto.publishing'], before, 'nothing kept as published');
  // The site's own name ("Example Bank" on bank.example) is the institution's, not the person's: never a finding.
  assert.ok(!said.some(([, file]) => file === 'pages/accounts.html'), JSON.stringify(said));
});

test('tokens: every secret a synthetic site holds is marked SYNTHETIC', () => {
  const t = (files) => publishing.tokenProblems(files).map((p) => p.file);
  assert.deepEqual(t({ 'pages/site.json': JSON.stringify({ page_token: { name: 'k', value: 'SYNTHETIC-TOKEN-1' } }) }), []);
  assert.deepEqual(t({ 'pages/site.json': JSON.stringify({ page_token: { name: 'k', value: 'real' } }) }), ['pages/site.json']);
  assert.deepEqual(t({ 'harness.json': JSON.stringify({ page: { sent_headers: [{ name: 'authorization', value: 'Bearer SYNTHETIC-1' }] } }) }), []);
  assert.deepEqual(t({ 'harness.json': JSON.stringify({ page: { sent_headers: [{ name: 'x-auth', value: 'real' }] } }) }), ['harness.json']);
  assert.deepEqual(t({ 'pages/a.json': JSON.stringify({ data: [{ access_token: 'realvalue' }] }) }), ['pages/a.json']);
  assert.deepEqual(t({ 'pages/a.json': JSON.stringify({ data: [{ access_token: '' }], name: 'not a secret' }) }), []);
  assert.deepEqual(t({ 'pages/a.html': '<script>fetch("/x", {headers: {Authorization: "Bearer abcdefghij123"}})</script>' }), ['pages/a.html']);
  assert.deepEqual(t({ 'pages/a.html': 'Bearer SYNTHETIC-abcdefgh' }), []);
  assert.deepEqual(t({ 'pages/a.html': 'token eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.sig' }), ['pages/a.html']);
});

test("an adapter that isn't the person's, or has no synthetic site, can't be published, and says why", async () => {
  const w = world();
  await ready(w);
  w.store['ilconto.adapters']['example.from-catalogue'] = { ...w.store['ilconto.adapters']['local.example-bank-code'], origin: 'catalogue' };
  w.store['ilconto.adapters']['local.by-hand'] = { ...w.store['ilconto.adapters']['local.example-bank-code'], site: undefined, origin: undefined };
  const why = Object.fromEntries(plain(await w.pub.publishable()).map((a) => [a.id, a.why]));
  assert.deepEqual([why['example.from-catalogue'], why['local.by-hand'], why['local.example-bank-code']], ['publish_not_yours', 'publish_no_site', null]);
  await assert.rejects(w.pub.prepare({ ids: ['example.from-catalogue'], passphrase: PASS }), (e) => e.code === 'not_publishable' && /isn't yours to publish/.test(e.message));
  await assert.rejects(w.pub.prepare({ ids: ['local.by-hand'], passphrase: PASS }), (e) => e.code === 'not_publishable' && /no synthetic site/.test(e.message));
  // Two of the person's adapters can't be published under one id.
  w.store['ilconto.adapters']['other.example-bank-code'] = w.store['ilconto.adapters']['local.example-bank-code'];
  await assert.rejects(w.pub.prepare({ ids: ['local.example-bank-code', 'other.example-bank-code'], passphrase: PASS }), (e) => e.code === 'id_twice');
  // A recipe whose manifest names no country asks for one.
  const r = w.store['ilconto.adapters']['local.example-bank-ai'];
  w.store['ilconto.adapters']['local.example-bank-ai'] = { ...r, manifest: { ...r.manifest, countries: [] }, entry: { ...r.entry, bank: { ...r.entry.bank, country: undefined } } };
  await assert.rejects(w.pub.prepare({ ids: ['local.example-bank-ai'], passphrase: PASS }), (e) => e.code === 'country_missing');
  assert.equal(JSON.parse((await w.pub.prepare({ ids: ['local.example-bank-ai'], passphrase: PASS, details: { 'local.example-bank-ai': { country: 'au' } } })).files['site-recipes/bank.example.json']).country, 'AU');
  // A manifest the runtime refuses under the person's prefix is said before anything is packed.
  const c = w.store['ilconto.adapters']['local.example-bank-code'];
  w.store['ilconto.adapters']['local.example-bank-code'] = { ...c, json: JSON.stringify({ ...JSON.parse(c.json), hosts: [] }) };
  await assert.rejects(w.pub.prepare({ ids: ['local.example-bank-code'], passphrase: PASS }), (e) => e.code === 'manifest_invalid');
});

test("a repair is published under the person's id, naming the original and its repository", async () => {
  const w = world();
  await w.pub.setup({ prefix: 'alice', name: "Alice's adapters", passphrase: PASS });
  // The original came from someone's repository; the repair is local.<site>.
  w.store['ilconto.adapters'] = { 'bob.example-bank': { manifest: { id: 'bob.example-bank', name: 'Example Bank', version: '1.2.0' }, origin: 'catalogue', catalogue: { url: 'https://bob.example/adapters/' } } };
  await w.kept.keepBuilt(checked(codeDraft({ manifest: { ...JSON.parse(codeDraft().files[0].text), id: 'local.example-bank' } })), {}, ['bank.example'], { id: 'bob.example-bank', origin: 'catalogue', version: '1.2.0' }, []);
  const listed = plain(await w.pub.publishable()).find((a) => a.id === 'local.example-bank');
  assert.deepEqual([listed.as, listed.repairs], ['alice.example-bank', { id: 'bob.example-bank', version: '1.2.0' }]);
  const pack = JSON.parse((await w.pub.prepare({ ids: ['local.example-bank'], passphrase: PASS })).files['adapters/alice.example-bank.json']);
  assert.deepEqual(pack.repairs, { id: 'bob.example-bank', version: '1.2.0', repository: 'https://bob.example/adapters/' });
  assert.ok(cat.validators().adapters(pack));
  // A bundled adapter's repair names no repository.
  w.store['ilconto.adapters']['local.example-bank'].repairs = { id: 'ilconto.example-bank', version: '1.0.0', origin: 'bundled' };
  assert.deepEqual(JSON.parse((await w.pub.prepare({ ids: ['local.example-bank'], passphrase: PASS })).files['adapters/alice.example-bank.json']).repairs, { id: 'ilconto.example-bank', version: '1.0.0' });
  assert.equal(publishing.publishedId('alice.mine', 'alice'), 'alice.mine');
  assert.equal(publishing.publishedId('plain', 'alice'), 'alice.plain');
});

test('a new key: with the old passphrase its statement is signed and published beside every index; without it, said unsigned', async () => {
  const w = world();
  await ready(w);
  const first = plain(await w.pub.state());
  await assert.rejects(w.pub.newKey({ passphrase: 'new passphrase', oldPassphrase: 'wrong passphrase' }), (e) => e.code === 'passphrase_wrong');
  await assert.rejects(w.pub.newKey({ passphrase: 'short', oldPassphrase: PASS }), (e) => e.code === 'passphrase_short');
  const second = plain(await w.pub.newKey({ passphrase: 'new passphrase', oldPassphrase: PASS }));
  assert.notEqual(second.keyId, first.keyId);
  assert.deepEqual(second.keyChange, { from: first.keyId, to: second.keyId, at: '2026-12-01T10:00:00.000Z' });
  assert.deepEqual(second.previous, [{ keyId: first.keyId, pub: first.pub, signed: true }]);
  await assert.rejects(w.pub.prepare({ ids: ['local.example-bank-code'], passphrase: PASS }), (e) => e.code === 'passphrase_wrong', 'the old passphrase opens the old key only');
  const got = await w.pub.prepare({ ids: ['local.example-bank-code'], passphrase: 'new passphrase' });
  const statement = JSON.parse(got.files['key-change.json']);
  assert.deepEqual([statement.schema_version, statement.old, statement.new], [1, first.pub.trim().split('\n').pop(), second.pub.trim().split('\n').pop()]);
  const verifier = { subtle: globalThis.crypto.subtle, blake2b: (bytes) => blake2b(bytes) };
  assert.match(await minisign.verify(minisign.readPublicKey(first.pub), new TextEncoder().encode(got.files['key-change.json']), got.files['key-change.json.minisig'], verifier), /file:key-change\.json/);
  // Forgotten: a new key, no statement.
  const third = plain(await w.pub.newKey({ passphrase: 'third passphrase' }));
  assert.deepEqual([third.keyChange, third.previous.at(-1).signed], [null, false]);
  assert.equal((await w.pub.prepare({ ids: ['local.example-bank-code'], passphrase: 'third passphrase' })).files['key-change.json'], undefined);
});

test('the address others add: https only; a local folder or http is never a source', async () => {
  for (const [text, why] of [['not a url', /isn't an address/], ['file:///home/me/adapters/', /a local folder is only where the files are prepared/], ['http://alice.example/', /must be https/], ['https://u:p@alice.example/', /must be https/], ['https://alice.example/?x=1', /must be https/]]) {
    assert.throws(() => publishing.addressOf(text), (e) => e.code === 'address_invalid' && why.test(e.message), text);
  }
  assert.equal(publishing.addressOf(' https://alice.example/adapters '), 'https://alice.example/adapters/');
  const w = world();
  await ready(w);
  assert.equal(plain(await w.pub.setAddress('https://alice.example/adapters')).address, 'https://alice.example/adapters/');
  const pack = JSON.parse((await w.pub.prepare({ ids: ['local.example-bank-code'], passphrase: PASS })).files['adapters/alice.example-bank-code.json']);
  assert.equal(pack.source_repository, 'https://alice.example/adapters/');
});

test('in the browser the files set IlContoPublishing and IlContoPacks', () => {
  const ctx = inBrowser(['runner/packs.js', 'runner/publishing.js']);
  assert.equal(typeof ctx.IlContoPublishing.createPublishing, 'function');
  assert.equal(typeof ctx.IlContoPacks.indexOf, 'function');
  assert.equal(ctx.IlContoPublishing.RESERVED.includes('ilconto'), true);
});

test("an adapter whose synthetic run saves files publishes: its expected.json's file digests are the run's own, not a page's values", async () => {
  const w = world();
  const expected = { result: { outcome: 'complete' }, outputs: {}, files: [{ id: 'file-1', name: '2026-10.pdf', media_type: 'application/pdf', size: 1874, sha256: 'f4430a9bb54ebdea3ac206a36f8f427b9e05bf987a6e024a93deae2cc449de6b' }] };
  await built(w, { codeFiles: { 'expected.json': JSON.stringify(expected) } });
  await w.pub.setup({ prefix: 'alice', name: "Alice's adapters", passphrase: PASS });
  const got = await w.pub.prepare({ ids: ['local.example-bank-code'], passphrase: PASS });
  assert.equal(got.findings, undefined, JSON.stringify(got.findings));
  assert.match(JSON.parse(got.files['adapters/alice.example-bank-code.json']).fixtures['expected.json'], /f4430a9bb54e/, 'published as it is');
  // Only the digests are left out of the scan (by Il Conto's check_fixture): a token-like value elsewhere in it is still found.
  const leaky = world();
  await built(leaky, { codeFiles: { 'expected.json': JSON.stringify({ ...expected, outputs: { accounts: [{ account_id: 'acct7f3k9q2m8x4w1z6b5n' }] } }) } });
  await leaky.pub.setup({ prefix: 'alice', name: 'A', passphrase: PASS });
  assert.deepEqual((await leaky.pub.prepare({ ids: ['local.example-bank-code'], passphrase: PASS })).findings.map((f) => [f.file, f.rule]), [['expected.json', 'unmarked']]);
  // The same digest in a page is refused: Il Conto's check_fixture leaves out only expected.json's.
  const inPage = world();
  await built(inPage, { codeFiles: { 'expected.json': JSON.stringify(expected), 'pages/statement.json': JSON.stringify({ etag: expected.files[0].sha256 }) } });
  await inPage.pub.setup({ prefix: 'alice', name: 'A', passphrase: PASS });
  assert.deepEqual((await inPage.pub.prepare({ ids: ['local.example-bank-code'], passphrase: PASS })).findings.map((f) => [f.file, f.rule]), [['pages/statement.json', 'unmarked']]);
});
