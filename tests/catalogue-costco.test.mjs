// The extension's real Costco adapter from its own signed catalogue, through
// Il Conto (Il Conto's ADR-1015 and ADR-0980): Il Conto keeps no real bank's
// or store's adapter, not even as test data, so the check that this
// catalogue's Costco installs and imports there is the extension's, run on
// the Il Conto it pins.
//
// - Always: the catalogue as the release builds it (scripts/build-catalogue.mjs,
//   signed here with the rsign fixture key), read back by the extension's own
//   catalogue with the release's public key; Costco installed from it as a
//   catalogue adapter (in a build that doesn't bundle it), its code the
//   signed pack's; that installed code run on the synthetic pages its pack
//   carries, on Il Conto's pinned runtime (the one Il Conto's remote browser
//   runs, ADR-1043), which holds every request to Il Conto's read-only rules:
//   its orders API's GraphQL queries pass (the manifest's one GraphQL write,
//   judged by host and query, Il Conto's ADR-1015 decision 8), a mutation
//   there is refused, and it reads what its pack's expected.json holds, a
//   valid `ilconto.receipts` file.
// - With ILCONTO_BIN (Il Conto's release binary, tests/browser/ilconto.mjs):
//   that installed adapter uploaded to Il Conto as an adapter package is
//   taken (its manifest held to Il Conto's own read-only rules), approved and
//   switched on; its receipts sent through the extension's own Il Conto
//   client (the device grant, the receipts import) with the catalogue's
//   provenance are Il Conto's, as reviewed; the page's token is nowhere in
//   Il Conto's data directory.
//
// Not run here: Il Conto's Rust verifier fetching this catalogue and its
// remote browser running Costco (it fetches catalogues only over https from
// public addresses, and needs its sandbox). Il Conto runs both on a
// synthetic catalogue built by this same builder (its
// scripts/example-catalogue.sh, `extension_catalogue` and `catalogue_store`).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { blake2b } from '@noble/hashes/blake2.js';
import { getDomain } from 'tldts';
import { strToU8 } from 'fflate';
import { createTar } from 'nanotar';

import * as cat from '../scripts/build-catalogue.mjs';
import { load, plain, ROOT } from './helpers/runner.mjs';
import { Site, expectedOf, run, runtime } from './helpers/harness-x4.mjs';
import { realIlConto } from './browser/ilconto.mjs';

const catalogue = load('runner/catalogue.js');
const community = load('runner/community.js');
const guardModule = load('runner/guard.js');
const minisign = load('runner/minisign.js');
const page = load('runner/catalogue-page.js');
const server = load('runner/ilconto.js');
const contextRuntime = load('tests/helpers/ilconto-runtime.cjs');

const ID = 'ilconto.costco';
const BASE = 'https://catalogue.example/ilconto-extension/';
const RSIGN = path.join(ROOT, 'tests/fixtures/catalogue/rsign-key');
const SECONDS = 1795700000;

const temps = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-catalogue-costco-'));
  temps.push(dir);
  return dir;
};
after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/** The extension's catalogue and adapters over fakes, the files of `dir` served at BASE. */
function served(dir) {
  const files = new Map();
  for (const f of fs.readdirSync(dir, { recursive: true })) {
    const full = path.join(dir, f);
    if (fs.statSync(full).isFile()) files.set(new URL(f.split(path.sep).join('/'), BASE).href, fs.readFileSync(full));
  }
  const store = {};
  const env = {
    api: { storage: { local: { get: async (key) => ({ [key]: structuredClone(store[key]) }), set: async (values) => Object.assign(store, structuredClone(values)) } } },
    runtime: contextRuntime,
    recipes: contextRuntime.recipes,
    minisign,
    crypto: { subtle: globalThis.crypto.subtle, blake2b },
    sha256: async (bytes) => sha256(bytes),
    now: () => '2026-11-28T12:00:00.000Z',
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
  return { env, cat: catalogue.createCatalogue(env) };
}

/** The pack's synthetic pages written out, as its harness reads them: an adapter `run` takes. */
function installedAdapter(installed, pack) {
  const dir = temp();
  for (const [name, text] of Object.entries(pack.fixtures)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const setup = JSON.parse(pack.fixtures['harness.json']);
  const pages = path.resolve(dir, setup.pages);
  return {
    dir,
    file: `catalogue:${ID}/adapter.js`,
    manifest: runtime.readManifest(installed.manifest),
    source: installed.source,
    setup: { ...setup, pages },
    site: new Site(pages),
    expected: JSON.parse(pack.fixtures['expected.json']),
  };
}

/** Costco from the catalogue: built, verified, installed; its pack, the installed record and its run. */
let made;
async function fromCatalogue() {
  if (made) return made;
  const out = path.join(temp(), 'catalogue');
  const key = cat.readSecretKey(fs.readFileSync(path.join(RSIGN, 'test.key'), 'utf8'));
  const built = cat.build({ out, key, maintainers: ['il-conto-contributors'], reviewers: ['il-conto-contributors'], sourceRepository: 'https://forge.example/ilconto/ilconto-extension', seconds: SECONDS });
  const w = served(out);
  const repo = await w.cat.addRepository("Il Conto's extension", BASE, fs.readFileSync(path.join(RSIGN, 'test.pub'), 'utf8'));
  const refreshed = plain(await w.cat.refresh(repo.id));
  const review = plain(await w.cat.review(repo.id, ID, {}));
  // Its domains and the third party its sign-in needs (ThreatMetrix), as the person approves them.
  await w.cat.install(repo.id, ID, { ...review.approve, hosts: [...review.hosts, ...review.grants] }, {});
  const installed = await w.env.community.get(ID);
  const pack = built.packs[ID];
  const adapter = installedAdapter(installed, pack);
  made = { built, refreshed, review, installed, pack, adapter, report: await run(adapter) };
  return made;
}

test("Costco installs from the extension's signed catalogue, its code the signed pack's", async () => {
  const { built, refreshed, review, installed, pack } = await fromCatalogue();
  assert.deepEqual(refreshed, { entries: built.index.packs.length, problems: [], updated: [] });
  const listed = built.index.packs.find((p) => p.id === ID);
  assert.deepEqual(review.approve, { version: pack.version, sha256: listed.sha256 });
  assert.equal(installed.source, pack.code);
  assert.equal(sha256(Buffer.from(installed.source)), pack.sha256);
  assert.deepEqual(installed.manifest, JSON.parse(pack.manifest));
  // adapter.json kept as the pack's bytes, which are the bundled file's (Il Conto's ADR-1357).
  assert.equal(installed.json, pack.manifest);
  assert.equal(installed.catalogue.version, pack.version);
  assert.deepEqual(pack.review, { state: 'reviewed', reviewers: ['il-conto-contributors'] });
});

test("installed, it runs on Il Conto's runtime within its read-only rules and reads what its pack expects", async () => {
  const { adapter, report } = await fromCatalogue();
  // Its one write: the orders API, by GraphQL queries alone, judged by host and query.
  const gql = adapter.manifest.writes.find((w) => w.graphql);
  assert.equal(gql.url, 'https://ecom-api.costco.com/ebusiness/order/v1/orders/graphql');
  assert.deepEqual(expectedOf(report), adapter.expected);
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(report.result.refusals, []);
  assert.deepEqual(report.requests.filter((r) => r.blocked), []);
  const posts = report.requests.filter((r) => r.method === 'POST');
  assert.ok(posts.length > 0);
  for (const r of posts) {
    assert.equal(r.url, gql.url);
    assert.equal(r.status, 200);
    assert.match(JSON.parse(r.body).query, /^\s*query\b/);
  }
  // A mutation to the same URL is refused by the same rules, before it is sent.
  const mutation = adapter.source.replace(/query\s+receiptsWithCounts/, 'mutation receiptsWithCounts');
  assert.notEqual(mutation, adapter.source);
  const refused = await run({ ...adapter, source: mutation });
  assert.notEqual(refused.result.outcome, 'complete');
  assert.ok(refused.result.refusals.some((r) => r.code === 'graphql_mutation'), JSON.stringify(refused.result));
  assert.equal(refused.requests.filter((r) => r.method === 'POST').length, 0);
  // Its receipts make a valid `ilconto.receipts` file (the runtime throws on one that isn't).
  const file = runtime.receiptsFile('costco.ca', report.outputs.receipts, '2026-11-20T12:00:00-05:00');
  assert.equal(file.receipts.length, adapter.expected.outputs.receipts.length);
});

const BIN = process.env.ILCONTO_BIN;

test('Il Conto takes it: the adapter uploaded and approved, its receipts imported as reviewed, its page token kept nowhere', { skip: BIN ? false : 'set ILCONTO_BIN to Il Conto\'s release binary' }, async () => {
  const { installed, pack, report } = await fromCatalogue();
  const ilconto = await realIlConto(BIN);
  try {
    // The installed adapter as Il Conto's adapter package (adapter.json, adapter.js, SHA256SUMS).
    const json = installed.json;
    const sums = globalThis.IlContoPacks.packageList(sha256(Buffer.from(installed.source)), sha256(Buffer.from(json)));
    assert.equal(sha256(Buffer.from(sums)), pack.package_sha256);
    const tar = page.packageOf({ 'adapter.json': json, 'adapter.js': installed.source, SHA256SUMS: sums }, { createTar, strToU8 });
    const form = new FormData();
    form.append('file', new Blob([tar]), `${ID}.ilconto-adapter`);
    const uploaded = await ilconto.upload('/api/v1/admin/plugins', form);
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    const approved = await ilconto.api('PUT', `/api/v1/admin/plugins/${ID}/grant`, { version: pack.version });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const on = await ilconto.api('PUT', `/api/v1/admin/plugins/${ID}/enabled`, { enabled: true });
    assert.ok(on.status >= 200 && on.status < 300, JSON.stringify(on.body));

    // Linked as the extension links (the device grant), its receipts sent as the extension sends them.
    const local = {};
    const session = {};
    const area = (store) => ({
      get: async (key) => ({ [key]: store[key] }),
      set: async (values) => Object.assign(store, values),
      remove: async (key) => { delete store[key]; },
    });
    const client = server.createServer({
      fetch: (url, init) => fetch(url, init),
      local: area(local),
      session: area(session),
      permitted: async () => true,
      busy: () => false,
      now: () => Date.now(),
      randomUUID: () => crypto.randomUUID(),
      platform: async () => ({ os: process.platform }),
    });
    const started = await client.connect(ilconto.url);
    await ilconto.approve(started.user_code);
    assert.deepEqual(await client.poll(), { status: 'connected' });
    const receipts = report.outputs.receipts;
    const file = runtime.receiptsFile('costco.ca', receipts, '2026-11-20T12:00:00-05:00');
    const imported = await client.receipts(JSON.stringify(file), {
      run_source: 'extension',
      adapter_id: ID,
      adapter_name: installed.manifest.name,
      adapter_version: pack.version,
      adapter_review: pack.review.state,
    });
    assert.equal(imported.added, receipts.length, JSON.stringify(imported));

    const listed = await ilconto.api('GET', '/api/v1/receipts');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.length, receipts.length);
    const runs = await ilconto.api('GET', '/api/v1/imports');
    const receiptRun = runs.body.find((r) => r.kind === 'receipts');
    assert.ok(receiptRun, JSON.stringify(runs.body));
    assert.equal(receiptRun.provenance.adapter_id, ID);
    assert.equal(receiptRun.provenance.review, 'reviewed');

    // The page's token and client id, which the adapter read from its storage, are kept nowhere.
    const secrets = Object.values(JSON.parse(pack.fixtures['harness.json']).page.local_storage);
    for (const f of fs.readdirSync(ilconto.dataDir, { recursive: true })) {
      const full = path.join(ilconto.dataDir, f);
      if (!fs.statSync(full).isFile()) continue;
      const bytes = fs.readFileSync(full);
      for (const secret of secrets) assert.equal(bytes.indexOf(secret), -1, `${f} holds the page's ${secret.slice(0, 12)}...`);
    }
  } finally {
    await ilconto.close();
  }
});
