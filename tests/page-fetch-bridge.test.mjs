// Il Conto extension: the page-context fetch bridge refuses what it must.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const BRIDGE = fs.readFileSync(new URL('../content/page-fetch-bridge.js', import.meta.url), 'utf8');
const PAGE = 'https://www.costco.ca';

// The bridge in a page at PAGE, injected with `hosts` as its data-hosts.
function page({ hosts = 'www.costco.ca ecom-api.costco.com', withScript = true } = {}) {
  const listeners = [];
  const posted = [];
  const fetched = [];
  const window = {
    location: { origin: PAGE, hostname: 'www.costco.ca' },
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    // postMessage clones, as the browser does (and out of the vm realm).
    postMessage: (message, targetOrigin) => posted.push(structuredClone({ message, targetOrigin })),
  };
  const context = {
    window,
    URL,
    document: { currentScript: withScript ? { getAttribute: (n) => (n === 'data-hosts' ? hosts : null) } : null },
    fetch: async (url, opts) => {
      fetched.push({ url, opts });
      if (url.includes('/fails')) throw new Error('Failed to fetch');
      // With redirect: 'manual', a redirect answers as an opaque response.
      if (url.includes('/redirects')) return { type: 'opaqueredirect', ok: false, status: 0, text: async () => '' };
      return { type: 'basic', ok: true, status: 200, text: async () => 'synthetic body' };
    },
  };
  vm.createContext(context);
  vm.runInContext(BRIDGE, context);
  // Deliver a message as the browser would; source defaults to this window.
  const deliver = async (data, { source = window, origin = PAGE } = {}) => {
    for (const fn of listeners) await fn({ data, source, origin });
  };
  const request = (url, extra = {}) => ({ type: 'be-fetch-request', callId: 'c1', url, options: {}, ...extra });
  const replies = () => posted.filter((p) => p.message.type === 'be-fetch-response');
  return { window, deliver, request, posted, fetched, replies };
}

test('announces itself to the page origin only', () => {
  const p = page();
  assert.deepEqual(p.posted, [{ message: { type: 'be-fetch-bridge-ready' }, targetOrigin: PAGE }]);
});

test('fetches a declared host and replies to the page origin, not *', async () => {
  const p = page();
  await p.deliver(p.request('https://ecom-api.costco.com/orders/graphql', { options: { method: 'POST', body: '{}' } }));
  assert.equal(p.fetched.length, 1);
  assert.equal(p.fetched[0].url, 'https://ecom-api.costco.com/orders/graphql');
  assert.equal(p.fetched[0].opts.method, 'POST');
  assert.equal(p.fetched[0].opts.credentials, 'include');
  assert.equal(p.fetched[0].opts.redirect, 'manual');
  assert.deepEqual(p.replies(), [{
    message: { type: 'be-fetch-response', callId: 'c1', ok: true, status: 200, body: 'synthetic body' },
    targetOrigin: PAGE,
  }]);
});

test('a relative URL resolves against the page, which is declared', async () => {
  const p = page();
  await p.deliver(p.request('/AccountLogon'));
  assert.equal(p.fetched[0].url, 'https://www.costco.ca/AccountLogon');
});

test('a failed fetch replies with the error, to the page origin', async () => {
  const p = page();
  await p.deliver(p.request('https://www.costco.ca/fails'));
  assert.equal(p.replies()[0].message.error, 'Failed to fetch');
  assert.equal(p.replies()[0].targetOrigin, PAGE);
});

test('refuses a redirect, which could lead to an undeclared host, without reading it', async () => {
  const p = page();
  await p.deliver(p.request('https://www.costco.ca/redirects'));
  assert.equal(p.fetched.length, 1);
  assert.equal(p.fetched[0].opts.redirect, 'manual');
  assert.deepEqual(p.replies(), [{
    message: {
      type: 'be-fetch-response', callId: 'c1', ok: false, status: 0, body: '',
      error: 'Refused: www.costco.ca answered with a redirect, which is not followed',
    },
    targetOrigin: PAGE,
  }]);
});

test('refuses a message from another window or frame, without replying', async () => {
  const p = page();
  await p.deliver(p.request('https://www.costco.ca/orders'), { source: { other: 'frame' } });
  assert.equal(p.fetched.length, 0);
  assert.equal(p.replies().length, 0);
});

test('refuses a message from another origin, without replying', async () => {
  const p = page();
  await p.deliver(p.request('https://www.costco.ca/orders'), { origin: 'https://ads.example.test' });
  assert.equal(p.fetched.length, 0);
  assert.equal(p.replies().length, 0);
});

test('ignores messages that are not fetch requests', async () => {
  const p = page();
  await p.deliver(null);
  await p.deliver({ type: 'something-else', url: 'https://www.costco.ca/' });
  assert.equal(p.fetched.length, 0);
  assert.equal(p.replies().length, 0);
});

for (const [why, url, error] of [
  ['an undeclared host', 'https://attacker.example.test/steal', 'Refused: attacker.example.test is not a declared host'],
  ['a look-alike host', 'https://www.costco.ca.example.test/', 'Refused: www.costco.ca.example.test is not a declared host'],
  ['a parent domain of a declared host', 'https://costco.com/', 'Refused: costco.com is not a declared host'],
  ['plain http on a declared host', 'http://www.costco.ca/orders', 'Refused: only https URLs'],
  ['another scheme', 'data:text/plain,hi', 'Refused: only https URLs'],
  ['another port on a declared host', 'https://www.costco.ca:8443/orders', 'Refused: www.costco.ca:8443 is not a declared host'],
  ['credentials in the URL', 'https://user:pw@www.costco.ca/', 'Refused: www.costco.ca is not a declared host'],
  ['a URL that is not one', 'https://[bad', 'Refused: not a URL'],
]) {
  test(`refuses ${why}, replying with the reason to the page origin`, async () => {
    const p = page();
    await p.deliver(p.request(url));
    assert.equal(p.fetched.length, 0);
    assert.deepEqual(p.replies(), [{
      message: { type: 'be-fetch-response', callId: 'c1', ok: false, status: 0, body: '', error },
      targetOrigin: PAGE,
    }]);
  });
}

test('with no declared hosts it refuses everything, the page itself too', async () => {
  for (const options of [{ hosts: '' }, { withScript: false }]) {
    const p = page(options);
    await p.deliver(p.request('/orders'));
    assert.equal(p.fetched.length, 0);
    assert.equal(p.replies()[0].message.error, 'Refused: www.costco.ca is not a declared host');
  }
});
