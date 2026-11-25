// Il Conto extension: page fetches go only to the hosts the page's adapter
// declares (content/common.js), and only to this window's bridge.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const COMMON = read('content/common.js');

// common.js in a page on `hostname`, with a DOM just big enough for the bridge.
// `fetch` and `wrappedJSObject` stand in for strategies 3 and 2.
function page(hostname = 'www.costco.ca', { fetch, wrappedJSObject } = {}) {
  const listeners = new Set();
  const posted = [];
  const injected = [];
  const origin = `https://${hostname}`;
  const window = {
    location: { hostname, origin, pathname: '/', search: '' },
    addEventListener: (type, fn) => { if (type === 'message') listeners.add(fn); },
    removeEventListener: (type, fn) => listeners.delete(fn),
    // postMessage clones, as the browser does (and out of the vm realm).
    postMessage: (message, targetOrigin) => posted.push(structuredClone({ message, targetOrigin })),
    wrappedJSObject,
  };
  const element = () => {
    const attrs = {};
    return { attrs, setAttribute: (n, v) => { attrs[n] = v; }, remove() {} };
  };
  const context = {
    window,
    console: { log() {} },
    URL,
    setTimeout,
    clearTimeout,
    fetch: fetch || (() => { throw new Error('no network in tests'); }),
    document: { createElement: element, head: { appendChild: (el) => injected.push(el) } },
    chrome: {
      runtime: {
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener() {} },
        onConnect: { addListener() {} },
      },
    },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(COMMON, context);
  const deliver = (data, { source = window, from = origin } = {}) => {
    for (const fn of [...listeners]) fn({ data, source, origin: from });
  };
  return { BE: context.BankExtract, window, posted, injected, deliver, origin };
}

const hostOf = (pattern) => new URL(pattern.replace('/*', '/')).hostname;
const declaredPages = (BE) => Object.values(BE.ADAPTER_HOSTS).flatMap((a) => a.pages);

test('every page the content scripts run on (content/scripts.json) is declared by one adapter', () => {
  const { BE } = page();
  const listed = JSON.parse(read('content/scripts.json')).scripts;
  const matched = new Set(listed.flatMap((c) => c.matches).map(hostOf));
  const pages = declaredPages(BE);
  assert.equal(new Set(pages).size, pages.length, 'a page declared twice');
  assert.deepEqual([...matched].sort(), [...pages].sort());
  for (const host of matched) assert.ok(BE.declaredHosts(host).includes(host), host);
  // Each site's scripts run content/common.js first, as the manifests' order had it.
  for (const c of listed) assert.ok(c.run_at === 'document_start' || c.js[0] === 'content/common.js', c.site);
});

test('no manifest runs content scripts of its own: the background registers them, so a paused site gets none', () => {
  for (const file of ['manifests/firefox.json', 'manifests/chrome.json']) assert.equal(JSON.parse(read(file)).content_scripts, undefined, file);
});

test('a page may fetch itself and its adapter APIs, nothing else', () => {
  const { BE } = page();
  assert.deepEqual([...BE.declaredHosts('www.costco.ca')], ['www.costco.ca', 'ecom-api.costco.com']);
  assert.deepEqual([...BE.declaredHosts('www.tangerine.ca')], ['www.tangerine.ca', 'secure.tangerine.ca']);
  assert.deepEqual([...BE.declaredHosts('secure.tangerine.ca')], ['secure.tangerine.ca']);
  assert.deepEqual([...BE.declaredHosts('unknown.example.test')], []);
});

test('pageFetch refuses an undeclared host before any strategy runs', async () => {
  const p = page();
  for (const url of ['https://attacker.example.test/x', 'http://www.costco.ca/x', 'https://www.costco.ca:8443/x']) {
    await assert.rejects(p.BE.pageFetch(url), /^Error: Refused: .* is not a declared host$/);
  }
  assert.equal(p.injected.length, 0, 'the bridge was injected');
  assert.equal(p.posted.length, 0, 'a request was posted');
});

test('the bridge gets the page\'s declared hosts and is trusted only from this window', async () => {
  const p = page();
  const ready = p.BE._ensureBridge();
  assert.equal(p.injected.length, 1);
  assert.equal(p.injected[0].src, 'chrome-extension://test/content/page-fetch-bridge.js');
  assert.equal(p.injected[0].attrs['data-hosts'], 'www.costco.ca ecom-api.costco.com');
  p.deliver({ type: 'be-fetch-bridge-ready' }, { source: { other: 'frame' } });
  p.deliver({ type: 'be-fetch-bridge-ready' }, { from: 'https://ads.example.test' });
  assert.equal(p.BE._bridgeAvailable, false);
  p.deliver({ type: 'be-fetch-bridge-ready' });
  await ready;
  assert.equal(p.BE._bridgeAvailable, true);
});

test('pageFetch posts to the page origin and ignores answers from other frames', async () => {
  const p = page();
  const ready = p.BE._ensureBridge();
  p.deliver({ type: 'be-fetch-bridge-ready' });
  await ready;
  const pending = p.BE.pageFetch('/orders', { method: 'POST', body: '{}' });
  await new Promise((r) => setImmediate(r));
  assert.equal(p.posted.length, 1);
  const { message, targetOrigin } = p.posted[0];
  assert.equal(targetOrigin, p.origin);
  assert.equal(message.type, 'be-fetch-request');
  assert.equal(message.url, 'https://www.costco.ca/orders');
  const answer = (body) => ({ type: 'be-fetch-response', callId: message.callId, ok: true, status: 200, body });
  p.deliver(answer('forged'), { source: { other: 'frame' } });
  p.deliver(answer('forged'), { from: 'https://ads.example.test' });
  p.deliver(answer('{"real":true}'));
  const resp = await pending;
  assert.equal(await resp.text(), '{"real":true}');
});

// A page whose bridge is unavailable (CSP blocked it), so pageFetch falls back.
function withoutBridge(p) {
  p.BE._bridgeReadyPromise = Promise.resolve();
  p.BE._bridgeAvailable = false;
  return p;
}

// A stub fetch: a redirect (redirect: 'manual') answers as an opaque response.
function stubFetch(calls) {
  return async (url, opts) => {
    calls.push({ url, opts: { ...opts } });
    if (url.includes('/redirects')) return { type: 'opaqueredirect', ok: false, status: 0, text: async () => '' };
    return { type: 'basic', ok: true, status: 200, text: async () => 'synthetic body' };
  };
}

const REDIRECT = /^Error: Refused: www\.costco\.ca answered with a redirect, which is not followed$/;

test('the Firefox wrappedJSObject fetch follows no redirect, and refuses one', async () => {
  const calls = [];
  const wrapped = { fetch: stubFetch(calls), JSON };
  const p = withoutBridge(page('www.costco.ca', { wrappedJSObject: wrapped }));
  const resp = await p.BE.pageFetch('/orders');
  assert.equal(await resp.text(), 'synthetic body');
  await assert.rejects(p.BE.pageFetch('/redirects'), REDIRECT);
  assert.deepEqual(calls.map((c) => [c.url, c.opts.redirect]), [
    ['https://www.costco.ca/orders', 'manual'],
    ['https://www.costco.ca/redirects', 'manual'],
  ]);
});

test('the plain fetch follows no redirect, even when asked to, and refuses one', async () => {
  const calls = [];
  const p = withoutBridge(page('www.costco.ca', { fetch: stubFetch(calls) }));
  const resp = await p.BE.pageFetch('/orders', { method: 'POST', redirect: 'follow' });
  assert.equal(await resp.text(), 'synthetic body');
  await assert.rejects(p.BE.pageFetch('/redirects', { redirect: 'follow' }), REDIRECT);
  assert.deepEqual(calls.map((c) => [c.url, c.opts.method, c.opts.redirect]), [
    ['https://www.costco.ca/orders', 'POST', 'manual'],
    ['https://www.costco.ca/redirects', undefined, 'manual'],
  ]);
});
