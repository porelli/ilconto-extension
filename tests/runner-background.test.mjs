// The runner's side of the background (runner/background.js) and local
// adapters' store (runner/community.js), over fakes of both browsers' APIs.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, inBrowser, load, plain, port, tick } from './helpers/runner.mjs';

const background = load('runner/background.js');
const community = load('runner/community.js');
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
  const tabsUpdated = event();
  const api = {
    calls,
    runtime: {
      id: 'ext',
      getManifest: () => ({ manifest_version: firefox ? 2 : 3 }),
      getURL: (f) => `${firefox ? 'moz' : 'chrome'}-extension://ext/${f}`,
      onConnect: event(),
      onMessage: event(),
      ...(firefox ? { getBrowserInfo: async () => ({}) } : {}),
    },
    tabs: {
      onUpdated: tabsUpdated,
      onRemoved: event(),
      get: async (tabId) => ({ id: tabId, url: 'https://bank.example/accounts' }),
      reload: (tabId) => {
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
      create: async (details) => calls.push(['create', details]),
    },
    scripting: { executeScript: async (details) => calls.push(['scripting', details]) },
    permissions: { contains: async ({ origins }) => origins.every((o) => o.includes('.example')) },
    storage: { local: { get: async (key) => ({ [key]: store[key] }), set: async (values) => Object.assign(store, values) } },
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
    IlContoGuard: load('runner/guard.js'),
    IlContoCapture: load('runner/capture.js'),
    IlContoRuns: load('runner/runs.js'),
    IlContoCommunity: community,
    setTimeout,
    clearTimeout,
    crypto: globalThis.crypto,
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
  assert.equal(Object.keys(await env.bundled())[0], 'test.bundled');
  await env.bundled();
  assert.equal(api.calls.filter((c) => c[0] === 'fetch').length, 1, 'read once');
  assert.equal((await env.tab(3)).url, 'https://bank.example/accounts');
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
  const store = community.createCommunity({ api, runtime, now: () => '2026-11-24T00:00:00Z' });
  assert.deepEqual(await store.all(), {});
  assert.equal(await store.install(MANIFEST, 'defineAdapter(() => {})', {}), 'local.bank');
  assert.deepEqual(await store.get('local.bank'), { manifest: MANIFEST, source: 'defineAdapter(() => {})', review: 'local', added: '2026-11-24T00:00:00Z' });
  assert.equal(await store.get('toString'), undefined);
  await assert.rejects(store.install({ id: 'x' }, 'x', {}), /invalid adapter.json/);
  await assert.rejects(store.install(MANIFEST, '', {}), /adapter.js is empty/);
  await assert.rejects(store.install(MANIFEST, 5, {}), /adapter.js is empty/);
  await assert.rejects(store.install(MANIFEST, 'x'.repeat(community.SOURCE_BYTES + 1), {}), /larger than 1 MiB/);
  await assert.rejects(store.install(MANIFEST, 'x', { 'local.bank': {} }), /an adapter the extension ships/);
  await store.remove('local.bank');
  assert.deepEqual(await store.all(), {});
  const summary = community.summary('local.bank', MANIFEST, 'local');
  assert.deepEqual(summary.trust, ['page_script', 'capture_header']);
  assert.deepEqual(summary.reads, ['read_storage', 'download']);
  assert.deepEqual(summary.writes, ['https://bank.example/graphql']);
  assert.equal(summary.review, 'local');
  const plainManifest = { ...MANIFEST, capabilities: undefined, writes: undefined };
  assert.deepEqual([community.summary('b', plainManifest, 'bundled').review, community.summary('b', plainManifest, 'bundled').trust], ['shipped', []]);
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
    assert.deepEqual(plain(await ask({ action: 'adapter-install', manifest: MANIFEST, source: 'defineAdapter(() => {})' }, own)), { ok: true, value: 'local.bank' });
    const listed = plain(await ask({ action: 'adapters-list' }, own));
    assert.equal(listed.value.userScripts, 'on');
    assert.deepEqual(listed.value.adapters.map((a) => [a.id, a.origin]), [['test.bundled', 'bundled'], ['local.bank', 'local']]);
    assert.deepEqual(plain(await ask({ action: 'user-scripts-state' }, own)), { ok: true, value: 'on' });
    assert.deepEqual(plain(await ask({ action: 'adapter-remove', id: 'local.bank' }, own)), { ok: true, value: null });
    const refused = plain(await ask({ action: 'adapter-run', tabId: 1, adapter: { kind: 'bundled', id: 'nope' } }, own));
    assert.deepEqual(refused, { ok: false, error: { code: 'adapter_unknown', message: 'no bundled adapter nope' } });
    const failed = plain(await ask({ action: 'adapter-install', manifest: {} }, own));
    assert.equal(failed.error.code, 'failed');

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
    assert.equal(installed.runner.current, null);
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
  const withIt = inBrowser(['runner/scope.js', 'runner/host.js', 'runner/guard.js', 'runner/capture.js', 'runner/community.js', 'runner/runs.js', 'runner/background.js'], {
    ...root, IlContoGuard: undefined, IlContoCapture: undefined, IlContoRuns: undefined, IlContoCommunity: undefined,
  });
  assert.equal(typeof withIt.IlContoRunner.runner.start, 'function');
  assert.equal(typeof withIt.IlContoScope.adapterScope, 'function');
  assert.equal(typeof withIt.IlContoHost.createHost, 'function');
});
