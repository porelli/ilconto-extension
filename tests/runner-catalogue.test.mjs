// The catalogue (runner/catalogue.js): signed repositories as Il Conto's
// (ADR-0996), one kind of entry, adding once approved, a widened update
// asking again, and "Copy as a new site script". Synthetic packs only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { blake2b } from '@noble/hashes/blake2.js';
import { getDomain } from 'tldts';

import { inBrowser, load, plain } from './helpers/runner.mjs';
import { adapterPack, manifestOf, minisignKeys, recipePack, repositoryFiles } from './helpers/catalogue.mjs';

const catalogue = load('runner/catalogue.js');
const community = load('runner/community.js');
const guardModule = load('runner/guard.js');
const minisign = load('runner/minisign.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const BASE = 'https://catalogue.example/adapters/';
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** The catalogue over fakes: storage, the repository's files (settable), the runtime; `official` Il Conto's catalogue's keys. */
function world({ official = [] } = {}) {
  const store = {};
  const served = { files: new Map(), fail: null, lengths: new Map(), hang: false, bodies: new Map() };
  const fetched = [];
  let n = 0;
  const env = {
    api: { storage: { local: { get: async (key) => ({ [key]: structuredClone(store[key]) }), set: async (values) => Object.assign(store, structuredClone(values)) } } },
    official,
    runtime,
    recipes: runtime.recipes,
    minisign,
    crypto: { subtle: globalThis.crypto.subtle, blake2b },
    sha256: async (bytes) => sha256(bytes),
    now: () => '2026-11-24T12:00:00.000Z',
    nonce: () => `repo-${(n += 1)}`,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (timer) => clearTimeout(timer),
    fetch: async (url, init) => {
      fetched.push([url, init]);
      if (served.fail) throw new Error(served.fail);
      // A server that never answers, until the fetch is given up.
      if (served.hang) return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      const body = served.files.get(url);
      if (body === undefined) return { ok: false, status: 404, headers: { get: () => null } };
      const length = served.lengths.has(url) ? served.lengths.get(url) : String(body.length);
      // A body as it arrives: the file's, or one a test makes (`bodies`, given the fetch's signal).
      const stream = served.bodies.has(url) ? served.bodies.get(url)(init.signal) : new Response(body).body;
      return { ok: true, status: 200, headers: { get: (h) => (h === 'content-length' ? length : null) }, body: stream };
    },
  };
  env.guard = guardModule;
  env.guardEnv = { registrable: (host) => getDomain(host, { allowPrivateDomains: true }) };
  env.community = community.createCommunity(env);
  const cat = catalogue.createCatalogue(env);
  return { env, store, served, fetched, cat };
}

/** A world with one repository, publishing `packs` (Il Conto's own catalogue when `official`). */
async function published(packs, keys = minisignKeys(), { official = false, alsoOfficial = [] } = {}) {
  const w = world({ official: official ? [keys.publicKey, ...alsoOfficial] : [] });
  const repo = await w.cat.addRepository('Example adapters', BASE, keys.publicKey);
  const publish = (list, options) => {
    const made = repositoryFiles(BASE, keys, list, options);
    w.served.files = made.files;
    return made;
  };
  publish(packs);
  return { ...w, repo, keys, publish };
}

const approvedOf = (review) => ({ ...review.approve, hosts: [...review.hosts, ...review.grants] });

test('versions, addresses, what an update widens, a copy\'s id', () => {
  assert.equal(catalogue.compareVersions('1.2.0', '1.10.0'), -1);
  assert.equal(catalogue.compareVersions('2.0.0', '1.9.9'), 1);
  assert.equal(catalogue.compareVersions('1.0.0+b', '1.0.0+a'), 0);
  assert.equal(catalogue.compareVersions('1.0.0', '1.0.0-rc.1'), 1);
  assert.equal(catalogue.compareVersions('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(catalogue.compareVersions('1.0.0-rc.1', '1.0.0-rc.2'), -1);
  assert.equal(catalogue.compareVersions('1.0.0-rc.2', '1.0.0-rc.1'), 1);
  assert.equal(catalogue.baseUrl(' https://repo.example/packs '), 'https://repo.example/packs/');
  assert.equal(catalogue.baseUrl('https://repo.example'), 'https://repo.example/');
  for (const bad of ['not a url', 'http://repo.example/', 'https://u:p@repo.example/', 'https://repo.example/?q', 'https://repo.example/#f']) {
    assert.throws(() => catalogue.baseUrl(bad), (e) => e.code === 'repository_invalid', bad);
  }
  const before = { hosts: ['a.example'], capabilities: { read_storage: { keys: ['k'] } }, writes: [{ method: 'POST', url: 'https://a.example/q' }] };
  assert.equal(catalogue.isWider(catalogue.widened(before, before)), false);
  const after = {
    hosts: ['a.example', 'b.example'],
    capabilities: { page_script: true, read_storage: { keys: ['k', 'l'] }, read_cookie: { names: ['csrftoken'] }, capture_header: { headers: ['authorization'], hosts: ['a.example'] }, pdf: true },
    writes: [{ method: 'POST', url: 'https://a.example/q' }, { method: 'POST', url: 'https://a.example/g', graphql: true, refresh: true }],
  };
  assert.deepEqual(plain(catalogue.widened(before, after)), {
    hosts: ['b.example'],
    capabilities: ['page_script', 'capture_header', 'read_cookie', 'pdf'],
    storage: ['l'],
    cookies: ['csrftoken'],
    headers: ['authorization'],
    captureHosts: ['a.example'],
    capturePaths: [],
    fileTypes: [],
    fileSize: [],
    writes: ['POST https://a.example/g (GraphQL queries only) (token refresh)'],
    thirdParties: [],
    known: [],
  });
  assert.equal(catalogue.isWider(catalogue.widened(before, after)), true);
  // A kind of `known` added is an escalation (ADR-1329); one the approved version had, nothing new.
  const knowing = { ...before, known: ['receipts'] };
  assert.deepEqual(plain(catalogue.widened(before, { ...before, known: ['receipts', 'item_details'] })).known, ['receipts', 'item_details']);
  assert.equal(catalogue.isWider(catalogue.widened(before, knowing)), true);
  assert.equal(catalogue.isWider(catalogue.widened(knowing, knowing)), false);
  assert.deepEqual(plain(catalogue.widened(knowing, { ...before, known: ['receipts', 'item_details'] })).known, ['item_details']);
  assert.deepEqual(catalogue.knownGrants(knowing), ['known receipts']);
  // A third party the site can't run without (ADR-1002 decision 31), added or let do more, is more; the same one isn't.
  const bot = { domain: 'p11.techlab-cdn.com', purpose: "the site's bot check" };
  assert.deepEqual(catalogue.partyGrants({ third_parties: [bot, { ...bot, domain: 'r.example', may: ['scripts', 'reads'] }] }), ['p11.techlab-cdn.com (scripts)', 'r.example (scripts, reads)']);
  assert.deepEqual(plain(catalogue.widened(before, { ...before, third_parties: [bot] }).thirdParties), ['p11.techlab-cdn.com (scripts)']);
  assert.deepEqual(plain(catalogue.widened({ ...before, third_parties: [bot] }, { ...before, third_parties: [{ ...bot, may: ['scripts', 'reads'] }] }).thirdParties), ['p11.techlab-cdn.com (scripts, reads)']);
  assert.equal(catalogue.isWider(catalogue.widened({ ...before, third_parties: [bot] }, { ...before, third_parties: [{ ...bot, purpose: 'reworded', may: ['scripts'] }] })), false);
  // ADR-1009: a capture path, reading under every path, a media type, a
  // larger size, a write's other calls (or none) are each more; a narrower
  // capture, and hosts' purposes, are not.
  const paths = (p) => ({ headers: ['authorization'], hosts: ['a.example'], ...(p === undefined ? {} : { paths: p }) });
  const bytes = (types, max) => ({ download: true, download_bytes: { media_types: types, max_bytes: max } });
  const was = {
    hosts: [{ host: 'a.example', purpose: 'Your accounts' }],
    capabilities: { capture_header: paths(['/graphql']), ...bytes(['application/pdf'], 1024) },
    writes: [{ method: 'POST', url: 'https://a.example/aura', aura_actions: ['apex://C/ACTION$getA'] }],
  };
  assert.equal(catalogue.isWider(catalogue.widened(was, { ...was, hosts: ['a.example'] })), false);
  const more = {
    hosts: [{ host: 'a.example', purpose: 'Something else' }],
    capabilities: { capture_header: paths(['/graphql', '/api/']), ...bytes(['application/pdf', 'image/png'], 2048) },
    writes: [{ method: 'POST', url: 'https://a.example/aura', aura_actions: ['apex://C/ACTION$getA', 'apex://C/ACTION$getB'] }, { method: 'POST', url: 'https://a.example/next', server_actions: ['00ab'] }],
  };
  assert.deepEqual(plain(catalogue.widened(was, more)), {
    hosts: [],
    capabilities: [],
    storage: [],
    cookies: [],
    headers: [],
    captureHosts: [],
    capturePaths: ['/api/'],
    fileTypes: ['image/png'],
    fileSize: ['2048'],
    writes: ['POST https://a.example/aura (Aura actions apex://C/ACTION$getA, apex://C/ACTION$getB)', 'POST https://a.example/next (server actions 00ab)'],
    thirdParties: [],
    known: [],
  });
  assert.deepEqual(plain(catalogue.widened(was, { ...was, capabilities: { ...was.capabilities, capture_header: paths() } }).capturePaths), ['/']);
  assert.deepEqual(plain(catalogue.widened({ ...was, capabilities: { capture_header: paths() } }, was).capturePaths), [], 'narrower');
  assert.deepEqual(plain(catalogue.widened({ ...was, capabilities: {} }, was).capturePaths), [], 'a new capture is a new capability');
  assert.deepEqual(plain(catalogue.widened({ ...was, capabilities: { download: true } }, was)).fileSize, [], 'new download_bytes is a capability');
  assert.equal(catalogue.copyId('example.example-bank'), 'copy.example.example-bank');
  assert.equal(catalogue.copyId(`${'a'.repeat(57)}.b-c`), `copy.${'a'.repeat(57)}.b`);
  // Cut where an id can't end: what is left still is one.
  assert.equal(catalogue.copyId(`${'a'.repeat(58)}-b.c`), `copy.${'a'.repeat(58)}`);
  // Hosts the approved ones cover are nothing new.
  assert.deepEqual(plain(catalogue.widened({ hosts: ['*.a.example'] }, { hosts: ['x.a.example', '*.b.a.example', 'a.example'] }).hosts), ['a.example']);
  // A recipe pack without a country gives an entry without one.
  assert.equal('country' in catalogue.recipeEntry(recipePack({ country: undefined })).bank, false);
});

test('a repository is an https address and its minisign public key, the name the person gives it', async () => {
  const { cat, store } = world();
  const keys = minisignKeys();
  for (const [name, url, key, why] of [
    ['', BASE, keys.publicKey, /a name of 80 characters at most/],
    ['x'.repeat(81), BASE, keys.publicKey, /a name/],
    ['Repo', 'http://catalogue.example/', keys.publicKey, /must be https/],
    ['Repo', BASE, 'not a key', /isn't base64/],
  ]) await assert.rejects(cat.addRepository(name, url, key), (e) => e.code === 'repository_invalid' && why.test(e.message), String(why));
  const repo = await cat.addRepository(' Example adapters ', 'https://catalogue.example/adapters', keys.publicKey);
  assert.deepEqual(plain(repo), { id: 'repo-1', name: 'Example adapters', url: BASE, keyId: keys.keyId, added: '2026-11-24T12:00:00.000Z', official: false });
  await assert.rejects(cat.addRepository('Again', BASE, keys.publicKey), /already a repository/);
  assert.deepEqual(plain(await cat.repositories()), [{ ...plain(repo), keyChange: null, broken: null }]);
  store[catalogue.LISTED] = { 'repo-1': { entries: {} } };
  await cat.removeRepository('repo-1');
  assert.deepEqual(plain(await cat.repositories()), []);
  assert.deepEqual(store[catalogue.LISTED], {});
  await assert.rejects(cat.refresh('repo-1'), (e) => e.code === 'repository_unknown');
});

test('a refresh lists what a verified index offers: code adapters and recipes, one kind of entry', async () => {
  const { cat, repo, fetched } = await published([adapterPack('example-bank'), adapterPack('example-broker', { review: { state: 'unreviewed' } }), recipePack()]);
  const got = await cat.refresh(repo.id);
  assert.deepEqual(plain(got), { entries: 3, problems: [], updated: [] });
  // Fetched without cookies or redirects.
  const { signal, ...init } = fetched[0][1];
  assert.deepEqual(plain(init), { credentials: 'omit', redirect: 'error', cache: 'no-store' });
  assert.equal(signal.aborted, true, 'what is left of an answer is not read');
  const entries = plain(await cat.entries());
  assert.deepEqual(entries.map((e) => [e.source, e.id, e.version]), [
    ['adapter', 'example.example-bank', '1.0.0'],
    ['recipe', 'recipe.bank.example', '2026.11.0'],
    ['adapter', 'example.example-broker', '1.0.0'],
  ]);
  const bank = entries[0];
  // Someone's repository, named with its address and key wherever its adapters are (ADR-1182 decision 6).
  assert.deepEqual(bank.repository, { id: repo.id, name: 'Example adapters', url: BASE, keyId: repo.keyId, official: false });
  assert.equal(bank.clash, null);
  assert.equal(bank.feedback, null);
  assert.deepEqual(bank.review, { state: 'reviewed', reviewers: ['a-reviewer'] });
  assert.deepEqual(bank.institutions, [{ name: 'Example Bank', domain: 'bank.example' }]);
  assert.deepEqual(bank.countries, ['CA']);
  assert.deepEqual(bank.maintainers, ['a-maintainer']);
  assert.deepEqual(bank.changes, [{ version: '1.0.0', summary: { en: 'Version 1.0.0.' } }]);
  assert.match(bank.icon, /^data:image\/svg\+xml;base64,/);
  assert.deepEqual(bank.reads, ['read_storage', 'download']);
  assert.deepEqual(bank.storage, ['eb_session']);
  assert.deepEqual(bank.cookies, []);
  assert.equal(bank.installed, null);
  assert.equal(bank.waiting, null);
  assert.equal(bank.elsewhere, null);
  assert.equal(bank.manifest, undefined, 'the view holds no manifest');
  assert.deepEqual(entries[2].review, { state: 'unreviewed', reviewers: [] });
  assert.deepEqual(entries[2].trust, ['page_script']);
  const recipe = entries[1];
  assert.equal(recipe.review, null);
  assert.equal(recipe.icon, null);
  assert.deepEqual(recipe.hosts, ['bank.example', '*.bank.example']);
  assert.equal(recipe.source_repository, null);
});

test("an index that doesn't verify with Il Conto's own catalogue's key changes nothing", async () => {
  const w = await published([adapterPack('example-bank')], minisignKeys(), { official: true });
  await w.cat.refresh(w.repo.id);
  const other = minisignKeys();
  w.publish([adapterPack('example-bank'), recipePack()], { signature: (bytes) => other.sign(bytes) });
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'signature_invalid' && /doesn't verify with this repository's key: signed with key/.test(e.message));
  assert.equal((await w.cat.entries()).length, 1, 'the last verified listing stays');
  // A tampered index: the signature no longer matches.
  w.publish([adapterPack('example-bank')]);
  const index = `${BASE}index.json`;
  w.served.files.set(index, Buffer.concat([w.served.files.get(index), Buffer.from(' ')]));
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'signature_invalid' && /doesn't match the file/.test(e.message));
  for (const [body, why] of [[Buffer.from('not json'), /isn't JSON/], [Buffer.from('{"schema_version":2,"packs":[]}'), /schema_version 1/], [Buffer.from('[]'), /schema_version 1/]]) {
    w.served.files.set(index, body);
    w.served.files.set(`${index}.minisig`, Buffer.from(w.keys.sign(body)));
    await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'index_invalid' && why.test(e.message));
  }
  w.served.files.delete(index);
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'repository_unreachable' && /index\.json answered 404/.test(e.message));
  w.served.fail = 'offline';
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'repository_unreachable' && /couldn't be fetched \(offline\)/.test(e.message));
});

test('each pack must be what the verified index says, and a pack Il Conto would refuse is left out, saying why', async () => {
  const good = adapterPack('example-bank');
  const cases = [
    [adapterPack('example-store', { code: 'defineAdapter({});', sha256: 'f'.repeat(64) }), /adapters\/example\.example-store: adapter\.js's SHA-256 isn't the pack's/],
    [adapterPack('example-store', { id: 'example.example-store', manifest: { id: 'example.other' } }), /adapter\.json's id and version aren't the pack's/],
    [adapterPack('example-store', { manifest: { hosts: [] } }), /adapter\.json: /],
    // A third party over a public suffix (ADR-1002 decision 31).
    [adapterPack('example-store', { manifest: { third_parties: [{ domain: '*.co.uk', purpose: 'Synthetic' }] } }), /adapter\.json's third parties: third_parties\[0\]\.domain: `\*\.co\.uk`: a wildcard only over a registrable domain/],
    [adapterPack('example-store', { schema_version: 2 }), /schema_version 2 isn't one this extension reads/],
    // adapter.json as text, the package hash of the very bytes (Il Conto's ADR-1357), the runtime API it was tested against.
    [adapterPack('example-store', { manifestText: '' }), /manifest: adapter\.json's text is missing/],
    [adapterPack('example-store', { manifestText: '{ "id": ' }), /adapter\.json: it isn't JSON/],
    [adapterPack('example-store', { package_sha256: 'nope', runtime: '1.0' }), /package_sha256: not a SHA-256; runtime: not the adapter runtime API's version/],
    [adapterPack('example-store', { package_sha256: 'f'.repeat(64) }), /adapters\/example\.example-store: its package hash isn't the pack's/],
    // The same manifest written again another way: other bytes, another package.
    [adapterPack('example-store', { manifestText: JSON.stringify(manifestOf(adapterPack('example-store'))), package_sha256: adapterPack('example-store').package_sha256 }), /its package hash isn't the pack's/],
    [adapterPack('example-store', { licence: '' }), /no licence/],
    [adapterPack('example-store', { review: { state: 'reviewed' } }), /a reviewed version names its reviewers/],
    [adapterPack('example-store', { review: { state: 'unreviewed', reviewers: ['x'] } }), /an unreviewed version names no reviewer/],
    [adapterPack('example-store', { review: { state: 'maybe' } }), /neither reviewed nor unreviewed/],
    [adapterPack('example-store', { changes: [] }), /changes: each version with its summary/],
    [adapterPack('example-store', { changes: [{ version: '0.9.0', summary: { en: 'Old.' } }] }), /changes: none for 1\.0\.0/],
    [adapterPack('example-store', { changes: [{ version: '2.0.0', summary: { en: 'Future.' } }, { version: '1.0.0', summary: { en: 'Now.' } }] }), /changes: one newer than 1\.0\.0/],
    [adapterPack('example-store', { description: { fr: 'Seulement.' } }), /description: no English text/],
    [adapterPack('example-store', { maintainers: [] }), /maintainers: none/],
    [adapterPack('example-store', { source_repository: 'http://forge.example/' }), /source_repository: not an https URL/],
    [adapterPack('example-store', { icon: { media_type: 'image/webp', data: 'AA==' } }), /icon: a PNG or SVG/],
    [adapterPack('example-store', { icon: { media_type: 'image/png', data: 'A'.repeat(90000) } }), /icon: larger than 64 KiB/],
    [adapterPack('example-store', { icon: { media_type: 'image/svg+xml', data: 'A'.repeat(45000) } }), /icon: larger than 32 KiB/],
    [adapterPack('example-store', { fixtures: [] }), /fixtures: at most 64 files/],
    [adapterPack('example-store', { fixtures: { 'adapter.js': 'x' } }), /fixtures: adapter\.js isn't a name a copy may hold/],
    [adapterPack('example-store', { fixtures: { 'x.ilconto-adapter': 'x' } }), /isn't a name a copy may hold/],
    [adapterPack('example-store', { fixtures: { '../up': 'x' } }), /isn't a name a copy may hold/],
    [adapterPack('example-store', { fixtures: { big: 'x'.repeat(262145) } }), /fixtures: big isn't text of 256 KiB at most/],
    [adapterPack('example-store', { fixtures: Object.fromEntries([...Array(5)].map((_, i) => [`f${i}`, 'x'.repeat(250000)])) }), /fixtures: more than 1 MiB together/],
    [adapterPack('example-store', { code: 'x'.repeat(2 * 1024 * 1024 + 1) }), /code: adapter\.js is larger than 2 MiB/],
    [adapterPack('example-store', { code: '', sha256: 'nope' }), /code: adapter\.js is missing; sha256: not a SHA-256/],
    [recipePack({ recipe: { ...recipePack().recipe, bearer: { from: 'x' } } }), /a recipe with a bearer token runs in Il Conto's browsers/],
    [recipePack({ bank: ' ', description: {}, maintainers: [], recipe: 'x' }), /bank: the bank's name; description: no English text; maintainers: none; recipe: missing/],
  ];
  for (const [pack, why] of cases) {
    const w = await published([good, pack]);
    const got = await w.cat.refresh(w.repo.id);
    assert.equal(got.entries, 1, `${why}: ${got.problems}`);
    assert.equal(got.problems.length, 1, String(why));
    assert.match(got.problems[0], why);
  }
});

test("a pack whose bytes, size or header aren't the index's is left out; other types are ignored", async () => {
  const good = adapterPack('example-bank');
  const store = adapterPack('example-store');
  const w = await published([good, store]);
  const at = `${BASE}adapters/example.example-store.json`;
  const tries = [
    [() => w.served.files.set(at, Buffer.concat([w.served.files.get(at), Buffer.from(' ')])), /too_large|larger than|its size isn't the index's/],
    [() => { const b = Buffer.from(w.served.files.get(at)); b[10] ^= 1; w.served.files.set(at, b); }, /its SHA-256 isn't the index's/],
    [() => w.served.files.delete(at), /answered 404/],
    [() => w.served.lengths.set(at, String(5 * 1024 * 1024)), /larger than/],
  ];
  for (const [change, why] of tries) {
    w.publish([good, store]);
    w.served.lengths.clear();
    change();
    const got = await w.cat.refresh(w.repo.id);
    assert.equal(got.entries, 1, String(why));
    assert.match(got.problems[0], why);
  }
  // The index's own fields.
  w.served.lengths.clear();
  const indexCases = [
    [(i) => ({ ...i, packs: [...i.packs, { type: 'country', id: 'ca' }, 'nonsense'] }), null],
    [(i) => ({ ...i, packs: i.packs.map((p) => (p.id === store.id ? { ...p, path: 'adapters/other.json' } : p)) }), /its path isn't adapters\/example\.example-store\.json/],
    [(i) => ({ ...i, packs: i.packs.map((p) => (p.id === store.id ? { ...p, schema_version: 3 } : p)) }), /schema_version 3/],
    [(i) => ({ ...i, packs: i.packs.map((p) => (p.id === store.id ? { ...p, version: 'one' } : p)) }), /no id or version/],
    [(i) => ({ ...i, packs: i.packs.map((p) => (p.id === store.id ? { ...p, id: 'UPPER', path: 'adapters/UPPER.json' } : p)) }), /its id names no adapter or bank/],
    [(i) => ({ ...i, packs: i.packs.map((p) => (p.id === store.id ? { ...p, sha256: 'x' } : p)) }), /the index gives no SHA-256/],
    [(i) => ({ ...i, packs: i.packs.map((p) => (p.id === store.id ? { ...p, size: 5 * 1024 * 1024 } : p)) }), /larger than 4 MiB/],
    [(i) => ({ ...i, packs: i.packs.map((p) => (p.id === store.id ? { ...p, version: '9.0.0' } : p)) }), /its manifest isn't the index's/],
    [(i) => ({ ...i, packs: [...i.packs, i.packs[0]] }), /a second entry example\.example-bank/],
  ];
  for (const [indexOver, why] of indexCases) {
    w.publish([good, store], { indexOver });
    const got = await w.cat.refresh(w.repo.id);
    if (why === null) assert.deepEqual(plain(got.problems), []);
    else assert.match(got.problems.join('\n'), why);
  }
  // A pack that isn't JSON, listed with its true digest.
  w.publish([good]);
  const bytes = Buffer.from('not json');
  w.served.files.set(at, bytes);
  w.publish([good], { indexOver: (i) => ({ ...i, packs: [...i.packs, { type: 'adapters', id: store.id, version: '1.0.0', schema_version: 1, path: `adapters/${store.id}.json`, sha256: sha256(bytes), size: bytes.length }] }) });
  w.served.files.set(at, bytes);
  assert.match((await w.cat.refresh(w.repo.id)).problems[0], /it isn't JSON/);
});

test('an entry is added once the person approved the version and domains they were shown, and runs as reviewed', async () => {
  const w = await published([adapterPack('example-bank'), recipePack()]);
  await w.cat.refresh(w.repo.id);
  await assert.rejects(w.cat.review(w.repo.id, 'example.nope', {}), (e) => e.code === 'entry_unknown');
  await assert.rejects(w.cat.review(w.repo.id, 'example.example-bank', { 'example.example-bank': {} }), (e) => e.code === 'entry_bundled');
  const review = plain(await w.cat.review(w.repo.id, 'example.example-bank', {}));
  assert.equal(review.update, null);
  assert.equal(review.replaces, null);
  assert.equal(review.approve.version, '1.0.0');
  assert.match(review.approve.sha256, /^[0-9a-f]{64}$/);
  assert.equal(review.manifest, undefined);
  await assert.rejects(w.cat.install(w.repo.id, 'example.example-bank', undefined, {}), (e) => e.code === 'approval_missing');
  await assert.rejects(w.cat.install(w.repo.id, 'example.example-bank', { ...review.approve, hosts: ['bank.example'] }, {}), (e) => e.code === 'approval_missing' && /cdn\.bank\.example/.test(e.message));
  await assert.rejects(w.cat.install(w.repo.id, 'example.example-bank', { ...review.approve }, {}), (e) => e.code === 'approval_missing');
  await assert.rejects(w.cat.install(w.repo.id, 'example.example-bank', { ...approvedOf(review), sha256: 'a'.repeat(64) }, {}), (e) => e.code === 'entry_changed');
  await assert.rejects(w.cat.install(w.repo.id, 'example.example-bank', approvedOf(review), { 'example.example-bank': {} }), (e) => e.code === 'entry_bundled');
  assert.equal(await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(review), {}), 'example.example-bank');
  const kept = await w.env.community.get('example.example-bank');
  assert.equal(kept.review, 'reviewed');
  assert.deepEqual(kept.reviewers, ['a-reviewer']);
  assert.equal(kept.origin, 'catalogue');
  assert.equal(kept.catalogue.version, '1.0.0');
  assert.equal(kept.source, adapterPack('example-bank').code);
  // adapter.json kept as the pack's bytes, with its digest and the package hash the signed pack gives (Il Conto's ADR-1357).
  const signed = adapterPack('example-bank');
  assert.equal(kept.json, signed.manifest);
  assert.deepEqual(plain(kept.manifest), manifestOf(signed));
  assert.deepEqual([kept.catalogue.code, kept.catalogue.manifest, kept.catalogue.package], [signed.sha256, crypto.createHash('sha256').update(signed.manifest).digest('hex'), signed.package_sha256]);
  assert.deepEqual(plain(community.summary('example.example-bank', kept.manifest, 'catalogue', kept)).review, 'reviewed');
  assert.deepEqual(plain(community.summary('example.example-bank', kept.manifest, 'catalogue', kept)).repository, 'Example adapters');
  const listed = plain(await w.cat.entries());
  assert.deepEqual(listed[0].installed, { version: '1.0.0' });
  await assert.rejects(w.cat.review(w.repo.id, 'example.example-bank', {}), (e) => e.code === 'entry_installed');
  await assert.rejects(w.cat.install(w.repo.id, 'example.example-bank', approvedOf(review), {}), (e) => e.code === 'entry_installed');
  // A recipe: data, kept for runs by its id.
  const recipe = plain(await w.cat.review(w.repo.id, 'recipe.bank.example', {}));
  assert.equal(await w.cat.install(w.repo.id, 'recipe.bank.example', approvedOf(recipe), {}), 'recipe.bank.example');
  const run = await w.cat.recipe('recipe.bank.example');
  assert.equal(run.entry.domain, 'bank.example');
  assert.deepEqual(JSON.parse(run.entry.recipe), recipePack().recipe);
  assert.equal(runtime.recipes.recipeManifest(run.entry).id, 'recipe.bank.example');
  assert.equal(await w.cat.recipe('recipe.other.example'), undefined);
  assert.deepEqual(Object.keys(await w.cat.allRecipes()), ['recipe.bank.example']);
  assert.equal(plain(community.summary('recipe.bank.example', run.manifest, 'recipe', run)).review, 'recipe');
  // The repository dropped it meanwhile.
  w.publish([recipePack()]);
  await assert.rejects(w.cat.copy(w.repo.id, 'example.example-bank'), (e) => e.code === 'entry_unknown' && /no longer lists/.test(e.message));
  await w.cat.remove('recipe.bank.example');
  assert.equal(await w.cat.recipe('recipe.bank.example'), undefined);
});

test('an update that widens what it may do waits for approval; one asking for nothing new replaces the approved one', async () => {
  const w = await published([adapterPack('example-bank'), recipePack()], minisignKeys(), { official: true });
  await w.cat.refresh(w.repo.id);
  await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(await w.cat.review(w.repo.id, 'example.example-bank', {})), {});
  await w.cat.install(w.repo.id, 'recipe.bank.example', approvedOf(await w.cat.review(w.repo.id, 'recipe.bank.example', {})), {});
  const base = manifestOf(adapterPack('example-bank'));
  // 1.1.0 adds a domain and a capability: it waits.
  const wider = adapterPack('example-bank', { manifest: { version: '1.1.0', hosts: [...base.hosts, 'api.bank.example'], capabilities: { ...base.capabilities, page_script: true } } });
  const write = [{ method: 'POST', url: 'https://bank.example/api/graphql', graphql: true }];
  w.publish([wider, recipePack({ version: '2026.12.0', safe_actions: write, recipe: { ...recipePack().recipe, safe_actions: write } })]);
  const first = await w.cat.refresh(w.repo.id);
  assert.deepEqual(plain(first.updated), []);
  assert.equal((await w.env.community.get('example.example-bank')).catalogue.version, '1.0.0', 'the approved version still runs');
  const listed = plain(await w.cat.entries());
  const bank = listed.find((e) => e.id === 'example.example-bank');
  assert.deepEqual(bank.installed, { version: '1.0.0' });
  assert.deepEqual(bank.waiting.version, '1.1.0');
  assert.deepEqual(bank.waiting.added.hosts, ['api.bank.example']);
  assert.deepEqual(bank.waiting.added.capabilities, ['page_script']);
  assert.deepEqual(listed.find((e) => e.id === 'recipe.bank.example').waiting.added.writes, ['POST https://bank.example/api/graphql (GraphQL queries only)']);
  // The updates waiting, for the popup, the panel, Details and the badge (Design C).
  assert.deepEqual(plain(await w.cat.waiting()).map((u) => [u.repository, u.repository_name, u.id, u.name, u.version, u.installed, u.added.hosts]), [
    [w.repo.id, w.repo.name, 'example.example-bank', 'Example Bank', '1.1.0', '1.0.0', ['api.bank.example']],
    [w.repo.id, w.repo.name, 'recipe.bank.example', 'Example Bank', '2026.12.0', '2026.11.0', []],
  ]);
  const review = plain(await w.cat.review(w.repo.id, 'example.example-bank', {}));
  assert.deepEqual(review.update.version, '1.0.0');
  assert.deepEqual(review.update.added.hosts, ['api.bank.example']);
  // Approving what the old version had isn't approving what the new one adds.
  await assert.rejects(w.cat.install(w.repo.id, 'example.example-bank', { ...review.approve, hosts: base.hosts }, {}), (e) => e.code === 'approval_missing' && /api\.bank\.example/.test(e.message));
  await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(review), {});
  const now = await w.env.community.get('example.example-bank');
  assert.equal(now.catalogue.version, '1.1.0');
  assert.deepEqual(now.approved.hosts, [...base.hosts, 'api.bank.example']);
  // 1.2.0 asks for nothing new: the refresh puts it in place.
  w.publish([adapterPack('example-bank', { manifest: { ...manifestOf(wider), version: '1.2.0' } }), recipePack({ version: '2026.11.0' })]);
  const second = await w.cat.refresh(w.repo.id);
  assert.deepEqual(plain(second.updated), [{ id: 'example.example-bank', name: 'Example Bank', from: '1.1.0', to: '1.2.0', unreviewed: false, wasReviewed: false }]);
  assert.equal((await w.env.community.get('example.example-bank')).catalogue.version, '1.2.0');
  // A version only goes up: an older one in the index is no update.
  w.publish([adapterPack('example-bank', { manifest: { ...manifestOf(wider), version: '1.1.5' } })]);
  assert.deepEqual(plain((await w.cat.refresh(w.repo.id)).updated), []);
  assert.equal((await w.env.community.get('example.example-bank')).catalogue.version, '1.2.0');
  assert.equal(plain(await w.cat.entries())[0].waiting, null);
  assert.deepEqual(plain(await w.cat.waiting()), [], 'none waits once approved, or in place');
  await assert.rejects(w.cat.review(w.repo.id, 'example.example-bank', {}), (e) => e.code === 'entry_installed');
});

test("an update adding a third party the site can't run without (ADR-1002 decision 31) waits for approval; added with it, the approval names its grant", async () => {
  const w = await published([adapterPack('example-bank')]);
  await w.cat.refresh(w.repo.id);
  await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(await w.cat.review(w.repo.id, 'example.example-bank', {})), {});
  const base = manifestOf(adapterPack('example-bank'));
  const bot = { domain: 'p11.techlab-cdn.com', purpose: "the site's bot check" };
  w.publish([adapterPack('example-bank', { manifest: { version: '1.1.0', third_parties: [...(base.third_parties || []), bot] } })]);
  assert.deepEqual(plain((await w.cat.refresh(w.repo.id)).updated), [], 'it waits');
  const listed = plain(await w.cat.entries()).find((e) => e.id === 'example.example-bank');
  assert.deepEqual(listed.waiting.added.thirdParties, ['p11.techlab-cdn.com (scripts)']);
  assert.deepEqual(listed.third_parties.at(-1), { ...bot, may: ['scripts'] });
  const review = plain(await w.cat.review(w.repo.id, 'example.example-bank', {}));
  assert.ok(review.grants.includes('p11.techlab-cdn.com (scripts)'));
  // Approving its domains alone isn't approving its third party.
  await assert.rejects(w.cat.install(w.repo.id, 'example.example-bank', { ...review.approve, hosts: review.hosts }, {}), (e) => e.code === 'approval_missing' && /p11\.techlab-cdn\.com \(scripts\)/.test(e.message));
  await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(review), {});
  assert.equal((await w.env.community.get('example.example-bank')).catalogue.version, '1.1.0');
});

test('an entry of Il Conto\'s catalogue of an id added from elsewhere is replaced only when the person confirms it', async () => {
  const keys2 = minisignKeys();
  const w = await published([adapterPack('example-bank'), recipePack()], minisignKeys(), { official: true, alsoOfficial: [keys2.publicKey] });
  await w.cat.refresh(w.repo.id);
  const pack = adapterPack('example-bank');
  await w.env.community.install(manifestOf(pack), pack.code, {}, manifestOf(pack).hosts, JSON.stringify(manifestOf(pack)));
  assert.equal(plain(await w.cat.entries())[0].elsewhere, 'a local adapter');
  const review = plain(await w.cat.review(w.repo.id, 'example.example-bank', {}));
  assert.equal(review.replaces, 'your local site script of that id');
  await assert.rejects(w.cat.install(w.repo.id, 'example.example-bank', approvedOf(review), {}), (e) => e.code === 'entry_elsewhere');
  await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(review), {}, true);
  assert.equal((await w.env.community.get('example.example-bank')).origin, 'catalogue');
  // A second repository offering the same ids.
  const other = await w.cat.addRepository('Other adapters', 'https://other.example/', keys2.publicKey);
  for (const [url, body] of repositoryFiles('https://other.example/', keys2, [adapterPack('example-bank'), recipePack()]).files) w.served.files.set(url, body);
  await w.cat.install(w.repo.id, 'recipe.bank.example', approvedOf(await w.cat.review(w.repo.id, 'recipe.bank.example', {})), {});
  await w.cat.refresh(other.id);
  const fromOther = plain(await w.cat.entries()).filter((e) => e.repository.id === other.id);
  assert.deepEqual(fromOther.map((e) => e.elsewhere), ['Example adapters', 'Example adapters']);
  const recipeReview = plain(await w.cat.review(other.id, 'recipe.bank.example', {}));
  assert.equal(recipeReview.replaces, 'the one from Example adapters');
  await w.cat.install(other.id, 'recipe.bank.example', approvedOf(recipeReview), {}, true);
  assert.equal((await w.cat.recipe('recipe.bank.example')).catalogue.repository, other.id);
  await w.cat.install(other.id, 'example.example-bank', approvedOf(await w.cat.review(other.id, 'example.example-bank', {})), {}, true);
  assert.equal((await w.env.community.get('example.example-bank')).catalogue.name, 'Other adapters');
  // A listing whose repository went is not shown.
  w.store[catalogue.REPOSITORIES] = { [other.id]: w.store[catalogue.REPOSITORIES][other.id] };
  assert.ok(plain(await w.cat.entries()).every((e) => e.repository.id === other.id));
});

test('"Copy as a new site script": a local copy\'s files, its fixtures and a README; a recipe is no code to copy', async () => {
  const w = await published([adapterPack('example-bank'), recipePack()]);
  await w.cat.refresh(w.repo.id);
  const copy = plain(await w.cat.copy(w.repo.id, 'example.example-bank'));
  assert.equal(copy.id, 'copy.example.example-bank');
  assert.equal(copy.folder, 'copy.example.example-bank');
  assert.equal(copy.manifest.id, 'copy.example.example-bank');
  assert.equal(copy.manifest.name, 'Example Bank (copy)');
  assert.equal(copy.manifest.version, '0.1.0');
  assert.equal(copy.source, adapterPack('example-bank').code);
  assert.deepEqual(Object.keys(copy.files).sort(), ['README.md', 'SHA256SUMS', 'adapter.js', 'adapter.json', 'harness.json', 'pages/accounts.html']);
  assert.deepEqual(JSON.parse(copy.files['adapter.json']), copy.manifest);
  // sha256sum's format, by name, as Il Conto's packages hold it.
  assert.equal(copy.files.SHA256SUMS, `${sha256(copy.files['adapter.js'])}  adapter.js\n${sha256(copy.files['adapter.json'])}  adapter.json\n`);
  // The page makes the package an admin uploads, under this name.
  assert.equal(copy.package, 'copy.example.example-bank.ilconto-adapter');
  assert.match(copy.files['README.md'], /A copy of Example Bank 1\.0\.0/);
  assert.match(copy.files['README.md'], /uploads `copy\.example\.example-bank\.ilconto-adapter`, this\s+folder's package, as is/);
  assert.match(copy.files['README.md'], /sha256sum adapter\.js adapter\.json > SHA256SUMS/);
  assert.match(copy.files['README.md'], /tar -cf copy\.example\.example-bank\.ilconto-adapter adapter\.json adapter\.js SHA256SUMS/);
  assert.match(copy.files['README.md'], /le paquet de ce dossier, tel quel/);
  assert.match(copy.files['README.md'], /Never add a\s+real page/);
  assert.match(copy.files['README.md'], /N'ajoutez jamais/);
  // The copy is a local adapter the runtime reads.
  assert.equal(runtime.readManifest(copy.manifest).id, copy.id);
  await assert.rejects(w.cat.copy(w.repo.id, 'recipe.bank.example'), (e) => e.code === 'not_an_adapter');
  // A pack without fixtures.
  w.publish([adapterPack('example-bank', { fixtures: undefined })]);
  await w.cat.refresh(w.repo.id);
  assert.deepEqual(Object.keys(plain(await w.cat.copy(w.repo.id, 'example.example-bank')).files).sort(), ['README.md', 'SHA256SUMS', 'adapter.js', 'adapter.json']);
});

test('a file is read as it arrives: refused past its limit whatever its length says, given up when it takes too long', async () => {
  const w = await published([adapterPack('example-bank')], minisignKeys(), { official: true });
  const index = `${BASE}index.json`;
  // No length, and an answer that never ends: read only up to the limit.
  let sent = 0;
  w.served.lengths.set(index, null);
  w.served.bodies.set(index, () => new ReadableStream({
    pull(controller) {
      sent += 65536;
      controller.enqueue(new Uint8Array(65536));
    },
  }));
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'too_large' && /index\.json is larger than 1048576 bytes/.test(e.message));
  assert.ok(sent <= catalogue.INDEX_BYTES + 3 * 65536, `read ${sent} bytes`);
  // A length that is false: the same.
  w.served.lengths.set(index, '10');
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'too_large');
  // An answer that stops coming, or never starts: given up after FETCH_MS.
  const timers = [];
  w.env.setTimeout = (fn, ms) => { timers.push(ms); return setTimeout(fn, 0); };
  w.served.bodies.set(index, (signal) => new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(1));
      signal.addEventListener('abort', () => controller.error(new Error('aborted')));
    },
  }));
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'repository_unreachable' && e.message === "index.json didn't arrive within 30 seconds");
  w.served.hang = true;
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'repository_unreachable' && e.message === "index.json didn't arrive within 30 seconds");
  assert.deepEqual(timers, [catalogue.FETCH_MS, catalogue.FETCH_MS]);
  assert.equal(catalogue.FETCH_MS, 30000);
  w.served.hang = false;
  // A connection that breaks mid-answer, and an answer with no body at all.
  w.served.bodies.set(index, () => new ReadableStream({ pull(controller) { controller.error(new Error('reset')); } }));
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'repository_unreachable' && e.message === "index.json couldn't be fetched (reset)");
  w.served.bodies.set(index, () => null);
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'signature_invalid');
  // Answered as it should be again: listed.
  w.served.bodies.clear();
  w.served.lengths.clear();
  assert.equal((await w.cat.refresh(w.repo.id)).entries, 1);
});

test('a refresh leaves a local adapter of an entry\'s id alone', async () => {
  const w = await published([adapterPack('example-bank')], minisignKeys(), { official: true });
  const pack = adapterPack('example-bank');
  await w.env.community.install(manifestOf(pack), pack.code, {}, manifestOf(pack).hosts, JSON.stringify(manifestOf(pack)));
  // A newer version listed than the local adapter's: no update of it, and the listing is kept.
  w.publish([adapterPack('example-bank', { manifest: { version: '1.0.1' } })]);
  assert.deepEqual(plain(await w.cat.refresh(w.repo.id)), { entries: 1, problems: [], updated: [] });
  const kept = await w.env.community.get('example.example-bank');
  assert.equal(kept.review, 'local');
  assert.equal(kept.catalogue, undefined);
  assert.equal(plain(await w.cat.entries())[0].elsewhere, 'a local adapter');
});

test('an update asking for nothing new is put in place even unreviewed, and the refresh says so', async () => {
  const w = await published([adapterPack('example-bank')], minisignKeys(), { official: true });
  await w.cat.refresh(w.repo.id);
  await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(await w.cat.review(w.repo.id, 'example.example-bank', {})), {});
  w.publish([adapterPack('example-bank', { manifest: { version: '1.0.1' }, code: `${adapterPack('example-bank').code}\n// 1.0.1\n`, review: { state: 'unreviewed' } })]);
  const got = plain(await w.cat.refresh(w.repo.id));
  assert.deepEqual(got.updated, [{ id: 'example.example-bank', name: 'Example Bank', from: '1.0.0', to: '1.0.1', unreviewed: true, wasReviewed: true }]);
  const kept = await w.env.community.get('example.example-bank');
  assert.equal(kept.review, 'unreviewed');
  assert.match(kept.source, /\/\/ 1\.0\.1/);
  // Unreviewed after an unreviewed one: said, without "unlike".
  w.publish([adapterPack('example-bank', { manifest: { version: '1.0.2' }, review: { state: 'unreviewed' } })]);
  assert.deepEqual(plain((await w.cat.refresh(w.repo.id)).updated)[0], { id: 'example.example-bank', name: 'Example Bank', from: '1.0.1', to: '1.0.2', unreviewed: true, wasReviewed: false });
});

test("removing a repository answers its host's permission to give back, unless something else still reaches it", async () => {
  const w = await published([adapterPack('example-bank'), recipePack()]);
  const origin = ['https://catalogue.example/*'];
  // Nothing else reaches catalogue.example.
  assert.deepEqual(plain(await w.cat.removeRepository(w.repo.id)), { origins: origin });
  assert.deepEqual(plain(await w.cat.removeRepository('repo-unknown')), { origins: [] });
  // Another repository on the same host.
  const keys = minisignKeys();
  const a = await w.cat.addRepository('A', BASE, keys.publicKey);
  await w.cat.addRepository('B', 'https://catalogue.example/other/', keys.publicKey);
  assert.deepEqual(plain(await w.cat.removeRepository(a.id)), { origins: [] });
  // An adapter the extension ships, a local adapter or an added recipe reaching it.
  const only = async () => {
    for (const r of await w.cat.repositories()) await w.cat.removeRepository(r.id);
    return w.cat.addRepository('Example adapters', BASE, w.keys.publicKey);
  };
  let repo = await only();
  assert.deepEqual(plain(await w.cat.removeRepository(repo.id, { 'example.shipped': { manifest: { hosts: ['*.example'] } } })), { origins: [] });
  repo = await only();
  const pack = adapterPack('example-bank', { manifest: { hosts: [...manifestOf(adapterPack('example-bank')).hosts] } });
  await w.env.community.install(manifestOf(pack), pack.code, {}, manifestOf(pack).hosts, JSON.stringify(manifestOf(pack)));
  w.store['ilconto.adapters']['example.example-bank'].approved.hosts.push('catalogue.example');
  assert.deepEqual(plain(await w.cat.removeRepository(repo.id)), { origins: [] });
  await w.env.community.remove('example.example-bank');
  repo = await only();
  w.store[catalogue.RECIPES] = { 'recipe.catalogue.example': { manifest: { hosts: ['catalogue.example'] } } };
  assert.deepEqual(plain(await w.cat.removeRepository(repo.id)), { origins: [] });
  w.store[catalogue.RECIPES] = {};
  repo = await only();
  assert.deepEqual(plain(await w.cat.removeRepository(repo.id, { 'example.shipped': { manifest: { hosts: ['bank.example'] } } })), { origins: origin });
});

test('in the browser the file sets IlContoCatalogue', () => {
  const realm = inBrowser(['runner/catalogue.js']);
  assert.equal(typeof realm.IlContoCatalogue.createCatalogue, 'function');
});

/** A key change statement (ADR-1182 decision 5) from `old` to `next`, signed by `signer` (the old key's, unless given). */
function keyChangeFiles(base, old, next, { signer = old, statement } = {}) {
  const body = Buffer.from(JSON.stringify(statement || { schema_version: 1, old: old.publicKey, new: next.publicKey, at: '2026-12-01T10:00:00.000Z' }));
  return [[`${base}key-change.json`, body], [`${base}key-change.json.minisig`, Buffer.from(signer.sign(body, { trusted: 'timestamp:1764000000\tfile:key-change.json\thashed' }))]];
}

test("someone's repository: every install and update waits for approval, even one asking nothing new; its entries say whose they are", async () => {
  const w = await published([adapterPack('example-bank'), recipePack()]);
  assert.equal(w.repo.official, false);
  assert.deepEqual(plain(await w.cat.refresh(w.repo.id)), { entries: 2, problems: [], updated: [] });
  const bank = plain(await w.cat.entries()).find((e) => e.id === 'example.example-bank');
  assert.deepEqual(bank.repository, { id: w.repo.id, name: 'Example adapters', url: BASE, keyId: w.keys.keyId, official: false });
  await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(await w.cat.review(w.repo.id, 'example.example-bank', {})), {});
  const kept = await w.env.community.get('example.example-bank');
  assert.deepEqual([kept.catalogue.keyId, kept.catalogue.official], [w.keys.keyId, false]);
  // 1.0.1 asks for nothing new: it still waits for the person's approval.
  w.publish([adapterPack('example-bank', { manifest: { version: '1.0.1' } }), recipePack()]);
  assert.deepEqual(plain((await w.cat.refresh(w.repo.id)).updated), []);
  assert.equal((await w.env.community.get('example.example-bank')).catalogue.version, '1.0.0');
  const waiting = plain(await w.cat.waiting());
  assert.deepEqual(waiting.map((u) => [u.id, u.version, u.installed, u.official]), [['example.example-bank', '1.0.1', '1.0.0', false]]);
  assert.equal(catalogue.isWider(waiting[0].added), false, 'it adds nothing');
  const review = plain(await w.cat.review(w.repo.id, 'example.example-bank', {}));
  assert.deepEqual([review.update.version, review.key_change, review.repository.official], ['1.0.0', null, false]);
  await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(review), {});
  assert.equal((await w.env.community.get('example.example-bank')).catalogue.version, '1.0.1');
});

test("someone's repository never takes a bundled id, nor one an earlier repository lists or an adapter of the person's holds", async () => {
  const w = await published([adapterPack('example-bank'), recipePack()]);
  await w.cat.refresh(w.repo.id);
  const keys2 = minisignKeys();
  const later = await w.cat.addRepository('Later adapters', 'https://later.example/', keys2.publicKey);
  for (const [url, body] of repositoryFiles('https://later.example/', keys2, [adapterPack('example-bank'), adapterPack('example-broker'), adapterPack('example-store'), recipePack()]).files) w.served.files.set(url, body);
  await w.cat.refresh(later.id);
  const store = adapterPack('example-store');
  // Its `known` approved with its domains (ADR-1329).
  await w.env.community.install(manifestOf(store), store.code, {}, [...manifestOf(store).hosts, 'known receipts', 'known item_details'], JSON.stringify(manifestOf(store)));
  const bundled = { 'example.example-broker': {} };
  const clashes = Object.fromEntries(plain(await w.cat.entries(bundled)).filter((e) => e.repository.id === later.id).map((e) => [e.id, e.clash]));
  assert.deepEqual(clashes, {
    'example.example-bank': { kind: 'repository', name: 'Example adapters' },
    'example.example-broker': { kind: 'bundled' },
    'example.example-store': { kind: 'local' },
    'recipe.bank.example': { kind: 'repository', name: 'Example adapters' },
  });
  // The earlier repository's own entries clash with nothing.
  assert.ok(plain(await w.cat.entries(bundled)).filter((e) => e.repository.id === w.repo.id).every((e) => e.clash === null));
  for (const [id, why] of [['example.example-bank', /Example adapters already lists example\.example-bank/], ['example.example-store', /a site script of yours already has the id example\.example-store/], ['recipe.bank.example', /Example adapters/]]) {
    await assert.rejects(w.cat.review(later.id, id, {}), (e) => e.code === 'entry_clash' && why.test(e.message), id);
    await assert.rejects(w.cat.install(later.id, id, { version: '1.0.0', sha256: 'x', hosts: [] }, {}, true), (e) => e.code === 'entry_clash', id);
  }
  // Added from the earlier repository, it is that one's; removed, the later one may offer it (as a replacement, confirmed).
  await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(await w.cat.review(w.repo.id, 'example.example-bank', {})), {});
  await w.cat.removeRepository(w.repo.id);
  const review = plain(await w.cat.review(later.id, 'example.example-bank', {}));
  assert.equal(review.replaces, 'the one from Example adapters');
  await w.cat.install(later.id, 'example.example-bank', approvedOf(review), {}, true);
  assert.equal((await w.env.community.get('example.example-bank')).catalogue.repository, later.id);
});

test("a repository's key change: signed by the old key it is followed and said at the next update; unsigned, nothing from it is used until it is added again", async () => {
  const w = await published([adapterPack('example-bank')]);
  await w.cat.refresh(w.repo.id);
  await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(await w.cat.review(w.repo.id, 'example.example-bank', {})), {});
  const next = minisignKeys();
  // The new key signs the index, the old one the statement beside it.
  const made = repositoryFiles(BASE, next, [adapterPack('example-bank', { manifest: { version: '1.0.1' } })]);
  w.served.files = new Map([...made.files, ...keyChangeFiles(BASE, w.keys, next)]);
  assert.equal((await w.cat.refresh(w.repo.id)).entries, 1);
  const [repo] = plain(await w.cat.repositories());
  assert.deepEqual([repo.keyId, repo.keyChange, repo.broken], [next.keyId, { from: w.keys.keyId, to: next.keyId, at: '2026-12-01T10:00:00.000Z' }, null]);
  const review = plain(await w.cat.review(w.repo.id, 'example.example-bank', {}));
  assert.deepEqual(review.key_change, { from: w.keys.keyId, to: next.keyId });
  assert.equal(review.repository.keyId, next.keyId);
  await w.cat.install(w.repo.id, 'example.example-bank', approvedOf(review), {});
  assert.equal((await w.env.community.get('example.example-bank')).catalogue.keyId, next.keyId);
  assert.equal((await w.cat.refresh(w.repo.id)).entries, 1, 'the new key is the repository\'s now');

  // Statements that don't hold: not the old key's signature, another old key, a new key that doesn't sign the index, not JSON.
  const stranger = minisignKeys();
  const theirs = repositoryFiles(BASE, stranger, [adapterPack('example-bank', { manifest: { version: '1.0.2' } })]).files;
  const bad = [
    keyChangeFiles(BASE, next, stranger, { signer: stranger }),
    keyChangeFiles(BASE, next, stranger, { statement: { schema_version: 1, old: w.keys.publicKey, new: stranger.publicKey } }),
    keyChangeFiles(BASE, next, minisignKeys()),
    keyChangeFiles(BASE, next, stranger, { statement: { schema_version: 2, old: next.publicKey, new: stranger.publicKey } }),
  ];
  for (const files of bad) {
    w.served.files = new Map([...theirs, ...files]);
    await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'key_changed' && /key changed or its files were altered: nothing from it is used/.test(e.message));
    assert.ok(plain(await w.cat.repositories())[0].broken, 'marked');
    assert.deepEqual(plain(await w.cat.entries()), [], 'nothing from it is offered');
  }
  // No statement at all: the same. Its files fixed, it is read again.
  w.served.files = new Map(theirs);
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'key_changed');
  w.served.files = repositoryFiles(BASE, next, [adapterPack('example-bank', { manifest: { version: '1.0.2' } })]).files;
  assert.equal((await w.cat.refresh(w.repo.id)).entries, 1);
  assert.equal(plain(await w.cat.repositories())[0].broken, null);
  // Added again with the stranger's key: a new repository, its adapters waiting for approval again.
  w.served.files = new Map(theirs);
  await assert.rejects(w.cat.refresh(w.repo.id), (e) => e.code === 'key_changed');
  await assert.rejects(w.cat.readdRepository(w.repo.id, 'not a key'), (e) => e.code === 'repository_invalid');
  const again = plain(await w.cat.readdRepository(w.repo.id, stranger.publicKey));
  assert.notEqual(again.id, w.repo.id);
  assert.deepEqual([again.name, again.url, again.keyId], ['Example adapters', BASE, stranger.keyId]);
  assert.equal((await w.cat.refresh(again.id)).entries, 1);
  const fresh = plain(await w.cat.review(again.id, 'example.example-bank', {}));
  assert.equal(fresh.replaces, 'the one from Example adapters', 'its adapters wait for approval again');
});

test('"Works for me" (ADR-1184): the feedback address someone\'s index names, prefilled with the id and version only', async () => {
  assert.equal(catalogue.worksForMe('https://github.com/alice/adapters/issues', 'alice.bank', '1.2.0'),
    'https://github.com/alice/adapters/issues/new?title=Works+for+me%3A+alice.bank+1.2.0&body=alice.bank+1.2.0');
  const built = new URL(catalogue.worksForMe('https://github.com/alice/adapters/issues/', 'alice.bank', '1.2.0'));
  assert.deepEqual([...built.searchParams.keys()], ['title', 'body'], 'nothing else');
  assert.equal(catalogue.worksForMe('https://tracker.example/adapters', 'alice.bank', '1.2.0'), 'https://tracker.example/adapters', 'any other tracker as it is');
  assert.equal(catalogue.worksForMe('https://github.com/alice/adapters/issues?q=x', 'a.b', '1.0.0'), 'https://github.com/alice/adapters/issues?q=x');
  assert.equal(catalogue.worksForMe('http://github.com/alice/adapters/issues', 'a.b', '1.0.0'), null);
  assert.equal(catalogue.worksForMe('not a url', 'a.b', '1.0.0'), null);

  const feedback = 'https://github.com/alice/adapters/issues';
  const w = await published([adapterPack('example-bank'), recipePack()]);
  w.publish([adapterPack('example-bank'), recipePack()], { indexOver: (i) => ({ ...i, feedback }) });
  await w.cat.refresh(w.repo.id);
  assert.ok(plain(await w.cat.entries()).every((e) => e.feedback === feedback));
  for (const id of ['example.example-bank', 'recipe.bank.example']) await w.cat.install(w.repo.id, id, approvedOf(await w.cat.review(w.repo.id, id, {})), {});
  const bank = await w.env.community.get('example.example-bank');
  assert.equal(await w.cat.worksFor(bank), catalogue.worksForMe(feedback, 'example.example-bank', '1.0.0'));
  assert.equal(await w.cat.worksFor(await w.cat.recipe('recipe.bank.example')), catalogue.worksForMe(feedback, 'recipe.bank.example', '2026.11.0'));
  assert.equal(await w.cat.worksFor({ manifest: {} }), null, 'a local adapter');
  assert.equal(await w.cat.worksFor(null), null);
  // "Report it" of a site that changed (S11 of 2026-12-17): the same address, its own title, nothing else.
  assert.equal(catalogue.siteChangedReport(feedback, 'alice.bank', '1.2.0'), 'https://github.com/alice/adapters/issues/new?title=Site+changed%3A+alice.bank+1.2.0&body=alice.bank+1.2.0');
  assert.equal(await w.cat.reportFor(bank), catalogue.siteChangedReport(feedback, 'example.example-bank', '1.0.0'));
  assert.equal(await w.cat.reportFor({ manifest: {} }), null, 'a local adapter: none');
  // An index without one, or an address that isn't https: no button.
  w.publish([adapterPack('example-bank')], { indexOver: (i) => ({ ...i, feedback: 'http://tracker.example/' }) });
  await w.cat.refresh(w.repo.id);
  assert.equal(await w.cat.worksFor(bank), null);
  await w.cat.removeRepository(w.repo.id);
  assert.equal(await w.cat.worksFor(bank), null, 'its repository gone');
  // Il Conto's own catalogue: no "Works for me" (it is reviewed by Il Conto).
  const official = await published([adapterPack('example-bank')], minisignKeys(), { official: true });
  official.publish([adapterPack('example-bank')], { indexOver: (i) => ({ ...i, feedback }) });
  await official.cat.refresh(official.repo.id);
  await official.cat.install(official.repo.id, 'example.example-bank', approvedOf(await official.cat.review(official.repo.id, 'example.example-bank', {})), {});
  assert.equal(await official.cat.worksFor(await official.env.community.get('example.example-bank')), null);
});

test("Il Conto's own catalogue's keys may come from a function, read once (the background's, from Submit's target); one that fails names none", async () => {
  const keys = minisignKeys();
  let asked = 0;
  const w = world({ official: async () => { asked += 1; return [keys.publicKey]; } });
  assert.equal((await w.cat.addRepository('Il Conto', BASE, keys.publicKey)).official, true);
  assert.deepEqual((await w.cat.repositories()).map((r) => r.official), [true]);
  assert.equal(asked, 1, 'read once');
  const failing = world({ official: async () => { throw new Error('no file'); } });
  assert.equal((await failing.cat.addRepository('Il Conto', BASE, keys.publicKey)).official, false);
});
