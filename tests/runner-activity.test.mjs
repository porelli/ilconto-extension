// A run's domains (runner/activity.js) and how the popup, the side panel and
// the adapters page show them (runner/activity-ui.js): the counts, the
// three groups, what each domain is, that nothing but hosts, methods'
// kinds, counts and times is kept, and the lists with their headings, on a
// small fake DOM. Synthetic hosts only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, fakeDom, inBrowser, load, tick } from './helpers/runner.mjs';

const activity = load('runner/activity.js');
const ui = load('runner/activity-ui.js');

const MANIFEST = {
  id: 'test.bank',
  name: 'Test Bank',
  version: '1.0.0',
  institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
  hosts: ['www.bank.example', 'api.bank.example', '*.cdn.example', 'auth.idp.example', 'unused.bank.example'],
  third_parties: [{ domain: 'idp.example', purpose: 'Signs you in' }],
  outputs: ['accounts'],
};
const ABOUT = { kind: 'bundled', id: 'test.bank', version: '1.0.0' };
const T = (s) => Date.parse(`2026-11-25T10:00:${String(s).padStart(2, '0')}Z`);

function recorded() {
  let ms = T(0);
  const changes = [];
  const r = activity.createRecorder(MANIFEST, ABOUT, { now: () => ms, onChange: () => changes.push(true) });
  r.contacted('www.bank.example', 'GET', T(1));
  r.contacted('www.bank.example', 'get', T(3));
  r.contacted('www.bank.example', 'POST', T(2));
  r.contacted('a.cdn.example', 'HEAD', T(4));
  r.contacted('auth.idp.example', 'OPTIONS', T(5));
  r.blocked('tracker.example', 'GET', T(6), false);
  r.blocked('tracker.example', 'POST', T(7), false);
  r.blocked('api.bank.example', 'GET', T(8), true);
  r.blocked('cdn.bank.example', 'GET', T(9), false);
  // The page's timing: a host the guard counted (left out), an allowed one
  // (left out), and one webRequest couldn't see.
  r.page([
    { host: 'tracker.example', at: '2026-11-25T10:00:06.000Z', last: '2026-11-25T10:00:07.000Z', count: 2 },
    { host: 'www.bank.example', at: '2026-11-25T10:00:01.000Z', last: '2026-11-25T10:00:03.000Z', count: 3 },
    { host: 'pixel.test', at: '2026-11-25T10:00:10.000Z', last: '2026-11-25T10:00:12.000Z', count: 4 },
  ]);
  return { r, changes, end: (s) => { ms = T(s); r.end(); } };
}

test('a run is counted by host: reads and writes, first and last time, live until it ends', () => {
  const { r, changes, end } = recorded();
  assert.equal(changes.length, 10, 'each change is said');
  const live = r.snapshot();
  assert.equal(live.live, true);
  assert.equal(live.ended, null);
  end(20);
  const kept = r.snapshot();
  assert.deepEqual(kept, {
    adapter: { kind: 'bundled', id: 'test.bank', version: '1.0.0', name: 'Test Bank' },
    institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
    hosts: MANIFEST.hosts,
    third_parties: [{ domain: 'idp.example', purpose: 'Signs you in' }],
    started: '2026-11-25T10:00:00.000Z',
    ended: '2026-11-25T10:00:20.000Z',
    live: false,
    contacted: [
      { host: 'www.bank.example', reads: 2, writes: 1, first: '2026-11-25T10:00:01.000Z', last: '2026-11-25T10:00:03.000Z' },
      { host: 'a.cdn.example', reads: 1, writes: 0, first: '2026-11-25T10:00:04.000Z', last: '2026-11-25T10:00:04.000Z' },
      { host: 'auth.idp.example', reads: 1, writes: 0, first: '2026-11-25T10:00:05.000Z', last: '2026-11-25T10:00:05.000Z' },
    ],
    blocked: [
      { host: 'tracker.example', reads: 1, writes: 1, unknown: 0, first: '2026-11-25T10:00:06.000Z', last: '2026-11-25T10:00:07.000Z' },
      { host: 'api.bank.example', reads: 0, writes: 1, unknown: 0, first: '2026-11-25T10:00:08.000Z', last: '2026-11-25T10:00:08.000Z' },
      { host: 'cdn.bank.example', reads: 1, writes: 0, unknown: 0, first: '2026-11-25T10:00:09.000Z', last: '2026-11-25T10:00:09.000Z' },
      { host: 'pixel.test', reads: 0, writes: 0, unknown: 4, first: '2026-11-25T10:00:10.000Z', last: '2026-11-25T10:00:12.000Z' },
    ],
  });
});

test('nothing but hosts, kinds of method, counts and times is kept: no path, query, body or header', () => {
  const r = activity.createRecorder({ ...MANIFEST, third_parties: undefined, capabilities: { page_script: true }, writes: [{ method: 'POST', url: 'https://www.bank.example/graphql?secret=1' }] }, { ...ABOUT, extra: 'x' }, { now: () => 0 });
  r.contacted('www.bank.example', 'POST', 1);
  r.blocked('evil.example', 'DELETE', 2, false);
  r.page([{ host: 'pixel.test', at: '1970-01-01T00:00:00.003Z', last: '1970-01-01T00:00:00.003Z', count: 1, path: '/secret?token=SYNTHETIC' }]);
  const kept = r.snapshot();
  assert.deepEqual(Object.keys(kept).sort(), ['adapter', 'blocked', 'contacted', 'ended', 'hosts', 'institutions', 'live', 'started', 'third_parties']);
  assert.deepEqual(Object.keys(kept.adapter).sort(), ['id', 'kind', 'name', 'version']);
  assert.deepEqual(kept.third_parties, []);
  for (const e of kept.contacted) assert.deepEqual(Object.keys(e).sort(), ['first', 'host', 'last', 'reads', 'writes']);
  for (const e of kept.blocked) assert.deepEqual(Object.keys(e).sort(), ['first', 'host', 'last', 'reads', 'unknown', 'writes']);
  assert.doesNotMatch(JSON.stringify(kept), /secret|SYNTHETIC|graphql|DELETE|POST|page_script/);
});

test('so many hosts a run keeps in each list, no more', () => {
  const r = activity.createRecorder(MANIFEST, ABOUT, { now: () => 0 });
  for (let i = 0; i <= activity.HOSTS; i += 1) {
    r.contacted(`h${i}.www.bank.example`, 'GET', i);
    r.blocked(`b${i}.example`, 'GET', i, false);
  }
  r.page([{ host: 'more.test', at: '1970-01-01T00:00:00.000Z', last: '1970-01-01T00:00:00.000Z', count: 1 }]);
  const kept = r.snapshot();
  assert.equal(kept.contacted.length, activity.HOSTS);
  assert.equal(kept.blocked.length, activity.HOSTS);
});

test('what each domain is: the institution\'s own site, the manifest\'s purpose, one of its domains, a known list\'s, or none', () => {
  const { r } = recorded();
  const record = r.snapshot();
  assert.deepEqual(activity.classify(record, 'www.bank.example'), { kind: 'institution', text: "Example Bank's own site" });
  assert.deepEqual(activity.classify(record, 'bank.example'), { kind: 'institution', text: "Example Bank's own site" });
  assert.deepEqual(activity.classify(record, 'auth.idp.example'), { kind: 'purpose', text: "Signs you in (from Test Bank's list of domains)" });
  assert.deepEqual(activity.classify(record, 'a.cdn.example'), { kind: 'allowed', text: "One of Test Bank's domains" });
  assert.deepEqual(activity.classify(record, 'evilbank.example'), { kind: 'unlisted', text: activity.UNLISTED });
  assert.equal(activity.UNLISTED, "Not one of this adapter's domains; not in a known list");
  // The hook for a known list (none is bundled: ADR-1002).
  const known = (host) => (host === 'tracker.example' ? { organisation: 'Synthetic Analytics Ltd', category: 'analytics' } : null);
  assert.deepEqual(activity.classify(record, 'tracker.example', known), { kind: 'known', text: 'Synthetic Analytics Ltd: analytics' });
  assert.deepEqual(activity.classify(record, 'pixel.test', known), { kind: 'unknown', text: 'Unknown' });
  assert.equal(activity.purposeOf(record, 'idp.example'), 'Signs you in');
  assert.equal(activity.purposeOf(record, 'xidp.example'), null);
  assert.deepEqual([activity.covers('*.cdn.example', 'cdn.example'), activity.covers('*.cdn.example', 'a.b.cdn.example'), activity.domainOf('*.cdn.example')], [false, true, 'cdn.example']);
});

test('a run grouped: contacted with counts, not contacted, blocked with whether any was a write', () => {
  const { r, end } = recorded();
  end(20);
  const v = activity.view(r.snapshot());
  assert.deepEqual([v.name, v.live, v.started, v.ended], ['Test Bank', false, '2026-11-25T10:00:00.000Z', '2026-11-25T10:00:20.000Z']);
  assert.deepEqual(v.contacted.map((e) => [e.host, e.count, e.what.kind]), [['www.bank.example', 3, 'institution'], ['a.cdn.example', 1, 'allowed'], ['auth.idp.example', 1, 'purpose']]);
  // `*.cdn.example` was reached through a.cdn.example; api. was only blocked.
  assert.deepEqual(v.notContacted.map((e) => [e.host, e.what.kind]), [['api.bank.example', 'institution'], ['unused.bank.example', 'institution']]);
  assert.deepEqual(v.blocked.map((e) => [e.host, e.count, e.writes, e.what.kind]), [
    ['tracker.example', 2, 1, 'unlisted'], ['api.bank.example', 1, 1, 'institution'], ['cdn.bank.example', 1, 0, 'institution'], ['pixel.test', 4, 0, 'unlisted'],
  ]);
  assert.equal(v.writeBlocked, true);
  const quiet = activity.view({ ...r.snapshot(), blocked: [], contacted: [] });
  assert.equal(quiet.writeBlocked, false);
  assert.deepEqual(quiet.notContacted.map((e) => e.host), MANIFEST.hosts);
  assert.deepEqual(quiet.notContacted[2].what, { kind: 'allowed', text: "One of Test Bank's domains" }, 'a wildcard is said of its domain');
});

test('the last run of each adapter is kept; a run left live by a stopped background ends', () => {
  const { r } = recorded();
  const one = activity.keep(undefined, r.snapshot());
  assert.deepEqual([one.latest, Object.keys(one.runs)], ['test.bank', ['test.bank']]);
  const other = { ...r.snapshot(), adapter: { ...ABOUT, id: 'test.other', name: 'Other' } };
  const two = activity.keep(one, other);
  assert.deepEqual([two.latest, Object.keys(two.runs).sort()], ['test.other', ['test.bank', 'test.other']]);
  const again = activity.keep(two, r.snapshot());
  assert.deepEqual([again.latest, Object.keys(again.runs).length], ['test.bank', 2]);
  const settled = activity.settle(again);
  assert.deepEqual(Object.values(settled.runs).map((x) => x.live), [false, false]);
  assert.equal(activity.settle(settled), null, 'nothing to change');
  assert.equal(activity.settle(undefined), null);
});

/** The storage, faked: the kept runs, and its change event. */
function fakeApi(kept) {
  const opened = [];
  return {
    opened,
    runtime: { getURL: (f) => `chrome-extension://ext/${f}` },
    tabs: { create: async (d) => opened.push(d) },
    storage: { local: { get: async (key) => (kept === undefined ? {} : { [key]: kept }) }, onChanged: event() },
  };
}

const text = (node) => node.textContent;

test("the section: a heading, the summary as a status, each group's heading with its count, and its list", () => {
  const { r, end } = recorded();
  end(20);
  const v = activity.view(r.snapshot());
  const { doc } = fakeDom();
  const node = ui.section(doc, v, 'be-activity');
  assert.equal(node.getAttribute('aria-labelledby'), 'be-activity-title');
  const [h3, summary, ...groups] = node.children;
  assert.equal(h3.tagName, 'H3');
  assert.equal(text(h3), 'Domains during the last run');
  assert.equal(summary.getAttribute('role'), 'status');
  assert.match(text(summary), /^Test Bank, \d\d:\d\d:00 to \d\d:\d\d:20: 3 contacted, 2 not contacted, 4 blocked, 2 with a write\.$/);
  const headings = groups.filter((g) => g.tagName === 'H4');
  assert.deepEqual(headings.map(text), ['Contacted (3)', 'Not contacted (2)', 'Blocked (4)']);
  const lists = groups.filter((g) => g.tagName === 'UL');
  assert.deepEqual(lists.map((l) => l.getAttribute('aria-labelledby')), headings.map((h) => h.id));
  const rows = (list) => list.children.map((li) => li.children.map(text));
  const [contacted, notContacted, blocked] = lists.map(rows);
  assert.equal(contacted[0][0], 'www.bank.example');
  assert.match(contacted[0][1], /^3 requests, 1 of them a write the manifest allows, \d\d:\d\d:01 to \d\d:\d\d:03$/);
  assert.equal(contacted[0][2], "Example Bank's own site");
  assert.match(contacted[1][1], /^1 request, at \d\d:\d\d:04$/);
  assert.deepEqual(notContacted[0], ['api.bank.example', "Example Bank's own site"], 'no counts for what nothing reached');
  assert.match(blocked[0][1], /^2 requests blocked, 1 of them a write, /);
  assert.equal(blocked[0][2], activity.UNLISTED);
  assert.match(blocked[3][1], /^4 requests blocked \(method not seen\), /);
  assert.equal(lists[0].children[0].children[2].className, 'be-activity-what be-what-institution');
  // Live, and an empty group.
  const live = ui.section(doc, { ...v, live: true, ended: null, contacted: [], blocked: [] }, 'p');
  assert.equal(text(live.children[0]), 'Domains during this run');
  assert.match(text(live.children[1]), /^Test Bank, from \d\d:\d\d:00, still running: 0 contacted, 2 not contacted, 0 blocked\.$/);
  const none = live.children.filter((c) => c.getAttribute('class') === 'be-activity-none' || c.className === 'be-activity-none');
  assert.deepEqual(none.map(text), ['None.', 'None.']);
  assert.equal(none[0].id, 'p-contacted');
});

test('the latest run in the popup and the side panel, shown again as it changes; hidden before any', async () => {
  const { r } = recorded();
  const live = activity.keep(undefined, r.snapshot());
  const { doc, byId } = fakeDom(['be-activity-host']);
  const api = fakeApi(undefined);
  const view = ui.createActivityUi(doc, byId('be-activity-host'), api, { activity });
  assert.equal(await view.refresh(), null);
  assert.equal(byId('be-activity-host').hidden, true);
  assert.equal(view.shown, null);
  // A run goes on: the storage changes, and every copy shows it.
  api.storage.onChanged.fire({ [activity.KEY]: { newValue: live } }, 'local');
  assert.equal(byId('be-activity-host').hidden, false);
  assert.equal(view.shown.live, true);
  assert.equal(text(byId('be-activity-title')), 'Domains during this run');
  // Other changes are not its.
  api.storage.onChanged.fire({ other: { newValue: 1 } }, 'local');
  api.storage.onChanged.fire({ [activity.KEY]: { newValue: null } }, 'sync');
  assert.equal(view.shown.live, true);
  assert.equal(view.render({ latest: 'gone', runs: {} }), null);
  // The adapter's name links to its Details page, in a tab of its own.
  view.render(live);
  const summary = byId('be-activity-summary');
  const [name, rest] = summary.children;
  assert.equal(name.tagName, 'A');
  assert.equal(name.getAttribute('href'), 'chrome-extension://ext/runner/adapter-details.html?id=test.bank');
  assert.equal(name.getAttribute('aria-label'), 'Details of Test Bank');
  assert.equal(name.id, 'be-activity-adapter');
  assert.equal(text(name), 'Test Bank');
  assert.match(text(rest), /^, from \d\d:\d\d:\d\d, still running: /);
  assert.match(text(summary), /^Test Bank, from /, 'the summary says the same');
  let prevented = false;
  await name.listeners.click[0]({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(api.opened, [{ url: 'chrome-extension://ext/runner/adapter-details.html?id=test.bank' }]);
  assert.equal(ui.detailsLink(api, 'a b').href, 'chrome-extension://ext/runner/adapter-details.html?id=a%20b');
});

test("one adapter's last run on the adapters page, or that it hasn't run", async () => {
  const { r } = recorded();
  const kept = activity.keep(undefined, r.snapshot());
  const { doc, byId } = fakeDom(['a', 'b']);
  const api = fakeApi(kept);
  const mine = ui.createActivityUi(doc, byId('a'), api, { activity, adapter: 'test.bank', prefix: 'be-activity-0', empty: 'Not yet.', listen: false });
  const other = ui.createActivityUi(doc, byId('b'), api, { activity, adapter: 'test.other', prefix: 'be-activity-1', empty: 'Not yet.', listen: false });
  assert.equal(api.storage.onChanged.listeners.length, 0);
  assert.equal((await mine.refresh()).name, 'Test Bank');
  assert.equal(byId('be-activity-0-title') !== null, true);
  assert.equal(await other.refresh(), null);
  assert.equal(byId('b').hidden, false);
  assert.equal(text(byId('b')), 'Not yet.');
  assert.equal(mine.render(undefined), null);
});

test('in a page, the latest run in #be-activity-host', async () => {
  const { r } = recorded();
  const { doc } = fakeDom(['be-activity-host']);
  const ctx = inBrowser(['runner/activity.js', 'runner/activity-ui.js'], { document: doc, chrome: fakeApi(activity.keep(undefined, r.snapshot())) });
  const { ui: mounted, ready } = ctx.IlContoActivityUi.mount(ctx);
  await ready;
  await tick();
  assert.equal(mounted.shown.name, 'Test Bank');
  const broken = inBrowser(['runner/activity.js', 'runner/activity-ui.js'], { document: fakeDom(['be-activity-host']).doc, browser: { storage: { local: { get: async () => { throw new Error('aborted'); } }, onChanged: event() } } });
  assert.equal(await broken.IlContoActivityUi.mount(broken).ready, null, 'a read that failed shows nothing');
  assert.equal(ui.clock('2026-11-25T10:00:00.000Z').length, 8);
  assert.equal(ui.when('2026-11-25T10:00:00.000Z', '2026-11-25T10:00:00.000Z').startsWith('at '), true);
  assert.deepEqual(ui.GROUPS.map((g) => g[1]), ['Contacted', 'Not contacted', 'Blocked']);
});

test('no list of domains\' owners is bundled, and ADR-1002 says why (each maintained one checked is non-commercial)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { ROOT } = await import('./helpers/runner.mjs');
  const adr = fs.readFileSync(path.join(ROOT, 'docs/adr/1002-the-runner-in-the-extension.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(adr, /"ideally we want to show what domains have been contacted, which have not, which have been blocked, and show what each domain is"/);
  for (const named of ["Ghostery's TrackerDB", 'WhoTracks.me', "AdGuard's companies database", "DuckDuckGo's Tracker Radar", "Disconnect's tracking protection list"]) assert.ok(adr.includes(named), named);
  assert.match(adr, /No list of domains' owners and kinds is bundled/);
  // Nothing but the runner's scripts in runner/: no data file of a list.
  const data = fs.readdirSync(path.join(ROOT, 'runner'), { recursive: true }).filter((f) => /\.(json|csv|txt|sql)$/i.test(f));
  assert.deepEqual(data, []);
});
