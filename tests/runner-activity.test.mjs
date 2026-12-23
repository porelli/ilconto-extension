// A run's domains (runner/activity.js) and how the popup, the side panel and
// the adapters page show them (runner/activity-ui.js): the counts, the
// three groups, what each domain is, that nothing but hosts, methods'
// kinds, counts and times is kept, and the lists with their headings, on a
// small fake DOM. Synthetic hosts only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, fakeDom, inBrowser, load, plain, tick } from './helpers/runner.mjs';
import './helpers/source-pages.mjs';

const I18n = globalThis.IlContoI18n;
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
    { kind: 'unlisted', text: globalThis.IlContoI18n.say('en', activity.UNLISTED) },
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
  assert.equal(text(inNode(node, 'k-summary')), '0 contacted · 5 not contacted · 2 blocked');
  const list = inNode(node, 'k-blocked');
  const row = list.children[0].children.map(text);
  // The shared line (the domain, what it is, its counts), then the card's own: a muted badge, no write blocked.
  assert.deepEqual(row.slice(0, 4), ['www.bank.example', 'Example Bank', '2 writes', 'blocked, as expected'], 'known page writes: a muted badge, no write blocked');
  assert.match(row[4], /^\d\d:\d\d:01 to \d\d:\d\d:02$/);
  assert.equal(row.at(-1), "POST https://www.bank.example/rb_{id}: The bank's synthetic beacon, not needed, blocked (2 times, stopped nothing)");
  assert.equal(list.children[0].getAttribute('class') || list.children[0].className, 'be-activity-row');
  assert.equal(ui.knownWriteText({ ...beacon, count: 1 }), "POST https://www.bank.example/rb_{id}: The bank's synthetic beacon, not needed, blocked (1 time, stopped nothing)");
  // Another write beside it still counts as one.
  r.blocked('www.bank.example', 'PUT', T(4), true);
  const more = activity.view(r.snapshot());
  assert.equal(more.writeBlocked, true);
  const m = ui.section(doc, more, 'm');
  assert.match(text(inNode(m, 'm-summary')), / · 2 blocked, 1 with a write$/);
  assert.deepEqual(inNode(m, 'm-blocked').children[0].children.map(text).slice(0, 5), ['www.bank.example', 'Example Bank', '3 writes', '1 write blocked', 'blocked, as expected']);
});

test('each blocked and refused write is kept with its host by method and path, "with a query" never the query, withheld, capped (ADR-1002 decision 27)', () => {
  const secret = 'SYNTHETIC-CAPTURED-1';
  const r = activity.createRecorder(MANIFEST, ABOUT, { now: () => T(0), held: (text) => text.includes(secret) });
  // The page's own write to a declared host (the guard's verdict), twice with a query, once without.
  r.blocked('www.bank.example', 'POST', T(1), true, undefined, { path: '/__page/keepalive', query: true });
  r.blocked('www.bank.example', 'POST', T(2), true, undefined, { path: '/__page/keepalive', query: true });
  r.blocked('www.bank.example', 'POST', T(3), true, undefined, { path: '/__page/keepalive', query: false });
  // A segment holding what the run captured is withheld; a read keeps no path; a path that isn't one, none.
  r.blocked('www.bank.example', 'PUT', T(4), true, undefined, { path: `/accounts/${secret}`, query: false });
  r.blocked('www.bank.example', 'GET', T(5), false, undefined, { path: '/read', query: false });
  r.blocked('www.bank.example', 'DELETE', T(5), false, undefined, { path: 'not-a-path', query: false });
  r.blocked('www.bank.example', 'DELETE', T(5), false, undefined, undefined);
  // A tracker's beacon: a write by its method.
  r.blocked('tracker.example', 'post', T(6), false, undefined, { path: '/collect/a?b', query: true });
  // The adapter's own write the runtime refused: by its path, as the runtime said it, withheld again.
  assert.equal(r.refused('www.bank.example', 'post', T(7), { path: '/api/transfers', query: true }), true);
  assert.equal(r.refused('www.bank.example', 'POST', T(8), { path: `/api/${secret}`, query: false }, (text) => text.includes(secret)), true);
  assert.equal(r.refused('www.bank.example', 'POST', T(9)), true, 'a runtime that names no path: counted, no path');
  const kept = r.snapshot();
  const bank = kept.blocked.find((e) => e.host === 'www.bank.example');
  assert.deepEqual(bank.blocked_writes, [
    { method: 'POST', path: '/__page/keepalive', query: true, count: 2, refused: false },
    { method: 'POST', path: '/__page/keepalive', query: false, count: 1, refused: false },
    { method: 'PUT', path: `/accounts/${activity.WITHHELD}`, query: false, count: 1, refused: false },
    { method: 'POST', path: '/api/transfers', query: true, count: 1, refused: true },
    { method: 'POST', path: `/api/${activity.WITHHELD}`, query: false, count: 1, refused: true },
  ]);
  assert.equal(bank.writes, 9);
  assert.deepEqual(kept.blocked.find((e) => e.host === 'tracker.example').blocked_writes, [{ method: 'POST', path: '/collect/a', query: true, count: 1, refused: false }]);
  assert.doesNotMatch(JSON.stringify(kept), new RegExp(secret));
  // Il Conto's report carries them as kept (its NetworkBlockedWrite).
  const report = activity.report(kept);
  assert.deepEqual(report.blocked.find((e) => e.host === 'www.bank.example').blocked_writes, bank.blocked_writes);
  assert.equal(report.blocked.find((e) => e.host === 'tracker.example').known_writes, undefined);
  // At most BLOCKED_WRITES a host by method and path: the rest counted with the host only.
  const many = activity.createRecorder(MANIFEST, ABOUT, { now: () => 0 });
  for (let i = 0; i < activity.BLOCKED_WRITES + 2; i += 1) many.blocked('www.bank.example', 'POST', 1, true, undefined, { path: `/w/${i}`, query: false });
  const [one] = many.snapshot().blocked;
  assert.deepEqual([one.writes, one.blocked_writes.length], [activity.BLOCKED_WRITES + 2, activity.BLOCKED_WRITES]);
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
    third_parties: [{ domain: 'idp.example', purpose: 'Signs you in', may: ['scripts'] }],
    started: '2026-11-25T10:00:00.000Z',
    ended: '2026-11-25T10:00:20.000Z',
    live: false,
    outcome: null,
    more: 0,
    requests: [],
    requests_more: 0,
    logs: [],
    logs_more: 0,
    own_domains: [],
    network_refused: [],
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
  assert.deepEqual(Object.keys(kept).sort(), ['adapter', 'blocked', 'contacted', 'ended', 'host_purposes', 'hosts', 'institutions', 'live', 'logs', 'logs_more', 'more', 'network_refused', 'outcome', 'own_domains', 'requests', 'requests_more', 'started', 'third_parties']);
  assert.deepEqual(kept.requests, [], 'the adapter told of no request of its own');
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
  assert.deepEqual(activity.classify(kept, 'a.cdn.example'), { kind: 'purpose', text: "The app's scripts (from Test Bank's list of sites)" });
  const seen = activity.view(kept);
  assert.deepEqual(seen.contacted.map((e) => e.what.text), ["Example Bank's own site: Your accounts and their history", "The app's scripts (from Test Bank's list of sites)"]);
  assert.deepEqual(seen.notContacted.map((e) => [e.host, e.what.text]), [
    ['api.bank.example', "Example Bank's own site"],
    ['auth.idp.example', "The sign-in page (from Test Bank's list of sites)"],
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
  assert.deepEqual(activity.classify(record, 'auth.idp.example'), { kind: 'purpose', text: "Signs you in (from Test Bank's list of sites)" });
  assert.deepEqual(activity.classify(record, 'a.cdn.example'), { kind: 'allowed', text: "One of Test Bank's sites" });
  assert.deepEqual(activity.classify(record, 'evilbank.example'), { kind: 'unlisted', text: globalThis.IlContoI18n.say('en', activity.UNLISTED) });
  assert.equal(globalThis.IlContoI18n.say('en', activity.UNLISTED), "Not one of this site script's sites; not in a known list");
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
  assert.deepEqual(quiet.notContacted[2].what, { kind: 'allowed', text: "One of Test Bank's sites" }, 'a wildcard is said of its domain');
});

test("the page's own files the guard let through (ADR-1002 decision 29) are contacted, said as the site's own files; the rest of their host's requests blocked", () => {
  const r = activity.createRecorder(MANIFEST, ABOUT, { now: () => T(0) });
  r.own(['bank.example']);
  r.contacted('www.bank.example', 'GET', T(1));
  r.contacted('seen.bank.example', 'GET', T(2));
  const at = '2026-11-25T10:00:03.000Z';
  // From the page's timing, split by the guard: a host webRequest saw is
  // counted once, a declared host isn't the page's timing's.
  r.page([{ host: 'assets.bank.example', at, last: at, count: 1 }], [
    { host: 'assets.bank.example', at, last: '2026-11-25T10:00:04.000Z', count: 2 },
    { host: 'seen.bank.example', at, last: at, count: 5 },
    { host: 'www.bank.example', at, last: at, count: 5 },
  ]);
  const kept = r.snapshot();
  assert.deepEqual(kept.own_domains, ['bank.example']);
  assert.deepEqual(kept.contacted.map((e) => [e.host, e.reads, e.first, e.last]), [
    ['www.bank.example', 1, '2026-11-25T10:00:01.000Z', '2026-11-25T10:00:01.000Z'],
    ['seen.bank.example', 1, '2026-11-25T10:00:02.000Z', '2026-11-25T10:00:02.000Z'],
    ['assets.bank.example', 2, at, '2026-11-25T10:00:04.000Z'],
  ]);
  assert.deepEqual(kept.blocked.map((e) => [e.host, e.unknown]), [['assets.bank.example', 1]]);
  const v = activity.view(kept);
  assert.deepEqual(v.contacted.map((e) => [e.host, e.what]), [
    ['www.bank.example', { kind: 'institution', text: "Example Bank's own site" }],
    ['seen.bank.example', { kind: 'own-files', text: "The site's own files (bank.example)" }],
    ['assets.bank.example', { kind: 'own-files', text: "The site's own files (bank.example)" }],
  ]);
  // Blocked, its host is the institution's as before. Il Conto's report says the site's own
  // files of a contacted one (its `own_files`, ADR-0987's amendment of 2026-11-29), the
  // institution's own site of a declared host and of a blocked one.
  assert.deepEqual(v.blocked[0].what, { kind: 'institution', text: "Example Bank's own site" });
  assert.deepEqual(v.report.contacted.map((e) => [e.host, e.what]), [
    ['www.bank.example', { kind: 'institution', name: 'Example Bank' }],
    ['seen.bank.example', { kind: 'own_files', domain: 'bank.example' }],
    ['assets.bank.example', { kind: 'own_files', domain: 'bank.example' }],
  ]);
  assert.deepEqual(v.report.blocked[0].what, { kind: 'institution', name: 'Example Bank' });
  // For an Il Conto that doesn't know `own_files` (no `network.own_files`): the institution's own site, as before.
  assert.deepEqual(activity.report(kept, { ownFiles: false }).contacted.map((e) => [e.host, e.what]), [
    ['www.bank.example', { kind: 'institution', name: 'Example Bank' }],
    ['seen.bank.example', { kind: 'institution', name: 'Example Bank' }],
    ['assets.bank.example', { kind: 'institution', name: 'Example Bank' }],
  ]);
  assert.equal(activity.OWN_FILES('loblaws.ca'), "The site's own files (loblaws.ca)");
  // The card: the shared line says whose site it is, the card that the guard let its files through.
  const { doc } = fakeDom();
  const [contacted] = groupLists(ui.section(doc, v, 'be-activity')).map((list) => list.children.map((li) => li.children.map(text)));
  assert.deepEqual(contacted[2].slice(0, 3), ['assets.bank.example', "The site's own files (bank.example)", '2 reads']);
  assert.equal(contacted[2].filter((t) => t === "The site's own files (bank.example)").length, 1, 'said once');
  assert.equal(contacted[0].includes("The site's own files (bank.example)"), false, 'a declared host is one of its domains');
  // A declared host is never one of them; a record kept before them has none.
  assert.equal(activity.ownFilesOf(kept, 'www.bank.example'), null);
  assert.equal(activity.ownFilesOf({ ...kept, own_domains: undefined }, 'assets.bank.example'), null);
  // So many contacted hosts, no more: the files' past them counted only.
  const full = activity.createRecorder(MANIFEST, ABOUT, { now: () => 0 });
  for (let i = 0; i < activity.HOSTS; i += 1) full.contacted(`h${i}.www.bank.example`, 'GET', i);
  full.page([], [{ host: 'assets.bank.example', at, last: at, count: 1 }]);
  const over = full.snapshot();
  assert.deepEqual([over.contacted.length, over.more], [activity.HOSTS, 1]);
});

test("a request the guard let through that the network refused (ADR-1002 decision 31, amended 2026-11-29) is its own group, refused by your network: neither contacted nor blocked", () => {
  const manifest = { ...MANIFEST, third_parties: [...MANIFEST.third_parties, { domain: 'fonts.example', purpose: "the site's fonts", may: ['fonts'] }] };
  const r = activity.createRecorder(manifest, ABOUT, { now: () => T(0) });
  r.own(['bank.example']);
  r.contacted('www.bank.example', 'GET', T(1));
  r.refusedByNetwork('api.bank.example', 'GET', T(2));
  r.refusedByNetwork('fonts.example', 'get', T(3));
  r.refusedByNetwork('fonts.example', 'GET', T(4));
  r.refusedByNetwork('Assets.Bank.example', 'GET', T(5));
  const at = '2026-11-25T10:00:05.000Z';
  // The page's timing lists the refused files too, and one that came: only that one contacted.
  r.page([], [{ host: 'assets.bank.example', at, last: at, count: 2 }, { host: 'fonts.example', at, last: at, count: 2 }]);
  const kept = r.snapshot();
  assert.deepEqual(kept.network_refused.map((e) => [e.host, e.reads, e.writes, e.first, e.last]), [
    ['api.bank.example', 1, 0, '2026-11-25T10:00:02.000Z', '2026-11-25T10:00:02.000Z'],
    ['fonts.example', 2, 0, '2026-11-25T10:00:03.000Z', '2026-11-25T10:00:04.000Z'],
    ['assets.bank.example', 1, 0, '2026-11-25T10:00:05.000Z', '2026-11-25T10:00:05.000Z'],
  ]);
  assert.deepEqual(kept.contacted.map((e) => [e.host, e.reads]), [['www.bank.example', 1], ['assets.bank.example', 1]]);
  assert.deepEqual(kept.blocked, []);
  const v = activity.view(kept);
  assert.deepEqual(v.refusedByNetwork.map((e) => [e.host, e.count, e.what.kind, e.what.text]), [
    ['api.bank.example', 1, 'institution', "Example Bank's own site"],
    ['fonts.example', 2, 'third-party-allowed', "Allowed by the site script: the site's fonts"],
    ['assets.bank.example', 1, 'own-files', "The site's own files (bank.example)"],
  ]);
  // Il Conto's report has no such group: a refused declared host is not contacted there, the rest in none.
  assert.deepEqual(v.report.not_contacted.map((e) => e.host).includes('api.bank.example'), true);
  assert.equal([...v.report.contacted, ...v.report.blocked].some((e) => ['api.bank.example', 'fonts.example'].includes(e.host)), false);
  // The card: a box of its own after the three, counted in the summary, explained.
  const { doc } = fakeDom();
  const node = ui.section(doc, v, 'be-activity');
  assert.equal(text(inNode(node, 'be-activity-summary')), '2 contacted · 4 not contacted · 0 blocked · 3 refused by your network');
  assert.equal(ui.summary(v), '2 contacted · 4 not contacted · 0 blocked · 3 refused by your network');
  const [box] = all(node, (n) => n.getAttribute && n.getAttribute('data-group') === 'refused_network');
  assert.equal(box.className, 'be-group be-tone-idle');
  assert.equal(box.getAttribute('aria-labelledby'), 'be-activity-refused-network-title be-activity-title', "named by its heading and its run's");
  assert.equal(text(inNode(node, 'be-activity-refused-network-title')), 'Refused by your network (3)');
  const rows = inNode(node, 'be-activity-refused-network').children.map((li) => li.children.map(text));
  assert.deepEqual(rows[1].slice(0, 4), ['fonts.example', 'refused by your network', "Allowed by the site script: the site's fonts", '2 requests']);
  assert.match(rows[1][4], /^\d\d:\d\d:03 to \d\d:\d\d:04$/);
  assert.match(text(inNode(node, 'be-activity-explain')), /Refused by your network.*your network or computer refused/);
  // None refused: no box, no count; a record kept before has none.
  const quiet = ui.section(fakeDom().doc, activity.view({ ...kept, network_refused: [] }), 'be-activity');
  assert.equal(inNode(quiet, 'be-activity-refused-network-title'), undefined);
  assert.doesNotMatch(text(inNode(quiet, 'be-activity-summary')), /refused/);
  const { network_refused: _n, ...older } = kept;
  assert.deepEqual(activity.view(older).refusedByNetwork, []);
  // So many hosts, no more: past them, counted only.
  const full = activity.createRecorder(MANIFEST, ABOUT, { now: () => 0 });
  for (let i = 0; i <= activity.HOSTS; i += 1) full.refusedByNetwork(`h${i}.bank.example`, 'GET', i);
  const over = full.snapshot();
  assert.deepEqual([over.network_refused.length, over.more], [activity.HOSTS, 1]);
});

test("the third parties the guard let the page fetch from (ADR-1002 decision 31) are contacted, said as allowed by the adapter; what of them stayed blocked says what they may", () => {
  const manifest = {
    ...MANIFEST,
    third_parties: [
      ...MANIFEST.third_parties,
      { domain: 'p11.techlab-cdn.com', purpose: "the site's bot check" },
      { domain: '*.reader.example', purpose: 'a reader', may: ['scripts', 'reads'] },
      { domain: 'api.reads.example', purpose: 'reads only', may: ['reads'] },
    ],
  };
  const r = activity.createRecorder(manifest, ABOUT, { now: () => T(0) });
  r.contacted('auth.idp.example', 'GET', T(1));
  const at = '2026-11-25T10:00:03.000Z';
  r.page([
    { host: 'p11.techlab-cdn.com', at, last: at, count: 1 },
    { host: 'x.reader.example', at, last: at, count: 1 },
    { host: 'api.reads.example', at, last: at, count: 1 },
    { host: 'x.p11.techlab-cdn.com', at, last: at, count: 1 },
  ], [
    { host: 'p11.techlab-cdn.com', at, last: at, count: 2 },
  ]);
  const kept = r.snapshot();
  assert.deepEqual(kept.third_parties.slice(1).map((t) => t.may), [['scripts'], ['scripts', 'reads'], ['reads']]);
  const v = activity.view(kept);
  assert.deepEqual(v.contacted.map((e) => [e.host, e.what]), [
    // A third party the hosts already cover is one of the adapter's domains, as before.
    ['auth.idp.example', { kind: 'purpose', text: "Signs you in (from Test Bank's list of sites)" }],
    ['p11.techlab-cdn.com', { kind: 'third-party-allowed', text: "Allowed by the site script: the site's bot check" }],
  ]);
  assert.deepEqual(v.blocked.map((e) => [e.host, e.what.kind, e.what.text]), [
    ['p11.techlab-cdn.com', 'third-party-allowed', "Allowed by the site script: the site's bot check (its scripts only; the rest stays blocked)"],
    ['x.reader.example', 'third-party-allowed', 'Allowed by the site script: a reader (its scripts and reads only; the rest stays blocked)'],
    ['api.reads.example', 'third-party-allowed', 'Allowed by the site script: reads only (its reads only; the rest stays blocked)'],
    // Exactly as written: a subdomain of a host isn't the host's.
    ['x.p11.techlab-cdn.com', 'purpose', "the site's bot check (from Test Bank's list of sites)"],
  ]);
  // Il Conto's report says it is a third party, with its purpose.
  assert.deepEqual(v.report.contacted.find((e) => e.host === 'p11.techlab-cdn.com').what, { kind: 'third_party', purpose: "the site's bot check" });
  assert.equal(activity.ALLOWED('x'), 'Allowed by the site script: x');
  assert.deepEqual(activity.partyOf({ domain: 'a.example', purpose: 'p', may: ['reads'] }), { domain: 'a.example', purpose: 'p', may: ['reads'] });
  // A record kept before third parties said what they may has none allowed.
  assert.equal(activity.allowedPartyOf({ ...kept, third_parties: [{ domain: 'p11.techlab-cdn.com', purpose: 'old' }] }, 'p11.techlab-cdn.com'), null);
  assert.equal(activity.allowedPartyOf(kept, 'auth.idp.example'), null, 'a declared host');
  // The card: the shared line says the adapter allows it (Il Conto's words since the pin of
  // ADR-0987's amendment), said once; a blocked row adds what of it stays blocked.
  const { doc } = fakeDom();
  const [contacted, , blocked] = groupLists(ui.section(doc, v, 'be-activity')).map((list) => list.children.map((li) => li.children.map(text)));
  assert.equal(contacted[1][0], 'p11.techlab-cdn.com');
  assert.deepEqual(contacted[1].filter((t) => t === "Allowed by the site script: the site's bot check"), ["Allowed by the site script: the site's bot check"], contacted[1].join(' | '));
  assert.ok(blocked[0].includes("Allowed by the site script: the site's bot check (its scripts only; the rest stays blocked)"), blocked[0].join(' | '));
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

test("an adapter's earlier runs are kept as summaries, the newest first, at most PAST; the blocked hosts it expects apart from the others (the redesign of 2026-12-19)", () => {
  const run = (started, blocked, extra = {}) => ({ adapter: { id: 'test.bank', name: 'Bank' }, live: false, started, ended: started, outcome: { outcome: 'complete' }, contacted: [{ host: 'bank.example' }], blocked, hosts: ['bank.example'], third_parties: [{ domain: 'cdn.partner.example', may: ['scripts'] }], ...extra });
  const host = (h, extra = {}) => ({ host: h, reads: 1, writes: 0, unknown: 0, ...extra });
  // Expected: a note (a known blocked host), a declared third party, writes the manifest knows and nothing else, or blocked before.
  const record = run('2026-12-20T10:00:00Z', [host('ads.example', { note: 'Ads' }), host('cdn.partner.example'), host('w.example', { reads: 0, writes: 2, known_writes: [{ method: 'POST', url: '/log', count: 2 }] }),
    host('half.example', { reads: 0, writes: 2, known_writes: [{ method: 'POST', url: '/log', count: 1 }] }), host('seen.example'), host('odd.example')]);
  const split = activity.blockedSplit(record, ['seen.example']);
  assert.deepEqual([split.usual.map((e) => e.host), split.unexpected.map((e) => e.host)], [['ads.example', 'cdn.partner.example', 'w.example', 'seen.example'], ['half.example', 'odd.example']]);
  assert.deepEqual(activity.blockedSplit(record).unexpected.map((e) => e.host), ['half.example', 'seen.example', 'odd.example']);
  assert.deepEqual(activity.pastOf(record, ['seen.example']), { started: '2026-12-20T10:00:00Z', ended: '2026-12-20T10:00:00Z', outcome: { outcome: 'complete', reason: null }, contacted: 1, blocked: ['ads.example', 'cdn.partner.example', 'w.example', 'half.example', 'seen.example', 'odd.example'], unexpected: 2 });
  assert.equal(activity.pastOf({ ...record, outcome: null }).outcome, null);
  // The same run kept again: no summary of it; another: the one it replaces summed up, the hosts blocked before counted as expected.
  let kept = activity.keep(undefined, run('a', [host('seen.example')]));
  assert.deepEqual(kept.past, {});
  kept = activity.keep(kept, run('a', [host('seen.example')]));
  assert.deepEqual(kept.past, {});
  kept = activity.keep(kept, run('b', [host('seen.example')]));
  assert.deepEqual(kept.past['test.bank'].map((p) => [p.started, p.unexpected]), [['a', 1]]);
  kept = activity.keep(kept, run('c', []));
  assert.deepEqual(kept.past['test.bank'].map((p) => [p.started, p.unexpected]), [['b', 0], ['a', 1]]);
  assert.deepEqual(activity.blockedBefore(kept.past['test.bank']), ['seen.example']);
  assert.deepEqual(activity.blockedBefore(undefined), []);
  for (let i = 0; i < activity.PAST + 3; i += 1) kept = activity.keep(kept, run(`r${i}`, []));
  assert.equal(kept.past['test.bank'].length, activity.PAST);
  assert.equal(kept.past['test.bank'][0].started, `r${activity.PAST + 1}`);
  // Kept before past runs were (no `past`): kept from then on.
  assert.deepEqual(Object.keys(activity.keep({ latest: 'test.bank', runs: { 'test.bank': run('x', []) } }, run('y', [])).past), ['test.bank']);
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
  assert.equal(node.className, 'be-panel be-activity be-run-card', 'a card of its own');
  // Its header: the title, then the source, when and how it ended.
  const [head] = node.children;
  assert.equal(head.tagName, 'HEADER');
  assert.equal(text(head.children[0]), 'Sites in the last run');
  assert.match(text(inNode(node, 'be-activity-meta')), /^Test Bank · \d\d:\d\d:00 to \d\d:\d\d:20 · Ended$/);
  // One line of three counts, each its group's tone, as a status.
  const summary = inNode(node, 'be-activity-summary');
  assert.equal(summary.getAttribute('role'), 'status');
  assert.equal(summary.getAttribute('aria-live'), null, 'announced once the run has ended');
  assert.equal(text(summary), '3 contacted · 2 not contacted · 4 blocked, 2 with a write');
  assert.equal(ui.summary(v), text(summary), 'the line says what summary() does');
  assert.deepEqual(summary.children.filter((c) => c.className.startsWith('be-count be-tone')).map((c) => c.className), ['be-count be-tone-ok', 'be-count be-tone-idle', 'be-count be-tone-bad']);
  // The rest folded under the summary (the usability review of 2026-12-11), closed.
  const more = inNode(node, 'be-activity-more');
  assert.deepEqual([more.tagName, text(more.children[0]), more.open === true], ['DETAILS', 'Requests and sites', false]);
  assert.equal(node.children[2], more, 'right under the counts');
  // The site script's own requests apart: none told, so none shown.
  assert.equal(inNode(node, 'be-activity-requests-title'), undefined);
  // The three groups, each a box of its own with its tone, its heading and its list.
  const boxes = all(node, (n) => n.tagName === 'SECTION' && n.className.startsWith('be-group '));
  assert.deepEqual(boxes.map((b) => b.className), ['be-group be-tone-ok', 'be-group be-tone-idle', 'be-group be-tone-bad']);
  const headings = boxes.map((b) => b.children[0]);
  assert.deepEqual(headings.map(text), ['Contacted (3)', 'Not contacted (2)', 'Blocked (4)']);
  assert.deepEqual(headings.map((h) => h.tagName), ['H4', 'H4', 'H4']);
  // Each box named by its heading and its run's, so two runs' boxes never share a name.
  assert.deepEqual(boxes.map((b) => b.getAttribute('aria-labelledby')), headings.map((h) => `${h.id} be-activity-title`));
  const lists = groupLists(node);
  assert.deepEqual(lists.map((l) => l.getAttribute('aria-labelledby')), headings.map((h) => h.id));
  const rows = (list) => list.children.map((li) => li.children.map(text));
  const [contacted, notContacted, blocked] = lists.map(rows);
  // Each row: the shared line (the domain, what it is, its counts), then the card's own (a write a badge, when).
  assert.deepEqual(contacted[0].slice(0, 4), ['www.bank.example', 'Example Bank', '2 reads · 1 write', '1 write'], 'a write is a badge');
  assert.match(contacted[0][4], /^\d\d:\d\d:01 to \d\d:\d\d:03$/);
  assert.deepEqual(contacted[1].slice(0, 2), ['a.cdn.example', '1 read'], 'one of its hosts says nothing more');
  assert.match(contacted[1][2], /^at \d\d:\d\d:04$/);
  assert.deepEqual(contacted[2].slice(0, 3), ['auth.idp.example', 'Allowed by the site script: Signs you in', '1 read']);
  assert.deepEqual(notContacted[0], ['api.bank.example', 'Example Bank'], 'no counts for what nothing reached');
  // A domain none of the adapter's lists names: the card says so.
  assert.deepEqual(blocked[0].slice(0, 4), ['tracker.example', '1 read · 1 write', globalThis.IlContoI18n.say('en', activity.UNLISTED), '1 write blocked']);
  assert.deepEqual(blocked[3].slice(0, 3), ['pixel.test', '4 unseen', globalThis.IlContoI18n.say('en', activity.UNLISTED)]);
  assert.equal(lists[0].children[0].children[1].className, 'be-activity-what');
  assert.equal(lists[2].children[0].children[2].className, 'be-activity-what be-what-unlisted');
  // Every shared line is marked as one, the card's own are not (ADR-1041).
  assert.deepEqual(lists[0].children[0].children.map((c) => c.getAttribute('data-line') !== null), [true, true, true, false, false]);
  // No explanation unless asked: behind "What's this?".
  assert.equal(all(node, (n) => n.className === 'be-note').length, 0);
  const explain = inNode(node, 'be-activity-explain');
  assert.equal(explain.tagName, 'DETAILS');
  assert.equal(text(explain.children[0]), "What's this?");
  assert.deepEqual(explain.children[1].children.filter((c) => c.tagName === 'DT').map(text), ["The site script's own requests", 'By site', 'Contacted', 'Not contacted', 'Blocked']);
  // Live, and an empty group.
  const live = ui.section(doc, activity.view({ ...r.snapshot(), live: true, ended: null, contacted: [], blocked: [] }), 'p');
  assert.equal(text(live.children[0].children[0]), 'Sites in this run');
  assert.match(text(inNode(live, 'p-meta')), /^Test Bank · from \d\d:\d\d:00 · Running$/);
  assert.equal(text(inNode(live, 'p-summary')), '0 contacted · 5 not contacted · 0 blocked', 'nothing reached: every host not contacted');
  assert.equal(inNode(live, 'p-summary').getAttribute('aria-live'), 'off', 'not announced at each change while live');
  // A group with no domain left out: only Not contacted shown.
  assert.equal(inNode(live, 'p-requests'), undefined);
  assert.deepEqual(all(live, (n) => n.tagName === 'SECTION' && n.className.startsWith('be-group ')).map((b) => b.getAttribute('data-group')), ['not_contacted']);
  assert.equal(all(live, (c) => c.className === 'be-activity-none').length, 0);
  // Nothing at all by domain: no title for it.
  const empty = ui.section(doc, activity.view({ ...r.snapshot(), live: true, ended: null, contacted: [], blocked: [], hosts: [] }), 'q');
  assert.equal(all(empty, (n) => n.className === 'be-groups-title').length, 0);
  // A fold the person opened stays open when the card is drawn again; closed, it stays closed.
  const opened = new Set();
  const first = ui.section(doc, v, 'o', null, { opened });
  const fold = inNode(first, 'o-more');
  fold.open = true;
  for (const fn of fold.listeners.toggle) fn();
  assert.equal(inNode(ui.section(doc, v, 'o', null, { opened }), 'o-more').open, true);
  fold.open = false;
  for (const fn of fold.listeners.toggle) fn();
  assert.equal(inNode(ui.section(doc, v, 'o', null, { opened }), 'o-more').open === true, false);
  // Unkept (no set): a toggle changes nothing.
  for (const fn of inNode(node, 'be-activity-more').listeners.toggle) fn();
  // The popup's: "See in the panel" under the summary, the rest folded.
  let asked = 0;
  const popup = ui.section(doc, v, 'pp', null, { panel: () => { asked += 1; } });
  assert.deepEqual(popup.children.map((c) => c.getAttribute('id')), [null, 'pp-summary', 'pp-see-panel', 'pp-more']);
  assert.equal(text(inNode(popup, 'pp-see-panel')), 'See in the panel');
  for (const fn of inNode(popup, 'pp-see-panel').listeners.click) fn();
  assert.equal(asked, 1);
});

test("a page the adapter opened goes in Il Conto's report as `navigation` only when it knows the kind; else as a `fetch` of the same page, never dropped", () => {
  // Il Conto's ADR-1228 (amended 2026-12-01): an older Il Conto refuses the kind, and with it the report.
  const { r, end } = recorded();
  r.requested({ kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/accounts', status: 200, size: 2140 });
  r.requested({ kind: 'navigation', method: 'GET', host: 'www.bank.example', path: '/orders', status: 200, size: 52_000 });
  r.requested({ kind: 'download', method: 'GET', host: 'www.bank.example', path: '/statements/1.pdf', status: 200, size: 3_400_000 });
  end(20);
  r.end({ outcome: 'complete' });
  const kept = r.snapshot();
  const shape = (requests) => requests.map(({ kind, method, host, path, status, size }) => [kind, method, host, path, status, size]);
  const pages = [
    ['fetch', 'GET', 'www.bank.example', '/accounts', 200, 2140],
    ['navigation', 'GET', 'www.bank.example', '/orders', 200, 52_000],
    ['download', 'GET', 'www.bank.example', '/statements/1.pdf', 200, 3_400_000],
  ];
  // By default, and for an Il Conto with `network.navigation`: as it was.
  assert.deepEqual(shape(activity.report(kept).requests), pages);
  assert.deepEqual(shape(activity.report(kept, { navigation: true }).requests), pages);
  // For one without: the page is a fetch of it, its host, path, status and size as they were, its time too.
  const older = activity.report(kept, { navigation: false }).requests;
  assert.deepEqual(shape(older), [pages[0], ['fetch', 'GET', 'www.bank.example', '/orders', 200, 52_000], pages[2]]);
  assert.equal(older[1].at, kept.requests[1].at);
  assert.equal(kept.requests[1].kind, 'navigation', 'the run\'s own record keeps the kind');
});

test("a refused run's record keeps what its refusal said: a token's field by its path, never a value, read without running it again (2026-12-19)", () => {
  const ended = (result) => {
    const { r, end } = recorded();
    end(20);
    r.end(result);
    return r.snapshot();
  };
  const secret = ended({ outcome: 'failed', reason: 'secret_in_output', refusals: [{ code: 'x', message: 'other' }, { code: 'secret_in_output', message: 'transactions[3].description holds a token the adapter read' }] });
  assert.deepEqual(secret.outcome, { outcome: 'failed', reason: 'secret_in_output', said: 'transactions[3].description holds a token the adapter read' });
  assert.equal(ui.outcomeOf(activity.view(secret)).text, "Failed: the site script's data held a sign-in token, and the run was stopped: its author needs to update it (where: transactions[3].description)");
  const other = ended({ outcome: 'failed', reason: 'output_invalid', refusals: [{ code: 'output_invalid', message: `transactions[0].date: ${'x'.repeat(2000)}` }] });
  assert.equal([...other.outcome.said].length, activity.LOG_LINE);
  assert.match(ui.outcomeOf(activity.view(other)).text, /^Failed: the site script gave data Il Conto can't read: its author needs to update it \(it said: transactions\[0\]\.date: x+…\)$/);
  // A reason that isn't a refusal's keeps nothing more; nor does a refusal of no words, or a record kept before.
  assert.deepEqual(ended({ outcome: 'failed', reason: 'timeout', refusals: [{ code: 'x', message: 'y' }, null] }).outcome, { outcome: 'failed', reason: 'timeout' });
  assert.deepEqual(ended({ outcome: 'failed', reason: 'output_invalid', refusals: [{ code: 'output_invalid' }] }).outcome, { outcome: 'failed', reason: 'output_invalid' });
  assert.equal(ui.outcomeOf({ live: false, outcome: { outcome: 'failed', reason: 'timeout', said: '' } }).text, 'Failed: the run took too long and was stopped: run it again');
});

test("a partial run's record keeps each account it didn't read: its name and what to do, never its id (the user's retest of 2026-12-19)", () => {
  const ended = (result, named) => {
    const { r, end } = recorded();
    end(20);
    r.end(result, named);
    return r.snapshot();
  };
  const named = [{ account_id: 'tdk-c4', name: ' Visa (SYNTHETIC) ' }, { account_id: 'tdk-b2', name: '' }, null];
  const partial = ended({ outcome: 'partial', accounts: [{ account_id: 'tdk-c4', reason: 'open the card in EasyWeb first, then run again' }, { account_id: 'tdk-b2', reason: '' }, { account_id: 'tdk-x', reason: 'locked_out' }, null] }, named);
  assert.deepEqual(partial.outcome, { outcome: 'partial', reason: null, accounts: [
    { account: 'Visa (SYNTHETIC)', reason: 'open the card in EasyWeb first, then run again' },
    { account: null, reason: null },
    { account: null, reason: 'locked_out' },
  ] });
  assert.doesNotMatch(JSON.stringify(partial), /tdk-/, 'never an account id');
  // A code is said as the card says codes (an unknown one in general words).
  assert.equal(ui.outcomeOf(activity.view(partial)).text, `Partial: Visa (SYNTHETIC): open the card in EasyWeb first, then run again; one of your accounts; one of your accounts: ${ui.reasonText('locked_out')}`);
  assert.equal(ui.outcomeOf(activity.view(partial)).tone, 'warn');
  // Without accounts (or not partial), the record keeps none; names given as anything else are none.
  assert.deepEqual(ended({ outcome: 'partial', reason: 'timeout' }, 'x').outcome, { outcome: 'partial', reason: 'timeout' });
  assert.deepEqual(ended({ outcome: 'complete', accounts: [{ account_id: 'a', reason: 'b' }] }).outcome, { outcome: 'complete', reason: null });
  assert.equal(ui.outcomeOf({ live: false, outcome: { outcome: 'partial', reason: null, accounts: [] } }).text, 'Partial');
});

test("a card's header says how the run ended; the adapter's own requests are listed apart, by method, domain and path", () => {
  const { r, end } = recorded();
  r.requested({ kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/accounts', status: 200, size: 2140 });
  r.requested({ kind: 'download', method: 'GET', host: 'www.bank.example', path: '/statements/1.pdf', status: 200, size: 3_400_000 });
  r.requested({ kind: 'fetch', method: 'POST', host: 'api.bank.example', path: '/graphql', status: null, size: null });
  r.requested({ kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/tiny', status: 204, size: 12 });
  r.requested({ kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/big', status: 200, size: 45_000 });
  end(20);
  r.end({ outcome: 'failed', reason: 'write_blocked' });
  const v = activity.view(r.snapshot());
  const { doc } = fakeDom();
  const node = ui.section(doc, v, 'x');
  assert.match(text(inNode(node, 'x-meta')), / · Failed: a write its manifest doesn't declare was sent during the run and blocked \(see Blocked\): its author needs to update it$/);
  assert.equal(text(inNode(node, 'x-requests-title')), "The site script's own requests (5)");
  assert.deepEqual(inNode(node, 'x-requests').children.map((li) => li.children.map(text)), [
    ['GET www.bank.example/accounts', '200, 2.1 kB'],
    ['GET www.bank.example/statements/1.pdf', '200, 3.4 MB', 'download'],
    ['POST api.bank.example/graphql', 'no answer'],
    ['GET www.bank.example/tiny', '204, 12 B'],
    ['GET www.bank.example/big', '200, 45 kB'],
  ]);
  // How each outcome reads.
  const said = (outcome) => ui.outcomeOf({ live: false, outcome }).text;
  assert.deepEqual(['complete', 'partial', 'signed_out', 'site_changed', 'skipped'].map((o) => said({ outcome: o, reason: null })), ['Complete', 'Partial', 'Signed out', 'Site changed', 'Skipped']);
  assert.equal(said({ outcome: 'failed', reason: null }), 'Failed');
  assert.equal(said({ outcome: 'something new', reason: 'the tab closed' }), 'Failed: the tab closed', 'a reason in words: as said');
  // A reason code in plain words with what to do next, never the code itself.
  assert.equal(said({ outcome: 'failed', reason: 'host_not_declared' }), "Failed: the site script asked for a site its manifest doesn't list, and was stopped: its author needs to update it");
  assert.equal(said({ outcome: 'failed', reason: 'timeout' }), 'Failed: the run took too long and was stopped: run it again');
  assert.equal(said({ outcome: 'failed', reason: 'some_new_code' }), 'Failed: the site script stopped with an error: run it again, and if it fails again its author needs to update it');
  for (const key of Object.values(ui.REASONS)) assert.doesNotMatch(I18n.say('en', key), /_/, key);
  assert.deepEqual(ui.outcomeOf({ live: false, outcome: { outcome: 'complete', reason: null } }).tone, 'ok');
  // Past the caps: counted, said.
  const many = activity.view({ ...r.snapshot(), requests_more: 3, more: 2 });
  const capped = ui.section(doc, many, 'y');
  assert.equal(text(inNode(capped, 'y-requests-title')), "The site script's own requests (8)");
  assert.equal(text(inNode(capped, 'y-requests-more')), 'and 3 more requests');
  assert.equal(text(inNode(capped, 'y-contacted-more')), 'and 2 more hosts');
  assert.equal(text(inNode(capped, 'y-contacted-title')), 'Contacted (5)', 'hosts past the caps count with the contacted ones');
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
  assert.equal(text(byId('be-activity-title')), 'Sites in this run');
  // Other changes are not its.
  api.storage.onChanged.fire({ other: { newValue: 1 } }, 'local');
  api.storage.onChanged.fire({ [activity.KEY]: { newValue: null } }, 'sync');
  assert.equal(view.shown.live, true);
  assert.equal(view.render({ latest: 'gone', runs: {} }), null);
  // The adapter's name links to its Details page, in a tab of its own.
  view.render(live);
  const meta = byId('be-activity-meta');
  const [name, , when] = meta.children;
  assert.equal(name.tagName, 'A');
  assert.equal(name.getAttribute('href'), 'chrome-extension://ext/runner/adapter-details.html?id=test.bank');
  assert.equal(name.getAttribute('aria-label'), 'Details of Test Bank');
  assert.equal(name.id, 'be-activity-adapter');
  assert.equal(text(name), 'Test Bank');
  assert.match(text(when), /^from \d\d:\d\d:\d\d$/);
  assert.match(text(meta), /^Test Bank · from \d\d:\d\d:\d\d · Running$/);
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
  const ctx = inBrowser(['vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js'], { document: doc, chrome: fakeApi(activity.keep(undefined, r.snapshot())) });
  const { ui: mounted, ready } = ctx.IlContoActivityUi.mount(ctx);
  await ready;
  await tick();
  assert.equal(mounted.shown.name, 'Test Bank');
  const broken = inBrowser(['vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js'], { document: fakeDom(['be-activity-host']).doc, browser: { storage: { local: { get: async () => { throw new Error('aborted'); } }, onChanged: event() } } });
  assert.equal(await broken.IlContoActivityUi.mount(broken).ready, null, 'a read that failed shows nothing');
  assert.equal(ui.clock('2026-11-25T10:00:00.000Z').length, 8);
  assert.equal(ui.when('2026-11-25T10:00:00.000Z', '2026-11-25T10:00:00.000Z').startsWith('at '), true);
  assert.deepEqual(ui.GROUPS.map((g) => I18n.say('en', g[1])), ['Contacted', 'Not contacted', 'Blocked']);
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
  const node = ui.section(doc, v, 'c');
  const row = inNode(node, 'c-contacted').children[0];
  assert.deepEqual(row.children.map(text).slice(-1), ['Certificate issued to Example Bank plc']);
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
/** The element under `node` with id `id`. */
const inNode = (node, id) => all(node, (n) => n.getAttribute && n.getAttribute('id') === id)[0];
/** The lists (UL) of a node's group boxes, in order. */
const groupLists = (node) => all(node, (n) => n.tagName === 'UL' && n.className === 'be-activity-list');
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
  // A page's section (h2, under its h1): its cards h3, their boxes h4, no level skipped.
  assert.equal(byId('net').children[0].children[0].tagName, 'H2');
  assert.equal(text(byId('n-empty')), 'Nothing yet.');
  // What the section is, behind "What's this?".
  assert.equal(byId('n-about').tagName, 'DETAILS');
  // One adapter: its card, the section's ids, headed by its name (a link to its Details page).
  network.select((k) => ui.runsOf(k, ['test.bank']), 'Not run.');
  assert.equal(network.shown.length, 1);
  assert.equal(byId('n-card').tagName, 'ARTICLE');
  assert.match(text(byId('n-meta')), /^\d\d:\d\d:00 to \d\d:\d\d:20 · Ended$/, 'the heading names the source');
  assert.equal(text(byId('n-summary')), '3 contacted · 2 not contacted · 4 blocked, 2 with a write');
  assert.equal(byId('n-summary').getAttribute('role'), 'status');
  const details = byId('n-adapter');
  assert.deepEqual([details.tagName, text(details), details.getAttribute('aria-label'), details.getAttribute('href')], ['A', 'Test Bank', 'Details of Test Bank', 'chrome-extension://ext/runner/adapter-details.html?id=test.bank']);
  assert.equal(byId('n-card-title').tagName, 'H3');
  await details.listeners.click[0]({ preventDefault: () => {} });
  assert.deepEqual(api.opened.at(-1), { url: details.getAttribute('href') });
  assert.equal(byId('n-requests-title'), null, 'no request of its own: not shown');
  assert.deepEqual(['n-contacted-title', 'n-not-contacted-title', 'n-blocked-title'].map((id) => [byId(id).tagName, text(byId(id))]), [['H4', 'Contacted (3)'], ['H4', 'Not contacted (2)'], ['H4', 'Blocked (4)']]);
  // Folded under the summary; opened, it stays open as the section is drawn again.
  const fold = byId('n-more');
  assert.equal(fold.tagName, 'DETAILS');
  fold.open = true;
  for (const fn of fold.listeners.toggle) fn();
  network.select((k) => ui.runsOf(k, ['test.bank']), 'Not run again.');
  assert.notEqual(byId('n-more'), fold);
  assert.equal(byId('n-more').open, true);
  // Each row has its "Who owns it?", named for its domain.
  const ask = byFocus(byId('n'), 'n-blocked tracker.example ask');
  assert.deepEqual([text(ask), ask.getAttribute('aria-label')], ['Who owns it?', 'Who owns it? tracker.example']);
  // Several (Export all): a card per adapter, its name a link to its Details page.
  network.select((k) => ui.runsOf(k, ['test.bank', 'test.other x', 'gone']));
  assert.equal(byId('n-summary'), null);
  assert.equal(text(byId('n-test-other-x-adapter')), 'Other Bank');
  assert.equal(byId('n-test-other-x-adapter').getAttribute('aria-label'), 'Details of Other Bank');
  assert.equal(byId('n-test-bank-card-title').tagName, 'H3');
  assert.equal(byId('n-test-bank-contacted-title').tagName, 'H4');
  assert.match(text(byId('n-test-other-x-meta')), /^\d\d:\d\d:00 to \d\d:\d\d:20 · Ended$/);
  assert.equal(text(byId('n-test-other-x-summary')), '3 contacted · 2 not contacted · 4 blocked, 2 with a write');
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
  for (const code of Object.keys(ui.FAILED)) assert.equal(ui.failedText(code), I18n.say('en', ui.FAILED[code]));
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
  assert.deepEqual(failed(), [I18n.say('en', ui.FAILED.busy)]);
  await byFocus(byId('net'), 'n-blocked tracker.example ask').click();
  assert.deepEqual(failed(), [I18n.say('en', ui.FAILED.failed)]);
  await byFocus(byId('net'), 'n-blocked tracker.example ask').click();
  assert.deepEqual(failed(), [I18n.say('en', ui.FAILED.failed)]);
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
  assert.equal(inNode(byId('net'), 'n-summary').getAttribute('role'), 'status');
  assert.equal(all(byId('net'), (n) => n.className === 'be-owner-said')[0].getAttribute('role'), 'status', 'with no region of the page, the answer its own status');
  const bare = ui.createNetworkUi(doc, byId('net'), lookupApi(kept, []), { prefix: 'b', activity, lookups: false, say: () => null, select: (k) => ui.runsOf(k, ['test.bank']) });
  await bare.refresh();
  assert.equal(bare.lookups, null);
  assert.equal(all(byId('net'), (n) => n.className === 'be-owner').length, 0);
  // The page's one status region (the side panel's screen's): its counts no status.
  assert.equal(inNode(byId('net'), 'b-summary').getAttribute('role'), null);
  // With it, what a lookup says is said there too, named by its domain; under its row, no status of its own.
  const said = [];
  const routed = ui.createNetworkUi(doc, byId('net'), lookupApi(kept, [{ ok: false, error: { code: 'busy', message: 'x' } }]), { prefix: 's', activity, say: (t) => said.push(t), select: (k) => ui.runsOf(k, ['test.bank']) });
  await routed.refresh();
  await byFocus(byId('net'), 's-blocked tracker.example ask').click();
  assert.deepEqual(said, [`tracker.example: ${I18n.say('en', 'activity_lookup_asking')}`, `tracker.example: ${I18n.say('en', ui.FAILED.busy)}`]);
  assert.ok(all(byId('net'), (n) => n.className === 'be-owner-said').every((n) => n.getAttribute('role') === null));
  assert.equal(ui.lookupText('d.example', { phase: 'idle' }), '');
  assert.equal(ui.lookupText('d.example', { phase: 'consent', server: 'rdap.example', domain: 'd.example' }), `d.example: ${I18n.say('en', 'activity_lookup_consent', { server: 'rdap.example', domain: 'd.example' })}`);
  const result = { domain: 'd.example', registrant: 'Example Bank plc', withheld: 'published', registrar: null, registered: null, server: 's.example', at: '2026-11-25T10:00:00.000Z' };
  assert.equal(ui.lookupText('d.example', { phase: 'done', result }), `d.example: ${ui.ownerLines(result).join(' ')}`);
  assert.equal(ui.slug('a.b c'), 'a-b-c');
});

test("the adapter's own requests (ADR-1037): checked again, by method, host and path, never a query; withheld, capped, counted", () => {
  let ms = T(0);
  const changes = [];
  const r = activity.createRecorder(MANIFEST, ABOUT, { now: () => ms, onChange: () => changes.push(true) });
  const ok = (m) => r.requested({ kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/accounts', status: 200, size: 10, ...m });
  ms = T(1);
  assert.equal(ok({ path: '/accounts?token=SYNTHETIC-QUERY#top' }), true);
  assert.equal(ok({ kind: 'download', method: 'get', host: 'A.CDN.EXAMPLE', path: '/s/1.pdf', status: 200, size: 2048 }), true);
  assert.equal(ok({ method: 'POST', path: '/graphql', status: null, size: 5 }), true, 'a failed request: no status, so no size');
  assert.equal(ok({ status: 999, size: 7 }), true, 'a status no answer has: none');
  assert.equal(ok({ status: 200, size: -1 }), true, 'a size that is none');
  assert.equal(ok({ path: '/s/SYNTHETIC-HELD/x' }), true);
  // Dropped: what no runtime of the manifest's hosts would tell.
  for (const bad of [{ kind: 'beacon' }, { method: 'G E T' }, { method: '' }, { host: 'evil.example' }, { host: 'www.bank.example:443' }, { path: 'accounts' }, { path: '?q=1' }]) {
    assert.equal(ok(bad), false, JSON.stringify(bad));
  }
  assert.equal(r.requested(null), false);
  const held = activity.createRecorder(MANIFEST, ABOUT, { now: () => ms });
  held.requested({ kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/s/SYNTHETIC-HELD/x', status: 200, size: 1 }, (text) => text.includes('SYNTHETIC-HELD'));
  assert.deepEqual(held.snapshot().requests.map((q) => q.path), ['/s/{withheld}/x']);
  const kept = r.snapshot();
  assert.deepEqual(kept.requests, [
    { kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/accounts', status: 200, size: 10, at: '2026-11-25T10:00:01.000Z' },
    { kind: 'download', method: 'GET', host: 'a.cdn.example', path: '/s/1.pdf', status: 200, size: 2048, at: '2026-11-25T10:00:01.000Z' },
    { kind: 'fetch', method: 'POST', host: 'www.bank.example', path: '/graphql', status: null, size: null, at: '2026-11-25T10:00:01.000Z' },
    { kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/accounts', status: null, size: null, at: '2026-11-25T10:00:01.000Z' },
    { kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/accounts', status: 200, size: null, at: '2026-11-25T10:00:01.000Z' },
    { kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/s/SYNTHETIC-HELD/x', status: 200, size: 10, at: '2026-11-25T10:00:01.000Z' },
  ]);
  assert.doesNotMatch(JSON.stringify(kept), /SYNTHETIC-QUERY|top/);
  assert.equal(changes.length, 6, 'each kept one is said');
  // Past REQUESTS: counted only.
  const many = activity.createRecorder(MANIFEST, ABOUT, { now: () => 0 });
  for (let i = 0; i < activity.REQUESTS + 3; i += 1) many.requested({ kind: 'fetch', method: 'GET', host: 'www.bank.example', path: `/p/${i}`, status: 200, size: 1 });
  assert.deepEqual([many.snapshot().requests.length, many.snapshot().requests_more], [activity.REQUESTS, 3]);
  // What the runtime refused never left: blocked, by its method; what doesn't read as one is not counted.
  assert.equal(r.refused('Evil.Example', 'post', T(2)), true);
  assert.equal(r.refused('evil.example', 'GET', T(3)), true);
  assert.equal(r.refused('not a host', 'GET', T(3)), false);
  assert.equal(r.refused('evil.example', '', T(3)), false);
  assert.deepEqual(r.snapshot().blocked, [{ host: 'evil.example', reads: 1, writes: 1, unknown: 0, first: '2026-11-25T10:00:02.000Z', last: '2026-11-25T10:00:03.000Z' }]);
  // Hosts past HOSTS in a list: counted once each.
  const crowded = activity.createRecorder(MANIFEST, ABOUT, { now: () => 0 });
  for (let i = 0; i < activity.HOSTS + 2; i += 1) crowded.blocked(`h${i}.example`, 'GET', 1, false);
  crowded.blocked(`h${activity.HOSTS}.example`, 'GET', 2, false);
  crowded.contacted('www.bank.example', 'GET', 1);
  assert.equal(crowded.snapshot().more, 2);
  // The page's timing's hosts past HOSTS are counted too, once each, one already counted not again.
  const at = '2026-11-25T10:00:00.000Z';
  crowded.page([`h${activity.HOSTS}.example`, 'p1.test', 'p2.test', 'p2.test'].map((host) => ({ host, at, last: at, count: 1 })));
  assert.equal(crowded.snapshot().more, 4);
  assert.equal(crowded.snapshot().more, 4, 'a snapshot counts nothing twice');
  assert.equal(crowded.snapshot().blocked.length, activity.HOSTS);
  // Withheld, then cut: a short secret in a path cut to PATH can't make it longer (Il Conto refuses a report that is).
  const secret = 'SYNTH-08';
  const long = activity.createRecorder(MANIFEST, ABOUT, { now: () => 0 });
  long.requested({ kind: 'fetch', method: 'GET', host: 'www.bank.example', path: `/${secret}/${'a'.repeat(activity.PATH + 20)}`, status: 200, size: 1 }, (text) => text.includes(secret));
  const [kept1] = long.snapshot().requests;
  assert.equal([...kept1.path].length, activity.PATH);
  assert.equal(kept1.path.startsWith(`/${activity.WITHHELD}/aaa`), true);
  assert.equal(activity.reportPath(kept1.path), kept1.path, "Il Conto's own cut gives it back");
  // A secret past where the path is cut is withheld before the cut, never shown in part.
  long.requested({ kind: 'fetch', method: 'GET', host: 'www.bank.example', path: `/${'a'.repeat(activity.PATH - 5)}/${secret}`, status: 200, size: 1 }, (text) => text.includes(secret));
  assert.doesNotMatch(long.snapshot().requests[1].path, /SYNTH/);
});

test("a path as a run keeps it: from its /, cut before its query, at most so long; a segment holding a secret withheld, the whole path when one spans segments", () => {
  assert.equal(activity.reportPath('/a/b?x=1#y'), '/a/b');
  assert.equal(activity.reportPath('/a#y?x'), '/a');
  assert.equal(activity.reportPath('a/b'), null);
  assert.equal(activity.reportPath(''), null);
  const long = `/${'é'.repeat(600)}`;
  const cut = activity.reportPath(long);
  assert.equal([...cut].length, activity.PATH);
  assert.equal(cut.endsWith(activity.CUT), true);
  assert.equal(activity.reportPath(`/${'a'.repeat(activity.PATH - 1)}`).length, activity.PATH, 'at the limit: kept whole');
  const token = 'abcd1234/efgh5678';
  const held = (text) => text.includes(token) || text.includes('SECRET1');
  assert.equal(activity.withhold('/plain/path', held), '/plain/path');
  assert.equal(activity.withhold('/a/SECRET1/b', held), '/a/{withheld}/b');
  assert.equal(activity.withhold('/a/x%53ECRET1/b', held), '/a/{withheld}/b', 'percent-decoded too');
  assert.equal(activity.withhold('/s/abcd1234/efgh5678/x', held), '/{withheld}', 'a secret across segments: the whole path');
  assert.equal(activity.withhold('/a/%E0%A4%A/b', () => false), '/a/%E0%A4%A/b', 'a lone % kept as written');
});

test("a run's record as Il Conto's network report (ADR-1031's RunDomains): what each host is, the manifest's hosts, the adapter's requests", () => {
  const manifest = {
    ...MANIFEST,
    hosts: [{ host: 'www.bank.example', purpose: 'The bank\'s pages' }, 'api.bank.example', '*.cdn.example', 'auth.idp.example', 'other.test'],
    known_blocked: [{ host: 'tracker.example', note: 'A synthetic tracker, not needed, blocked' }],
  };
  const runtime = load('tests/helpers/ilconto-runtime.cjs');
  const r = activity.createRecorder(manifest, ABOUT, { now: () => T(0), knownNote: (host) => runtime.knownNote(manifest, host) });
  r.contacted('www.bank.example', 'GET', T(1));
  r.contacted('a.cdn.example', 'GET', T(2));
  r.contacted('other.test', 'GET', T(2));
  r.blocked('tracker.example', 'GET', T(3), false);
  r.blocked('pixel.test', 'GET', T(3), false);
  const beacon = { method: 'POST', url: 'https://api.bank.example/rb_{id}', note: 'A synthetic beacon' };
  r.blocked('api.bank.example', 'POST', T(4), true, beacon);
  r.requested({ kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/accounts?SYNTHETIC=1', status: 200, size: 5 });
  r.end({ outcome: 'complete' });
  const report = activity.report(r.snapshot());
  assert.deepEqual(report, {
    contacted: [
      { host: 'www.bank.example', what: { kind: 'host_purpose', purpose: "The bank's pages" }, reads: 1, writes: 0, unseen: 0, first: '2026-11-25T10:00:01.000Z', last: '2026-11-25T10:00:01.000Z' },
      { host: 'a.cdn.example', what: { kind: 'declared' }, reads: 1, writes: 0, unseen: 0, first: '2026-11-25T10:00:02.000Z', last: '2026-11-25T10:00:02.000Z' },
      { host: 'other.test', what: { kind: 'declared' }, reads: 1, writes: 0, unseen: 0, first: '2026-11-25T10:00:02.000Z', last: '2026-11-25T10:00:02.000Z' },
    ],
    not_contacted: [
      { host: 'api.bank.example', what: { kind: 'institution', name: 'Example Bank' } },
      { host: 'auth.idp.example', what: { kind: 'third_party', purpose: 'Signs you in' } },
    ],
    blocked: [
      { host: 'tracker.example', what: { kind: 'known', note: 'A synthetic tracker, not needed, blocked' }, reads: 1, writes: 0, unseen: 0, first: '2026-11-25T10:00:03.000Z', last: '2026-11-25T10:00:03.000Z' },
      { host: 'pixel.test', what: { kind: 'other' }, reads: 1, writes: 0, unseen: 0, first: '2026-11-25T10:00:03.000Z', last: '2026-11-25T10:00:03.000Z' },
      { host: 'api.bank.example', what: { kind: 'institution', name: 'Example Bank' }, reads: 0, writes: 1, unseen: 0, first: '2026-11-25T10:00:04.000Z', last: '2026-11-25T10:00:04.000Z', known_writes: [{ ...beacon, count: 1 }] },
    ],
    allowed: ['www.bank.example', 'api.bank.example', '*.cdn.example', 'auth.idp.example', 'other.test'],
    requests: [{ kind: 'fetch', method: 'GET', host: 'www.bank.example', path: '/accounts', status: 200, size: 5, at: '2026-11-25T10:00:00.000Z' }],
  });
  // Past the caps, said; an older record (no requests kept) has none.
  const capped = activity.report({ ...r.snapshot(), more: 3, requests_more: 2 });
  assert.deepEqual([capped.more, capped.requests_more], [3, 2]);
  const { requests: _r, requests_more: _m, more: _o, ...older } = r.snapshot();
  assert.deepEqual(Object.keys(activity.report(older)).sort(), ['allowed', 'blocked', 'contacted', 'not_contacted']);
  assert.deepEqual(activity.view(older).requests, []);
  // A page's host the guard saw (unseen method) keeps its count.
  const page = activity.createRecorder(manifest, ABOUT, { now: () => T(0) });
  page.page([{ host: 'late.test', at: '2026-11-25T10:00:05.000Z', last: '2026-11-25T10:00:05.000Z', count: 2 }]);
  assert.equal(activity.report(page.snapshot()).blocked[0].unseen, 2);
});

test("the popup over a site: that site's adapter's last run, not another site's; the latest of any off a site with none", async () => {
  const { r } = recorded();
  const bank = r.snapshot();
  const other = { ...bank, adapter: { ...bank.adapter, id: 'test.other', name: 'Test Other' }, institutions: [{ name: 'Other', domain: 'other.example' }], hosts: ['other.example'], started: '2026-11-25T11:00:00.000Z' };
  const kept = activity.keep(activity.keep(undefined, bank), other);
  assert.equal(kept.latest, 'test.other');
  const { doc, byId } = fakeDom(['be-activity-host']);
  const view = ui.createActivityUi(doc, byId('be-activity-host'), fakeApi(kept), { activity });
  assert.equal((await view.refresh()).name, 'Test Other', 'no site yet: the latest');
  assert.equal((await view.forSite('www.bank.example')).name, 'Test Bank', "the bank's, though another ran since");
  assert.equal((await view.forSite('elsewhere.example')).name, 'Test Other', 'a site with no run: the latest');
  assert.equal((await view.forSite(null)).name, 'Test Other');
  assert.equal(view.render(null), null);
  assert.equal(view.render({ latest: null, runs: {} }), null);
});

test("in a French browser the run card's own words are French (the word tables, runner/i18n.js); what a domain is too", () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'fr-FR' }, configurable: true });
  try {
    assert.equal(ui.title({ live: false }), 'Sites de la dernière exécution');
    assert.deepEqual(ui.outcomeOf({ live: false, outcome: { outcome: 'failed', reason: 'timeout' } }), { text: 'Échouée : l’exécution a pris trop de temps et a été arrêtée : relancez-la', tone: 'bad' });
    assert.equal(ui.failedText('busy'), I18n.say('fr', 'activity_lookup_busy'));
    assert.equal(activity.OWN_FILES('loblaws.ca'), 'Les fichiers du site lui-même (loblaws.ca)');
    assert.equal(activity.MAY_TEXT(['styles', 'fonts', 'reads']), 'ses feuilles de style, polices et lectures');
    assert.equal(activity.MAY_TEXT(['reads', 'images']), 'ses images et lectures');
  } finally {
    if (before) Object.defineProperty(globalThis, 'navigator', before);
    else delete globalThis.navigator;
  }
});

test("the run's log is kept with its record, live, and shown in its card with Copy log; past LOGS counted, a long line cut", async () => {
  const changes = [];
  const r = activity.createRecorder(MANIFEST, ABOUT, { now: () => T(0), onChange: () => changes.push(1) });
  r.log('Loblaw: 1 receipts\' lines don\'t reach Loblaw\'s subtotal; their orders\' fields: bagFee, subTotal');
  r.log(42);
  assert.equal(changes.length, 2, 'said live');
  assert.deepEqual(r.snapshot().logs, ["Loblaw: 1 receipts' lines don't reach Loblaw's subtotal; their orders' fields: bagFee, subTotal", '42']);
  const v = activity.view(r.snapshot());
  assert.deepEqual([v.logs.length, v.logsMore, v.version], [2, 0, '1.0.0']);
  const { doc } = fakeDom();
  const node = ui.section(doc, v, 'k');
  assert.equal(text(inNode(node, 'k-log-title')), "The site script's log");
  assert.deepEqual(inNode(node, 'k-log-lines').children.map(text), v.logs);
  // Copied: the adapter and its version, then its lines.
  const copied = [];
  globalThis.navigator ??= {};
  const before = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (s) => copied.push(s) } }, configurable: true, writable: true });
  try {
    await inNode(node, 'k-copy-log').click();
    assert.deepEqual(copied, [`Test Bank 1.0.0 (test.bank)\n${v.logs.join('\n')}`]);
    assert.equal(text(inNode(node, 'k-log-status')), 'Log copied');
    // A clipboard that refuses, and none: said, never thrown.
    globalThis.navigator = { clipboard: { writeText: async () => { throw new Error('denied'); } } };
    await inNode(node, 'k-copy-log').click();
    assert.equal(text(inNode(node, 'k-log-status')), "The log couldn't be copied: select its lines and copy them");
    globalThis.navigator = {};
    await inNode(node, 'k-copy-log').click();
    assert.equal(text(inNode(node, 'k-log-status')), "The log couldn't be copied: select its lines and copy them");
    // So many lines, no more: the rest counted, a long line cut, the copy saying how many weren't kept.
    const many = activity.createRecorder(MANIFEST, ABOUT, { now: () => T(0) });
    many.log('x'.repeat(activity.LOG_LINE + 5));
    for (let i = 1; i < activity.LOGS + 3; i += 1) many.log(`line ${i}`);
    const kept = many.snapshot();
    assert.deepEqual([kept.logs.length, kept.logs_more, [...kept.logs[0]].length, kept.logs[0].endsWith(activity.CUT)], [activity.LOGS, 3, activity.LOG_LINE, true]);
    const mv = activity.view({ ...kept, adapter: { ...kept.adapter, version: undefined } });
    const card = ui.section(fakeDom().doc, mv, 'm');
    assert.equal(all(card, (n) => n.className === 'be-log-more').map(text)[0], '…and 3 more lines, not kept');
    globalThis.navigator = { clipboard: { writeText: async (s) => copied.push(s) } };
    await inNode(card, 'm-copy-log').click();
    assert.match(copied.at(-1), /^Test Bank \(test\.bank\)\n/);
    assert.match(copied.at(-1), /\n…and 3 more lines, not kept$/);
  } finally {
    if (before) Object.defineProperty(globalThis, 'navigator', before);
  }
  // A run that wrote nothing, and a record kept before logs: no log part.
  const none = ui.section(fakeDom().doc, activity.view({ ...r.snapshot(), logs: undefined, logs_more: undefined }), 'n');
  assert.equal(inNode(none, 'n-log'), undefined);
});

test("a line added to a run's kept log once it ended: only that run's, kept as its own lines are", () => {
  const record = (started, logs, more) => ({ adapter: { id: 'test.bank' }, started, logs, ...(more === undefined ? {} : { logs_more: more }) });
  const kept = { latest: 'test.bank', runs: { 'test.bank': record('2026-12-23T10:00:00.000Z', ['read 3']), 'test.other': record('x', []) }, past: {} };
  const after = activity.logAfter(kept, 'test.bank', '2026-12-23T10:00:00.000Z', 'Sent to Il Conto: 1 balances sent: 1 kept.');
  assert.deepEqual(after.runs['test.bank'].logs, ['read 3', 'Sent to Il Conto: 1 balances sent: 1 kept.']);
  assert.equal(after.runs['test.other'], kept.runs['test.other']);
  assert.deepEqual(kept.runs['test.bank'].logs, ['read 3'], 'the kept one unchanged');
  // A later run of the adapter, or none kept: as it is.
  assert.equal(activity.logAfter(kept, 'test.bank', 'earlier', 'x'), kept);
  assert.equal(activity.logAfter(kept, 'test.none', 'x', 'x'), kept);
  assert.equal(activity.logAfter(undefined, 'test.bank', 'x', 'x'), undefined);
  // A record from before runs had a log; a long line cut; a full log counts it only.
  assert.deepEqual(activity.logAfter({ runs: { a: { started: 's' } } }, 'a', 's', 'x').runs.a.logs, ['x']);
  assert.equal([...activity.logAfter({ runs: { a: { started: 's', logs: [] } } }, 'a', 's', 'y'.repeat(activity.LOG_LINE + 5)).runs.a.logs[0]].length, activity.LOG_LINE);
  const full = { runs: { a: record('s', Array.from({ length: activity.LOGS }, () => 'l')) } };
  assert.deepEqual([activity.logAfter(full, 'a', 's', 'x').runs.a.logs.length, activity.logAfter(full, 'a', 's', 'x').runs.a.logs_more], [activity.LOGS, 1]);
  assert.equal(activity.logAfter({ runs: { a: record('s', full.runs.a.logs, 2) } }, 'a', 's', 'x').runs.a.logs_more, 3);
});
