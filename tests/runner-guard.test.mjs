// The network guard and header capture (runner/guard.js, runner/capture.js).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, load } from './helpers/runner.mjs';

const guard = load('runner/guard.js');
const capture = load('runner/capture.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const MANIFEST = {
  hosts: ['bank.example', '*.cdn.example'],
  writes: [{ method: 'POST', url: 'https://bank.example/graphql', graphql: true }],
};

const matches = (filter, url) => new RegExp(filter).test(url);

test('hosts and writes become the patterns DNR matches', () => {
  assert.equal(guard.hostPattern('bank.example'), 'bank\\.example');
  assert.ok(matches(guard.readFilter('bank.example'), 'https://bank.example/accounts'));
  assert.ok(matches(guard.readFilter('bank.example'), 'https://bank.example:443/'));
  assert.ok(!matches(guard.readFilter('bank.example'), 'https://bank.example.evil.example/'));
  assert.ok(!matches(guard.readFilter('bank.example'), 'http://bank.example/'));
  assert.ok(!matches(guard.readFilter('bank.example'), 'https://evilbank.example/'));
  assert.ok(matches(guard.readFilter('*.cdn.example'), 'https://a.b.cdn.example/x'));
  assert.ok(!matches(guard.readFilter('*.cdn.example'), 'https://cdn.example/x'));
  const write = guard.writeFilter('https://bank.example/graphql');
  assert.ok(matches(write, 'https://bank.example/graphql'));
  assert.ok(matches(write, 'https://bank.example/graphql?op=Accounts'));
  assert.ok(!matches(write, 'https://bank.example/graphql/x'));
  assert.ok(!matches(write, 'https://bank.example/graphqlx'));
});

test('a run\'s rules block the tab and the extension\'s own requests, then allow its reads and writes', () => {
  const rules = guard.rules(MANIFEST, 7, 1000, 'ext-id');
  assert.deepEqual(rules.map((r) => r.id), [1000, 1001, 1002, 1003, 1004]);
  assert.deepEqual(rules[0], { id: 1000, priority: 1, action: { type: 'block' }, condition: { tabIds: [7], excludedResourceTypes: [] } });
  assert.deepEqual(rules[1].condition, { tabIds: [-1], initiatorDomains: ['ext-id'], excludedResourceTypes: [] });
  assert.deepEqual(rules[2].condition.requestMethods, ['get', 'head', 'options']);
  assert.equal(rules[4].condition.requestMethods[0], 'post');
  assert.ok(rules.slice(2).every((r) => r.priority === 2 && r.action.type === 'allow'));
  assert.equal(guard.rules({ hosts: ['a.example'] }, 1, 0, 'e').length, 3);
  const many = { hosts: Array.from({ length: guard.RUN_IDS }, (_, i) => `h${i}.example`) };
  assert.throws(() => guard.rules(many, 1, 0, 'e'), /more than 998 hosts and writes/);
});

test('Firefox reads a request body as the runtime checks it', () => {
  assert.equal(guard.bodyText(undefined), undefined);
  assert.equal(guard.bodyText({ raw: [{ bytes: new TextEncoder().encode('{"query":') }, {}, { bytes: new TextEncoder().encode('"q"}') }] }), '{"query":"q"}');
  assert.equal(guard.bodyText({ formData: { a: ['1', '2'], b: ['x y'] } }), 'a=1&a=2&b=x+y');
  assert.equal(guard.bodyText({ error: 'too large' }), undefined);
});

test("Firefox's verdict: reads and declared queries pass; mutations, undeclared writes and overrides are cancelled", () => {
  const checks = { hosts: MANIFEST.hosts, writes: runtime.writeRules(MANIFEST) };
  const body = (text) => ({ raw: [{ bytes: new TextEncoder().encode(text) }] });
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'GET', url: 'https://bank.example/a' }), {});
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'POST', url: 'https://bank.example/graphql', requestBody: body('{"query":"query { a }"}') }), {});
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'POST', url: 'https://bank.example/graphql', requestBody: body('{"query":"mutation { a }"}') }), { cancel: true });
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'POST', url: 'https://bank.example/graphql' }), { cancel: true });
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'POST', url: 'https://bank.example/transfers', requestBody: body('a=1') }), { cancel: true });
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'GET', url: 'https://evil.example/' }), { cancel: true });
  assert.deepEqual(guard.overrides({ requestHeaders: [{ name: 'X-HTTP-Method-Override', value: 'DELETE' }] }), { cancel: true });
  assert.deepEqual(guard.overrides({ requestHeaders: [{ name: 'Accept', value: '*/*' }] }), {});
  assert.deepEqual(guard.overrides({}), {});
});

function dnr() {
  const session = new Map();
  return {
    session,
    async updateSessionRules({ removeRuleIds = [], addRules = [] }) {
      for (const id of removeRuleIds) session.delete(id);
      for (const r of addRules) session.set(r.id, r);
    },
    getSessionRules: async () => [...session.values()],
  };
}

test('the guard goes on and off a tab: DNR in Chrome, DNR and webRequest in Firefox', async () => {
  for (const firefox of [false, true]) {
    const api = { declarativeNetRequest: dnr(), webRequest: { onBeforeRequest: event(), onBeforeSendHeaders: event() } };
    const remove = await guard.install({ api, runtime, firefox, extension: 'e', first: 5000 }, MANIFEST, 3);
    assert.equal(api.declarativeNetRequest.session.size, 5);
    assert.equal(api.webRequest.onBeforeRequest.listeners.length, firefox ? 1 : 0);
    if (firefox) {
      const [onRequest] = api.webRequest.onBeforeRequest.listeners;
      assert.deepEqual(onRequest({ method: 'GET', url: 'https://evil.example/' }), { cancel: true });
      const [onHeaders] = api.webRequest.onBeforeSendHeaders.listeners;
      assert.deepEqual(onHeaders({ requestHeaders: [] }), {});
    }
    await remove();
    assert.equal(api.declarativeNetRequest.session.size, 0);
    assert.equal(api.webRequest.onBeforeRequest.listeners.length, 0);
  }
});

test('a background that stopped mid-run has its rules cleared, and no one else\'s', async () => {
  const api = { declarativeNetRequest: dnr() };
  await api.declarativeNetRequest.updateSessionRules({ addRules: [{ id: 5 }, { id: guard.FIRST_ID }, { id: guard.FIRST_ID + 7 }] });
  await guard.clear(api);
  assert.deepEqual([...api.declarativeNetRequest.session.keys()], [5]);
  await guard.clear(api);
  assert.deepEqual([...api.declarativeNetRequest.session.keys()], [5]);
});

test('capture keeps the last value of each named header the page sends to the named hosts of its tab', () => {
  for (const mv3 of [true, false]) {
    const api = { webRequest: { onSendHeaders: event() } };
    const filters = [];
    api.webRequest.onSendHeaders.addListener = (fn, filter, extra) => {
      filters.push({ filter, extra });
      api.webRequest.onSendHeaders.listeners.push(fn);
    };
    const c = capture.start({ api, mv3 }, { headers: ['authorization'], hosts: ['api.store.example', '*.cdn.example'] }, 4);
    assert.deepEqual(filters[0].filter, { urls: ['https://api.store.example/*', 'https://*.cdn.example/*'], tabId: 4 });
    assert.deepEqual(filters[0].extra, mv3 ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders']);
    const send = (tabId, url, headers) => api.webRequest.onSendHeaders.fire({ tabId, url, requestHeaders: headers });
    send(4, 'https://api.store.example/graphql', [{ name: 'Authorization', value: 'Bearer one' }, { name: 'Cookie', value: 'c' }]);
    send(4, 'https://a.cdn.example/x', [{ name: 'authorization', value: 'Bearer two' }]);
    send(5, 'https://api.store.example/graphql', [{ name: 'authorization', value: 'Bearer other-tab' }]);
    send(4, 'https://www.store.example/', [{ name: 'authorization', value: 'Bearer other-host' }]);
    send(4, 'https://api.store.example/x', undefined);
    send(4, 'https://api.store.example/x', [{ name: 'authorization', value: undefined }]);
    assert.equal(c.captured('authorization', ['api.store.example']), 'Bearer one');
    assert.equal(c.captured('authorization', ['api.store.example', '*.cdn.example']), 'Bearer two');
    assert.equal(c.captured('cookie', ['api.store.example']), null);
    c.stop();
    assert.equal(api.webRequest.onSendHeaders.listeners.length, 0);
    assert.equal(c.captured('authorization', ['api.store.example']), null);
  }
  assert.equal(capture.matches('*.x.example', 'a.x.example'), true);
  assert.equal(capture.matches('*.x.example', 'x.example'), false);
});
