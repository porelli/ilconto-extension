// Adapter runs as the background drives them (runner/runs.js), on fakes of
// the browser and of the realm.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { load, port, tick } from './helpers/runner.mjs';

const runs = load('runner/runs.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const MANIFEST = {
  manifest_version: 1,
  id: 'test.bank',
  name: 'Test Bank',
  version: '1.0.0',
  license: 'MIT',
  maintainer: { name: 'Il Conto contributors' },
  institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
  hosts: ['bank.example'],
  outputs: ['accounts', 'statements'],
  capabilities: {
    read_storage: { keys: ['eb_session'] },
    download: true,
    page_script: true,
    capture_header: { headers: ['authorization'], hosts: ['bank.example'] },
  },
  writes: [{ method: 'POST', url: 'https://bank.example/graphql', graphql: true }],
};
const { capabilities: _c, writes: _w, ...rest } = MANIFEST;
const PLAIN = { ...rest, id: 'test.plain' };

const b64 = (text) => Buffer.from(text).toString('base64');

function fakes(over = {}) {
  const calls = [];
  const log = (name) => (...args) => {
    calls.push([name, ...args]);
  };
  const timers = [];
  const env = {
    runtime,
    recipes: runtime.recipes,
    guard: { FIRST_ID: 1_000_000, RUN_IDS: 1000, install: async (e, m, tabId) => { calls.push(['guard', tabId, e.first]); return async () => calls.push(['unguard']); } },
    capture: { start: (e, c, tabId) => { calls.push(['capture', tabId]); return { captured: (name, hosts) => `Bearer for ${name} on ${hosts.join()}`, stop: log('uncapture') }; } },
    guardEnv: {},
    captureEnv: {},
    bundled: async () => ({
      'test.bank': { manifest: MANIFEST, file: 'runner/adapters/test.bank.js', page: 'runner/adapters/test.bank.page.js' },
      'test.plain': { manifest: PLAIN, file: 'runner/adapters/test.plain.js', page: null },
    }),
    community: { get: async (id) => (id === 'local.bank' ? { manifest: { ...PLAIN, id: 'local.bank', capabilities: { page_script: true } }, source: 'defineAdapter(() => {})' } : undefined) },
    userScripts: async () => 'on',
    tab: async () => ({ url: 'https://bank.example/accounts' }),
    permitted: async () => true,
    injectAgent: async (tabId) => calls.push(['inject', tabId]),
    sendAgent: async (tabId, m) => {
      calls.push(['agent', m.ilcontoAgent, m]);
      if (m.ilcontoAgent === 'fetch') return { ok: true, value: { status: 200, url: m.request.url, headers: {}, body: b64('ok') } };
      if (m.ilcontoAgent === 'storage') return { ok: true, value: 'stored' };
      if (m.ilcontoAgent === 'page') return { ok: false, error: { code: 'page', message: 'the page said no' } };
      return { ok: true, value: null };
    },
    reloadTab: async (tabId) => calls.push(['reload', tabId]),
    openRealm: async (id) => { calls.push(['realm', id]); return { close: async () => calls.push(['unrealm']) }; },
    userWorld: {
      before: async () => { calls.push(['world-before']); return { reloaded: true, close: async () => calls.push(['unworld']) }; },
      open: async (run, world) => { calls.push(['world-open']); return world; },
    },
    nonce: () => 'nonce',
    sha256: async () => 'f'.repeat(64),
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    ...over,
  };
  return { env, calls, timers, runner: runs.createRunner(env) };
}

/** Starts a run and connects its realm: answers the run, its port, and the report to come. */
async function started(world, request) {
  const report = world.runner.start({ tabId: 9, ...request });
  await tick();
  const run = world.runner.current;
  const realm = port('ilconto-realm');
  world.runner.connect(realm, { url: `chrome-extension://x/runner/realm.html?run=${run.id}` });
  const say = async (m) => {
    realm.onMessage.fire(JSON.stringify(m));
    await tick();
  };
  return { run, realm, say, report, replies: () => realm.posted.slice(1).map((t) => JSON.parse(t)) };
}

test('a bundled adapter runs: guard, capture, agent, realm, its operations, its end, in order', async () => {
  const world = fakes();
  const { run, realm, say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' }, since: '2026-01-01' });
  const start = JSON.parse(realm.posted[0]);
  assert.deepEqual(start, { op: 'start', manifest: MANIFEST, options: { since: '2026-01-01' }, file: 'runner/adapters/test.bank.js' });
  assert.deepEqual(world.calls.slice(0, 5).map((c) => c[0]), ['guard', 'capture', 'reload', 'inject', 'agent']);
  assert.deepEqual(world.calls[4][2].page, ['runner/adapters/test.bank.page.js']);
  assert.equal(world.calls[0][2], 1_000_000 + 1000);

  await say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/a', headers: {}, body: null } });
  await say({ id: 2, op: 'storage', key: 'eb_session' });
  await say({ id: 3, op: 'captured', name: 'authorization', hosts: ['bank.example'] });
  await say({ id: 4, op: 'download', request: { method: 'GET', url: 'https://bank.example/s.pdf', headers: {}, body: null } });
  await say({ id: 5, op: 'output', kind: 'accounts', items: [{ a: 1 }] });
  await say({ id: 6, op: 'output', kind: 'accounts', items: [{ a: 2 }] });
  await say({ id: 7, op: 'file', file: { id: 'file-1', name: 's.pdf', media_type: 'application/pdf', bytes: b64('%PDF') } });
  await say({ id: 8, op: 'page', source: '(() => 1)', args: [] });
  await say({ id: 0, op: 'progress', progress: { done: 1 } });
  await say({ id: 0, op: 'log', line: 'read 2' });
  realm.onMessage.fire('not json');
  assert.deepEqual(replies().map((r) => [r.id, r.ok]), [[1, true], [2, true], [3, true], [4, true], [5, true], [6, true], [7, true], [8, false]]);
  assert.equal(replies()[0].value.body, b64('ok'));
  assert.equal(replies()[1].value, 'stored');
  assert.equal(replies()[2].value, 'Bearer for authorization on bank.example');
  assert.deepEqual(replies()[7].error, { code: 'page', message: 'the page said no' });
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: { accounts: 2 } } });
  const got = await report;
  assert.equal(run.ended, true);
  assert.deepEqual(got.adapter, { kind: 'bundled', id: 'test.bank', version: '1.0.0' });
  assert.equal(got.result.outcome, 'complete');
  assert.deepEqual(got.outputs, { accounts: [{ a: 1 }, { a: 2 }] });
  assert.deepEqual(got.files, [{ id: 'file-1', name: 's.pdf', media_type: 'application/pdf', size: 4, sha256: 'f'.repeat(64), bytes: b64('%PDF') }]);
  assert.deepEqual(got.progress, [{ done: 1 }]);
  assert.deepEqual(got.logs, ['read 2']);
  assert.deepEqual(world.calls.slice(-5).map((c) => (c[0] === 'agent' ? `agent:${c[1]}` : c[0])), ['unrealm', 'reload', 'agent:end', 'uncapture', 'unguard']);
  assert.equal(world.runner.current, null);
  // A message after the end changes nothing.
  await say({ id: 9, op: 'log', line: 'late' });
  assert.deepEqual(got.logs, ['read 2']);
});

test('every operation is checked again against the manifest: a refusal ends the run failed with its code', async () => {
  const cases = [
    [{ op: 'fetch', request: { method: 'GET', url: 'https://evil.example/', headers: {}, body: null } }, 'host_not_declared', 'test.bank'],
    [{ op: 'fetch', request: { method: 'POST', url: 'https://bank.example/transfers', headers: {}, body: b64('a=1') } }, 'write_not_declared', 'test.bank'],
    [{ op: 'fetch', request: { method: 'GET', url: 'not a url', headers: {}, body: null } }, 'url_invalid', 'test.bank'],
    [{ op: 'download', request: { method: 'POST', url: 'https://bank.example/g', headers: {}, body: null } }, 'method_not_allowed', 'test.bank'],
    [{ op: 'download', request: { method: 'GET', url: 'https://bank.example/g', headers: {}, body: null } }, 'capability_missing', 'test.plain'],
    [{ op: 'page', source: '(() => 1)', args: [] }, 'capability_missing', 'test.plain'],
    [{ op: 'storage', key: 'other' }, 'storage_key_not_declared', 'test.bank'],
    [{ op: 'storage', key: 'eb_session' }, 'storage_key_not_declared', 'test.plain'],
    [{ op: 'captured', name: 'cookie', hosts: ['bank.example'] }, 'header_not_declared', 'test.bank'],
    [{ op: 'captured', name: 'authorization', hosts: ['evil.example'] }, 'header_not_declared', 'test.bank'],
    [{ op: 'captured', name: 'authorization', hosts: 'bank.example' }, 'header_not_declared', 'test.plain'],
    [{ op: 'output', kind: 'receipts', items: [] }, 'output_not_declared', 'test.bank'],
    [{ op: 'output', kind: 'accounts', items: 'x' }, 'output_not_declared', 'test.bank'],
    [{ op: 'nonsense' }, 'op_unknown', 'test.bank'],
    [{ op: 'toString' }, 'op_unknown', 'test.bank'],
  ];
  for (const [message, code, id] of cases) {
    const world = fakes();
    const { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id } });
    await say({ id: 1, ...message });
    await say({ id: 2, ...message });
    assert.equal(replies()[0].ok, false, code);
    assert.equal(replies()[0].error.code, code);
    await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
    const got = await report;
    assert.equal(got.result.outcome, 'failed', code);
    assert.equal(got.result.reason, code);
    assert.deepEqual(got.result.refusals.map((r) => r.code), [code], code);
  }
});

test("a run's files have a size limit", async () => {
  const world = fakes();
  const { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' } });
  const big = Buffer.alloc(runs.FILES_BYTES + 1).toString('base64');
  await say({ id: 1, op: 'file', file: { id: 'file-1', name: 'big', media_type: 'x', bytes: big } });
  assert.equal(replies()[0].error.code, 'files_too_large');
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  assert.equal((await report).result.reason, 'files_too_large');
});

test('a failure of the agent is answered, not a refusal; one the tab gives no answer for too', async () => {
  const world = fakes({ sendAgent: async (tabId, m) => (m.ilcontoAgent === 'fetch' ? undefined : { ok: true, value: null }) });
  const { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
  await say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/', headers: {}, body: null } });
  assert.deepEqual(replies()[0].error, { code: 'page', message: "the tab didn't answer" });
  await say({ id: 0, op: 'done', result: { outcome: 'failed', reason: 'x', refusals: [] } });
  assert.equal((await report).result.reason, 'x');
});

test('a recipe runs as an adapter of its domain, with its recipe and the run\'s clock', async () => {
  const world = fakes();
  const recipe = JSON.stringify({ domains: ['bank.example'], kinds: {}, accounts: {} });
  const entry = { domain: 'bank.example', bank: { name: 'Example Bank', version: '1.0.0', licence: 'CC0-1.0' }, recipe, maintainer: { name: 'x' } };
  const { realm, say, report } = await started(world, { adapter: { kind: 'recipe', entry }, clock: { now: 5 } });
  const start = JSON.parse(realm.posted[0]);
  assert.equal(start.file, runs.RECIPE_FILE);
  assert.equal(start.recipe, recipe);
  assert.deepEqual(start.clock, { now: 5 });
  assert.equal(start.manifest.id, 'recipe.bank.example');
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  assert.equal((await report).adapter.kind, 'recipe');
  // No page code, no capture: no reload at either end.
  assert.ok(!world.calls.some((c) => c[0] === 'reload'));
});

test('what a run names must be an adapter: refused before anything goes on the tab', async () => {
  const world = fakes({ userScripts: async () => 'off' });
  const bad = { domain: 'bank.example', bank: { name: 'B', version: '1', licence: 'x' }, recipe: JSON.stringify({ domains: ['bank.example'], bearer: {}, kinds: {} }), maintainer: { name: 'x' } };
  for (const [adapter, code] of [
    [{ kind: 'bundled', id: 'nope' }, 'adapter_unknown'],
    [{ kind: 'bundled', id: 'toString' }, 'adapter_unknown'],
    [{ kind: 'recipe', entry: bad }, 'recipe_invalid'],
    [{ kind: 'community', id: 'nope' }, 'adapter_unknown'],
    [{ kind: 'community', id: 'local.bank' }, 'user_scripts_off'],
    [{ kind: 'other' }, 'adapter_unknown'],
    [undefined, 'adapter_unknown'],
  ]) {
    await assert.rejects(world.runner.start({ tabId: 1, adapter }), (e) => e.code === code, code);
  }
  assert.deepEqual(world.calls, []);
});

test('a run on a tab that isn\'t on its hosts, or that the extension may not reach, ends before the guard', async () => {
  for (const [over, code] of [
    [{ tab: async () => ({ url: 'https://other.example/' }) }, 'tab_not_on_hosts'],
    [{ permitted: async () => false }, 'permission_missing'],
  ]) {
    const world = fakes(over);
    const got = await world.runner.start({ tabId: 1, adapter: { kind: 'bundled', id: 'test.plain' } });
    assert.equal(got.result.outcome, 'failed');
    assert.deepEqual(got.result.refusals.map((r) => r.code), [code]);
    assert.ok(!world.calls.some((c) => c[0] === 'guard'));
  }
  // Any other failure while it starts: the run ends with what failed, its guard gone.
  const world = fakes({ injectAgent: async () => { throw new Error('no access to this tab'); } });
  const got = await world.runner.start({ tabId: 1, adapter: { kind: 'bundled', id: 'test.plain' } });
  assert.deepEqual([got.result.outcome, got.result.reason], ['failed', 'no access to this tab']);
  assert.deepEqual(world.calls.at(-1), ['unguard']);
});

test('one run at a time; a closed tab, a closed realm and the time limit each end it', async () => {
  const world = fakes();
  const first = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
  await assert.rejects(world.runner.start({ tabId: 2, adapter: { kind: 'bundled', id: 'test.plain' } }), (e) => e.code === 'busy');
  world.runner.tabClosed(1234);
  assert.equal(first.run.ended, false);
  world.runner.tabClosed(9);
  assert.equal((await first.report).result.reason, 'the tab closed');
  world.runner.tabClosed(9);

  const second = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
  second.realm.onDisconnect.fire();
  assert.equal((await second.report).result.reason, "the adapter's realm closed");

  const third = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
  world.timers.at(-1)();
  assert.equal((await third.report).result.reason, 'timeout');
});

test('a world connects only for its own run, once', async () => {
  const world = fakes();
  const stray = port('ilconto-realm');
  world.runner.connect(stray, { url: 'chrome-extension://x/runner/realm.html?run=none' });
  assert.equal(stray.disconnected, true);
  const { run } = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
  for (const [name, from] of [
    ['ilconto-realm', { url: `chrome-extension://x/runner/realm.html?run=${run.id}` }],
    ['ilconto-realm', { url: 'chrome-extension://x/runner/realm.html?run=other' }],
    [`ilconto-user-world:${run.id}`, { tabId: 9, frameId: 0 }],
  ]) {
    const late = port(name);
    world.runner.connect(late, from);
    assert.equal(late.disconnected, true);
  }
});

test('a teardown step that fails leaves the others to run', async () => {
  const world = fakes({ openRealm: async () => ({ close: async () => { throw new Error('gone already'); } }) });
  const { say, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  await report;
  assert.deepEqual(world.calls.at(-1), ['unguard']);
});

test('a local adapter: its code in the user-script world, its ctx in the realm, every call through the background', async () => {
  const world = fakes();
  const { run, realm, say, report } = await started(world, { adapter: { kind: 'community', id: 'local.bank' } });
  assert.deepEqual(JSON.parse(realm.posted[0]), { op: 'start', manifest: run.manifest, options: {}, relay: true });
  assert.ok(world.calls.some((c) => c[0] === 'world-before') && world.calls.some((c) => c[0] === 'world-open'));
  // Firefox's user script loaded the page again: no second load for it.
  assert.equal(world.calls.filter((c) => c[0] === 'reload').length, 0);
  // Only the run's tab, top frame, under the run's name.
  for (const from of [{ tabId: 8, frameId: 0 }, { tabId: 9, frameId: 1 }]) {
    const wrong = port(`ilconto-user-world:${run.id}`);
    world.runner.connect(wrong, from);
    assert.equal(wrong.disconnected, true);
  }
  const user = port(`ilconto-user-world:${run.id}`);
  world.runner.connect(user, { tabId: 9, frameId: 0 });
  assert.deepEqual(user.posted, []);
  await say({ id: 0, op: 'ready' });
  assert.deepEqual(JSON.parse(user.posted[0]), { op: 'start', manifest: run.manifest, source: 'defineAdapter(() => {})' });
  user.onMessage.fire(JSON.stringify({ op: 'call', id: 1, method: 'log', args: ['x'] }));
  user.onMessage.fire(JSON.stringify({ op: 'nonsense' }));
  user.onMessage.fire('not json');
  assert.deepEqual(realm.posted.slice(1).map((t) => JSON.parse(t)), [{ op: 'call', id: 1, method: 'log', args: ['x'] }]);
  await say({ op: 'called', id: 1, ok: true, value: null });
  assert.deepEqual(JSON.parse(user.posted[1]), { op: 'called', id: 1, ok: true, value: null });
  // Its page code goes through the agent's page bridge where the browser can't run it as a user script.
  await say({ id: 2, op: 'page', source: '(() => 1)', args: [] });
  assert.ok(world.calls.some((c) => c[0] === 'agent' && c[1] === 'page'));
  user.onDisconnect.fire();
  assert.deepEqual(JSON.parse(realm.posted.at(-1)), { op: 'end', error: "the adapter's user script stopped" });
  await say({ id: 0, op: 'done', result: { outcome: 'failed', reason: 'the adapter stopped', refusals: [] } });
  const got = await report;
  assert.equal(got.adapter.kind, 'community');
  // Its page reloads before the guard goes: the user script and anything it left end with it.
  assert.deepEqual(world.calls.slice(-5).map((c) => (c[0] === 'agent' ? `agent:${c[1]}` : c[0])), ['unrealm', 'unworld', 'reload', 'agent:end', 'unguard']);
  user.onDisconnect.fire();
});

test("Chrome runs a local adapter's page code as a user script in the page's world", async () => {
  const pageRuns = [];
  const world = fakes({
    runInPage: async (tabId, source, args) => { pageRuns.push([tabId, source, args]); return 42; },
    userWorld: { before: async () => ({ reloaded: false, close: async () => {} }), open: async (run, w) => w },
  });
  const { run, say, report, replies } = await started(world, { adapter: { kind: 'community', id: 'local.bank' } });
  // No bridge for its page code: hello has none.
  assert.equal(world.calls.find((c) => c[0] === 'agent' && c[1] === 'hello')[2].page, null);
  await say({ id: 1, op: 'page', source: '(() => 42)', args: [1] });
  assert.deepEqual(pageRuns, [[9, '(() => 42)', [1]]]);
  assert.equal(replies()[0].value, 42);
  // The world connects after the realm said ready: its start goes then.
  await say({ id: 0, op: 'ready' });
  const user = port(`ilconto-user-world:${run.id}`);
  world.runner.connect(user, { tabId: 9, frameId: 0 });
  assert.equal(JSON.parse(user.posted[0]).op, 'start');
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  await report;
});
