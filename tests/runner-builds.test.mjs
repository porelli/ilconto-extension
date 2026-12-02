// Building and repairing adapters, the background's side (runner/ai.js,
// runner/seen.js, runner/build-reader.js, runner/builds.js; ADR-1180,
// ADR-1181, ADR-1185): the switch, three builds a day per site, the requests
// a build's tab sends, what it reads there, and the actions the build page
// asks for (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getDomain } from 'tldts';

import { load } from './helpers/runner.mjs';
import { recipeDraft } from './helpers/drafts.mjs';

const Ai = load('runner/ai.js');
const Seen = load('runner/seen.js');
const Reader = load('runner/build-reader.js');
const Builds = load('runner/builds.js');
const Community = load('runner/community.js');
const Draft = load('runner/draft.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');
const I18n = globalThis.IlContoI18n;

function area() {
  const kept = {};
  return { kept, get: async (key) => ({ [key]: kept[key] }), set: async (values) => Object.assign(kept, structuredClone(values)) };
}

test('AI is off until the person turns it on, and only once connected; three builds a day per site', async () => {
  let clock = Date.UTC(2026, 11, 1);
  let connected = false;
  let scopes = ['import:write'];
  const ai = Ai.createAi({ local: area(), now: () => clock, connected: async () => connected, scopes: async () => scopes });
  assert.deepEqual(await ai.state(), { on: false, connected: false, scope: false });
  await assert.rejects(ai.set(true), (e) => e.code === 'not_connected' && /Connect the extension/.test(e.message));
  await assert.rejects(ai.required(), (e) => e.code === 'disabled');
  connected = true;
  assert.deepEqual(await ai.set(true), { on: true, connected: true, scope: false });
  scopes = ['import:write', 'adapters:build'];
  assert.deepEqual(await ai.required(), { on: true, connected: true, scope: true });
  assert.deepEqual(await ai.set(false), { on: false, connected: true, scope: true });
  for (let n = 1; n <= 3; n += 1) assert.equal(await ai.take('bank.example'), n);
  await assert.rejects(ai.take('bank.example'), (e) => e.code === 'site_limit' && /bank\.example had 3 builds today/.test(e.message));
  assert.equal(await ai.take('store.example'), 1);
  assert.equal(await ai.count('bank.example'), 3);
  clock += Ai.DAY_MS;
  assert.equal(await ai.count('bank.example'), 0, 'a day later');
  assert.equal(await ai.take('bank.example'), 1);
  assert.equal(Ai.checkSince(Date.UTC(2026, 11, 1)), '2026-11-03');
  assert.deepEqual([Ai.PACE_MS, Ai.CHECK_WINDOW_DAYS, Ai.SITE_BUILDS_A_DAY], [5000, 28, 3]);
  // A kept list that isn't one counts nothing.
  const odd = area();
  odd.kept[Ai.BUILDS] = { 'bank.example': 'x' };
  assert.equal(await Ai.createAi({ local: odd, now: () => clock, connected: async () => true, scopes: async () => [] }).count('bank.example'), 0);
});

test("a build's tab: its requests recorded while it is watched, the header names only", () => {
  const seen = Seen.createSeen();
  seen.request({ tabId: 1, requestId: 'a', method: 'get', url: 'https://bank.example/accounts' });
  assert.deepEqual(seen.list(1), [], 'not watched');
  seen.watch(1);
  assert.equal(seen.watching(1), true);
  const graphql = new TextEncoder().encode('{"operationName":"Cards","variables":{"id":"SYNTHETIC"}}');
  seen.request({ tabId: 1, requestId: 'a', method: 'post', url: 'https://bank.example/graphql', type: 'xmlhttprequest', requestBody: { raw: [{ bytes: graphql.buffer }] } });
  seen.request({ tabId: 1, requestId: 'b', method: 'POST', url: 'https://bank.example/form', requestBody: { formData: { q: ['one', 'two'] } } });
  seen.request({ tabId: 1, requestId: 'c', method: 'GET', url: 'http://plain.example/' });
  seen.request({ tabId: 1, requestId: 'd', method: 'GET', url: 'https://bank.example/x', requestBody: {} });
  seen.headers({ tabId: 1, requestId: 'a', requestHeaders: [{ name: 'Authorization', value: 'Bearer SYNTHETIC-never-kept' }, { name: 'Accept' }] });
  seen.headers({ tabId: 1, requestId: 'b' });
  seen.headers({ tabId: 1, requestId: 'zz', requestHeaders: [] });
  seen.headers({ tabId: 2, requestId: 'a', requestHeaders: [] });
  const list = seen.list(1);
  assert.deepEqual(list.map((r) => [r.method, r.url, r.type, r.headerNames, r.body]), [
    ['POST', 'https://bank.example/graphql', 'xmlhttprequest', ['authorization', 'accept'], '{"operationName":"Cards","variables":{"id":"SYNTHETIC"}}'],
    ['POST', 'https://bank.example/form', null, [], 'q=one'],
    ['GET', 'https://bank.example/x', null, [], undefined],
  ]);
  assert.equal(JSON.stringify(list).includes('never-kept'), false, 'no header value');
  for (let i = 0; i < Seen.MAX + 5; i += 1) seen.request({ tabId: 1, requestId: `n${i}`, method: 'GET', url: 'https://bank.example/n' });
  assert.equal(seen.list(1).length, Seen.MAX);
  seen.unwatch(1);
  assert.deepEqual(seen.list(1), []);
  assert.equal(Seen.bodyText(null), undefined);
});

test('in the tab: the page as loaded (its storage keys, never their values) and a look as the page sends it', async () => {
  const store = (keys) => ({ length: keys.length, key: (i) => keys[i] });
  const fetched = [];
  const win = {
    location: { href: 'https://bank.example/accounts' },
    document: { documentElement: { outerHTML: '<html><body>Hi</body></html>' } },
    localStorage: store(['eb_session', 'theme']),
    sessionStorage: { get length() { throw new Error('denied'); } },
    performance: { getEntriesByType: () => [{ name: 'https://bank.example/api/a', initiatorType: 'fetch' }, { name: 'https://bank.example/site.css', initiatorType: 'link' }] },
  };
  const reader = Reader.install({
    window: win,
    fetch: async (url, init) => {
      fetched.push([url, init]);
      return { status: 200, url, redirected: false, headers: { get: () => 'text/html' }, text: async () => '<p>ok</p>' };
    },
  });
  assert.deepEqual(reader.read(), { url: 'https://bank.example/accounts', html: '<html><body>Hi</body></html>', storage_keys: ['eb_session', 'theme'], timing: [{ url: 'https://bank.example/api/a' }] });
  assert.deepEqual(await reader.look('https://bank.example/accounts/x'), { status: 200, url: 'https://bank.example/accounts/x', redirected: false, type: 'text/html', text: '<p>ok</p>' });
  assert.deepEqual(fetched[0][1], { method: 'GET', credentials: 'include', redirect: 'follow' });
  // Firefox: the page's own fetch; no timing, no content type.
  const firefox = Reader.install({
    content: { fetch: async (url) => ({ status: 302, url, redirected: true, headers: { get: () => null }, text: async () => '' }) },
    fetch: () => assert.fail('the extension\'s fetch'),
    location: { href: 'https://bank.example/' },
    document: { documentElement: { outerHTML: '' } },
    localStorage: store([]),
    sessionStorage: store(['s']),
  });
  assert.deepEqual(firefox.read().timing, []);
  assert.deepEqual(firefox.read().storage_keys, ['s']);
  assert.equal((await firefox.look('https://bank.example/')).type, '');
  // In a tab, installed once.
  const { inBrowser } = await import('./helpers/runner.mjs');
  const tab = inBrowser(['runner/build-reader.js'], { fetch: async () => null, location: { href: 'https://bank.example/' } });
  const first = tab.__ilcontoBuildReader;
  inBrowser(['runner/build-reader.js'], tab);
  assert.equal(tab.__ilcontoBuildReader, first);
});

/** The background's build actions over fakes. */
function actions(over = {}) {
  const calls = [];
  const local = {};
  const env = {
    ai: { state: async () => ({ on: true }), set: async (on) => ({ on }), required: async () => ({ on: true }), take: async (site) => calls.push(['take', site]) },
    server: {
      buildStart: async (body) => { calls.push(['start', body]); return { id: 'b-1' }; },
      buildStep: async (id, body) => { calls.push(['step', id, body]); return { step: 1 }; },
      buildEnd: async (id) => { calls.push(['end', id]); throw new Error('gone'); },
    },
    seen: Seen.createSeen(),
    runner: { start: async (request) => { calls.push(['run', request]); return over.report || { result: { outcome: 'complete' }, outputs: { accounts: [{ id: 'acct-7' }] }, network: {} }; } },
    community: {
      all: async () => local,
      get: async (id) => local[id],
      keepBuilt: async (...args) => { calls.push(['keepBuilt', ...args]); return { id: args[0].id, waiting: false }; },
      applyUpdate: async (id) => id,
      update: async (id) => ({ id }),
      remove: async (id) => { calls.push(['remove', id]); delete local[id]; },
      keep: async (id, record) => { local[id] = record; },
      // The person's submitted adapters whose official version arrived: runner/community.js's own, over `local`.
      accepted: (...args) => Community.createCommunity({ api: { storage: { local: { get: async (k) => ({ [k]: local }) } } } }).accepted(...args),
    },
    submissions: async () => over.submissions || {},
    catalogue: { allRecipes: async () => ({ 'recipe.other.example': {} }) },
    bundled: async () => ({ 'example.example-bank': { manifest: { id: 'example.example-bank', version: '1.1.0', name: 'Example Bank' } } }),
    draft: Draft,
    runtime,
    recipes: runtime.recipes,
    registrable: (h) => getDomain(h, { allowPrivateDomains: true }),
    tab: async (id) => ({ id, url: id === 9 ? 'http://bank.example/' : 'https://www.bank.example/accounts' }),
    exec: async (tabId, op, arg) => {
      calls.push(['exec', tabId, op, arg]);
      if (op === 'read') return { url: 'https://www.bank.example/accounts', html: '<p>x</p>', storage_keys: ['k'], timing: [{ url: 'https://api.bank.example/a' }, { url: 'https://www.bank.example/seen' }] };
      return { status: 200 };
    },
    details: async (id) => (over.details ? over.details(id) : null),
    lastRun: async () => over.lastRun || null,
    busy: () => over.busy === true,
    now: () => 1,
    ...over.env,
  };
  return { act: Builds.createBuilds(env).actions, calls, env, local };
}

test("the build page's actions: the site's tab, its reads, the endpoint, a site's three builds counted", async () => {
  const { act, calls, env } = actions();
  assert.deepEqual(await act['ai-state'](), { on: true });
  assert.deepEqual(await act['ai-set']({ on: true }), { on: true });
  const opened = await act['build-open']({ tabId: 4 });
  assert.deepEqual(opened, { tabId: 4, url: 'https://www.bank.example/accounts', host: 'www.bank.example', domain: 'bank.example', repair: null });
  assert.equal(env.seen.watching(4), true);
  await assert.rejects(act['build-open']({ tabId: 9 }), (e) => e.code === 'not_https');
  await assert.rejects(Builds.createBuilds({ ...env, tab: async () => { throw new Error('gone'); } }).actions['build-open']({ tabId: 5 }), (e) => e.code === 'not_https');
  env.seen.request({ tabId: 4, requestId: 'r', method: 'GET', url: 'https://www.bank.example/seen' });
  const read = await act['build-read']({ tabId: 4 });
  assert.deepEqual(read.requests.map((r) => r.url), ['https://www.bank.example/seen', 'https://api.bank.example/a']);
  assert.deepEqual(read.hosts, ['www.bank.example', 'api.bank.example']);
  assert.deepEqual(read.storage_keys, ['k']);
  assert.deepEqual(await act['build-look']({ tabId: 4, url: 'https://www.bank.example/x' }), { status: 200 });
  assert.deepEqual(calls.at(-1), ['exec', 4, 'look', 'https://www.bank.example/x']);
  assert.deepEqual(await act['build-start']({ body: { domain: 'bank.example' } }), { id: 'b-1' });
  assert.deepEqual(calls.slice(-2).map((c) => c[0]), ['take', 'start']);
  assert.deepEqual(await act['build-step']({ id: 'b-1', body: { outline: '' } }), { step: 1 });
  assert.equal(await act['build-end']({ tabId: 4, id: 'b-1' }), null, 'whatever the endpoint answers');
  assert.equal(env.seen.watching(4), false);
  assert.equal(await act['build-end']({}), null);
  assert.deepEqual(await act['build-update']({ id: 'x' }), { id: 'x' });
  assert.equal(await act['build-update-approve']({ id: 'x' }), 'x');
});

test("a draft's checks, its check run (read-only, four weeks), its synthetic run, its approval", async () => {
  const { act, calls } = actions();
  const context = { domain: 'bank.example', hosts: ['bank.example'], requests: [], storageKeys: [], description: '', repair: null };
  const checked = await act['build-draft']({ answer: recipeDraft({ over: { id: 'recipe.other.example' } }), context });
  assert.deepEqual(checked.problems, [{ code: 'id_taken', field: 'adapter.json id' }], 'a catalogue recipe\'s id');
  const { draft } = await act['build-draft']({ answer: recipeDraft(), context });
  const check = await act['build-check']({ tabId: 4, draft, since: '2026-11-03' });
  assert.deepEqual([check.ok, check.counts, check.values, check.stopped], [true, { accounts: 1 }, ['acct-7'], null]);
  const run = calls.at(-1)[1];
  assert.deepEqual([run.tabId, run.since, run.check, run.adapter.kind, run.adapter.entry.domain], [4, '2026-11-03', true, 'draft', 'bank.example']);
  const synthetic = await act['build-synthetic']({ tabId: 4, draft });
  assert.equal(synthetic.matches, false);
  const ran = calls.at(-1)[1];
  assert.deepEqual([ran.url, ran.tabId, ran.since, typeof ran.synthetic.respond], ['https://bank.example/accounts', undefined, '2026-01-01', 'function']);
  // A code draft runs on its synthetic site in a copy of the tab, as a local adapter does.
  await act['build-synthetic']({ tabId: 4, draft: { ...draft, target: 'code', source: 'x' } });
  assert.deepEqual([calls.at(-1)[1].tabId, calls.at(-1)[1].adapter.source], [4, 'x']);
  assert.deepEqual(await act['build-install']({ draft, approved: ['bank.example'] }), { id: draft.id, waiting: false });
  assert.equal(calls.at(-1)[4], null);
  const busy = actions({ busy: true });
  await assert.rejects(busy.act['build-check']({ tabId: 4, draft }), (e) => e.code === 'busy');
  await assert.rejects(busy.act['build-synthetic']({ tabId: 4, draft }), (e) => e.code === 'busy');
  await assert.rejects(busy.act['repair-check']({ id: 'x' }), (e) => e.code === 'busy');
});

test("a repair's original sent as it is, with its failure as codes; Il Conto's own fix checked, then chosen (ADR-1181)", async () => {
  const bundled = { id: 'example.example-bank', origin: 'bundled', manifest: { version: '1.0.0', name: 'Example Bank' }, code: { kind: 'adapter', text: 'code' }, json: { text: '{"id":1}' }, kept: null };
  const { act, calls, local } = actions({ details: (id) => (id === 'example.example-bank' ? bundled : id === 'local.mine' ? { ...bundled, origin: 'local', code: { kind: 'recipe', text: '{}' }, json: null, kept: { origin: 'ai', entry: true } } : null), lastRun: { outcome: { outcome: 'site_changed', refusals: [{ code: 'x' }, {}] } } });
  const opened = await act['build-open']({ tabId: 4, repair: 'example.example-bank' });
  assert.deepEqual(opened.repair, { id: 'example.example-bank', origin: 'bundled', version: '1.0.0', name: 'Example Bank', files: [{ path: 'adapter.json', text: '{"id":1}' }, { path: 'adapter.js', text: 'code' }], failure: 'outcome site_changed; refusals x' });
  const mine = await act['build-open']({ tabId: 4, repair: 'local.mine' });
  assert.deepEqual([mine.repair.origin, mine.repair.files[1].path, mine.repair.files[0].text.includes('"version"')], ['ai', 'recipe.json', true]);
  await assert.rejects(act['build-open']({ tabId: 4, repair: 'gone' }), (e) => e.code === 'adapter_unknown');
  const never = actions({ details: () => ({ ...bundled, origin: 'local', kept: {} }), lastRun: { outcome: { outcome: 'failed' } } });
  assert.deepEqual([(await never.act['build-open']({ tabId: 4, repair: 'x' })).repair.origin, (await never.act['build-open']({ tabId: 4, repair: 'x' })).repair.failure], ['local', 'outcome failed; refusals none']);
  assert.equal((await actions({ details: () => bundled }).act['build-open']({ tabId: 4, repair: 'x' })).repair.failure, 'outcome unknown');
  // The fix's check, then the person's choice.
  await assert.rejects(act['repair-check']({ id: 'local.example-bank' }), (e) => e.code === 'adapter_unknown');
  local['local.example-bank'] = { manifest: {}, json: '{}', source: 'src', site: { 'pages/a.html': 'a' }, repairs: { id: 'example.example-bank', version: '1.0.0', origin: 'bundled' } };
  local['local.lost'] = { repairs: { id: 'gone.adapter' } };
  await assert.rejects(act['repair-check']({ id: 'local.lost' }), (e) => e.code === 'adapter_unknown');
  const fix = await act['repair-check']({ id: 'local.example-bank', tabId: 4, since: '2026-11-03' });
  assert.equal(fix.ok, true);
  assert.deepEqual(calls.at(-1)[1], { tabId: 4, adapter: { kind: 'bundled', id: 'example.example-bank' }, since: '2026-11-03', check: true });
  assert.deepEqual(await act['repair-choose']({ id: 'local.example-bank', keep: 'repair' }), { removed: false });
  assert.equal(local['local.example-bank'].repairs.kept_over, '1.1.0');
  assert.deepEqual(await act['repair-choose']({ id: 'local.example-bank', keep: 'official' }), { removed: true, files: { 'pages/a.html': 'a' }, adapter: { 'adapter.json': '{}', 'adapter.js': 'src' } });
  assert.equal(local['local.example-bank'], undefined);
  local['local.recipe'] = { json: '{}', entry: { recipe: '{"version":1}' }, repairs: { id: 'example.example-bank' } };
  assert.deepEqual((await act['repair-choose']({ id: 'local.recipe', keep: 'official' })).adapter, { 'adapter.json': '{}', 'recipe.json': '{"version":1}' });
  await assert.rejects(act['repair-choose']({ id: 'nothing' }), (e) => e.code === 'adapter_unknown');
  assert.equal(I18n.word('en', I18n.coded('error_no_adapter')).length > 0, true);
});

test("Il Conto's own version of what the person submitted, bundled or added from its catalogue: checked on the page, then chosen (ADR-1183 decision 6)", async () => {
  const submissions = { 'local.example-bank-code': { id: 'example.example-bank', version: '0.1.0' }, 'local.store': { id: 'ilconto.store', version: '0.1.0' } };
  const { act, calls, local } = actions({ submissions });
  local['local.example-bank-code'] = { manifest: { name: 'Example Bank (AI code)' }, json: '{}', source: 'src', site: {} };
  local['local.store'] = { manifest: { name: 'Store (AI)' }, json: '{}', source: 's', site: {} };
  // Bundled in this build: its check runs the bundled one.
  await act['repair-check']({ id: 'local.example-bank-code', tabId: 4, since: '2026-11-03' });
  assert.deepEqual(calls.at(-1)[1], { tabId: 4, adapter: { kind: 'bundled', id: 'example.example-bank' }, since: '2026-11-03', check: true });
  // Not arrived yet: nothing to check or choose.
  await assert.rejects(act['repair-check']({ id: 'local.store', tabId: 4 }), (e) => e.code === 'adapter_unknown');
  // Added from Il Conto's own catalogue: its check runs that one; someone's repository's never counts.
  local['ilconto.store'] = { manifest: { name: 'Store', version: '1.0.0' }, origin: 'catalogue', catalogue: { official: false } };
  await assert.rejects(act['repair-check']({ id: 'local.store', tabId: 4 }), (e) => e.code === 'adapter_unknown');
  local['ilconto.store'].catalogue.official = true;
  await act['repair-check']({ id: 'local.store', tabId: 4, since: '2026-11-03' });
  assert.deepEqual(calls.at(-1)[1].adapter, { kind: 'community', id: 'ilconto.store' });
  // Kept over that version: asked no more until another arrives.
  assert.deepEqual(await act['repair-choose']({ id: 'local.store', keep: 'repair' }), { removed: false });
  assert.deepEqual(local['local.store'].accepted, { id: 'ilconto.store', kept_over: 'catalogue 1.0.0' });
  await assert.rejects(act['repair-check']({ id: 'local.store', tabId: 4 }), (e) => e.code === 'adapter_unknown');
  local['ilconto.store'].manifest.version = '1.0.1';
  await act['repair-check']({ id: 'local.store', tabId: 4 });
  // Switched: the person's copy goes, its files answered for the zip.
  assert.deepEqual(await act['repair-choose']({ id: 'local.example-bank-code', keep: 'official' }), { removed: true, files: {}, adapter: { 'adapter.json': '{}', 'adapter.js': 'src' } });
  assert.equal(local['local.example-bank-code'], undefined);
});
