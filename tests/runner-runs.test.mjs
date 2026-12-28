// Adapter runs as the background drives them (runner/runs.js), on fakes of
// the browser and of the realm.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getDomain } from 'tldts';

import { load, port, tick } from './helpers/runner.mjs';

const runs = load('runner/runs.js');
const captureModule = load('runner/capture.js');
const guardModule = load('runner/guard.js');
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
    read_cookie: { names: ['csrftoken'] },
    download: true,
    download_bytes: { media_types: ['application/pdf'], max_bytes: 1024 },
    page_script: true,
    capture_header: { headers: ['authorization'], hosts: ['bank.example'] },
  },
  writes: [{ method: 'POST', url: 'https://bank.example/graphql', graphql: true }],
};
const { capabilities: _c, writes: _w, ...rest } = MANIFEST;
const PLAIN = { ...rest, id: 'test.plain' };
/** PLAIN with a known blocked host and its note (ADR-1011). */
const KNOWN = { ...PLAIN, id: 'test.known', known_blocked: [{ host: 'pixel.test', note: 'A synthetic pixel, not needed, blocked' }] };

/** PLAIN with receipts and what Il Conto already has of them (`known`, Il Conto's ADR-1283). */
const STORE = { ...PLAIN, id: 'test.store', institutions: [{ name: 'Example Store', domain: 'store.example' }, { name: 'Example Outlet', domain: 'outlet.example' }], outputs: ['receipts'], known: ['receipts', 'item_details'] };

const b64 = (text) => Buffer.from(text).toString('base64');

/** The owned tab a run gets (the person's is 9). */
const OWN = 50;

/** The guard's split of the page's timing (runner/guard.js) where its own files' domain is `domain` (ADR-1002 decision 29). */
const split = (domain) => (timing) => {
  const page = Array.isArray(timing) ? timing : [];
  const own = (e) => e.host === domain || e.host.endsWith(`.${domain}`);
  return {
    blocked: page.flatMap((e) => (!own(e) ? [e] : e.count > (e.files || 0) ? [{ ...e, count: e.count - (e.files || 0) }] : [])),
    files: page.filter((e) => own(e) && e.files > 0).map((e) => ({ host: e.host, at: e.at, last: e.last, count: e.files })),
  };
};

function fakes(over = {}) {
  const calls = [];
  const log = (name) => (...args) => {
    calls.push([name, ...args]);
  };
  const timers = [];
  const blocked = [];
  const paused = new Map();
  const env = {
    runtime,
    recipes: runtime.recipes,
    blocked,
    guard: {
      FIRST_ID: 1_000_000,
      RUN_IDS: 1000,
      thirdPartyProblems: guardModule.thirdPartyProblems,
      problemsText: guardModule.problemsText,
      install: async (e, m, open) => {
        calls.push(['guard', open, e.first]);
        return {
          addTab: async (tabId) => calls.push(['guard-tab', tabId]),
          // As the guard's: each without its tab, time and URL, `own` where `isOwn` says.
          blocked: (isOwn = () => false) => blocked.map(({ tabId: _tab, ms: _ms, url, ...b }) => (isOwn(b.method, url) ? { ...b, own: true } : b)),
          blockedFor: (tabId, since, method, url) => blocked.some((b) => b.tabId === tabId && b.ms >= since && b.method === method && b.url === url),
          blockedHost: (tabId, since, method, url) => blocked.find((b) => b.tabId === tabId && b.ms >= since && b.method === method && b.url === url)?.host ?? null,
          // As the guard's (ADR-1002 decision 29): the files under bank.example came, the rest of the page's timing is blocked.
          ownDomains: ['bank.example'],
          split: split('bank.example'),
          remove: async () => calls.push(['unguard']),
        };
      },
    },
    capture: { summaryLine: captureModule.summaryLine, start: (e, c, tabId, origin) => { calls.push(['capture', tabId, origin]); return { captured: async (name, hosts, path) => `Bearer for ${name} on ${hosts.join()}${path === undefined ? '' : ` under ${path}`}`, summary: () => null, stop: log('uncapture') }; } },
    guardEnv: {},
    captureEnv: {},
    bundled: async () => ({
      'test.bank': { manifest: MANIFEST, file: 'runner/adapters/test.bank.js', page: 'runner/adapters/test.bank.page.js' },
      'test.plain': { manifest: PLAIN, file: 'runner/adapters/test.plain.js', page: null },
      'test.known': { manifest: KNOWN, file: 'runner/adapters/test.known.js', page: null },
      'test.store': { manifest: STORE, file: 'runner/adapters/test.store.js', page: null },
      'test.download': { manifest: { ...PLAIN, id: 'test.download', capabilities: { download: true } }, file: 'runner/adapters/test.download.js', page: null },
      // Runs in the person's own tab (its folder's extension.json), as BMO's does.
      'test.own': { manifest: { ...MANIFEST, id: 'test.own' }, file: 'runner/adapters/test.own.js', page: 'runner/adapters/test.own.page.js', run_in: 'own_tab' },
      'test.paths': {
        manifest: { ...PLAIN, id: 'test.paths', capabilities: { capture_header: { headers: ['authorization'], hosts: ['bank.example'], paths: ['/graphql', '/api/'] } } },
        file: 'runner/adapters/test.paths.js',
        page: null,
      },
    }),
    community: { get: async (id) => (id === 'local.bank' ? { manifest: { ...PLAIN, id: 'local.bank', capabilities: { page_script: true } }, source: 'defineAdapter(() => {})', review: 'local' } : undefined) },
    catalogue: {
      recipe: async (id) => (id === 'recipe.bank.example'
        ? { entry: { domain: 'bank.example', bank: { name: 'Example Bank', version: '2.0.0', licence: 'CC0-1.0' }, recipe: JSON.stringify({ domains: ['bank.example'], kinds: {}, accounts: {} }), maintainer: { name: 'x' } } }
        : undefined),
    },
    userScripts: async () => 'on',
    pause: { ready: Promise.resolve(), paused: (host) => paused.get(host) || null, set: paused },
    tab: async () => ({ url: 'https://bank.example/accounts' }),
    tabIds: async () => [1, 9],
    ownTab: async (where, onCreated) => {
      calls.push(['own', where]);
      await onCreated(OWN);
      return OWN;
    },
    closeTab: async (tabId) => calls.push(['close', tabId]),
    runBanner: async (tabId, name) => calls.push(['banner', tabId, name]),
    quiet: async () => {
      calls.push(['quiet']);
      return async () => calls.push(['unquiet']);
    },
    permitted: async () => true,
    injectAgent: async (tabId) => calls.push(['inject', tabId]),
    sendAgent: async (tabId, m) => {
      calls.push(['agent', m.ilcontoAgent, m, tabId]);
      if (m.ilcontoAgent === 'fetch') return { ok: true, value: { status: 200, url: m.request.url, headers: {}, body: b64('ok') } };
      if (m.ilcontoAgent === 'storage') return { ok: true, value: 'stored' };
      if (m.ilcontoAgent === 'cookie') return { ok: true, value: m.name === 'csrftoken' ? 'csrf-SYNTHETIC-c' : null };
      if (m.ilcontoAgent === 'download') return { ok: true, value: { name: 's.pdf', media_type: 'application/pdf', bytes: b64('%PDF') } };
      if (m.ilcontoAgent === 'page') return { ok: false, error: { code: 'page', message: 'the page said no' } };
      if (m.ilcontoAgent === 'blocked') return { ok: true, value: [] };
      return { ok: true, value: null };
    },
    reloadTab: async (tabId) => calls.push(['reload', tabId]),
    openRealm: async (id) => { calls.push(['realm', id]); return { close: async () => calls.push(['unrealm']) }; },
    userWorld: {
      before: async () => { calls.push(['world-before']); return { reloaded: true, close: async () => calls.push(['unworld']), connected: async () => calls.push(['world-connected']) }; },
      open: async (run, world) => { calls.push(['world-open']); return world; },
    },
    nonce: () => 'nonce',
    ms: () => 1000,
    slept: [],
    sleep: async (ms) => {
      env.slept.push(ms);
      if (env.onSleep) env.onSleep();
    },
    sha256: async () => 'f'.repeat(64),
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    onNotice: (notice, about) => calls.push(['notice', notice, about]),
    ...over,
  };
  return { env, calls, timers, runner: runs.createRunner(env) };
}

/** A call's name, with the agent's operation. */
const named = (c) => (c[0] === 'agent' ? `agent:${c[1]}` : c[0]);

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
  // The guard before the run's tab (the tabs open now kept out), then the
  // tab, a copy of the person's, guarded as it opens.
  assert.deepEqual(world.calls.slice(0, 8).map(named), ['guard', 'quiet', 'own', 'guard-tab', 'capture', 'reload', 'inject', 'agent:hello']);
  assert.deepEqual(world.calls[0].slice(1), [[1, 9], 1_000_000 + 1000]);
  assert.deepEqual(world.calls[2][1], { from: 9 });
  assert.deepEqual([world.calls[3][1], world.calls[4][1], world.calls[5][1], world.calls[6][1], world.calls[7][3]], [OWN, OWN, OWN, OWN, OWN]);
  // The capture is on the run's own tab (the copy, never the person's 9), which loads again under it; its workers by the page's origin.
  assert.deepEqual(world.calls[4].slice(1), [OWN, 'https://bank.example']);
  assert.deepEqual(world.calls[7][2].page, ['runner/adapters/test.bank.page.js']);

  await say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/a', headers: {}, body: null } });
  await say({ id: 2, op: 'storage', key: 'eb_session' });
  await say({ id: 3, op: 'captured', name: 'authorization', hosts: ['bank.example'] });
  await say({ id: 4, op: 'download', request: { method: 'GET', url: 'https://bank.example/s.pdf', headers: {}, body: null } });
  await say({ id: 5, op: 'output', kind: 'accounts', items: [{ a: 1 }] });
  await say({ id: 6, op: 'output', kind: 'accounts', items: [{ a: 2 }] });
  await say({ id: 7, op: 'file', file: { id: 'file-1', name: 's.pdf', media_type: 'application/pdf', bytes: b64('%PDF'), from: 'download' } });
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
  // Given back in the reverse order: the guard last, once the tab is closed.
  assert.deepEqual(world.calls.slice(-7).map(named), ['agent:blocked', 'unrealm', 'agent:end', 'uncapture', 'close', 'unquiet', 'unguard']);
  assert.deepEqual(world.calls.at(-3), ['close', OWN]);
  assert.equal(got.notice, null);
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
    [{ op: 'cookie', name: 'session' }, 'cookie_not_declared', 'test.bank'],
    [{ op: 'cookie', name: 'csrftoken' }, 'cookie_not_declared', 'test.plain'],
    [{ op: 'captured', name: 'cookie', hosts: ['bank.example'] }, 'header_not_declared', 'test.bank'],
    [{ op: 'captured', name: 'authorization', hosts: ['evil.example'] }, 'header_not_declared', 'test.bank'],
    [{ op: 'captured', name: 'authorization', hosts: 'bank.example' }, 'header_not_declared', 'test.plain'],
    [{ op: 'output', kind: 'receipts', items: [] }, 'output_not_declared', 'test.bank'],
    [{ op: 'output', kind: 'accounts', items: 'x' }, 'output_not_declared', 'test.bank'],
    [{ op: 'known', kinds: ['receipts'] }, 'known_not_declared', 'test.plain'],
    [{ op: 'known', kinds: ['receipts', 'everything'] }, 'known_not_declared', 'test.store'],
    [{ op: 'known', kinds: [] }, 'known_not_declared', 'test.store'],
    [{ op: 'known', kinds: 'receipts' }, 'known_not_declared', 'test.store'],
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

test("what an adapter keeps for its source (ctx.extension, ADR-1002 decision 41): given in the start's options, the last kept in the report", async () => {
  const world = fakes();
  const kept = { through: '2026-11-19', subcent: { 'a EUR': 2 } };
  const { realm, say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' }, since: '2026-01-01', kept });
  assert.deepEqual(JSON.parse(realm.posted[0]).options, { since: '2026-01-01', kept });
  await say({ id: 1, op: 'keep', value: { through: '2026-11-20', subcent: {} } });
  await say({ id: 2, op: 'keep', value: { through: '2026-11-21', subcent: { 'a EUR': 3 } } });
  assert.deepEqual(replies().map((r) => [r.id, r.ok, r.value]), [[1, true, null], [2, true, null]]);
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  const got = await report;
  assert.deepEqual(got.kept, { through: '2026-11-21', subcent: { 'a EUR': 3 } });
  // None kept: none in the report; too much, or nothing JSON keeps, refused and the run failed.
  const none = fakes();
  const quiet = await started(none, { adapter: { kind: 'bundled', id: 'test.bank' } });
  assert.deepEqual(JSON.parse(quiet.realm.posted[0]).options, {});
  await quiet.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  assert.equal('kept' in (await quiet.report), false);
  for (const value of ['x'.repeat(runs.KEPT_CHARS), undefined]) {
    const big = fakes();
    const run = await started(big, { adapter: { kind: 'bundled', id: 'test.bank' } });
    await run.say({ id: 1, op: 'keep', ...(value === undefined ? {} : { value }) });
    assert.deepEqual([run.replies()[0].ok, run.replies()[0].error.code], [false, 'output_invalid']);
    await run.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
    const ended = await run.report;
    assert.equal(ended.result.outcome, 'failed');
    assert.equal('kept' in ended, false);
  }
});

test("what an adapter caches of its site's answers (ctx.extension.cache, 2026-12-27): given in the start's options, the last cached in the report, beside what it keeps", async () => {
  const world = fakes();
  const cached = { found: 'a:1' };
  const { realm, say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' }, kept: { owed: null }, cached });
  assert.deepEqual(JSON.parse(realm.posted[0]).options, { kept: { owed: null }, cached });
  await say({ id: 1, op: 'cache', value: { found: 'a:1 b:2' } });
  await say({ id: 2, op: 'keep', value: { owed: null } });
  assert.deepEqual(replies().map((r) => [r.id, r.ok, r.value]), [[1, true, null], [2, true, null]]);
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  const got = await report;
  assert.deepEqual([got.cached, got.kept], [{ found: 'a:1 b:2' }, { owed: null }]);
  // Too much, or nothing JSON keeps: refused and the run failed, nothing cached.
  for (const value of ['x'.repeat(runs.KEPT_CHARS), undefined]) {
    const run = await started(fakes(), { adapter: { kind: 'bundled', id: 'test.bank' } });
    await run.say({ id: 1, op: 'cache', ...(value === undefined ? {} : { value }) });
    assert.deepEqual([run.replies()[0].ok, run.replies()[0].error.code], [false, 'output_invalid']);
    await run.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
    const ended = await run.report;
    assert.equal(ended.result.outcome, 'failed');
    assert.equal('cached' in ended, false);
  }
});

test("what the run's Il Conto takes that its adapter reads more for (ctx.extension.takes, 2026-12-27): given in the start's options, names only", async () => {
  const run = await started(fakes(), { adapter: { kind: 'bundled', id: 'test.bank' }, takes: ['receipts.store_document', 7, null] });
  assert.deepEqual(JSON.parse(run.realm.posted[0]).options, { takes: ['receipts.store_document'] });
  await run.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  assert.equal((await run.report).result.outcome, 'complete');
});

test("a sign-in tab's copy (ADR-1351) opens behind it: the person kept on their tab", async () => {
  const world = fakes();
  const { say, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' }, behind: true });
  assert.deepEqual(world.calls.find((c) => c[0] === 'own')[1], { from: 9, behind: true });
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  assert.equal((await report).result.outcome, 'complete');
});

test("a declared cookie is read in the run's own tab, by its name (Il Conto's ADR-1246)", async () => {
  const world = fakes();
  const { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' } });
  await say({ id: 1, op: 'cookie', name: 'csrftoken' });
  assert.deepEqual([replies()[0].ok, replies()[0].value], [true, 'csrf-SYNTHETIC-c']);
  const asked = world.calls.filter((c) => c[0] === 'agent' && c[1] === 'cookie');
  assert.deepEqual(asked.map((c) => [c[2].name, c[3]]), [['csrftoken', OWN]]);
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  assert.equal((await report).result.outcome, 'complete');
});

test("what Il Conto already has (ctx.known, Il Conto's ADR-1283): asked once, before the guard, for a run to Il Conto alone; only the kinds asked, ids and flags only", async () => {
  const answer = {
    stores: ['store.example'],
    receipts: [
      { store: 'store.example', id: 'R-1', complete: true, imported_at: '2026-12-01T00:00:00Z', total: '12.00' },
      { store: 'store.example', id: 'R-2', complete: 'yes', imported_at: '2026-12-02T00:00:00Z' },
      { store: 'store.example', id: 3, complete: true, imported_at: '2026-12-02T00:00:00Z' },
      null,
    ],
    item_details: [{ store: 'store.example', code: 'A1', department: true, seller: false, picture: 1, since: '2026-12-01T00:00:00Z', name: 'Synthetic' }, { code: 'A2' }],
  };
  const asked = [];
  const world = fakes({ known: async (manifest, kinds) => {
    asked.push([manifest.id, kinds]);
    world.calls.push(['known']);
    return answer;
  } });
  const { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.store' }, known: true });
  // Asked once, for every kind declared, before the guard holds the extension's own requests.
  assert.deepEqual(asked, [['test.store', ['receipts', 'item_details']]]);
  assert.deepEqual(world.calls.slice(0, 2).map(named), ['known', 'guard']);
  await say({ id: 1, op: 'known', kinds: ['receipts', 'item_details'] });
  await say({ id: 2, op: 'known', kinds: ['item_details'] });
  assert.deepEqual(replies()[0].value, {
    receipts: [
      { store: 'store.example', id: 'R-1', complete: true, imported_at: '2026-12-01T00:00:00Z' },
      { store: 'store.example', id: 'R-2', complete: false, imported_at: '2026-12-02T00:00:00Z' },
    ],
    item_details: [{ store: 'store.example', code: 'A1', department: true, seller: false, picture: false, since: '2026-12-01T00:00:00Z' }],
  });
  assert.deepEqual(Object.keys(replies()[1].value), ['item_details']);
  assert.equal(asked.length, 1, 'asked once a run');
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  assert.equal((await report).result.outcome, 'complete');

  // A run not to Il Conto alone, an adapter declaring nothing, a runner without a connection: never asked, nothing known.
  for (const [request, over] of [[{ adapter: { kind: 'bundled', id: 'test.store' } }, {}], [{ adapter: { kind: 'bundled', id: 'test.plain' }, known: true }, {}], [{ adapter: { kind: 'bundled', id: 'test.store' }, known: true }, { known: undefined }]]) {
    const was = asked.length;
    const other = fakes({ known: async (manifest, kinds) => asked.push([manifest.id, kinds]), ...over });
    const run = await started(other, request);
    if (request.adapter.id === 'test.store') {
      await run.say({ id: 1, op: 'known', kinds: ['receipts'] });
      assert.deepEqual(run.replies()[0].value, { receipts: [] });
    }
    assert.equal(asked.length, was);
    await run.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
    assert.equal((await run.report).result.outcome, 'complete');
  }
  // Il Conto not answering, or answering something else: nothing known, the run goes on.
  for (const known of [async () => { throw new Error('unreachable'); }, async () => 'nonsense']) {
    const failing = fakes({ known });
    const run = await started(failing, { adapter: { kind: 'bundled', id: 'test.store' }, known: true });
    await run.say({ id: 1, op: 'known', kinds: ['receipts', 'item_details'] });
    assert.deepEqual(run.replies()[0].value, { receipts: [], item_details: [] });
    await run.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
    assert.equal((await run.report).result.outcome, 'complete');
  }
  // At most each kind's limit.
  const many = runs.knownAnswer({ receipts: Array.from({ length: runs.KNOWN_LIMITS.receipts + 1 }, (_, i) => ({ store: 's.example', id: `R${i}`, imported_at: 't' })) }, ['receipts']);
  assert.equal(many.receipts.length, runs.KNOWN_LIMITS.receipts);
  assert.deepEqual(runs.declaredKnown({ known: ['receipts', 'receipts', 'other'] }), ['receipts']);
  assert.deepEqual(runs.declaredKnown({}), []);
});

test("a run's files have a size limit", async () => {
  const world = fakes();
  const { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' } });
  const big = Buffer.alloc(runs.FILES_BYTES + 1).toString('base64');
  // A download's (the fake's digest is every file's).
  await say({ id: 1, op: 'download', request: { method: 'GET', url: 'https://bank.example/s.pdf', headers: {}, body: null } });
  await say({ id: 2, op: 'file', file: { id: 'file-1', name: 'big', media_type: 'x', bytes: big, from: 'download' } });
  assert.equal(replies()[1].error.code, 'files_too_large');
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  assert.equal((await report).result.reason, 'files_too_large');
});

test('a file is a download only when its bytes are a download of the run; any other is held to download_bytes (ADR-1009)', async () => {
  const digest = async (bytes) => Buffer.from(bytes).toString('hex');
  const cases = [
    // [adapter, file, code or null]
    ['test.bank', { media_type: 'application/pdf', bytes: b64('%PDF'), from: 'download' }, null],
    ['test.bank', { media_type: 'application/PDF', bytes: b64('%PDF-2'), from: 'download' }, null],
    ['test.bank', { media_type: 'application/pdf', bytes: b64('%PDF-3'), from: 'bytes' }, null],
    ['test.bank', { media_type: 'text/html', bytes: b64('<p>'), from: 'bytes' }, 'output_invalid'],
    ['test.bank', { media_type: 'application/pdf', bytes: Buffer.alloc(1025).toString('base64'), from: 'bytes' }, 'output_invalid'],
    ['test.download', { media_type: 'application/pdf', bytes: b64('%PDF-3'), from: 'bytes' }, 'capability_missing'],
    ['test.download', { media_type: 'application/pdf', bytes: b64('%PDF-3'), from: 'download' }, 'capability_missing'],
    ['test.download', { media_type: 'application/pdf', bytes: b64('%PDF'), from: 'download' }, null],
  ];
  for (const [id, file, code] of cases) {
    const world = fakes({ sha256: digest });
    const { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id } });
    await say({ id: 1, op: 'download', request: { method: 'GET', url: 'https://bank.example/s.pdf', headers: {}, body: null } });
    await say({ id: 2, op: 'file', file: { id: 'file-1', name: 's.pdf', ...file } });
    assert.equal(replies()[1].ok, code === null, `${id} ${JSON.stringify(file).slice(0, 80)}`);
    if (code !== null) assert.equal(replies()[1].error.code, code);
    await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
    const got = await report;
    assert.equal(got.result.outcome, code === null ? 'complete' : 'failed');
  }
});

test("a PDF the run saved reads as text (ctx.pdf.read): the pdf capability, the run's own files, the reader's failure the adapter's", async () => {
  // Il Conto's pinned runtime doesn't take the pdf capability yet: its manifests are given as they are here.
  const passing = Object.create(runtime, { readManifest: { value: (m) => m } });
  const PDF = { ...PLAIN, id: 'test.pdf', capabilities: { download: true, pdf: true } };
  const read = [];
  const readPdf = async (bytes, layout) => {
    read.push([Buffer.from(bytes).toString(), layout]);
    if (Buffer.from(bytes).toString() === 'scanned') throw Object.assign(new Error('the PDF has no text'), { name: 'PdfRefused', code: 'pdf_scanned' });
    return { pages: [{ page: 1, lines: ['Total 1.00'] }] };
  };
  const world = fakes({
    runtime: passing,
    readPdf,
    bundled: async () => ({
      'test.pdf': { manifest: PDF, file: 'runner/adapters/test.pdf.js', page: null },
      'test.download': { manifest: { ...PLAIN, id: 'test.download', capabilities: { download: true } }, file: 'runner/adapters/test.download.js', page: null },
    }),
  });
  const { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.pdf' } });
  // A download first (the fake's digest is every file's, so each file below is a download's).
  await say({ id: 9, op: 'download', request: { method: 'GET', url: 'https://bank.example/s.pdf', headers: {}, body: null } });
  await say({ id: 1, op: 'file', file: { id: 'file-1', name: 's.pdf', media_type: 'application/pdf', bytes: b64('%PDF'), from: 'download' } });
  await say({ id: 2, op: 'file', file: { id: 'file-2', name: 'scan.pdf', media_type: 'application/pdf', bytes: b64('scanned'), from: 'download' } });
  await say({ id: 3, op: 'pdf', file: 'file-1', layout: 'lines' });
  await say({ id: 4, op: 'pdf', file: 'file-1', layout: 'cells' });
  await say({ id: 5, op: 'pdf', file: 'file-2', layout: 'lines' });
  assert.deepEqual(read, [['%PDF', 'lines'], ['%PDF', 'cells'], ['scanned', 'lines']]);
  assert.deepEqual(replies().slice(3, 5).map((r) => r.value), [{ pages: [{ page: 1, lines: ['Total 1.00'] }] }, { pages: [{ page: 1, lines: ['Total 1.00'] }] }]);
  // A PDF that doesn't read is answered with the reader's code, and the run goes on.
  assert.deepEqual(replies()[5], { id: 5, ok: false, error: { code: 'pdf_scanned', message: 'the PDF has no text' } });
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  assert.equal((await report).result.outcome, 'complete');

  // Misuse fails the run: no capability, a layout of neither, a file of no run's (or another run's).
  const cases = [
    ['test.download', { file: 'file-1', layout: 'lines' }, 'capability_missing'],
    ['test.pdf', { file: 'file-1', layout: 'words' }, 'pdf_layout_unknown'],
    ['test.pdf', { file: 'file-9', layout: 'lines' }, 'file_unknown'],
    ['test.pdf', { file: { id: 'file-1' }, layout: 'lines' }, 'file_unknown'],
  ];
  for (const [id, message, code] of cases) {
    const other = fakes({ runtime: passing, readPdf, bundled: world.env.bundled });
    const run = await started(other, { adapter: { kind: 'bundled', id } });
    await run.say({ id: 9, op: 'download', request: { method: 'GET', url: 'https://bank.example/s.pdf', headers: {}, body: null } });
    await run.say({ id: 1, op: 'file', file: { id: 'file-1', name: 's.pdf', media_type: 'application/pdf', bytes: b64('%PDF'), from: 'download' } });
    await run.say({ id: 2, op: 'pdf', ...message });
    assert.equal(run.replies()[2].error.code, code, code);
    await run.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
    assert.equal((await run.report).result.reason, code);
  }
});

test('captured headers are named by path where the manifest keeps them per path, and by none where it doesn\'t', async () => {
  const cases = [
    ['test.paths', { name: 'authorization', hosts: ['bank.example'], path: '/graphql' }, null],
    ['test.paths', { name: 'authorization', hosts: ['bank.example'] }, 'header_not_declared'],
    ['test.paths', { name: 'authorization', hosts: ['bank.example'], path: '/other/' }, 'header_not_declared'],
    ['test.bank', { name: 'authorization', hosts: ['bank.example'], path: '/graphql' }, 'header_not_declared'],
  ];
  for (const [id, asked, code] of cases) {
    const world = fakes();
    const { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id } });
    await say({ id: 1, op: 'captured', ...asked });
    assert.equal(replies()[0].ok, code === null, `${id} ${JSON.stringify(asked)}`);
    if (code === null) assert.equal(replies()[0].value, 'Bearer for authorization on bank.example under /graphql');
    else assert.equal(replies()[0].error.code, code);
    await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
    await report;
  }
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
  // No capture: no reload.
  assert.ok(!world.calls.some((c) => c[0] === 'reload'));
});

test('a recipe added from the catalogue runs by its id', async () => {
  const world = fakes();
  const { realm, say, report } = await started(world, { adapter: { kind: 'recipe', id: 'recipe.bank.example' } });
  const start = JSON.parse(realm.posted[0]);
  assert.equal(start.manifest.id, 'recipe.bank.example');
  assert.equal(start.manifest.version, '2.0.0');
  assert.equal(start.recipe, JSON.stringify({ domains: ['bank.example'], kinds: {}, accounts: {} }));
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  assert.deepEqual((await report).adapter, { kind: 'recipe', id: 'recipe.bank.example', version: '2.0.0' });
  await assert.rejects(world.runner.start({ tabId: 1, adapter: { kind: 'recipe', id: 'recipe.other.example' } }), (e) => e.code === 'adapter_unknown' && /add it from the catalogue/.test(e.message));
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
  // Third parties the guard can't hold as written (ADR-1002 decision 31): a public suffix, a wildcard over one; or no Public Suffix List.
  const registrable = (host) => getDomain(host, { allowPrivateDomains: true });
  const party = (domain, guardEnv = { registrable }, over = {}) => fakes({
    ...over,
    guardEnv,
    bundled: async () => ({ 'test.party': { manifest: { ...PLAIN, id: 'test.party', third_parties: [{ domain, purpose: 'Synthetic' }] }, file: 'runner/adapters/test.party.js', page: null } }),
  });
  for (const [domain, guardEnv] of [['*.co.uk', undefined], ['github.io', undefined], ['p11.techlab-cdn.com', {}]]) {
    const world = party(domain, guardEnv);
    const got = await world.runner.start({ tabId: 1, adapter: { kind: 'bundled', id: 'test.party' } });
    assert.deepEqual(got.result.refusals.map((r) => r.code), ['manifest_invalid'], domain);
    assert.match(got.result.refusals[0].message, /^Test Bank's third parties: third_parties\[0\]\.domain: /);
    assert.ok(!world.calls.some((c) => c[0] === 'guard'));
  }
  // One as written goes on to the next check (here the browser's permission).
  const fine = party('p11.techlab-cdn.com', { registrable }, { permitted: async () => false });
  const went = await fine.runner.start({ tabId: 1, adapter: { kind: 'bundled', id: 'test.party' } });
  assert.deepEqual(went.result.refusals.map((r) => r.code), ['permission_missing']);
  // A scheduled run names a page: an https one of the adapter's hosts.
  for (const url of ['http://bank.example/', 'not a url']) {
    const world = fakes();
    const got = await world.runner.start({ url, adapter: { kind: 'bundled', id: 'test.plain' }, trigger: 'scheduled' });
    assert.deepEqual(got.result.refusals.map((r) => r.code), ['url_invalid'], url);
  }
  // Browser settings another extension holds: the run doesn't start.
  const locked = fakes({ quiet: async () => { throw Object.assign(new Error('another extension holds it'), { code: 'privacy_locked' }); } });
  const refused = await locked.runner.start({ tabId: 1, adapter: { kind: 'bundled', id: 'test.plain' } });
  assert.deepEqual(refused.result.refusals.map((r) => r.code), ['privacy_locked']);
  assert.deepEqual(locked.calls.at(-1), ['unguard']);
  // Any other failure while it starts: the run ends with what failed, its guard gone.
  const world = fakes({ injectAgent: async () => { throw new Error('no access to this tab'); } });
  const got = await world.runner.start({ tabId: 1, adapter: { kind: 'bundled', id: 'test.plain' } });
  assert.deepEqual([got.result.outcome, got.result.reason], ['failed', 'no access to this tab']);
  assert.deepEqual(world.calls.at(-1), ['unguard']);
  // The browser aborting a step (its page loaded again or closed): said plainly, not in the error's words.
  for (const error of [Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }), Object.assign(new Error('x'), { code: 'aborted' })]) {
    const abortedWorld = fakes({ injectAgent: async () => { throw error; } });
    const ended = await abortedWorld.runner.start({ tabId: 1, adapter: { kind: 'bundled', id: 'test.plain' } });
    assert.deepEqual([ended.result.outcome, ended.result.reason], ['failed', runs.ABORTED]);
  }
  assert.equal(runs.aborted(null), false);
});

test('one run at a time; a closed tab, a closed realm and the time limit each end it', async () => {
  const world = fakes();
  const first = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
  await assert.rejects(world.runner.start({ tabId: 2, adapter: { kind: 'bundled', id: 'test.plain' } }), (e) => e.code === 'busy');
  world.runner.tabClosed(1234);
  world.runner.tabClosed(9);
  assert.equal(first.run.ended, false, "the person's tab isn't the run's");
  world.runner.tabClosed(OWN);
  assert.equal((await first.report).result.reason, 'the tab closed');
  world.runner.tabClosed(OWN);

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
    [`ilconto-user-world:${run.id}`, { tabId: OWN, frameId: 0 }],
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
  for (const from of [{ tabId: 9, frameId: 0 }, { tabId: OWN, frameId: 1 }]) {
    const wrong = port(`ilconto-user-world:${run.id}`);
    world.runner.connect(wrong, from);
    assert.equal(wrong.disconnected, true);
  }
  const user = port(`ilconto-user-world:${run.id}`);
  world.runner.connect(user, { tabId: OWN, frameId: 0 });
  assert.deepEqual(user.posted, []);
  // Firefox's registration goes as soon as the run's tab has it.
  assert.ok(world.calls.some((c) => c[0] === 'world-connected'));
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
  // Its review state goes with the report, for provenance.
  assert.deepEqual(got.adapter, { kind: 'community', id: 'local.bank', version: PLAIN.version, review: 'local' });
  // Its tab closes before the guard goes: the user script and anything it left end with it.
  assert.deepEqual(world.calls.slice(-7).map(named), ['agent:blocked', 'unrealm', 'agent:end', 'unworld', 'close', 'unquiet', 'unguard']);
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
  assert.deepEqual(pageRuns, [[OWN, '(() => 42)', [1]]]);
  assert.equal(replies()[0].value, 42);
  // The world connects after the realm said ready: its start goes then.
  await say({ id: 0, op: 'ready' });
  const user = port(`ilconto-user-world:${run.id}`);
  world.runner.connect(user, { tabId: OWN, frameId: 0 });
  assert.equal(JSON.parse(user.posted[0]).op, 'start');
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  await report;
});

/** A promise and its resolve, to hold a fake's answer. */
function held() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test('a run that ends while it starts gives back what it took, and what it was waiting for as soon as that comes', async () => {
  // The tab closes (here: the time limit) while each step is still waiting.
  for (const step of ['permitted', 'tabIds', 'install', 'quiet', 'ownTab', 'created', 'capture', 'world', 'inject', 'hello', 'realm']) {
    const gate = held();
    const over = {
      permitted: async () => (step === 'permitted' ? gate.promise.then(() => true) : true),
      tabIds: async () => (step === 'tabIds' ? gate.promise.then(() => [1]) : [1]),
    };
    const world = fakes(over);
    const { env, calls } = world;
    const { install } = env.guard;
    env.guard.install = async (...args) => {
      const got = await install(...args);
      if (step === 'install') await gate.promise;
      return got;
    };
    const { quiet } = env;
    env.quiet = async () => {
      const restore = await quiet();
      if (step === 'quiet') await gate.promise;
      return restore;
    };
    env.ownTab = async (where, onCreated) => {
      calls.push(['own', where]);
      if (step === 'ownTab') await gate.promise;
      await onCreated(OWN);
      if (step === 'created') await gate.promise;
      return OWN;
    };
    const { start } = env.capture;
    env.capture.start = (...args) => (step === 'capture' ? gate.promise.then(() => start(...args)) : start(...args));
    const { before } = env.userWorld;
    env.userWorld.before = (...args) => (step === 'world' ? gate.promise.then(() => before(...args)) : before(...args));
    const { injectAgent, sendAgent, openRealm } = env;
    env.injectAgent = async (tabId) => {
      if (step === 'inject') await gate.promise;
      return injectAgent(tabId);
    };
    env.sendAgent = async (tabId, m) => {
      if (step === 'hello' && m.ilcontoAgent === 'hello') await gate.promise;
      return sendAgent(tabId, m);
    };
    env.openRealm = async (id) => {
      if (step === 'realm') await gate.promise;
      return openRealm(id);
    };
    const adapter = step === 'world' ? { kind: 'community', id: 'local.bank' } : { kind: 'bundled', id: 'test.bank' };
    const report = world.runner.start({ tabId: 9, adapter });
    await tick(5);
    world.timers.at(-1)();
    const got = await report;
    assert.equal(got.result.reason, 'timeout', step);
    assert.equal(world.runner.current, null, step);
    gate.resolve();
    await tick(5);
    const count = (name) => calls.filter((c) => c[0] === name).length;
    // Whatever it took, it gave back once; nothing more started.
    assert.equal(count('guard'), count('unguard'), `${step}: the guard`);
    assert.equal(count('quiet'), count('unquiet'), `${step}: the settings`);
    assert.equal(count('guard-tab') > 0, count('close') > 0, `${step}: its tab`);
    assert.equal(count('capture'), count('uncapture'), `${step}: the capture`);
    assert.equal(count('world-before'), count('unworld'), `${step}: the world`);
    assert.equal(count('realm'), count('unrealm'), `${step}: the realm`);
    if (step === 'tabIds' || step === 'permitted') assert.equal(count('guard'), 0, step);
    if (step === 'ownTab') assert.equal(count('guard-tab'), 0, step);
  }
});

test('where the person paused the extension, a run by hand is refused, a scheduled one skipped', async () => {
  const world = fakes();
  world.env.pause.set.set('bank.example', { scope: 'site', id: 'bank.example', label: 'Example Bank' });
  await assert.rejects(world.runner.start({ tabId: 9, adapter: { kind: 'bundled', id: 'test.plain' } }),
    (e) => e.code === 'paused' && /you paused the extension on Example Bank/.test(e.message));
  for (const trigger of ['scheduled', 'update-all']) {
    const got = await world.runner.start({ url: 'https://bank.example/accounts', adapter: { kind: 'bundled', id: 'test.plain' }, trigger });
    assert.deepEqual(got, { adapter: { kind: 'bundled', id: 'test.plain', version: '1.0.0' }, skipped: { reason: 'paused', message: runs.SKIPPED, words: { word: 'run_skipped_paused', params: {} } }, result: null, outputs: {}, files: [], progress: [], logs: [], notice: null });
  }
  // Paused everywhere, or on one of the adapter's other hosts: the same.
  const everywhere = fakes();
  everywhere.env.pause.paused = () => ({ scope: 'everywhere' });
  await assert.rejects(everywhere.runner.start({ tabId: 9, adapter: { kind: 'bundled', id: 'test.plain' } }), /paused the extension everywhere/);
  const other = fakes({ tab: async () => ({ url: 'not a url' }) });
  other.env.pause.set.set('bank.example', { scope: 'site', label: 'B' });
  await assert.rejects(other.runner.start({ tabId: 9, adapter: { kind: 'bundled', id: 'test.plain' } }), (e) => e.code === 'paused');
  assert.deepEqual(world.calls, []);
});

test('a pause stops the run going on there at once; elsewhere it goes on', async () => {
  const world = fakes();
  world.runner.pauseChanged();
  const { run, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
  world.env.pause.set.set('store.example', { scope: 'site' });
  world.runner.pauseChanged();
  assert.equal(run.ended, false);
  world.env.pause.set.set('bank.example', { scope: 'site' });
  world.runner.pauseChanged();
  const got = await report;
  assert.deepEqual(got.skipped, { reason: 'paused', message: runs.SKIPPED, words: { word: 'run_skipped_paused', params: {} } });
  assert.deepEqual([got.result, got.outputs], [null, {}]);
  assert.deepEqual(world.calls.slice(-3).map(named), ['close', 'unquiet', 'unguard']);
  world.runner.pauseChanged();
});

test("the run's notice: what the guard and the page saw blocked; the page's own writes and trackers fail nothing, the adapter's own blocked write fails the run", async () => {
  const world = fakes({
    sendAgent: async (tabId, m) => (m.ilcontoAgent === 'blocked'
      ? { ok: true, value: [{ host: 'bank.example', at: 't0' }, { host: 'pixel.test', at: 't1' }, { host: 'tracker.example', at: 't2' }] }
      : { ok: true, value: null }),
  });
  world.env.blocked.push({ host: 'tracker.example', method: 'GET', at: 't3', write: false });
  const { say, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  const got = await report;
  assert.equal(got.result.outcome, 'complete', 'trackers are listed only');
  // Its words, coded for each page's language, say what its text says.
  assert.equal(globalThis.IlContoI18n.word('en', got.notice.words), got.notice.text);
  assert.deepEqual(Object.fromEntries(Object.entries(got.notice).filter(([k]) => k !== 'words')), {
    text: 'During this run, something on the page tried to reach tracker.example, pixel.test. It was blocked. Test Bank may reach only bank.example.',
    allowed: ['bank.example'],
    blocked: [{ host: 'tracker.example', method: 'GET', at: 't3' }, { host: 'pixel.test', method: null, at: 't1' }],
    write: false,
    page_writes: [],
    own: [],
  });
  assert.deepEqual(world.calls.find((c) => c[0] === 'notice').slice(1), [got.notice, got.adapter]);

  // The page's own write to the manifest's host, and a tracker's beacon: blocked, listed with their
  // method, host and path ("with a query", never the query), and the run goes on (the user's decision of 2026-11-29).
  const writes = fakes();
  writes.env.blocked.push(
    { host: 'bank.example', method: 'POST', at: 't', write: true, path: '/__page/keepalive', query: true, url: 'https://bank.example/__page/keepalive?session=SYNTHETIC' },
    { host: 'bank.example', method: 'POST', at: 't2', write: true, path: '/__page/keepalive', query: true, url: 'https://bank.example/__page/keepalive?session=other' },
    { host: 'tracker.example', method: 'POST', at: 't3', write: false, path: '/collect', query: false, url: 'https://tracker.example/collect' },
  );
  const second = await started(writes, { adapter: { kind: 'bundled', id: 'test.plain' } });
  await second.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  const theirs = await second.report;
  assert.equal(theirs.result.outcome, 'complete');
  assert.equal(theirs.notice.write, false);
  assert.deepEqual(theirs.notice.page_writes, ['POST bank.example/__page/keepalive with a query']);
  assert.deepEqual(theirs.notice.blocked, [
    { host: 'bank.example', method: 'POST', at: 't', path: '/__page/keepalive', query: true },
    { host: 'tracker.example', method: 'POST', at: 't3', path: '/collect', query: false },
  ]);
  assert.equal(globalThis.IlContoI18n.word('en', theirs.notice.words), theirs.notice.text);
  assert.equal(theirs.notice.text, `During this run, something on the page tried to reach bank.example, tracker.example. It was blocked. ${runs.PAGE_WRITES(['bank.example'])} Test Bank may reach only bank.example.`);
  assert.doesNotMatch(JSON.stringify(theirs.notice), /SYNTHETIC|session=/, 'never the query');

  // A write of the adapter's own the guard blocked (a request the background sent for it): the run fails, saying which.
  const mine = fakes({ sendAgent: async (tabId, m) => (m.ilcontoAgent === 'fetch' ? { ok: true, value: { status: 200, url: m.request.url, headers: {}, body: '' } } : { ok: true, value: null }) });
  const ownRun = await started(mine, { adapter: { kind: 'bundled', id: 'test.bank' } });
  // Its declared GraphQL write (a query), which the guard blocked anyway (a hop of it, or a rule that disagrees).
  const body = Buffer.from(JSON.stringify({ query: 'query A { a }' })).toString('base64');
  await ownRun.say({ id: 1, op: 'fetch', request: { method: 'POST', url: 'https://bank.example/graphql?token=SYNTHETIC#f', headers: {}, body } });
  mine.env.blocked.push({ host: 'bank.example', method: 'POST', at: 't', write: true, path: '/graphql', query: true, url: 'https://bank.example/graphql?token=SYNTHETIC' });
  await ownRun.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  const failed = await ownRun.report;
  assert.deepEqual([failed.result.outcome, failed.result.reason], ['failed', 'write_blocked']);
  assert.equal(failed.result.refusals.at(-1).message, "the extension blocked the site script's own POST bank.example/graphql with a query: a write its manifest doesn't declare, or where it was redirected");
  assert.deepEqual([failed.notice.write, failed.notice.own, failed.notice.page_writes], [true, ['POST bank.example/graphql with a query'], []]);
  assert.equal(failed.notice.text, 'During this run, something on the page tried to reach bank.example. It was blocked. Test Bank may reach only bank.example.');

  // A write the manifest knows the page sends stays blocked, listed with its
  // note, and fails nothing (ADR-1011's amendment of 2026-11-27).
  const beacon = { method: 'POST', url: 'https://bank.example/rb_{id}', note: "The bank's synthetic beacon, not needed, blocked" };
  const knew = fakes();
  knew.env.blocked.push({ host: 'bank.example', method: 'POST', at: 't', write: true, known: beacon, path: '/rb_7', query: false });
  const fourth = await started(knew, { adapter: { kind: 'bundled', id: 'test.plain' } });
  await fourth.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  const passed = await fourth.report;
  assert.equal(passed.result.outcome, 'complete');
  assert.deepEqual(passed.notice.blocked, [{ host: 'bank.example', method: 'POST', at: 't', path: '/rb_7', query: false, note: beacon.note, known: { method: 'POST', url: beacon.url } }]);
  assert.equal(passed.notice.write, false);
  assert.equal(globalThis.IlContoI18n.word('en', passed.notice.words), passed.notice.text);
  assert.equal(passed.notice.text, `During this run, something on the page tried to reach bank.example. It was blocked. ${runs.KNOWN_WRITES('Test Bank')} Test Bank may reach only bank.example.`);
  assert.equal(runs.writeText({ method: 'PUT', host: 'h.example', path: '/', query: false }), 'PUT h.example/');

  // A tab that went away has no page to tell of.
  const gone = fakes({ sendAgent: async (tabId, m) => (m.ilcontoAgent === 'blocked' ? undefined : { ok: true, value: null }) });
  const third = await started(gone, { adapter: { kind: 'bundled', id: 'test.plain' } });
  await third.say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  assert.equal((await third.report).notice, null);
  assert.equal(runs.noticeOf(PLAIN, [], [{ host: 'bank.example', at: 'x' }], runtime), null);
  // A known blocked host is listed with its note; the others as they were.
  assert.deepEqual(runs.noticeOf(KNOWN, [{ host: 'pixel.test', method: 'GET', at: 't0', write: false }], [{ host: 'other.test', at: 't1' }], runtime).blocked, [
    { host: 'pixel.test', method: 'GET', at: 't0', note: 'A synthetic pixel, not needed, blocked' },
    { host: 'other.test', method: null, at: 't1' },
  ]);
});

test("the adapter's own request the guard blocked fails the run; one that failed otherwise is the adapter's to handle", async () => {
  let failure = { code: 'network', message: "the page's fetch() failed" };
  const world = fakes({ sendAgent: async (tabId, m) => (m.ilcontoAgent === 'fetch' || m.ilcontoAgent === 'download' ? { ok: false, error: failure } : { ok: true, value: null }) });
  const { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' } });
  // The page's tracker blocked meanwhile isn't the request's (ADR-1002, amendment of 2026-11-27).
  world.env.onSleep = () => world.env.blocked.push({ host: 'evil.example', method: 'POST', at: 't', tabId: OWN, ms: 1000, url: 'https://bank.example/beacon' });
  await say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/a', headers: {}, body: null } });
  assert.deepEqual(replies()[0].error, { code: 'network', message: runs.FAILED_IN_PAGE });
  assert.equal(world.env.slept.length, runs.BLOCK_WAIT_MS / 50, 'it waited for the guard to say');
  // Another failure of the page's is answered as it came.
  failure = { code: 'page', message: 'the download answered 404' };
  await say({ id: 3, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/b', headers: {}, body: null } });
  assert.deepEqual(replies()[1].error, failure);
  failure = { code: 'network', message: "the page's fetch() failed" };
  // The guard says so a little after the page did.
  world.env.onSleep = () => world.env.blocked.push({ host: 'evil.example', method: 'GET', at: 't', tabId: OWN, ms: 1000, url: 'https://bank.example/s.pdf' });
  await say({ id: 2, op: 'download', request: { method: 'GET', url: 'https://bank.example/s.pdf', headers: {}, body: null } });
  assert.equal(replies()[2].error.code, 'request_blocked');
  assert.match(replies()[2].error.message, /blocked the request to bank\.example, or where it was redirected/);
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  assert.equal((await report).result.reason, 'request_blocked');
});

test("a GET the adapter asked to stay on its hosts, redirected off them, fails only itself (ctx.extension.stay)", async () => {
  const world = fakes({ sendAgent: async (tabId, m) => (m.ilcontoAgent === 'fetch' ? { ok: false, error: { code: 'network', message: "the page's fetch() failed" } } : { ok: true, value: null }) });
  const { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' } });
  const hop = (url, host) => {
    world.env.onSleep = () => world.env.blocked.push({ host, method: 'GET', at: 't', tabId: OWN, ms: 1000, url });
  };
  // Redirected to a host the manifest doesn't declare: named, the path and query never.
  hop('https://bank.example/invoice.pdf?id=7', 'invoices.elsewhere.example');
  await say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/invoice.pdf?id=7', headers: {}, body: null, stay: true } });
  assert.deepEqual(replies()[0].error, { code: 'redirected_away', message: "redirected to invoices.elsewhere.example, a host the adapter doesn't declare", host: 'invoices.elsewhere.example' });
  // Without stay, the same is the run's failure; so is a request blocked on its own host, and a write.
  hop('https://bank.example/other.pdf', 'invoices.elsewhere.example');
  await say({ id: 2, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/other.pdf', headers: {}, body: null } });
  assert.equal(replies()[1].error.code, 'request_blocked');
  hop('https://bank.example/own.pdf', 'bank.example');
  await say({ id: 3, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/own.pdf', headers: {}, body: null, stay: true } });
  assert.equal(replies()[2].error.code, 'request_blocked');
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  assert.equal((await report).result.reason, 'request_blocked');

  // Alone, a stayed redirect leaves the run complete.
  const alone = fakes({ sendAgent: async (tabId, m) => (m.ilcontoAgent === 'fetch' ? { ok: false, error: { code: 'network', message: "the page's fetch() failed" } } : { ok: true, value: null }) });
  const second = await started(alone, { adapter: { kind: 'bundled', id: 'test.bank' } });
  alone.env.onSleep = () => alone.env.blocked.push({ host: 'elsewhere.example', method: 'GET', at: 't', tabId: OWN, ms: 1000, url: 'https://bank.example/i.pdf' });
  await second.say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/i.pdf', headers: {}, body: null, stay: true } });
  assert.equal(second.replies()[0].error.code, 'redirected_away');
  await second.say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  assert.equal((await second.report).result.outcome, 'complete');
});

test('tabs opened from the run\'s tab close with it; others are left alone', async () => {
  const world = fakes();
  world.runner.tabOpened({ id: 70, openerTabId: OWN });
  const { say, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
  world.runner.tabOpened({ id: 71, openerTabId: OWN });
  world.runner.tabOpened({ id: 72, openerTabId: 9 });
  world.runner.tabOpened({ id: 73 });
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  await report;
  assert.deepEqual(world.calls.filter((c) => c[0] === 'close').map((c) => c[1]).sort(), [OWN, 71]);
  world.runner.tabOpened({ id: 74, openerTabId: OWN });
});

test("a run never closes a tab that was open when it started, whatever the browser says of the tabs", async () => {
  // The page making the runner lose track: a tab the browser says the run's
  // tab opened that was there before (the person's 9, and 1), and the copy's
  // id answered as one that was already open.
  for (const copy of [OWN, 1, 9]) {
    const world = fakes({
      ownTab: async (where, onCreated) => {
        world.calls.push(['own', where]);
        await onCreated(copy);
        return copy;
      },
    });
    const { say, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
    for (const id of [9, 1, 71]) world.runner.tabOpened({ id, openerTabId: copy });
    await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
    await report;
    const closed = world.calls.filter((c) => c[0] === 'close').map((c) => c[1]).sort();
    assert.deepEqual(closed, copy === OWN ? [OWN, 71] : [71], `copy ${copy}`);
  }
  // A run that fails or is stopped while it goes on closes only its copy.
  for (const end of ['failed', 'paused', 'timeout']) {
    const world = fakes();
    const { say, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
    world.runner.tabOpened({ id: 9, openerTabId: OWN });
    if (end === 'failed') await say({ id: 0, op: 'done', result: { outcome: 'failed', reason: 'the adapter threw', refusals: [] } });
    if (end === 'paused') {
      world.env.pause.set.set('bank.example', { scope: 'site', label: 'bank.example' });
      world.runner.pauseChanged();
    }
    if (end === 'timeout') world.timers.at(-1)();
    await report;
    assert.deepEqual(world.calls.filter((c) => c[0] === 'close').map((c) => c[1]), [OWN], end);
  }
});

test("an adapter that runs in the person's own tab: guarded there, told there, never loaded again nor closed", async () => {
  const world = fakes();
  const { run, say, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.own' } });
  assert.equal(run.ownTab, true);
  assert.equal(run.tabId, 9);
  // No copy and no load: the guard on the person's tab, the capture there (listening before the banner shows), its banner.
  assert.deepEqual(world.calls.slice(0, 6).map(named), ['guard', 'quiet', 'guard-tab', 'capture', 'banner', 'inject']);
  assert.deepEqual(world.calls[2], ['guard-tab', 9]);
  assert.deepEqual(world.calls[4], ['banner', 9, 'Test Bank']);
  assert.equal(world.calls[3][1], 9);
  assert.ok(!world.calls.some((c) => c[0] === 'own' || c[0] === 'reload'));
  // What the person opens from their tab is theirs: never closed.
  world.runner.tabOpened({ id: 71, openerTabId: 9 });
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  assert.equal((await report).result.outcome, 'complete');
  assert.ok(!world.calls.some((c) => c[0] === 'close'), 'no tab closed');
  // The banner goes before the guard does.
  assert.deepEqual(world.calls.slice(-4).map(named), ['banner', 'uncapture', 'unquiet', 'unguard']);
  assert.deepEqual(world.calls.at(-4), ['banner', 9, null]);

  // The person closing their tab ends the run; a banner that can't show stops nothing.
  const second = fakes({ runBanner: async () => { throw new Error('no tab'); } });
  const closing = await started(second, { adapter: { kind: 'bundled', id: 'test.own' } });
  second.runner.tabClosed(9);
  assert.equal((await closing.report).result.reason, 'the tab closed');
  assert.ok(!second.calls.some((c) => c[0] === 'close'));

  // A check run, and a scheduled one, still work in a tab of their own.
  const third = fakes();
  const checking = await started(third, { adapter: { kind: 'bundled', id: 'test.own' }, check: true });
  assert.equal(checking.run.ownTab, false);
  third.timers.at(-1)();
  await checking.report;
  assert.deepEqual(third.calls.filter((c) => c[0] === 'close').map((c) => c[1]), [OWN]);
  const fourth = fakes();
  const scheduled = fourth.runner.start({ url: 'https://bank.example/accounts', adapter: { kind: 'bundled', id: 'test.own' }, trigger: 'scheduled' });
  await tick();
  assert.equal(fourth.runner.current.ownTab, false);
  fourth.timers.at(-1)();
  await scheduled;
});

/**
 * A run in the person's own tab whose captured header comes when `arrive()`
 * is called: the world, its clock (`now`), the countdown's ticks, and the
 * run started, asked for the header; `summary` what its capture saw.
 */
async function lateWorld(over = {}, adapter = 'test.own', summary = null) {
  const state = { now: 1000, ticks: [] };
  let arrive;
  const header = new Promise((resolve) => {
    arrive = resolve;
  });
  const world = fakes({
    ms: () => state.now,
    capture: { summaryLine: captureModule.summaryLine, OWN_TAB_WAIT_MS: captureModule.OWN_TAB_WAIT_MS, WAIT_MS: captureModule.WAIT_MS, start: (e, c, tabId, origin, wait) => { world.calls.push(['capture', tabId]); return { captured: () => header, deadline: () => 1000 + wait, holds: () => false, summary: () => summary, stop: () => {} }; } },
    every: (fn, ms) => {
      state.ticks.push(fn);
      world.calls.push(['every', ms]);
      return () => world.calls.push(['every-stop']);
    },
    waitBanner: async (tabId, name, seconds) => world.calls.push(['wait-banner', tabId, name, seconds]),
    ...over,
  });
  const base = world.env.bundled;
  world.env.bundled = async () => ({
    ...(await base()),
    'test.own-sign-in': { manifest: { ...MANIFEST, id: 'test.own-sign-in', sign_in_url: 'https://bank.example/login?lang=en' }, file: 'runner/adapters/test.own.js', page: null, run_in: 'own_tab' },
  });
  const going = await started(world, { adapter: { kind: 'bundled', id: adapter } });
  await going.say({ id: 1, op: 'captured', name: 'authorization', hosts: ['bank.example'] });
  const late = world.timers.at(-1);
  return { world, state, arrive: async (value) => { arrive(value); await tick(); }, late: async () => { late(); await tick(); await tick(); }, ...going };
}

test("in the person's own tab the capture listens before the banner shows; a late header: the banner asks to open an account, with the seconds left, the tab never loaded again (ADR-1002 decision 39)", async () => {
  const { world, state, arrive, late, say, report, replies } = await lateWorld();
  // The capture first: the person may click as soon as the banner shows.
  assert.deepEqual(world.calls.map(named).filter((n) => n === 'capture' || n === 'banner'), ['capture', 'banner']);
  // A second ask meanwhile waits as the first: nothing more is scheduled.
  const timers = world.timers.length;
  await say({ id: 2, op: 'captured', name: 'authorization', hosts: ['bank.example'] });
  assert.equal(world.timers.length, timers);
  const from = world.calls.length;
  state.now = 1000 + runs.OWN_TAB_LATE_MS;
  await late();
  const seconds = () => Math.ceil((1000 + captureModule.OWN_TAB_WAIT_MS - state.now) / 1000);
  assert.deepEqual(world.calls.slice(from), [['wait-banner', 9, 'Test Bank', seconds()], ['every', runs.COUNTDOWN_MS]]);
  // Each second the countdown again, while the header waits.
  state.now += 10_000;
  state.ticks[0]();
  assert.deepEqual(world.calls.at(-1), ['wait-banner', 9, 'Test Bank', seconds()]);
  // The page's own call came: the run's own words again, and no more countdown.
  await arrive('Bearer SYNTHETIC-late');
  state.ticks[0]();
  assert.deepEqual(world.calls.at(-1), ['banner', 9, 'Test Bank']);
  state.ticks[0]();
  assert.deepEqual(world.calls.at(-1), ['banner', 9, 'Test Bank'], 'told once');
  assert.deepEqual(replies().filter((r) => r.id === 1), [{ id: 1, ok: true, value: 'Bearer SYNTHETIC-late' }]);
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  const done = await report;
  assert.equal(done.result.outcome, 'complete');
  assert.equal(done.own_tab, 9, 'the report names the tab it ran in');
  assert.deepEqual(done.logs, ['Your tab: no captured header had come yet, so its banner asked you to open any account there, with the seconds left.']);
  assert.ok(!world.calls.some((c) => c[0] === 'reload'), 'never loaded again');
  assert.ok(world.calls.some((c) => c[0] === 'every-stop'));
  // The wait running out gives the run's own words back too.
  const out = await lateWorld();
  out.state.now = 1000 + runs.OWN_TAB_LATE_MS;
  await out.late();
  out.state.now = 1000 + captureModule.OWN_TAB_WAIT_MS;
  out.state.ticks[0]();
  assert.deepEqual(out.world.calls.at(-1), ['banner', 9, 'Test Bank']);
  await out.arrive(null);
  await out.say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  await out.report;
});

test("in the person's own tab a header that comes in time, or a run that ended, shows no countdown; a copy schedules none", async () => {
  const quick = await lateWorld();
  await quick.arrive('Bearer SYNTHETIC-quick');
  await quick.late();
  assert.ok(!quick.world.calls.some((c) => c[0] === 'wait-banner'));
  await quick.say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  assert.deepEqual((await quick.report).logs, []);
  // Ended before: its timer goes with it.
  const ended = await lateWorld({ clearTimeout: (id) => ended.world.calls.push(['clear', id]) });
  await ended.say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  await ended.report;
  assert.ok(ended.world.calls.some((c) => c[0] === 'clear'));
  await ended.late();
  assert.ok(!ended.world.calls.some((c) => c[0] === 'wait-banner'));
  // Ended while the banner went up: the countdown stops at once.
  const box = {};
  const racing = await lateWorld({
    waitBanner: async () => {
      await box.racing.say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
    },
  });
  box.racing = racing;
  racing.state.now = 1000 + runs.OWN_TAB_LATE_MS;
  await racing.late();
  await racing.report;
  assert.deepEqual(racing.world.calls.filter((c) => c[0] === 'every' || c[0] === 'every-stop').map((c) => c[0]), ['every', 'every-stop']);
  // A copy loads again anyway: its asks schedule nothing.
  const copy = fakes();
  const going = await started(copy, { adapter: { kind: 'bundled', id: 'test.bank' } });
  const timers = copy.timers.length;
  await going.say({ id: 1, op: 'captured', name: 'authorization', hosts: ['bank.example'] });
  assert.equal(copy.timers.length, timers);
  assert.equal('own_tab' in (await (async () => {
    await going.say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
    return going.report;
  })()), false);
});

test("in the person's own tab, signed out only because the page sent nothing the capture saw: it fails saying to open an account there, no sign-in to wait for", async () => {
  const NOTHING = { hosts: ['bank.example'], tab: { requests: 0, headers: [] }, workers: { requests: 0, headers: [] } };
  const end = async (over, adapter, summary, outcome = 'signed_out') => {
    const w = await lateWorld(over, adapter, summary);
    await w.arrive(null);
    await w.say({ id: 0, op: 'done', result: { outcome, reason: "the page sent no session", refusals: [] } });
    return (await w.report).result;
  };
  const none = await end({}, 'test.own', NOTHING);
  assert.equal(none.outcome, 'failed');
  assert.equal(none.reason, "Test Bank's page sent nothing while Il Conto waited: open any account in your Test Bank tab, then run again");
  assert.deepEqual(none.reason_words, { word: 'run_no_session', params: { name: 'Test Bank' } });
  // Off its sign-in page, likewise.
  assert.equal((await end({}, 'test.own-sign-in', NOTHING)).outcome, 'failed');
  // Signed out as it is: the page sent requests, or is on its sign-in page (a tab that can't be read is off it), or nothing was missed.
  assert.equal((await end({}, 'test.own', { ...NOTHING, tab: { requests: 2, headers: [] } })).outcome, 'signed_out');
  assert.equal((await end({}, 'test.own', { ...NOTHING, workers: { requests: 1, headers: [] } })).outcome, 'signed_out');
  assert.equal((await end({ tab: async () => ({ url: 'https://bank.example/login/mfa' }) }, 'test.own-sign-in', NOTHING)).outcome, 'signed_out');
  assert.equal((await end({}, 'test.own', null)).outcome, 'signed_out');
  assert.equal((await end({}, 'test.own', NOTHING, 'complete')).outcome, 'complete');
  const gone = { now: false };
  const closing = await lateWorld({ tab: async () => { if (gone.now) throw new Error('gone'); return { url: 'https://bank.example/accounts' }; } }, 'test.own-sign-in', NOTHING);
  await closing.arrive(null);
  gone.now = true;
  await closing.say({ id: 0, op: 'done', result: { outcome: 'signed_out', reason: 'no session', refusals: [] } });
  assert.equal((await closing.report).result.outcome, 'failed');
  // In a copy: signed out as it is.
  const copy = fakes({ capture: { summaryLine: captureModule.summaryLine, start: () => ({ captured: async () => null, holds: () => false, summary: () => NOTHING, stop: () => {} }) } });
  const going = await started(copy, { adapter: { kind: 'bundled', id: 'test.bank' } });
  await going.say({ id: 0, op: 'done', result: { outcome: 'signed_out', reason: 'no session', refusals: [] } });
  assert.equal((await going.report).result.outcome, 'signed_out');
  // Without a capture: as it is.
  const plain = fakes();
  const own = plain.env.bundled;
  plain.env.bundled = async () => ({ ...(await own()), 'test.own-plain': { manifest: { ...PLAIN, id: 'test.own-plain' }, file: 'x.js', page: null, run_in: 'own_tab' } });
  const p = await started(plain, { adapter: { kind: 'bundled', id: 'test.own-plain' } });
  await p.say({ id: 0, op: 'done', result: { outcome: 'signed_out', reason: 'no session', refusals: [] } });
  assert.equal((await p.report).result.outcome, 'signed_out');
});

test("a tab the copy's page opens as it first loads, before the copy's id is known, and a popup's popup, close with the run", async () => {
  const world = fakes({
    ownTab: async (where, onCreated) => {
      // The copy's page opens a popup while the browser is still answering the copy.
      world.runner.tabOpened({ id: 80, openerTabId: OWN });
      world.runner.tabOpened({ id: 81, openerTabId: 80 });
      world.runner.tabOpened({ id: 82, openerTabId: 9 });
      await onCreated(OWN);
      return OWN;
    },
  });
  const { say, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } });
  world.runner.tabOpened({ id: 83, openerTabId: 81 });
  await say({ id: 0, op: 'done', result: { outcome: 'complete', refusals: [] } });
  await report;
  assert.deepEqual(world.calls.filter((c) => c[0] === 'close').map((c) => c[1]).sort(), [80, 81, 83, OWN].sort());
});

test('a scheduled run opens its own tab at its page', async () => {
  const world = fakes();
  const report = world.runner.start({ url: 'https://bank.example/accounts', adapter: { kind: 'bundled', id: 'test.plain' }, trigger: 'scheduled' });
  await tick();
  assert.deepEqual(world.calls.find((c) => c[0] === 'own')[1], { url: 'https://bank.example/accounts' });
  world.timers.at(-1)();
  assert.equal((await report).result.reason, 'timeout');
});

test('two runs asked for at once: the second is refused', async () => {
  const world = fakes();
  const first = world.runner.start({ tabId: 9, adapter: { kind: 'bundled', id: 'test.plain' } });
  await assert.rejects(world.runner.start({ tabId: 9, adapter: { kind: 'bundled', id: 'test.plain' } }), (e) => e.code === 'busy');
  await tick();
  world.timers.at(-1)();
  await first;
});

test("the run's domains: counted while it goes on (the guard, the page's timing every few seconds), kept as it ended", async () => {
  const activity = load('runner/activity.js');
  const kept = [];
  const polls = [];
  // The page's timing: a pixel, blocked; the site's own files from a host the manifest doesn't declare, let through, and a fetch there, blocked (ADR-1002 decision 29).
  let pageList = [
    { host: 'pixel.test', at: '2026-11-25T10:00:01.000Z', last: '2026-11-25T10:00:02.000Z', count: 2, files: 2 },
    { host: 'assets.bank.example', at: '2026-11-25T10:00:01.000Z', last: '2026-11-25T10:00:02.000Z', count: 3, files: 2 },
  ];
  let failPoll = false;
  const world = fakes({
    activity,
    onActivity: (record, final) => kept.push([record, final]),
    every: (fn, ms) => {
      polls.push(ms);
      world.poll = fn;
      return () => polls.push('stopped');
    },
    guard: {
      FIRST_ID: 1_000_000,
      RUN_IDS: 1000,
      thirdPartyProblems: guardModule.thirdPartyProblems,
      problemsText: guardModule.problemsText,
      install: async (e) => {
        world.record = e.record;
        return { addTab: async () => {}, blocked: () => [], blockedFor: () => false, ownDomains: ['bank.example'], split: split('bank.example'), remove: async () => {} };
      },
    },
    sendAgent: async (tabId, m) => {
      if (m.ilcontoAgent !== 'blocked') return { ok: true, value: null };
      if (failPoll) return { ok: false, error: { code: 'page', message: 'gone' } };
      return { ok: true, value: pageList };
    },
  });
  const { say, report, run } = await started(world, { adapter: { kind: 'bundled', id: 'test.known' } });
  assert.deepEqual(polls, [runs.PAGE_POLL_MS]);
  // The guard counts what it sees; each change is kept live.
  world.record.contacted('bank.example', 'GET', Date.parse('2026-11-25T10:00:00Z'));
  assert.equal(kept.at(-1)[1], false);
  assert.equal(kept.at(-1)[0].live, true);
  await world.poll();
  assert.deepEqual(kept.at(-1)[0].blocked.map((b) => [b.host, b.unknown]), [['pixel.test', 2], ['assets.bank.example', 1]]);
  assert.deepEqual(kept.at(-1)[0].contacted.map((c) => [c.host, c.reads]), [['bank.example', 1], ['assets.bank.example', 2]]);
  assert.deepEqual(kept.at(-1)[0].own_domains, ['bank.example']);
  failPoll = true;
  const before = kept.length;
  await world.poll();
  assert.equal(kept.length, before, 'a poll that failed changes nothing');
  failPoll = false;
  pageList = [...pageList, { host: 'late.test', at: '2026-11-25T10:00:03.000Z', last: '2026-11-25T10:00:03.000Z', count: 1 }];
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  await report;
  const [last, final] = kept.at(-1);
  assert.equal(final, true);
  assert.equal(last.live, false);
  assert.deepEqual(last.adapter, { kind: 'bundled', id: 'test.known', version: '1.0.0', name: 'Test Bank' });
  assert.deepEqual(last.contacted.map((c) => c.host), ['bank.example', 'assets.bank.example']);
  assert.deepEqual(last.blocked.map((b) => [b.host, b.note]), [['pixel.test', 'A synthetic pixel, not needed, blocked'], ['assets.bank.example', undefined], ['late.test', undefined]], "the known host with its note (the runtime's knownNote)");
  assert.deepEqual(activity.view(last).contacted.map((c) => [c.host, c.what.text]), [['bank.example', "Example Bank's own site"], ['assets.bank.example', "The site's own files (bank.example)"]]);
  assert.ok(polls.includes('stopped'), 'the polls stop with the run');
  // A poll answered after the end changes nothing.
  const count = kept.length;
  run.ended = true;
  await world.poll();
  assert.equal(kept.length, count);

  // A run refused before its guard went on keeps nothing (the last run stays).
  const refused = [];
  const early = fakes({ activity, onActivity: (r) => refused.push(r), permitted: async () => false });
  const ended = await early.runner.start({ tabId: 9, adapter: { kind: 'bundled', id: 'test.plain' } });
  assert.equal(ended.result.reason, 'permission_missing');
  assert.deepEqual(refused, []);
});

test("the adapter's own requests go into the run's domains as the background brokered them (ADR-1037); the runtime only says what to withhold", async () => {
  const activity = load('runner/activity.js');
  const kept = [];
  const world = fakes({
    activity,
    onActivity: (record, final) => kept.push([record, final]),
    capture: { summaryLine: captureModule.summaryLine, start: () => ({ captured: async () => 'Bearer SYNTHETIC-CAPTURED', holds: (text) => text.includes('SYNTHETIC-CAPTURED'), summary: () => null, stop: () => {} }) },
  });
  const agentOf = world.env.sendAgent;
  world.env.sendAgent = async (tabId, m) => (m.request && m.request.url.endsWith('/fail') ? { ok: false, error: { code: 'network', message: 'Failed to fetch' } } : agentOf(tabId, m));
  const { say, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' } });
  const fetch = (id, url) => say({ id, op: 'fetch', request: { method: 'GET', url, headers: {}, body: null } });
  const told = (m) => say({ id: 0, op: 'requested', kind: 'fetch', method: 'GET', host: 'bank.example', status: 200, size: 1, ...m });
  // Its status and size are the background's own (the agent's answer: "ok", 2 bytes), never the realm's word.
  await fetch(1, 'https://bank.example/accounts?token=SYNTHETIC-QUERY');
  await told({ path: '/accounts', status: 500, size: 99 });
  // A captured header's segment, withheld by the background even when the runtime didn't.
  await fetch(2, 'https://bank.example/s/SYNTHETIC-CAPTURED/x');
  await told({ path: '/s/SYNTHETIC-CAPTURED/x' });
  // A secret only the runtime knows (one the adapter read): its segment withheld as it says.
  await fetch(3, 'https://bank.example/t/SYNTHETIC-READ/y');
  await told({ path: '/t/{withheld}/y' });
  await fetch(4, 'https://bank.example/whole/SYNTHETIC-READ');
  await told({ method: 'get', host: 'BANK.example', path: '/{withheld}' });
  // Words for requests the background never sent are dropped: another path, another host, none at all.
  await fetch(5, 'https://bank.example/real');
  await told({ path: '/other' });
  await told({ path: '/fake' });
  await told({ host: 'evil.example', path: '/x' });
  await told({ kind: 'download', path: '/real' });
  // One that failed, and a download the runtime never told of: kept as the run ends.
  await fetch(6, 'https://bank.example/fail');
  await say({ id: 7, op: 'download', request: { method: 'GET', url: 'https://bank.example/s.pdf', headers: {}, body: null } });
  await say({ id: 0, op: 'refused', method: 'get', host: 'evil.example' });
  // A write the runtime refused: with its path and whether it had a query, a captured header's segment withheld by the background too.
  await say({ id: 0, op: 'refused', method: 'POST', host: 'bank.example', path: '/api/SYNTHETIC-CAPTURED/send', query: true });
  assert.equal(kept.at(-1)[1], false, 'live');
  assert.deepEqual(kept.at(-1)[0].requests.map((r) => r.path), ['/accounts', '/s/{withheld}/x', '/t/{withheld}/y', '/{withheld}']);
  await say({ id: 0, op: 'done', result: { outcome: 'partial', accounts: [], refusals: [], counts: {} } });
  const got = await report;
  assert.deepEqual(got.network.requests.map((r) => `${r.kind} ${r.method} ${r.host}${r.path} ${r.status} ${r.size}`), [
    'fetch GET bank.example/accounts 200 2',
    'fetch GET bank.example/s/{withheld}/x 200 2',
    'fetch GET bank.example/t/{withheld}/y 200 2',
    'fetch GET bank.example/{withheld} 200 2',
    'fetch GET bank.example/real 200 2',
    'fetch GET bank.example/fail null null',
    'download GET bank.example/s.pdf 200 4',
  ]);
  assert.doesNotMatch(JSON.stringify(got.network), /SYNTHETIC-(QUERY|CAPTURED)/);
  assert.deepEqual(got.network.blocked.map((b) => [b.host, b.reads, b.writes]), [['evil.example', 1, 0], ['bank.example', 0, 1]], 'refused by the runtime: blocked');
  assert.deepEqual(got.network.blocked[1].blocked_writes, [{ method: 'POST', path: '/api/{withheld}/send', query: true, count: 1, refused: true }]);
  assert.deepEqual(got.network.outcome, { outcome: 'partial', reason: null });
  assert.deepEqual(kept.at(-1), [got.network, true]);
  // A download's answer with its own status.
  const statused = fakes({ activity, onActivity: () => {}, capture: { summaryLine: captureModule.summaryLine, start: () => ({ captured: async () => 'x', holds: () => false, summary: () => null, stop: () => {} }) } });
  const downloadOf = statused.env.sendAgent;
  statused.env.sendAgent = async (tabId, m) => (m.ilcontoAgent === 'download' ? { ok: true, value: { name: 's.pdf', media_type: 'application/pdf', bytes: b64('%PDF-1'), status: 206 } } : downloadOf(tabId, m));
  const fourth = await started(statused, { adapter: { kind: 'bundled', id: 'test.bank' } });
  await fourth.say({ id: 1, op: 'download', request: { method: 'GET', url: 'https://bank.example/s.pdf', headers: {}, body: null } });
  await fourth.say({ id: 0, op: 'requested', kind: 'download', method: 'GET', host: 'bank.example', path: '/s.pdf', status: 200, size: 4 });
  await fourth.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  assert.deepEqual((await fourth.report).network.requests.map((r) => [r.status, r.size]), [[206, 6]]);
  // Without a recorder (no activity kept), the same messages change nothing; no capture, nothing held.
  const bare = fakes();
  const second = await started(bare, { adapter: { kind: 'bundled', id: 'test.plain' } });
  await second.say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/a', headers: {}, body: null } });
  await second.say({ id: 0, op: 'requested', kind: 'fetch', method: 'GET', host: 'bank.example', path: '/a', status: 200, size: 1 });
  await second.say({ id: 0, op: 'refused', method: 'GET', host: 'evil.example' });
  await second.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  assert.equal((await second.report).network, null);
  const third = fakes({ activity, onActivity: () => {} });
  const plain = await started(third, { adapter: { kind: 'bundled', id: 'test.plain' } });
  await plain.say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/a/SYNTHETIC-CAPTURED', headers: {}, body: null } });
  await plain.say({ id: 0, op: 'requested', kind: 'fetch', method: 'GET', host: 'bank.example', path: '/a/SYNTHETIC-CAPTURED', status: 200, size: 1 });
  await plain.say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  assert.deepEqual((await plain.report).network.requests.map((r) => r.path), ['/a/SYNTHETIC-CAPTURED'], 'nothing captured in that run');
});

test("a header the adapter needs never came: the run's log names it and says where the page's requests to the capture hosts came from, by count and header name (ADR-1002 decision 30)", async () => {
  const summary = { hosts: ['bank.example'], missing: [{ header: 'authorization', path: null, optional: false }], tab: { requests: 0, headers: [] }, workers: { requests: 12, headers: ['authorization'] } };
  const world = fakes({ capture: { summaryLine: captureModule.summaryLine, start: () => ({ captured: async () => null, holds: () => false, summary: () => summary, stop: () => {} }) } });
  const { say, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' } });
  await say({ id: 0, op: 'log', line: 'adapter: signed out' });
  await say({ id: 0, op: 'done', result: { outcome: 'signed_out', reason: 'no token', accounts: [], refusals: [], counts: {} } });
  const got = await report;
  assert.deepEqual(got.logs, [
    'adapter: signed out',
    "Captured headers: a header the adapter needs never came: authorization. The page's requests to bank.example during the run, the adapter's own among them: 0 from the run's tab (a copy of yours, loaded again), 12 from the site's workers (authorization).",
  ]);
});

test("a header that never came: the log says the tab the run was in, as it was (the operator's Vanguard run of 2026-12-21 read in the person's own tab)", async () => {
  const summary = { hosts: ['bank.example'], missing: [{ header: 'x-xsrf-token', path: '/api/', optional: false }], tab: { requests: 110, headers: ['authorization', 'x-xsrf-token'] }, workers: { requests: 0, headers: [] } };
  const lineOf = async (request) => {
    const world = fakes({ capture: { summaryLine: captureModule.summaryLine, start: () => ({ captured: async () => null, holds: () => false, summary: () => summary, stop: () => {} }) } });
    const { say, report } = await started(world, request);
    await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
    return (await report).logs.at(-1);
  };
  const head = "Captured headers: a header the adapter needs never came: x-xsrf-token under /api/. The page's requests to bank.example during the run, the adapter's own among them:";
  assert.equal(await lineOf({ adapter: { kind: 'bundled', id: 'test.own' } }), `${head} 110 from your own tab, which the run read in without loading it again (authorization, x-xsrf-token), 0 from the site's workers.`);
  assert.equal(await lineOf({ adapter: { kind: 'bundled', id: 'test.bank' } }), `${head} 110 from the run's tab (a copy of yours, loaded again) (authorization, x-xsrf-token), 0 from the site's workers.`);
  assert.equal(await lineOf({ tabId: undefined, url: 'https://bank.example/', adapter: { kind: 'bundled', id: 'test.bank' } }), `${head} 110 from the run's tab (a new one, opened on its start page) (authorization, x-xsrf-token), 0 from the site's workers.`);
});

test('the site sent the run\'s tab to a host its manifest doesn\'t declare (signed out): the run ends signed out, saying where, never the browser\'s error', async () => {
  // The live Fidelity run of 2026-11-29: its copy of the person's tab went to a public sign-in page elsewhere,
  // and the agent's injection failed "Cannot access contents of url ... must request permission".
  const SIGNED_OUT = 'https://signin.elsewhere.example/public/home#/summary';
  const away = (url) => async (tabId) => ({ url: tabId === OWN ? url : 'https://bank.example/accounts' });
  const WORDS = "the site sent you to signin.elsewhere.example, which Test Bank doesn't reach: sign in to Test Bank in this browser, then run it again";

  // As it loaded: found before the agent goes in, nothing tried there.
  const loaded = fakes({ tab: away(SIGNED_OUT) });
  const one = await loaded.runner.start({ tabId: 9, adapter: { kind: 'bundled', id: 'test.bank' } });
  assert.deepEqual([one.result.outcome, one.result.reason], ['signed_out', WORDS]);
  assert.deepEqual(one.result.reason_words, { word: 'run_sent_to_host', params: { host: 'signin.elsewhere.example', name: 'Test Bank' } });
  assert.equal(loaded.calls.some((c) => c[0] === 'inject'), false);
  assert.ok(loaded.calls.some((c) => c[0] === 'unguard'), 'given back');

  // The browser refused a step there (its own words): the same.
  let tabOf = 'https://bank.example/accounts';
  const refused = fakes({
    tab: async () => ({ url: tabOf }),
    injectAgent: async () => {
      tabOf = SIGNED_OUT;
      throw new Error('Cannot access contents of url "https://signin.elsewhere.example/public/home#/summary". Extension manifest must request permission to access this host.');
    },
  });
  const two = await refused.runner.start({ tabId: 9, adapter: { kind: 'bundled', id: 'test.bank' } });
  assert.deepEqual([two.result.outcome, two.result.reason], ['signed_out', WORDS]);

  // Sent away while the adapter ran, which then failed: signed out too.
  tabOf = 'https://bank.example/accounts';
  const later = fakes({ tab: async () => ({ url: tabOf }), activity: load('runner/activity.js'), onActivity: () => {} });
  const { say, report } = await started(later, { adapter: { kind: 'bundled', id: 'test.bank' } });
  tabOf = 'http://signin.elsewhere.example/';
  await say({ id: 0, op: 'done', result: { outcome: 'failed', reason: 'the adapter stopped: the page went away', accounts: [], refusals: [], counts: {} } });
  const three = await report;
  assert.equal(three.result.outcome, 'signed_out');
  // The run's record says so too.
  assert.deepEqual(three.network.outcome, { outcome: 'signed_out', reason: WORDS });

  // A failure with the tab still on its hosts, on no web page, or gone, stays the failure it was.
  for (const tab of [async () => ({ url: 'https://bank.example/accounts' }), async () => ({ url: 'about:blank' }), async () => { throw new Error('No tab with id'); }]) {
    const world = fakes({ tab: async (id) => (id === OWN ? tab() : { url: 'https://bank.example/accounts' }) });
    const run = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' } });
    await run.say({ id: 0, op: 'done', result: { outcome: 'failed', reason: 'the adapter stopped: no', accounts: [], refusals: [], counts: {} } });
    assert.deepEqual([(await run.report).result.outcome, (await run.report).result.reason], ['failed', 'the adapter stopped: no']);
  }
  // Firefox keeps the page when the guard blocks its top frame's navigation: the guard's word says where it went.
  const kept = fakes();
  const install = kept.env.guard.install;
  kept.env.guard.install = async (...args) => ({ ...(await install(...args)), sentAway: () => ['bank.example', 'signin.elsewhere.example'] });
  const held = await started(kept, { adapter: { kind: 'bundled', id: 'test.bank' } });
  await held.say({ id: 0, op: 'done', result: { outcome: 'site_changed', reason: 'its page changed', accounts: [], refusals: [], counts: {} } });
  assert.deepEqual([(await held.report).result.outcome, (await held.report).result.reason], ['signed_out', WORDS]);
  // An adapter's own outcome that isn't a failure is its own (it may say signed out itself, or have read it all).
  for (const outcome of ['signed_out', 'complete', 'partial']) {
    const own = fakes();
    const mine = await started(own, { adapter: { kind: 'bundled', id: 'test.bank' } });
    own.env.tab = away(SIGNED_OUT);
    await mine.say({ id: 0, op: 'done', result: { outcome, reason: 'its own', accounts: [], refusals: [], counts: {} } });
    assert.deepEqual([(await mine.report).result.outcome, (await mine.report).result.reason], [outcome, 'its own']);
  }
  // A refusal of the adapter's own stays its failure.
  const refusing = fakes();
  const r = await started(refusing, { adapter: { kind: 'bundled', id: 'test.bank' } });
  await r.say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://evil.example/', headers: {}, body: null } });
  refusing.env.tab = away(SIGNED_OUT);
  await r.say({ id: 0, op: 'done', result: { outcome: 'failed', reason: 'x', accounts: [], refusals: [], counts: {} } });
  assert.equal((await r.report).result.reason, 'host_not_declared');
});

const Draft = load('runner/draft.js');

test("a build's draft runs as a local adapter does; its check run reads only and stops at a rate limit or a robot check (ADR-1180, ADR-1185)", async () => {
  const entry = { domain: 'bank.example', bank: { name: 'Example Bank', version: '0.1.0', licence: 'MIT' }, maintainer: { name: 'x' }, recipe: JSON.stringify({ domains: ['bank.example'], kinds: {}, accounts: {}, safe_actions: [{ method: 'POST', url: 'https://bank.example/search' }] }) };
  // A recipe draft: the recipe engine, under the draft's id; its declared writes blocked in a check (only GraphQL reads stay).
  let world = fakes({ draft: Draft });
  let { realm, say, report } = await started(world, { adapter: { kind: 'draft', manifest: { id: 'local.ai-bank' }, entry }, check: true, since: '2026-11-03' });
  let start = JSON.parse(realm.posted[0]);
  assert.deepEqual([start.manifest.id, start.manifest.writes, start.file, typeof start.recipe], ['local.ai-bank', undefined, runs.RECIPE_FILE, 'string']);
  await say({ id: 1, op: 'fetch', request: { method: 'POST', url: 'https://bank.example/search', headers: {}, body: b64('{}') } });
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  let got = await report;
  assert.equal(got.result.refusals[0].code, 'write_not_declared');
  assert.deepEqual([got.adapter.review, got.stopped], ['ai', null]);
  // A code draft as a user script; a GraphQL read stays allowed in its check.
  const busy = { status: 429, url: 'https://bank.example/a', headers: {}, body: b64('slow down') };
  let fetches = 0;
  world = fakes({ draft: Draft, sendAgent: async (tabId, m) => { if (m.ilcontoAgent === 'fetch') fetches += 1; return m.ilcontoAgent === 'fetch' ? { ok: true, value: busy } : { ok: true, value: m.ilcontoAgent === 'blocked' ? [] : null }; } });
  ({ realm, say, report } = await started(world, { adapter: { kind: 'draft', manifest: MANIFEST, source: 'defineAdapter(() => {})' }, check: true }));
  start = JSON.parse(realm.posted[0]);
  assert.deepEqual([start.relay, start.manifest.writes.length], [true, 1]);
  await say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/a', headers: {}, body: null } });
  // No request after the stop.
  await say({ id: 2, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/b', headers: {}, body: null } });
  await say({ id: 3, op: 'download', request: { method: 'GET', url: 'https://bank.example/s.pdf', headers: {}, body: null } });
  await say({ id: 0, op: 'done', result: { outcome: 'failed', accounts: [], refusals: [], counts: {} } });
  got = await report;
  assert.equal(got.stopped, 'busy');
  assert.equal(fetches, 1);
  assert.equal(got.result.refusals[0].code, 'site_stopped');
  // A robot check's page stops it; a sign-in page is the run's own signed-out; a plain answer goes on.
  for (const [body, stopped] of [['<div id="px-captcha"></div>', 'robot_check'], ['<form action="/sign-in">', null], ['', null]]) {
    world = fakes({ draft: Draft, sendAgent: async (tabId, m) => (m.ilcontoAgent === 'fetch' ? { ok: true, value: { status: 200, url: 'https://bank.example/a', headers: {}, body: b64(body) } } : { ok: true, value: m.ilcontoAgent === 'blocked' ? [] : null }) });
    ({ say, report } = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' }, check: true }));
    await say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/a', headers: {}, body: null } });
    await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
    assert.equal((await report).stopped, stopped);
  }
  // A draft whose recipe doesn't read is refused; a code draft needs user scripts.
  world = fakes({ draft: Draft });
  await assert.rejects(world.runner.start({ tabId: 9, adapter: { kind: 'draft', manifest: { id: 'local.x' }, entry: { ...entry, recipe: '{}' } } }), (e) => e.code === 'recipe_invalid');
  world = fakes({ userScripts: async () => 'off' });
  await assert.rejects(world.runner.start({ tabId: 9, adapter: { kind: 'draft', manifest: MANIFEST, source: 'x' } }), (e) => e.code === 'user_scripts_off');
  // A recipe of the person's own runs on the recipe engine, by its kept entry.
  world = fakes({ community: { get: async () => ({ manifest: { id: 'local.kept' }, entry, review: 'local' }) } });
  ({ realm, report } = await started(world, { adapter: { kind: 'community', id: 'local.kept' } }));
  assert.equal(JSON.parse(realm.posted[0]).file, runs.RECIPE_FILE);
  world.runner.tabClosed(OWN);
  await report;
});

test("a draft on its synthetic site: every request answered by its pages, nothing reaching the network; a recipe's without a tab", async () => {
  const files = { 'pages/site.json': JSON.stringify({ page_token: { name: 'eb_session', value: 'SYNTHETIC-t' }, routes: [{ url: 'https://bank.example/a', file: 'a.html' }, { url: 'https://bank.example/s.pdf', file: 's.pdf' }] }), 'pages/a.html': '<p>é</p>', 'pages/s.pdf': '%PDF' };
  const site = Draft.syntheticSite(files, { page: { sent_headers: [{ host: 'bank.example', name: 'authorization', value: 'Bearer SYNTHETIC' }], cookies: { csrftoken: 'csrf-SYNTHETIC-s' } } });
  // A cookie the harness gives the page, or none (Il Conto's ADR-1246).
  assert.deepEqual([site.cookie('csrftoken'), site.cookie('other'), Draft.syntheticSite(files, { page: {} }).cookie('csrftoken'), Draft.syntheticSite(files, null).cookie('csrftoken')], ['csrf-SYNTHETIC-s', null, null, null]);
  let world = fakes({ draft: Draft });
  let { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.bank' }, synthetic: site });
  await say({ id: 7, op: 'cookie', name: 'csrftoken' });
  assert.equal(replies()[0].value, 'csrf-SYNTHETIC-s');
  await say({ id: 1, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/a', headers: {}, body: null } });
  await say({ id: 2, op: 'storage', key: 'eb_session' });
  await say({ id: 3, op: 'captured', name: 'authorization', hosts: ['bank.example'] });
  await say({ id: 4, op: 'download', request: { method: 'GET', url: 'https://bank.example/s.pdf', headers: {}, body: null } });
  await say({ id: 5, op: 'download', request: { method: 'GET', url: 'https://bank.example/gone.pdf', headers: {}, body: null } });
  await say({ id: 6, op: 'page', source: '(() => 1)', args: [] });
  const r = replies().slice(1);
  assert.equal(Buffer.from(r[0].value.body, 'base64').toString('utf8'), '<p>é</p>');
  assert.deepEqual([r[1].value, r[2].value, r[3].value.media_type, r[4].error.code, r[5].error.code], ['SYNTHETIC-t', 'Bearer SYNTHETIC', 'application/octet-stream', 'download_failed', 'synthetic_page']);
  assert.equal(world.calls.filter((c) => c[0] === 'agent' && ['fetch', 'storage', 'download', 'page'].includes(c[1])).length, 0, 'nothing from the tab');
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  assert.equal((await report).stopped, null);
  // A recipe's synthetic run opens no tab and puts no guard on.
  const entry = { domain: 'bank.example', bank: { name: 'Example Bank', version: '0.1.0', licence: 'MIT' }, maintainer: { name: 'x' }, recipe: JSON.stringify({ domains: ['bank.example'], kinds: {}, accounts: {} }) };
  world = fakes({ draft: Draft });
  const pending = world.runner.start({ url: 'https://bank.example/a', adapter: { kind: 'draft', manifest: { id: 'local.ai' }, entry }, synthetic: site });
  await tick();
  const run = world.runner.current;
  const realm = port('ilconto-realm');
  world.runner.connect(realm, { url: `chrome-extension://x/runner/realm.html?run=${run.id}` });
  realm.onMessage.fire(JSON.stringify({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } }));
  const done = await pending;
  assert.deepEqual(world.calls.map((c) => c[0]), ['realm', 'unrealm']);
  assert.equal(done.result.outcome, 'complete');
});

test("a page the adapter opens in the run's tab (Il Conto's ADR-1228): checked, the agent out and in again, the document's status and markup; refused without the capability, off its hosts, for a local adapter; a check run stops at a robot check there", async () => {
  const NAV = { ...PLAIN, id: 'test.nav', capabilities: { navigate: true, page_script: true } };
  const bundled = async () => ({ 'test.nav': { manifest: NAV, file: 'runner/adapters/test.nav.js', page: 'runner/adapters/test.nav.page.js' }, 'test.plain': { manifest: PLAIN, file: 'runner/adapters/test.plain.js', page: null } });
  // Each document's hosts, as its agent counts them: the first page's, then the opened one's.
  let documents = 0;
  const hosts = [
    [{ host: 'pixel.test', at: '2026-12-01T10:00:00.000Z', last: '2026-12-01T10:00:01.000Z', count: 1, files: 0, scripts: 1, styles: 0, fonts: 0, reads: 0, others: 0 }],
    [{ host: 'pixel.test', at: '2026-12-01T09:59:00.000Z', last: '2026-12-01T10:00:05.000Z', count: 2, files: 0, scripts: 2, styles: 0, fonts: 0, reads: 0, others: 0 }, { host: 'cdn.test', at: '2026-12-01T10:00:04.000Z', last: '2026-12-01T10:00:04.000Z', count: 1 }],
  ];
  let markup = '<html><body><a href="/orders?id=1">An order</a></body></html>';
  const sendAgent = async (tabId, m) => {
    world.calls.push(['agent', m.ilcontoAgent, m, tabId]);
    if (m.ilcontoAgent === 'blocked') return { ok: true, value: hosts[Math.min(documents, 1)] };
    if (m.ilcontoAgent === 'document') return { ok: true, value: { url: 'https://bank.example/orders', html: markup } };
    if (m.ilcontoAgent === 'hello' && world.calls.some((c) => c[0] === 'navigate')) documents = 1;
    return { ok: true, value: null };
  };
  const navigate = async (tabId, url) => {
    world.calls.push(['navigate', tabId, url]);
    return { status: 200, url, headers: { 'content-type': 'text/html' } };
  };
  let world = fakes({ bundled, sendAgent, navigate, activity: load('runner/activity.js'), onActivity: () => {} });
  let { say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.nav' } });
  await say({ id: 1, op: 'navigate', url: 'https://bank.example/orders' });
  await say({ id: 2, op: 'navigate', url: 'https://elsewhere.test/x' });
  let r = replies();
  assert.deepEqual(r[0], { id: 1, ok: true, value: { status: 200, url: 'https://bank.example/orders', headers: { 'content-type': 'text/html' }, html: markup } });
  assert.equal(r[1].error.code, 'host_not_declared');
  // The old document's hosts kept, its agent ended, then the tab's navigation, and the agent (with the page's bridge) in again.
  const order = world.calls.map(named).filter((n) => ['agent:blocked', 'agent:end', 'navigate', 'inject', 'agent:hello', 'agent:document'].includes(n));
  assert.deepEqual(order, ['inject', 'agent:hello', 'agent:blocked', 'agent:end', 'navigate', 'inject', 'agent:hello', 'agent:document']);
  const hellos = world.calls.filter((c) => named(c) === 'agent:hello');
  assert.deepEqual(hellos.map((c) => c[2].page), [['runner/adapters/test.nav.page.js'], ['runner/adapters/test.nav.page.js']]);
  assert.deepEqual(world.calls.find((c) => c[0] === 'navigate'), ['navigate', OWN, 'https://bank.example/orders']);
  await say({ id: 0, op: 'requested', kind: 'navigation', method: 'GET', host: 'bank.example', path: '/orders', status: 200, size: markup.length });
  await say({ id: 0, op: 'done', result: { outcome: 'complete', accounts: [], refusals: [], counts: {} } });
  let got = await report;
  // Both documents' hosts, one entry each, their counts added and times widened.
  const pixel = got.notice.blocked.filter((b) => b.host === 'pixel.test');
  assert.equal(pixel.length, 1);
  assert.deepEqual(got.network.requests.map((q) => [q.kind, q.method, q.host, q.path, q.status, q.size]), [['navigation', 'GET', 'bank.example', '/orders', 200, markup.length]]);

  // Without the capability; a local adapter (its code runs in the tab); a synthetic site's page.
  world = fakes({ bundled });
  ({ say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.plain' } }));
  await say({ id: 1, op: 'navigate', url: 'https://bank.example/orders' });
  assert.equal(replies()[0].error.code, 'capability_missing');
  world.runner.tabClosed(OWN);
  await report;
  world = fakes({ community: { get: async () => ({ manifest: { ...NAV, id: 'local.nav' }, source: 'defineAdapter(() => {})', review: 'local' }) } });
  ({ say, report, replies } = await started(world, { adapter: { kind: 'community', id: 'local.nav' } }));
  await say({ id: 1, op: 'navigate', url: 'https://bank.example/orders' });
  assert.equal(replies()[0].error.code, 'navigate_local');
  world.runner.tabClosed(OWN);
  await report;
  const files = { 'pages/site.json': JSON.stringify({ routes: [{ url: 'https://bank.example/orders', file: 'fetched.html' }, { url: 'https://bank.example/orders', navigation: true, file: 'opened.html' }] }), 'pages/fetched.html': '<p>no links</p>', 'pages/opened.html': '<a href="/o/1">1</a>' };
  world = fakes({ bundled, draft: Draft });
  ({ say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.nav' }, synthetic: Draft.syntheticSite(files, {}) }));
  await say({ id: 1, op: 'navigate', url: 'https://bank.example/orders' });
  await say({ id: 2, op: 'fetch', request: { method: 'GET', url: 'https://bank.example/orders', headers: {}, body: null } });
  r = replies();
  assert.deepEqual([r[0].value.html, Buffer.from(r[1].value.body, 'base64').toString('utf8')], ['<a href="/o/1">1</a>', '<p>no links</p>']);
  assert.equal(world.calls.some((c) => c[0] === 'navigate'), false);
  world.runner.tabClosed(OWN);
  await report;

  // A check run: a robot check on the page opened stops it, nothing opened after it.
  markup = '<div id="px-captcha"></div>';
  documents = 0;
  world = fakes({ bundled, sendAgent, navigate, draft: Draft });
  ({ say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.nav' }, check: true }));
  await say({ id: 1, op: 'navigate', url: 'https://bank.example/orders' });
  await say({ id: 2, op: 'navigate', url: 'https://bank.example/orders' });
  r = replies();
  assert.deepEqual([r[0].error.code, r[1].error.code], ['site_stopped', 'site_stopped']);
  assert.equal(world.calls.filter((c) => c[0] === 'navigate').length, 1);
  await say({ id: 0, op: 'done', result: { outcome: 'failed', accounts: [], refusals: [], counts: {} } });
  got = await report;
  assert.equal(got.stopped, 'robot_check');

  // A page whose old agent is gone already, and one that sent the tab off its hosts: the run ends signed out.
  let tabUrl = 'https://bank.example/accounts';
  world = fakes({ bundled, navigate, tab: async () => ({ url: tabUrl }), sendAgent: async (tabId, m) => (m.ilcontoAgent === 'blocked' ? { ok: false, error: { code: 'not_running', message: 'gone' } } : { ok: true, value: null }) });
  ({ say, report, replies } = await started(world, { adapter: { kind: 'bundled', id: 'test.nav' } }));
  tabUrl = 'https://signin.elsewhere.example/';
  await say({ id: 1, op: 'navigate', url: 'https://bank.example/orders' });
  assert.equal(replies()[0].ok, false);
  await say({ id: 0, op: 'done', result: { outcome: 'failed', reason: 'the adapter stopped: sent away', accounts: [], refusals: [], counts: {} } });
  assert.equal((await report).result.outcome, 'signed_out');
});
