// The scope a bundled adapter runs in, and the base64 Host (runner/scope.js, runner/host.js).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const scopes = require('../runner/scope.js');
const hosts = require('../runner/host.js');

/** Runs `body` (strict code) with free names resolved through `scope`, as a wrapped adapter does. */
const within = (scope, body) => new Function('scope', `with (scope) { return (function () { "use strict"; ${body} }).call(undefined); }`)(scope);

test('an adapter sees the language and the given globals, nothing of the realm', () => {
  const defineAdapter = () => {};
  const realm = Object.assign(Object.create(globalThis), { DOMParser: class {}, document: {}, fetch() {}, chrome: {} });
  const scope = scopes.adapterScope(realm, defineAdapter);
  assert.deepEqual(within(scope, 'return [typeof document, typeof fetch, typeof chrome, typeof window, typeof setTimeout, typeof WebAssembly];'),
    ['undefined', 'undefined', 'undefined', 'undefined', 'undefined', 'undefined']);
  assert.equal(within(scope, 'return defineAdapter;'), defineAdapter);
  assert.equal(within(scope, 'return URL;'), URL);
  assert.equal(within(scope, 'return typeof DOMParser;'), 'function');
  assert.equal(within(scope, 'return globalThis.JSON;'), JSON);
  assert.equal(within(scope, 'return globalThis.globalThis === globalThis;'), true);
  assert.equal(within(scope, 'return Array.isArray([1]) && Math.max(1, 2) === 2;'), true);
  assert.throws(() => within(scope, 'leaked = 1;'), /an adapter can't set the global leaked/);
  assert.equal(Reflect.defineProperty(scope, 'x', { value: 1 }), false);
  assert.equal(Reflect.deleteProperty(scope, 'URL'), false);
  assert.equal(scope[Symbol.unscopables], undefined);
});

test('the given globals are hardened when the realm is locked', () => {
  const seen = [];
  const harden = (v) => {
    seen.push(v);
    return v;
  };
  scopes.adapterScope({ URL }, () => {}, harden);
  assert.ok(seen.includes(URL));
});

test('the recipe runner gets the recipe, WebAssembly and the timers, bound to the realm', async () => {
  const scope = scopes.recipeScope(globalThis, () => {}, '{"r":1}');
  assert.equal(within(scope, 'return ILCONTO_RECIPE;'), '{"r":1}');
  assert.equal(within(scope, 'return WebAssembly;'), WebAssembly);
  // Called by their bare name in the with block (`this` the scope): bound, they still run.
  await within(scope, 'return new Promise((resolve) => setTimeout(resolve, 1));');
  await within(scope, 'return new Promise((resolve) => queueMicrotask(resolve));');
  within(scope, 'clearTimeout(setTimeout(() => {}, 1000));');
});

test('a fixed clock answers its time to Date.now() and new Date(), and dates from values as they are', () => {
  const FixedDate = scopes.fixedDate(Date, Date.parse('2026-02-15T12:00:00Z'));
  assert.equal(FixedDate.now(), Date.parse('2026-02-15T12:00:00Z'));
  assert.equal(new FixedDate().toISOString(), '2026-02-15T12:00:00.000Z');
  assert.equal(new FixedDate('2020-01-01T00:00:00Z').toISOString(), '2020-01-01T00:00:00.000Z');
  assert.equal(new FixedDate(2020, 0, 2).getDate(), 2);
  assert.equal(typeof FixedDate(), 'string');
  assert.equal(FixedDate.UTC(2020, 0, 1), Date.UTC(2020, 0, 1));
  assert.ok(new FixedDate() instanceof Date);
});

test('the Host asks, tells and takes answers over messages, bytes as base64', async () => {
  const posted = [];
  const { host, done, answer } = hosts.createHost((m) => posted.push(m));
  const fetched = host.network.fetch({ method: 'GET', url: 'https://bank.example/', headers: {}, body: undefined });
  assert.deepEqual(posted[0], { request: { method: 'GET', url: 'https://bank.example/', headers: {}, body: null, credentials: 'include' }, id: 1, op: 'fetch' });
  answer({ id: 1, ok: true, value: { status: 200, url: 'https://bank.example/', headers: { a: 'b' }, body: hosts.toBase64(new TextEncoder().encode('hi')) } });
  const response = await fetched;
  assert.equal(new TextDecoder().decode(response.body), 'hi');
  assert.equal(response.status, 200);

  const sent = host.network.fetch({ method: 'POST', url: 'https://bank.example/g', headers: {}, body: new TextEncoder().encode('x') });
  assert.equal(posted[1].request.body, hosts.toBase64(new TextEncoder().encode('x')));
  answer({ id: 2, ok: false, error: { code: 'host_not_declared', message: 'no' } });
  await assert.rejects(sent, (e) => e.name === 'RunnerRefused' && e.code === 'host_not_declared' && e.message === 'no');
  answer({ id: 99, ok: true, value: null }); // an answer nobody asked for

  const captured = host.network.captured('authorization', ['api.x']);
  answer({ id: 3, ok: true, value: 'Bearer t' });
  assert.equal(await captured, 'Bearer t');
  assert.deepEqual(posted[2], { name: 'authorization', hosts: ['api.x'], id: 3, op: 'captured' });

  const download = host.network.download({ method: 'GET', url: 'https://x/a.pdf', headers: {}, body: undefined, credentials: 'omit' });
  assert.equal(posted[3].request.credentials, 'omit', "the runtime's credentials go with it (ADR-1002, amendment of 2026-11-27)");
  answer({ id: 4, ok: true, value: { name: 'a.pdf', media_type: 'application/pdf', bytes: hosts.toBase64(new Uint8Array([1, 2])) } });
  assert.deepEqual(await download, { name: 'a.pdf', mediaType: 'application/pdf', bytes: new Uint8Array([1, 2]) });

  const page = host.page.run('(() => 1)', [2]);
  answer({ id: 5, ok: true, value: 1 });
  assert.equal(await page, 1);
  const stored = host.storage.get('k');
  answer({ id: 6, ok: true, value: 'v' });
  assert.equal(await stored, 'v');
  const output = host.sink.output('accounts', [{ a: 1 }]);
  answer({ id: 7, ok: true, value: null });
  assert.equal(await output, undefined);
  const file = host.sink.file({ id: 'file-1', name: 'a', media_type: 't', size: 1, bytes: new Uint8Array([65]) });
  assert.deepEqual(posted[7].file, { id: 'file-1', name: 'a', media_type: 't', size: 1, bytes: 'QQ==' });
  answer({ id: 8, ok: true, value: null });
  await file;
  host.sink.progress({ done: 1 });
  host.sink.log('line');
  done({ outcome: 'complete' });
  assert.deepEqual(posted.slice(-3), [{ progress: { done: 1 }, id: 0, op: 'progress' }, { line: 'line', id: 0, op: 'log' }, { result: { outcome: 'complete' }, id: 0, op: 'done' }]);
});

test("the Host tells the background what the runtime refused and the adapter's own requests (ADR-1037); a download's status when the background gives one", async () => {
  const posted = [];
  const { host, answer } = hosts.createHost((m) => posted.push(m));
  host.network.refused({ method: 'GET', host: 'evil.example' });
  // A refused write, with its path and whether it had a query (ADR-1002 decision 27).
  host.network.refused({ method: 'POST', host: 'bank.example', path: '/transfers', query: true, extra: 'dropped' });
  host.network.requested({ kind: 'fetch', method: 'GET', host: 'bank.example', path: '/accounts', status: 200, size: 12, extra: 'dropped' });
  assert.deepEqual(posted.map((m) => JSON.parse(JSON.stringify(m))), [
    { method: 'GET', host: 'evil.example', id: 0, op: 'refused' },
    { method: 'POST', host: 'bank.example', path: '/transfers', query: true, id: 0, op: 'refused' },
    { kind: 'fetch', method: 'GET', host: 'bank.example', path: '/accounts', status: 200, size: 12, id: 0, op: 'requested' },
  ]);
  const download = host.network.download({ method: 'GET', url: 'https://x/a.pdf', headers: {}, body: undefined });
  answer({ id: 1, ok: true, value: { name: 'a.pdf', media_type: 'application/pdf', bytes: hosts.toBase64(new Uint8Array([1])), status: 200 } });
  assert.deepEqual(await download, { name: 'a.pdf', mediaType: 'application/pdf', bytes: new Uint8Array([1]), status: 200 });
});

test("the Host reads a PDF the run saved by the file's id, in a layout: the background's answer as it is", async () => {
  const posted = [];
  const { host, answer } = hosts.createHost((m) => posted.push(m));
  const read = host.pdf.read('file-1', 'cells');
  assert.deepEqual(posted[0], { file: 'file-1', layout: 'cells', id: 1, op: 'pdf' });
  answer({ id: 1, ok: true, value: { pages: [{ page: 1, rows: [] }] } });
  assert.deepEqual(await read, { pages: [{ page: 1, rows: [] }] });
  const scanned = host.pdf.read('file-2', 'lines');
  answer({ id: 2, ok: false, error: { code: 'pdf_scanned', message: 'the PDF has no text' } });
  await assert.rejects(scanned, (e) => e.name === 'RunnerRefused' && e.code === 'pdf_scanned');
});

test("the Host asks what Il Conto already has (ADR-1283) for the kinds the runtime names: the background's answer as it is", async () => {
  const posted = [];
  const { host, answer } = hosts.createHost((m) => posted.push(m));
  const known = host.known.get(['receipts', 'item_details']);
  assert.deepEqual(posted[0], { kinds: ['receipts', 'item_details'], id: 1, op: 'known' });
  answer({ id: 1, ok: true, value: { receipts: [] } });
  assert.deepEqual(await known, { receipts: [] });
});

test('base64 holds large files, and a run that never started fails with its reason', () => {
  const big = new Uint8Array(100_000).map((_, i) => i % 251);
  assert.deepEqual(hosts.fromBase64(hosts.toBase64(big)), big);
  assert.deepEqual(hosts.failedRun('why'), { outcome: 'failed', reason: 'why', accounts: [], refusals: [], counts: {} });
});
