// What a run puts in the bank's tab: the agent (runner/agent.js) and the
// page-world bridge (runner/page-world.js), on a fake page.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import vm from 'node:vm';

import { event, inBrowser, plain, tick } from './helpers/runner.mjs';

/**
 * A page window, the global of the scripts the test runs in it (the agent's
 * world shares it here): its messages (delivered to its listeners, from
 * itself), its storage, its fetch.
 */
function page({ fetch, storage = {}, cloneInto, content, resources = [] } = {}) {
  const listeners = [];
  const observers = [];
  const scripts = [];
  const element = () => ({ dataset: {}, remove() { this.removed = true; } });
  const onMessage = event();
  const win = {
    location: { origin: 'https://bank.example' },
    addEventListener: (type, fn) => listeners.push(fn),
    removeEventListener: (type, fn) => listeners.splice(listeners.indexOf(fn), 1),
    postMessage(data, origin) {
      assert.equal(origin, 'https://bank.example');
      const copy = JSON.parse(JSON.stringify(data));
      setTimeout(() => [...listeners].forEach((fn) => fn({ source: win.window, origin: 'https://bank.example', data: copy })));
    },
    listeners,
    scripts,
    fetch,
    content,
    cloneInto,
    localStorage: storage.local,
    // The document's resource timing: what it holds now, and an observer the test feeds.
    performance: { timeOrigin: Date.parse('2026-11-24T10:00:00Z'), getEntriesByType: (type) => (type === 'resource' ? resources : []) },
    PerformanceObserver: class {
      constructor(fn) {
        this.fn = fn;
        observers.push(this);
      }

      observe(options) {
        this.options = options;
      }
    },
    observers,
    sessionStorage: storage.session,
    chrome: { runtime: { id: 'ext', onMessage, getURL: (f) => `chrome-extension://ext/${f}` } },
  };
  win.document = {
    createElement: element,
    head: { appendChild: (s) => scripts.push(s) },
    documentElement: { appendChild: (s) => scripts.push(s) },
  };
  inBrowser([], win);
  // The window as its own scripts see it.
  win.window = vm.runInContext('globalThis', win);
  return { root: win, win, onMessage };
}

function response(status, body, headers = {}, url = 'https://bank.example/x') {
  const bytes = new TextEncoder().encode(body);
  return { status, url, headers: new Headers(headers), arrayBuffer: async () => bytes.buffer };
}

/** Sends `message` to the agent as the background would; answers its reply. */
function ask(onMessage, message, sender = { id: 'ext' }) {
  return new Promise((resolve) => {
    const answers = onMessage.fire(message, sender, resolve);
    if (answers.every((a) => a !== true)) resolve('no answer');
  });
}

test('the agent fetches as the page, downloads, reads storage, for its run only', async () => {
  const sent = [];
  const { root, onMessage } = page({
    fetch: async (url, init) => {
      sent.push([url, init]);
      if (url.endsWith('.pdf')) return response(200, '%PDF', { 'Content-Type': 'application/pdf; q=1' }, url);
      if (url.endsWith('/named')) return response(200, 'a,b', { 'content-disposition': 'attachment; filename="2026-08.csv"' }, url);
      if (url.endsWith('/gone')) return response(404, 'no', {}, url);
      if (url.endsWith('/reloaded')) throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
      if (url.endsWith('/bare')) return response(200, '', {}, 'https://bank.example/');
      if (url.endsWith('/cors')) throw new TypeError('Failed to fetch');
      return response(200, 'hello', { 'X-A': 'b' }, url);
    },
    storage: {
      local: { getItem: (k) => (k === 'l' ? 'from local' : null) },
      session: { getItem: (k) => { if (k === 'boom') throw new Error('closed'); return k === 's' ? 'from session' : null; } },
    },
  });
  const ctx = inBrowser(['runner/agent.js'], root);
  assert.ok(ctx.__ilcontoAgent);
  const agent = ctx.__ilcontoAgent;
  inBrowser(['runner/agent.js'], root); // a second injection keeps the one agent
  assert.deepEqual(await ask(onMessage, { ilcontoAgent: 'fetch', run: 'r1' }).then(plain), { ok: false, error: { code: 'not_running', message: 'no run of this id in the tab' } });
  assert.equal(await ask(onMessage, { ilcontoAgent: 'hello', run: 'r1' }, { id: 'other' }), 'no answer');
  assert.equal(await ask(onMessage, { ilcontoAgent: 'hello', run: 'r1' }, { id: 'ext', tab: { id: 1 } }), 'no answer');
  assert.equal(await ask(onMessage, { nothing: 1 }), 'no answer');
  assert.equal(await ask(onMessage, { ilcontoAgent: 'unknown', run: 'r1' }), 'no answer');
  assert.deepEqual(plain(await ask(onMessage, { ilcontoAgent: 'hello', run: 'r1', nonce: 'n', page: null })), { ok: true, value: { origin: 'https://bank.example' } });

  const got = plain(await ask(onMessage, { ilcontoAgent: 'fetch', run: 'r1', request: { method: 'POST', url: 'https://bank.example/g', headers: { a: '1' }, body: btoa('{"q":1}') } }));
  assert.deepEqual([got.ok, got.value.status, got.value.url, got.value.body], [true, 200, 'https://bank.example/g', btoa('hello')]);
  assert.equal(got.value.headers['x-a'], 'b');
  assert.deepEqual(plain(sent[0]), ['https://bank.example/g', { method: 'POST', headers: { a: '1' }, credentials: 'include', redirect: 'follow', body: '{"q":1}' }]);
  await ask(onMessage, { ilcontoAgent: 'fetch', run: 'r1', request: { method: 'GET', url: 'https://bank.example/r', headers: {}, body: null } });
  assert.equal('body' in sent[1][1], false);
  // The runtime's credentials (ADR-1002, amendment of 2026-11-27), `include` unless one of fetch()'s.
  for (const [asked, sentWith] of [['omit', 'omit'], ['same-origin', 'same-origin'], ['always', 'include']]) {
    await ask(onMessage, { ilcontoAgent: 'fetch', run: 'r1', request: { method: 'GET', url: 'https://bank.example/r', headers: {}, body: null, credentials: asked } });
    assert.equal(sent.at(-1)[1].credentials, sentWith);
  }
  await ask(onMessage, { ilcontoAgent: 'download', run: 'r1', request: { method: 'GET', url: 'https://bank.example/s/c.pdf', headers: {}, body: null, credentials: 'omit' } });
  assert.equal(sent.at(-1)[1].credentials, 'omit');
  // The page's fetch() failing (CORS, the network): said so, for the background to judge.
  assert.deepEqual(plain(await ask(onMessage, { ilcontoAgent: 'fetch', run: 'r1', request: { method: 'GET', url: 'https://bank.example/cors', headers: {}, body: null } })), { ok: false, error: { code: 'network', message: "the page's fetch() failed" } });

  assert.deepEqual(plain(await ask(onMessage, { ilcontoAgent: 'download', run: 'r1', request: { method: 'GET', url: 'https://bank.example/s/2026-10.pdf', headers: {}, body: null } })).value,
    { name: '2026-10.pdf', media_type: 'application/pdf', bytes: btoa('%PDF') });
  assert.equal(plain(await ask(onMessage, { ilcontoAgent: 'download', run: 'r1', request: { method: 'GET', url: 'https://bank.example/named', headers: {}, body: null } })).value.name, '2026-08.csv');
  const bare = plain(await ask(onMessage, { ilcontoAgent: 'download', run: 'r1', request: { method: 'GET', url: 'https://bank.example/bare', headers: {}, body: null } })).value;
  assert.deepEqual([bare.name, bare.media_type], ['download', 'application/octet-stream']);
  assert.deepEqual(plain(await ask(onMessage, { ilcontoAgent: 'download', run: 'r1', request: { method: 'GET', url: 'https://bank.example/gone', headers: {}, body: null } })), { ok: false, error: { code: 'page', message: 'the download answered 404' } });
  // The page loaded again or closed under a request: said plainly, as aborted.
  assert.deepEqual(plain(await ask(onMessage, { ilcontoAgent: 'fetch', run: 'r1', request: { method: 'GET', url: 'https://bank.example/reloaded', headers: {}, body: null } })), { ok: false, error: { code: 'aborted', message: 'the request stopped: the page was loaded again or closed' } });

  for (const [key, value] of [['l', 'from local'], ['s', 'from session'], ['boom', null], ['none', null]]) {
    assert.equal(plain(await ask(onMessage, { ilcontoAgent: 'storage', run: 'r1', key })).value, value);
  }
  // A cookie as the page's script reads it (Il Conto's ADR-1246): by its exact name, its value whole.
  const cookie = (name) => ask(onMessage, { ilcontoAgent: 'cookie', run: 'r1', name }).then((r) => plain(r).value);
  assert.equal(await cookie('csrftoken'), null, 'a document without cookies');
  root.document.cookie = 'a=1; flag; csrftoken = csrf-SYNTHETIC-v=x ; csrftoken2=no';
  assert.deepEqual([await cookie('csrftoken'), await cookie('a'), await cookie('csrf'), await cookie('flag')], ['csrf-SYNTHETIC-v=x', '1', null, null]);
  Object.defineProperty(root.document, 'cookie', { get() { throw new Error('sandboxed'); }, configurable: true });
  assert.equal(await cookie('csrftoken'), null, 'a document whose cookies are closed');
  delete root.document.cookie;
  assert.equal(agent.fileName('https://x/a/b.ofx', 'attachment; filename*=UTF-8\'\'na%20me.ofx'), 'na me.ofx');
  assert.deepEqual(plain(await ask(onMessage, { ilcontoAgent: 'end', run: 'r1' })), { ok: true, value: null });
  assert.equal(plain(await ask(onMessage, { ilcontoAgent: 'end', run: 'r1' })).error.code, 'not_running');
});

test("Firefox: the agent sends with the page's fetch, the init copied into the page", async () => {
  const sent = [];
  const content = () => root.content;
  const { root, onMessage } = page({
    fetch: () => assert.fail('the extension\'s own fetch'),
    content: { fetch(url, init) { sent.push([this === content(), url, init]); return Promise.resolve(response(200, 'x')); } },
    cloneInto: (value, target) => ({ cloned: value, into: target !== undefined }),
  });
  inBrowser(['runner/agent.js'], root);
  await ask(onMessage, { ilcontoAgent: 'hello', run: 'r', nonce: 'n' });
  await ask(onMessage, { ilcontoAgent: 'fetch', run: 'r', request: { method: 'GET', url: 'https://bank.example/', headers: {}, body: null } });
  assert.deepEqual(plain(sent), [[true, 'https://bank.example/', { cloned: { method: 'GET', headers: {}, credentials: 'include', redirect: 'follow' }, into: true }]]);
});

test('page code runs through the page-world bridge, its functions first, and answers only its run', async () => {
  const { root, win, onMessage } = page({ fetch: async () => response(200, '') });
  win.Function = Function;
  inBrowser(['runner/agent.js'], root);
  const hello = ask(onMessage, { ilcontoAgent: 'hello', run: 'r', nonce: 'n1', page: ['runner/adapters/test.page.js'] });
  await tick();
  assert.deepEqual(win.scripts.map((s) => [s.src, s.dataset.nonce, s.async]), [
    ['chrome-extension://ext/runner/adapters/test.page.js', 'n1', false],
    ['chrome-extension://ext/runner/page-world.js', 'n1', false],
  ]);
  win.scripts[0].onload();
  assert.equal(win.scripts[0].removed, true);
  // The registry file, then the bridge, as the page runs them.
  win.__ilcontoPageFunctions = [() => document.title, async (a, b) => a + b];
  win.document.title = 'Accounts';
  win.document.currentScript = win.scripts[1];
  globalThis.document = win.document;
  const bridge = inBrowser(['runner/page-world.js'], win);
  assert.equal(win.__ilcontoPageFunctions, undefined);
  win.postMessage({ type: 'ilconto-page-ready', nonce: 'other' }, 'https://bank.example');
  assert.deepEqual(plain(await hello), { ok: true, value: { origin: 'https://bank.example' } });
  void bridge;

  const run = (source, args = []) => ask(onMessage, { ilcontoAgent: 'page', run: 'r', source, args }).then(plain);
  assert.deepEqual(await run('(() => document.title)'), { ok: true, value: 'Accounts' });
  assert.deepEqual(await run('(async (a, b) => a + b)', [2, 3]), { ok: true, value: 5 });
  // Not one of its functions: compiled here, where the page allows it.
  assert.deepEqual(await run('(() => ({ n: 1, skip: undefined }))'), { ok: true, value: { n: 1 } });
  assert.deepEqual(await run('(() => undefined)'), { ok: true, value: null });
  assert.deepEqual(await run('(() => { throw new Error("page broke"); })'), { ok: false, error: { code: 'page', message: 'page broke' } });
  win.Function = () => { throw new EvalError("call to Function() blocked by CSP"); };
  assert.deepEqual(await run('(() => 7)'), { ok: false, error: { code: 'page', message: "the page's security policy doesn't let this code run: call to Function() blocked by CSP" } });
  // Messages of other runs, frames or origins are not answered.
  const stray = [];
  win.listeners.push((e) => e.data && e.data.type === 'ilconto-page-done' && stray.push(e.data));
  for (const event of [{ source: {}, origin: 'https://bank.example' }, { source: win, origin: 'https://evil.example' }]) {
    win.listeners.forEach((fn) => fn({ ...event, data: { type: 'ilconto-page-run', nonce: 'n1', id: 99, source: '(() => 1)', args: [] } }));
  }
  win.postMessage({ type: 'ilconto-page-run', nonce: 'n2', id: 98, source: '(() => 1)', args: [] }, 'https://bank.example');
  win.postMessage({ type: 'other', nonce: 'n1' }, 'https://bank.example');
  win.postMessage(null, 'https://bank.example');
  await tick(5);
  assert.deepEqual(stray, []);
  const listening = win.listeners.length;
  await ask(onMessage, { ilcontoAgent: 'end', run: 'r' });
  await tick(5);
  assert.ok(win.listeners.length < listening, 'the bridge stops listening');
});

test("the agent gives up on a bridge that doesn't start, or page code that doesn't answer", async () => {
  const { root, onMessage } = page({ fetch: async () => response(200, '') });
  const timers = [];
  root.setTimeout = (fn, ms) => { timers.push([fn, ms]); return timers.length; };
  root.clearTimeout = () => {};
  inBrowser(['runner/agent.js'], root);
  const hello = ask(onMessage, { ilcontoAgent: 'hello', run: 'r', nonce: 'n', page: [] });
  await tick();
  timers.shift()[0]();
  assert.deepEqual(plain(await hello), { ok: false, error: { code: 'page', message: "the page's bridge didn't start" } });
  const asked = ask(onMessage, { ilcontoAgent: 'page', run: 'r', source: '(() => 1)', args: [] });
  await tick();
  const [fire, ms] = timers.shift();
  assert.equal(ms, 60_000);
  fire();
  assert.deepEqual(plain(await asked), { ok: false, error: { code: 'page', message: "the page's code didn't answer" } });
});

test('the agent lists the hosts the page sent requests to, for the notice and the domains, from its resource timing', async () => {
  const resources = [{ name: 'https://bank.example/app.js', startTime: 5, initiatorType: 'script' }, { name: 'https://tracker.example/p', startTime: 10, initiatorType: 'fetch' }, { name: 'not a url', startTime: 1 }];
  const { root, onMessage } = page({ fetch: async () => response(200, ''), resources });
  inBrowser(['runner/agent.js'], root);
  assert.deepEqual(plain(root.observers[0].options), { type: 'resource', buffered: true });
  await ask(onMessage, { ilcontoAgent: 'hello', run: 'r', nonce: 'n', page: null });
  root.observers[0].fn({ getEntries: () => [{ name: 'https://pixel.test/i.png', startTime: 2000, initiatorType: 'img' }, { name: 'https://tracker.example/q', startTime: 3000, initiatorType: 'css' }] });
  resources.push({ name: 'https://late.test/x', startTime: 4000 }, { name: 'https://other.example/o', startTime: 4500, initiatorType: 'other' }, { name: 'https://other.example/x', startTime: 4500, initiatorType: 'xmlhttprequest' });
  const got = plain(await ask(onMessage, { ilcontoAgent: 'blocked', run: 'r' }));
  // Each entry once (the buffer and the observer both list them), counted
  // per host with its first and last time, its files (a script, an image,
  // what a style sheet loads), scripts, images, reads (fetch, XHR) and others apart
  // (ADR-1002 decisions 29 and 31); hosts and times only.
  assert.deepEqual(got, { ok: true, value: [
    { host: 'bank.example', at: '2026-11-24T10:00:00.005Z', last: '2026-11-24T10:00:00.005Z', count: 1, files: 1, scripts: 1, styles: 0, fonts: 0, images: 0, reads: 0, others: 0 },
    { host: 'tracker.example', at: '2026-11-24T10:00:00.010Z', last: '2026-11-24T10:00:03.000Z', count: 2, files: 1, scripts: 0, styles: 0, fonts: 1, images: 0, reads: 1, others: 0 },
    { host: 'pixel.test', at: '2026-11-24T10:00:02.000Z', last: '2026-11-24T10:00:02.000Z', count: 1, files: 1, scripts: 0, styles: 0, fonts: 0, images: 1, reads: 0, others: 0 },
    { host: 'late.test', at: '2026-11-24T10:00:04.000Z', last: '2026-11-24T10:00:04.000Z', count: 1, files: 0, scripts: 0, styles: 0, fonts: 0, images: 0, reads: 0, others: 0 },
    { host: 'other.example', at: '2026-11-24T10:00:04.500Z', last: '2026-11-24T10:00:04.500Z', count: 2, files: 0, scripts: 0, styles: 0, fonts: 0, images: 0, reads: 1, others: 1 },
  ] });
  // An entry listed again isn't counted again; an earlier one moves the first time.
  root.observers[0].fn({ getEntries: () => [{ name: 'https://tracker.example/q', startTime: 3000 }, { name: 'https://tracker.example/early', startTime: 1 }] });
  const again = plain(await ask(onMessage, { ilcontoAgent: 'blocked', run: 'r' })).value.find((h) => h.host === 'tracker.example');
  assert.deepEqual(again, { host: 'tracker.example', at: '2026-11-24T10:00:00.001Z', last: '2026-11-24T10:00:03.000Z', count: 3, files: 1, scripts: 0, styles: 0, fonts: 1, images: 0, reads: 1, others: 0 });
  // So many hosts, no more.
  root.observers[0].fn({ getEntries: () => Array.from({ length: 300 }, (_, i) => ({ name: `https://h${i}.example/`, startTime: 0 })) });
  assert.equal(plain(await ask(onMessage, { ilcontoAgent: 'blocked', run: 'r' })).value.length, 200);
});
