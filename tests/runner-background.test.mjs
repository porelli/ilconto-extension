// The runner's side of the background (runner/background.js) and local
// adapters' store (runner/community.js), over fakes of both browsers' APIs.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import fs from 'node:fs';
import path from 'node:path';

import { blake2b } from '@noble/hashes/blake2.js';
import { getDomain } from 'tldts';

import { event, inBrowser, load, plain, port, ROOT, tick } from './helpers/runner.mjs';
import { pages } from './helpers/source-pages.mjs';
import { adapterPack, minisignKeys, recipePack, repositoryFiles } from './helpers/catalogue.mjs';
import { makePdf, pdfjs } from './helpers/pdf.mjs';

const background = load('runner/background.js');
const community = load('runner/community.js');
const guardModule = load('runner/guard.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const MANIFEST = {
  manifest_version: 1,
  id: 'local.bank',
  name: 'Local Bank',
  version: '1.0.0',
  license: 'MIT',
  maintainer: { name: 'Someone' },
  institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
  hosts: ['bank.example'],
  outputs: ['accounts'],
  capabilities: { page_script: true, capture_header: { headers: ['authorization'], hosts: ['bank.example'] }, read_storage: { keys: ['k'] }, download: true },
  writes: [{ method: 'POST', url: 'https://bank.example/graphql' }],
};

/** One browser's APIs, faked: `firefox` gives Firefox's (MV2, getBrowserInfo), else Chrome's (MV3). */
function browserApis(firefox, over = {}) {
  const calls = [];
  const store = {};
  const session = {};
  const tabsUpdated = event();
  const open = [{ id: 1, url: 'https://bank.example/accounts' }, { id: 2, url: 'https://elsewhere.example/' }, { id: 3, url: 'about:blank' }];
  const setting = (value) => ({ get: async () => ({ value, levelOfControl: 'controllable_by_this_extension' }), set: async () => {}, clear: async () => {} });
  const badge = [];
  const action = { badge, setBadgeText: async (d) => badge.push(['text', d]), setTitle: async (d) => badge.push(['title', d]) };
  const api = {
    calls,
    open,
    store,
    runtime: {
      id: 'ext',
      getManifest: () => ({ manifest_version: firefox ? 2 : 3 }),
      getURL: (f) => `${firefox ? 'moz' : 'chrome'}-extension://ext/${f}`,
      onConnect: event(),
      onMessage: event(),
      ...(firefox ? { getBrowserInfo: async () => ({ name: 'Firefox', version: '999.0', vendor: 'Mozilla', buildID: '1' }) } : {}),
      getPlatformInfo: async () => ({ os: 'linux', arch: 'x86-64' }),
    },
    tabs: {
      onUpdated: tabsUpdated,
      onRemoved: event(),
      onCreated: event(),
      onActivated: event(),
      get: async (tabId) => ({ id: tabId, status: 'complete', url: (open.find((t) => t.id === tabId) || { url: 'https://bank.example/accounts' }).url }),
      query: async () => open.map((t) => ({ ...t })),
      duplicate: async (tabId) => { calls.push(['duplicate', tabId]); open.push({ id: 60, url: 'https://bank.example/accounts' }); return { id: 60 }; },
      update: async (tabId, details) => {
        calls.push(['update', tabId, details]);
        const tab = open.find((t) => t.id === tabId);
        if (details.url === undefined) return { ...tab, windowId: 1 };
        tab.url = details.url;
        setTimeout(() => tabsUpdated.fire(tabId, { status: 'complete' }, { id: tabId, status: 'complete', url: details.url }));
        return { ...tab, windowId: 1 };
      },
      remove: async (tabId) => { calls.push(['remove', tabId]); open.splice(open.findIndex((t) => t.id === tabId), 1); },
      reload: async (tabId) => {
        calls.push(['reload', tabId]);
        setTimeout(() => {
          tabsUpdated.fire(tabId + 1, { status: 'loading' });
          tabsUpdated.fire(tabId, { status: 'complete' });
          tabsUpdated.fire(tabId, { status: 'loading' });
          tabsUpdated.fire(tabId, { status: 'complete' });
        });
      },
      sendMessage: async (tabId, m, options) => { calls.push(['send', tabId, m, options]); return { ok: true }; },
      executeScript: async (tabId, details) => calls.push(['executeScript', tabId, details]),
      create: async (details) => { calls.push(['create', details]); open.push({ id: 61, url: details.url }); return { id: 61 }; },
    },
    scripting: {
      executeScript: async (details) => calls.push(['scripting', details]),
    },
    windows: { update: async (windowId, details) => calls.push(['window', windowId, details]) },
    alarms: { onAlarm: event(), create: (name, d) => calls.push(['alarm', name, d]), clear: async (name) => calls.push(['alarm-clear', name]) },
    privacy: { network: { webRTCIPHandlingPolicy: setting('default'), peerConnectionEnabled: setting(true), networkPredictionEnabled: setting(true) } },
    webRequest: { onErrorOccurred: event(), onBeforeRequest: event(), onBeforeSendHeaders: event(), onSendHeaders: event(), onResponseStarted: event(), onBeforeRedirect: event() },
    ...(firefox ? { browserAction: action } : { action }),
    permissions: { contains: async ({ origins }) => origins.every((o) => o.includes('.example')) },
    storage: {
      local: { get: async (key) => ({ [key]: store[key] }), set: async (values) => Object.assign(store, structuredClone(values)) },
      session: { get: async (key) => ({ [key]: session[key] }), set: async (values) => Object.assign(session, structuredClone(values)) },
    },
    declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
    offscreen: {
      open: false,
      hasDocument: async () => api.offscreen.open,
      createDocument: async (d) => { calls.push(['offscreen', d]); api.offscreen.open = true; },
      closeDocument: async () => { calls.push(['offscreen-closed']); api.offscreen.open = false; },
    },
    userScripts: firefox
      ? { register: async (o) => { calls.push(['register', o]); return { unregister: async () => calls.push(['unregister']) }; } }
      : {
        getScripts: async () => [],
        configureWorld: async (o) => calls.push(['configureWorld', o]),
        resetWorldConfiguration: async (id) => calls.push(['resetWorld', id]),
        execute: async (o) => { calls.push(['execute', o]); return [{ result: o.world === 'MAIN' ? 'page said' : undefined }]; },
      },
    ...over,
  };
  return api;
}

function rootFor(firefox, over = {}) {
  const api = browserApis(firefox, over);
  const frames = [];
  const root = {
    IlContoAdapterRuntime: runtime,
    IlContoRecipeAdapter: runtime.recipes,
    IlContoI18n: globalThis.IlContoI18n,
    IlContoGuard: load('runner/guard.js'),
    IlContoActivity: load('runner/activity.js'),
    IlContoCapture: load('runner/capture.js'),
    IlContoRuns: load('runner/runs.js'),
    IlContoCommunity: community,
    IlContoCatalogue: load('runner/catalogue.js'),
    IlContoMinisign: load('runner/minisign.js'),
    IlContoPacks: load('runner/packs.js'),
    IlContoLibs: { blake2b, getDomain },
    IlContoPause: load('runner/pause.js'),
    IlContoPrivacy: load('runner/privacy.js'),
    IlContoSourcePages: pages,
    IlContoServer: load('runner/ilconto.js'),
    IlContoExport: load('runner/export-all.js'),
    IlContoRdap: load('runner/rdap.js'),
    IlContoDraft: load('runner/draft.js'),
    IlContoAi: load('runner/ai.js'),
    IlContoSeen: load('runner/seen.js'),
    IlContoBuilds: load('runner/builds.js'),
    IlContoSubmit: load('runner/submit.js'),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    crypto: globalThis.crypto,
    AbortSignal,
    fetch: async (url) => {
      api.calls.push(['fetch', url]);
      return { json: async () => ({ adapters: { 'test.bundled': { manifest: { ...MANIFEST, id: 'test.bundled' }, file: 'runner/adapters/test.bundled.js', page: null } } }) };
    },
    document: { createElement: () => ({ remove() { this.removed = true; } }), body: { appendChild: (f) => frames.push(f) } },
    frames,
  };
  if (firefox) root.browser = api;
  else root.chrome = api;
  return { root, api };
}

test("the environment over Chrome's APIs", async () => {
  const { root, api } = rootFor(false);
  const env = background.environment(root);
  assert.deepEqual([env.mv3, env.firefox, env.guardEnv.extension], [true, false, 'ext']);
  // The guard's registrable domains are the Public Suffix List's, its private part too (ADR-1002 decision 29).
  assert.deepEqual(['assets.loblaws.ca', 'co.uk', 'x.github.io'].map(env.guardEnv.registrable), ['loblaws.ca', null, 'x.github.io']);
  assert.equal(Object.keys(await env.bundled())[0], 'test.bundled');
  await env.bundled();
  assert.equal(api.calls.filter((c) => c[0] === 'fetch').length, 1, 'read once');
  assert.equal((await env.tab(1)).url, 'https://bank.example/accounts');
  assert.equal(await env.permitted(['https://bank.example/*']), true);
  await env.injectAgent(3);
  assert.deepEqual(api.calls.at(-1), ['scripting', { target: { tabId: 3, frameIds: [0] }, files: ['runner/agent.js'] }]);
  await env.sendAgent(3, { a: 1 });
  assert.deepEqual(api.calls.at(-1), ['send', 3, { a: 1 }, { frameId: 0 }]);
  await env.reloadTab(3);
  // A realm: the offscreen document, one at a time.
  const realm = await env.openRealm('run-1');
  assert.deepEqual(api.calls.at(-1)[1].url, 'runner/realm.html?run=run-1');
  await env.openRealm('run-2');
  assert.equal(api.calls.filter((c) => c[0] === 'offscreen-closed').length, 1);
  await realm.close();
  // A local adapter's world: Chrome's userScripts world of its own.
  env.listenUserWorlds = () => api.calls.push(['listen']);
  const world = await env.userWorld.before({ id: 'run-3', tabId: 3 });
  assert.equal(world.reloaded, false);
  assert.deepEqual(api.calls.at(-1), ['configureWorld', { worldId: 'ilconto-run-3', csp: background.WORLD_CSP, messaging: true }]);
  assert.equal(await env.userWorld.open({ id: 'run-3', tabId: 3 }, world), world);
  const executed = api.calls.at(-1)[1];
  assert.equal(executed.world, 'USER_SCRIPT');
  assert.deepEqual(executed.js.slice(0, 4).map((j) => j.file), background.WORLD_FILES);
  assert.equal(executed.js[4].code, 'IlContoUserWorld.connect(globalThis, "run-3");');
  await world.close();
  assert.deepEqual(api.calls.at(-1), ['resetWorld', 'ilconto-run-3']);
  assert.equal(await env.runInPage(3, '(() => 1)', [2]), 'page said');
  assert.equal(api.calls.at(-1)[1].js[0].code, '((() => 1))(...[2])');
  api.userScripts.execute = async () => [{ error: 'blocked' }];
  await assert.rejects(env.runInPage(3, '(() => 1)', []), /blocked/);
  api.userScripts.execute = async () => [{}];
  assert.equal(await env.runInPage(3, '(() => 1)', []), null);
  assert.equal(await env.userScripts(), 'on');
  assert.match(env.now(), /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(env.nonce().length, 36);
  assert.equal(await env.sha256(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const timer = env.setTimeout(() => {}, 1000);
  env.clearTimeout(timer);
});

test("a run's PDF is read here, by runner/pdf.js with the background's pdf.js and its timers", async () => {
  const { root } = rootFor(false);
  root.IlContoPdf = load('runner/pdf.js');
  root.pdfjsLib = pdfjs();
  const env = background.environment(root);
  const read = await env.readPdf(makePdf([[{ x: 50, y: 50, text: 'Total 1.00' }]]), 'lines');
  assert.deepEqual(plain(read), { pages: [{ page: 1, lines: ['Total 1.00'] }] });
  // Without pdf.js the reader says so.
  delete root.pdfjsLib;
  await assert.rejects(env.readPdf(new Uint8Array(1), 'lines'), { code: 'pdf_unavailable' });
});

test("the environment over Firefox's APIs", async () => {
  const { root, api } = rootFor(true);
  const env = background.environment(root);
  assert.deepEqual([env.mv3, env.firefox, env.runInPage], [false, true, undefined]);
  await env.injectAgent(4);
  assert.deepEqual(api.calls.at(-1), ['executeScript', 4, { file: '/runner/agent.js', frameId: 0 }]);
  const realm = await env.openRealm('run-1');
  assert.equal(root.frames[0].src, 'moz-extension://ext/runner/realm.html?run=run-1');
  await realm.close();
  assert.equal(root.frames[0].removed, true);
  // A local adapter's world: a user script on the tab's origin, the page loaded again for it.
  const world = await env.userWorld.before({ id: 'run-2', tabId: 4 }, { url: 'https://bank.example/accounts' });
  assert.equal(world.reloaded, true);
  const registered = api.calls.find((c) => c[0] === 'register')[1];
  assert.deepEqual(registered.matches, ['https://bank.example/*']);
  assert.deepEqual(registered.scriptMetadata, { ilcontoRun: 'run-2' });
  assert.match(registered.js.at(-1).code, /__ilcontoPost/);
  assert.equal(await env.userWorld.open({}, world), world);
  await world.close();
  assert.equal(api.calls.filter((c) => c[0] === 'unregister').length, 1, 'once');
  assert.equal(await env.userScripts(), 'on');
  // A page that doesn't load again: the script goes, the run fails.
  api.tabs.reload = () => {};
  const timers = [];
  root.setTimeout = (fn) => timers.push(fn);
  const failing = env.userWorld.before({ id: 'run-3', tabId: 4 }, { url: 'https://bank.example/' });
  await tick();
  timers[0]();
  await assert.rejects(failing, /didn't load again/);
  assert.equal(api.calls.filter((c) => c[0] === 'unregister').length, 2);
});

test('the user-script state, as each browser tells it', async () => {
  assert.equal(await community.userScripts({ userScripts: { register() {} } }, true), 'on');
  assert.equal(await community.userScripts({}, true), 'unsupported');
  assert.equal(await community.userScripts({}, false), 'off');
  assert.equal(await community.userScripts({ userScripts: { getScripts: async () => { throw new Error('off'); } } }, false), 'off');
  assert.equal(await community.userScripts({ userScripts: { getScripts: async () => [] } }, false), 'unsupported');
  assert.equal(await community.userScripts({ userScripts: { getScripts: async () => [], execute() {} } }, false), 'on');
});

test('local adapters are kept in local storage, checked, never in place of a shipped one', async () => {
  const { api } = rootFor(false);
  const store = community.createCommunity({ api, runtime, guard: guardModule, guardEnv: { registrable: (host) => getDomain(host, { allowPrivateDomains: true }) }, now: () => '2026-11-24T00:00:00Z' });
  assert.deepEqual(await store.all(), {});
  await assert.rejects(store.install(MANIFEST, 'defineAdapter(() => {})', {}), (e) => e.code === 'approval_missing' && /may reach first: bank\.example/.test(e.message));
  await assert.rejects(store.install(MANIFEST, 'defineAdapter(() => {})', {}, ['other.example']), /bank\.example/);
  assert.equal((await store.review(MANIFEST, {})).update, null);
  assert.equal(await store.install(MANIFEST, 'defineAdapter(() => {})', {}, ['bank.example'], JSON.stringify(MANIFEST)), 'local.bank');
  assert.deepEqual(await store.get('local.bank'), { manifest: MANIFEST, source: 'defineAdapter(() => {})', json: JSON.stringify(MANIFEST), review: 'local', added: '2026-11-24T00:00:00Z', approved: { hosts: ['bank.example'], third_parties: [], known: [], at: '2026-11-24T00:00:00Z' } });
  // An update that adds a domain: shown, and refused until approved.
  const wider = { ...MANIFEST, version: '1.1.0', hosts: ['bank.example', 'api.bank.example'] };
  const review = await store.review(wider, {});
  assert.deepEqual(review.update, { version: '1.0.0', added: ['api.bank.example'] });
  assert.deepEqual(review.hosts, wider.hosts);
  await assert.rejects(store.install(wider, 'x', {}, ['bank.example'], JSON.stringify(wider)), /may reach first: api\.bank\.example/);
  assert.equal(await store.install(wider, 'x', {}, wider.hosts, JSON.stringify(wider)), 'local.bank');
  assert.deepEqual((await store.review(wider, {})).update, { version: '1.1.0', added: [] });
  await assert.rejects(store.review(MANIFEST, { 'local.bank': {} }), /a site script the extension ships/);
  await assert.rejects(store.review({ id: 'x' }, {}), /invalid adapter.json/);
  // A host both in hosts and known_blocked is refused, at review and at install (ADR-1011).
  const both = { ...MANIFEST, known_blocked: [{ host: 'bank.example', note: 'Synthetic, listed twice' }] };
  await assert.rejects(store.review(both, {}), /known_blocked\[0\]\.host: `bank\.example` overlaps hosts/);
  await assert.rejects(store.install(both, 'x', {}, ['bank.example'], JSON.stringify(both)), /known_blocked\[0\]\.host/);
  // So is a known page write that is one of its writes (ADR-1011's amendment of 2026-11-27).
  const declared = { ...MANIFEST, known_page_writes: [{ method: 'POST', url: 'https://bank.example/graphql', note: 'Synthetic, a declared write' }] };
  await assert.rejects(store.review(declared, {}), /known_page_writes\[0\]\.url: is one of writes/);
  assert.equal(await store.get('toString'), undefined);
  await assert.rejects(store.install({ id: 'x' }, 'x', {}), /invalid adapter.json/);
  await assert.rejects(store.install(MANIFEST, '', {}), /adapter.js is empty/);
  await assert.rejects(store.install(MANIFEST, 5, {}), /adapter.js is empty/);
  await assert.rejects(store.install(MANIFEST, 'x'.repeat(community.SOURCE_BYTES + 1), {}), /larger than 1 MiB/);
  await assert.rejects(store.install(MANIFEST, 'x', { 'local.bank': {} }, [], JSON.stringify(MANIFEST)), /a site script the extension ships/);
  // adapter.json's text must read as its manifest, whatever the order of their keys.
  await assert.rejects(store.install(MANIFEST, 'x', {}, ['bank.example']), /adapter\.json's text isn't its manifest/);
  await assert.rejects(store.install(MANIFEST, 'x', {}, ['bank.example'], '{'), /isn't its manifest/);
  const reordered = JSON.stringify(Object.fromEntries(Object.entries(MANIFEST).reverse()));
  assert.equal(await store.install(MANIFEST, 'x', {}, ['bank.example'], reordered), 'local.bank');
  assert.equal((await store.get('local.bank')).json, reordered, 'kept as the person chose it');
  assert.equal(community.canonical({ b: [1, { d: null, c: 'x' }], a: true }), '{"a":true,"b":[1,{"c":"x","d":null}]}');
  await store.remove('local.bank');
  assert.deepEqual(await store.all(), {});
  const summary = community.summary('local.bank', MANIFEST, 'local');
  assert.deepEqual(summary.trust, ['page_script', 'capture_header']);
  assert.deepEqual(summary.reads, ['read_storage', 'download']);
  assert.deepEqual(summary.writes, [{ method: 'POST', url: 'https://bank.example/graphql', graphql: false, refresh: false }]);
  assert.deepEqual(summary.storage, ['k']);
  assert.deepEqual(summary.cookies, []);
  // A page cookie it reads needs trust, and is named (Il Conto's ADR-1246).
  const cookied = community.summary('local.bank', { ...MANIFEST, capabilities: { read_cookie: { names: ['csrftoken'] } } }, 'local');
  assert.deepEqual([cookied.trust, cookied.cookies], [['read_cookie'], ['csrftoken']]);
  assert.equal(summary.review, 'local');
  assert.deepEqual([summary.host_purposes, summary.known_blocked, summary.known_page_writes], [[], [], []]);
  const writing = community.summary('local.bank', { ...MANIFEST, known_page_writes: [{ method: 'POST', url: 'https://bank.example/rb_{id}', note: 'A synthetic beacon, not needed, blocked' }] }, 'local');
  assert.deepEqual(writing.known_page_writes, [{ method: 'POST', url: 'https://bank.example/rb_{id}', note: 'A synthetic beacon, not needed, blocked' }]);
  const told = community.summary('local.bank', { ...MANIFEST, hosts: [{ host: 'bank.example', purpose: 'Its accounts' }], known_blocked: [{ host: 'tracker.example', note: 'A synthetic tracker' }] }, 'local');
  assert.deepEqual([told.hosts, told.host_purposes, told.known_blocked], [['bank.example'], [{ host: 'bank.example', purpose: 'Its accounts' }], [{ host: 'tracker.example', note: 'A synthetic tracker' }]]);
  // Reading the run's PDFs is listed with what it reads.
  assert.deepEqual(community.summary('local.bank', { ...MANIFEST, capabilities: { download: true, pdf: true } }, 'local').reads, ['download', 'pdf']);
  const plainManifest = { ...MANIFEST, capabilities: undefined, writes: undefined };
  assert.deepEqual([community.summary('b', plainManifest, 'bundled').review, community.summary('b', plainManifest, 'bundled').trust], ['shipped', []]);
});

test("a local adapter's third parties (ADR-1002 decision 31) are approved with its domains, each with what it may; one added or let do more waits for approval; a bad one is refused", async () => {
  const { api } = rootFor(false);
  const store = community.createCommunity({ api, runtime, guard: guardModule, guardEnv: { registrable: (host) => getDomain(host, { allowPrivateDomains: true }) }, now: () => '2026-11-29T00:00:00Z' });
  const bot = { domain: 'p11.techlab-cdn.com', purpose: "the site's bot check" };
  const party = { ...MANIFEST, third_parties: [bot] };
  const review = await store.review(party, {});
  assert.deepEqual([review.third_parties, review.grants], [[{ host: 'p11.techlab-cdn.com', purpose: "the site's bot check", may: ['scripts'] }], ['p11.techlab-cdn.com (scripts)']]);
  await assert.rejects(store.install(party, 'x', {}, ['bank.example'], JSON.stringify(party)), (e) => e.code === 'approval_missing' && /p11\.techlab-cdn\.com \(scripts\)/.test(e.message));
  assert.equal(await store.install(party, 'x', {}, ['bank.example', 'p11.techlab-cdn.com (scripts)'], JSON.stringify(party)), 'local.bank');
  assert.deepEqual((await store.get('local.bank')).approved, { hosts: ['bank.example'], third_parties: ['p11.techlab-cdn.com (scripts)'], known: [], at: '2026-11-29T00:00:00Z' });
  // An update adding a third party waits for it.
  const more = { ...party, version: '1.1.0', third_parties: [bot, { domain: 'cdn.cookielaw.org', purpose: "the site's consent banner" }] };
  assert.deepEqual((await store.review(more, {})).update, { version: '1.0.0', added: ['cdn.cookielaw.org (scripts)'] });
  // One that lets a third party do more is new too (its may, once Il Conto's schema has it).
  const kept = await store.get('local.bank');
  assert.deepEqual(community.added(kept, { ...party, third_parties: [{ ...bot, may: ['scripts', 'reads'] }] }), ['p11.techlab-cdn.com (scripts, reads)']);
  assert.deepEqual(community.added(kept, { ...party, third_parties: [{ ...bot, may: ['scripts'] }] }), []);
  assert.deepEqual(community.added({ approved: { hosts: ['bank.example'] } }, party), ['p11.techlab-cdn.com (scripts)'], 'one approved before third parties were');
  assert.deepEqual(community.partyGrants(MANIFEST), []);
  // A public suffix, or a wildcard over one, is refused at review and at install.
  for (const domain of ['github.io', '*.co.uk']) {
    const bad = { ...MANIFEST, third_parties: [{ domain, purpose: 'Synthetic' }] };
    await assert.rejects(store.review(bad, {}), /adapter\.json's third parties: third_parties\[0\]\.domain/);
    await assert.rejects(store.install(bad, 'x', {}, ['bank.example', `${domain} (scripts)`], JSON.stringify(bad)), /third_parties\[0\]\.domain/);
  }
});

test("a local adapter's known (ADR-1329) is approved with its domains: one an update adds waits for approval", async () => {
  const { api } = rootFor(false);
  const store = community.createCommunity({ api, runtime, guard: guardModule, guardEnv: { registrable: (host) => getDomain(host, { allowPrivateDomains: true }) }, now: () => '2026-12-07T00:00:00Z' });
  const knowing = { ...MANIFEST, outputs: ['receipts'], known: ['receipts'] };
  const review = await store.review(knowing, {});
  assert.deepEqual([review.known, review.grants, review.stores], [['receipts'], ['known receipts'], ['Example Bank']]);
  await assert.rejects(store.install(knowing, 'x', {}, ['bank.example'], JSON.stringify(knowing)), (e) => e.code === 'approval_missing' && /known receipts/.test(e.message));
  assert.equal(await store.install(knowing, 'x', {}, ['bank.example', ...review.grants], JSON.stringify(knowing)), 'local.bank');
  assert.deepEqual((await store.get('local.bank')).approved.known, ['known receipts']);
  // An update adding a kind waits for it; one keeping what was approved adds nothing.
  const more = { ...knowing, version: '1.1.0', known: ['receipts', 'item_details'] };
  assert.deepEqual((await store.review(more, {})).update, { version: '1.0.0', added: ['known item_details'] });
  assert.deepEqual((await store.review({ ...knowing, version: '1.1.0' }, {})).update.added, []);
  assert.deepEqual(community.added({ approved: { hosts: ['bank.example'] } }, knowing), ['known receipts'], 'one approved before known was');
  assert.deepEqual([community.knownGrants(MANIFEST), community.summary('b', MANIFEST, 'bundled').known], [[], []]);
});

test('the background listens for runs and the adapters page, from its own pages only', async () => {
  for (const firefox of [false, true]) {
    const { root, api } = rootFor(firefox);
    if (!firefox) api.runtime.onUserScriptConnect = event();
    const installed = background.install(root);
    const ask = (message, sender) => new Promise((resolve) => {
      const back = api.runtime.onMessage.fire(message, sender, resolve);
      if (!back.includes(true)) resolve('no answer');
    });
    const own = { id: 'ext', url: api.runtime.getURL('runner/adapters.html'), tab: { id: 1 } };
    assert.equal(await ask({ action: 'adapters-list' }, { id: 'ext', url: 'https://bank.example/' }), 'no answer');
    assert.equal(await ask({ action: 'adapters-list' }, { id: 'other', url: own.url }), 'no answer');
    assert.equal(await ask({ action: 'toString' }, own), 'no answer');
    assert.equal(await ask(null, own), 'no answer');
    assert.equal(plain(await ask({ action: 'adapter-review', manifest: MANIFEST }, own)).value.update, null);
    assert.equal(plain(await ask({ action: 'adapter-install', manifest: MANIFEST, source: 'defineAdapter(() => {})' }, own)).error.code, 'approval_missing');
    assert.deepEqual(plain(await ask({ action: 'adapter-install', manifest: MANIFEST, source: 'defineAdapter(() => {})', approved: MANIFEST.hosts, json: JSON.stringify(MANIFEST) }, own)), { ok: true, value: 'local.bank' });
    const listed = plain(await ask({ action: 'adapters-list' }, own));
    assert.equal(listed.value.userScripts, 'on');
    assert.deepEqual(listed.value.adapters.map((a) => [a.id, a.origin]), [['test.bundled', 'bundled'], ['local.bank', 'local']]);
    assert.deepEqual(plain(await ask({ action: 'user-scripts-state' }, own)), { ok: true, value: 'on' });
    assert.deepEqual(plain(await ask({ action: 'adapter-remove', id: 'local.bank' }, own)), { ok: true, value: null });
    const refused = plain(await ask({ action: 'adapter-run', tabId: 1, adapter: { kind: 'bundled', id: 'nope' } }, own));
    assert.deepEqual(refused, { ok: false, error: { code: 'adapter_unknown', message: 'no site script nope ships with the extension', word: 'error_no_bundled_adapter', params: { id: 'nope' } } });
    const failed = plain(await ask({ action: 'adapter-install', manifest: {} }, own));
    assert.equal(failed.error.code, 'failed');
    // The build it runs (background/background.js's id), none before its entry said one.
    assert.deepEqual(plain(await ask({ action: 'build-id' }, own)), { ok: true, value: null });
    root.IlContoBuild = '0123456789abcdef';
    assert.deepEqual(plain(await ask({ action: 'build-id' }, own)), { ok: true, value: '0123456789abcdef' });

    // The realm's port, from the realm page only.
    const stranger = port('ilconto-realm');
    api.runtime.onConnect.fire(Object.assign(stranger, { sender: { id: 'ext', url: 'https://bank.example/' } }));
    assert.equal(stranger.disconnected, true);
    const realm = port('ilconto-realm', { id: 'ext', url: api.runtime.getURL('runner/realm.html?run=none') });
    api.runtime.onConnect.fire(realm);
    assert.equal(realm.disconnected, true, 'no run of that id');
    const other = port('other', { id: 'ext' });
    api.runtime.onConnect.fire(other);
    assert.equal(other.disconnected, false, 'not the runner\'s');
    const bare = port('ilconto-realm');
    delete bare.sender;
    api.runtime.onConnect.fire(bare);
    assert.equal(bare.disconnected, true);
    // A local adapter's world: Firefox's from the user-script API, Chrome's from its world.
    const world = port('ilconto-user-world:none', { id: 'ext', tab: { id: 1 }, frameId: 0 });
    const noTab = port('ilconto-user-world:none', { id: 'ext' });
    if (firefox) {
      api.runtime.onConnect.fire(world);
      api.runtime.onConnect.fire(noTab);
    } else {
      api.runtime.onUserScriptConnect.fire(world);
      api.runtime.onUserScriptConnect.fire(noTab);
      const notOurs = port('elsewhere', { tab: { id: 1 } });
      api.runtime.onUserScriptConnect.fire(notOurs);
      assert.equal(notOurs.disconnected, true);
      installed.env.listenUserWorlds();
      assert.equal(api.runtime.onUserScriptConnect.listeners.length, 1, 'listened once');
    }
    assert.equal(world.disconnected, true, 'no run of that id');
    assert.equal(noTab.disconnected, true);
    api.tabs.onRemoved.fire(1);
    api.tabs.onCreated.fire({ id: 5, openerTabId: 1 });
    assert.equal(installed.runner.current, null);
  }
});

test("the export page's actions: the person's Il Conto, their sources, Export all; no run by hand meanwhile", async () => {
  for (const firefox of [false, true]) {
    const { root, api } = rootFor(firefox);
    // Chrome's service worker has userAgentData (brands and more); Firefox's background, none.
    if (!firefox) root.navigator = { userAgentData: { brands: [{ brand: 'Not=A?Brand', version: '24' }, { brand: 'Google Chrome', version: '999' }], platform: 'Linux', mobile: false } };
    const devices = [];
    const opened = [];
    api.tabs.create = async (d) => { opened.push(d); return { id: 62 }; };
    root.fetch = async (url, init) => {
      api.calls.push(['fetch', url, init && init.method]);
      if (url.endsWith('runner/adapters/bundled.json')) return { json: async () => ({ adapters: { 'test.bundled': { manifest: { ...MANIFEST, id: 'test.bundled' }, file: 'runner/adapters/test.bundled.js', page: null } } }) };
      if (url.endsWith('/oauth/device_authorization')) {
        devices.push(Object.fromEntries(new URLSearchParams(init.body)));
        // Given up if Il Conto doesn't answer in time (the browser's timeout signal).
        assert.ok(init.signal instanceof AbortSignal);
        return { ok: true, status: 200, json: async () => ({ device_code: 'd', user_code: 'BCDF-GHJK', verification_uri: 'https://money.example/oauth/device', verification_uri_complete: 'https://money.example/oauth/device?user_code=BCDF-GHJK', expires_in: 600, interval: 5 }) };
      }
      if (url.endsWith('/oauth/token')) return { ok: false, status: 400, json: async () => ({ error: 'authorization_pending' }) };
      return { ok: true, status: 200, json: async () => ({}) };
    };
    api.storage.local.remove = async () => {};
    api.storage.session.remove = async () => {};
    const installed = background.install(root);
    // Its start done (its reads of the sites it supports), so only the connection's requests count below.
    await installed.env.ready;
    await installed.env.browsingStarted;
    const ask = (message) => new Promise((resolve) => {
      api.runtime.onMessage.fire(message, { id: 'ext', url: api.runtime.getURL('runner/export.html') }, (a) => resolve(plain(a)));
    });
    assert.deepEqual((await ask({ action: 'ilconto-state' })).value.connected, false);
    assert.deepEqual((await ask({ action: 'ilconto-connect', url: 'https://money.example' })).value.user_code, 'BCDF-GHJK');
    assert.deepEqual((await ask({ action: 'ilconto-poll' })).value, { status: 'pending', interval: 5 });
    // This installation's id (the browser's own randomUUID, kept) and its name: the browser's and the system's, no version.
    assert.equal(devices[0].installation_name, firefox ? 'Firefox on Linux' : 'Chrome on Linux');
    assert.match(devices[0].installation_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(api.store['ilconto.installation'], devices[0].installation_id);
    // While an adapter runs, the connection asks nothing of the instance (the guard would block it).
    const fetched = api.calls.filter((c) => c[0] === 'fetch').length;
    const idle = Object.getOwnPropertyDescriptor(installed.runner, 'current');
    Object.defineProperty(installed.runner, 'current', { value: {}, configurable: true });
    assert.deepEqual((await ask({ action: 'ilconto-poll' })).value, { status: 'pending', interval: 5 });
    assert.equal((await ask({ action: 'ilconto-connect', url: 'https://money.example' })).error.code, 'busy');
    assert.equal(api.calls.filter((c) => c[0] === 'fetch').length, fetched);
    Object.defineProperty(installed.runner, 'current', idle);
    assert.equal(installed.runner.current, null);
    assert.deepEqual(await ask({ action: 'ilconto-disconnect' }), { ok: true, value: null });
    assert.deepEqual((await ask({ action: 'export-choices' })).value.map((c) => c.id), ['test.bundled']);
    // "Add sources" opened (ADR-1350): why each is ticked, the tabs of the window asked for looked at.
    assert.deepEqual((await ask({ action: 'export-choices', suggest: true, windowId: 1 })).value.map((c) => [c.id, c.why]), [['test.bundled', null]]);
    const added = await ask({ action: 'export-source-add', adapter: { kind: 'bundled', id: 'test.bundled' }, url: 'https://bank.example/accounts' });
    assert.equal(added.value.key, 'bundled:test.bundled');
    assert.equal((await ask({ action: 'export-sources' })).value.length, 1);
    assert.deepEqual((await ask({ action: 'export-source-again', key: 'bundled:test.bundled' })).value.last, { ilconto: null, files: null });
    // "Stop suggesting this" and "Suggest again" (Il Conto's ADR-1353) ask the person's Il Conto: not connected here.
    assert.equal((await ask({ action: 'export-adapter-stop', id: 'test.bundled' })).error.code, 'not_connected');
    assert.equal((await ask({ action: 'export-adapter-again', id: 'test.bundled' })).error.code, 'not_connected');
    assert.equal((await ask({ action: 'export-state' })).value.running, false);
    assert.equal((await ask({ action: 'export-files', key: 'bundled:test.bundled' })).error.code, 'no_files');
    assert.equal((await ask({ action: 'export-file-part', key: 'bundled:test.bundled', index: 0, part: 0 })).error.code, 'no_files');
    assert.deepEqual(await ask({ action: 'export-files-saved', key: 'bundled:test.bundled', started_at: null }), { ok: true, value: null });
    assert.deepEqual(await ask({ action: 'export-sign-in', key: 'bundled:test.bundled' }), { ok: true, value: null });
    assert.deepEqual(opened, [{ url: 'https://bank.example/accounts', active: true }]);
    // "On this site" (ADR-1002 decision 28): what serves the tab, the last run of one that isn't a source from this browser's runs.
    const here = (await ask({ action: 'export-here-state', tabId: 4 })).value;
    assert.deepEqual([here.tabId, here.url, here.host, here.adapters.map((a) => [a.id, a.source])], [4, 'https://bank.example/accounts', 'bank.example', [['test.bundled', true]]]);
    await ask({ action: 'export-source-remove', key: 'bundled:test.bundled' });
    api.store[installed.env.activity.KEY] = { latest: 'test.bundled', runs: { 'test.bundled': { ended: '2026-11-28T10:00:00.000Z', outcome: { outcome: 'partial', reason: null } } } };
    assert.deepEqual((await ask({ action: 'export-here-state', tabId: 4 })).value.adapters[0].last_run, { at: '2026-11-28T10:00:00.000Z', outcome: 'partial', reason: null });
    api.store[installed.env.activity.KEY] = { latest: 'test.bundled', runs: { 'test.bundled': { ended: null, outcome: null } } };
    assert.equal((await ask({ action: 'export-here-state', tabId: 4 })).value.adapters[0].last_run, null, 'a run still going says nothing yet');
    delete api.store[installed.env.activity.KEY];
    const tabOf = api.tabs.get;
    api.tabs.get = async () => { throw new Error('No tab with id: 4'); };
    assert.deepEqual((await ask({ action: 'export-here-state', tabId: 4 })).value, { tabId: null, url: null, host: null, adapters: [], ai: false, fixes: [] });
    assert.equal((await ask({ action: 'export-here', tabId: 4, adapter: { kind: 'bundled', id: 'test.bundled' }, files: true })).error.code, 'tab_gone');
    api.tabs.get = tabOf;
    const asked = [];
    const startOf = installed.env.exporter.start;
    installed.env.exporter.start = async (m) => { asked.push(m); return { running: true }; };
    assert.deepEqual((await ask({ action: 'export-here', tabId: 4, adapter: { kind: 'bundled', id: 'test.bundled' }, ilconto: false, files: true })).value, { running: true });
    assert.deepEqual(asked, [{ here: { tabId: 4, url: 'https://bank.example/accounts', adapter: { kind: 'bundled', id: 'test.bundled' } }, ilconto: false, files: true }]);
    installed.env.exporter.start = startOf;
    await ask({ action: 'export-source-add', adapter: { kind: 'bundled', id: 'test.bundled' }, url: 'https://bank.example/accounts' });
    // While "Export all" goes on, a run by hand is refused.
    installed.env.exporter.start = async () => ({ running: true });
    Object.defineProperty(installed.env.exporter, 'running', { value: true });
    assert.deepEqual((await ask({ action: 'export-all', files: true })).value, { running: true });
    assert.deepEqual((await ask({ action: 'adapter-run', tabId: 1, adapter: { kind: 'bundled', id: 'test.bundled' } })).error, { code: 'busy', message: 'an export is going on: wait for it to end', word: 'error_busy', params: {} });
    // Nor is Il Conto asked to stop or suggest again (the guard holds the background's requests).
    assert.equal((await ask({ action: 'export-adapter-stop', id: 'test.bundled' })).error.code, 'busy');
    assert.equal((await ask({ action: 'export-adapter-again', id: 'test.bundled' })).error.code, 'busy');
    assert.deepEqual(await ask({ action: 'export-source-remove', key: 'bundled:test.bundled' }), { ok: true, value: null });
    // And put back, as the sources page's Undo asks.
    assert.equal((await ask({ action: 'export-source-restore', key: 'bundled:test.bundled' })).value.key, 'bundled:test.bundled');
    // The connection's requests go through the browser's fetch.
    assert.ok(api.calls.some((c) => c[0] === 'fetch' && c[1] === 'https://money.example/oauth/token' && c[2] === 'POST'));
  }
});

test("Chrome's user-script event, once the person allows user scripts after the background started", () => {
  const { root, api } = rootFor(false);
  const installed = background.install(root);
  assert.equal(api.runtime.onUserScriptConnect, undefined);
  api.runtime.onUserScriptConnect = event();
  installed.env.listenUserWorlds();
  assert.equal(api.runtime.onUserScriptConnect.listeners.length, 1);
});

test('in the background the file builds the runner only once the runtime is there', () => {
  const { root } = rootFor(false);
  const without = inBrowser(['runner/background.js'], { chrome: root.chrome });
  assert.equal(without.IlContoRunner, undefined);
  const files = ['vendor/ilconto/source-pages.js', ...['scope', 'host', 'guard', 'privacy', 'pause', 'capture', 'community', 'minisign', 'packs', 'catalogue', 'runs', 'ilconto', 'export-all', 'background'].map((f) => `runner/${f}.js`)];
  const withIt = inBrowser(files, {
    ...root, IlContoGuard: undefined, IlContoCapture: undefined, IlContoRuns: undefined, IlContoCommunity: undefined, IlContoPause: undefined, IlContoPrivacy: undefined,
    IlContoSourcePages: undefined, IlContoServer: undefined, IlContoExport: undefined,
    IlContoCatalogue: undefined, IlContoMinisign: undefined, IlContoPacks: undefined,
  });
  assert.equal(typeof withIt.IlContoCatalogue.createCatalogue, 'function');
  assert.equal(withIt.IlContoRunner.env.packs, withIt.IlContoPacks, "the package hash's definition, the catalogue's");
  assert.equal(typeof withIt.IlContoMinisign.verify, 'function');
  assert.equal(typeof withIt.IlContoRunner.runner.start, 'function');
  assert.equal(typeof withIt.IlContoScope.adapterScope, 'function');
  assert.equal(typeof withIt.IlContoHost.createHost, 'function');
  assert.equal(typeof withIt.IlContoRunner.env.exporter.start, 'function');
  assert.equal(typeof withIt.IlContoSourcePages.files, 'function');
});

test("the run's own tab: a copy of the person's, or a new one at a page, guarded before it loads", async () => {
  for (const firefox of [false, true]) {
    const { root, api } = rootFor(firefox);
    const env = background.environment(root);
    assert.deepEqual(await env.tabIds(), [1, 2, 3]);
    const guarded = [];
    assert.equal(await env.ownTab({ from: 1 }, async (id) => guarded.push([id, api.calls.at(-1)[0]])), 60);
    assert.deepEqual(guarded, [[60, 'duplicate']], 'guarded once it exists');
    // A copy of a sign-in tab (ADR-1351): the person's tab given the front back.
    assert.equal(await env.ownTab({ from: 1, behind: true }, async () => {}), 60);
    assert.deepEqual(api.calls.slice(-2), [['duplicate', 1], ['update', 1, { active: true }]]);
    assert.equal(await env.ownTab({ url: 'https://bank.example/x' }, async (id) => guarded.push([id, api.calls.at(-1)[0]])), 61);
    assert.deepEqual(guarded[1], [61, 'create'], 'guarded before it goes to the page');
    assert.deepEqual(api.calls.find((c) => c[0] === 'create')[1], { url: 'about:blank', active: false });
    assert.deepEqual(api.calls.at(-1), ['update', 61, { url: 'https://bank.example/x' }]);
    await env.closeTab(61);
    assert.deepEqual(api.calls.at(-1), ['remove', 61]);
    // A page that never loads, or a tab gone: the run fails.
    const timers = [];
    root.setTimeout = (fn) => {
      timers.push(fn);
      return timers.length;
    };
    api.tabs.update = async () => {};
    const stuck = env.ownTab({ url: 'https://bank.example/y' }, async () => {});
    await tick();
    tick().then(() => api.tabs.onUpdated.fire(61, { status: 'loading' }, { id: 61, status: 'loading', url: 'https://bank.example/y' }));
    await tick(5);
    timers.at(-1)();
    await assert.rejects(stuck, /the run's page didn't load/);
    api.tabs.get = async () => { throw new Error('No tab with id: 61'); };
    await assert.rejects(env.ownTab({ url: 'https://bank.example/z' }, async () => {}), /No tab with id/);
    // The settings, through the privacy file.
    const restore = await env.quiet();
    await restore();
    assert.equal(typeof env.ms(), 'number');
    root.setTimeout = setTimeout;
    await env.sleep(1);
  }
});

test("Firefox: a local adapter's user script goes as soon as the run's tab connected", async () => {
  const { root, api } = rootFor(true);
  const env = background.environment(root);
  const world = await env.userWorld.before({ id: 'run-1', tabId: 4 }, { url: 'https://bank.example/accounts' });
  await world.connected();
  await world.close();
  assert.equal(api.calls.filter((c) => c[0] === 'unregister').length, 1);
});

/** The background over one browser's fakes, its start done; `ask` sends as one of its own pages. */
test("Export all's sign-in waits (ADR-1351): its tab opened and brought to the front, its banner put in with its words and hidden, the tabs' loads and closes told, the banner's buttons heard from a tab's top frame only, the panel's actions", async () => {
  for (const firefox of [false, true]) {
    // The exporter's environment, as install gives it.
    let exporterEnv;
    const { root, api } = rootFor(firefox);
    const make = root.IlContoExport.createExporter;
    root.IlContoExport = { ...root.IlContoExport, createExporter: (e) => { exporterEnv = e; return make(e); } };
    const bg = background.install(root);
    await bg.env.ready;
    const ask = (message) => new Promise((resolve) => {
      api.runtime.onMessage.fire(message, { id: 'ext', url: api.runtime.getURL('runner/export.html') }, resolve);
    }).then((a) => plain(a));
    const { env } = bg;
    // The environment's own: the tab, the front, the banner.
    api.tabs.create = async (d) => { api.calls.push(['create', d]); return { id: 70 }; };
    // The calls of the tabs, the windows and the scripts (the background's own reads aside).
    const last = (n) => api.calls.filter((c) => c[0] !== 'fetch').slice(-n);
    assert.deepEqual(await env.signInTab('https://bank.example/login', false), { id: 70 });
    assert.deepEqual(last(1)[0], ['create', { url: 'https://bank.example/login', active: false }]);
    await env.front(1);
    assert.deepEqual(last(2), [['update', 1, { active: true }], ['window', 1, { focused: true }]]);
    // The exporter's banner: put in, then told its words in the browser's language; hidden.
    const said = globalThis.IlContoI18n.coded('run_waiting_sign_in', { name: 'Example Bank', position: 1, total: 3 });
    await exporterEnv.banner(1, said);
    const injected = last(2)[0];
    assert.deepEqual(injected, firefox
      ? ['executeScript', 1, { file: '/runner/sign-in-banner.js', frameId: 0 }]
      : ['scripting', { target: { tabId: 1, frameIds: [0] }, files: ['runner/sign-in-banner.js'] }]);
    assert.deepEqual(plain(last(1)[0]), ['send', 1, {
      ilcontoSignIn: 'show', lang: 'en', label: 'Il Conto: Export all',
      text: "Waiting for you to sign in to Example Bank (1 of 3). Export all carries on by itself once you're in.",
      skip: 'Skip this one', stop: 'Stop', stop_label: 'Stop Export all',
    }, { frameId: 0 }]);
    // A step-up's wait: Run again on it too.
    await exporterEnv.banner(1, said, true);
    assert.equal(plain(last(1)[0])[2].retry, 'Run again');
    // A page's wait: "Open <page>", in the browser's language, and no Run again.
    await exporterEnv.banner(1, said, false, 'Transaction History');
    assert.deepEqual([plain(last(1)[0])[2].open, plain(last(1)[0])[2].retry], ['Open Transaction History', undefined]);
    await exporterEnv.banner(1, null);
    assert.deepEqual(last(1)[0], ['send', 1, { ilcontoSignIn: 'hide' }, { frameId: 0 }]);
    // A run in the person's own tab says so there, with no button; then hides it.
    await env.runBanner(1, 'Example Bank');
    assert.deepEqual(plain(last(1)[0]), ['send', 1, {
      ilcontoSignIn: 'show', lang: 'en', label: 'Il Conto',
      text: 'Il Conto is reading Example Bank in this tab, with your session. Keep it open until the run ends. If nothing happens, open one of your accounts here.',
    }, { frameId: 0 }]);
    await env.runBanner(1, null);
    // (The watcher a supported page's load puts in may come between: the banner's own message is the last sent.)
    assert.deepEqual(api.calls.filter((c) => c[0] === 'send').at(-1), ['send', 1, { ilcontoSignIn: 'hide' }, { frameId: 0 }]);
    // Its captured headers late (ADR-1002 decision 39): open any account there, with the seconds left.
    for (const [n, left] of [[57, '57 seconds left'], [1, '1 second left']]) {
      await env.waitBanner(1, 'Example Bank', n);
      assert.deepEqual(plain(api.calls.filter((c) => c[0] === 'send').at(-1)), ['send', 1, {
        ilcontoSignIn: 'show', lang: 'en', label: 'Il Conto',
        text: "Open any account in this tab now: Il Conto is waiting for Example Bank's page to send your session.",
        countdown: left,
      }, { frameId: 0 }]);
    }
    assert.equal(exporterEnv.signInTab, env.signInTab);
    assert.equal(exporterEnv.front, env.front);
    // The tabs' loads and closes, told the exporter.
    const told = [];
    const ex = bg.env.exporter;
    const kept = { tabLoaded: ex.tabLoaded, tabClosed: ex.tabClosed, fromBanner: ex.fromBanner, stop: ex.stop, skip: ex.skip, retry: ex.retry, openPage: ex.openPage, front: ex.front, signIns: ex.signIns };
    ex.tabLoaded = (...a) => told.push(['loaded', ...a]);
    ex.tabClosed = async (...a) => { told.push(['closed', ...a]); throw new Error('gone'); };
    ex.fromBanner = async (...a) => { told.push(['banner', ...a]); throw new Error('gone'); };
    api.tabs.onUpdated.fire(1, { status: 'complete' }, { id: 1, url: 'https://bank.example/accounts' });
    api.tabs.onUpdated.fire(1, { status: 'loading' }, { id: 1, url: 'https://bank.example/accounts' });
    api.tabs.onRemoved.fire(1);
    // The banner's buttons: from this extension, a tab's top frame, Skip or Stop only.
    const tab = { id: 70, url: 'https://bank.example/login' };
    for (const [message, sender] of [
      [{ ilcontoSignIn: 'skip' }, { id: 'other', tab, frameId: 0 }],
      [{ ilcontoSignIn: 'skip' }, { id: 'ext', frameId: 0 }],
      [{ ilcontoSignIn: 'skip' }, { id: 'ext', tab, frameId: 3 }],
      [{ ilcontoSignIn: 'show' }, { id: 'ext', tab, frameId: 0 }],
      [{ ilcontoSignIn: 'skip' }, { id: 'ext', tab, frameId: 0 }],
      [{ ilcontoSignIn: 'stop' }, { id: 'ext', tab, frameId: 0 }],
      [{ ilcontoSignIn: 'retry' }, { id: 'ext', tab, frameId: 0 }],
      [{ ilcontoSignIn: 'open' }, { id: 'ext', tab, frameId: 0 }],
      // Never from a frame, nor another extension, nor a word it doesn't know.
      [{ ilcontoSignIn: 'open' }, { id: 'ext', tab, frameId: 3 }],
      [{ ilcontoSignIn: 'open' }, { id: 'other', tab, frameId: 0 }],
      [{ ilcontoSignIn: 'navigate' }, { id: 'ext', tab, frameId: 0 }],
    ]) api.runtime.onMessage.fire(message, sender, () => {});
    await tick();
    assert.deepEqual(told, [['loaded', 1, 'https://bank.example/accounts'], ['closed', 1], ['banner', 70, 'skip'], ['banner', 70, 'stop'], ['banner', 70, 'retry'], ['banner', 70, 'open']]);
    // The panel's: how many may ask, Stop, Skip this one, Go to its tab.
    ex.signIns = async (keys) => ({ asks: keys === undefined ? 2 : keys.length, of: 3 });
    ex.stop = () => told.push(['stop']);
    ex.skip = async (key) => told.push(['skip', key]);
    ex.retry = async (key) => told.push(['retry', key]);
    ex.openPage = async (key) => told.push(['open', key]);
    ex.front = async (key) => told.push(['front', key]);
    assert.deepEqual((await ask({ action: 'export-sign-ins' })).value, { asks: 2, of: 3 });
    assert.deepEqual((await ask({ action: 'export-sign-ins', keys: ['a'] })).value, { asks: 1, of: 3 });
    assert.equal((await ask({ action: 'export-stop' })).value.running, false);
    assert.equal((await ask({ action: 'export-skip', key: 'k' })).value.running, false);
    assert.equal((await ask({ action: 'export-retry', key: 'k' })).value.running, false);
    assert.equal((await ask({ action: 'export-open-page', key: 'k' })).value.running, false);
    assert.deepEqual(await ask({ action: 'export-front', key: 'k' }), { ok: true, value: null });
    assert.deepEqual(told.slice(6), [['stop'], ['skip', 'k'], ['retry', 'k'], ['open', 'k'], ['front', 'k']]);
    // A page's "Open <page>": that page in the tab the source waits on, in front.
    await exporterEnv.openIn(1, 'https://bank.example/history');
    assert.deepEqual(api.calls.filter((c) => c[0] === 'update').at(-1), ['update', 1, { url: 'https://bank.example/history', active: true }]);
    Object.assign(ex, kept);
  }
});

async function installed(firefox, over) {
  const { root, api } = rootFor(firefox, over);
  const bg = background.install(root);
  await bg.env.ready;
  const ask = (message) => new Promise((resolve) => {
    api.runtime.onMessage.fire(message, { id: 'ext', url: api.runtime.getURL('runner/popup.html') }, resolve);
  }).then((a) => plain(a));
  return { root, api, bg, ask };
}

test('the pause from the popup: a site, everywhere, resumed; the badge and the open pages follow', async () => {
  for (const firefox of [false, true]) {
    const { api, ask } = await installed(firefox);
    const action = firefox ? api.browserAction : api.action;
    // A page on a site the extension supports, one it doesn't, one with no host.
    const state = await ask({ action: 'pause-state', tabId: 1 });
    // The site's adapters, for their Details links in the controls.
    assert.deepEqual(state.value, { host: 'bank.example', site: { label: 'Example Bank', domains: ['bank.example'], adapters: [{ id: 'test.bundled', name: 'Local Bank' }] }, paused: null, notice: null, other: null });
    assert.equal((await ask({ action: 'pause-state', tabId: 2 })).value.site, null);
    assert.deepEqual((await ask({ action: 'pause-state', tabId: 3 })).value, { host: '', site: null, paused: null, notice: null, other: null });
    assert.deepEqual((await ask({ action: 'pause', scope: 'site', tabId: 2, until: 'resume' })).error, { code: 'not_supported', message: "the extension doesn't run on elsewhere.example", word: 'error_not_supported', params: { host: 'elsewhere.example' } });
    // Paused on the bank: its tab loaded again (what the extension put in it stands down), the badge says so.
    api.calls.length = 0;
    assert.deepEqual(await ask({ action: 'pause', scope: 'site', tabId: 1, until: 'hour' }), { ok: true, value: { done: true } });
    assert.deepEqual(api.calls.filter((c) => c[0] === 'reload').map((c) => c[1]), [1]);
    assert.equal(api.calls.find((c) => c[0] === 'alarm')[1], background.ALARM);
    assert.deepEqual(action.badge.filter((b) => b[0] === 'text' && b[1].tabId === 1).at(-1)[1].text, 'off');
    assert.match(action.badge.filter((b) => b[0] === 'title' && b[1].tabId === 1).at(-1)[1].title, /paused on Example Bank/);
    const paused = (await ask({ action: 'pause-state', tabId: 1 })).value.paused;
    assert.equal(paused.label, 'Example Bank');
    // Settings › Pause: what is paused, each site with its label and until when.
    assert.deepEqual((await ask({ action: 'pause-view' })).value.sites.map((x) => [x.id, x.label, typeof x.until]), [[paused.id, 'Example Bank', 'number']]);
    assert.equal((await ask({ action: 'pause-view' })).value.everywhere, null);
    // Resumed: back, and loaded again.
    api.calls.length = 0;
    await ask({ action: 'resume', id: paused.id });
    assert.deepEqual(api.calls.filter((c) => c[0] === 'reload').map((c) => c[1]), [1]);
    assert.ok(api.calls.some((c) => c[0] === 'alarm-clear'));
    // Everywhere: every supported page loaded again, the badge everywhere.
    api.calls.length = 0;
    await ask({ action: 'pause', scope: 'everywhere', until: 'restart' });
    assert.deepEqual(api.calls.filter((c) => c[0] === 'reload').map((c) => c[1]), [1]);
    assert.deepEqual(action.badge.filter((b) => b[0] === 'text' && b[1].tabId === undefined).at(-1)[1].text, 'off');
    assert.equal((await ask({ action: 'pause-state', tabId: 3 })).value.paused.scope, 'everywhere');
    await ask({ action: 'resume', id: 'everywhere' });
    await ask({ action: 'resume', id: 'nothing' });
    // A tab that loads or changes its page gets its badge.
    api.tabs.onUpdated.fire(1, { url: 'https://bank.example/x' });
    api.tabs.onUpdated.fire(1, { status: 'loading' });
  }
});

test("the background's start failed (the browser aborted its reads): every ask still answers the pause, and the start is tried again", async () => {
  for (const firefox of [false, true]) {
    const { root, api } = rootFor(firefox);
    // The pause kept before, a site's.
    api.store['ilconto.pause'] = { everywhere: null, sites: { 'bank.example': { label: 'Example Bank', domains: ['bank.example'], until: 'resume' } } };
    const fetch = root.fetch;
    // The badge's look at the open tabs aborted twice: the start fails, and is applied again at the next ask.
    const query = api.tabs.query;
    let queries = 2;
    api.tabs.query = async (q) => {
      if (queries > 0) {
        queries -= 1;
        throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
      }
      return query(q);
    };
    let aborts = {};
    root.fetch = async (url) => {
      const file = Object.keys(aborts).find((f) => url.endsWith(f));
      if (file && aborts[file] > 0) {
        aborts[file] -= 1;
        throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
      }
      return fetch(url);
    };
    const bg = background.install(root);
    assert.equal(await bg.env.ready, false, 'its start failed');
    const ask = (message) => new Promise((resolve) => {
      api.runtime.onMessage.fire(message, { id: 'ext', url: api.runtime.getURL('runner/popup.html') }, resolve);
    }).then((a) => plain(a));
    // Asked again, the start is done this time (its reads read once more each).
    const state = await ask({ action: 'pause-state', tabId: 1 });
    assert.deepEqual(state.value.paused, { scope: 'site', id: 'bank.example', label: 'Example Bank', until: 'resume' });
    assert.equal(await bg.settled(), true);
    // The sites it supports unread (aborted twice): the pause still shown; no site to pause, said by its code.
    aborts = { 'runner/adapters/bundled.json': 2 };
    const fresh = background.install(root);
    await fresh.env.ready;
    // The open tabs' domains are watched first (their sites read once).
    await fresh.env.browsingStarted;
    const ask2 = (message) => new Promise((resolve) => {
      api.runtime.onMessage.listeners.at(-1)(message, { id: 'ext', url: api.runtime.getURL('runner/popup.html') }, resolve);
    }).then((a) => plain(a));
    aborts = { 'runner/adapters/bundled.json': 2 };
    const unknown = await ask2({ action: 'pause-state', tabId: 1 });
    assert.equal(unknown.value.site, undefined);
    assert.equal(unknown.value.paused.id, 'bank.example');
    aborts = { 'runner/adapters/bundled.json': 2 };
    assert.equal((await ask2({ action: 'pause', scope: 'site', tabId: 1, until: 'resume' })).error.code, 'sites_unknown');
    // Pausing everywhere while they can't be read: kept, the pages loaded again where it can, said not done.
    aborts = { 'runner/adapters/bundled.json': 2 };
    assert.deepEqual((await ask2({ action: 'pause', scope: 'everywhere', until: 'resume' })).value, { done: false });
    assert.equal((await ask2({ action: 'pause-state', tabId: 1 })).value.paused.scope, 'everywhere');
    // A tab that closed: a page of no host, for its state; nothing to pause on it.
    api.tabs.get = async () => { throw new Error('No tab with id: 9'); };
    assert.deepEqual((await ask2({ action: 'pause-state', tabId: 9 })).value, { host: null, site: null, paused: { scope: 'everywhere', until: 'resume' }, notice: null, other: null });
    assert.equal((await ask2({ action: 'pause', scope: 'site', tabId: 9, until: 'resume' })).error.code, 'tab_gone');
    // A step that fails after a resume is kept: done, not all of it.
    api.tabs.query = async () => { throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }); };
    assert.deepEqual((await ask2({ action: 'resume', id: 'everywhere' })).value, { done: false });
    assert.equal(await fresh.settled(), false, 'applied again at the next ask');
    // An error with no code of its own: an AbortError's is `aborted`.
    assert.deepEqual((await ask2({ action: 'notice-seen' })).value, null);
    fresh.env.catalogue.repositories = async () => { throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }); };
    assert.equal((await ask2({ action: 'catalogue-repositories' })).error.code, 'aborted');
    fresh.env.catalogue.repositories = async () => { throw new Error('x'); };
    assert.equal((await ask2({ action: 'catalogue-repositories' })).error.code, 'failed');
  }
});

test("the pause's reads of its storage, failed once, are read again", async () => {
  const pause = load('runner/pause.js');
  let failing = 1;
  const store = { 'ilconto.pause': { everywhere: { until: 'resume' }, sites: {} } };
  const area = { get: async (key) => { if (failing > 0) { failing -= 1; throw new Error('The operation was aborted.'); } return { [key]: store[key] }; }, set: async () => {} };
  const p = pause.createPause({ api: { storage: { local: area, session: { get: async () => ({}), set: async () => {} } } }, now: () => 0 });
  await p.ready;
  assert.equal(p.paused('bank.example').scope, 'everywhere');
});

test('the pause loads again the pages of a site, never a run\'s own', async () => {
  const { api, bg, ask } = await installed(false);
  api.open.push({ id: 70, url: 'https://bank.example/run' });
  Object.defineProperty(bg.runner, 'current', { value: { tabId: 70, opened: [1] }, configurable: true });
  await bg.reloadOn(['bank.example']);
  assert.deepEqual(api.calls.filter((c) => c[0] === 'reload').map((c) => c[1]), []);
  Object.defineProperty(bg.runner, 'current', { value: null, configurable: true });
  await ask({ action: 'pause-state', tabId: 1 });
});

test('a timed pause ends by itself: the alarm loads its pages again', async () => {
  const { api, ask } = await installed(false);
  await ask({ action: 'pause', scope: 'site', tabId: 1, until: 'hour' });
  await ask({ action: 'pause', scope: 'everywhere', until: 'hour' });
  api.alarms.onAlarm.fire({ name: 'other' });
  api.calls.length = 0;
  const clock = Date.now;
  Date.now = () => clock() + 2 * 60 * 60_000;
  try {
    api.alarms.onAlarm.fire({ name: background.ALARM });
    await tick(20);
  } finally {
    Date.now = clock;
  }
  assert.deepEqual(api.calls.filter((c) => c[0] === 'reload').map((c) => c[1]), [1, 1]);
});

test("the last run's notice: kept for the popup with a badge, until it is seen", async () => {
  const { api, bg, ask } = await installed(false);
  await ask({ action: 'notice-seen' });
  const notice = { text: 'During this run, something on the page tried to reach evil.example. It was blocked.', blocked: [], allowed: [], write: false };
  bg.env.onNotice(notice, { kind: 'bundled', id: 'x', version: '1' });
  await tick(5);
  assert.equal(api.store[background.NOTICE].seen, false);
  // "!" only on a tab of the notice's own site (the redesign of 2026-12-19: the popup shows nothing of another site).
  assert.equal(api.action.badge.filter((b) => b[0] === 'text' && b[1].tabId === undefined).at(-1)[1].text, '');
  // Not on the bank's tab: no notice of its own, another site's not seen.
  assert.equal(api.action.badge.filter((b) => b[0] === 'text' && b[1].tabId === 1).at(-1)[1].text, '');
  // Kept per adapter (the usability review of 2026-12-11): on a tab of another site, another's, named.
  let state = (await ask({ action: 'pause-state', tabId: 1 })).value;
  assert.deepEqual([state.notice, state.other.notice.text, state.other.name], [null, notice.text, 'x'], 'named by its id when no run of it is kept');
  api.store[bg.env.activity.KEY] = { latest: 'x', runs: { x: { adapter: { id: 'x', name: 'Example X' } } } };
  assert.equal((await ask({ action: 'pause-state', tabId: 1 })).value.other.name, 'Example X');
  // The tab's site's adapter's own: its notice, even once another adapter's came after it.
  bg.env.onNotice({ ...notice, text: 'the bank' }, { kind: 'bundled', id: 'test.bundled', version: '1' });
  await tick(5);
  bg.env.onNotice({ ...notice, text: 'later' }, { kind: 'bundled', id: 'y', version: '1' });
  await tick(5);
  assert.deepEqual(Object.keys(api.store[background.NOTICES]).sort(), ['test.bundled', 'x', 'y']);
  state = (await ask({ action: 'pause-state', tabId: 1 })).value;
  assert.deepEqual([state.notice.notice.text, state.other], ['the bank', null], "the bank's tab: the bank's, not the later one's");
  // Seen one by one: the latest named, then by id; the badge goes once all are.
  await ask({ action: 'notice-seen' });
  assert.equal(api.store[background.NOTICE].seen, true);
  assert.equal(api.store[background.NOTICES].y.seen, true);
  await ask({ action: 'notice-seen', adapter: 'x' });
  assert.equal(api.store[background.NOTICES].x.seen, true);
  assert.equal(api.action.badge.filter((b) => b[0] === 'text' && b[1].tabId === 1).at(-1)[1].text, '!', "the bank's own, not seen yet");
  await ask({ action: 'notice-seen', adapter: 'test.bundled' });
  await ask({ action: 'notice-seen', adapter: 'gone' });
  assert.equal(api.action.badge.filter((b) => b[0] === 'text' && b[1].tabId === undefined).at(-1)[1].text, '');
  // All seen: no other site's left to name.
  assert.deepEqual((await ask({ action: 'pause-state', tabId: 1 })).value.other, null);
  // A tab's "!" is for the notice its popup shows: on the bank's tab, the bank's (seen), not a later one of another site.
  const tabBadge = () => api.action.badge.filter((b) => b[0] === 'text' && b[1].tabId === 1).at(-1)[1].text;
  bg.env.onNotice({ ...notice, text: 'another site' }, { kind: 'bundled', id: 'z', version: '1' });
  await tick(5);
  assert.deepEqual([api.action.badge.filter((b) => b[0] === 'text' && b[1].tabId === undefined).at(-1)[1].text, tabBadge()], ['', '']);
  bg.env.onNotice({ ...notice, text: 'the bank again' }, { kind: 'bundled', id: 'test.bundled', version: '1' });
  await tick(5);
  assert.equal(tabBadge(), '!');
  await ask({ action: 'notice-seen', adapter: 'test.bundled' });
  assert.equal(tabBadge(), '');
  bg.env.onNotice({ ...notice, text: 'another site again' }, { kind: 'bundled', id: 'z', version: '1' });
  await tick(5);
  await ask({ action: 'notice-seen' });
  // As kept before there were several: the latest alone (another site's, seen: nothing).
  delete api.store[background.NOTICES];
  assert.deepEqual(Object.values((await ask({ action: 'pause-state', tabId: 1 })).value).slice(3), [null, null]);
  delete api.store[background.NOTICE];
  assert.deepEqual(Object.values((await ask({ action: 'pause-state', tabId: 1 })).value).slice(3), [null, null]);
});

test('the catalogue updates waiting for approval (Design C): answered to the pages, their count on the badge after a pause and a notice', async () => {
  const { api, bg, ask } = await installed(false);
  await ask({ action: 'notice-seen' });
  const list = (n) => Array.from({ length: n }, (_, i) => ({ repository: 'r', repository_name: 'Example adapters', id: `x${i}`, name: `X${i}`, version: '2', installed: '1', added: {} }));
  let waiting = list(2);
  bg.env.catalogue.waiting = async () => waiting;
  assert.deepEqual((await ask({ action: 'updates-waiting' })).value, waiting);
  const last = (kind) => api.action.badge.filter((b) => b[0] === kind && b[1].tabId === undefined).at(-1)[1];
  await bg.badges();
  assert.deepEqual([last('text').text, last('title').title], ['2', 'Il Conto extension: 2 site script updates wait for your approval']);
  // A tab's badge too, where no pause holds.
  assert.equal(api.action.badge.filter((b) => b[0] === 'text' && b[1].tabId === 1).at(-1)[1].text, '2');
  waiting = list(1);
  await bg.badges();
  assert.deepEqual([last('text').text, last('title').title], ['1', 'Il Conto extension: 1 site script update waits for your approval']);
  waiting = list(12);
  await bg.badges();
  assert.equal(last('text').text, '9+');
  // A notice not seen: "!" only on a tab of its own site (x has none open); the count stays.
  bg.env.onNotice({ text: 'blocked', blocked: [], allowed: [], write: false }, { kind: 'bundled', id: 'x', version: '1' });
  await tick(5);
  assert.deepEqual([last('text').text, api.action.badge.filter((b) => b[0] === 'text' && b[1].tabId === 1).at(-1)[1].text], ['9+', '9+']);
  await ask({ action: 'notice-seen' });
  assert.equal(last('text').text, '9+');
  // Removing a repository or an adapter, the badge follows.
  bg.env.catalogue.removeRepository = async () => ({ origins: [] });
  waiting = [];
  assert.deepEqual((await ask({ action: 'catalogue-repository-remove', id: 'r' })).value, { origins: [] });
  assert.deepEqual([last('text').text, last('title').title], ['', 'Il Conto extension']);
  waiting = list(1);
  assert.deepEqual(await ask({ action: 'adapter-remove', id: 'nope' }), { ok: true, value: null });
  assert.equal(last('text').text, '1');
  // A catalogue that can't be read counts none.
  bg.env.catalogue.waiting = async () => { throw new Error('storage'); };
  await bg.badges();
  assert.equal(last('text').text, '');
});

test("each adapter's last run's domains: live at most every so often, the end at once and last; a run a stopped background left live ends", async () => {
  const activity = load('runner/activity.js');
  const record = (id, live, n) => ({ adapter: { kind: 'bundled', id, version: '1', name: id }, institutions: [], hosts: [], third_parties: [], started: 't', ended: live ? null : 'u', live, contacted: [{ host: `h${n}.example`, reads: n, writes: 0, first: 't', last: 't' }], blocked: [] });
  // A run left live when the background stopped: it ended then.
  const { root, api } = rootFor(false);
  api.store[activity.KEY] = { latest: 'test.left', runs: { 'test.left': record('test.left', true, 1) } };
  const bg = background.install(root);
  await bg.env.ready;
  await tick(5);
  assert.equal(api.store[activity.KEY].runs['test.left'].live, false);
  // Live changes come together; the end is written at once, after them.
  const write = bg.env.onActivity;
  write(record('test.bank', true, 1), false);
  write(record('test.bank', true, 2), false);
  await tick(5);
  assert.equal(api.store[activity.KEY].runs['test.bank'], undefined, 'not yet');
  await tick(background.ACTIVITY_MS + 50);
  assert.equal(api.store[activity.KEY].runs['test.bank'].contacted[0].reads, 2);
  write(record('test.bank', true, 3), false);
  await write(record('test.bank', false, 4), true);
  assert.deepEqual([api.store[activity.KEY].latest, api.store[activity.KEY].runs['test.bank'].live, api.store[activity.KEY].runs['test.bank'].contacted[0].reads], ['test.bank', false, 4]);
  await tick(background.ACTIVITY_MS + 50);
  assert.equal(api.store[activity.KEY].runs['test.bank'].live, false, 'no live write after the end');
  assert.equal(api.store[activity.KEY].runs['test.left'].contacted[0].reads, 1, "the other adapter's run is kept as it was");
  await write(record('test.other', false, 1), true);
  assert.deepEqual(Object.keys(api.store[activity.KEY].runs).sort(), ['test.bank', 'test.left', 'test.other']);
  // What Il Conto did with the run, in its kept log once it ended, in order after its end; a later run's log untouched.
  write(record('test.other', true, 2), false);
  await bg.env.onActivity.logAfter('test.bank', 't', 'Sent to Il Conto: 1 balances sent: 1 kept.');
  assert.deepEqual(api.store[activity.KEY].runs['test.bank'].logs, ['Sent to Il Conto: 1 balances sent: 1 kept.']);
  const before = api.store[activity.KEY];
  await bg.env.onActivity.logAfter('test.bank', 'another run', 'x');
  assert.equal(api.store[activity.KEY], before, 'nothing written');
  await tick(background.ACTIVITY_MS + 50);
  // A failed write is no failure of the run's.
  const failing = background.activityWriter({ api: { storage: { local: { get: async () => { throw new Error('aborted'); } } } }, activity, setTimeout, clearTimeout });
  await failing(record('x', false, 1), true);
  await failing.logAfter('x', 't', 'x');
  // Polls for the page's timing, until stopped.
  let polled = 0;
  const stop = bg.env.every(() => { polled += 1; }, 5);
  await tick(30);
  stop();
  const at = polled;
  await tick(20);
  assert.ok(at > 0 && polled === at);
});

test('the sites the pause knows: the adapters\' institutions', async () => {
  const { bg } = await installed(false);
  await bg.env.community.install({ ...MANIFEST, id: 'local.x', institutions: [{ name: 'X Bank', domain: 'x.example' }], hosts: ['api.x.example'] }, 'x', {}, ['api.x.example'], JSON.stringify({ ...MANIFEST, id: 'local.x', institutions: [{ name: 'X Bank', domain: 'x.example' }], hosts: ['api.x.example'] }));
  assert.deepEqual(await background.siteGroups(bg.env), [
    { label: 'Example Bank', domains: ['bank.example'], adapter: { id: 'test.bundled', name: 'Local Bank' } },
    { label: 'X Bank', domains: ['x.example', 'api.x.example'], adapter: { id: 'local.x', name: 'Local Bank' } },
  ]);
});

test('the catalogue from the extension\'s pages: a signed repository, entries added once approved, listed as such', async () => {
  for (const firefox of [false, true]) {
    const { root, api } = rootFor(firefox);
    const keys = minisignKeys();
    const base = 'https://catalogue.example/';
    const { files } = repositoryFiles(base, keys, [adapterPack('example-bank'), recipePack()]);
    const bundled = root.fetch;
    root.fetch = async (url, init) => {
      if (!files.has(url)) return bundled(url, init);
      const body = files.get(url);
      return { ok: true, status: 200, headers: { get: () => String(body.length) }, body: new Response(body).body };
    };
    const installed = background.install(root);
    const own = { id: 'ext', url: api.runtime.getURL('runner/catalogue.html'), tab: { id: 1 } };
    const ask = async (message) => {
      const answer = await new Promise((resolve) => api.runtime.onMessage.fire(message, own, resolve));
      if (!answer.ok) throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
      return plain(answer.value);
    };
    const repo = await ask({ action: 'catalogue-repository-add', name: 'Example adapters', url: base, publicKey: keys.publicKey });
    assert.deepEqual((await ask({ action: 'catalogue-repositories' })).map((r) => r.id), [repo.id]);
    assert.deepEqual(await ask({ action: 'catalogue-refresh', id: repo.id }), { entries: 2, problems: [], updated: [] });
    assert.deepEqual((await ask({ action: 'catalogue-entries' })).map((e) => e.id), ['example.example-bank', 'recipe.bank.example']);
    for (const id of ['example.example-bank', 'recipe.bank.example']) {
      const review = await ask({ action: 'catalogue-review', repository: repo.id, id });
      await assert.rejects(ask({ action: 'catalogue-install', repository: repo.id, id, approved: { ...review.approve, hosts: [] } }), (e) => e.code === 'approval_missing');
      assert.equal(await ask({ action: 'catalogue-install', repository: repo.id, id, approved: { ...review.approve, hosts: review.hosts } }), id);
    }
    const listed = await ask({ action: 'adapters-list' });
    assert.deepEqual(listed.adapters.map((a) => [a.id, a.origin, a.review, a.repository]), [
      ['test.bundled', 'bundled', 'shipped', null],
      ['example.example-bank', 'catalogue', 'reviewed', 'Example adapters'],
      ['recipe.bank.example', 'recipe', 'recipe', 'Example adapters'],
    ]);
    assert.deepEqual(listed.adapters[1].reviewers, ['a-reviewer']);
    // The pause knows the recipe's bank.
    assert.ok((await background.siteGroups(installed.env)).some((g) => g.domains.includes('*.bank.example')));
    // Their Details: the code as kept, the signed entry's digests, the recipe as data.
    const pack = adapterPack('example-bank');
    const shown = await ask({ action: 'adapter-details', id: 'example.example-bank' });
    assert.deepEqual([shown.origin, shown.code, shown.kept.review, shown.kept.reviewers], ['catalogue', { kind: 'adapter', text: pack.code }, 'reviewed', ['a-reviewer']]);
    assert.equal(shown.json.text, pack.manifest, "adapter.json as the pack's text (Il Conto's ADR-1357)");
    // The package recorded of a run is the signed pack's package hash.
    assert.equal(await background.packageOf(installed.env, 'example.example-bank'), pack.package_sha256);
    assert.deepEqual([shown.kept.catalogue.name, shown.kept.catalogue.url, shown.kept.catalogue.path, shown.kept.catalogue.code], ['Example adapters', base, 'adapters/example.example-bank.json', pack.sha256]);
    assert.match(shown.kept.catalogue.sha256, /^[0-9a-f]{64}$/);
    assert.equal(shown.works, null, 'no feedback address: no "Works for me"');
    const recipe = await ask({ action: 'adapter-details', id: 'recipe.bank.example' });
    assert.equal(recipe.works, null);
    assert.deepEqual([recipe.origin, recipe.code.kind, recipe.json, recipe.kept.catalogue.code, recipe.kept.catalogue.path], ['recipe', 'recipe', null, null, 'site-recipes/bank.example.json']);
    assert.deepEqual(JSON.parse(recipe.code.text), recipePack().recipe);
    assert.match(recipe.code.text, /^\{\n {2}"/, 'shown with two-space indents');
    const copy = await ask({ action: 'catalogue-copy', repository: repo.id, id: 'example.example-bank' });
    assert.equal(copy.manifest.id, 'copy.example.example-bank');
    await ask({ action: 'adapter-remove', id: 'recipe.bank.example' });
    assert.equal(await installed.env.catalogue.recipe('recipe.bank.example'), undefined);
    // Nothing else reaches the repository's host: its permission is given back.
    assert.deepEqual(await ask({ action: 'catalogue-repository-remove', id: repo.id }), { origins: ['https://catalogue.example/*'] });
    assert.deepEqual(await ask({ action: 'catalogue-entries' }), []);
    // The prehashed signature was checked with the bundled BLAKE2b.
    assert.equal(typeof installed.env.crypto.blake2b(new Uint8Array(1)).length, 'number');
  }
});

test("an adapter's Details: a bundled one's code unwrapped from the file the realm runs, a local one's as kept; none of an unknown id", async () => {
  const build = await import('../scripts/build-adapters.mjs');
  assert.equal(background.WRAP_OPEN, build.OPEN, "the build's wrapper");
  assert.equal(background.WRAP_CLOSE, build.CLOSE);
  const source = 'defineAdapter(async () => {\n  return 1;\n});\n';
  const wrapped = `// SPDX-License-Identifier: AGPL-3.0-or-later\n// GENERATED by scripts/build-adapters.mjs from adapters/x/adapter.js: do not edit.\n${build.wrap(source, 'x')}`;
  assert.equal(background.unwrapped(wrapped), source);
  assert.throws(() => background.unwrapped(source), /isn't one the build wrote/);
  assert.throws(() => background.unwrapped(`${build.OPEN}x`), /isn't one the build wrote/);
  const json = `${JSON.stringify({ ...MANIFEST, id: 'test.bundled' }, null, 4)}\n`;
  for (const firefox of [false, true]) {
    const { root, api } = rootFor(firefox);
    const registry = root.fetch;
    root.fetch = async (url) => {
      if (url.endsWith('runner/adapters/test.bundled.js')) return { text: async () => wrapped };
      if (url.endsWith('runner/adapters/test.bundled.adapter.json')) return { text: async () => json };
      const answer = await registry(url);
      if (!url.endsWith('bundled.json')) return answer;
      const read = await answer.json();
      read.adapters['test.bundled'].json = 'runner/adapters/test.bundled.adapter.json';
      return { json: async () => read };
    };
    background.install(root);
    const own = { id: 'ext', url: api.runtime.getURL('runner/adapter-details.html?id=test.bundled'), tab: { id: 1 } };
    const ask = async (message) => plain(await new Promise((resolve) => api.runtime.onMessage.fire(message, own, resolve)));
    const bundled = (await ask({ action: 'adapter-details', id: 'test.bundled' })).value;
    assert.deepEqual(bundled, { id: 'test.bundled', origin: 'bundled', manifest: { ...MANIFEST, id: 'test.bundled' }, code: { kind: 'adapter', text: source }, json: { text: json }, kept: null });
    // A local adapter, with adapter.json's text as the person chose it, which must read as its manifest.
    const text = JSON.stringify(MANIFEST);
    assert.match((await ask({ action: 'adapter-install', manifest: MANIFEST, source, approved: MANIFEST.hosts, json: '{"id":"other"}' })).error.message, /adapter\.json's text isn't its manifest/);
    assert.match((await ask({ action: 'adapter-install', manifest: MANIFEST, source, approved: MANIFEST.hosts, json: '{' })).error.message, /isn't its manifest/);
    assert.equal((await ask({ action: 'adapter-install', manifest: MANIFEST, source, approved: MANIFEST.hosts, json: text })).value, 'local.bank');
    const local = (await ask({ action: 'adapter-details', id: 'local.bank' })).value;
    assert.deepEqual([local.origin, local.code.text, local.json, local.kept.review, local.kept.catalogue], ['local', source, { text }, 'local', null]);
    assert.match(local.kept.added, /^\d{4}-/);
    assert.match((await ask({ action: 'adapter-install', manifest: MANIFEST, source, approved: MANIFEST.hosts })).error.message, /isn't its manifest/);
    assert.deepEqual(await ask({ action: 'adapter-details', id: 'nope' }), { ok: true, value: null });
    assert.deepEqual(await ask({ action: 'adapter-details', id: 'toString' }), { ok: true, value: null });
  }
  assert.deepEqual(background.provenance({ review: 'local', added: 'then' }), { review: 'local', reviewers: [], added: 'then', catalogue: null });
});

test("every runner script is loaded by a test, so the coverage gate holds it (node's coverage skips files no test loads)", () => {
  const tests = fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.test.mjs')).map((f) => fs.readFileSync(path.join(ROOT, 'tests', f), 'utf8')).join('\n');
  for (const file of fs.readdirSync(path.join(ROOT, 'runner')).filter((f) => f.endsWith('.js'))) {
    assert.ok(tests.includes(`runner/${file}`) || tests.includes(`'${file.replace(/\.js$/, '')}'`), file);
  }
});

test("who owns a domain, from the extension's pages only: the background's lookup (runner/rdap.js), the domain alone sent", async () => {
  const { root, api } = rootFor(false);
  const own = root.fetch;
  const fetched = [];
  root.fetch = async (url, init) => {
    if (!String(url).startsWith('https://')) return own(url, init);
    fetched.push([url, init.method, init.credentials, init.referrerPolicy]);
    const body = url.endsWith('dns.json') ? { services: [[['example'], ['https://rdap.registry.example/rdap/']]] } : { objectClassName: 'domain', ldhName: 'BANK.EXAMPLE' };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  background.install(root);
  const ask = (message) => new Promise((resolve) => api.runtime.onMessage.fire(message, { id: 'ext', url: api.runtime.getURL('runner/export.html') }, resolve));
  const first = plain(await ask({ action: 'rdap-lookup', host: 'www.bank.example', hint: 'bank.example' }));
  assert.deepEqual(first, { ok: true, value: { status: 'ask', server: 'rdap.registry.example', domain: 'bank.example' } });
  const done = plain(await ask({ action: 'rdap-lookup', host: 'www.bank.example', hint: 'bank.example', consent: true }));
  assert.equal(done.value.result.domain, 'bank.example');
  assert.deepEqual(fetched, [
    [root.IlContoRdap.BOOTSTRAP, 'GET', 'omit', 'no-referrer'],
    ['https://rdap.registry.example/rdap/domain/bank.example', 'GET', 'omit', 'no-referrer'],
  ]);
  // A hint that isn't text is no hint; a name that isn't a domain is refused.
  assert.equal(plain(await ask({ action: 'rdap-lookup', host: 'x.y.bank.example', hint: 7 })).value.result.domain, 'bank.example');
  assert.equal(plain(await ask({ action: 'rdap-lookup', host: 'localhost' })).error.code, 'no_domain');
});

test("each tab's domains while the person browses (ADR-1021): webRequest observed, the watcher put in and heard, its state for the popup", async () => {
  const activity = load('runner/activity.js');
  for (const firefox of [false, true]) {
    const { api, bg, ask } = await installed(firefox);
    await bg.env.browsingStarted;
    // The open tab on a supported site got the watcher, once it was read; the others nothing.
    const injected = api.calls.filter((c) => (c[0] === 'scripting' && c[1].files[0] === 'runner/watch.js') || (c[0] === 'executeScript' && c[2].file === '/runner/watch.js'));
    assert.deepEqual(injected, firefox
      ? [['executeScript', 1, { file: '/runner/watch.js', frameId: 0 }]]
      : [['scripting', { target: { tabId: 1, frameIds: [0] }, files: ['runner/watch.js'] }]]);
    // Observing listeners only (no 'blocking'), for every URL.
    for (const name of ['onResponseStarted', 'onBeforeRedirect']) assert.equal(api.webRequest[name].listeners.length, 1, name);
    api.webRequest.onResponseStarted.fire({ tabId: 1, url: 'https://bank.example/a', method: 'GET', type: 'xmlhttprequest', timeStamp: 1000 });
    api.webRequest.onBeforeRedirect.fire({ tabId: 1, url: 'https://bank.example/b', method: 'POST', type: 'xmlhttprequest', timeStamp: 2000 });
    api.webRequest.onErrorOccurred.fire({ tabId: 1, url: 'https://tracker.example/c', method: 'GET', error: 'net::ERR_BLOCKED_BY_CLIENT', timeStamp: 3000 });
    // The watcher's hosts: from a tab's top frame of this extension only.
    const said = { ilcontoWatch: 'hosts', entries: [{ host: 'pixel.test', first: 1000, last: 1000, count: 1 }] };
    const tab = { id: 1, url: 'https://bank.example/accounts' };
    for (const [message, sender] of [
      [said, { id: 'other', tab, frameId: 0, url: tab.url }],
      [said, { id: 'ext', frameId: 0, url: tab.url }],
      [said, { id: 'ext', tab, frameId: 2, url: tab.url }],
      [{ ilcontoWatch: 'other' }, { id: 'ext', tab, frameId: 0, url: tab.url }],
      [null, { id: 'ext', tab, frameId: 0, url: tab.url }],
    ]) assert.equal(api.runtime.onMessage.listeners.map((fn) => fn(message, sender, () => {})).includes(true), false);
    api.runtime.onMessage.fire(said, { id: 'ext', tab, frameId: 0, url: tab.url }, () => {});
    await bg.env.browsing.flush();
    const state = await ask({ action: 'browsing-state', tabId: 1 });
    assert.equal(state.value.site, 'Example Bank');
    assert.equal(state.value.paused, false);
    assert.deepEqual(state.value.record.seen.map((e) => [e.host, e.status, e.reads, e.writes, e.unknown]), [
      ['bank.example', 'allowed', 1, 1, 0],
      ['pixel.test', 'outside', 0, 0, 1],
    ], 'no run: the error is no block');
    assert.equal((await ask({ action: 'browsing-state', tabId: 2 })).value.site, null, 'a site no adapter supports');
    assert.equal((await ask({ action: 'browsing-state', tabId: 3 })).value.site, null, 'a page of no site');
    // The tab goes elsewhere: its domains go; back, and loaded: watched again.
    api.tabs.onUpdated.fire(1, { url: 'https://elsewhere.example/' }, { id: 1, url: 'https://elsewhere.example/' });
    await bg.env.browsing.flush();
    assert.equal(bg.env.browsing.record(1), null);
    api.tabs.onUpdated.fire(1, { status: 'complete' }, { id: 1, url: 'https://bank.example/accounts' });
    api.tabs.onUpdated.fire(1, { status: 'complete' }, undefined);
    await bg.env.browsing.flush();
    assert.notEqual(bg.env.browsing.record(1), null);
    // Paused on the site: the tab keeps nothing.
    await ask({ action: 'pause', scope: 'site', tabId: 1, until: 'resume' });
    await bg.env.browsing.flush();
    assert.equal(bg.env.browsing.record(1), null);
    assert.equal((await ask({ action: 'browsing-state', tabId: 1 })).value.paused, true);
    await ask({ action: 'resume', id: 'bank.example' });
    api.tabs.onUpdated.fire(1, { status: 'complete' }, { id: 1, url: 'https://bank.example/accounts' });
    await bg.env.browsing.flush();
    assert.notEqual(bg.env.browsing.record(1), null);
    // Closed.
    api.tabs.onRemoved.fire(1);
    await bg.env.browsing.flush();
    assert.equal(bg.env.browsing.record(1), null);
    assert.equal(typeof activity.BROWSING, 'string');
  }
});

test("the supported sites for a tab's domains: read again after a while, a failed read not kept", async () => {
  const { bg } = await installed(false);
  let now = 0;
  const env = { ...bg.env, ms: () => now };
  let reads = 0;
  const bundled = env.bundled;
  env.bundled = async () => {
    reads += 1;
    if (reads === 2) throw new Error('aborted');
    return bundled();
  };
  const site = background.siteReader(env, load('runner/pause.js'));
  const found = await site('bank.example');
  assert.deepEqual([found.site.label, found.manifests.map((m) => m.id)], ['Example Bank', ['test.bundled']]);
  assert.equal(await site('nowhere.example'), null);
  assert.equal(reads, 1, 'read once meanwhile');
  now = load('runner/activity.js').SITES_MS + 1;
  await assert.rejects(site('bank.example'));
  assert.equal((await site('bank.example')).site.label, 'Example Bank', 'read again after a failure');
  assert.equal(reads, 3);
  assert.deepEqual((await background.adapterManifests(bg.env)).map((m) => m.id), ['test.bundled']);
});

test("where the guard holds a request, for a tab's domains: the running adapter's hosts when its guard covers it, else nothing", () => {
  const guard = { hosts: ['bank.example'], covered: (d) => d.tabId === 7 };
  const runner = { current: null };
  const guarded = background.guardedBy(runner);
  assert.equal(guarded({ tabId: 7 }), null, 'no run');
  runner.current = { guard: undefined };
  assert.equal(guarded({ tabId: 7 }), null, 'its guard not on yet');
  runner.current = { guard };
  assert.deepEqual(guarded({ tabId: 7 }), ['bank.example']);
  assert.equal(guarded({ tabId: 1 }), null, 'a tab it leaves out');
  // With the domains whose files it lets the page load (ADR-1002 decision 29), each with its subdomains.
  runner.current = { guard: { ...guard, ownDomains: ['bank.example'] } };
  assert.deepEqual(guarded({ tabId: 7 }), ['bank.example', 'bank.example', '*.bank.example']);
  // And its third parties' hosts (decision 31), as written.
  runner.current = { guard: { ...guard, thirdParties: [{ host: 'p11.techlab-cdn.com', purpose: 'a bot check', may: ['scripts'] }] } };
  assert.deepEqual(guarded({ tabId: 7 }), ['bank.example', 'p11.techlab-cdn.com']);
});

test("a build's background (ADR-1180): the reader put in the tab, the tab's requests recorded while watched, AI's actions, a connect asking for the build scope once AI is on", async () => {
  for (const firefox of [false, true]) {
    const { root, api } = rootFor(firefox);
    const env = background.environment(root);
    if (firefox) {
      api.tabs.executeScript = async (tabId, details) => { api.calls.push(['executeScript', tabId, details]); return [details.code ? { read: true } : undefined]; };
      assert.deepEqual(await env.exec(3, 'look', 'https://bank.example/x'), { read: true });
      assert.deepEqual(api.calls.slice(-2).map((c) => c[2]), [{ file: '/runner/build-reader.js', frameId: 0 }, { code: '__ilcontoBuildReader["look"]("https://bank.example/x")', frameId: 0 }]);
    } else {
      api.scripting.executeScript = async (details) => { api.calls.push(['scripting', details]); return [{ result: details.func ? details.func('read', null) : undefined }]; };
      root.__ilcontoBuildReader = { read: () => 'page' };
      globalThis.__ilcontoBuildReader = { read: () => 'page' };
      assert.equal(await env.exec(3, 'read'), 'page');
      delete globalThis.__ilcontoBuildReader;
      assert.deepEqual(api.calls.at(-1)[1].args, ['read', null]);
    }
  }
  const { root, api } = rootFor(false);
  const installed = background.install(root);
  await installed.env.ready;
  const ask = (m) => new Promise((resolve) => installed.actions(m, { id: api.runtime.id, url: api.runtime.getURL('runner/build.html') }, resolve));
  assert.deepEqual((await ask({ action: 'ai-state' })).value, { on: false, connected: false, scope: false });
  installed.env.seen.watch(5);
  api.webRequest.onBeforeRequest.fire({ tabId: 5, requestId: 'r', method: 'GET', url: 'https://bank.example/a' });
  api.webRequest.onBeforeRequest.fire({ tabId: 6, requestId: 'r', method: 'GET', url: 'https://bank.example/a' });
  api.webRequest.onSendHeaders.fire({ tabId: 5, requestId: 'r', requestHeaders: [{ name: 'Accept', value: 'x' }] });
  api.webRequest.onSendHeaders.fire({ tabId: 6, requestId: 'r', requestHeaders: [] });
  assert.deepEqual(installed.env.seen.list(5).map((r) => r.headerNames), [['accept']]);
  assert.deepEqual(installed.env.seen.list(6), []);
  // With AI on, a connect asks for the build scope too.
  api.store['ilconto.ai'] = { on: true };
  const asked = [];
  root.fetch = async (url, init) => { asked.push(init && init.body); return { ok: false, status: 500, json: async () => null }; };
  await ask({ action: 'ilconto-connect', url: 'https://money.example' });
  assert.match(String(asked.at(-1)), /scope=import%3Awrite\+adapters%3Abuild/);
  // A recipe of the person's own: its Details show its recipe, where it came from.
  api.store['ilconto.adapters'] = { 'local.ai': { manifest: { ...MANIFEST, id: 'local.ai' }, source: '', entry: { recipe: '{"version":1}' }, json: '{}', review: 'local', origin: 'ai', repairs: { id: 'test.bundled', version: '1.0.0' }, added: 'x' } };
  const shown = (await ask({ action: 'adapter-details', id: 'local.ai' })).value;
  assert.deepEqual([shown.code, shown.kept.origin, shown.kept.repairs, shown.kept.entry], [{ kind: 'recipe', text: '{\n  "version": 1\n}\n' }, 'ai', { id: 'test.bundled', version: '1.0.0' }, true]);
  api.store['ilconto.adapters'] = { 'local.code': { manifest: { ...MANIFEST, id: 'local.code' }, source: 'src', json: '{}', review: 'local', added: 'x' } };
  const code = (await ask({ action: 'adapter-details', id: 'local.code' })).value;
  assert.deepEqual([code.code.kind, code.kept.origin, code.kept.repairs, code.kept.entry], ['adapter', null, null, false]);
  // A waiting repair is listed with the catalogue's waiting updates.
  api.store['ilconto.adapters'] = { 'local.code': { manifest: { ...MANIFEST, id: 'local.code' }, source: 'src', json: '{}', review: 'local', added: 'x', approved: { hosts: ['bank.example'] }, update: { manifest: { ...MANIFEST, id: 'local.code', version: '1.0.1' } } } };
  assert.deepEqual((await ask({ action: 'updates-waiting' })).value.map((u) => [u.id, u.local, u.version]), [['local.code', true, '1.0.1']]);
  // "On this site" with AI on: the fixes for the tab's adapters.
  const here = (await ask({ action: 'export-here-state', tabId: 4 })).value;
  assert.deepEqual([here.ai, here.fixes], [true, []]);
});

test("a page the run's tab opens (Il Conto's ADR-1228): the tab's own navigation, the main document's last status and headers, where it landed; refused or too slow, said", async () => {
  const { root, api } = rootFor(false);
  api.webRequest.onHeadersReceived = event();
  // The settling wait (NAVIGATION_SETTLE_MS) at once, the page's own timeout as it is.
  const settles = [];
  root.setTimeout = (fn, ms) => {
    if (ms === 1000) settles.push(ms);
    return setTimeout(fn, ms === 1000 ? 0 : ms);
  };
  const env = background.environment(root);
  api.tabs.update = async (tabId, details) => {
    api.calls.push(['update', tabId, details]);
    setTimeout(() => {
      const headers = api.webRequest.onHeadersReceived;
      // Another tab's document, then a redirect's and the page's own.
      headers.fire({ tabId: 99, statusCode: 500, responseHeaders: [] });
      headers.fire({ tabId, statusCode: 302, responseHeaders: [{ name: 'Location', value: '/orders?x=1' }] });
      headers.fire({ tabId, statusCode: 503, responseHeaders: [{ name: 'Retry-After', value: '30' }, { name: 'X-Empty' }] });
      api.tabs.onUpdated.fire(99, { status: 'loading' }, { id: 99 });
      api.tabs.onUpdated.fire(tabId, { status: 'complete' }, { id: tabId, url: 'https://bank.example/old' });
      api.tabs.onUpdated.fire(tabId, { status: 'loading' }, { id: tabId, url: details.url });
      api.tabs.onUpdated.fire(tabId, { status: 'complete' }, { id: tabId, url: 'https://bank.example/orders?x=1' });
    });
  };
  const page = await env.navigate(3, 'https://bank.example/orders');
  assert.deepEqual(page, { status: 503, headers: { 'retry-after': '30', 'x-empty': '' }, url: 'https://bank.example/orders?x=1' });
  assert.deepEqual(api.calls.find((c) => c[0] === 'update'), ['update', 3, { url: 'https://bank.example/orders' }]);
  // Its listeners gone once it loaded.
  assert.deepEqual([api.webRequest.onHeadersReceived.listeners.length, api.tabs.onUpdated.listeners.length], [0, 0]);
  assert.ok(settles.length > 0, 'it waited for the page to stay');
  // A page that sends the tab on as it loads (a form its script submits): followed to where it stays.
  api.tabs.update = async (tabId, details) => {
    setTimeout(() => {
      const headers = api.webRequest.onHeadersReceived;
      api.tabs.onUpdated.fire(tabId, { status: 'loading' }, { id: tabId, url: details.url });
      headers.fire({ tabId, statusCode: 200, responseHeaders: [{ name: 'X-Hop', value: 'blank' }] });
      api.tabs.onUpdated.fire(tabId, { status: 'complete' }, { id: tabId, url: 'https://bank.example/blank' });
      headers.fire({ tabId, statusCode: 302, responseHeaders: [] });
      headers.fire({ tabId, statusCode: 200, responseHeaders: [{ name: 'X-Hop', value: 'app' }] });
      api.tabs.onUpdated.fire(tabId, { status: 'loading' }, { id: tabId });
      api.tabs.onUpdated.fire(tabId, { status: 'complete' }, { id: tabId, url: 'https://bank.example/app/' });
    });
  };
  assert.deepEqual(await env.navigate(3, 'https://bank.example/entry'), { status: 200, headers: { 'x-hop': 'app' }, url: 'https://bank.example/app/' });
  // The last document's headers after its 'complete' (Firefox): the same page, waited for again.
  api.tabs.update = async (tabId, details) => {
    setTimeout(() => {
      const headers = api.webRequest.onHeadersReceived;
      api.tabs.onUpdated.fire(tabId, { status: 'loading' }, { id: tabId, url: details.url });
      headers.fire({ tabId, statusCode: 302, responseHeaders: [] });
      api.tabs.onUpdated.fire(tabId, { status: 'complete' }, { id: tabId, url: 'https://bank.example/app/#/' });
      headers.fire({ tabId, statusCode: 200, responseHeaders: [{ name: 'X-Hop', value: 'late' }] });
    });
  };
  assert.deepEqual(await env.navigate(3, 'https://bank.example/entry'), { status: 200, headers: { 'x-hop': 'late' }, url: 'https://bank.example/app/#/' });
  // No document's headers (the guard or the network refused it): status 0.
  api.tabs.update = async (tabId) => {
    setTimeout(() => {
      api.tabs.onUpdated.fire(tabId, { status: 'loading' }, { id: tabId });
      api.tabs.onUpdated.fire(tabId, { status: 'complete' }, { id: tabId, url: 'chrome-error://chromewebdata/' });
    });
  };
  assert.deepEqual((await env.navigate(3, 'https://bank.example/orders')).status, 0);
  api.tabs.update = async () => {
    throw new Error('No tab with id: 3');
  };
  await assert.rejects(env.navigate(3, 'https://bank.example/orders'), /No tab/);
  // A page that never loads: failed after RELOAD_MS, said in the extension's words.
  api.tabs.update = async () => {};
  root.setTimeout = (fn) => setTimeout(fn);
  await assert.rejects(env.navigate(3, 'https://bank.example/orders'), (e) => e.word === 'error_page_not_opened');
  assert.deepEqual([api.webRequest.onHeadersReceived.listeners.length, api.tabs.onUpdated.listeners.length], [0, 0]);
});

test("Il Conto's own catalogue's keys: the release's and the one Submit's target names; what the person submitted", async () => {
  const KEY = 'RWQYB/bl1MOyoVSYNTHETICKEYSYNTHETICKEYSYNTHETICKEY1234';
  const { root, api } = rootFor(false);
  root.fetch = async (url) => {
    api.calls.push(['fetch', url]);
    if (!String(url).endsWith('catalogue/submit.json')) throw new Error('not here');
    return { json: async () => ({ open: false, catalogue: { address: 'https://catalogue.example/', key: KEY } }) };
  };
  const env = background.environment(root);
  const RELEASE = ['RWSbjDAwCVXB9DGb5pVpILai+WQCp4OGlq/HNK2qumRNC4fM2vtGplqV'];
  assert.deepEqual(await env.official(), [...RELEASE, KEY]);
  // A configuration that doesn't read names none: the release's only.
  root.fetch = async () => { throw new Error('no file'); };
  assert.deepEqual(await background.environment(root).official(), RELEASE);
  assert.deepEqual(await env.submissions(), {});
  await api.storage.local.set({ 'ilconto.submissions': { 'local.x': { id: 'ilconto.x', version: '1.0.0' } } });
  assert.deepEqual(await env.submissions(), { 'local.x': { id: 'ilconto.x', version: '1.0.0' } });
});

test("an adapter's package (Il Conto's ADR-1353): the SHA-256 of its files' list as sha256sum writes it, bundled, local or a recipe; none for no such site script", async () => {
  const { createHash } = await import('node:crypto');
  const hex = (text) => createHash('sha256').update(text).digest('hex');
  const code = 'adapter.run = async () => ({});\n';
  const json = '{"id":"test.bundled"}\n';
  const recipe = { steps: [] };
  const env = {
    sha256: async (bytes) => createHash('sha256').update(bytes).digest('hex'),
    packs: load('runner/packs.js'),
    bundled: async () => ({ 'test.bundled': { manifest: { id: 'test.bundled' }, file: 'a.js', json: 'a.json' } }),
    packagedText: async (file) => (file === 'a.js' ? `${background.WRAP_OPEN}${code}${background.WRAP_CLOSE}` : json),
    community: { get: async (id) => (id === 'local.mine' ? { manifest: { id }, json, source: `${code}// mine\n`, origin: 'local' } : undefined) },
    catalogue: { recipe: async (id) => (id === 'recipe.bank' ? { manifest: { id }, entry: { recipe: JSON.stringify(recipe) } } : undefined), worksFor: async () => null },
  };
  assert.equal(await background.packageOf(env, 'test.bundled'), hex(`${hex(code)}  adapter.js\n${hex(json)}  adapter.json\n`));
  // Someone's copy of the same id, its code changed: another package.
  assert.equal(await background.packageOf(env, 'local.mine'), hex(`${hex(`${code}// mine\n`)}  adapter.js\n${hex(json)}  adapter.json\n`));
  assert.equal(await background.packageOf(env, 'recipe.bank'), hex(`${hex(`${JSON.stringify(recipe, null, 2)}\n`)}  recipe.json\n`));
  await assert.rejects(background.packageOf(env, 'gone'), /no adapter gone/);
});

test('a site that changed (the usability review of 2026-12-17, S11): Report it where its maintainers are, the repository a newer version may come from, Repair with AI on; Check for an updated site script', async () => {
  const { root, api } = rootFor(false);
  const bundled = { adapters: { 'test.bundled': { manifest: { ...MANIFEST, id: 'test.bundled' }, file: 'runner/adapters/test.bundled.js', json: 'adapters/test.bundled/adapter.json', page: null } } };
  let submit = { open: true, forge: 'github', repository: 'https://github.com/example/ilconto-extension' };
  root.fetch = async (url) => {
    if (String(url).endsWith('catalogue/submit.json')) return { json: async () => submit, text: async () => JSON.stringify(submit) };
    return { json: async () => bundled, text: async () => `${background.WRAP_OPEN}adapter.run = 1;\n${background.WRAP_CLOSE}` };
  };
  const installed = background.install(root);
  await installed.env.ready;
  const ask = async (m) => plain(await new Promise((resolve) => installed.actions(m, { id: api.runtime.id, url: api.runtime.getURL('runner/export.html') }, resolve)));
  const version = MANIFEST.version;
  // One of the extension's own: its repository's issues, nothing to check, no repair with AI off.
  assert.deepEqual((await ask({ action: 'export-site-changed', id: 'test.bundled' })).value, {
    origin: 'bundled', version, repository: null, repair: false,
    report: `https://github.com/example/ilconto-extension/issues/new?title=Site+changed%3A+test.bundled+${version}&body=test.bundled+${version}`,
  });
  // A configuration that names no repository: no Report it.
  submit = { open: false };
  assert.equal((await ask({ action: 'export-site-changed', id: 'test.bundled' })).value.report, null);
  // No such adapter.
  assert.equal((await ask({ action: 'export-site-changed', id: 'gone' })).value, null);
  // A catalogue's: Il Conto's own (the extension's repository), someone's (its feedback), and the person's own (none).
  submit = { open: true, forge: 'github', repository: 'https://github.com/example/ilconto-extension' };
  const kept = (id, official) => ({ manifest: { ...MANIFEST, id }, source: 'src', json: '{}', review: 'reviewed', origin: 'catalogue', added: 'x', catalogue: { repository: official ? 'repo-official' : 'repo-alice', name: 'R', url: 'https://r.example/', official, version } });
  api.store['ilconto.adapters'] = { 'cat.official': kept('cat.official', true), 'cat.alice': kept('cat.alice', false), 'local.mine': { manifest: { ...MANIFEST, id: 'local.mine' }, source: 'src', json: '{}', review: 'local', added: 'x' } };
  installed.env.catalogue.reportFor = async (k) => `https://tracker.example/${k.manifest.id}`;
  api.store['ilconto.ai'] = { on: true };
  const official = (await ask({ action: 'export-site-changed', id: 'cat.official' })).value;
  assert.deepEqual([official.origin, official.repository, new URL(official.report).pathname], ['catalogue', 'repo-official', '/example/ilconto-extension/issues/new']);
  const alice = (await ask({ action: 'export-site-changed', id: 'cat.alice' })).value;
  assert.deepEqual([alice.origin, alice.repository, alice.report], ['catalogue', 'repo-alice', 'https://tracker.example/cat.alice']);
  const mine = (await ask({ action: 'export-site-changed', id: 'local.mine' })).value;
  assert.deepEqual([mine.origin, mine.repository, mine.report], ['local', null, null]);
  // A run the extension stopped: the same places, an issue saying the code and the field (never a value).
  const stopped = (id, more = {}) => ask({ action: 'export-stopped-report', id, code: 'secret_in_output', field: 'transactions[3].description', ...more });
  assert.equal((await stopped('test.bundled')).value, `https://github.com/example/ilconto-extension/issues/new?${new URLSearchParams({ title: `Stopped by the extension: test.bundled ${version}`, body: `test.bundled ${version}\nsecret_in_output: transactions[3].description` })}`);
  assert.match((await stopped('cat.official', { field: null })).value, /title=Stopped\+by\+the\+extension%3A\+cat\.official.*&body=cat\.official\+[^&]*%0Asecret_in_output$/);
  // (Details asks it too, for "Works for me": with no address of its own.)
  installed.env.catalogue.worksFor = async (k, address = () => null) => address('https://github.com/alice/repo/issues', k.manifest.id, '9.9.9');
  assert.match((await stopped('cat.alice', { code: 7 })).value, /^https:\/\/github\.com\/alice\/repo\/issues\/new\?title=Stopped.*body=cat\.alice\+9\.9\.9%0Atransactions/);
  assert.equal((await stopped('local.mine')).value, null);
  assert.equal((await stopped('gone')).value, null);
  submit = { open: false };
  assert.equal((await stopped('test.bundled')).value, null);
  submit = { open: true, forge: 'github', repository: 'https://github.com/example/ilconto-extension' };
  // Check for an updated site script: its repository read again; updated, waiting for approval, or none; none without a repository.
  const refreshed = [];
  let updated = [{ id: 'cat.alice', to: '1.1.0' }];
  let waiting = [];
  installed.env.catalogue.refresh = async (repo) => { refreshed.push(repo); return { entries: 1, problems: [], updated }; };
  installed.env.catalogue.waiting = async () => waiting;
  assert.deepEqual((await ask({ action: 'export-site-changed-check', id: 'cat.alice' })).value, { status: 'updated', version: '1.1.0' });
  updated = [];
  waiting = [{ id: 'cat.alice' }];
  assert.deepEqual((await ask({ action: 'export-site-changed-check', id: 'cat.alice' })).value, { status: 'waiting', repository: 'repo-alice' });
  waiting = [];
  assert.deepEqual((await ask({ action: 'export-site-changed-check', id: 'cat.alice' })).value, { status: 'none' });
  assert.deepEqual(refreshed, ['repo-alice', 'repo-alice', 'repo-alice']);
  for (const id of ['local.mine', 'test.bundled']) assert.deepEqual((await ask({ action: 'export-site-changed-check', id })).value, { status: 'none' });
  assert.equal(refreshed.length, 3, 'nothing to read again');
});
