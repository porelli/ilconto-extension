// The worlds an adapter's code runs in: the realm page (runner/realm.js) and,
// for a local adapter, the user-script world (runner/user-world.js) and
// Firefox's user-script API script (runner/user-script-api.js). This file's
// process locks its realm (SES), as the realm page does.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { event, inBrowser, load, plain, port, ROOT, tick } from './helpers/runner.mjs';
import { wrap } from '../scripts/build-adapters.mjs';

vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'vendor/ilconto/adapter-runtime.js'), 'utf8'));
const realm = load('runner/realm.js');
const userWorld = load('runner/user-world.js');
const scopes = load('runner/scope.js');
const hosts = load('runner/host.js');

const MANIFEST = {
  manifest_version: 1,
  id: 'test.realm',
  name: 'Test',
  version: '1.0.0',
  license: 'MIT',
  maintainer: { name: 'Il Conto contributors' },
  institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
  hosts: ['bank.example'],
  outputs: ['accounts'],
  capabilities: { page_script: true, read_storage: { keys: ['k'] }, read_cookie: { names: ['csrftoken'] }, capture_header: { headers: ['authorization'], hosts: ['bank.example'] }, download: true },
};

// The realm's global: this process's, with the realm page's few things.
const files = new Map();
Object.assign(globalThis, {
  IlContoScope: scopes,
  IlContoHost: hosts,
  document: {
    head: {
      appendChild(script) {
        setTimeout(() => {
          const code = files.get(script.src);
          if (code === undefined) {
            script.onerror();
            return;
          }
          vm.runInThisContext(code);
          script.onload();
        });
      },
    },
    createElement: () => ({}),
  },
});
const file = (name, source, raw = false) => {
  files.set(`../runner/adapters/${name}.js`, raw ? source : wrap(source, name));
  return `runner/adapters/${name}.js`;
};

/** A Host that answers from `answers` (op -> value) and keeps what it was told. */
function fakeHost(answers = {}) {
  const told = [];
  return {
    told,
    host: {
      network: { fetch: async () => answers.fetch, captured: async () => 'Bearer t', download: async () => ({ name: 'a.pdf', mediaType: 'application/pdf', bytes: new Uint8Array([1]) }) },
      page: { run: async () => 'from the page' },
      storage: { get: async () => 'v' },
      cookies: { get: async (name) => (name === 'csrftoken' ? 'csrf-SYNTHETIC-cookie-0042' : null) },
      sink: { output: async (kind, items) => told.push(['output', kind, items]), file: async () => {}, progress: (p) => told.push(['progress', p]), log: (l) => told.push(['log', l]) },
    },
  };
}

test('the realm runs a wrapped adapter with the runtime, in its scope only', async () => {
  const source = `defineAdapter(async (ctx) => {
    ctx.log([typeof document, typeof chrome, typeof fetch, typeof URL, new Date().toISOString().slice(0, 4)].join(' '));
    await ctx.output.accounts([{ account_id: 'a', institution_name: 'B', source: 's', name: 'n', currency: 'CAD', kind: 'chequing' }]);
  });`;
  const { host, told } = fakeHost();
  const result = await realm.start(globalThis, { manifest: MANIFEST, file: file('ok', source), options: { since: '2026-01-01' }, clock: { now: Date.parse('2001-05-05T00:00:00Z') } }, host);
  assert.equal(result.outcome, 'complete', JSON.stringify(result));
  assert.deepEqual(plain(told[0]), ['log', 'undefined undefined undefined function 2001']);
  assert.equal(told[1][1], 'accounts');
});

test('the realm runs the recipe runner with its recipe', async () => {
  const runner = `defineAdapter((ctx) => { ctx.log(ILCONTO_RECIPE + ' ' + typeof WebAssembly + ' ' + typeof setTimeout); });`;
  const { host, told } = fakeHost();
  const result = await realm.start(globalThis, { manifest: MANIFEST, file: file('recipe-runner', runner), recipe: '{"r":1}' }, host);
  assert.equal(result.outcome, 'complete');
  assert.deepEqual(plain(told), [['log', '{"r":1} object function']]);
});

test('the realm refuses what isn\'t a wrapped adapter of the extension', async () => {
  const { host } = fakeHost();
  const fails = async (message) => (await realm.start(globalThis, { manifest: MANIFEST, ...message }, host)).reason;
  assert.match(await fails({ file: '../background/background.js' }), /isn't an adapter file of the extension/);
  assert.match(await fails({ file: 'runner/adapters/missing.js' }), /didn't load/);
  assert.match(await fails({ file: file('twice', '__ilcontoAdapterFile(() => {}); __ilcontoAdapterFile(() => {});', true) }), /isn't a wrapped adapter/);
  assert.match(await fails({ file: file('throws', 'throw new Error("at load")') }), /adapter.js stopped as it loaded: at load/);
  assert.match(await fails({ file: file('none', '1;') }), /stopped as it loaded: adapter.js must call defineAdapter once/);
  assert.match((await realm.start(globalThis, { manifest: { id: 'x' }, file: 'runner/adapters/ok.js' }, host)).reason, /invalid adapter.json/);
});

test("what the extension adds to a bundled adapter's ctx (ctx.extension, ADR-1002 decision 41): a pause, what it kept, and keeping", async () => {
  const source = `defineAdapter(async (ctx) => {
    const e = ctx.extension;
    await e.wait(-5);
    await e.wait('soon');
    ctx.log([typeof e.wait, Object.isFrozen(e), Object.isFrozen(e.kept), Object.isFrozen(e.kept.subcent), e.kept.subcent['a EUR']].join(' '));
    try { e.kept.through = 'x'; } catch (error) { ctx.log(error.name); }
    await e.keep({ through: '2026-11-20', subcent: { 'a EUR': 3 } });
    for (const bad of [undefined, 1n]) {
      try { await e.keep(bad); } catch (error) { ctx.log(error.message); }
    }
    const token = await ctx.cookies.get('csrftoken');
    try { await e.keep({ token }); } catch (error) { ctx.log(error.message); }
  });`;
  const { host, told } = fakeHost();
  const kept = [];
  host.keep = async (value) => { kept.push(value); };
  const result = await realm.start(globalThis, { manifest: MANIFEST, file: file('extension', source), options: { kept: { through: '2026-11-19', subcent: { 'a EUR': 2 } } } }, host);
  assert.equal(result.outcome, 'complete', JSON.stringify(result));
  assert.deepEqual(plain(told.filter((t) => t[0] === 'log').map((t) => t[1])), [
    'function true true true 2',
    'TypeError',
    'ctx.extension.keep keeps JSON',
    'ctx.extension.keep keeps JSON',
    'ctx.extension.keep would keep a token the adapter read',
  ]);
  assert.deepEqual(plain(kept), [{ through: '2026-11-20', subcent: { 'a EUR': 3 } }]);
  // Nothing kept before: undefined; the pause never longer than a minute.
  const later = [];
  const root = { setTimeout: (fn, ms) => { later.push(ms); fn(); } };
  const e = realm.extensionOf(root, {}, undefined, () => false);
  assert.equal(e.kept, undefined);
  await e.wait(10 * 60_000);
  assert.deepEqual(later, [realm.MAX_WAIT_MS]);
  // The host's keep goes to the background as its own operation.
  const posted = [];
  const made = hosts.createHost((m) => posted.push(m));
  const asked = made.host.keep({ a: 1 });
  made.answer({ id: posted[0].id, ok: true, value: null });
  await asked;
  assert.deepEqual(posted, [{ value: { a: 1 }, id: 1, op: 'keep' }]);
  const cached = made.host.cache({ b: 2 });
  made.answer({ id: posted[1].id, ok: true, value: null });
  await cached;
  assert.deepEqual(posted[1], { value: { b: 2 }, id: 2, op: 'cache' });
});

test("what the adapter caches of its site's answers (ctx.extension.cache, ADR-1002 decision 41 as amended 2026-12-27): given frozen, cached as JSON with no token", async () => {
  const source = `defineAdapter(async (ctx) => {
    const e = ctx.extension;
    ctx.log([Object.isFrozen(e.cached), Object.isFrozen(e.cached.found), e.cached.found.a, e.kept === undefined].join(' '));
    await e.cache({ found: { a: 2 } });
    try { await e.cache(undefined); } catch (error) { ctx.log(error.message); }
    const token = await ctx.cookies.get('csrftoken');
    try { await e.cache({ token }); } catch (error) { ctx.log(error.message); }
  });`;
  const { host, told } = fakeHost();
  const cached = [];
  host.cache = async (value) => { cached.push(value); };
  const result = await realm.start(globalThis, { manifest: MANIFEST, file: file('cache', source), options: { cached: { found: { a: 1 } } } }, host);
  assert.equal(result.outcome, 'complete', JSON.stringify(result));
  assert.deepEqual(plain(told.filter((t) => t[0] === 'log').map((t) => t[1])), [
    'true true 1 true',
    'ctx.extension.cache keeps JSON',
    'ctx.extension.cache would keep a token the adapter read',
  ]);
  assert.deepEqual(plain(cached), [{ found: { a: 2 } }]);
  assert.equal(realm.extensionOf({ setTimeout }, {}, undefined, () => false).cached, undefined);
});

test("what the run's Il Conto takes that an adapter reads more for (ctx.extension.takes, ADR-1002 decision 41 as amended 2026-12-27): given frozen, undefined without", async () => {
  const source = `defineAdapter(async (ctx) => {
    const t = ctx.extension.takes;
    ctx.log(t === undefined ? 'none' : [Object.isFrozen(t), t.join(',')].join(' '));
  });`;
  const logs = async (options) => {
    const { host, told } = fakeHost();
    const result = await realm.start(globalThis, { manifest: MANIFEST, file: file('takes', source), options }, host);
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    return plain(told.filter((t) => t[0] === 'log').map((t) => t[1]));
  };
  assert.deepEqual(await logs({ takes: ['receipts.store_document'] }), ['true receipts.store_document']);
  assert.deepEqual(await logs({}), ['none']);
});

test("the page the run started on (ctx.extension.startedOn, 2026-12-31): its host and path, frozen, undefined without", async () => {
  const source = `defineAdapter(async (ctx) => {
    const p = ctx.extension.startedOn;
    ctx.log(p === undefined ? 'none' : [Object.isFrozen(p), p.host, p.path, Object.keys(p).join(',')].join(' '));
  });`;
  const logs = async (options) => {
    const { host, told } = fakeHost();
    const result = await realm.start(globalThis, { manifest: MANIFEST, file: file('started-on', source), options }, host);
    assert.equal(result.outcome, 'complete', JSON.stringify(result));
    return plain(told.filter((t) => t[0] === 'log').map((t) => t[1]));
  };
  assert.deepEqual(await logs({ startedOn: { host: 'bank.example', path: '/waw/webui/acct/', query: 'x' } }), ['true bank.example /waw/webui/acct/ host,path']);
  assert.deepEqual(await logs({}), ['none']);
});

test("a GET the adapter asks to stay on its hosts (ctx.extension.stay, 2026-12-28): the next fetch of its URL only, a redirect off them failing it alone", async () => {
  const source = `defineAdapter(async (ctx) => {
    ctx.extension.stay('https://bank.example/i.pdf?n=1');
    try { await ctx.fetch('https://bank.example/i.pdf?n=1'); } catch (error) { ctx.log([error.code, error.host].join(' ')); }
    await ctx.fetch('https://bank.example/i.pdf?n=1');
    try { ctx.extension.stay('not a url'); } catch (error) { ctx.log(error.name); }
  });`;
  const { host, told } = fakeHost();
  const asked = [];
  host.network.fetch = async (request) => {
    asked.push(request.stay === true);
    if (request.stay === true) throw new hosts.RunnerRefused('redirected_away', "redirected to x.example, a host the adapter doesn't declare", 'x.example');
    return { status: 200, url: request.url, headers: {}, body: new Uint8Array() };
  };
  const result = await realm.start(globalThis, { manifest: MANIFEST, file: file('stay', source) }, host);
  assert.equal(result.outcome, 'complete', JSON.stringify(result));
  assert.deepEqual(plain(told.filter((t) => t[0] === 'log').map((t) => t[1])), ['redirected_away x.example', 'TypeError']);
  // Once only.
  assert.deepEqual(asked, [true, false]);
  // The Host sends it, and takes the host back.
  const posted = [];
  const made = hosts.createHost((m) => posted.push(m));
  const sent = made.host.network.fetch({ method: 'GET', url: 'https://bank.example/i.pdf', headers: {}, stay: true });
  assert.equal(posted[0].request.stay, true);
  made.answer({ id: 1, ok: false, error: { code: 'redirected_away', message: 'm', host: 'x.example' } });
  await assert.rejects(sent, (e) => e.code === 'redirected_away' && e.host === 'x.example');
});

test("a local adapter's run: the realm holds ctx and answers the world's calls", async () => {
  const posted = [];
  const relayed = realm.relay((m) => posted.push(m), hosts.toBase64);
  const fetched = new TextEncoder().encode('{"ok":true}');
  const { host, told } = fakeHost({ fetch: { status: 200, url: 'https://bank.example/a', headers: {}, body: fetched } });
  const ran = realm.start(globalThis, { manifest: MANIFEST, relay: true }, host, relayed);
  await tick();
  assert.deepEqual(posted, [{ id: 0, op: 'ready' }]);
  const call = async (id, method, args) => {
    await relayed.call({ op: 'call', id, method, args });
    return posted.at(-1);
  };
  const r = await call(1, 'fetch', ['https://bank.example/a', null]);
  assert.deepEqual(plain(r), { op: 'called', id: 1, ok: true, value: { status: 200, ok: true, url: 'https://bank.example/a', headers: {}, body: hosts.toBase64(fetched) } });
  assert.equal((await call(2, 'page', ['() => 1'])).value, 'from the page');
  assert.equal((await call(3, 'storage.get', ['k'])).value, 'v');
  assert.equal((await call(4, 'headers.captured', ['authorization'])).value, 'Bearer t');
  assert.equal((await call(11, 'cookies.get', ['csrftoken'])).value, 'csrf-SYNTHETIC-cookie-0042');
  assert.equal((await call(5, 'download', ['https://bank.example/a.pdf', null])).value.name, 'a.pdf');
  const refused = await call(6, 'storage.get', ['other']);
  assert.deepEqual(plain(refused.error), { name: 'Refused', code: 'storage_key_not_declared', message: 'storage key other isn\'t declared' });
  assert.equal((await call(7, 'output', ['grants', []])).error.message, "grants isn't one of the manifest's outputs");
  assert.equal((await call(8, 'output', ['toString', []])).error.message, "toString isn't an output");
  assert.equal((await call(9, 'nonsense', [])).error.message, "nonsense isn't on ctx");
  assert.equal((await call(10, 'output', ['accounts', [{ account_id: 'a', institution_name: 'B', source: 's', name: 'n', currency: 'CAD', kind: 'chequing' }]])).value, null);
  const before = posted.length;
  await relayed.call({ op: 'call', id: 0, method: 'log', args: ['told'] });
  await relayed.call({ op: 'call', id: 0, method: 'progress', args: [{ done: 1 }] });
  await relayed.call({ op: 'call', id: 0, method: 'accountFailed', args: ['a', 'gone'] });
  await relayed.call({ op: 'call', id: 0, method: 'status', args: ['partial', { reason: 'some' }] });
  assert.equal(posted.length, before);
  relayed.end({ op: 'end' });
  const result = await ran;
  assert.equal(result.outcome, 'failed');
  assert.equal(result.reason, 'storage_key_not_declared');
  assert.deepEqual(plain(told.filter((t) => t[0] !== 'output')), [['log', 'told'], ['progress', { done: 1 }]]);
});

test("a local adapter's code that throws ends its run as the runtime ends an adapter that throws", async () => {
  const relayed = realm.relay(() => {}, hosts.toBase64);
  const ran = realm.start(globalThis, { manifest: MANIFEST, relay: true }, fakeHost().host, relayed);
  await tick();
  relayed.end({ op: 'end', error: 'it broke' });
  assert.equal((await ran).reason, 'the adapter stopped: it broke');
});

test('the realm page connects to the background and runs the one start it sends', async () => {
  const p = port('ilconto-realm');
  const ctx = inBrowser(['runner/scope.js', 'runner/host.js', 'runner/realm.js'], {
    chrome: { runtime: { connect: () => p } },
    IlContoAdapterRuntime: { readManifest: (m) => m, runAdapter: async () => ({ outcome: 'complete' }), Secrets: class {}, credentialKey: () => false, writeRules: () => [] },
  });
  assert.equal(typeof ctx.IlContoHost.createHost, 'function');
  p.onMessage.fire(JSON.stringify({ op: 'start', manifest: MANIFEST, relay: true }));
  await tick();
  p.onMessage.fire(JSON.stringify({ op: 'start', manifest: MANIFEST, relay: true }));
  p.onMessage.fire(JSON.stringify({ op: 'call', id: 0, method: 'log', args: ['x'] }));
  p.onMessage.fire(JSON.stringify({ op: 'end' }));
  p.onMessage.fire(JSON.stringify({ id: 5, ok: true, value: null }));
  await tick();
  assert.deepEqual(p.posted.map((t) => JSON.parse(t)), [{ result: { outcome: 'complete' }, id: 0, op: 'done' }]);
});

// The user-script world: this realm is locked already; a world locks itself once.
const worldRoot = Object.assign(Object.create(globalThis), { lockdown: () => {} });

function channel() {
  const sent = [];
  let listener = null;
  return {
    sent,
    channel: { post: (text) => sent.push(JSON.parse(text)), listen: (fn) => { listener = fn; } },
    receive: (message) => listener(JSON.stringify(message)),
  };
}

test("a local adapter's code runs in a compartment, its every ctx call sent as a call", async () => {
  const c = channel();
  userWorld.serve(worldRoot, c.channel);
  c.receive({ op: 'called', id: 1, ok: true, value: null }); // before any call: dropped
  const source = `defineAdapter(async (ctx) => {
    ctx.log([typeof document, typeof window, typeof fetch, typeof localStorage, typeof chrome, typeof URL, typeof Date.now()].join(' '));
    const r = await ctx.fetch('https://bank.example/a');
    ctx.log(r.status + ' ' + r.ok + ' ' + r.text() + ' ' + r.json().n + ' ' + r.bytes().length + ' ' + ctx.manifest.id + ' ' + ctx.since);
    await ctx.fetch('https://bank.example/b', { method: 'POST', body: { q: 1 } });
    ctx.log(await ctx.page.run(() => 1, 2));
    ctx.log(await ctx.storage.get('k'));
    ctx.log(await ctx.cookies.get('csrftoken'));
    ctx.log(await ctx.headers.captured('authorization'));
    ctx.log(await ctx.headers.captured('authorization', 'bank.example'));
    await ctx.download('https://bank.example/s.pdf');
    await ctx.download('https://bank.example/s.pdf', { name: 'x.pdf' });
    await ctx.output.accounts([{ a: 1 }]);
    ctx.progress({ done: 1 });
    ctx.status('complete');
    ctx.status('partial', { reason: 'r' });
    ctx.accountFailed('a', 'gone');
    try { await ctx.storage.get('nope'); } catch (e) { ctx.log(e.name + ' ' + e.code + ' ' + e.message); }
    try { await ctx.storage.get('plain'); } catch (e) { ctx.log(e.name + ' ' + String(e.code)); }
  });`;
  c.receive({ op: 'start', manifest: MANIFEST, source, since: '2026-01-01' });
  c.receive({ op: 'start', manifest: MANIFEST, source: 'defineAdapter(() => {})' }); // once
  const answers = [
    { status: 200, ok: true, url: 'https://bank.example/a', headers: {}, body: Buffer.from('{"n":7}').toString('base64') },
    { status: 200, ok: true, url: 'https://bank.example/b', headers: {}, body: '' },
    'paged', 'stored', 'cookie', 'Bearer a', 'Bearer b', { id: 'file-1' }, { id: 'file-2' }, null,
  ];
  for (let i = 0; i < 40 && c.sent.at(-1).op !== 'end'; i += 1) {
    await tick();
    const asked = c.sent.filter((m) => m.op === 'call' && m.id > 0 && !m.answered);
    for (const m of asked) {
      m.answered = true;
      if (m.method === 'storage.get' && m.args[0] === 'nope') c.receive({ op: 'called', id: m.id, ok: false, error: { name: 'Refused', code: 'storage_key_not_declared', message: 'no' } });
      else if (m.method === 'storage.get' && m.args[0] === 'plain') c.receive({ op: 'called', id: m.id, ok: false, error: { message: 'plain' } });
      else c.receive({ op: 'called', id: m.id, ok: true, value: answers.shift() });
    }
  }
  const calls = c.sent.filter((m) => m.op === 'call').map((m) => [m.method, m.args]);
  assert.deepEqual(calls[0], ['log', ['undefined undefined undefined undefined undefined function number']]);
  assert.deepEqual(calls[1], ['fetch', ['https://bank.example/a', null]]);
  assert.deepEqual(calls[2], ['log', ['200 true {"n":7} 7 7 test.realm 2026-01-01']]);
  assert.deepEqual(calls[3], ['fetch', ['https://bank.example/b', { method: 'POST', body: { q: 1 } }]]);
  assert.deepEqual(calls[4], ['page', ['() => 1', 2]]);
  assert.deepEqual(calls.map((x) => x[0]).slice(5), ['log', 'storage.get', 'log', 'cookies.get', 'log', 'headers.captured', 'log', 'headers.captured', 'log', 'download', 'download', 'output', 'progress', 'status', 'status', 'accountFailed', 'storage.get', 'log', 'storage.get', 'log']);
  assert.deepEqual(calls.find((x) => x[0] === 'headers.captured' && x[1].length === 2), ['headers.captured', ['authorization', 'bank.example']]);
  assert.deepEqual(calls.filter((x) => x[0] === 'status'), [['status', ['complete']], ['status', ['partial', { reason: 'r' }]]]);
  assert.deepEqual(calls.at(-3), ['log', ['Refused storage_key_not_declared no']]);
  assert.deepEqual(calls.at(-1), ['log', ['Error undefined']]);
  assert.deepEqual(c.sent.at(-1), { op: 'end' });
});

test("a local adapter's ctx names a capture path and saves files from bytes (ADR-1009), as calls the realm relays", async () => {
  const c = channel();
  userWorld.serve(worldRoot, c.channel);
  const source = `defineAdapter(async (ctx) => {
    await ctx.headers.captured('authorization', undefined, '/graphql');
    await ctx.headers.captured('authorization', 'bank.example', '/rest/');
    await ctx.saveFile({ name: 'a.pdf', media_type: 'application/pdf', bytes: new Uint8Array([37, 80]) });
    await ctx.saveFile({ name: 'b.pdf', media_type: 'application/pdf', base64: 'JVA=' });
    await ctx.saveFile({ name: 'c.pdf', media_type: 'application/pdf', bytes: [1, 2] });
  });`;
  c.receive({ op: 'start', manifest: MANIFEST, source });
  for (let i = 0; i < 40 && c.sent.at(-1).op !== 'end'; i += 1) {
    await tick();
    for (const m of c.sent.filter((x) => x.op === 'call' && x.id > 0 && !x.answered)) {
      m.answered = true;
      c.receive({ op: 'called', id: m.id, ok: true, value: null });
    }
  }
  const calls = c.sent.filter((m) => m.op === 'call').map((m) => [m.method, m.args]);
  assert.deepEqual(plain(calls), [
    ['headers.captured', ['authorization', null, '/graphql']],
    ['headers.captured', ['authorization', 'bank.example', '/rest/']],
    ['saveFile', [{ name: 'a.pdf', media_type: 'application/pdf', bytes: [37, 80] }]],
    ['saveFile', [{ name: 'b.pdf', media_type: 'application/pdf', base64: 'JVA=' }]],
    ['saveFile', [{ name: 'c.pdf', media_type: 'application/pdf', bytes: [1, 2] }]],
  ]);
  // The realm gives them to its ctx: a path to captured, the file to saveFile.
  const seen = [];
  const relayed = realm.relay(() => {}, hosts.toBase64);
  const ctx = { headers: { captured: async (...args) => { seen.push(['captured', ...args]); return 'Bearer p'; } }, saveFile: async (init) => { seen.push(['saveFile', init]); return { id: 'file-1' }; } };
  relayed.run(ctx);
  await relayed.call({ op: 'call', id: 1, method: 'headers.captured', args: ['authorization', null, '/graphql'] });
  await relayed.call({ op: 'call', id: 2, method: 'saveFile', args: [{ name: 'a.pdf', media_type: 'application/pdf', bytes: [37, 80] }] });
  assert.deepEqual(seen, [['captured', 'authorization', undefined, '/graphql'], ['saveFile', { name: 'a.pdf', media_type: 'application/pdf', bytes: [37, 80] }]]);
});

test("a local adapter's ctx.pdf.read is there only with the pdf capability, a call the realm relays to its ctx.pdf", async () => {
  const source = `defineAdapter(async (ctx) => {
    ctx.log(typeof ctx.pdf);
    if (ctx.pdf) {
      await ctx.pdf.read({ id: 'file-1', name: 's.pdf' }, { layout: 'cells' });
      await ctx.pdf.read({ id: 'file-1' });
    }
  });`;
  const calls = [];
  for (const manifest of [MANIFEST, { ...MANIFEST, capabilities: { ...MANIFEST.capabilities, pdf: true } }]) {
    const c = channel();
    userWorld.serve(worldRoot, c.channel);
    c.receive({ op: 'start', manifest, source });
    for (let i = 0; i < 40 && c.sent.at(-1).op !== 'end'; i += 1) {
      await tick();
      for (const m of c.sent.filter((x) => x.op === 'call' && x.id > 0 && !x.answered)) {
        m.answered = true;
        c.receive({ op: 'called', id: m.id, ok: true, value: { pages: [] } });
      }
    }
    calls.push(plain(c.sent.filter((m) => m.op === 'call').map((m) => [m.method, m.args])));
  }
  assert.deepEqual(calls, [
    [['log', ['undefined']]],
    [['log', ['object']], ['pdf.read', [{ id: 'file-1', name: 's.pdf' }, { layout: 'cells' }]], ['pdf.read', [{ id: 'file-1' }, null]]],
  ]);
  // The realm gives the call to its ctx.pdf (options left out as undefined), or refuses it without one.
  const posted = [];
  const relayed = realm.relay((m) => posted.push(m), hosts.toBase64);
  const seen = [];
  relayed.run({ pdf: { read: async (...args) => { seen.push(args); return { pages: [{ page: 1, lines: ['x'] }] }; } } });
  await relayed.call({ op: 'call', id: 1, method: 'pdf.read', args: [{ id: 'file-1' }, null] });
  assert.deepEqual(seen, [[{ id: 'file-1' }, undefined]]);
  assert.deepEqual(plain(posted.at(-1)), { op: 'called', id: 1, ok: true, value: { pages: [{ page: 1, lines: ['x'] }] } });
  const without = realm.relay((m) => posted.push(m), hosts.toBase64);
  without.run({});
  await without.call({ op: 'call', id: 2, method: 'pdf.read', args: [{ id: 'file-1' }, { layout: 'lines' }] });
  assert.deepEqual(plain(posted.at(-1).error), { name: 'Error', code: 'capability_missing', message: 'ctx.pdf.read needs the pdf capability' });
});

test("a local adapter's ctx.known (Il Conto's ADR-1283): a Map by id in its world, the realm's runtime answering from what Il Conto told the run", async () => {
  const source = `defineAdapter(async (ctx) => {
    const receipts = await ctx.known.receipts('store.example');
    const items = await ctx.known.items();
    ctx.log([receipts instanceof Map, receipts.size, receipts.get('R-1').complete, receipts.has('R-9'), items.get('A1').department].join(' '));
  });`;
  const c = channel();
  userWorld.serve(worldRoot, c.channel);
  c.receive({ op: 'start', manifest: MANIFEST, source });
  const answers = { 'known.receipts': [['R-1', { store: 'store.example', complete: true, imported_at: 't' }]], 'known.items': [['A1', { store: 'store.example', department: true }]] };
  for (let i = 0; i < 40 && c.sent.at(-1).op !== 'end'; i += 1) {
    await tick();
    for (const m of c.sent.filter((x) => x.op === 'call' && x.id > 0 && !x.answered)) {
      m.answered = true;
      c.receive({ op: 'called', id: m.id, ok: true, value: answers[m.method] });
    }
  }
  assert.deepEqual(plain(c.sent.filter((m) => m.op === 'call').map((m) => [m.method, m.args])), [
    ['known.receipts', ['store.example']], ['known.items', []], ['log', ['true 1 true false true']],
  ]);
  // The realm relays both to the runtime's ctx.known, whose Maps go back as entries.
  const knowing = { ...MANIFEST, outputs: ['receipts'], known: ['receipts', 'item_details'] };
  const posted = [];
  const relayed = realm.relay((m) => posted.push(m), hosts.toBase64);
  const { host } = fakeHost();
  const asked = [];
  host.known = { get: async (kinds) => {
    asked.push(kinds);
    return { receipts: [{ store: 'store.example', id: 'R-1', complete: true, imported_at: 't' }, { store: 'outlet.example', id: 'R-2', complete: false, imported_at: 't' }], item_details: [{ store: 'store.example', code: 'A1', department: true, seller: false, picture: false, since: 't' }] };
  } };
  const ran = realm.start(globalThis, { manifest: knowing, relay: true }, host, relayed);
  await tick();
  await relayed.call({ op: 'call', id: 1, method: 'known.receipts', args: ['store.example'] });
  assert.deepEqual(plain(posted.at(-1)), { op: 'called', id: 1, ok: true, value: [['R-1', { store: 'store.example', complete: true, imported_at: 't' }]] });
  await relayed.call({ op: 'call', id: 2, method: 'known.items', args: [null] });
  assert.deepEqual(plain(posted.at(-1).value), [['A1', { store: 'store.example', department: true, seller: false, picture: false, since: 't' }]]);
  assert.deepEqual(plain(asked), [['receipts', 'item_details']], 'asked once a run');
  relayed.end({ op: 'end' });
  assert.equal((await ran).outcome, 'complete');
  // The runtime refuses a kind the manifest doesn't declare.
  const undeclared = realm.relay((m) => posted.push(m), hosts.toBase64);
  const run2 = realm.start(globalThis, { manifest: MANIFEST, relay: true }, fakeHost().host, undeclared);
  await tick();
  await undeclared.call({ op: 'call', id: 3, method: 'known.receipts', args: [] });
  assert.equal(posted.at(-1).error.code, 'known_not_declared');
  undeclared.end({ op: 'end' });
  await run2;
});

test("a local adapter's code that throws, or defines no adapter, tells its end with why", async () => {
  for (const [source, why] of [
    ['defineAdapter(() => { throw new Error("broke"); })', 'broke'],
    ['1;', 'adapter.js must call defineAdapter once, with a function'],
    ['defineAdapter(() => { throw { get message() { throw 1; } }; })', "(its message couldn't be read)"],
  ]) {
    const c = channel();
    userWorld.serve(worldRoot, c.channel);
    c.receive({ op: 'start', manifest: MANIFEST, source });
    await tick();
    assert.deepEqual(c.sent.at(-1), { op: 'end', error: why });
  }
});

test("a world's globals are hardened where they can be, as they are where they can't", () => {
  const frozen = userWorld.endowments({ harden: (v) => Object.freeze(v), URL: class {}, Date }, () => {});
  assert.ok(Object.isFrozen(frozen.URL));
  const xray = userWorld.endowments({ harden: () => { throw new TypeError("can't prevent extensions"); }, URL: 5 }, () => {});
  assert.equal(xray.URL, 5);
  assert.equal(xray.DOMParser, undefined);
  assert.equal(userWorld.copy(undefined), undefined);
});

test("Chrome's user-script world connects with its run's name", () => {
  const p = port('x');
  let named = null;
  const root = { ...worldRoot, chrome: { runtime: { connect: ({ name }) => { named = name; return p; } } } };
  userWorld.connect(root, 'run-1');
  assert.equal(named, 'ilconto-user-world:run-1');
  p.onMessage.fire(JSON.stringify({ op: 'nonsense' }));
  assert.deepEqual(p.posted, []);
  // In a browser the file names the world's API on its global.
  assert.equal(typeof inBrowser(['runner/user-world.js']).IlContoUserWorld.serve, 'function');
});

test("Firefox's user-script API opens the run's port and gives the script its two functions", () => {
  const onBeforeScript = event();
  const ports = [];
  const ctx = inBrowser(['runner/user-script-api.js'], {
    browser: { userScripts: { onBeforeScript }, runtime: { connect: ({ name }) => { const p = port(name); ports.push(p); return p; } } },
  });
  assert.equal(ctx.IlContoUserScriptApi, undefined);
  let globals = null;
  onBeforeScript.fire({ metadata: {}, defineGlobals: () => assert.fail('not a run') });
  onBeforeScript.fire({ defineGlobals: () => assert.fail('not a run') });
  onBeforeScript.fire({ metadata: { ilcontoRun: 'run-2' }, defineGlobals: (g) => { globals = g; } });
  assert.equal(ports[0].name, 'ilconto-user-world:run-2');
  ports[0].onMessage.fire('early');
  const got = [];
  globals.__ilcontoListen((text) => got.push(text));
  ports[0].onMessage.fire('late');
  globals.__ilcontoPost('out');
  assert.deepEqual(got, ['early', 'late']);
  assert.deepEqual(ports[0].posted, ['out']);
});

test("a refusal of an output holding a token the page answered names the field (its path, never the value), not only the item", async () => {
  const RECEIPTS = { ...MANIFEST, outputs: ['accounts'] };
  const account = (extra) => ({ account_id: 'a', institution_name: 'B', source: 's', name: 'n', currency: 'CAD', kind: 'chequing', ...extra });
  const source = `defineAdapter(async (ctx) => {
    const page = await ctx.page.run(() => 1);
    const kept = await ctx.storage.get('k');
    const csrf = await ctx.cookies.get('csrftoken');
    const header = await ctx.headers.captured('authorization');
    await ctx.output.accounts([${JSON.stringify(account())}]);
    try {
      await ctx.output.accounts([${JSON.stringify(account())}, { ...${JSON.stringify(account())}, name: 'held: ' + page.picture }]);
    } catch (e) { ctx.progress({ said: e.code }); }
    try { await ctx.output.accounts({ ...${JSON.stringify(account())}, name: 'n ' + kept }); } catch {}
    try { await ctx.output.accounts({ ...${JSON.stringify(account())}, name: 'c ' + csrf }); } catch {}
    try { await ctx.output.accounts(${JSON.stringify(account())}); } catch {}
  });`;
  const { host, told } = fakeHost();
  host.page.run = async () => ({ picture: '//cdn.bank.example/kf/S8c2a1b0e4d6f4b7c9e3a5d8f1b2c4e6aQ.jpg' });
  host.storage.get = async () => 'SYNTHETIC-stored-0042abcd';
  const result = await realm.start(globalThis, { manifest: RECEIPTS, file: file('names', source) }, host);
  assert.equal(result.outcome, 'failed');
  assert.deepEqual(plain(result.refusals.map((r) => r.message)), [
    'accounts[1].name holds a token the adapter read',
    'accounts[0].name holds a token the adapter read',
    // A cookie's value is a credential (Il Conto's ADR-1246): its field named, never its value.
    'accounts[0].name holds a token the adapter read',
  ]);
  assert.equal(JSON.stringify(result).includes('csrf-SYNTHETIC-cookie-0042'), false);
  assert.equal(JSON.stringify(result).includes('S8c2a1b0e4d6f4b7c9e3a5d8f1b2c4e6aQ'), false, 'never the value');
  assert.deepEqual(plain(told.filter((t) => t[0] === 'progress')), [['progress', { said: 'secret_in_output' }]]);
});

test("a refusal of an output holding a captured header's value, or a refresh's token, names the field too (Wealthsimple's identity id, 2026-12-19)", async () => {
  const SIGNED = {
    ...MANIFEST,
    hosts: ['bank.example'],
    capabilities: { capture_header: { headers: ['authorization', 'x-ws-identity-id'], hosts: ['bank.example'] } },
    writes: [{ method: 'POST', url: 'https://bank.example/token', refresh: true }, { method: 'POST', url: 'https://bank.example/graphql', graphql: true }],
  };
  const account = { account_id: 'a', institution_name: 'B', source: 's', name: 'n', currency: 'CAD', kind: 'chequing' };
  const source = `defineAdapter(async (ctx) => {
    const identity = await ctx.headers.captured('x-ws-identity-id');
    await ctx.fetch('https://bank.example/graphql', { method: 'POST', body: { query: 'query { a }' } });
    try { await ctx.output.accounts([${JSON.stringify(account)}, { ...${JSON.stringify(account)}, name: 'Transfer to ' + identity.toUpperCase() }]); } catch {}
    const fresh = (await ctx.fetch('https://bank.example/token', { method: 'POST', body: {} })).json().access_token;
    try { await ctx.output.accounts({ ...${JSON.stringify(account)}, account_id: 'x-' + fresh }); } catch {}
    // A failed refresh's answer is no token: the runtime keeps none, nor does the watch.
  });`;
  const { host } = fakeHost();
  host.network.captured = async (name) => (name === 'x-ws-identity-id' ? 'identity-SYNTHETIC0001' : 'Bearer SYNTHETIC-token-0042abcd');
  const bodies = { 'https://bank.example/token': { access_token: 'SYNTHETIC0refreshed0token0042' }, 'https://bank.example/graphql': { access_token: 'SYNTHETIC0not0a0refresh0042' } };
  host.network.fetch = async (r) => ({ status: 200, url: r.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(bodies[r.url])) });
  const result = await realm.start(globalThis, { manifest: SIGNED, file: file('signed', source) }, host);
  assert.equal(result.reason, 'secret_in_output');
  assert.deepEqual(plain(result.refusals.map((r) => r.message)), [
    'accounts[1].name holds a token the adapter read',
    'accounts[0].account_id holds a token the adapter read',
  ]);
  assert.equal(JSON.stringify(result).toLowerCase().includes('identity-synthetic0001'), false, 'never the value');
  // The watch over a runner's own host: a refresh that failed, or a request it can't read as a URL, adds nothing.
  const names = realm.fieldNames(globalThis.IlContoAdapterRuntime, { ...host, network: { ...host.network, fetch: async () => ({ status: 401, body: new TextEncoder().encode('"SYNTHETIC0refused0token0042"') }) } }, SIGNED);
  await names.host.network.fetch({ method: 'POST', url: 'https://bank.example/token' });
  await names.host.network.fetch({ method: 'POST', url: 'not a url' });
  await names.host.network.fetch({ method: 'GET', url: 'https://bank.example/token' });
  let given;
  await names.wrap(async (c) => { given = c; })({ output: { accounts: async () => { throw Object.assign(new Error('accounts[0] holds a token the adapter read'), { code: 'secret_in_output' }); } } });
  await assert.rejects(given.output.accounts([{ name: 'SYNTHETIC0refused0token0042' }]));
  assert.equal(names.amend({ refusals: [{ code: 'secret_in_output', message: 'accounts[0] holds a token the adapter read' }] }).refusals[0].message, 'accounts[0] holds a token the adapter read');
});

test("the field's name: a key that holds a token said as one, a token the realm didn't see (a refresh) left as the runtime said it, a path that would hold one not said", () => {
  const runtime = globalThis.IlContoAdapterRuntime;
  const host = { page: { run: async (s, a) => a[0] }, storage: { get: async () => null }, cookies: { get: async () => null }, network: { captured: async () => null } };
  const names = realm.fieldNames(runtime, host);
  // A runner without cookies is watched without them (the runtime refuses ctx.cookies.get there).
  assert.equal(realm.fieldNames(runtime, { ...host, cookies: undefined }).host.cookies, undefined);
  const seen = [];
  const refusing = (message) => async () => { throw Object.assign(new Error(message), { code: 'secret_in_output' }); };
  return (async () => {
    await names.host.page.run('', ['TOKENISH0token0value00042']);
    assert.equal(await names.host.storage.get('k'), null);
    assert.equal(await names.host.cookies.get('csrftoken'), null);
    assert.equal(await names.host.network.captured('authorization', ['bank.example']), null);
    const ctx = { output: { receipts: refusing('receipts[0] holds a token the adapter read'), other: async (items) => seen.push(items) } };
    let given;
    await names.wrap(async (c) => { given = c; })(ctx);
    await given.output.other([1]);
    await assert.rejects(given.output.receipts([{ ['k-TOKENISH0token0value00042']: 1 }]));
    await assert.rejects(given.output.receipts([{ a: 'nothing' }]));
    await assert.rejects(given.output.receipts({ TOKENISH0token0value00042: { x: 'TOKENISH0token0value00042' } }));
    const looped = {};
    looped.self = looped;
    await assert.rejects(given.output.receipts([looped]));
    // Another refusal, and a throw that isn't an error, go through as they were.
    const odd = { output: { a: async () => { throw Object.assign(new Error('x'), { code: 'output_invalid' }); }, b: async () => { throw null; } } };
    let other;
    await names.wrap(async (c) => { other = c; })(odd);
    await assert.rejects(other.output.a([{ v: 'TOKENISH0token0value00042' }]), /x/);
    await assert.rejects(other.output.b([]), (e) => e === null);
    const result = names.amend({ refusals: [{ code: 'secret_in_output', message: 'receipts[0] holds a token the adapter read' }, { code: 'x', message: 'y' }] });
    // The last refusal named wins for its words: here the key's (the looped one names nothing, the second's path would hold the token).
    assert.equal(result.refusals[0].message, 'receipts[0] (one of its keys) holds a token the adapter read');
    assert.equal(result.refusals[1].message, 'y');
    assert.equal(names.amend(null), null);
    assert.deepEqual(seen, [[1]]);
  })();
});
