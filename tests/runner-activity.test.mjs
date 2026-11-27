// A run's domains (runner/activity.js) and how the popup, the side panel and
// the adapters page show them (runner/activity-ui.js): the counts, the
// three groups, what each domain is, that nothing but hosts, methods'
// kinds, counts and times is kept, and the lists with their headings, on a
// small fake DOM. Synthetic hosts only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, fakeDom, inBrowser, load, plain, tick } from './helpers/runner.mjs';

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

test("a blocked host the manifest lists as known blocked says its note instead of the fallback, as written (ADR-1011)", () => {
  const runtime = load('tests/helpers/ilconto-runtime.cjs');
  const manifest = { ...MANIFEST, known_blocked: [{ host: 'tracker.example', note: 'A synthetic tracker, not needed, blocked' }, { host: '*.bank.example', note: "The bank's own analytics, not needed" }] };
  const r = activity.createRecorder(manifest, ABOUT, { now: () => T(0), knownNote: (host) => runtime.knownNote(manifest, host) });
  r.blocked('tracker.example', 'GET', T(1), false);
  r.blocked('stats.bank.example', 'GET', T(2), false);
  r.page([{ host: 'pixel.test', at: '2026-11-25T10:00:03.000Z', last: '2026-11-25T10:00:03.000Z', count: 1 }]);
  r.end();
  const kept = r.snapshot();
  assert.deepEqual(kept.blocked.map((e) => [e.host, e.note]), [
    ['tracker.example', 'A synthetic tracker, not needed, blocked'],
    ['stats.bank.example', "The bank's own analytics, not needed"],
    ['pixel.test', undefined],
  ]);
  const v = activity.view(kept);
  assert.deepEqual(v.blocked.map((e) => e.what), [
    { kind: 'known-blocked', text: 'A synthetic tracker, not needed, blocked' },
    { kind: 'known-blocked', text: "The bank's own analytics, not needed" },
    { kind: 'unlisted', text: activity.UNLISTED },
  ], "the note first, even for a host under the institution's domain; the fallback without one");
  // A recorder told of no note (an older record's) keeps none.
  const plainRecord = activity.createRecorder(manifest, ABOUT, { now: () => T(0) });
  plainRecord.blocked('tracker.example', 'GET', T(1), false);
  assert.equal(plainRecord.snapshot().blocked[0].note, undefined);
});

test("a blocked write the manifest knows the page sends is kept with its entry, and stops nothing (ADR-1011's amendment)", () => {
  const r = activity.createRecorder(MANIFEST, ABOUT, { now: () => T(0) });
  const beacon = { method: 'POST', url: 'https://www.bank.example/rb_{id}', note: "The bank's synthetic beacon, not needed, blocked" };
  r.blocked('www.bank.example', 'POST', T(1), true, beacon);
  r.blocked('www.bank.example', 'POST', T(2), true, beacon);
  // A read told of one (no write) keeps none.
  r.blocked('tracker.example', 'GET', T(3), false, beacon);
  r.end();
  const kept = r.snapshot();
  assert.deepEqual(kept.blocked[0].known_writes, [{ ...beacon, count: 2 }]);
  assert.equal(kept.blocked[1].known_writes, undefined);
  const v = activity.view(kept);
  assert.equal(v.writeBlocked, false, 'only known page writes: nothing stopped');
  assert.equal(activity.unknownWrites(v.blocked[0]), 0);
  const { doc } = fakeDom();
  const node = ui.section(doc, v, 'k');
  assert.match(text(node.children[1]), /: 0 contacted, 5 not contacted, 2 blocked\.$/);
  const list = node.children.filter((g) => g.tagName === 'UL').at(-1);
  const row = list.children[0].children.map(text);
  assert.match(row[1], /^2 requests blocked, 2 of them a write, 2 of them known to the adapter as the page's own, /);
  assert.equal(row.at(-1), "POST https://www.bank.example/rb_{id}: The bank's synthetic beacon, not needed, blocked (2 times, stopped nothing)");
  assert.equal(ui.knownWriteText({ ...beacon, count: 1 }), "POST https://www.bank.example/rb_{id}: The bank's synthetic beacon, not needed, blocked (1 time, stopped nothing)");
  // Another write beside it still counts as one.
  r.blocked('www.bank.example', 'PUT', T(4), true);
  const more = activity.view(r.snapshot());
  assert.equal(more.writeBlocked, true);
  assert.match(text(ui.section(doc, more, 'm').children[1]), /, 2 blocked, 1 with a write\.$/);
});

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
    host_purposes: [],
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
  assert.deepEqual(Object.keys(kept).sort(), ['adapter', 'blocked', 'contacted', 'ended', 'host_purposes', 'hosts', 'institutions', 'live', 'started', 'third_parties']);
  assert.deepEqual(Object.keys(kept.adapter).sort(), ['id', 'kind', 'name', 'version']);
  assert.deepEqual(kept.third_parties, []);
  for (const e of kept.contacted) assert.deepEqual(Object.keys(e).sort(), ['first', 'host', 'last', 'reads', 'writes']);
  for (const e of kept.blocked) assert.deepEqual(Object.keys(e).sort(), ['first', 'host', 'last', 'reads', 'unknown', 'writes']);
  assert.doesNotMatch(JSON.stringify(kept), /secret|SYNTHETIC|graphql|DELETE|POST|page_script/);
});

test("a host's own purpose (ADR-1009) is what it is for: first, the institution's own sites with it, a pattern's domain too", () => {
  const manifest = {
    ...MANIFEST,
    hosts: [{ host: 'www.bank.example', purpose: 'Your accounts and their history' }, 'api.bank.example', { host: '*.cdn.example', purpose: 'The app\'s scripts' }, { host: 'auth.idp.example', purpose: 'The sign-in page' }],
  };
  const r = activity.createRecorder(manifest, ABOUT, { now: () => 0 });
  r.contacted('www.bank.example', 'GET', 1);
  r.contacted('a.cdn.example', 'GET', 2);
  r.page([{ host: 'b.cdn.example', at: '1970-01-01T00:00:00.003Z', last: '1970-01-01T00:00:00.003Z', count: 1 }]);
  const kept = r.snapshot();
  assert.deepEqual(kept.hosts, ['www.bank.example', 'api.bank.example', '*.cdn.example', 'auth.idp.example']);
  assert.deepEqual(kept.host_purposes, [
    { host: 'www.bank.example', purpose: 'Your accounts and their history' },
    { host: '*.cdn.example', purpose: "The app's scripts" },
    { host: 'auth.idp.example', purpose: 'The sign-in page' },
  ]);
  assert.deepEqual(kept.blocked, [], "a host the manifest allows isn't the page's");
  assert.equal(activity.purposeOf(kept, 'a.cdn.example'), "The app's scripts");
  assert.equal(activity.purposeOf(kept, 'cdn.example'), "The app's scripts", "a pattern's own domain, as Details names it");
  assert.equal(activity.purposeOf(kept, 'auth.idp.example'), 'The sign-in page', "before the third party's");
  assert.equal(activity.purposeOf(kept, 'other.idp.example'), 'Signs you in');
  assert.equal(activity.purposeOf({ ...kept, host_purposes: undefined }, 'www.bank.example'), null, 'a record kept before purposes has none');
  assert.deepEqual(activity.classify(kept, 'www.bank.example'), { kind: 'institution', text: "Example Bank's own site: Your accounts and their history" });
  assert.deepEqual(activity.classify(kept, 'api.bank.example'), { kind: 'institution', text: "Example Bank's own site" });
  assert.deepEqual(activity.classify(kept, 'a.cdn.example'), { kind: 'purpose', text: "The app's scripts (from Test Bank's list of domains)" });
  const seen = activity.view(kept);
  assert.deepEqual(seen.contacted.map((e) => e.what.text), ["Example Bank's own site: Your accounts and their history", "The app's scripts (from Test Bank's list of domains)"]);
  assert.deepEqual(seen.notContacted.map((e) => [e.host, e.what.text]), [
    ['api.bank.example', "Example Bank's own site"],
    ['auth.idp.example', "The sign-in page (from Test Bank's list of domains)"],
  ]);
});

test("a host's purpose is its most specific entry's, whatever the manifest's order: its own, then the narrowest *. pattern covering it, then a pattern's domain", () => {
  const record = (hosts) => ({ host_purposes: hosts, third_parties: [{ domain: 'bank.example', purpose: 'The bank' }] });
  const wildFirst = record([{ host: '*.bank.example', purpose: 'Sign-in' }, { host: 'api.bank.example', purpose: 'Your accounts' }]);
  assert.equal(activity.purposeOf(wildFirst, 'api.bank.example'), 'Your accounts', 'its own entry, after a wildcard covering it');
  assert.equal(activity.purposeOf(wildFirst, 'www.bank.example'), 'Sign-in');
  assert.equal(activity.purposeOf(wildFirst, 'bank.example'), 'Sign-in', "a pattern's own domain");
  const nested = record([{ host: '*.bank.example', purpose: 'The site' }, { host: '*.api.bank.example', purpose: 'Its APIs' }]);
  assert.equal(activity.purposeOf(nested, 'v1.api.bank.example'), 'Its APIs', 'the narrower pattern');
  assert.equal(activity.purposeOf(nested, 'api.bank.example'), 'The site', "the pattern covering it, over a narrower one's own domain");
  const exactFirst = record([{ host: 'bank.example', purpose: 'Home' }, { host: '*.bank.example', purpose: 'APIs' }]);
  assert.equal(activity.purposeOf(exactFirst, 'bank.example'), 'Home', "its own entry over a pattern's domain");
  assert.equal(activity.purposeOf(exactFirst, '*.bank.example'), 'APIs', "a pattern asked for (Details) is its own entry's");
  assert.equal(activity.purposeOf(record([]), '*.bank.example'), 'The bank', "else its domain's third party's");
  assert.equal(activity.purposeOf(record([{ host: 'www.other.example', purpose: 'Other' }]), 'api.bank.example'), 'The bank');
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

test("Firefox's certificate organisation is kept for a contacted host, once, and only so many", () => {
  const { r } = recorded();
  r.certificate('www.bank.example', 'Example Bank plc');
  r.certificate('www.bank.example', 'Someone Else');
  const kept = r.snapshot();
  assert.equal(kept.contacted[0].certificate, 'Example Bank plc');
  assert.equal(kept.contacted[1].certificate, undefined);
  assert.equal(kept.blocked.some((e) => 'certificate' in e), false, 'never for a blocked one');
  const many = activity.createRecorder(MANIFEST, ABOUT, { now: () => 0 });
  for (let i = 0; i <= activity.HOSTS; i += 1) many.certificate(`h${i}.example`, 'Org');
  many.contacted(`h${activity.HOSTS}.example`, 'GET', 1);
  assert.equal(many.snapshot().contacted[0].certificate, undefined);
  // Its row says it.
  const v = activity.view(kept);
  const { doc } = fakeDom();
  const [h3, , ...groups] = ui.section(doc, v, 'c').children;
  assert.equal(h3.tagName, 'H3');
  const row = groups.find((g) => g.tagName === 'UL').children[0];
  assert.deepEqual(row.children.map(text).slice(3), ['Certificate issued to Example Bank plc']);
});

test('the registrable domain a lookup asks about: an institution\'s or a third party\'s the manifest names, else none', () => {
  const { r } = recorded();
  const record = r.snapshot();
  assert.equal(activity.registrable(record, 'www.bank.example'), 'bank.example');
  assert.equal(activity.registrable(record, 'auth.idp.example'), 'idp.example');
  assert.equal(activity.registrable(record, 'tracker.example'), null);
  const v = activity.view(record);
  assert.deepEqual(v.notContacted.map((e) => [e.domain, e.hint]), [['api.bank.example', 'bank.example'], ['unused.bank.example', 'bank.example']]);
  assert.deepEqual([v.blocked[0].domain, v.blocked[0].hint], ['tracker.example', null]);
  const wild = activity.view({ ...record, contacted: [] });
  assert.deepEqual([wild.notContacted[2].host, wild.notContacted[2].domain], ['*.cdn.example', 'cdn.example'], "a wildcard's lookup asks of its domain");
});

/** The background faked for the Network section: the kept runs, and what `rdap-lookup` answers. */
function lookupApi(kept, answers) {
  const sent = [];
  const api = fakeApi(kept);
  api.sent = sent;
  api.runtime.sendMessage = async (m) => {
    sent.push(m);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return api;
}

/** Every element under `node` that `pick` takes. */
function all(node, pick, out = []) {
  if (pick(node)) out.push(node);
  for (const kid of node.children || []) all(kid, pick, out);
  return out;
}
const byFocus = (node, key) => all(node, (n) => n.getAttribute && n.getAttribute('data-focus') === key)[0];

test('Network: one adapter\'s groups with a "Details of" link; a part per adapter, each headed by its linked name; nothing yet', async () => {
  const { r, end } = recorded();
  end(20);
  const one = r.snapshot();
  const other = { ...one, adapter: { ...one.adapter, id: 'test.other x', name: 'Other Bank' } };
  const kept = activity.keep(activity.keep(undefined, one), other);
  const { doc, byId } = fakeDom(['net']);
  const api = lookupApi(kept, []);
  const network = ui.createNetworkUi(doc, byId('net'), api, { prefix: 'n', activity, empty: 'Nothing yet.', select: () => [] });
  assert.deepEqual(await network.refresh(), []);
  assert.equal(text(byId('n-title')), 'Network');
  assert.equal(text(byId('n-empty')), 'Nothing yet.');
  // One adapter: its groups, no adapter heading, a "Details of" link.
  network.select((k) => ui.runsOf(k, ['test.bank']), 'Not run.');
  assert.equal(network.shown.length, 1);
  assert.match(text(byId('n-summary')), /^Test Bank, \d\d:\d\d:00 to \d\d:\d\d:20: 3 contacted/);
  assert.equal(byId('n-summary').getAttribute('role'), 'status');
  const details = byId('n-details');
  assert.deepEqual([details.tagName, text(details), details.getAttribute('href')], ['A', 'Details of Test Bank', 'chrome-extension://ext/runner/adapter-details.html?id=test.bank']);
  await details.listeners.click[0]({ preventDefault: () => {} });
  assert.deepEqual(api.opened.at(-1), { url: details.getAttribute('href') });
  assert.deepEqual(['n-contacted-title', 'n-not-contacted-title', 'n-blocked-title'].map((id) => [byId(id).tagName, text(byId(id))]), [['H4', 'Contacted (3)'], ['H4', 'Not contacted (2)'], ['H4', 'Blocked (4)']]);
  // Each row has its "Who owns it?", named for its domain.
  const ask = byFocus(byId('n'), 'n-blocked tracker.example ask');
  assert.deepEqual([text(ask), ask.getAttribute('aria-label')], ['Who owns it?', 'Who owns tracker.example?']);
  // Several (Export all): a part per adapter, its name a link to its Details page.
  network.select((k) => ui.runsOf(k, ['test.bank', 'test.other x', 'gone']));
  assert.equal(byId('n-summary'), null);
  assert.equal(text(byId('n-test-other-x-adapter')), 'Other Bank');
  assert.equal(byId('n-test-other-x-adapter').getAttribute('aria-label'), 'Details of Other Bank');
  assert.equal(byId('n-test-bank-title').tagName, 'H4');
  assert.equal(byId('n-test-bank-contacted-title').tagName, 'H5');
  assert.match(text(byId('n-test-other-x-summary')), /^Other Bank, /);
  // Runs before the export's start are not its; none kept at all.
  assert.deepEqual(ui.runsOf(kept, ['test.bank'], '2026-11-25T10:00:01.000Z'), []);
  assert.deepEqual(ui.runsOf(null, ['test.bank']), []);
  // A change to the kept runs is drawn; the same again is not.
  const before = byId('net').children[0];
  network.render(kept);
  assert.equal(byId('net').children[0], before, 'nothing changed: not drawn again');
  api.storage.onChanged.fire({ [activity.KEY]: { newValue: activity.keep(undefined, one) } }, 'local');
  assert.equal(network.shown.length, 1);
  api.storage.onChanged.fire({ other: { newValue: 1 } }, 'local');
  api.storage.onChanged.fire({ [activity.KEY]: { newValue: null } }, 'sync');
  assert.equal(network.shown.length, 1);
  assert.equal(network.lookups !== null, true);
  // A select answering nothing shows nothing.
  network.select(() => undefined);
  assert.deepEqual(network.shown, []);
});

test("the side panel's site: the latest run of the adapter whose institution or hosts hold it", () => {
  const { r } = recorded();
  const one = r.snapshot();
  const newer = { ...one, adapter: { ...one.adapter, id: 'test.newer' }, started: '2026-11-25T11:00:00.000Z' };
  const kept = activity.keep(activity.keep(undefined, one), newer);
  assert.deepEqual(ui.runFor(kept, 'www.bank.example', activity).map((x) => x.adapter.id), ['test.newer']);
  assert.deepEqual(ui.runFor({ latest: null, runs: { a: { ...one, started: '2026-11-25T12:00:00.000Z' }, b: newer } }, 'www.bank.example', activity).map((x) => x.started), ['2026-11-25T12:00:00.000Z']);
  assert.deepEqual(ui.runFor(kept, 'x.cdn.example', activity).length, 1, "one of its hosts'");
  assert.deepEqual(ui.runFor(kept, 'elsewhere.example', activity), []);
  assert.deepEqual(ui.runFor(kept, null, activity), []);
  assert.deepEqual(ui.runFor(null, 'bank.example', activity), []);
});

test('"Who owns it?": says once whom it asks, then the registrant (or that it is hidden), the registrar, the day, the server and its answer; focus kept', async () => {
  const { r, end } = recorded();
  end(20);
  const kept = activity.keep(undefined, r.snapshot());
  const result = { domain: 'tracker.example', registrant: null, withheld: 'redacted', registrar: 'Example Registrar Inc.', registered: '2001-02-03', server: 'rdap.registry.example', url: 'https://rdap.registry.example/rdap/domain/tracker.example', at: '2026-11-25T10:00:00.000Z' };
  const answers = [
    { ok: true, value: { status: 'ask', server: 'rdap.registry.example', domain: 'tracker.example' } },
    { ok: true, value: { status: 'done', result } },
  ];
  const { doc, byId } = fakeDom(['net']);
  const api = lookupApi(kept, answers);
  const network = ui.createNetworkUi(doc, byId('net'), api, { prefix: 'n', activity, select: (k) => ui.runsOf(k, ['test.bank']) });
  await network.refresh();
  const root = () => byId('net');
  const key = 'n-blocked tracker.example';
  byFocus(root(), `${key} ask`).focus();
  let pending = byFocus(root(), `${key} ask`).click();
  // Asking: the row says so, its button still there (busy), the focus on it.
  assert.equal(byFocus(root(), `${key} ask`).getAttribute('aria-busy'), 'true');
  assert.equal(doc.activeElement, byFocus(root(), `${key} ask`));
  await byFocus(root(), `${key} ask`).click();
  assert.equal(api.sent.length, 1, 'a second click while asking asks nothing');
  await pending;
  assert.deepEqual(plain(api.sent[0]), { action: 'rdap-lookup', host: 'tracker.example', hint: null, consent: false });
  const said = () => all(root(), (n) => n.className === 'be-owner-consent').map(text);
  assert.deepEqual(said(), ["This asks rdap.registry.example who registered tracker.example. The bank isn't told."]);
  const yes = byFocus(root(), `${key} yes`);
  assert.equal(doc.activeElement, yes, 'the focus moves to the consent\'s "Ask"');
  assert.equal(text(yes), 'Ask rdap.registry.example');
  pending = yes.click();
  await pending;
  assert.deepEqual(plain(api.sent[1]), { action: 'rdap-lookup', host: 'tracker.example', hint: null, consent: true });
  const lines = all(root(), (n) => n.className === 'be-owner-lines')[0].children.map(text);
  assert.deepEqual(lines, ['Who registered it is hidden: the registry redacts it, as most do for privacy', 'Registrar: Example Registrar Inc.', 'Registered on 2001-02-03', `Asked rdap.registry.example about tracker.example at ${ui.clock(result.at)}`]);
  const raw = all(root(), (n) => n.className === 'be-owner-raw')[0];
  assert.deepEqual([raw.getAttribute('href'), raw.getAttribute('rel'), text(raw)], [result.url, 'noopener noreferrer', "The registry's answer for tracker.example (RDAP)"]);
  assert.equal(doc.activeElement, byFocus(root(), `${key} ask`), 'back on the row\'s button');
  assert.equal(network.lookups.state('tracker.example').phase, 'done');
  assert.equal(network.lookups.state('nothing.example').phase, 'idle');
  // A focus elsewhere stays as it was through a redraw.
  doc.activeElement = { getAttribute: () => null };
  await network.lookups.ask({ domain: 'bank.example', hint: 'bank.example' }, false);
  doc.activeElement = null;
  network.render(null);
});

test('"Who owns it?": what it says of a published registrant, of each failure, and "Not now"', async () => {
  assert.deepEqual(ui.ownerLines({ domain: 'bank.example', registrant: 'Example Bank plc', withheld: 'published', registrar: null, registered: null, server: 's.example', at: '2026-11-25T10:00:00.000Z' }).slice(0, 3),
    ['Registered to Example Bank plc', 'Registrar: not given', 'Registration date: not given']);
  assert.equal(ui.ownerLines({ registrant: null, withheld: 'absent', registrar: null, registered: null, server: 's', domain: 'd', at: '2026-11-25T10:00:00.000Z' })[0], "Who registered it isn't published by the registry");
  for (const code of Object.keys(ui.FAILED)) assert.equal(ui.failedText(code), ui.FAILED[code]);
  assert.equal(ui.failedText('other'), 'The lookup failed. Try again later.');
  const { r } = recorded();
  const kept = activity.keep(undefined, r.snapshot());
  const answers = [
    { ok: false, error: { code: 'busy', message: 'x' } },
    new Error('no background'),
    { ok: false },
    { ok: true, value: { status: 'ask', server: 'rdap.registry.example', domain: 'bank.example' } },
  ];
  const { doc, byId } = fakeDom(['net']);
  const api = lookupApi(kept, answers);
  const network = ui.createNetworkUi(doc, byId('net'), api, { prefix: 'n', activity, select: (k) => ui.runsOf(k, ['test.bank']) });
  await network.refresh();
  const failed = () => all(byId('net'), (n) => n.className === 'be-owner-failed').map(text);
  await byFocus(byId('net'), 'n-blocked tracker.example ask').click();
  assert.deepEqual(failed(), [ui.FAILED.busy]);
  await byFocus(byId('net'), 'n-blocked tracker.example ask').click();
  assert.deepEqual(failed(), [ui.FAILED.failed]);
  await byFocus(byId('net'), 'n-blocked tracker.example ask').click();
  assert.deepEqual(failed(), [ui.FAILED.failed]);
  // The bank's domain is in two lists: both rows show its lookup.
  const ask = byFocus(byId('net'), 'n-not-contacted api.bank.example ask');
  await ask.click();
  const no = byFocus(byId('net'), 'n-not-contacted api.bank.example no');
  assert.equal(text(no), 'Not now');
  no.focus();
  await no.click();
  assert.equal(network.lookups.state('api.bank.example').phase, 'idle');
  assert.equal(doc.activeElement, byFocus(byId('net'), 'n-not-contacted api.bank.example ask'), "the focus back on the row's button");
  // Without lookups (a page that looks nothing up), no button.
  const bare = ui.createNetworkUi(doc, byId('net'), lookupApi(kept, []), { prefix: 'b', activity, lookups: false, select: (k) => ui.runsOf(k, ['test.bank']) });
  await bare.refresh();
  assert.equal(bare.lookups, null);
  assert.equal(all(byId('net'), (n) => n.className === 'be-owner').length, 0);
  assert.equal(ui.slug('a.b c'), 'a-b-c');
});
