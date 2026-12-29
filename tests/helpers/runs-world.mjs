// Test helper: the runner's runs (runner/runs.js) over fakes of the browser
// and of the realm, for tests/runner-runs.test.mjs and the tests that join a
// run's operations to Il Conto's runtime and an adapter.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { load, port, tick } from './runner.mjs';

export const runs = load('runner/runs.js');
export const captureModule = load('runner/capture.js');
export const guardModule = load('runner/guard.js');
export const runtime = load('tests/helpers/ilconto-runtime.cjs');

export const MANIFEST = {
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
export const PLAIN = { ...rest, id: 'test.plain' };
/** PLAIN with a known blocked host and its note (ADR-1011). */
export const KNOWN = { ...PLAIN, id: 'test.known', known_blocked: [{ host: 'pixel.test', note: 'A synthetic pixel, not needed, blocked' }] };

/** PLAIN with receipts and what Il Conto already has of them (`known`, Il Conto's ADR-1283). */
export const STORE = { ...PLAIN, id: 'test.store', institutions: [{ name: 'Example Store', domain: 'store.example' }, { name: 'Example Outlet', domain: 'outlet.example' }], outputs: ['receipts'], known: ['receipts', 'item_details'] };

export const b64 = (text) => Buffer.from(text).toString('base64');

/** The owned tab a run gets (the person's is 9). */
export const OWN = 50;

/** The guard's split of the page's timing (runner/guard.js) where its own files' domain is `domain` (ADR-1002 decision 29). */
export const split = (domain) => (timing) => {
  const page = Array.isArray(timing) ? timing : [];
  const own = (e) => e.host === domain || e.host.endsWith(`.${domain}`);
  return {
    blocked: page.flatMap((e) => (!own(e) ? [e] : e.count > (e.files || 0) ? [{ ...e, count: e.count - (e.files || 0) }] : [])),
    files: page.filter((e) => own(e) && e.files > 0).map((e) => ({ host: e.host, at: e.at, last: e.last, count: e.files })),
  };
};

export function fakes(over = {}) {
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
export const named = (c) => (c[0] === 'agent' ? `agent:${c[1]}` : c[0]);

/** Starts a run and connects its realm: answers the run, its port, and the report to come. */
export async function started(world, request) {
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
