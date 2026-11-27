// Il Conto extension: the background tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import { makePdf, pdfjs } from './helpers/pdf.mjs';

const ACTIVE = 7;

// background.js with just enough chrome.* to exercise the panel relays.
function background(globals = {}) {
  const listeners = { message: [], connect: [] };
  const sent = [];
  const connected = [];
  const sendHeaders = [];
  const chrome = {
    webRequest: { onSendHeaders: { addListener: (fn, filter) => sendHeaders.push({ fn, filter }) } },
    runtime: {
      onMessage: { addListener: (fn) => listeners.message.push(fn) },
      onConnect: { addListener: (fn) => listeners.connect.push(fn) },
      getManifest: () => ({ manifest_version: 2 }),
      getURL: (p) => p,
      lastError: null,
    },
    tabs: {
      query: (q, cb) => cb([{ id: ACTIVE }]),
      sendMessage: (tabId, msg, cb) => { sent.push({ tabId, msg }); cb({ ok: true }); },
      connect: (tabId, opts) => {
        const port = { tabId, opts, posted: [], postMessage(m) { this.posted.push(m); },
          onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, disconnect() {} };
        connected.push(port);
        return port;
      },
    },
  };
  const context = { chrome, console, URL, setTimeout, clearTimeout, ...globals };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(new URL('../background/background.js', import.meta.url), 'utf8'), context);
  const send = (message, sender = {}) => new Promise((resolve) => {
    const t = setTimeout(() => resolve('no-response'), 200); // nothing answered
    for (const fn of listeners.message) fn(message, sender, (v) => { clearTimeout(t); resolve(v); });
  });
  // fire a captured request at every onSendHeaders listener whose filter matches
  const request = (url, tabId, headers) => {
    for (const { fn, filter } of sendHeaders) {
      if (filter.urls.some(u => new RegExp('^' + u.replace(/[.]/g, '\\.').replace(/\*/g, '.*') + '$').test(url))) {
        fn({ url, tabId, requestHeaders: Object.entries(headers).map(([name, value]) => ({ name, value })) });
      }
    }
  };
  const connect = () => {
    const panel = { name: 'fetch-transactions', posted: [], postMessage(m) { this.posted.push(m); },
      onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, disconnect() {} };
    for (const fn of listeners.connect) fn(panel);
    return panel;
  };
  return { send, connect, sent, connected, request };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test('relay sends to the active tab when no tabId is given', async () => {
  const bg = background();
  assert.deepEqual(await bg.send({ target: 'background', action: 'detect-bank' }), { ok: true });
  assert.equal(bg.sent[0].tabId, ACTIVE);
});

test('relay honours an explicit tabId', async () => {
  const bg = background();
  await bg.send({ target: 'background', action: 'download-csv', tabId: 42 });
  assert.equal(bg.sent[0].tabId, 42);
});

test('fetch port tells the panel which tab it is bound to', async () => {
  const bg = background();
  const panel = bg.connect();
  await tick();
  assert.equal(bg.connected[0].tabId, ACTIVE);
  assert.deepEqual(JSON.parse(JSON.stringify(panel.posted[0])), { type: 'tab', tabId: ACTIVE });
});

test('AustralianSuper API headers are captured per tab, auth headers only', async () => {
  const bg = background();
  bg.request('https://apis-v5.australiansuper.com/account/v1/accounts', 9, {
    Authorization: 'Bearer abc', 'x-api-key': 'K', 'x-correlation-app': 'APP', 'x-correlation-id': 'one-off', Cookie: 'c=1', Accept: 'application/json',
  });
  const got = await bg.send({ action: 'get-aus-auth' }, { tab: { id: 9 } });
  assert.deepEqual(JSON.parse(JSON.stringify(got.headers)), { Authorization: 'Bearer abc', 'x-api-key': 'K', 'x-correlation-app': 'APP' });
  assert.equal(await bg.send({ action: 'get-aus-auth' }, { tab: { id: 10 } }), null);
});

test('Morgan Stanley headers are captured per kind (graphql, sw-ptpapi, rest)', async () => {
  const bg = background();
  bg.request('https://atwork.morganstanley.com/graphql', 5, { Authorization: 'Bearer G', employeeid: 'E', 'Accept-Language': 'en-US', Cookie: 'x' });
  bg.request('https://atwork.morganstanley.com/sw-ptpapi/v1/bsots/1', 5, { Authorization: 'Bearer S', 'If-Modified-Since': 'x' });
  bg.request('https://atwork.morganstanley.com/rest/participant/v2/grants', 5, { Authorization: 'Bearer R', rsafootprint: 'F' });
  const got = JSON.parse(JSON.stringify(await bg.send({ action: 'get-ms-auth' }, { tab: { id: 5 } })));
  assert.deepEqual(got.graphql, { Authorization: 'Bearer G', employeeid: 'E', 'Accept-Language': 'en-US' });
  assert.deepEqual(got.sw, { Authorization: 'Bearer S' });
  assert.deepEqual(got.rest, { Authorization: 'Bearer R', rsafootprint: 'F' });
});

test('Loblaw (PC Express) API headers are captured per tab, cookies left out', async () => {
  const bg = background();
  bg.request('https://api.pcexpress.ca/pcx-bff/api/v1/ecommerce/v2/loblaw/customers/historical-orders', 4, {
    Authorization: 'Bearer L', 'x-apikey': 'K', 'Site-Banner': 'loblaw', 'Business-User-Agent': 'PCXWEB', 'x-application-type': 'Web', 'x-loblaw-tenant-id': 'ONLINE_GROCERIES', 'Accept-Language': 'en', Cookie: 'c=1', 'x-request-id': 'once',
  });
  const got = await bg.send({ action: 'get-loblaw-auth' }, { tab: { id: 4 } });
  assert.deepEqual(JSON.parse(JSON.stringify(got.headers)), { Authorization: 'Bearer L', 'x-apikey': 'K', 'Site-Banner': 'loblaw', 'Business-User-Agent': 'PCXWEB', 'x-application-type': 'Web', 'x-loblaw-tenant-id': 'ONLINE_GROCERIES', 'Accept-Language': 'en' });
  assert.equal(await bg.send({ action: 'get-loblaw-auth' }, { tab: { id: 3 } }), null);
});

test("Wealthsimple's token and identity are read from the app's own requests, per tab", async () => {
  const bg = background();
  bg.request('https://my.wealthsimple.com/graphql', 6, { Authorization: 'Bearer W1', 'x-ws-identity-id': 'identity-1' });
  bg.request('https://my.wealthsimple.com/graphql', 6, { Authorization: 'Bearer W2' });
  bg.request('https://my.wealthsimple.com/graphql', 6, { Accept: '*/*' });
  bg.request('https://my.wealthsimple.com/graphql', -1, { Authorization: 'Bearer not-a-tab' });
  const got = JSON.parse(JSON.stringify(await bg.send({ action: 'get-intercepted-auth' }, { tab: { id: 6 } })));
  assert.equal(got.token, 'W2');
  assert.equal(got.identityId, 'identity-1');
  assert.equal(await bg.send({ action: 'get-intercepted-auth' }, { tab: { id: 7 } }), null);
});

test('the background fetches nothing for a page: no proxy-fetch (removed, X-2)', async () => {
  const bg = background();
  assert.equal(await bg.send({ action: 'proxy-fetch', url: 'https://evil.example/', options: {} }, { tab: { id: 1 } }), 'no-response');
  assert.doesNotMatch(fs.readFileSync(new URL('../background/background.js', import.meta.url), 'utf8'), /proxy-fetch|cookies\.getAll|pendingCookies/);
  assert.doesNotMatch(fs.readFileSync(new URL('../content/common.js', import.meta.url), 'utf8'), /bgFetch|proxy-fetch/);
  for (const m of ['manifests/firefox.json', 'manifests/chrome.json']) {
    assert.ok(!JSON.parse(fs.readFileSync(new URL(`../${m}`, import.meta.url), 'utf8')).permissions.includes('cookies'), m);
  }
});

test("parse-pdf: the content scripts' PDFs read by runner/pdf.js, as text, or with cells; without pdf.js it says so", async () => {
  const IlContoPdf = createRequire(import.meta.url)('../runner/pdf.js');
  const bg = background({ pdfjsLib: pdfjs(), IlContoPdf, atob });
  const base64Data = Buffer.from(makePdf([[{ x: 50, y: 50, text: 'Total 1.00' }, { x: 50, y: 70, text: 'Balance 2.00' }]])).toString('base64');
  assert.deepEqual(JSON.parse(JSON.stringify(await bg.send({ action: 'parse-pdf', base64Data }))), { text: 'Total 1.00\nBalance 2.00' });
  const cells = await bg.send({ action: 'parse-pdf', base64Data, layout: 'cells' });
  assert.deepEqual(JSON.parse(JSON.stringify(cells.cells.map((r) => [r.page, r.y, r.cells[0].text]))), [[1, 742, 'Total 1.00'], [1, 722, 'Balance 2.00']]);
  assert.match((await bg.send({ action: 'parse-pdf', base64Data: Buffer.from('not a PDF').toString('base64') })).error, /Invalid PDF/);
  assert.equal((await background().send({ action: 'parse-pdf', base64Data })).error, 'pdf.js not loaded in background');
});
