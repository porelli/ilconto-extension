// The adapters page and its user-scripts guide (runner/adapters.js), on a small fake DOM.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { inBrowser, load, tick } from './helpers/runner.mjs';

const page = load('runner/adapters.js');

/** Just enough DOM for the page: elements by id, children, text, events. */
function dom(ids) {
  const make = (tag) => {
    const el = {
      tag, children: [], dataset: {}, hidden: false, disabled: false, className: '', listeners: {},
      // As the DOM does: text is a child, before what is appended later.
      get textContent() { return el.children.map((c) => c.textContent).join(''); },
      set textContent(v) { el.children = [{ textContent: String(v) }]; },
      append: (...kids) => el.children.push(...kids),
      appendChild: (kid) => el.children.push(kid),
      replaceChildren: (...kids) => { el.children = kids; },
      addEventListener: (type, fn) => { (el.listeners[type] ||= []).push(fn); },
      click: () => (el.listeners.click || []).map((fn) => fn()),
    };
    return el;
  };
  const byId = Object.fromEntries(ids.map((id) => [id, make('div')]));
  return { byId, doc: { getElementById: (id) => byId[id], createElement: make } };
}
const IDS = ['be-us-state', 'be-us-steps', 'be-us-open', 'be-us-check', 'be-list', 'be-list-empty', 'be-add-files', 'be-add', 'be-add-status'];

const LISTED = (state) => ({
  userScripts: state,
  adapters: [
    { id: 'shipped.bank', name: 'Shipped', version: '1.0', maintainer: 'Il Conto', hosts: ['bank.example'], outputs: [], origin: 'bundled', review: 'shipped', trust: [], reads: [], writes: [] },
    { id: 'local.broker', name: 'Broker', version: '2.0', maintainer: 'Me', hosts: ['broker.example', 'api.broker.example'], outputs: [], origin: 'local', review: 'local', trust: ['page_script', 'capture_header'], reads: [], writes: [] },
  ],
});

function fakeApi(state, over = {}) {
  const sent = [];
  let listed = LISTED(state);
  return {
    sent,
    set listed(v) { listed = v; },
    runtime: {
      id: 'ext',
      sendMessage: async (m) => {
        sent.push(m);
        if (m.action === 'adapters-list') return { ok: true, value: listed };
        if (m.action === 'adapter-install') return m.manifest.id === 'bad' ? { ok: false, error: { message: 'invalid adapter.json' } } : { ok: true, value: m.manifest.id };
        if (m.action === 'adapter-remove') return { ok: true, value: null };
        return undefined;
      },
    },
    permissions: { contains: async () => false, request: async () => true, ...over.permissions },
    tabs: { create: async (d) => sent.push(['create', d]) },
  };
}

test('the guide says what each browser needs, and how', () => {
  assert.equal(page.guide('on', true).text, 'Firefox runs local adapters as user scripts: there is nothing to switch on.');
  assert.equal(page.guide('on', false).text, 'User scripts are allowed: local adapters can run.');
  assert.match(page.guide('unsupported', true).text, /update Firefox/);
  assert.match(page.guide('unsupported', false).text, /update Chrome \(135 or later\)/);
  const off = page.guide('off', false, 'ext');
  assert.equal(off.open, true);
  assert.equal(off.url, 'chrome://extensions/?id=ext');
  assert.equal(off.steps[1], 'Switch on Allow User Scripts.');
  assert.deepEqual(page.origins(['a.example']), ['https://a.example/*']);
});

test('the two files are an adapter.json and an adapter.js, or the page says what is wrong', () => {
  assert.deepEqual(page.chosen([{ name: 'adapter.json', text: '{"hosts":["a.example"]}' }, { name: 'adapter.js', text: 'x' }]), { manifest: { hosts: ['a.example'] }, source: 'x' });
  assert.match(page.chosen([{ name: 'adapter.js', text: 'x' }]).error, /one adapter.json and one adapter.js/);
  assert.match(page.chosen([{ name: 'a.json', text: '{' }, { name: 'a.js', text: '' }]).error, /a.json isn't JSON/);
  assert.match(page.chosen([{ name: 'a.json', text: 'null' }, { name: 'a.js', text: '' }]).error, /declares no hosts/);
});

test('the page lists the adapters, flags what needs trust, removes a local one, and guides through allowing user scripts', async () => {
  const { byId, doc } = dom(IDS);
  const api = fakeApi('off');
  const p = page.createPage(doc, api, false);
  await p.refresh();
  assert.equal(byId['be-us-state'].textContent, 'Local adapters run as user scripts, which Chrome asks you to allow once for the extension.');
  assert.equal(byId['be-us-steps'].hidden, false);
  assert.equal(byId['be-us-steps'].children.length, 3);
  assert.equal(byId['be-us-open'].hidden, false);
  byId['be-us-open'].click();
  assert.deepEqual(api.sent.at(-1), ['create', { url: 'chrome://extensions/?id=ext' }]);
  const [shipped, local] = byId['be-list'].children;
  assert.match(shipped.textContent, /Shipped 1\.0Shipped with the extension · by Il Conto · reaches bank\.example/);
  assert.equal(shipped.children.length, 2, 'no remove button');
  assert.match(local.textContent, /runs code in the page: needs trust/);
  assert.match(local.textContent, /reads headers the page sends: needs trust/);
  assert.match(local.textContent, /Local, unreviewed · by Me · reaches broker\.example, api\.broker\.example/);
  assert.equal(byId['be-list-empty'].hidden, true);
  // Allowed now: Check again says so.
  api.listed = { userScripts: 'on', adapters: [] };
  byId['be-us-check'].click();
  await tick();
  assert.equal(byId['be-us-state'].textContent, 'User scripts are allowed: local adapters can run.');
  assert.equal(byId['be-us-open'].hidden, true);
  assert.equal(byId['be-list-empty'].hidden, false);
  api.listed = LISTED('on');
  await p.refresh();
  byId['be-list'].children[1].children[2].click();
  await tick();
  assert.deepEqual(api.sent.find((m) => m.action === 'adapter-remove'), { action: 'adapter-remove', id: 'local.broker' });
});

test('adding a local adapter asks for its hosts first, then keeps it', async () => {
  const { byId, doc } = dom(IDS);
  const file = (name, text) => ({ name, text: async () => text });
  const manifest = { id: 'local.x', hosts: ['x.example'] };
  const api = fakeApi('on');
  const p = page.createPage(doc, api, true);
  assert.equal(await p.add(), false, 'nothing picked');
  await p.pick([file('adapter.js', 'x')]);
  assert.equal(byId['be-add'].disabled, true);
  assert.match(byId['be-add-status'].textContent, /Choose one adapter.json/);
  byId['be-add-files'].listeners.change[0]({ target: { files: [file('adapter.json', JSON.stringify(manifest)), file('adapter.js', 'defineAdapter(() => {})')] } });
  await tick();
  assert.equal(byId['be-add'].disabled, false);
  assert.equal(byId['be-add-status'].textContent, '');
  byId['be-add'].click();
  await tick();
  assert.equal(byId['be-add-status'].textContent, 'Added local.x.');
  assert.equal(byId['be-add-status'].className, 'be-status success');
  assert.deepEqual(api.sent.find((m) => m.action === 'adapter-install'), { action: 'adapter-install', manifest, source: 'defineAdapter(() => {})' });

  const refusing = fakeApi('on', { permissions: { contains: async () => false, request: async () => false } });
  const q = page.createPage(doc, refusing, true);
  await q.pick([file('adapter.json', JSON.stringify(manifest)), file('adapter.js', 'x')]);
  assert.equal(await q.add(), false);
  assert.match(byId['be-add-status'].textContent, /needs to reach x\.example: allow it to add the adapter/);

  const granted = fakeApi('on', { permissions: { contains: async () => true, request: async () => assert.fail('asked again') } });
  const r = page.createPage(doc, granted, true);
  await r.pick([file('adapter.json', JSON.stringify({ id: 'bad', hosts: ['x.example'] })), file('adapter.js', 'x')]);
  assert.equal(await r.add(), false);
  assert.equal(byId['be-add-status'].textContent, 'Not added: invalid adapter.json');

  const silent = fakeApi('on');
  silent.runtime.sendMessage = async () => undefined;
  await assert.rejects(page.createPage(doc, silent, false).refresh(), /the extension didn't answer/);
});

test('in its page the file starts the page, and tells Firefox from Chrome', async () => {
  const { byId, doc } = dom(IDS);
  const api = fakeApi('on');
  const ctx = inBrowser(['runner/adapters.js'], { document: doc, chrome: api });
  await tick();
  assert.equal(byId['be-us-state'].textContent, 'User scripts are allowed: local adapters can run.');
  assert.equal(typeof ctx.IlContoAdaptersPage.add, 'function');
  assert.equal(page.isFirefox({ browser: { runtime: { getBrowserInfo() {} } } }), true);
  assert.equal(page.isFirefox({ browser: { runtime: {} } }), false);
  assert.equal(page.isFirefox({}), false);
});
