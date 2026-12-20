// The adapters page and its user-scripts guide (runner/adapters.js), on a small fake DOM.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, inBrowser, load, tick } from './helpers/runner.mjs';
import './helpers/source-pages.mjs';

const page = load('runner/adapters.js');

/** Just enough DOM for the page: elements by id, children, text, events. */
function dom(ids) {
  const make = (tag) => {
    const el = {
      tag, children: [], dataset: {}, style: {}, hidden: false, disabled: false, className: '', listeners: {},
      // As the DOM does: text is a child, before what is appended later.
      get textContent() { return el.children.map((c) => c.textContent).join(''); },
      set textContent(v) { el.children = [{ textContent: String(v) }]; },
      append: (...kids) => el.children.push(...kids),
      appendChild: (kid) => el.children.push(kid),
      replaceChildren: (...kids) => { el.children = kids; },
      addEventListener: (type, fn) => { (el.listeners[type] ||= []).push(fn); },
      attributes: {},
      setAttribute: (name, value) => { el.attributes[name] = String(value); },
      getAttribute: (name) => (name in el.attributes ? el.attributes[name] : null),
      click: () => (el.listeners.click || []).map((fn) => fn()),
    };
    return el;
  };
  const byId = Object.fromEntries(ids.map((id) => [id, make('div')]));
  return { byId, doc: { getElementById: (id) => byId[id], createElement: make } };
}
const IDS = ['be-status', 'be-ai-on', 'be-ai-state', 'be-ai-connect', 'be-ai-connect-page', 'be-ai-code', 'be-update', 'be-update-lines', 'be-update-diff', 'be-update-approve', 'be-update-status', 'be-us-state', 'be-us-steps', 'be-us-open', 'be-us-check', 'be-list', 'be-list-empty', 'be-add-files', 'be-add', 'be-add-status', 'be-approve', 'be-approve-lines', 'be-filter', 'be-filter-text', 'be-filter-origin', 'be-filter-update', 'be-filter-count', 'be-filter-clear', 'be-filter-all', 'be-filter-all-row', 'be-filter-all-label'];

const LISTED = (state) => ({
  userScripts: state,
  adapters: [
    { id: 'shipped.bank', name: 'Shipped', version: '1.0', maintainer: 'Il Conto', hosts: ['bank.example'], outputs: [], origin: 'bundled', review: 'shipped', trust: [], reads: [], writes: [], storage: [] },
    { id: 'local.broker', name: 'Broker', version: '2.0', maintainer: 'Me', hosts: ['broker.example', 'api.broker.example'], outputs: [], origin: 'local', review: 'local', trust: ['page_script', 'capture_header'], reads: [], writes: [{ method: 'POST', url: 'https://broker.example/graphql', graphql: true }], storage: [] },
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
      getURL: (f) => `chrome-extension://ext/${f}`,
      sendMessage: async (m) => {
        sent.push(m);
        if (m.action === 'adapters-list') return { ok: true, value: listed };
        if (m.action === 'adapter-install' && m.manifest.id === 'shipped') return { ok: false, error: { code: 'failed', message: 'shipped is a site script the extension ships', word: 'error_shipped', params: { id: 'shipped' } } };
        if (m.action === 'adapter-install') return m.manifest.id === 'bad' ? { ok: false, error: { message: 'invalid adapter.json' } } : { ok: true, value: m.manifest.id };
        if (m.action === 'adapter-review') {
          if (m.manifest.id === 'unreadable') return { ok: false, error: { message: 'invalid adapter.json: hosts' } };
          const update = m.manifest.id === 'local.update' ? { version: '0.9', added: ['new.example'] } : null;
          const parties = (m.manifest.third_parties || []).map((t) => ({ host: t.domain, purpose: t.purpose, may: t.may || ['scripts'] }));
          return { ok: true, value: { id: m.manifest.id, name: 'X', version: '1.0', hosts: m.manifest.hosts, host_purposes: [], third_parties: parties, grants: parties.map((t) => `${t.host} (${t.may.join(', ')})`), known_blocked: [], writes: [], trust: [], reads: [], storage: [], update } };
        }
        if (m.action === 'adapter-remove') return { ok: true, value: null };
        return undefined;
      },
    },
    permissions: { contains: async () => false, request: async () => true, ...over.permissions },
    tabs: { create: async (d) => sent.push(['create', d]) },
  };
}

test('the guide says what each browser needs, and how', () => {
  assert.equal(page.guide('on', true).text, 'Firefox runs local site scripts as they are: there is nothing to switch on.');
  assert.equal(page.guide('on', false).text, 'Allowed: local site scripts can run.');
  assert.match(page.guide('unsupported', true).text, /update Firefox/);
  assert.match(page.guide('unsupported', false).text, /update Chrome \(135 or later\)/);
  const off = page.guide('off', false, 'ext', 145);
  assert.equal(off.open, "Open Il Conto's details");
  assert.equal(off.url, 'chrome://extensions/?id=ext');
  assert.equal(off.steps[1], 'Switch on Allow User Scripts.');
  assert.equal(page.guide('off', false, 'ext', null).steps[1], 'Switch on Allow User Scripts.');
  // Before Chrome 138 there is no switch of the extension's: Developer mode allows them.
  const old = page.guide('off', false, 'ext', 137);
  assert.equal(old.text, 'Chrome 137 runs local site scripts only in Developer mode.');
  assert.equal(old.steps[1], 'Switch on Developer mode, at the top right.');
  assert.deepEqual([old.open, old.url], ['Open the extensions page', 'chrome://extensions/']);
  assert.equal(page.chromeVersion('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36'), 137);
  assert.equal(page.chromeVersion('Mozilla/5.0 Firefox/153.0'), null);
  assert.deepEqual(page.origins(['a.example']), ['https://a.example/*']);
});

test('the two files are an adapter.json and an adapter.js, or the page says what is wrong', () => {
  assert.deepEqual(page.chosen([{ name: 'adapter.json', text: '{"hosts":["a.example"]}' }, { name: 'adapter.js', text: 'x' }]), { manifest: { hosts: ['a.example'] }, source: 'x', json: '{"hosts":["a.example"]}' });
  assert.match(page.chosen([{ name: 'adapter.js', text: 'x' }]).error, /one adapter.json and one adapter.js/);
  assert.match(page.chosen([{ name: 'a.json', text: '{' }, { name: 'a.js', text: '' }]).error, /a.json isn't JSON/);
  assert.match(page.chosen([{ name: 'a.json', text: 'null' }, { name: 'a.js', text: '' }]).error, /declares no hosts/);
});

test('the page lists the adapters, flags what needs trust, removes a local one, and guides through allowing user scripts', async () => {
  const { byId, doc } = dom(IDS);
  const api = fakeApi('off');
  const p = page.createPage(doc, api, false, 145);
  await p.refresh();
  assert.equal(byId['be-us-state'].textContent, 'Chrome asks you to allow local site scripts once for the extension.');
  assert.equal(byId['be-us-open'].textContent, "Open Il Conto's details");
  assert.equal(byId['be-us-steps'].hidden, false);
  assert.equal(byId['be-us-steps'].children.length, 3);
  assert.equal(byId['be-us-open'].hidden, false);
  byId['be-us-open'].click();
  assert.deepEqual(api.sent.at(-1), ['create', { url: 'chrome://extensions/?id=ext' }]);
  const [shipped, local] = byId['be-list'].children;
  // What it sends is on its Details page, not in the list (S30).
  assert.equal(shipped.textContent, 'Shipped 1.0Shipped with the extension · by Il Conto · reaches only bank.exampleDetails');
  assert.equal(shipped.children.length, 3, 'no remove button');
  // Each adapter links to its Details page, named for it.
  assert.equal(shipped.children[2].attributes.href, 'adapter-details.html?id=shipped.bank');
  assert.equal(shipped.children[2].attributes['aria-label'], 'Details of Shipped');
  assert.equal(shipped.children[2].textContent, 'Details');
  assert.doesNotMatch(local.textContent, /Sends POST/);
  assert.equal(local.children[3].attributes['aria-label'], 'Remove Broker', 'each Remove names its adapter');
  assert.match(local.textContent, /runs code in the page: needs trust/);
  assert.match(local.textContent, /reads headers the page sends: needs trust/);
  assert.match(local.textContent, /Local, unreviewed · by Me · reaches only broker\.example, api\.broker\.example/);
  assert.equal(byId['be-list-empty'].hidden, true);
  // Allowed now: Check again says so.
  api.listed = { userScripts: 'on', adapters: [] };
  byId['be-us-check'].click();
  await tick();
  assert.equal(byId['be-us-state'].textContent, 'Allowed: local site scripts can run.');
  assert.equal(byId['be-us-open'].hidden, true);
  assert.equal(byId['be-list-empty'].hidden, false);
  api.listed = LISTED('on');
  await p.refresh();
  byId['be-list'].children[1].children[3].click();
  await tick();
  assert.deepEqual(api.sent.find((m) => m.action === 'adapter-remove'), { action: 'adapter-remove', id: 'local.broker' });
});

test('what the person approves: the domains, the writes, the capabilities; an update, the domains it adds', () => {
  const review = {
    name: 'Broker', version: '1.1', hosts: ['broker.example'], host_purposes: [], third_parties: [], known_blocked: [], trust: ['page_script'], reads: ['read_storage', 'download'], storage: ['session'],
    writes: [{ method: 'POST', url: 'https://broker.example/graphql', graphql: true }, { method: 'POST', url: 'https://broker.example/login', graphql: false, refresh: true }],
    update: null,
  };
  assert.deepEqual(page.approval(review), {
    lines: [
      'Broker may reach only: broker.example.',
      'It may send: POST https://broker.example/graphql (GraphQL queries only); POST https://broker.example/login (token refresh).',
      'It runs code in the page: this needs your trust.',
      "It reads the page's storage: session.",
      'It downloads files from those domains.',
    ],
    button: 'Approve and add',
  });
  assert.equal(page.approval({ ...review, reads: ['download', 'pdf'] }).lines.at(-1), 'It reads the PDF statements this run saved; makes no request.');
  // A page cookie it reads: flagged, and named (Il Conto's ADR-1246).
  assert.deepEqual(page.approval({ ...review, trust: ['read_cookie'], reads: [], storage: [], cookies: ['csrftoken'] }).lines.slice(2), [
    "It reads cookies of the site's page, which may be your sign-in: this needs your trust.",
    "It reads these cookies of the site's page: csrftoken.",
  ]);
  const update = page.approval({ ...review, writes: [], trust: [], reads: [], storage: [], update: { version: '1.0', added: ['api.broker.example'] } });
  assert.deepEqual(update.lines.slice(0, 2), ['This updates Broker 1.0 to 1.1.', 'It adds domains, third parties or what Il Conto tells it, which need your approval: api.broker.example.']);
  assert.equal(update.lines[3], 'It sends nothing: it only reads.');
  assert.equal(update.button, 'Approve and update');
  assert.equal(page.approval({ ...review, update: { version: '1.0', added: [] } }).lines[1], 'It adds no domain.');
  // What Il Conto tells it it already has (its `known`, ADR-1329): each kind of the stores, what it is; an update adding one names it.
  const knowing = page.approval({ ...review, known: ['receipts', 'item_details', 'other'], stores: ['Example Store', 'Outlet'], update: { version: '1.0', added: ['known item_details', 'known other', 'api.broker.example'] } });
  assert.deepEqual(knowing.lines.slice(1, 6), [
    "It adds domains, third parties or what Il Conto tells it, which need your approval: which items' details it already has, known other, api.broker.example.",
    'Broker may reach only: broker.example.',
    'Il Conto tells this site script which orders and receipts it already has from Example Store, Outlet.',
    "Il Conto tells this site script which items' details it already has from Example Store, Outlet.",
    'Their numbers only, never names or amounts, and only yours, for a run that sends to your Il Conto alone: it skips the pages it would only read again.',
  ]);
  assert.equal(page.grantText('known receipts'), 'which orders and receipts it already has');
  // Each host's own purpose (ADR-1009), and the known blocked hosts with their notes, which stay blocked (ADR-1011).
  const said = page.approval({
    ...review,
    host_purposes: [{ host: 'broker.example', purpose: 'Its accounts' }],
    known_blocked: [{ host: 'tracker.example', note: 'A synthetic tracker, not needed, blocked' }],
  });
  assert.deepEqual(said.lines.slice(0, 4), [
    'Broker may reach only: broker.example.',
    'broker.example: Its accounts.',
    globalThis.IlContoI18n.say('en', page.KNOWN_BLOCKED),
    'tracker.example: A synthetic tracker, not needed, blocked',
  ]);
  assert.match(globalThis.IlContoI18n.say('en', page.KNOWN_BLOCKED), /They stay blocked: listing them allows nothing\.$/);
  // The known page writes with their notes, which stay blocked (ADR-1011's amendment of 2026-11-27).
  const writes = page.approval({ ...review, known_page_writes: [{ method: 'POST', url: 'https://broker.example/rb_{id}', note: 'A synthetic beacon, not needed, blocked' }] });
  const at = writes.lines.indexOf(globalThis.IlContoI18n.say('en', page.KNOWN_WRITES));
  assert.ok(at > 0);
  assert.equal(writes.lines[at + 1], 'POST https://broker.example/rb_{id}: A synthetic beacon, not needed, blocked');
  assert.match(globalThis.IlContoI18n.say('en', page.KNOWN_WRITES), /don't stop a run: listing them allows nothing\.$/);
  // The third parties the site can't run without (ADR-1002 decision 31): why, and what the page may load from each.
  const parties = page.approval({
    ...review,
    third_parties: [
      { host: 'p11.techlab-cdn.com', purpose: "the site's bot check", may: ['scripts'] },
      { host: 'reader.example', purpose: 'a reader', may: ['scripts', 'reads'] },
      { host: 'api.reader.example', purpose: 'reads only', may: ['reads'] },
      { host: 'pictures.example', purpose: 'its pictures', may: ['images'] },
    ],
  });
  assert.deepEqual(parties.lines.slice(1, 5), [
    "Allowed by the site script: the site's bot check. During a run the page may load its scripts (GET only) from p11.techlab-cdn.com; nothing else, no frame, no write.",
    'Allowed by the site script: a reader. During a run the page may load its scripts and reads (GET only) from reader.example; nothing else, no frame, no write.',
    'Allowed by the site script: reads only. During a run the page may load its reads (GET only) from api.reader.example; nothing else, no frame, no write.',
    'Allowed by the site script: its pictures. During a run the page may load its pictures (GET only) from pictures.example; nothing else, no frame, no write.',
  ]);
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
  // Said beside it and in the page's one status region (the redesign of 2026-12-19): no region of its own.
  assert.equal(byId['be-add-status'].attributes.role, undefined);
  // What it may do, shown before it is added.
  assert.equal(byId['be-approve'].hidden, false);
  assert.equal(byId['be-approve-lines'].children[0].textContent, 'X may reach only: x.example.');
  assert.equal(byId['be-add'].textContent, 'Approve and add');
  byId['be-add'].click();
  await tick();
  assert.equal(byId['be-add-status'].textContent, 'Added local.x.');
  assert.equal(byId['be-add-status'].className, 'be-status success');
  assert.equal(byId['be-approve'].hidden, true);
  assert.equal(byId['be-add'].textContent, 'Add');
  assert.deepEqual(api.sent.find((m) => m.action === 'adapter-install'), { action: 'adapter-install', manifest, source: 'defineAdapter(() => {})', json: JSON.stringify(manifest), approved: ['x.example'] });
  // An update, approved with its new domain.
  await p.pick([file('adapter.json', JSON.stringify({ id: 'local.update', hosts: ['x.example', 'new.example'] })), file('adapter.js', 'x')]);
  assert.match(byId['be-approve-lines'].textContent, /It adds domains, third parties or what Il Conto tells it, which need your approval: new\.example\./);
  assert.equal(await p.add(), true);
  assert.equal(byId['be-add-status'].textContent, 'Updated local.update.');
  // Its third parties (ADR-1002 decision 31) are approved with its domains, each with what it may.
  const party = { id: 'local.party', hosts: ['x.example'], third_parties: [{ domain: 'p11.techlab-cdn.com', purpose: "the site's bot check" }] };
  await p.pick([file('adapter.json', JSON.stringify(party)), file('adapter.js', 'x')]);
  assert.match(byId['be-approve-lines'].textContent, /Allowed by the site script: the site's bot check\./);
  assert.equal(await p.add(), true);
  assert.deepEqual(api.sent.filter((m) => m.action === 'adapter-install').at(-1).approved, ['x.example', 'p11.techlab-cdn.com (scripts)']);
  // One the runtime can't read: said at once, nothing to approve.
  await p.pick([file('adapter.json', JSON.stringify({ id: 'unreadable', hosts: [] })), file('adapter.js', 'x')]);
  assert.equal(byId['be-add-status'].textContent, 'Not added: invalid adapter.json: hosts');
  assert.equal(byId['be-status'].textContent, 'Not added: invalid adapter.json: hosts');
  assert.equal(byId['be-approve'].hidden, true);
  assert.equal(byId['be-add'].disabled, true);

  const refusing = fakeApi('on', { permissions: { contains: async () => false, request: async () => false } });
  const q = page.createPage(doc, refusing, true);
  await q.pick([file('adapter.json', JSON.stringify(manifest)), file('adapter.js', 'x')]);
  assert.equal(await q.add(), false);
  assert.match(byId['be-add-status'].textContent, /needs to reach x\.example: allow it to add the site script/);

  const granted = fakeApi('on', { permissions: { contains: async () => true, request: async () => assert.fail('asked again') } });
  const r = page.createPage(doc, granted, true);
  await r.pick([file('adapter.json', JSON.stringify({ id: 'bad', hosts: ['x.example'] })), file('adapter.js', 'x')]);
  assert.equal(await r.add(), false);
  assert.equal(byId['be-add-status'].textContent, 'Not added: invalid adapter.json');
  // The background's coded error: worded by the page, from its key and values (runner/i18n.js).
  await r.pick([file('adapter.json', JSON.stringify({ id: 'shipped', hosts: ['x.example'] })), file('adapter.js', 'x')]);
  assert.equal(await r.add(), false);
  assert.equal(byId['be-add-status'].textContent, 'Not added: shipped is a site script the extension ships');

  const silent = fakeApi('on');
  silent.runtime.sendMessage = async () => undefined;
  await assert.rejects(page.createPage(doc, silent, false).refresh(), /the extension didn't answer/);
});

test('in its page the file starts the page, and tells Firefox from Chrome', async () => {
  const { byId, doc } = dom(IDS);
  const api = fakeApi('on');
  const ctx = inBrowser(['runner/adapters.js'], { document: doc, chrome: api, navigator: { userAgent: 'Chrome/145.0' } });
  await tick();
  assert.equal(byId['be-us-state'].textContent, 'Allowed: local site scripts can run.');
  assert.equal(typeof ctx.IlContoAdaptersPage.add, 'function');
  assert.equal(page.isFirefox({ browser: { runtime: { getBrowserInfo() {} } } }), true);
  assert.equal(page.isFirefox({ browser: { runtime: {} } }), false);
  assert.equal(page.isFirefox({}), false);
});

test('an adapter from the catalogue says where it comes from and how far it was reviewed, and can be removed', () => {
  assert.equal(page.reviewText({ review: 'shipped' }), 'Shipped with the extension');
  assert.equal(page.reviewText({ review: 'local' }), 'Local, unreviewed');
  assert.equal(page.reviewText({ review: 'recipe', repository: 'Example adapters' }), 'From Example adapters, data only');
  assert.equal(page.reviewText({ review: 'reviewed', repository: 'Example adapters', reviewers: ['a', 'b'] }), 'From Example adapters, reviewed by a, b');
  assert.equal(page.reviewText({ review: 'unreviewed', repository: 'Example adapters', reviewers: [] }), 'From Example adapters, unreviewed');
  const { doc } = dom([]);
  const removed = [];
  const li = page.entry(doc, { ...LISTED('on').adapters[1], origin: 'catalogue', review: 'reviewed', repository: 'Example adapters', reviewers: ['a'] }, (id) => removed.push(id));
  assert.match(li.children[1].textContent, /^From Example adapters, reviewed by a · by Me/);
  li.children.at(-1).click();
  assert.deepEqual(removed, ['local.broker']);
  // From someone's repository: whose, "Not reviewed by Il Conto" (ADR-1182 decision 6).
  const someones = page.entry(doc, { ...LISTED('on').adapters[1], origin: 'catalogue', review: 'unreviewed', repository: "Alice's adapters", repository_url: 'https://alice.example/', key_id: 'A1B2C3D4E5F60718', official: false, reviewers: [] }, () => {});
  assert.match(someones.children[1].textContent, /Not reviewed by Il Conto: from Alice's adapters \(https:\/\/alice\.example\/\), key A1B2C3D4E5F60718\.$/);
  const noKey = page.entry(doc, { ...LISTED('on').adapters[1], origin: 'catalogue', review: 'unreviewed', repository: 'Old', repository_url: 'https://old.example/', key_id: null, official: false, reviewers: [] }, () => {});
  assert.match(noKey.children[1].textContent, /key \.$/);
  assert.doesNotMatch(li.children[1].textContent, /Not reviewed by Il Conto/, "Il Conto's own catalogue's, or a local one, needs no label");
});

test("each adapter shows its last run's domains, or that it hasn't run, and follows a run as it goes", async () => {
  const activity = load('runner/activity.js');
  const recorder = activity.createRecorder({ name: 'Shipped', institutions: [{ name: 'Example Bank', domain: 'bank.example' }], hosts: ['bank.example'] }, { kind: 'bundled', id: 'shipped.bank', version: '1.0' }, { now: () => 0 });
  recorder.contacted('bank.example', 'GET', 1);
  recorder.blocked('tracker.example', 'GET', 2, false);
  let kept = activity.keep(undefined, recorder.snapshot());
  const { byId, doc } = dom(IDS);
  const api = fakeApi('on');
  api.storage = { local: { get: async (key) => ({ [key]: kept }) }, onChanged: event() };
  const ctx = inBrowser(['vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js', 'runner/adapters.js'], { document: doc, chrome: api, navigator: { userAgent: 'Chrome/145.0' } });
  await tick();
  await tick();
  const [shipped, local] = byId['be-list'].children;
  const details = (li) => li.children.find((c) => c.className === 'be-adapter-activity');
  assert.equal(details(shipped).children[0].textContent, "Sites in Shipped's last run");
  assert.match(details(shipped).textContent, /Contacted \(1\).*bank\.example.*Example Bank.*Blocked \(1\).*tracker\.example/);
  assert.equal(details(local).children[1].textContent, globalThis.IlContoI18n.say('en', page.NOT_RUN));
  // One listener for the page; a run of the local adapter shows at once.
  assert.equal(api.storage.onChanged.listeners.length, 1);
  const other = activity.createRecorder({ name: 'Broker', institutions: [{ name: 'Broker', domain: 'broker.example' }], hosts: ['broker.example', 'api.broker.example'] }, { kind: 'local', id: 'local.broker', version: '2.0' }, { now: () => 0 });
  kept = activity.keep(kept, other.snapshot());
  api.storage.onChanged.fire({ [page.KEY]: { newValue: kept } }, 'local');
  api.storage.onChanged.fire({ unrelated: { newValue: 1 } }, 'local');
  assert.match(details(local).textContent, /Sites in this run.*Not contacted \(2\)/);
  // Listed again: the domains are read again.
  await ctx.IlContoAdaptersPage.refresh();
  assert.match(details(byId['be-list'].children[1]).textContent, /Not contacted \(2\)/);
  assert.equal(page.KEY, activity.KEY);
});

test('the AI switch: offered once connected, off until turned on; on, it connects again for adapters:build, the code shown (ADR-1180 decision 1)', async () => {
  const { byId, doc } = dom(IDS);
  let state = { on: false, connected: false, scope: false };
  let polls = 0;
  let fail = null;
  const api = fakeApi('on');
  const send = api.runtime.sendMessage;
  api.runtime.sendMessage = async (m) => {
    api.sent.push(m);
    if (m.action === 'ai-state') return { ok: true, value: state };
    if (m.action === 'ai-set') {
      if (!state.connected) return { ok: false, error: { code: 'not_connected', message: 'x', word: 'error_ai_connect_first', params: {} } };
      state = { ...state, on: m.on };
      return { ok: true, value: state };
    }
    if (m.action === 'ilconto-state') return { ok: true, value: { url: 'https://money.example' } };
    if (m.action === 'ilconto-connect') return fail ? { ok: false, error: { message: fail } } : { ok: true, value: { user_code: 'BCDF-GHJK', verification_uri: 'https://money.example/oauth/device', verification_uri_complete: polls < 0 ? undefined : 'https://money.example/oauth/device?user_code=BCDF-GHJK' } };
    if (m.action === 'ilconto-poll') {
      polls += 1;
      if (polls < 2) return { ok: true, value: { status: 'pending', interval: 1 } };
      state = { ...state, scope: true };
      return { ok: true, value: { status: 'connected' } };
    }
    return send(m);
  };
  const slept = [];
  const p = page.createPage(doc, api, true, null, null, { sleep: async (ms) => { slept.push(ms); } });
  await p.ai();
  assert.deepEqual([byId['be-ai-on'].checked, byId['be-ai-on'].disabled, byId['be-ai-connect-page'].hidden, byId['be-ai-connect'].hidden], [false, true, false, true]);
  assert.match(byId['be-ai-state'].textContent, /Connect the extension to your Il Conto first/);
  await p.switched(true);
  assert.match(byId['be-ai-state'].textContent, /Connect the extension to your Il Conto first/);
  state = { on: false, connected: true, scope: false };
  await p.ai();
  assert.equal(byId['be-ai-state'].textContent, 'Off: no AI button shows anywhere.');
  // On without the scope: connecting again, the code to approve, waiting for it.
  byId['be-ai-on'].checked = true;
  await Promise.all(byId['be-ai-on'].listeners.change.map((fn) => fn({ target: byId['be-ai-on'] })));
  assert.deepEqual(api.sent.find((m) => m.action === 'ilconto-connect'), { action: 'ilconto-connect', url: 'https://money.example', build: true });
  assert.deepEqual(api.sent.find((m) => Array.isArray(m) && m[0] === 'create'), ['create', { url: 'https://money.example/oauth/device?user_code=BCDF-GHJK' }]);
  assert.deepEqual(slept, [1000]);
  assert.equal(byId['be-ai-code'].textContent, 'Connected again: this browser can build site scripts.');
  assert.equal(byId['be-ai-state'].textContent, 'On: the side panel offers to build and repair site scripts.');
  // Without the scope again: said, with its button; a failed connect says why.
  state = { on: true, connected: true, scope: false };
  await p.ai();
  assert.equal(byId['be-ai-state'].textContent, 'Connect again to let this browser build site scripts.');
  assert.equal(byId['be-ai-connect'].hidden, false);
  fail = 'the instance is away';
  await byId['be-ai-connect'].listeners.click[0]();
  assert.equal(byId['be-ai-code'].textContent, "The extension couldn't connect again: the instance is away");
  fail = null;
  polls = -10;
  state = { on: true, connected: true, scope: false };
  await p.connectAgain();
  assert.ok(api.sent.some((m) => Array.isArray(m) && m[1].url === 'https://money.example/oauth/device'));
  // Off with the scope: nothing to connect.
  state = { on: true, connected: true, scope: true };
  await p.switched(false);
  assert.equal(state.on, false);
});

test("a waiting repair of the person's own: what it adds and its diff, approved here (ADR-1181 decision 1)", async () => {
  const { byId, doc } = dom(IDS);
  const api = fakeApi('on');
  const send = api.runtime.sendMessage;
  let approved = false;
  api.runtime.sendMessage = async (m) => {
    api.sent.push(m);
    if (m.action === 'build-update') {
      if (m.id === 'gone') return { ok: false, error: { message: 'gone has no repair waiting.', word: 'error_build_no_update', params: { id: 'gone' } } };
      return { ok: true, value: { id: 'local.mine', name: 'Mine', version: '0.1.1', from: '0.1.0', added: ['api.bank.example'], hosts: ['bank.example', 'api.bank.example'], host_purposes: [], third_parties: [], known_blocked: [], writes: [], trust: [], reads: [], storage: [], diff: [{ op: ' ', line: 'a' }, { op: '+', line: 'b' }] } };
    }
    if (m.action === 'build-update-approve') {
      approved = true;
      return { ok: true, value: m.id };
    }
    return send(m);
  };
  let allow = false;
  api.permissions = { contains: async () => false, request: async () => allow };
  const p = page.createPage(doc, api, true);
  assert.equal(await p.update('gone'), null);
  assert.equal(byId['be-update-status'].textContent, 'gone has no repair waiting.');
  assert.equal(byId['be-update-approve'].hidden, true);
  byId['be-update-approve'].hidden = false;
  await p.update('local.mine');
  assert.equal(byId['be-update'].hidden, false);
  assert.match(byId['be-update-lines'].textContent, /from 0\.1\.0 to 0\.1\.1|0\.1\.0.*0\.1\.1/);
  assert.match(byId['be-update-lines'].textContent, /api\.bank\.example/);
  assert.equal(byId['be-update-diff'].textContent, '  a\n+ b');
  await byId['be-update-approve'].onclick();
  assert.equal(approved, false, 'not without its hosts');
  assert.match(byId['be-update-status'].textContent, /bank\.example, api\.bank\.example/);
  allow = true;
  await byId['be-update-approve'].onclick();
  assert.equal(approved, true);
  assert.equal(byId['be-update-status'].textContent, 'Updated local.mine.');
  // Built with the AI, and a repair, said in the list.
  const li = page.entry(doc, { id: 'local.example-bank', name: 'Example Bank (AI)', version: '0.1.0', maintainer: 'x', hosts: ['bank.example'], trust: [], writes: [], origin: 'local', review: 'local', built: true, repairs: { id: 'example.example-bank', version: '1.0.0' } }, () => {});
  assert.match(li.children[1].textContent, /Built with your Il Conto's AI, not reviewed/);
  assert.match(li.children[1].textContent, /Repairs example\.example-bank 1\.0\.0\./);
});

test('the filter: by name or domain, where each comes from, and those that need an update (finding #23)', async () => {
  const someones = { repository: "Alice's adapters", repository_url: 'https://alice.example/', key_id: 'A1B2C3D4E5F60718', official: false, reviewers: [] };
  const official = { repository: "Il Conto's catalogue", repository_url: 'https://catalogue.example/', key_id: 'K', official: true, reviewers: ['a'] };
  const base = LISTED('on').adapters;
  const listed = {
    userScripts: 'on',
    adapters: [
      base[0],
      base[1],
      { ...base[1], id: 'cat.store', name: 'Example Store', hosts: ['www.store.example'], origin: 'catalogue', review: 'reviewed', ...official },
      { ...base[1], id: 'alice.card', name: 'Card', hosts: ['card.example'], origin: 'catalogue', review: 'unreviewed', ...someones },
      { ...base[1], id: 'alice.recipe', name: 'Card recipe', hosts: ['card.example'], origin: 'recipe', review: 'recipe', ...someones },
      { ...base[1], id: 'bob.shop', name: 'Shop', hosts: ['shop.example'], origin: 'catalogue', review: 'unreviewed', ...someones, repository: "Bob's", repository_url: 'https://bob.example/' },
      { ...base[1], id: 'local.ai', name: 'Built', hosts: ['built.example'], origin: 'local', review: 'local', built: true },
    ],
  };
  assert.deepEqual(listed.adapters.map(page.originOf), ['bundled', 'local', 'catalogue', 'repository:https://alice.example/', 'repository:https://alice.example/', 'repository:https://bob.example/', 'local']);
  const { byId, doc } = dom(IDS);
  const api = fakeApi('on');
  api.listed = listed;
  const ask = api.runtime.sendMessage;
  // An update of Example Store waits for approval; Broker's last run found the site changed.
  api.runtime.sendMessage = async (m) => (m.action === 'updates-waiting' ? { ok: true, value: [{ id: 'cat.store', name: 'Example Store', version: '2.0' }] } : ask(m));
  const runs = { runs: { 'local.broker': { outcome: { outcome: 'site_changed', reason: null } }, 'shipped.bank': { outcome: { outcome: 'complete', reason: null } } } };
  api.storage = { local: { get: async (key) => ({ [key]: runs }) }, onChanged: event() };
  const activityUi = { createActivityUi: () => ({ render: () => null }) };
  const p = page.createPage(doc, api, false, 145, activityUi);
  await p.refresh();
  const shownNames = () => byId['be-list'].children.filter((li) => !li.hidden).map((li) => li.dataset.id);
  assert.equal(byId['be-filter'].hidden, false);
  assert.equal(shownNames().length, 7, 'all, before a filter');
  assert.deepEqual([byId['be-filter-count'].textContent, byId['be-filter-clear'].hidden], ['', true]);
  // Its origins: anywhere, then only those listed, each repository by name.
  assert.deepEqual(byId['be-filter-origin'].children.map((o) => [o.value, o.textContent]), [
    ['', 'Anywhere'], ['bundled', 'Bundled with the extension'], ['catalogue', "Il Conto's catalogue"],
    ['repository:https://alice.example/', "Repository: Alice's adapters"], ['repository:https://bob.example/', "Repository: Bob's"], ['local', 'Your local site scripts'],
  ]);
  // Flagged: the two that need an update, and why.
  const flag = (id) => byId['be-list'].children.find((li) => li.dataset.id === id).children[0].children.find((c) => c.className === 'be-needs-update');
  assert.equal(flag('cat.store').textContent, 'Needs an update: one waits for your approval');
  assert.equal(flag('local.broker').textContent, 'Needs an update: its last run found the site changed');
  assert.equal(flag('shipped.bank'), undefined);
  // By name, any case, or by a domain.
  byId['be-filter-text'].value = 'CARD';
  byId['be-filter-text'].listeners.input[0]();
  assert.deepEqual(shownNames(), ['alice.card', 'alice.recipe']);
  assert.equal(byId['be-filter-count'].textContent, 'Site scripts shown: 2 of 7');
  assert.equal(byId['be-filter-clear'].hidden, false);
  byId['be-filter-text'].value = ' api.broker ';
  assert.equal(p.applyFilter(), 1);
  assert.deepEqual(shownNames(), ['local.broker']);
  // By origin.
  byId['be-filter-text'].value = '';
  byId['be-filter-origin'].value = 'repository:https://alice.example/';
  byId['be-filter-origin'].listeners.change[0]();
  assert.deepEqual(shownNames(), ['alice.card', 'alice.recipe']);
  byId['be-filter-origin'].value = 'local';
  assert.deepEqual([p.applyFilter(), shownNames()], [2, ['local.broker', 'local.ai']]);
  // Needs an update, with an origin.
  byId['be-filter-update'].checked = true;
  byId['be-filter-update'].listeners.change[0]();
  assert.deepEqual(shownNames(), ['local.broker']);
  byId['be-filter-origin'].value = 'bundled';
  assert.equal(p.applyFilter(), 0);
  assert.equal(byId['be-filter-count'].textContent, 'No site script matches: change the filter, or clear it.');
  // Clear: every adapter back, the focus on the text.
  let focused = null;
  byId['be-filter-text'].focus = () => { focused = 'be-filter-text'; };
  byId['be-filter-clear'].click();
  assert.equal(shownNames().length, 7);
  assert.deepEqual([byId['be-filter-text'].value, byId['be-filter-origin'].value, byId['be-filter-update'].checked, focused], ['', '', false, 'be-filter-text']);
  // Listed again: the origin chosen stays while it still has adapters, else anywhere.
  byId['be-filter-origin'].value = 'catalogue';
  await p.refresh();
  assert.equal(byId['be-filter-origin'].value, 'catalogue');
  assert.deepEqual(shownNames(), ['cat.store']);
  api.listed = { userScripts: 'on', adapters: [base[0]] };
  await p.refresh();
  assert.deepEqual([byId['be-filter-origin'].value, shownNames()], ['', ['shipped.bank']]);
  // No adapters: no filter.
  api.listed = { userScripts: 'on', adapters: [] };
  await p.refresh();
  assert.equal(byId['be-filter'].hidden, true);
});

test('what needs an update, and what the filter lets through', () => {
  const waiting = [{ id: 'a' }];
  assert.equal(page.needsUpdate('a', waiting, undefined), 'adapters_needs_update_waiting');
  assert.equal(page.needsUpdate('b', waiting, { runs: { b: { outcome: { outcome: 'site_changed' } } } }), 'adapters_needs_update_changed');
  assert.equal(page.needsUpdate('b', [], { runs: { b: { outcome: null } } }), null);
  assert.equal(page.needsUpdate('b', [], { runs: {} }), null);
  assert.equal(page.needsUpdate('b', [], {}), null);
  const a = { id: 'x.bank', name: 'Bank', hosts: ['bank.example'], origin: 'bundled' };
  assert.equal(page.matches(a, {}, false), true);
  assert.equal(page.matches(a, { text: 'x.bank' }, false), true, 'by its id too');
  assert.equal(page.matches(a, { text: 'nope' }, false), false);
  assert.equal(page.matches(a, { origin: 'local' }, false), false);
  assert.equal(page.matches(a, { update: true }, false), false);
  assert.equal(page.matches(a, { update: true, origin: 'bundled' }, true), true);
  // Il Conto's catalogue's (or a repository's recipe whose catalogue is official).
  assert.equal(page.originOf({ origin: 'recipe', official: true }), 'catalogue');
  assert.equal(page.originOf({ origin: 'catalogue', official: null }), 'catalogue');
});

test('the filter, when the background can\'t say which updates wait: none flagged', async () => {
  const { byId, doc } = dom(IDS);
  const api = fakeApi('on');
  const p = page.createPage(doc, api, false, 145);
  await p.refresh();
  assert.ok(api.sent.some((m) => m.action === 'updates-waiting'));
  assert.equal(byId['be-list'].children.some((li) => li.children[0].children.some((c) => c.className === 'be-needs-update')), false);
  byId['be-filter-update'].checked = true;
  assert.equal(p.applyFilter(), 0);
  // An answer that isn't a list counts as none.
  api.runtime.sendMessage = async (m) => (m.action === 'adapters-list' ? { ok: true, value: LISTED('on') } : { ok: true, value: null });
  await p.refresh();
  // The person's own only (their local one), unless they ask for every one.
  assert.equal(p.clearFilter(), 1);
  byId['be-filter-all'].checked = true;
  assert.equal(p.applyFilter(), 2);
});

test('what waits comes first, with the way to review it; the person\'s own unless they ask for every one (S30)', async () => {
  const base = LISTED('on').adapters;
  const bundled = (id) => ({ ...base[0], id, name: id });
  const { byId, doc } = dom(IDS);
  const api = fakeApi('on');
  api.listed = { userScripts: 'on', adapters: [bundled('a.first'), bundled('b.ran'), bundled('c.changed'), bundled('d.waits'), base[1]] };
  const ask = api.runtime.sendMessage;
  api.runtime.sendMessage = async (m) => (m.action === 'updates-waiting'
    ? { ok: true, value: [{ id: 'd.waits', name: 'd.waits', repository: 'https://catalogue.example/', version: '2.0' }, { id: 'local.broker', name: 'Broker', local: true, version: '2.1' }] }
    : ask(m));
  const runs = { runs: { 'b.ran': { outcome: { outcome: 'complete', reason: null } }, 'c.changed': { outcome: { outcome: 'site_changed', reason: null } } } };
  api.storage = { local: { get: async (key) => ({ [key]: runs }) }, onChanged: event() };
  const p = page.createPage(doc, api, false, 145, { createActivityUi: () => ({ render: () => null }) });
  await p.refresh();
  const order = () => byId['be-list'].children.map((li) => li.dataset.id);
  const shown = () => byId['be-list'].children.filter((li) => !li.hidden).map((li) => li.dataset.id);
  // Waiting first, in the background's order, then the changed site, then the rest.
  assert.deepEqual(order(), ['d.waits', 'local.broker', 'c.changed', 'a.first', 'b.ran']);
  // A waiting one links to its review: the catalogue's, or a repair of the person's own on this page.
  const review = (id) => byId['be-list'].children.find((li) => li.dataset.id === id).children.find((c) => c.attributes && c.attributes.href && !c.attributes.href.startsWith('adapter-details'));
  assert.equal(review('d.waits').attributes.href, 'catalogue.html?repository=https%3A%2F%2Fcatalogue.example%2F&review=d.waits');
  assert.equal(review('d.waits').textContent, 'Review the update');
  assert.equal(review('d.waits').attributes['aria-label'], 'Review the update of d.waits');
  assert.equal(review('local.broker').attributes.href, 'adapters.html?update=local.broker');
  assert.equal(review('a.first'), undefined);
  // The person's own: what waits, changed or ran, and their local one; not the bundled one never run.
  assert.equal(byId['be-filter-all-row'].hidden, false);
  assert.equal(byId['be-filter-all-label'].textContent, 'Also the other site script the extension ships');
  assert.deepEqual(shown(), ['d.waits', 'local.broker', 'c.changed', 'b.ran']);
  assert.equal(byId['be-filter-count'].textContent, 'Site scripts shown: 4 of 5');
  assert.equal(byId['be-filter-clear'].hidden, true, 'nothing to clear');
  byId['be-filter-all'].checked = true;
  byId['be-filter-all'].listeners.change[0]();
  assert.deepEqual(shown(), order());
  assert.equal(byId['be-filter-count'].textContent, '');
  // With none of their own, or only their own, there is nothing to choose: every one shows.
  byId['be-filter-all'].checked = false;
  api.runtime.sendMessage = ask;
  api.storage = { local: { get: async (key) => ({ [key]: undefined }) }, onChanged: event() };
  api.listed = { userScripts: 'on', adapters: [bundled('a.first'), bundled('b.ran')] };
  await p.refresh();
  assert.equal(byId['be-filter-all-row'].hidden, true);
  assert.deepEqual(shown(), ['a.first', 'b.ran']);
  api.listed = { userScripts: 'on', adapters: [base[1]] };
  await p.refresh();
  assert.equal(byId['be-filter-all-row'].hidden, true);
  assert.deepEqual(shown(), ['local.broker']);
  assert.equal(page.ownOf(bundled('x'), undefined, null), false);
  assert.equal(page.ownOf(bundled('x'), { runs: {} }, null), false);
  assert.equal(page.ownOf(bundled('x'), {}, 'adapters_needs_update_waiting'), true);
});
