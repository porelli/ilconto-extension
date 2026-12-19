// The extension's signed catalogue (scripts/build-catalogue.mjs, ADR-1016):
// built from the bundled adapters, held to Il Conto's pinned schemas, read
// by the extension's own catalogue (runner/catalogue.js) with the digests
// the Details page shows (runner/adapter-details.js), refused when anything
// in it is changed; minisign keys as minisign and rsign write them. Keys
// are made here or are the rsign fixture's; synthetic files only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { blake2b } from '@noble/hashes/blake2.js';
import { getDomain } from 'tldts';

import * as cat from '../scripts/build-catalogue.mjs';
import * as adapters from '../scripts/build-adapters.mjs';
import { COMPLETE } from '../scripts/build-locales.mjs';
import { load, plain, ROOT } from './helpers/runner.mjs';
import { ALL } from './helpers/bundled.mjs';
import { minisignKeys } from './helpers/catalogue.mjs';

const catalogue = load('runner/catalogue.js');
const community = load('runner/community.js');
const guardModule = load('runner/guard.js');
const minisign = load('runner/minisign.js');
const details = load('runner/adapter-details.js');
const background = load('runner/background.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const temps = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-catalogue-test-'));
  temps.push(dir);
  return dir;
};
after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const RSIGN = path.join(ROOT, 'tests/fixtures/catalogue/rsign-key');
const SEMI = 1795700000;
const BASE = 'https://catalogue.example/ilconto-extension/';
const verifyCrypto = { subtle: globalThis.crypto.subtle, blake2b };

/** The extension's catalogue over fakes, serving the files of `dir` at BASE (`change` may alter one first). */
/** The extension's catalogue reading the files in `dir` (changed by `change`); `official` Il Conto's catalogue's keys, as the release's would be. */
function served(dir, change = () => {}, official = []) {
  const files = new Map();
  for (const f of fs.readdirSync(dir, { recursive: true })) {
    const full = path.join(dir, f);
    if (fs.statSync(full).isFile()) files.set(new URL(f.split(path.sep).join('/'), BASE).href, fs.readFileSync(full));
  }
  change(files);
  const store = {};
  const env = {
    api: { storage: { local: { get: async (key) => ({ [key]: structuredClone(store[key]) }), set: async (values) => Object.assign(store, structuredClone(values)) } } },
    official,
    runtime,
    recipes: runtime.recipes,
    minisign,
    crypto: verifyCrypto,
    sha256: async (bytes) => sha256(bytes),
    now: () => '2026-11-26T12:00:00.000Z',
    nonce: () => 'repo-1',
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (timer) => clearTimeout(timer),
    fetch: async (url) => {
      const body = files.get(url);
      if (body === undefined) return { ok: false, status: 404, headers: { get: () => null } };
      return { ok: true, status: 200, headers: { get: (h) => (h === 'content-length' ? String(body.length) : null) }, body: new Response(body).body };
    },
  };
  env.guard = guardModule;
  env.guardEnv = { registrable: (host) => getDomain(host, { allowPrivateDomains: true }) };
  env.community = community.createCommunity(env);
  return { env, files, cat: catalogue.createCatalogue(env) };
}

/** The real catalogue, built once with the rsign fixture key. */
let real;
function built() {
  if (real) return real;
  const out = path.join(temp(), 'catalogue');
  const key = cat.readSecretKey(fs.readFileSync(path.join(RSIGN, 'test.key'), 'utf8'));
  const made = cat.build({ out, key, maintainers: ['a-maintainer'], reviewers: ['a-reviewer', 'b-reviewer'], sourceRepository: 'https://forge.example/owner/ilconto-extension', seconds: SEMI });
  real = { out, key, ...made, publicKey: fs.readFileSync(path.join(RSIGN, 'test.pub'), 'utf8') };
  return real;
}

test('minisign keys: made unencrypted as minisign -G -W makes them, read back, and rsign\'s encrypted one', async () => {
  // Parameters as libsodium (and the minisign crate) pick them: minisign's defaults, rsign's, and the floor.
  assert.deepEqual(cat.scryptParams(33554432, 1073741824), { N: 2 ** 20, r: 8, p: 1 });
  assert.deepEqual(cat.scryptParams(1048576, 33554432), { N: 2 ** 15, r: 8, p: 1 });
  assert.deepEqual(cat.scryptParams(0, 2 ** 30), { N: 1024, r: 8, p: 1 });

  const made = cat.newKey();
  const key = cat.readSecretKey(made.key);
  assert.equal(made.pub.split('\n')[1], key.publicKey);
  // minisign 0.x (Ubuntu's 0.12, minisign -G -W) writes an unencrypted key's checksum as zeros: read, its
  // public half still held to its secret key; a zero checksum on an encrypted key stays refused.
  const made0 = Buffer.from(made.key.split('\n')[1], 'base64');
  const zeroed = Buffer.concat([made0.subarray(0, 126), Buffer.alloc(32)]);
  assert.equal(cat.readSecretKey(zeroed.toString('base64')).publicKey, key.publicKey);
  const halves = Buffer.from(zeroed);
  halves[125] ^= 1;
  assert.throws(() => cat.readSecretKey(halves.toString('base64')), /its public half isn't its secret key's/);
  const scrypted = Buffer.from(zeroed);
  scrypted.write('Sc', 2, 'latin1');
  assert.throws(() => cat.readSecretKey(scrypted.toString('base64')), /doesn't open/);
  assert.match(made.key, new RegExp(`^untrusted comment: minisign secret key ${key.keyId}\n`));
  const data = Buffer.from('{"schema_version":1,"packs":[]}\n');
  const signature = key.sign(data, 'index.json', SEMI);
  assert.match(signature, /^untrusted comment: signature from minisign secret key\n/);
  assert.equal(Buffer.from(signature.split('\n')[1], 'base64').subarray(0, 2).toString(), 'ED', 'prehashed, the only kind Il Conto takes');
  const pub = minisign.readPublicKey(made.pub);
  assert.equal(pub.keyId, key.keyId);
  assert.equal(await minisign.verify(pub, data, signature, verifyCrypto), `timestamp:${SEMI}\tfile:index.json\thashed`);
  await assert.rejects(minisign.verify(pub, Buffer.from('other'), signature, verifyCrypto), /doesn't match/);
  // The same seed and key id make the same key.
  const fixed = (n) => Buffer.alloc(n, 7);
  assert.equal(cat.newKey(fixed).key, cat.newKey(fixed).key);

  // rsign's key (`rsign generate -W`: scrypt over an empty password), and its own public key.
  const rsign = cat.readSecretKey(fs.readFileSync(path.join(RSIGN, 'test.key'), 'utf8'));
  assert.equal(rsign.publicKey, fs.readFileSync(path.join(RSIGN, 'test.pub'), 'utf8').split('\n')[1]);
  // A key with a password (here rsign's, its encrypted part changed: as a password other than the empty one reads it) doesn't open.
  const rsignBox = Buffer.from(fs.readFileSync(path.join(RSIGN, 'test.key'), 'utf8').split('\n')[1], 'base64');
  rsignBox[100] ^= 1;
  assert.throws(() => cat.readSecretKey(rsignBox.toString('base64')), /doesn't open: it has a password \(the catalogue's key has none: minisign -G -E -W\), or it is damaged/);

  // Not keys.
  for (const text of ['', 'x', made.pub, `${made.key}${made.key}`]) assert.throws(() => cat.readSecretKey(text), /isn't a minisign Ed25519 secret key \(minisign -G -E -W's \.key file\)/, text);
  const box = Buffer.from(made.key.split('\n')[1], 'base64');
  const other = Buffer.from(box);
  other.write('Xx', 2);
  assert.throws(() => cat.readSecretKey(other.toString('base64')), /encrypted in a way minisign doesn't write/);
  // A public half that isn't the secret key's, its checksum made to match.
  const wrong = Buffer.from(box);
  wrong[62 + 63] ^= 1;
  Buffer.from(blake2b(Buffer.concat([Buffer.from('Ed'), wrong.subarray(54, 62), wrong.subarray(62, 126)]), { dkLen: 32 })).copy(wrong, 126);
  assert.throws(() => cat.readSecretKey(wrong.toString('base64')), /public half isn't its secret key's/);
});

test('the catalogue holds every bundled adapter, as Il Conto\'s schemas and the extension\'s checks take it', async () => {
  const { out, index, packs } = built();
  const check = cat.validators();
  assert.ok(check.index(index), JSON.stringify(check.index.errors));
  assert.deepEqual(readJson(path.join(out, 'index.json')), index);
  assert.deepEqual(fs.readdirSync(out).sort(), ['adapters', 'index.json', 'index.json.minisig']);
  const ids = ALL.map((name) => readJson(path.join(ROOT, 'adapters', name, 'adapter.json')).id).sort();
  assert.deepEqual(index.packs.map((p) => p.id), ids);
  const entries = readJson(path.join(ROOT, cat.ENTRIES)).adapters;
  // The sites that refuse remote browsers carry a remote_browser note (Il Conto's ADR-1369,
  // checked 2026-12-15 from three addresses), in the index beside their pack and never in it.
  const NOTED = ['ilconto.australiansuper', 'ilconto.bitstamp', 'ilconto.bmo', 'ilconto.commbank', 'ilconto.morgan-stanley', 'ilconto.ubank'];
  assert.deepEqual(Object.keys(entries).filter((id) => 'remote_browser' in entries[id]).sort(), NOTED);
  assert.deepEqual(index.packs.filter((p) => 'remote_browser' in p).map((p) => p.id).sort(), NOTED);
  for (const item of index.packs.filter((p) => 'remote_browser' in p)) {
    assert.deepEqual(item.remote_browser, entries[item.id].remote_browser);
  }
  for (const item of index.packs) {
    const bytes = fs.readFileSync(path.join(out, item.path));
    assert.deepEqual([item.type, item.schema_version, item.path, item.size, item.sha256], ['adapters', 1, `adapters/${item.id}.json`, bytes.length, sha256(bytes)]);
    const pack = JSON.parse(bytes);
    assert.deepEqual(pack, packs[item.id]);
    assert.ok(check.adapters(pack), `${item.id}: ${JSON.stringify(check.adapters.errors)}`);
    assert.deepEqual(catalogue.adapterPackProblems(pack), []);
    const name = ALL.find((n) => readJson(path.join(ROOT, 'adapters', n, 'adapter.json')).id === item.id);
    const dir = path.join(ROOT, 'adapters', name);
    // The adapter as the release bundles it, its code's digest, and the repository's word on it.
    // adapter.json's very text, the package hash of the two files' bytes, the pinned runtime API (Il Conto's ADR-1357).
    assert.equal(pack.manifest, fs.readFileSync(path.join(dir, 'adapter.json'), 'utf8'));
    assert.equal(pack.code, fs.readFileSync(path.join(dir, 'adapter.js'), 'utf8'));
    assert.equal(pack.sha256, sha256(fs.readFileSync(path.join(dir, 'adapter.js'))));
    assert.equal(pack.package_sha256, sha256(`${sha256(fs.readFileSync(path.join(dir, 'adapter.js')))}  adapter.js\n${sha256(fs.readFileSync(path.join(dir, 'adapter.json')))}  adapter.json\n`));
    assert.equal(pack.runtime, readJson(path.join(ROOT, 'vendor/ilconto/PIN.json')).runtime);
    assert.equal(pack.version, JSON.parse(pack.manifest).version);
    assert.equal(pack.licence, 'AGPL-3.0-or-later');
    assert.deepEqual(pack.review, { state: 'reviewed', reviewers: ['a-reviewer', 'b-reviewer'] });
    assert.deepEqual(pack.maintainers, ['a-maintainer']);
    assert.equal(pack.source_repository, 'https://forge.example/owner/ilconto-extension');
    assert.deepEqual([pack.description, pack.changes], [entries[item.id].description, entries[item.id].changes]);
    // In each of the extension's languages, every text with words of its own (it, de, es and pt first drafts, 2026-12-05).
    for (const text of [pack.description, ...pack.changes.map((c) => c.summary)]) {
      assert.deepEqual(Object.keys(text).sort(), [...COMPLETE].sort(), 'in every language the extension speaks');
      for (const lang of COMPLETE) assert.match(text[lang], /\S/, `${item.id} ${lang}`);
    }
    assert.equal(pack.changes[0].version, pack.version, 'its newest change is its version\'s');
    assert.equal(pack.icon, undefined, 'no institution\'s mark is shipped');
    // Its fixtures: every other file of its folder, its synthetic pages and harness; not extension.json, the extension's own.
    const files = fs.readdirSync(dir, { recursive: true }).map((f) => f.split(path.sep).join('/'))
      .filter((f) => fs.statSync(path.join(dir, f)).isFile() && !['adapter.js', 'adapter.json', 'extension.json'].includes(f)).sort();
    assert.deepEqual(Object.keys(pack.fixtures), files);
    for (const f of files) assert.equal(pack.fixtures[f], fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.ok(files.includes('harness.json') && files.includes('expected.json'));
  }
  // Signed as minisign signs (prehashed), with the key's id and its trusted comment.
  const signature = fs.readFileSync(path.join(out, 'index.json.minisig'), 'utf8');
  const trusted = await minisign.verify(minisign.readPublicKey(built().publicKey), fs.readFileSync(path.join(out, 'index.json')), signature, verifyCrypto);
  assert.equal(trusted, `timestamp:${SEMI}\tfile:index.json\thashed`);
  // The same adapters, entries, key and time give the same files.
  const again = path.join(temp(), 'again');
  cat.build({ out: again, key: built().key, maintainers: ['a-maintainer'], reviewers: ['a-reviewer', 'b-reviewer'], sourceRepository: 'https://forge.example/owner/ilconto-extension', seconds: SEMI });
  for (const f of ['index.json', 'index.json.minisig', ...index.packs.map((p) => p.path)]) {
    assert.ok(fs.readFileSync(path.join(again, f)).equals(fs.readFileSync(path.join(out, f))), f);
  }
});

test("Il Conto's own synthetic pack meets the pinned schema and the extension's checks, so both read one format", () => {
  const pack = readJson(path.join(ROOT, 'tests/fixtures/ilconto/crates/datapacks/tests/fixtures/adapters/example.example-bank.json'));
  const check = cat.validators();
  assert.ok(check.adapters(pack), JSON.stringify(check.adapters.errors));
  assert.deepEqual(catalogue.adapterPackProblems(pack), []);
  assert.equal(pack.sha256, sha256(Buffer.from(pack.code)));
  // Its package hash is the one this extension's definition gives (runner/packs.js).
  assert.equal(pack.package_sha256, sha256(globalThis.IlContoPacks.packageList(pack.sha256, sha256(Buffer.from(pack.manifest)))));
  assert.ok(!check.adapters({ ...pack, reviewed: true }), 'a field Il Conto doesn\'t know is refused');
  for (const field of ['manifest', 'package_sha256', 'runtime']) {
    const without = { ...pack };
    delete without[field];
    assert.ok(!check.adapters(without), `${field} is required`);
  }
  assert.ok(!check.adapters({ ...pack, manifest: JSON.parse(pack.manifest) }), 'a manifest re-serialised as an object is refused');
});

test('the extension adds the catalogue, and each adapter has the digests its Details page shows', async () => {
  const { out, index, packs, publicKey } = built();
  const w = served(out);
  const repo = await w.cat.addRepository('Il Conto\'s extension', BASE, publicKey);
  assert.deepEqual(plain(await w.cat.refresh(repo.id)), { entries: index.packs.length, problems: [], updated: [] });
  const listed = plain(await w.cat.entries());
  assert.deepEqual(listed.map((e) => e.id).sort(), index.packs.map((p) => p.id));
  for (const e of listed) {
    assert.deepEqual(e.review, { state: 'reviewed', reviewers: ['a-reviewer', 'b-reviewer'] });
    assert.equal(e.source_repository, 'https://forge.example/owner/ilconto-extension');
  }

  // As bundled: the build's wrapped files, read back as the background reads them.
  const build = path.join(temp(), 'build');
  const registry = adapters.build(build, ROOT, '');
  const bundledEnv = {
    bundled: async () => registry.adapters,
    packagedText: async (file) => fs.readFileSync(path.join(build, file), 'utf8'),
    community: w.env.community,
    catalogue: { recipe: async () => undefined, worksFor: w.cat.worksFor },
  };
  for (const item of index.packs) {
    const shown = await background.details(bundledEnv, item.id);
    const sums = Object.fromEntries((await details.checksums(shown, globalThis.crypto.subtle)).map((s) => [s.id, s.sha256]));
    assert.equal(sums.code, packs[item.id].sha256, `${item.id}: the bundled adapter.js's digest is the pack's`);
    assert.equal(sums.json, sha256(fs.readFileSync(path.join(build, registry.adapters[item.id].json))));
  }

  // Added from the catalogue (in a build that doesn't bundle it): the code matches the signed entry.
  const id = 'ilconto.costco';
  const review = plain(await w.cat.review(repo.id, id, {}));
  assert.deepEqual(review.approve, { version: packs[id].version, sha256: index.packs.find((p) => p.id === id).sha256 });
  await w.cat.install(repo.id, id, { ...review.approve, hosts: [...review.hosts, ...review.grants] }, {});
  const kept = { ...bundledEnv, bundled: async () => ({}) };
  const shown = await background.details(kept, id);
  assert.equal(shown.origin, 'catalogue');
  const sums = await details.checksums(shown, globalThis.crypto.subtle);
  const byId = Object.fromEntries(sums.map((s) => [s.id, s]));
  assert.equal(byId.code.sha256, packs[id].sha256);
  assert.equal(byId.code.match, true);
  assert.equal(byId.code.note, "It matches the catalogue's signed entry.");
  assert.equal(byId.pack.sha256, review.approve.sha256);
  assert.equal(byId.pack.label, `Its pack, adapters/${id}.json`);
  // adapter.json as the pack carries it, the bundled file's bytes: its digest matches the signed entry's.
  assert.equal(byId.json.sha256, sha256(Buffer.from(packs[id].manifest)));
  assert.equal(byId.json.match, true);
});

test("one definition of the package hash: the catalogue's package_sha256 of an adapter is what the extension records of its runs (ADR-1353), bundled or added, and sha256sum's", async () => {
  const packList = globalThis.IlContoPacks.packageList;
  // Il Conto's C-1 vector (ADR-1357): adapter.js `a`, adapter.json `b`.
  assert.equal(sha256(packList(sha256('a'), sha256('b'))), 'f2a32aed48eb0626ba83184a7bba2fac241033faa9ab99dd728a4407c1bb578b');
  const { out, packs, publicKey } = built();
  const id = 'ilconto.costco';
  const pack = packs[id];
  const dir = path.join(ROOT, 'adapters', 'costco');
  assert.equal(readJson(path.join(dir, 'adapter.json')).id, id);
  // What `sha256sum adapter.js adapter.json | sha256sum` prints in its folder.
  const shell = execFileSync('sh', ['-c', 'sha256sum adapter.js adapter.json | sha256sum'], { cwd: dir, encoding: 'utf8' }).split(' ')[0];
  assert.equal(pack.package_sha256, shell);
  // As the store builds bundle it: the package the background records after a run.
  const build = path.join(temp(), 'build');
  const registry = adapters.build(build, ROOT, '');
  const w = served(out);
  const env = {
    sha256: async (bytes) => sha256(bytes),
    packs: globalThis.IlContoPacks,
    bundled: async () => registry.adapters,
    packagedText: async (file) => fs.readFileSync(path.join(build, file), 'utf8'),
    community: w.env.community,
    catalogue: { recipe: async () => undefined, worksFor: w.cat.worksFor },
  };
  assert.equal(await background.packageOf(env, id), pack.package_sha256, 'bundled');
  // Added from the catalogue in a build that doesn't bundle it: the same package.
  const repo = await w.cat.addRepository("Il Conto's extension", BASE, publicKey);
  await w.cat.refresh(repo.id);
  const review = plain(await w.cat.review(repo.id, id, {}));
  await w.cat.install(repo.id, id, { ...review.approve, hosts: [...review.hosts, ...review.grants] }, {});
  assert.equal(await background.packageOf({ ...env, bundled: async () => ({}) }, id), pack.package_sha256, 'added from the catalogue');
});

test('anything changed in the published files is refused: a pack, its code, the index, the signature', async () => {
  const { out, index, publicKey } = built();
  const packUrl = new URL('adapters/ilconto.costco.json', BASE).href;
  const indexUrl = new URL('index.json', BASE).href;
  const resign = (files, keys, edit) => {
    const listedIndex = JSON.parse(files.get(indexUrl));
    edit(listedIndex);
    const bytes = Buffer.from(JSON.stringify(listedIndex));
    files.set(indexUrl, bytes);
    files.set(new URL('index.json.minisig', BASE).href, Buffer.from(keys.sign(bytes, 'index.json', SEMI)));
  };
  const refreshed = async (change, key = publicKey) => {
    // The release's catalogue is Il Conto's own: its key never changes by a statement.
    const w = served(out, change, [publicKey]);
    const repo = await w.cat.addRepository('Il Conto\'s extension', BASE, key);
    return w.cat.refresh(repo.id);
  };
  // A pack changed after the index was signed: its size or digest isn't the index's.
  const tamper = (files) => {
    const pack = JSON.parse(files.get(packUrl));
    pack.code = pack.code.replace('defineAdapter', 'defineAdapter /* changed */');
    return Buffer.from(JSON.stringify(pack, null, 2));
  };
  let got = await refreshed((files) => files.set(packUrl, tamper(files)));
  assert.equal(got.entries, index.packs.length - 1);
  assert.deepEqual(got.problems, [`adapters/ilconto.costco is larger than ${index.packs.find((p) => p.id === 'ilconto.costco').size} bytes`]);
  // Of the same size: its SHA-256 isn't the index's.
  got = await refreshed((files) => {
    const bytes = Buffer.from(files.get(packUrl));
    bytes[bytes.indexOf('defineAdapter')] = 'D'.charCodeAt(0);
    files.set(packUrl, bytes);
  });
  assert.deepEqual(got.problems, ["adapters/ilconto.costco: its SHA-256 isn't the index's"]);
  // The index changed to match, without the repository's key: the signature fails, nothing is listed.
  await assert.rejects(refreshed((files) => {
    const bytes = tamper(files);
    files.set(packUrl, bytes);
    files.set(indexUrl, Buffer.from(String(files.get(indexUrl)).replace(index.packs.find((p) => p.id === 'ilconto.costco').sha256, sha256(bytes))));
  }), (e) => e.code === 'signature_invalid' && /doesn't match the file/.test(e.message));
  // Signed again by another key: not this repository's.
  const other = minisignKeys();
  await assert.rejects(refreshed((files) => resign(files, { sign: (b) => other.sign(b) }, () => {})), (e) => e.code === 'signature_invalid' && /signed with key/.test(e.message));
  // The code changed and the index re-signed by the repository's key, but the pack's own digest kept: refused.
  const key = built().key;
  got = await refreshed((files) => {
    const bytes = tamper(files);
    files.set(packUrl, bytes);
    resign(files, key, (i) => Object.assign(i.packs.find((p) => p.id === 'ilconto.costco'), { sha256: sha256(bytes), size: bytes.length }));
  });
  assert.deepEqual(got.problems, ["adapters/ilconto.costco: adapter.js's SHA-256 isn't the pack's"]);
  // The signature file itself changed.
  await assert.rejects(refreshed((files) => files.set(new URL('index.json.minisig', BASE).href, Buffer.from('untrusted comment: x\n'))), (e) => e.code === 'signature_invalid');
});

/** A repository of one synthetic adapter (Il Conto's Example Bank) to build, with `entries` and its folder changed by `change`. */
function synthetic({ entries, change = () => {} } = {}) {
  const root = temp();
  const example = path.join(ROOT, 'tests/fixtures/ilconto/adapters/examples/example-bank');
  fs.mkdirSync(path.join(root, 'adapters'));
  fs.cpSync(example, path.join(root, 'adapters', 'example-bank'), { recursive: true });
  fs.symlinkSync(path.join(ROOT, 'vendor'), path.join(root, 'vendor'));
  fs.mkdirSync(path.join(root, path.dirname(cat.SCHEMAS)), { recursive: true });
  fs.symlinkSync(path.join(ROOT, cat.SCHEMAS), path.join(root, cat.SCHEMAS));
  const id = readJson(path.join(example, 'adapter.json')).id;
  // Its icon (icon.svg, Il Conto's own drawing) ships as the maintainers' own.
  const entry = { description: { en: 'Synthetic.', fr: 'Synthétique.' }, icon_origin: 'own', changes: [{ version: '1.0.0', summary: { en: 'First.' } }] };
  write(root, cat.ENTRIES, JSON.stringify({ adapters: entries === undefined ? { [id]: entry } : entries(id, entry) }));
  change(root, path.join(root, 'adapters', 'example-bank'));
  return root;
}

const problemsOf = (options) => {
  try {
    cat.build({ key: cat.readSecretKey(cat.newKey().key), maintainers: ['m'], ...options });
  } catch (error) {
    assert.ok(error instanceof cat.CatalogueBuildError);
    assert.equal(error.message, error.problems.join('\n'));
    return error.problems;
  }
  return [];
};

test('a synthetic adapter: unreviewed without reviewers, no source repository, its icon as its own drawing', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>';
  const root = synthetic({ change: (r, dir) => write(dir, 'icon.svg', svg) });
  const out = path.join(temp(), 'empty');
  fs.mkdirSync(out);
  const { index, packs } = cat.build({ root, out, key: cat.readSecretKey(cat.newKey().key), maintainers: ['m'] });
  assert.deepEqual(index.packs.map((p) => p.id), ['example.example-bank']);
  const pack = packs['example.example-bank'];
  assert.deepEqual(pack.review, { state: 'unreviewed' });
  assert.equal('source_repository' in pack, false);
  assert.deepEqual(pack.icon, { media_type: 'image/svg+xml', data: Buffer.from(svg).toString('base64') });
  assert.deepEqual(Object.keys(pack.fixtures), ['expected.json', 'harness.json']);
  assert.deepEqual(catalogue.adapterPackProblems(pack), []);
  assert.deepEqual(cat.accounts(' a, b ,,c '), ['a', 'b', 'c']);
  assert.deepEqual(cat.accounts(undefined), []);
});

/** A remote_browser note as Il Conto's ADR-1369 has one: synthetic words. */
const NOTE = { reason: { en: 'The synthetic bank refuses remote browsers.', fr: 'La banque synthétique refuse les navigateurs distants.' }, checked: '2026-12-14' };

test("a remote_browser note (Il Conto's ADR-1369): in the signed index beside its pack, never in it; Il Conto's index schema and the extension's catalogue take it", async () => {
  const root = synthetic({ entries: (id, entry) => ({ [id]: { ...entry, remote_browser: NOTE } }) });
  const out = path.join(temp(), 'noted');
  const made = cat.newKey();
  const { index, packs } = cat.build({ root, out, key: cat.readSecretKey(made.key), maintainers: ['m'] });
  const [item] = index.packs;
  assert.deepEqual(Object.keys(item), ['type', 'id', 'version', 'schema_version', 'path', 'sha256', 'size', 'remote_browser']);
  assert.deepEqual(item.remote_browser, NOTE);
  assert.deepEqual(readJson(path.join(out, 'index.json')), index);
  assert.ok(cat.validators().index(index), JSON.stringify(cat.validators().index.errors));
  // The pack is the one it would be without the note: the note changes without a new version.
  const pack = readJson(path.join(out, item.path));
  assert.equal('remote_browser' in pack, false);
  assert.deepEqual(pack, packs['example.example-bank']);
  const plainOut = path.join(temp(), 'plain');
  const without = cat.build({ root: synthetic(), out: plainOut, key: cat.readSecretKey(made.key), maintainers: ['m'] });
  assert.ok(fs.readFileSync(path.join(plainOut, item.path)).equals(fs.readFileSync(path.join(out, item.path))));
  assert.equal('remote_browser' in without.index.packs[0], false);
  // The extension's catalogue lists it with the entry; an entry without one has none.
  const w = served(out);
  const repo = await w.cat.addRepository('A noted repository', BASE, made.pub);
  assert.deepEqual(plain(await w.cat.refresh(repo.id)).problems, []);
  const [entry] = plain(await w.cat.entries());
  assert.deepEqual(entry.remote_browser, NOTE);
  const bare = served(plainOut);
  const bareRepo = await bare.cat.addRepository('A plain repository', BASE, made.pub);
  await bare.cat.refresh(bareRepo.id);
  assert.equal('remote_browser' in plain(await bare.cat.entries())[0], false);
});

test("a remote_browser note Il Conto would refuse stops the build: no English, another language, an empty or long text, a day that isn't one", () => {
  const noted = (note) => problemsOf({ root: synthetic({ entries: (id, entry) => ({ [id]: { ...entry, remote_browser: note } }) }), out: path.join(temp(), 'out') });
  const at = `adapters/example-bank: ${cat.ENTRIES}'s remote_browser`;
  assert.deepEqual(noted({ reason: { fr: 'Refusé.' }, checked: '2026-12-14' }), [`${at}.reason: no English text`]);
  assert.deepEqual(noted({ reason: { en: 'Refused.', nl: 'Geweigerd.' }, checked: '2026-12-14' }), [`${at}.reason: "nl" is not one of en, fr, it, de, es, pt`]);
  assert.deepEqual(noted({ reason: { en: ' \n', de: 7 }, checked: '2026-12-14' }), [`${at}.reason: the en text is empty`, `${at}.reason: the de text is empty`]);
  // 400 characters are taken (counted as characters, not UTF-16 units), 401 aren't.
  assert.deepEqual(noted({ reason: { en: '€'.repeat(cat.NOTE_CHARS), it: '😀'.repeat(cat.NOTE_CHARS) }, checked: '2026-12-14' }), []);
  assert.deepEqual(noted({ reason: { en: 'x'.repeat(cat.NOTE_CHARS + 1) }, checked: '2026-12-14' }), [`${at}.reason: the en text is longer than 400 characters`]);
  for (const checked of ['2026-02-30', '2026-13-01', '14/12/2026', '2026-12-14T00:00:00Z', 20261214, undefined]) {
    assert.deepEqual(noted({ reason: { en: 'Refused.' }, checked }), [`${at}.checked: not a day (YYYY-MM-DD)`], String(checked));
  }
  assert.deepEqual(noted({ reason: 'Refused.', checked: '2026-12-14', since: '2026-12-01' }), [`${at}: "since" isn't one of reason and checked`, `${at}.reason: not its text by language`]);
  assert.deepEqual(noted('Refused.'), [`${at}: not a note ({"reason": {"en": ...}, "checked": "YYYY-MM-DD"})`]);
  assert.deepEqual(noted(null), [`${at}: not a note ({"reason": {"en": ...}, "checked": "YYYY-MM-DD"})`]);
  assert.deepEqual(cat.remoteBrowserProblems(NOTE), []);
  assert.deepEqual(cat.NOTE_LANGUAGES, COMPLETE, "Il Conto's complete languages, the extension's");
});

test('the build stops with every problem, writing nothing: options, entries, manifests, fixtures, icons, changes, sizes', () => {
  const out = () => path.join(temp(), 'out');
  // The options.
  const full = temp();
  write(full, 'x', '');
  assert.deepEqual(problemsOf({ root: synthetic(), out: full, maintainers: [], sourceRepository: 'http://forge.example/' }), [
    `${full}: not empty (the catalogue is built into a new folder)`,
    '--maintainers: name the forge accounts that maintain the adapters',
    '--source-repository: not an https URL',
  ]);
  // An adapter without its entry, an entry of no adapter, a second adapter of one id.
  let o = out();
  assert.deepEqual(problemsOf({ root: synthetic({ entries: () => ({ 'example.gone': {} }), change: (r, dir) => fs.cpSync(dir, path.join(r, 'adapters', 'zz-again'), { recursive: true }) }), out: o }), [
    `adapters/example-bank: ${cat.ENTRIES} has no entry for example.example-bank (its description and changes)`,
    'adapters/zz-again: a second adapter example.example-bank',
    `${cat.ENTRIES}: example.gone is no bundled adapter's`,
  ]);
  assert.equal(fs.existsSync(o), false, 'nothing written');
  // A manifest Il Conto's runtime refuses.
  const refused = problemsOf({ root: synthetic({ change: (r, dir) => write(dir, 'adapter.json', JSON.stringify({ ...readJson(path.join(dir, 'adapter.json')), outputs: ['nothing'] })) }), out: out() });
  assert.equal(refused.length, 1);
  assert.match(refused[0], /^adapters\/example-bank\/adapter\.json: /);
  // Fixtures that aren't text files, an icon not said to be its own drawing, changes out of order and a language Il Conto doesn't name.
  o = out();
  const problems = problemsOf({
    root: synthetic({
      entries: (id) => ({ [id]: { description: { en: 'x', english: 'x' }, changes: [{ version: '0.9.0', summary: { en: 'a' } }, { version: '1.0.0', summary: { en: 'b' } }] } }),
      change: (r, dir) => {
        write(dir, 'pages/statement.bin', Buffer.from([0xff, 0xfe, 0x00]));
        fs.symlinkSync('harness.json', path.join(dir, 'pages', 'linked.json'));
      },
    }),
    out: o,
  });
  assert.deepEqual(problems.slice(0, 4), [
    'adapters/example-bank: its icon icon.svg ships only as the maintainers\' own drawing, never the institution\'s mark: say so with "icon_origin": "own" in its entry',
    'adapters/example-bank/pages/linked.json: not a file (a fixture is a file of its folder)',
    "adapters/example-bank/pages/statement.bin: not UTF-8 text (a pack's fixtures are text)",
    "adapters/example-bank: its changes aren't newest first, one per version (0.9.0 before 1.0.0)",
  ]);
  assert.ok(problems.some((p) => /^adapters\/example-bank: Il Conto's adapters schema: \/description: must match pattern/.test(p)), problems.join('\n'));
  // An icon named but not there; changes that aren't a list.
  const gone = (r, dir) => fs.rmSync(path.join(dir, 'icon.svg'));
  assert.deepEqual(problemsOf({ root: synthetic({ entries: (id, entry) => ({ [id]: { ...entry, changes: 'none' } }), change: gone }), out: out() }).slice(0, 2), [
    "adapters/example-bank: its icon icon.svg isn't in its folder",
    'adapters/example-bank: changes: each version with its summary',
  ]);
  // An icon larger than Il Conto takes; a file no icon may be.
  const big = (r, dir) => write(dir, 'icon.svg', `<svg xmlns="http://www.w3.org/2000/svg">${' '.repeat(33 * 1024)}</svg>`);
  assert.deepEqual(problemsOf({ root: synthetic({ change: big }), out: out() }), ['adapters/example-bank: its icon icon.svg is larger than 32 KiB']);
  const named = [];
  assert.equal(cat.iconOf(temp(), 'logo.gif', named, 'x'), undefined);
  assert.deepEqual(named, ["x: its icon logo.gif isn't icon.png or icon.svg"]);
  // A pack larger than Il Conto reads (adapter.js's line ends escaped in JSON), its code within 2 MiB.
  assert.deepEqual(problemsOf({ root: synthetic({ change: (r, dir) => write(dir, 'adapter.js', `defineAdapter(async () => {});${'\n'.repeat(2 * 1024 * 1024 - 40)}`) }), out: out() }), [
    `adapters/example-bank: its pack is larger than ${cat.PACK_BYTES} bytes`,
  ]);
});

test('files that don\'t read are problems listed with the others, by adapter, never thrown', () => {
  const out = () => path.join(temp(), 'out');
  // A second adapter whose manifest Il Conto's runtime refuses, so every adapter is still checked.
  const second = (r, dir) => {
    fs.cpSync(dir, path.join(r, 'adapters', 'zz-other'), { recursive: true });
    write(path.join(r, 'adapters', 'zz-other'), 'adapter.json', JSON.stringify({ ...readJson(path.join(dir, 'adapter.json')), id: 'example.other', outputs: ['nothing'] }));
  };
  // catalogue/adapters.json missing: listed once, and no adapter is said to lack its entry.
  let problems = problemsOf({ root: synthetic({ change: (r, dir) => { fs.rmSync(path.join(r, cat.ENTRIES)); second(r, dir); } }), out: out() });
  assert.equal(problems[0], `${cat.ENTRIES}: missing`);
  assert.equal(problems.length, 2, problems.join('\n'));
  assert.match(problems[1], /^adapters\/zz-other\/adapter\.json: /);
  // Not JSON, or without its `adapters` object.
  problems = problemsOf({ root: synthetic({ change: (r) => write(r, cat.ENTRIES, '{ "adapters": ') }), out: out() });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^catalogue\/adapters\.json: not readable JSON \(.+\)$/);
  assert.deepEqual(problemsOf({ root: synthetic({ change: (r) => write(r, cat.ENTRIES, '{ "adapters": [] }') }), out: out() }), [
    `${cat.ENTRIES}: no \`adapters\` object (each bundled adapter's entry, by id)`,
  ]);
  // An adapter.json that isn't JSON, or isn't there, and an adapter.js that isn't there or isn't a file:
  // each is its adapter's, and the other adapters' problems are still listed.
  problems = problemsOf({
    root: synthetic({
      entries: () => ({}),
      change: (r, dir) => {
        for (const name of ['b-json', 'c-gone', 'd-code', 'e-dir']) {
          fs.cpSync(dir, path.join(r, 'adapters', name), { recursive: true });
          write(path.join(r, 'adapters', name), 'adapter.json', JSON.stringify({ ...readJson(path.join(dir, 'adapter.json')), id: `example.${name}` }));
        }
        write(path.join(r, 'adapters', 'b-json'), 'adapter.json', '{ "id": ');
        fs.rmSync(path.join(r, 'adapters', 'c-gone', 'adapter.json'));
        fs.rmSync(path.join(r, 'adapters', 'd-code', 'adapter.js'));
        fs.rmSync(path.join(r, 'adapters', 'e-dir', 'adapter.js'));
        fs.mkdirSync(path.join(r, 'adapters', 'e-dir', 'adapter.js'));
      },
    }),
    out: out(),
  });
  assert.equal(problems.length, 5, problems.join('\n'));
  assert.match(problems[0], /^adapters\/b-json\/adapter\.json: not readable JSON \(.+\)$/);
  assert.equal(problems[1], 'adapters/c-gone/adapter.json: missing');
  assert.equal(problems[2], 'adapters/d-code/adapter.js: missing');
  assert.match(problems[3], /^adapters\/e-dir\/adapter\.js: EISDIR/);
  assert.equal(problems[4], `adapters/example-bank: ${cat.ENTRIES} has no entry for example.example-bank (its description and changes)`);
});

test('the command line: a new key, the build, and what it needs', () => {
  const logs = [];
  const log = (line) => logs.push(line);
  const dir = temp();
  const base = path.join(dir, 'test');
  assert.equal(cat.main(['--new-key', base], { log }), 0);
  assert.equal(logs.pop(), `wrote ${base}.key and ${base}.pub (unencrypted: keep the .key secret)`);
  assert.equal(fs.statSync(`${base}.key`).mode & 0o777, 0o600);
  assert.equal(cat.readSecretKey(fs.readFileSync(`${base}.key`, 'utf8')).publicKey, fs.readFileSync(`${base}.pub`, 'utf8').split('\n')[1]);
  assert.equal(cat.main(['--new-key', base], { log }), 1, 'never over a key that is there');
  assert.match(logs.pop(), /EEXIST/);

  assert.equal(cat.main(['--nope'], { log }), 2);
  assert.match(logs.pop(), /Unknown option '--nope'/);
  assert.equal(cat.main([], { log, env: {} }), 2);
  assert.equal(logs.pop(), 'name the folder to build into: --out <dir>');
  assert.equal(cat.main(['--out', path.join(dir, 'c')], { log, env: {} }), 2);
  assert.match(logs.pop(), /^set ILCONTO_CATALOGUE_KEY_FILE to the minisign secret key's file \(or ILCONTO_CATALOGUE_KEY to its text\)/);
  assert.equal(cat.main(['--check-key', 'catalogue/minisign.pub'], { log, env: {} }), 2, 'a check needs the key too');
  assert.match(logs.pop(), /^set ILCONTO_CATALOGUE_KEY_FILE/);
  assert.equal(cat.main(['--out', path.join(dir, 'c')], { log, env: { ILCONTO_CATALOGUE_KEY: 'x' } }), 1);
  assert.match(logs.pop(), /isn't a minisign Ed25519 secret key/);
  assert.equal(cat.main(['--out', path.join(dir, 'c')], { log, env: { ILCONTO_CATALOGUE_KEY_FILE: path.join(dir, 'none.key') } }), 1);
  assert.match(logs.pop(), /ENOENT/);

  const env = { ILCONTO_CATALOGUE_KEY: fs.readFileSync(path.join(RSIGN, 'test.key'), 'utf8') };
  const root = synthetic();
  assert.equal(cat.main(['--out', path.join(dir, 'c')], { log, env, root }), 1);
  assert.equal(logs.pop(), '--maintainers: name the forge accounts that maintain the adapters');
  const args = ['--out', path.join(dir, 'c'), '--maintainers', 'a-maintainer', '--reviewers', 'a-reviewer', '--source-repository', 'https://forge.example/o/r'];
  assert.equal(cat.main(args, { log, env: { ...env, ILCONTO_CATALOGUE_KEY_PASSWORD: '' }, root, now: () => SEMI * 1000 }), 0);
  assert.equal(logs.pop(), `built 1 adapters into ${path.join(dir, 'c')}, signed by key ${cat.readSecretKey(env.ILCONTO_CATALOGUE_KEY).keyId}`);
  const pack = readJson(path.join(dir, 'c', 'adapters', 'example.example-bank.json'));
  assert.deepEqual([pack.review, pack.maintainers, pack.source_repository], [{ state: 'reviewed', reviewers: ['a-reviewer'] }, ['a-maintainer'], 'https://forge.example/o/r']);
  assert.match(fs.readFileSync(path.join(dir, 'c', 'index.json.minisig'), 'utf8'), new RegExp(`trusted comment: timestamp:${SEMI}\tfile:index.json\thashed`));

  // As the release signs (ADR-1358): the key from its mode-600 file, held to the committed public key.
  const keyFile = `${base}.key`;
  const pubFile = `${base}.pub`;
  const fromFile = { ILCONTO_CATALOGUE_KEY_FILE: keyFile, ILCONTO_CATALOGUE_KEY: env.ILCONTO_CATALOGUE_KEY };
  const keyId = cat.readSecretKey(fs.readFileSync(keyFile, 'utf8')).keyId;
  assert.equal(cat.main(['--check-key', pubFile], { log, env: fromFile }), 0, 'the file, before the text');
  assert.equal(logs.pop(), `the catalogue's key is ${pubFile}'s (key id ${keyId})`);
  assert.equal(cat.main([...args.map((a) => (a === path.join(dir, 'c') ? path.join(dir, 'd') : a)), '--public-key', pubFile], { log, env: fromFile, root, now: () => SEMI * 1000 }), 0);
  assert.equal(logs.pop(), `built 1 adapters into ${path.join(dir, 'd')}, signed by key ${keyId}`);
  // Another key than the public key's, or the placeholder: nothing is built.
  const rsignId = cat.readSecretKey(env.ILCONTO_CATALOGUE_KEY).keyId;
  for (const argv of [['--check-key', pubFile], [...args.map((a) => (a === path.join(dir, 'c') ? path.join(dir, 'e') : a)), '--public-key', pubFile]]) {
    assert.equal(cat.main(argv, { log, env, root }), 1);
    assert.equal(logs.pop(), `the catalogue's key (key id ${rsignId}) isn't the secret half of ${pubFile} (key id ${keyId}): nothing is signed`);
  }
  assert.equal(fs.existsSync(path.join(dir, 'e')), false);
  // The placeholder committed until the key is made (catalogue/minisign.pub's text then).
  const placeholder = path.join(dir, 'placeholder.pub');
  fs.writeFileSync(placeholder, `untrusted comment: ${cat.PLACEHOLDER}, not a key\n${cat.PLACEHOLDER}\n`);
  assert.equal(cat.main(['--check-key', placeholder], { log, env: fromFile }), 1);
  assert.equal(logs.pop(), `${placeholder} is still the placeholder: replace it with the catalogue key's public half (README, "Publishing the catalogue")`);
});

test("the catalogue's public key: catalogue/minisign.pub is the placeholder until the key is made, which every reader refuses; a key file is read as minisign writes it", () => {
  const committed = fs.readFileSync(path.join(ROOT, 'catalogue/minisign.pub'), 'utf8');
  // Until the operator commits the key's public half (README, "Publishing the catalogue"): the release's newest job greps for it.
  const release = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
  assert.match(release, new RegExp(`if grep -q ${cat.PLACEHOLDER} catalogue/minisign\\.pub; then`));
  // Either the placeholder, which every reader refuses, or the key itself, minisign's .pub file with its comment.
  if (committed.includes(cat.PLACEHOLDER)) assert.throws(() => cat.readPublicKeyFile(path.join(ROOT, 'catalogue/minisign.pub')), /is still the placeholder/);
  else assert.match(committed, new RegExp(`^untrusted comment: minisign public key ${cat.readPublicKeyFile(path.join(ROOT, 'catalogue/minisign.pub')).keyId}\n`));
  const dir = temp();
  const made = cat.newKey();
  fs.writeFileSync(path.join(dir, 'k.pub'), made.pub);
  const key = cat.readSecretKey(made.key);
  assert.deepEqual(cat.readPublicKeyFile(path.join(dir, 'k.pub')), { keyId: key.keyId, publicKey: key.publicKey });
  assert.deepEqual(cat.holdTo(key, path.join(dir, 'k.pub')), { keyId: key.keyId, publicKey: key.publicKey });
  // Its line alone, as Il Conto compiles it in, reads too.
  fs.writeFileSync(path.join(dir, 'line.pub'), `${key.publicKey}\n`);
  assert.equal(cat.readPublicKeyFile(path.join(dir, 'line.pub')).publicKey, key.publicKey);
  fs.writeFileSync(path.join(dir, 'bad.pub'), 'untrusted comment: minisign public key\nnot base64!\n');
  assert.throws(() => cat.readPublicKeyFile(path.join(dir, 'bad.pub')), new RegExp(`^Error: ${path.join(dir, 'bad.pub').replaceAll('.', '\\.')}: the public key isn't base64$`));
});

/** The tracked files (git), or the tree without git-ignored folders in a copy without .git (the build hosts). */
function treeFiles() {
  try {
    return execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
  } catch {
    const skip = new Set(['.git', 'node_modules', 'dist', '.playwright-mcp', '.superpowers', '.worktrees']);
    return fs.readdirSync(ROOT, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && !path.relative(ROOT, e.parentPath).split(path.sep).some((d) => skip.has(d)))
      .map((e) => path.relative(ROOT, path.join(e.parentPath, e.name)));
  }
}

test('the release builds, signs and publishes the catalogue; no key but the rsign fixture\'s is in the repository', () => {
  const release = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
  assert.match(release, /^ {4}tags: \['v\*'\]$/m);
  assert.match(release, /^ {4}uses: \.\/\.github\/workflows\/ci\.yml$/m, 'every check first');
  assert.match(fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8'), /^ {2}workflow_call:$/m);
  assert.match(release, /if \[ -z "\$REVIEWERS" \]; then/, 'never published without its reviewers');
  assert.match(release, /node scripts\/build-catalogue\.mjs --out dist\/catalogue --public-key catalogue\/minisign\.pub \\\n +--maintainers "\$MAINTAINERS" --reviewers "\$REVIEWERS" --source-repository "\$SOURCE"/);
  // The key (ADR-1358, as the merchants repository's ADR-0009): read only by the build job, in the
  // `release` environment (its required reviewer approves first), from a mode-600 file under the
  // runner's temporary folder, held to catalogue/minisign.pub, deleted whatever happened; no password.
  assert.doesNotMatch(release, /PASSWORD/);
  assert.equal(release.match(/secrets\.\w+/g).join(), 'secrets.CATALOGUE_MINISIGN_KEY,secrets.CATALOGUE_MINISIGN_KEY');
  assert.match(release, /^ {2}build:\n(?: {4}.*\n|\n)*? {4}environment: release\n/m);
  const buildJob = release.slice(release.indexOf('\n  build:\n'), release.indexOf('\n  deploy:\n'));
  assert.equal(release.split('secrets.CATALOGUE_MINISIGN_KEY').length - 1, buildJob.split('secrets.CATALOGUE_MINISIGN_KEY').length - 1, 'only the build job reads it');
  assert.match(buildJob, /key="\$RUNNER_TEMP\/catalogue-minisign\.key"\n +\(umask 077 && printf '%s\\n' "\$CATALOGUE_MINISIGN_KEY" > "\$key"\)\n +chmod 600 "\$key"\n +echo "ILCONTO_CATALOGUE_KEY_FILE=\$key" >> "\$GITHUB_ENV"\n/);
  assert.match(buildJob, /ILCONTO_CATALOGUE_KEY_FILE="\$key" node scripts\/build-catalogue\.mjs --check-key catalogue\/minisign\.pub\n/);
  assert.match(buildJob, /- name: Forget the key\n +if: always\(\)\n +run: rm -f "\$RUNNER_TEMP\/catalogue-minisign\.key"\n/);
  assert.match(buildJob, /node scripts\/verify-catalogue\.mjs dist\/catalogue catalogue\/minisign\.pub\n +minisign -V -H -p catalogue\/minisign\.pub -m dist\/catalogue\/index\.json -x dist\/catalogue\/index\.json\.minisig\n/);
  const inBuild = (re) => {
    const m = re.exec(buildJob);
    assert.ok(m, `${re}`);
    return m.index;
  };
  const order = [/- name: The signing key is there\n/, /--check-key/, /--out dist\/catalogue --public-key/, /- name: Forget the key/, /verify-catalogue/, /uses: actions\/upload-pages-artifact@/].map(inBuild);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'the key there, checked, used, forgotten; the catalogue verified, then uploaded');
  assert.match(release, /uses: actions\/upload-pages-artifact@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}path: dist\/catalogue/);
  assert.match(release, /uses: actions\/deploy-pages@[0-9a-f]{40} # v[\d.]+/);
  // Only the newest tag publishes: an older one, or a re-run of one, never rolls the catalogue back.
  assert.match(release, /^ {2}newest:\n(?: {4}.*\n|\n)*? {6}- uses: actions\/checkout@[0-9a-f]{40} # v[\d.]+\n {8}with:\n {10}fetch-depth: 0\n/m);
  assert.match(release, /newest=\$\(git tag --list 'v\*' \| sort -V \| tail -n 1\)\n +if \[ "\$newest" != "\$GITHUB_REF_NAME" \]; then\n.*\n +exit 1/);
  assert.match(release, /^ {2}checks:\n {4}needs: newest\n/m);
  // The release stays a draft until Pages serves its catalogue: the Pages artifact first, the public release last.
  const at = (re) => {
    const m = re.exec(release);
    assert.ok(m, `${re}`);
    return m.index;
  };
  // The same-bytes check (ADR-1358) reads the zips once they are made, before anything is uploaded.
  const zips = at(/zip -q -X -r "\.\.\/release\/ilconto-extension-\$target-\$version\.zip" \./);
  const same = at(/node scripts\/check-release\.mjs dist\/catalogue dist\/unzipped\/chrome dist\/unzipped\/firefox\n/);
  assert.match(release, /unzip -q "dist\/release\/ilconto-extension-\$target-\$version\.zip" -d "dist\/unzipped\/\$target"/);
  const upload = at(/uses: actions\/upload-pages-artifact@/);
  const draft = at(/gh release create "\$GITHUB_REF_NAME" dist\/release\/\* --draft --verify-tag/);
  const deploy = at(/^ {2}deploy:\n {4}needs: build\n/m);
  const publish = at(/^ {2}publish:\n {4}needs: deploy\n/m);
  assert.match(release.slice(deploy, publish), /environment:\n {6}name: github-pages\n[\s\S]*uses: actions\/deploy-pages@/);
  assert.ok(upload < draft && draft < deploy && deploy < publish, 'the Pages artifact, the draft, Pages, then the public release');
  assert.ok(zips < same && same < upload, 'the zips, the same-bytes check, then the Pages artifact');
  assert.match(release.slice(publish), /gh release edit "\$GITHUB_REF_NAME" --repo "\$GITHUB_REPOSITORY" --draft=false/);
  assert.equal(release.match(/gh release create/g).length, 1);
  assert.doesNotMatch(release.slice(0, draft), /gh release create/);
  for (const line of release.split('\n').filter((l) => /^\s*(- )?uses: [^.]/.test(l))) assert.match(line, /@[0-9a-f]{40} # v/, `pinned to a commit: ${line}`);
  // A minisign secret key, encrypted or not, starts so in base64 ("Ed", "Sc" or none, "B2").
  const starts = [Buffer.from('EdScB2'), Buffer.from('Ed\0\0B2')].map((b) => b.toString('base64'));
  const holding = treeFiles().filter((f) => fs.lstatSync(path.join(ROOT, f)).isFile()).filter((f) => {
    const text = fs.readFileSync(path.join(ROOT, f), 'latin1');
    return starts.some((s) => text.includes(s));
  });
  assert.deepEqual(holding, ['tests/fixtures/catalogue/rsign-key/test.key']);
});
