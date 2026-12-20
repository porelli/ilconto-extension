// A tab's domains while the person browses a supported site (ADR-1021):
// the record and its counts (runner/activity.js), the tracker the
// background drives, the watcher in the page (runner/watch.js) and how the
// popup and the side panel show it (runner/activity-ui.js), over fakes.
// Synthetic hosts only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { event, fakeDom, inBrowser, load, plain, tick } from './helpers/runner.mjs';
import './helpers/source-pages.mjs';

const activity = load('runner/activity.js');
const ui = load('runner/activity-ui.js');
const watch = load('runner/watch.js');

const BANK = {
  id: 'test.bank',
  name: 'Test Bank',
  institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
  hosts: ['bank.example', { host: 'api.bank.example', purpose: 'Your accounts' }, '*.cdn.example'],
  third_parties: [{ domain: 'idp.example', purpose: 'Signs you in' }],
};
const OTHER = { id: 'test.other', name: 'Other Bank', institutions: [{ name: 'Example Bank', domain: 'bank.example' }], hosts: ['bank.example', 'auth.idp.example'] };
const SITE = { label: 'Example Bank', domains: ['api.bank.example', 'auth.idp.example', 'bank.example'] };
const T = (s) => Date.parse(`2026-11-26T10:00:${String(s).padStart(2, '0')}Z`);
const text = (node) => node.textContent;

/** The tracker over fakes: a session store, the sites, the pause, the run. */
function tracker(over = {}) {
  const session = {};
  const injected = [];
  const timers = [];
  // `reach`: the hosts the extension may reach (webRequest sees a request from a page to a host when it may reach both);
  // `guard`: the running adapter's guard, `{hosts, covers(details)}`, or null.
  const state = {
    paused: new Set(),
    guard: null,
    reach: new Set(['bank.example', 'api.bank.example', 'x.cdn.example', 'tracker.example', 'outside.example']),
    asked: [],
    sites: { 'bank.example': true, 'api.bank.example': true, 'auth.idp.example': true },
  };
  const env = {
    session: { get: async (key) => ({ [key]: session[key] }), set: async (values) => Object.assign(session, structuredClone(values)) },
    ready: Promise.resolve(true),
    site: async (host) => (state.sites[host] ? { site: SITE, manifests: [BANK, OTHER] } : null),
    paused: (host) => (state.paused.has(host) || state.paused.has('*') ? { scope: 'site' } : null),
    guarded: (details) => (state.guard !== null && state.guard.covers(details) ? state.guard.hosts : null),
    blockedErrors: ['net::ERR_BLOCKED_BY_CLIENT', 'NS_ERROR_ABORT'],
    sees: async (page, host) => {
      state.asked.push(`${page} ${host}`);
      return state.reach.has(page) && state.reach.has(host);
    },
    inject: async (tabId) => { injected.push(tabId); },
    now: () => T(0),
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    ...over,
  };
  const b = activity.createBrowsing(env);
  const fire = async () => { for (const fn of timers.splice(0)) await fn(); };
  return { b, env, session, injected, timers, state, fire, kept: () => session[activity.BROWSING] };
}

const req = (over) => ({ tabId: 4, url: 'https://bank.example/accounts?x=SECRET', method: 'GET', type: 'xmlhttprequest', timeStamp: T(1), ...over });

test('a tab on a supported site: its record names the site, its adapters and their hosts, institutions, purposes and third parties together', () => {
  const r = activity.tabRecord(SITE, 'bank.example', [BANK, OTHER], T(0));
  assert.deepEqual(r.site, SITE);
  assert.notEqual(r.site.domains, SITE.domains, 'a copy');
  assert.equal(r.page, 'bank.example');
  assert.deepEqual(r.adapters, [
    { id: 'test.bank', name: 'Test Bank', hosts: ['bank.example', 'api.bank.example', '*.cdn.example'] },
    { id: 'test.other', name: 'Other Bank', hosts: ['bank.example', 'auth.idp.example'] },
  ]);
  assert.deepEqual(r.hosts, ['bank.example', 'api.bank.example', '*.cdn.example', 'auth.idp.example']);
  assert.deepEqual(r.institutions, [{ name: 'Example Bank', domain: 'bank.example' }]);
  assert.deepEqual(r.host_purposes, [{ host: 'api.bank.example', purpose: 'Your accounts' }]);
  assert.deepEqual(r.third_parties, [{ domain: 'idp.example', purpose: 'Signs you in', may: ['scripts'] }]);
  assert.equal(r.started, '2026-11-26T10:00:00.000Z');
  assert.deepEqual(r.seen, []);
  assert.deepEqual([r.sources, r.full], [{}, false]);
  assert.equal(activity.listed(r, 'x.cdn.example'), true);
  assert.equal(activity.listed(r, 'cdn.bank.example'), false);
});

test('a host is counted per status: reads, writes, method not seen, first and last time; a full list takes no new host', () => {
  const r = activity.tabRecord(SITE, 'bank.example', [BANK], T(0));
  assert.equal(activity.tally(r, 'bank.example', 'allowed', 'reads', { first: T(5) }), true);
  activity.tally(r, 'bank.example', 'allowed', 'writes', { first: T(2) });
  activity.tally(r, 'bank.example', 'allowed', 'unknown', { first: T(3), last: T(9), n: 3 });
  activity.tally(r, 'bank.example', 'blocked', 'writes', { first: T(4) });
  assert.deepEqual(r.seen, [
    { host: 'bank.example', status: 'allowed', reads: 1, writes: 1, unknown: 3, first: '2026-11-26T10:00:02.000Z', last: '2026-11-26T10:00:09.000Z' },
    { host: 'bank.example', status: 'blocked', reads: 0, writes: 1, unknown: 0, first: '2026-11-26T10:00:04.000Z', last: '2026-11-26T10:00:04.000Z' },
  ]);
  assert.equal(r.updated, '2026-11-26T10:00:09.000Z');
  for (let i = r.seen.length; i < activity.HOSTS; i += 1) activity.tally(r, `h${i}.test`, 'outside', 'unknown', { first: T(1) });
  assert.equal(activity.tally(r, 'one-more.test', 'outside', 'unknown', { first: T(1) }), false);
  assert.equal(activity.tally(r, 'h5.test', 'outside', 'unknown', { first: T(1) }), true, 'a host it has still counts');
  assert.equal(r.seen.length, activity.HOSTS);
  assert.equal(r.updated, '2026-11-26T10:00:09.000Z', 'only a later time moves it');
});

test('a tab grouped: allowed, outside the list, blocked, each domain with what it is and the domain a lookup asks about', () => {
  const r = activity.tabRecord(SITE, 'bank.example', [BANK, OTHER], T(0));
  activity.tally(r, 'api.bank.example', 'allowed', 'reads', { first: T(1) });
  activity.tally(r, 'auth.idp.example', 'allowed', 'unknown', { first: T(2), n: 2 });
  activity.tally(r, 'pixel.test', 'outside', 'unknown', { first: T(3) });
  activity.tally(r, 'tracker.example', 'blocked', 'reads', { first: T(4) });
  const v = activity.tabView(r);
  assert.equal(v.site, 'Example Bank');
  assert.deepEqual(v.adapters, [{ id: 'test.bank', name: 'Test Bank' }, { id: 'test.other', name: 'Other Bank' }]);
  assert.deepEqual([v.started, v.updated], ['2026-11-26T10:00:00.000Z', '2026-11-26T10:00:04.000Z']);
  assert.deepEqual(v.allowed.map((e) => [e.host, e.count, e.what.text, e.hint]), [
    ['api.bank.example', 1, "Example Bank's own site: Your accounts", 'bank.example'],
    ['auth.idp.example', 2, 'Signs you in (from Other Bank\'s list of sites)', 'idp.example'],
  ]);
  assert.deepEqual(v.outside.map((e) => [e.host, e.what.kind, e.domain, e.hint]), [['pixel.test', 'unlisted', 'pixel.test', null]]);
  assert.deepEqual(v.blocked.map((e) => [e.host, e.reads, e.writes, e.unknown, e.first, e.last]), [['tracker.example', 1, 0, 0, '2026-11-26T10:00:04.000Z', '2026-11-26T10:00:04.000Z']]);
  assert.equal(activity.tabView(r, () => ({ organisation: 'Synthetic Co', category: 'Analytics' })).outside[0].what.text, 'Synthetic Co: Analytics');
  assert.equal(v.full, false);
});

test("a page's host, and what the watcher says as kept: hosts, times and counts only", () => {
  assert.equal(activity.hostOfUrl('https://bank.example/a?b=c'), 'bank.example');
  assert.equal(activity.hostOfUrl('wss://live.bank.example/'), 'live.bank.example');
  assert.equal(activity.hostOfUrl('chrome-extension://ext/x.js'), null);
  assert.equal(activity.hostOfUrl('not a url'), null);
  assert.deepEqual(activity.pageEntries(null), []);
  const ok = { host: 'Pixel.Test', first: T(1), last: T(2), count: 2, path: '/SECRET' };
  assert.deepEqual(activity.pageEntries([ok, null, 'x', { ...ok, host: 'a/b' }, { ...ok, host: 1 }, { ...ok, first: 'x' }, { ...ok, last: T(0) }, { ...ok, count: 0 }, { ...ok, count: 1.5 }]),
    [{ host: 'pixel.test', first: T(1), last: T(2), count: 2 }]);
  assert.equal(activity.pageEntries(Array.from({ length: activity.HOSTS + 5 }, () => ok)).length, activity.HOSTS);
  // The page a request came from: a page's own host, else its initiator's (Chrome's, Firefox's document or origin), else the tab's page.
  assert.equal(activity.pageOf({ type: 'main_frame', url: 'https://api.bank.example/x', initiator: 'https://elsewhere.example' }, 'bank.example'), 'api.bank.example');
  assert.equal(activity.pageOf({ type: 'image', initiator: 'https://cdn.bank.example' }, 'bank.example'), 'cdn.bank.example');
  assert.equal(activity.pageOf({ type: 'image', documentUrl: 'https://api.bank.example/p?SECRET' }, 'bank.example'), 'api.bank.example');
  assert.equal(activity.pageOf({ type: 'image', originUrl: 'https://auth.idp.example/' }, 'bank.example'), 'auth.idp.example');
  assert.equal(activity.pageOf({ type: 'image', initiator: 'null' }, 'bank.example'), 'bank.example');
  assert.equal(activity.pageOf({ type: 'image' }, 'bank.example'), 'bank.example');
});

test('browsing: allowed hosts from webRequest, the rest from the page; nothing outside the list blocked; written at most every so often', async () => {
  const { b, session, fire, timers, kept } = tracker();
  await b.ready;
  // The page loads: its navigation begins the record.
  await b.reached(req({ type: 'main_frame', url: 'https://bank.example/accounts', timeStamp: T(1) }));
  await b.reached(req({ url: 'https://api.bank.example/list?SECRET', method: 'POST', timeStamp: T(2) }));
  await b.reached(req({ url: 'https://x.cdn.example/a.js', method: 'HEAD', timeStamp: T(3) }));
  // From the browser's cache too, as the page's timing counts it.
  await b.reached(req({ fromCache: true }));
  // Not counted: no tab, no host, a host not listed (the page's timing says it), another tab with no record.
  await b.reached(req({ tabId: -1 }));
  await b.reached(req({ url: 'data:,x' }));
  await b.reached(req({ url: 'https://outside.example/p' }));
  await b.reached(req({ tabId: 9 }));
  assert.equal(timers.length, 1, 'one write for all of it');
  assert.equal(session[activity.BROWSING], undefined, 'not yet');
  await fire();
  const r = kept().tabs[4];
  assert.deepEqual(r.seen.map((e) => [e.host, e.status, e.reads, e.writes, e.unknown]), [
    ['bank.example', 'allowed', 2, 0, 0],
    ['api.bank.example', 'allowed', 0, 1, 0],
    ['x.cdn.example', 'allowed', 1, 0, 0],
  ]);
  // The page's timing: listed hosts webRequest counts are not counted again; one it can't see is, method not seen; the rest are outside the list.
  await b.page(4, 'https://bank.example/accounts', [
    { host: 'bank.example', first: T(1), last: T(1), count: 1 },
    { host: 'auth.idp.example', first: T(4), last: T(5), count: 2 },
    { host: 'pixel.test', first: T(6), last: T(8), count: 3 },
    { host: 'outside.example', first: T(7), last: T(7), count: 1 },
  ]);
  await b.page(4, 'https://bank.example/accounts', [{ host: 'pixel.test', first: T(9), last: T(9), count: 1 }]);
  await fire();
  const after = Object.fromEntries(kept().tabs[4].seen.map((e) => [`${e.host} ${e.status}`, e]));
  assert.deepEqual([after['bank.example allowed'].reads, after['bank.example allowed'].unknown], [2, 0]);
  assert.equal(after['auth.idp.example allowed'].unknown, 2);
  assert.deepEqual([after['pixel.test outside'].unknown, after['pixel.test outside'].first, after['pixel.test outside'].last], [4, '2026-11-26T10:00:06.000Z', '2026-11-26T10:00:09.000Z']);
  assert.equal(after['outside.example outside'].unknown, 1);
  assert.equal(Object.values(after).some((e) => e.status === 'blocked'), false, 'outside a run nothing is blocked');
  // Nothing of a path or a query is kept.
  assert.doesNotMatch(JSON.stringify(kept()), /SECRET|\/accounts|list|a\.js/);
  // The page's timing that says nothing new writes nothing.
  await b.page(4, 'https://bank.example/accounts', [{ host: 'bank.example', first: T(1), last: T(1), count: 1 }]);
  assert.equal(timers.length, 0);
  assert.deepEqual(plain(b.record(4)), kept().tabs[4]);
  assert.equal(b.record(5), null);
});

test("browsing: blocked only where the guard holds the request, as its own scope says; there, allowed is the running adapter's list", async () => {
  const { b, state, fire, kept } = tracker();
  // 4: the person's tab, open when the run began (left out); 5: the run's own; 6: one the person opened on the site meanwhile.
  for (const tab of [4, 5, 6]) await b.navigated(tab, 'https://bank.example/');
  // No run: an error is no block (another extension, the network).
  await b.failed(req({ error: 'net::ERR_BLOCKED_BY_CLIENT', url: 'https://tracker.example/c' }));
  // The run of the other adapter: its guard allows its own hosts only, and holds tab 5 and what bank.example's pages start, but not in tab 4.
  state.guard = {
    hosts: ['bank.example', 'auth.idp.example'],
    covers: (d) => d.tabId === 5 || (d.tabId !== 4 && activity.hostOfUrl(d.initiator || d.documentUrl || '') === 'bank.example'),
  };
  // The person's tab: another blocker's refusal, or Firefox's abort of the page's own, is no block of the guard's.
  await b.failed(req({ tabId: 4, error: 'net::ERR_BLOCKED_BY_CLIENT', url: 'https://tracker.example/c', initiator: 'https://bank.example' }));
  await b.failed(req({ tabId: 4, error: 'NS_ERROR_ABORT', url: 'https://tracker.example/c', documentUrl: 'https://bank.example/' }));
  await b.page(4, 'https://bank.example/', [{ host: 'pixel.test', first: T(4), last: T(4), count: 1 }]);
  // The run's tab: not the guard's errors, a page of no host, a tab with no record: nothing.
  await b.failed(req({ tabId: 5, error: 'net::ERR_FAILED', url: 'https://tracker.example/c' }));
  await b.failed(req({ tabId: 5, error: 'net::ERR_BLOCKED_BY_CLIENT', url: 'data:,x' }));
  await b.failed(req({ tabId: 8, error: 'net::ERR_BLOCKED_BY_CLIENT' }));
  await b.failed(req({ tabId: 5, error: 'NS_ERROR_ABORT', url: 'https://tracker.example/c', method: 'POST', timeStamp: T(3) }));
  // A host only the site's other adapter lists: the guard blocks it, so it is blocked, never allowed.
  await b.failed(req({ tabId: 5, error: 'net::ERR_BLOCKED_BY_CLIENT', url: 'https://x.cdn.example/a.js', timeStamp: T(3) }));
  await b.reached(req({ tabId: 5, url: 'https://x.cdn.example/a.js', timeStamp: T(3) }));
  await b.reached(req({ tabId: 5, url: 'https://bank.example/a', timeStamp: T(3) }));
  await b.page(5, 'https://bank.example/', [
    { host: 'tracker.example', first: T(3), last: T(3), count: 1 },
    { host: 'x.cdn.example', first: T(3), last: T(3), count: 1 },
    { host: 'auth.idp.example', first: T(3), last: T(3), count: 1 },
    { host: 'pixel.test', first: T(4), last: T(4), count: 2 },
  ]);
  // The tab the person opened on the site: the guard holds it too.
  await b.failed(req({ tabId: 6, error: 'net::ERR_BLOCKED_BY_CLIENT', url: 'https://outside.example/p', initiator: 'https://bank.example', timeStamp: T(5) }));
  await b.page(6, 'https://bank.example/', [
    { host: 'outside.example', first: T(5), last: T(5), count: 1 },
    { host: 'pixel.test', first: T(5), last: T(5), count: 1 },
  ]);
  await fire();
  const of = (tab) => kept().tabs[tab].seen.map((e) => [e.host, e.status, e.reads, e.writes, e.unknown]);
  assert.deepEqual(of(4), [['pixel.test', 'outside', 0, 0, 1]], "nothing blocked on the person's tab");
  assert.deepEqual(of(5), [
    ['tracker.example', 'blocked', 0, 1, 0],
    ['x.cdn.example', 'blocked', 1, 0, 0],
    ['bank.example', 'allowed', 1, 0, 0],
    ['auth.idp.example', 'allowed', 0, 0, 1],
    ['pixel.test', 'blocked', 0, 0, 2],
  ], "each counted once, by webRequest where it sees them, else by the page's timing");
  assert.deepEqual(of(6), [['outside.example', 'blocked', 1, 0, 0], ['pixel.test', 'blocked', 0, 0, 1]]);
});

test('browsing: each host of a page counted from one source, chosen once: webRequest where it sees them, else the page\'s timing', async () => {
  const { b, state, fire, kept } = tracker();
  await b.navigated(4, 'https://bank.example/');
  // The page's timing comes first: a host webRequest sees isn't counted from it, then webRequest counts it, once.
  await b.page(4, 'https://bank.example/', [{ host: 'api.bank.example', first: T(1), last: T(1), count: 1 }]);
  await b.reached(req({ url: 'https://api.bank.example/x', initiator: 'https://bank.example', timeStamp: T(1) }));
  // A listed host webRequest doesn't see: from the timing only, even were webRequest to tell of it.
  await b.page(4, 'https://bank.example/', [{ host: 'auth.idp.example', first: T(2), last: T(2), count: 1 }]);
  await b.reached(req({ url: 'https://auth.idp.example/x', timeStamp: T(2) }));
  // Once chosen, kept: the extension now may reach the host, and still the timing counts it.
  state.reach.add('auth.idp.example');
  await b.page(4, 'https://bank.example/', [{ host: 'auth.idp.example', first: T(3), last: T(3), count: 1 }]);
  await b.reached(req({ url: 'https://auth.idp.example/y', timeStamp: T(3) }));
  // From another page (a frame the extension may not reach): chosen for that page.
  await b.reached(req({ url: 'https://api.bank.example/z', initiator: 'https://frame.test', timeStamp: T(4) }));
  await fire();
  const seen = Object.fromEntries(kept().tabs[4].seen.map((e) => [e.host, [e.reads, e.unknown]]));
  assert.deepEqual(seen, { 'api.bank.example': [1, 0], 'auth.idp.example': [0, 2] });
  assert.deepEqual(kept().tabs[4].sources, { 'bank.example api.bank.example': true, 'bank.example auth.idp.example': false, 'frame.test api.bank.example': false });
  assert.deepEqual(state.asked, ['bank.example api.bank.example', 'bank.example auth.idp.example', 'frame.test api.bank.example'], 'asked once each');
  // So many pairs at most kept; past them, asked each time. A failed ask is no webRequest.
  const record = b.record(4);
  for (let i = Object.keys(record.sources).length; i < activity.SOURCES; i += 1) record.sources[`p${i}.test h.test`] = false;
  await b.reached(req({ url: 'https://api.bank.example/w', initiator: 'https://www.bank.example', timeStamp: T(5) }));
  await b.reached(req({ url: 'https://api.bank.example/w', initiator: 'https://www.bank.example', timeStamp: T(5) }));
  assert.equal(state.asked.filter((k) => k === 'www.bank.example api.bank.example').length, 2);
  assert.equal(Object.keys(record.sources).length, activity.SOURCES);
  const broken = tracker({ sees: async () => { throw new Error('aborted'); } });
  await broken.b.navigated(4, 'https://bank.example/');
  await broken.b.reached(req({ timeStamp: T(1) }));
  await broken.b.page(4, 'https://bank.example/', [{ host: 'bank.example', first: T(1), last: T(1), count: 1 }]);
  assert.deepEqual(broken.b.record(4).seen.map((e) => [e.host, e.reads, e.unknown]), [['bank.example', 0, 1]]);
});

test("browsing: the watcher found the page's timing full: the tab says domains may be missing", async () => {
  const { b, fire, kept, timers } = tracker();
  await b.page(4, 'https://bank.example/', [], true);
  await fire();
  assert.equal(kept().tabs[4].full, true);
  assert.equal(activity.tabView(kept().tabs[4]).full, true);
  // Said again: nothing new.
  await b.page(4, 'https://bank.example/', [], true);
  await b.page(4, 'https://bank.example/', [], false);
  assert.equal(timers.length, 0);
  assert.equal(b.record(4).full, true);
});

test("browsing: a tab's record follows its page: kept on the site, begun anew on another, cleared off it, on a paused site and when it closes", async () => {
  const { b, state, injected, fire, kept, env } = tracker();
  await b.loaded(4, 'https://bank.example/');
  assert.deepEqual(injected, [4], 'the watcher goes into a supported page once it loaded');
  await b.reached(req({ timeStamp: T(1) }));
  await b.navigated(4, 'https://api.bank.example/next');
  await fire();
  assert.equal(kept().tabs[4].seen.length, 1, 'the same site keeps it');
  assert.equal(kept().tabs[4].page, 'api.bank.example');
  // Another site: begun anew.
  const other = { label: 'Other', domains: ['other.example'] };
  env.site = async (host) => (host === 'other.example' ? { site: other, manifests: [{ ...OTHER, hosts: ['other.example'] }] } : null);
  await b.navigated(4, 'https://other.example/');
  await fire();
  assert.deepEqual([kept().tabs[4].site.label, kept().tabs[4].seen.length], ['Other', 0]);
  // Off any supported site, or on a page of no host: cleared, no watcher.
  await b.loaded(4, 'https://elsewhere.example/');
  await b.navigated(6, 'about:blank');
  await fire();
  assert.equal(kept().tabs[4], undefined);
  assert.deepEqual(injected, [4]);
  // A paused site: nothing, not even its site read.
  env.site = async () => { throw new Error('not read'); };
  state.paused.add('other.example');
  await b.loaded(4, 'https://other.example/');
  assert.equal(b.record(4), null);
  // A failed injection (the tab closed meanwhile) is no failure.
  state.paused.clear();
  env.site = async () => ({ site: other, manifests: [OTHER] });
  env.inject = async () => { throw new Error('No tab with id: 4'); };
  await b.loaded(4, 'https://other.example/');
  assert.notEqual(b.record(4), null);
  // The page's timing of another site's document (an old page's, late): not counted.
  await b.page(4, 'https://bank.example/', [{ host: 'pixel.test', first: T(1), last: T(1), count: 1 }]);
  assert.deepEqual(b.record(4).seen, []);
  // Paused, after: the tab keeps nothing.
  state.paused.add('*');
  await b.prune();
  assert.equal(b.record(4), null);
  state.paused.clear();
  // Closed.
  await b.loaded(4, 'https://other.example/');
  await b.closed(4);
  await b.closed(4);
  await fire();
  assert.deepEqual(kept().tabs, {});
  // The watcher's report from a tab with no record yet begins it; one off any site is nothing.
  await b.page(7, 'https://other.example/', [{ host: 'pixel.test', first: T(1), last: T(1), count: 1 }]);
  env.site = async () => null;
  await b.page(8, 'https://nowhere.example/', [{ host: 'pixel.test', first: T(1), last: T(1), count: 1 }]);
  assert.equal(b.record(7).seen[0].status, 'outside');
  assert.equal(b.record(8), null);
});

test('browsing: kept tabs read back when the background starts, closed ones dropped, open ones watched; a failed step is none of the next', async () => {
  const session = {
    [activity.BROWSING]: { tabs: { 4: activity.tabRecord(SITE, 'bank.example', [BANK], T(0)), 9: activity.tabRecord(SITE, 'bank.example', [BANK], T(0)) } },
  };
  const injected = [];
  const env = {
    session: { get: async (key) => ({ [key]: session[key] }), set: async (values) => Object.assign(session, structuredClone(values)) },
    ready: Promise.resolve(),
    site: async (host) => (host === 'bank.example' ? { site: SITE, manifests: [BANK] } : null),
    paused: () => null,
    guarded: () => null,
    blockedErrors: [],
    sees: async () => true,
    inject: async (tabId) => injected.push(tabId),
    now: () => T(0),
    setTimeout: (fn) => setTimeout(fn, 1),
  };
  const b = activity.createBrowsing(env);
  await b.start([{ id: 4, url: 'https://bank.example/' }, { id: 5 }, { id: 6, url: 'https://elsewhere.example/' }]);
  assert.notEqual(b.record(4), null, 'kept across a background started again');
  assert.equal(b.record(9), null, 'a tab that closed meanwhile');
  assert.deepEqual(injected, [4]);
  await b.flush();
  assert.deepEqual(Object.keys(session[activity.BROWSING].tabs), ['4']);
  // A step that throws doesn't stop the next.
  env.site = async () => { throw new Error('aborted'); };
  await b.navigated(5, 'https://bank.example/');
  env.site = async () => ({ site: SITE, manifests: [BANK] });
  await b.navigated(5, 'https://bank.example/');
  assert.notEqual(b.record(5), null);
  // A session that can't be read or written: nothing kept, nothing thrown.
  const broken = activity.createBrowsing({ ...env, session: { get: async () => { throw new Error('aborted'); }, set: async () => { throw new Error('aborted'); } } });
  await broken.ready;
  await broken.navigated(4, 'https://bank.example/');
  await broken.flush();
  assert.notEqual(broken.record(4), null);
  const empty = activity.createBrowsing({ ...env, session: { get: async () => ({}), set: async () => {} } });
  await empty.ready;
  assert.equal(empty.record(4), null);
});

/** The page's side of the watcher: its timing entries, an observer, the background it tells. */
function pageWorld({ fail = 0, buffered = 0 } = {}) {
  const sent = [];
  const timers = [];
  let observer = null;
  const root = {
    performance: {
      timeOrigin: T(0),
      getEntriesByType: (type) => (type === 'navigation'
        ? [{ name: 'https://bank.example/accounts?SECRET', startTime: 0 }]
        : Array.from({ length: buffered }, (_, i) => ({ name: `https://h${i}.test/`, startTime: 1 }))),
    },
    PerformanceObserver: class {
      constructor(fn) { observer = { fn, self: this }; }
      observe(options) { observer.options = options; }
    },
    setTimeout: (fn, ms) => { timers.push([fn, ms]); return timers.length; },
    chrome: {
      runtime: {
        sendMessage: async (m) => {
          if (fail > 0) {
            fail -= 1;
            throw new Error('Could not establish connection');
          }
          sent.push(m);
        },
      },
    },
  };
  const list = (entries) => ({ getEntries: () => entries });
  return { root, sent, timers, observe: (entries) => observer.fn(list(entries)), options: () => observer.options };
}

test("the watcher tells the background the page's hosts: its navigation, then each resource once, together every so often; never a path", async () => {
  const w = pageWorld();
  const watcher = watch.install(w.root);
  assert.deepEqual(w.options(), { type: 'resource', buffered: true });
  assert.equal(w.timers.length, 1);
  assert.equal(w.timers[0][1], watch.SEND_MS);
  w.observe([
    { name: 'https://cdn.bank.example/a.js?v=SECRET', startTime: 1000 },
    { name: 'https://cdn.bank.example/b.js', startTime: 3000 },
    { name: 'https://pixel.test/p.gif', startTime: 2000 },
    { name: 'data:image/png;base64,AAAA', startTime: 10 },
    { name: 'not a url', startTime: 10 },
  ]);
  assert.equal(w.timers.length, 1, 'one send for all of it');
  await w.timers[0][0]();
  assert.deepEqual(plain(w.sent), [{
    ilcontoWatch: 'hosts',
    full: false,
    entries: [
      { host: 'bank.example', first: T(0), last: T(0), count: 1 },
      { host: 'cdn.bank.example', first: T(1), last: T(3), count: 2 },
      { host: 'pixel.test', first: T(2), last: T(2), count: 1 },
    ],
  }]);
  assert.equal(watcher.waiting.size, 0);
  // Nothing new: no send.
  w.observe([]);
  assert.equal(w.timers.length, 1);
  // So many hosts a page lists, no more; one it lists still counts.
  w.observe(Array.from({ length: watch.HOSTS + 3 }, (_, i) => ({ name: `https://h${i}.test/`, startTime: 1 })));
  w.observe([{ name: 'https://pixel.test/again', startTime: 4000 }]);
  assert.equal(watcher.waiting.size, watch.HOSTS - 3 + 1);
  assert.equal(watcher.waiting.get('pixel.test').count, 1);
});

test("the watcher keeps what the background didn't take, for the next send; it is put in a page once", async () => {
  const w = pageWorld({ fail: 1 });
  const watcher = watch.install(w.root);
  await w.timers[0][0]();
  assert.equal(watcher.waiting.get('bank.example').count, 1, 'kept');
  w.observe([{ name: 'https://bank.example/again', startTime: 2000 }]);
  await w.timers[1][0]();
  assert.deepEqual(plain(w.sent[0].entries), [{ host: 'bank.example', first: T(0), last: T(2), count: 2 }]);
  // In the page, once: injected again, it is the same watcher.
  const again = pageWorld();
  const ctx = inBrowser(['runner/watch.js'], again.root);
  const first = ctx.__ilcontoWatch;
  inBrowser(['runner/watch.js'], ctx);
  assert.equal(ctx.__ilcontoWatch, first);
  const firefox = pageWorld();
  firefox.root.browser = firefox.root.chrome;
  delete firefox.root.chrome;
  watch.install(firefox.root);
  await firefox.timers[0][0]();
  assert.equal(firefox.sent.length, 1, "Firefox's browser namespace");
});

test("the watcher says when the page's timing was full as it went in: what loaded earlier may be missing", async () => {
  for (const [buffered, full] of [[watch.BUFFER - 1, false], [watch.BUFFER, true]]) {
    const w = pageWorld({ buffered });
    watch.install(w.root);
    await w.timers[0][0]();
    assert.equal(w.sent[0].full, full, `${buffered} entries`);
  }
});

/** The background's answers for the tab UI, and the storage it follows. */
function tabApi(answers = {}) {
  const sent = [];
  const tabsUpdated = event();
  const activated = event();
  return {
    sent,
    runtime: {
      getURL: (f) => `chrome-extension://ext/${f}`,
      sendMessage: async (m) => {
        sent.push(m);
        const answer = answers[m.tabId];
        if (answer instanceof Error) throw answer;
        return answer === undefined ? { ok: true, value: { host: null, site: null, paused: false, record: null } } : answer;
      },
    },
    storage: { onChanged: event(), local: { get: async () => ({}) } },
    tabs: { query: async () => [{ id: 4, windowId: 3 }], onUpdated: tabsUpdated, onActivated: activated, create: async () => {} },
  };
}

function recordOf() {
  const r = activity.tabRecord(SITE, 'bank.example', [BANK], T(0));
  activity.tally(r, 'bank.example', 'allowed', 'reads', { first: T(1), last: T(1) });
  activity.tally(r, 'bank.example', 'allowed', 'writes', { first: T(2), last: T(2) });
  activity.tally(r, 'auth.idp.example', 'allowed', 'unknown', { first: T(3), last: T(4), n: 2 });
  activity.tally(r, 'pixel.test', 'outside', 'unknown', { first: T(5), last: T(5) });
  activity.tally(r, 'tracker.example', 'blocked', 'writes', { first: T(6), last: T(6) });
  return r;
}

test("the tab's section: a heading, the summary as a status, Allowed, Not listed for this site and Blocked with their counts, each row's lookup", () => {
  const v = activity.tabView(recordOf());
  const { doc } = fakeDom();
  const node = ui.tabSection(doc, v, 'be-browsing');
  const [h3, summary, fold] = node.children;
  // Its groups folded under the summary (the usability review of 2026-12-11).
  assert.deepEqual([fold.tagName, fold.id, text(fold.children[0])], ['DETAILS', 'be-browsing-more', 'Its sites']);
  const [boxes, explain] = fold.children[1].children;
  assert.equal(text(h3), "Sites this tab reached");
  assert.equal(node.getAttribute('aria-labelledby'), 'be-browsing-title');
  assert.equal(summary.getAttribute('role'), 'status');
  assert.match(text(summary), /^Example Bank, since \d\d:\d\d:00: 2 allowed, 1 outside the list, 1 blocked\.$/);
  // Each group a box of its own, its tone (and icon) by what it is.
  assert.deepEqual(boxes.children.map((b) => b.className), ['be-group be-tone-ok', 'be-group be-tone-idle', 'be-group be-tone-bad']);
  assert.deepEqual(boxes.children.map((b) => text(b.children[0])), ['Allowed (2)', 'Not listed for this site (1)', 'Blocked (1)']);
  // The explanations behind "What's this?", not under each group.
  assert.equal(explain.tagName, 'DETAILS');
  assert.equal(explain.id, 'be-browsing-explain');
  assert.deepEqual(explain.children[1].children.filter((c) => c.tagName === 'DD').map(text), [
    "Sites this site's site scripts list (during a run, the running one's), reached on this tab.",
    'Sites no site script of this site lists. Not blocked: outside a run, the list only explains.',
    'Sites the extension blocked on this tab during a run.',
  ]);
  const lists = boxes.children.map((b) => b.children[1]);
  const rowTexts = (list) => list.children.map((li) => li.children.map(text));
  assert.deepEqual(rowTexts(lists[0]).map((r) => r.slice(0, 1)), [['bank.example'], ['auth.idp.example']]);
  assert.deepEqual(rowTexts(lists[0])[0][1], '1 write', 'a write is a badge');
  assert.match(rowTexts(lists[0])[0][3], /^2 requests, \d\d:\d\d:01 to \d\d:\d\d:02$/);
  assert.match(rowTexts(lists[0])[1][2], /^2 requests \(method not seen\), /);
  assert.match(rowTexts(lists[1])[0][2], /^1 request, not blocked, at \d\d:\d\d:05$/);
  assert.equal(rowTexts(lists[1])[0][1], globalThis.IlContoI18n.say('en', activity.UNLISTED));
  assert.deepEqual(rowTexts(lists[2])[0][1], '1 write blocked');
  assert.match(rowTexts(lists[2])[0][3], /^1 request, at /);
  // With nothing in any group: the summary alone, no fold; a group with none left out.
  const bare = ui.tabSection(doc, activity.tabView(activity.tabRecord(SITE, 'bank.example', [BANK], T(0))), 'x');
  assert.equal(bare.children.length, 2);
  const some = ui.tabSection(doc, { ...v, outside: [], blocked: [] }, 'y');
  assert.deepEqual(some.children[2].children[1].children[0].children.map((b) => text(b.children[0])), ['Allowed (2)']);
  assert.deepEqual(ui.TAB_GROUPS.map((g) => globalThis.IlContoI18n.say('en', g[1])), ['Allowed', 'Not listed for this site', 'Blocked']);
  assert.equal(node.children.some((c) => c.id === 'be-browsing-full'), false, 'no note while nothing may be missing');
  // The page's timing was full when the watcher went in: the tab says domains may be missing, after its summary.
  const full = ui.tabSection(doc, { ...v, full: true }, 'be-browsing');
  assert.deepEqual([full.children[2].id, text(full.children[2])], ['be-browsing-full', globalThis.IlContoI18n.say('en', ui.TAB_FULL)]);
  assert.match(globalThis.IlContoI18n.say('en', ui.TAB_FULL), /may be missing/);
});

test('what a tab with no domains says: off a supported site, paused there, nothing yet, no answer', () => {
  assert.match(ui.tabEmpty({ site: null, paused: false }), /^This tab isn't on a site an installed site script supports, so nothing is recorded here\. "Site scripts and their details" lists/);
  assert.equal(ui.tabEmpty({ site: 'Example Bank', paused: true }), "Paused on Example Bank: nothing is recorded here while the extension is paused. Resume to see the sites this tab reaches.");
  assert.equal(ui.tabEmpty({ site: 'Example Bank', paused: false }), 'Nothing recorded on Example Bank yet: the sites it reaches show here as the page loads.');
  assert.equal(ui.tabEmpty(null), "The extension didn't say what this tab reached. Open this again to see it.");
});

test("the tab's domains in the popup and the side panel: asked of the background, then live from the session's storage, drawn only when changed", async () => {
  const record = recordOf();
  const api = tabApi({ 4: { ok: true, value: { host: 'bank.example', site: 'Example Bank', paused: false, record } }, 5: new Error('gone'), 6: { ok: false, error: { code: 'failed' } } });
  const { doc, byId } = fakeDom(['be-browsing-host']);
  const host = byId('be-browsing-host');
  host.hidden = true;
  const tab = ui.createTabUi(doc, host, api, { activity });
  assert.equal((await tab.show(4)).site, 'Example Bank');
  assert.equal(tab.tabId, 4);
  assert.equal(host.hidden, false);
  assert.deepEqual(api.sent, [{ action: 'browsing-state', tabId: 4 }]);
  assert.equal(text(byId('be-browsing-allowed-title')), 'Allowed (2)');
  // Live: the background wrote the tab again.
  const more = structuredClone(record);
  activity.tally(more, 'late.test', 'outside', 'unknown', { first: T(9) });
  const drawn = host.children[0];
  api.storage.onChanged.fire({ [activity.BROWSING]: { newValue: { tabs: { 4: record } } } }, 'session');
  assert.equal(host.children[0], drawn, 'nothing changed: not drawn again');
  api.storage.onChanged.fire({ [activity.BROWSING]: { newValue: { tabs: { 4: more, 9: record } } } }, 'session');
  assert.equal(text(byId('be-browsing-outside-title')), 'Not listed for this site (2)');
  // Not its changes.
  api.storage.onChanged.fire({ [activity.BROWSING]: { newValue: {} } }, 'local');
  api.storage.onChanged.fire({ other: { newValue: 1 } }, 'session');
  assert.equal(tab.shown.outside.length, 2);
  // The tab left the site: its record went.
  api.storage.onChanged.fire({ [activity.BROWSING]: { newValue: { tabs: {} } } }, 'session');
  assert.equal(tab.shown, null);
  assert.equal(text(byId('be-browsing-empty')), 'Nothing recorded on Example Bank yet: the sites it reaches show here as the page loads.');
  api.storage.onChanged.fire({ [activity.BROWSING]: {} }, 'session');
  assert.equal(tab.shown, null);
  // No answer, or a failed one.
  assert.equal(await tab.show(5), null);
  assert.match(text(byId('be-browsing-empty')), /^The extension didn't say/);
  assert.equal(await tab.show(6), null);
  // A newer ask came first: the older one shows nothing.
  const slow = tab.show(4);
  await tab.show(7);
  assert.equal(await slow, null);
  assert.match(text(host), /^This tab isn't on a site/);
  // "Who owns it?" on each row, unless asked not to.
  await tab.show(4);
  assert.equal(tab.lookups.state('bank.example').phase, 'idle');
  const quiet = fakeDom().doc.createElement('div');
  const none = ui.createTabUi(doc, quiet, api, { activity, lookups: false, announce: false });
  await none.show(4);
  assert.equal(none.lookups, null);
  // Not announced (the side panel's screen has its own status): its summary no status.
  const summary = quiet.children[0].children.find((n) => n.getAttribute('id') === 'be-browsing-summary');
  assert.equal(summary.getAttribute('role'), null);
  assert.equal(host.children[0].children.find((n) => n.getAttribute('id') === 'be-browsing-summary').getAttribute('role'), 'status');
  // Before any tab, a change shows nothing.
  const fresh = ui.createTabUi(doc, fakeDom().doc.createElement('div'), tabApi(), { activity });
  assert.equal(fresh.tabId, null);
});

test("in a page: the active tab's domains in #be-browsing-host; the side panel follows the window's active tab, never its own", async () => {
  // The popup: its active tab, once.
  const api = tabApi();
  const { doc, byId } = fakeDom(['be-browsing-host']);
  const ctx = inBrowser(['vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js'], { document: doc, chrome: api });
  const popup = ctx.IlContoActivityUi.mountTab(ctx);
  await popup.ready;
  assert.deepEqual(plain(api.sent), [{ action: 'browsing-state', tabId: 4 }]);
  assert.equal(api.tabs.onActivated.listeners.length, 0);
  assert.match(text(byId('be-browsing-host')), /^This tab isn't on a site/);
  // The side panel, in a tab of its own (4): another tab of its window followed, its pages too.
  const panelApi = tabApi();
  panelApi.tabs.getCurrent = async () => ({ id: 4 });
  panelApi.windows = { getCurrent: async () => ({ id: 3 }) };
  const panelCtx = inBrowser(['vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js'], { document: fakeDom(['be-browsing-host']).doc, browser: panelApi });
  const panel = panelCtx.IlContoActivityUi.mountTab(panelCtx, { follow: true });
  assert.equal(await panel.ready, null, 'its own tab is never shown');
  assert.equal(panelApi.sent.length, 0);
  panelApi.tabs.onActivated.fire({ tabId: 4, windowId: 3 });
  panelApi.tabs.onActivated.fire({ tabId: 8, windowId: 2 });
  panelApi.tabs.onActivated.fire({ tabId: 8, windowId: 3 });
  await tick();
  assert.deepEqual(plain(panelApi.sent), [{ action: 'browsing-state', tabId: 8 }]);
  panelApi.tabs.onUpdated.fire(9, { url: 'https://bank.example/' });
  panelApi.tabs.onUpdated.fire(8, { title: 'x' });
  panelApi.tabs.onUpdated.fire(8, { url: 'https://bank.example/' });
  panelApi.tabs.onUpdated.fire(8, { status: 'complete' });
  await tick();
  assert.equal(panelApi.sent.length, 3);
  // A sidebar (Firefox's): no tab of its own, any window's tab followed.
  const sidebar = tabApi();
  const sideCtx = inBrowser(['vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js'], { document: fakeDom(['be-browsing-host']).doc, browser: sidebar });
  await sideCtx.IlContoActivityUi.mountTab(sideCtx, { follow: true }).ready;
  sidebar.tabs.onActivated.fire({ tabId: 9, windowId: 1 });
  await tick();
  assert.deepEqual(plain(sidebar.sent).map((m) => m.tabId), [4, 9]);
  // No active tab, or a failure: nothing shown, nothing thrown.
  const empty = tabApi();
  empty.tabs.query = async () => [];
  const emptyCtx = inBrowser(['vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js'], { document: fakeDom(['be-browsing-host']).doc, chrome: empty });
  assert.equal(await emptyCtx.IlContoActivityUi.mountTab(emptyCtx).ready, null);
  empty.tabs.query = async () => { throw new Error('aborted'); };
  assert.equal(await emptyCtx.IlContoActivityUi.mountTab(emptyCtx).ready, null);
});

test('no new permission: the watcher goes in through the permissions the runner had, on the hosts the extension may reach (ADR-1021)', async () => {
  const fs = await import('node:fs');
  const read = (file) => JSON.parse(fs.readFileSync(new URL(`../manifests/${file}`, import.meta.url), 'utf8'));
  const chrome = read('chrome.json');
  const firefox = read('firefox.json');
  assert.deepEqual(chrome.permissions, ['sidePanel', 'activeTab', 'tabs', 'storage', 'webRequest', 'scripting', 'offscreen', 'declarativeNetRequest', 'privacy', 'alarms', 'userScripts']);
  assert.deepEqual(firefox.permissions.filter((p) => !p.includes('://')), ['activeTab', 'tabs', 'storage', 'webRequest', 'webRequestBlocking', 'declarativeNetRequest', 'privacy', 'alarms']);
  assert.deepEqual(firefox.permissions.filter((p) => p.includes('://')), chrome.host_permissions, 'the same hosts in both');
  for (const m of [chrome, firefox]) {
    assert.equal(m.content_scripts, undefined, 'no content script of its own: the background puts the watcher in');
    assert.equal(JSON.stringify(m.web_accessible_resources).includes('watch.js'), false, 'no page can load it');
  }
});
