// The network guard and header capture (runner/guard.js, runner/capture.js).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { getDomain } from 'tldts';

import { event, load, ROOT } from './helpers/runner.mjs';

const guard = load('runner/guard.js');
const privacy = load('runner/privacy.js');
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
  assert.ok(matches(guard.hostFilter('bank.example'), 'http://bank.example:8080/x'));
  assert.ok(!matches(guard.hostFilter('bank.example'), 'https://evil.example/bank.example/'));
  const write = guard.writeFilter('https://bank.example/graphql');
  assert.ok(matches(write, 'https://bank.example/graphql'));
  assert.ok(matches(write, 'https://bank.example/graphql?op=Accounts'));
  assert.ok(!matches(write, 'https://bank.example/graphql/x'));
  assert.ok(!matches(write, 'https://bank.example/graphqlx'));
  // As DNR url filters: the URL alone and with a query; a path with a
  // filter's own characters keeps the regex.
  assert.deepEqual(guard.writeConditions('https://bank.example/graphql').map((c) => c.urlFilter), ['|https://bank.example/graphql|', '|https://bank.example/graphql?']);
  assert.deepEqual(guard.writeConditions('https://bank.example/a*b'), [{ regexFilter: guard.writeFilter('https://bank.example/a*b'), isUrlFilterCaseSensitive: true }]);
  assert.deepEqual(guard.domains(MANIFEST), ['bank.example', 'cdn.example']);
  assert.equal(guard.under('a.bank.example', 'bank.example'), true);
  assert.equal(guard.under('evilbank.example', 'bank.example'), false);
});

test("a write's placeholder (ADR-1009) is one segment of unreserved characters, never . or ..; hosts may carry a purpose", () => {
  const url = 'https://bank.example/api/clients/{client}/positions';
  assert.equal(guard.placeholders(url), true);
  assert.equal(guard.placeholders('https://bank.example/api/clients/x/positions'), false);
  const [condition, ...rest] = guard.writeConditions(url);
  assert.deepEqual(rest, []);
  assert.equal(condition.isUrlFilterCaseSensitive, true);
  const write = condition.regexFilter;
  assert.equal(write, guard.writeFilter(url));
  for (const ok of ['8180', 'a.b', '.x', '..x', '...', 'A-Z_~9', 'x'.repeat(128)]) {
    assert.ok(matches(write, `https://bank.example/api/clients/${ok}/positions`), ok);
    assert.ok(matches(write, `https://bank.example/api/clients/${ok}/positions?x=1`), ok);
  }
  // Longer than 128 passes DNR (Chrome can't count it within its 2 KB), the runtime holds it.
  assert.ok(matches(write, `https://bank.example/api/clients/${'x'.repeat(129)}/positions`));
  assert.ok(write.length < 300);
  for (const bad of ['', '.', '..', 'a/b', 'a%2Fb', 'a b', 'a+b']) {
    assert.ok(!matches(write, `https://bank.example/api/clients/${bad}/positions`), bad);
  }
  assert.ok(!matches(write, 'https://bank.example/api/clients/8180/positions/all'));
  assert.ok(!matches(write, 'https://bank.example/api/clients/8180/x/positions'));
  // Each placeholder of two its own segment; the rest as written.
  const two = guard.writeFilter('https://bank.example/a/{one}/b/{two}');
  assert.ok(matches(two, 'https://bank.example/a/1/b/2'));
  assert.ok(!matches(two, 'https://bank.example/a/1/c/2'));
  // The runtime agrees on the segment's rule.
  const rules = runtime.writeRules({ writes: [{ method: 'POST', url }] });
  assert.equal(runtime.findWrite(rules, new URL(`https://bank.example/api/clients/${'x'.repeat(129)}/positions`)), undefined);
  for (const segment of ['8180', '.', '..']) {
    const found = runtime.findWrite(rules, new URL(`https://bank.example/api/clients/${segment}/positions`)) !== undefined;
    assert.equal(found, matches(write, `https://bank.example/api/clients/${segment}/positions`), segment);
  }
  // Hosts with their purposes are the same patterns.
  const purposed = { hosts: [{ host: 'bank.example', purpose: 'Your accounts' }, '*.cdn.example'], writes: [] };
  assert.deepEqual(guard.hostNames(purposed), ['bank.example', '*.cdn.example']);
  assert.deepEqual(guard.domains(purposed), ['bank.example', 'cdn.example']);
  const ids = { id: 0 };
  const list = guard.scopeRules(purposed, { tabIds: [1] }, () => (ids.id += 1), ['main_frame']);
  assert.ok(list.some((r) => r.condition.regexFilter === guard.readFilter('bank.example')));
});

test('a method override or a mutation in the URL is matched however it is written', () => {
  const override = (url) => new RegExp(guard.OVERRIDE_PARAMETER, 'i').test(url);
  const write = (url) => new RegExp(guard.QUERY_WRITE, 'i').test(url);
  for (const url of ['https://b/x?_method=DELETE', 'https://b/x?a=1&_METHOD=put', 'https://b/x?%5Fmethod=DELETE', 'https://b/x?_%6D%65thod=x', 'https://b/x?_method', 'https://b/x?_method&a', 'https://b/x?_method#f']) assert.ok(override(url), url);
  for (const url of ['https://b/x?my_method=1', 'https://b/x?_methods=1', 'https://b/x']) assert.ok(!override(url), url);
  for (const url of ['https://b/g?query=mutation%20%7B', 'https://b/g?a=1&query=subscription{', 'https://b/g?QUERY=Mutation', 'https://b/g?query=%6Dutation', 'https://b/g?%71uery=mutation']) assert.ok(write(url), url);
  for (const url of ['https://b/g?query=%7B%20accounts%20%7D', 'https://b/g?query=query%20A%7Bx%7D', 'https://b/g?q=mutation', 'https://b/g?query=a&op=mutation']) assert.ok(!write(url), url);
});

test("a run's rules: the extension's own requests, then what the institution's pages start outside the person's tabs, then the run's tab", () => {
  const types = ['main_frame', 'script'];
  const first = guard.rules(MANIFEST, [1, 2], 1000, 'ext-id', types);
  assert.deepEqual(first.map((r) => r.id), Array.from({ length: 1 + 4 + 2 * 2 + 2 }, (_, i) => 1000 + i));
  assert.deepEqual(first[0], { id: 1000, priority: 1, action: { type: 'block' }, condition: { tabIds: [-1], initiatorDomains: ['ext-id'], resourceTypes: types } });
  const scope = { initiatorDomains: ['bank.example', 'cdn.example'], excludedTabIds: [1, 2], resourceTypes: types };
  assert.deepEqual(first[1], { id: 1001, priority: 1, action: { type: 'block' }, condition: scope });
  assert.deepEqual(first[2].condition, { ...scope, regexFilter: guard.hostFilter('bank.example'), excludedRequestMethods: ['get', 'head', 'options'] });
  assert.equal(first[2].priority, 2);
  assert.deepEqual([first[3].priority, first[3].action, first[3].condition.requestMethods], [3, { type: 'allow' }, ['get', 'head', 'options']]);
  assert.deepEqual(first.slice(6, 8).map((r) => [r.priority, r.action.type, r.condition.urlFilter, r.condition.requestMethods, r.condition.isUrlFilterCaseSensitive]), [
    [3, 'allow', '|https://bank.example/graphql|', ['post'], true],
    [3, 'allow', '|https://bank.example/graphql?', ['post'], true],
  ]);
  assert.deepEqual(first.slice(8, 10).map((r) => [r.priority, r.action.type, r.condition.isUrlFilterCaseSensitive]), [[4, 'block', false], [4, 'block', false]]);
  assert.deepEqual(first[10].action.requestHeaders.map((h) => [h.header, h.operation]), [['x-http-method', 'remove'], ['x-http-method-override', 'remove'], ['x-method-override', 'remove']]);
  assert.deepEqual(first[10].condition.requestDomains, ['bank.example', 'cdn.example']);
  // No tab open: nothing to exclude.
  assert.equal(guard.rules({ hosts: ['a.example'] }, [], 0, 'e', types)[1].condition.excludedTabIds, undefined);
  // The run's tab: the same rules, numbered after the first ones.
  const tab = guard.tabRules(MANIFEST, 7, 1000, types);
  assert.deepEqual(tab.map((r) => r.id), Array.from({ length: 10 }, (_, i) => 1011 + i));
  assert.ok(tab.every((r) => r.condition.tabIds[0] === 7 && r.condition.initiatorDomains === undefined));
  const many = { hosts: Array.from({ length: guard.RUN_IDS / 4 }, (_, i) => `h${i}.example`) };
  assert.throws(() => guard.rules(many, [], 0, 'e', types), /more hosts and writes than a run's 1000 rules hold/);
});

test("the resource types are the browser's own, every one of them", () => {
  assert.deepEqual(guard.resourceTypes({ declarativeNetRequest: { ResourceType: { MAIN_FRAME: 'main_frame', BEACON: 'beacon' } } }), ['main_frame', 'beacon']);
  assert.deepEqual(guard.resourceTypes({ declarativeNetRequest: {} }), guard.RESOURCE_TYPES);
  assert.ok(guard.RESOURCE_TYPES.includes('main_frame'));
});

/** A host's registrable domain, as the background gives the guard one (the Public Suffix List's, tldts). */
const registrable = (host) => getDomain(host, { allowPrivateDomains: true });

test("the page's own files (ADR-1002 decision 29): GETs over https of scripts, styles, images and fonts under the institutions' registrable domains, nothing else", () => {
  const manifest = {
    institutions: [
      { name: 'Loblaws', domain: 'loblaws.ca' },
      { name: 'Same', domain: 'LOBLAWS.ca' },
      { name: 'A bank', domain: 'www.bank.co.uk' },
      { name: 'A suffix', domain: 'co.uk' },
      { name: 'A private suffix', domain: 'github.io' },
    ],
    hosts: ['www.loblaws.ca', 'api.pcexpress.ca'],
  };
  // Registrable, by the Public Suffix List: never a bare suffix.
  const own = guard.ownDomains(manifest, registrable);
  assert.deepEqual(own, ['loblaws.ca', 'bank.co.uk']);
  assert.deepEqual(guard.ownDomains({ hosts: [] }, registrable), []);
  const file = (over) => guard.ownFile(own, registrable, { method: 'GET', type: 'script', url: 'https://assets.loblaws.ca/app.js', ...over });
  assert.equal(file({}), true);
  // Since decision 31, the page's reads and others there too.
  for (const type of ['stylesheet', 'image', 'imageset', 'font', 'xmlhttprequest', 'other']) assert.equal(file({ type }), true, type);
  assert.equal(file({ url: 'https://loblaws.ca/a.css', type: 'stylesheet' }), true);
  assert.equal(file({ url: 'https://cdn.bank.co.uk/a.png', type: 'image' }), true);
  // Anything else: a frame, a write, plain http, a lookalike, another domain, a suffix's.
  for (const over of [
    { type: 'sub_frame' }, { type: 'main_frame' }, { type: 'websocket' }, { method: 'POST' }, { method: 'HEAD' },
    { url: 'http://assets.loblaws.ca/app.js' }, { url: 'https://loblaws.ca.evil.example/app.js' }, { url: 'https://evilloblaws.ca/app.js' },
    { url: 'https://cdn.cookielaw.org/x.js' }, { url: 'https://other.co.uk/x.js' }, { url: 'not a url' },
  ]) assert.equal(file(over), false, JSON.stringify(over));
  assert.equal(guard.ownFile([], registrable, { method: 'GET', type: 'script', url: 'https://assets.loblaws.ca/app.js' }), false);

  // The DNR rule, in each scope, with the browser's own file types (Chrome has no imageset).
  const chrome = ['main_frame', 'script', 'stylesheet', 'image', 'font', 'xmlhttprequest', 'sub_frame'];
  const files = guard.filesOf(own, chrome);
  assert.deepEqual(files, { domains: ['loblaws.ca', 'bank.co.uk'], types: ['script', 'stylesheet', 'image', 'font', 'xmlhttprequest'] });
  assert.deepEqual(guard.filesOf(own, [...chrome, 'imageset', 'other']).types, ['script', 'stylesheet', 'image', 'imageset', 'font', 'xmlhttprequest', 'other']);
  const first = guard.rules(manifest, [], 1000, 'e', chrome, files);
  const allow = first.filter((r) => r.condition.requestDomains && r.action.type === 'allow');
  assert.deepEqual(allow, [{
    id: 1000 + 1 + 2 * 2 + 1,
    priority: 3,
    action: { type: 'allow' },
    condition: { initiatorDomains: ['www.loblaws.ca', 'api.pcexpress.ca'], urlFilter: '|https://', requestDomains: ['loblaws.ca', 'bank.co.uk'], requestMethods: ['get'], resourceTypes: ['script', 'stylesheet', 'image', 'font', 'xmlhttprequest'] },
  }]);
  // A method override or a mutation in the URL stays blocked above it.
  assert.ok(first.some((r) => r.priority === 4 && r.action.type === 'block' && r.condition.regexFilter === guard.OVERRIDE_PARAMETER));
  const tab = guard.tabRules(manifest, 7, 1000, chrome, files);
  assert.equal(tab[0].id, first.at(-1).id + 1, 'numbered after the first ones');
  assert.equal(tab.filter((r) => r.condition.requestDomains && r.action.type === 'allow' && r.condition.tabIds[0] === 7).length, 1);
  // None without an own domain, or a file type the browser knows.
  for (const none of [guard.filesOf([], chrome), guard.filesOf(own, ['main_frame'])]) {
    assert.equal(guard.rules(manifest, [], 0, 'e', chrome, none).length, 1 + 4 + 2 * 2);
  }
  assert.equal(guard.rules(manifest, [], 0, 'e', chrome).length, 1 + 4 + 2 * 2);
});

test("the guard lets the page's own files through in both browsers, splits the page's timing by them, and lets none through without the Public Suffix List", async () => {
  const manifest = { institutions: [{ name: 'Loblaws', domain: 'loblaws.ca' }], hosts: ['www.loblaws.ca', 'api.pcexpress.ca'] };
  const types = { declarativeNetRequest: { ResourceType: { MAIN_FRAME: 'main_frame', SCRIPT: 'script', IMAGESET: 'imageset' } } };
  for (const firefox of [false, true]) {
    const api = { declarativeNetRequest: { ...dnr(), ...types.declarativeNetRequest }, webRequest: webRequest() };
    const g = await guard.install({ api, runtime, firefox, extension: 'e', first: 0, sleep: async () => {}, registrable }, manifest, []);
    await g.addTab(7);
    const allows = [...api.declarativeNetRequest.session.values()].filter((r) => r.condition.requestDomains && r.action.type === 'allow');
    assert.deepEqual(allows.map((r) => r.condition.resourceTypes), [['script', 'imageset'], ['script', 'imageset']]);
    assert.deepEqual(g.ownDomains, ['loblaws.ca']);
    assert.deepEqual([g.ownHost('assets.loblaws.ca'), g.ownHost('Loblaws.CA'), g.ownHost('loblaws.ca.evil.example'), g.ownHost('cdn.cookielaw.org')], [true, true, false, false]);
    if (firefox) {
      // Firefox's checks let the same files through, and hold the rest.
      const [onRequest] = api.webRequest.onBeforeRequest.listeners;
      assert.deepEqual(onRequest({ method: 'GET', type: 'script', url: 'https://assets.loblaws.ca/app.js', tabId: 7 }), {});
      assert.deepEqual(onRequest({ method: 'GET', type: 'imageset', url: 'https://assets.shop.loblaws.ca/a.png', tabId: 7 }), {});
      assert.deepEqual(onRequest({ method: 'GET', type: 'xmlhttprequest', url: 'https://assets.loblaws.ca/api', tabId: 7 }), {});
      assert.deepEqual(onRequest({ method: 'POST', type: 'xmlhttprequest', url: 'https://assets.loblaws.ca/api', tabId: 7 }), { cancel: true });
      assert.deepEqual(onRequest({ method: 'GET', type: 'sub_frame', url: 'https://assets.loblaws.ca/frame', tabId: 7 }), { cancel: true });
      assert.deepEqual(onRequest({ method: 'GET', type: 'script', url: 'https://loblaws.ca.evil.example/app.js', tabId: 7 }), { cancel: true });
      assert.deepEqual(onRequest({ method: 'GET', type: 'script', url: 'https://cdn.cookielaw.org/x.js', tabId: 7 }), { cancel: true });
    }
    // The page's timing: a host's files under the own domains came, the rest of it was blocked.
    const at = '2026-11-29T10:00:00.000Z';
    assert.deepEqual(g.split([
      { host: 'assets.loblaws.ca', at, last: at, count: 3, files: 2 },
      { host: 'assets.shop.loblaws.ca', at, last: at, count: 1, files: 1 },
      { host: 'cdn.cookielaw.org', at, last: at, count: 2, files: 2 },
      { host: 'loblaws.ca.evil.example', at, last: at, count: 1, files: 1 },
      { host: 'old.loblaws.ca', at, last: at, count: 1 },
      { host: 'odd.loblaws.ca', at, last: at, count: 1, files: 5 },
    ]), {
      blocked: [
        { host: 'assets.loblaws.ca', at, last: at, count: 1 },
        { host: 'cdn.cookielaw.org', at, last: at, count: 2 },
        { host: 'loblaws.ca.evil.example', at, last: at, count: 1 },
        { host: 'old.loblaws.ca', at, last: at, count: 1 },
      ],
      files: [
        { host: 'assets.loblaws.ca', at, last: at, count: 2 },
        { host: 'assets.shop.loblaws.ca', at, last: at, count: 1 },
        { host: 'odd.loblaws.ca', at, last: at, count: 1 },
      ],
    });
    assert.deepEqual(g.split(null), { blocked: [], files: [] });
    await g.remove();
  }
  // Without the Public Suffix List, no file is let through.
  const api = { declarativeNetRequest: { ...dnr(), ...types.declarativeNetRequest }, webRequest: webRequest() };
  const g = await guard.install({ api, runtime, firefox: false, extension: 'e', first: 0, sleep: async () => {} }, manifest, []);
  assert.deepEqual([g.ownDomains, g.ownHost('assets.loblaws.ca')], [[], false]);
  assert.equal([...api.declarativeNetRequest.session.values()].filter((r) => r.condition.requestDomains && r.action.type === 'allow').length, 0);
});

/** Loblaw's third parties (ADR-1002 decision 31), synthetic: a bot check's scripts, a consent banner's, and a reader. */
const PARTIES = {
  institutions: [{ name: 'Loblaws', domain: 'loblaws.ca' }],
  hosts: ['www.loblaws.ca', 'api.pcexpress.ca'],
  third_parties: [
    { domain: 'p11.techlab-cdn.com', purpose: "the site's bot check" },
    { domain: 'cdn.cookielaw.org', purpose: "the site's consent banner", may: ['scripts'] },
    { domain: '*.reader.example', purpose: 'a synthetic reader', may: ['scripts', 'reads'] },
  ],
};

test('third parties (ADR-1002 decision 31): scripts unless they say, their hosts as written, never a public suffix, a wildcard only over a registrable domain', () => {
  assert.deepEqual(guard.thirdParties(PARTIES), [
    { host: 'p11.techlab-cdn.com', purpose: "the site's bot check", may: ['scripts'] },
    { host: 'cdn.cookielaw.org', purpose: "the site's consent banner", may: ['scripts'] },
    { host: '*.reader.example', purpose: 'a synthetic reader', may: ['scripts', 'reads'] },
  ]);
  assert.deepEqual(guard.thirdParties({ hosts: [] }), []);
  // Exactly as written: no subdomain, no parent, no lookalike, case and a final dot aside.
  assert.equal(guard.partyCovers('p11.techlab-cdn.com', 'P11.techlab-cdn.com.'), true);
  for (const host of ['x.p11.techlab-cdn.com', 'techlab-cdn.com', 'p11.techlab-cdn.com.evil.example', 'evilp11.techlab-cdn.com']) assert.equal(guard.partyCovers('p11.techlab-cdn.com', host), false, host);
  assert.equal(guard.partyCovers('*.reader.example', 'a.b.reader.example'), true);
  assert.equal(guard.partyCovers('*.reader.example', 'reader.example'), false);
  assert.equal(guard.partyCovers('*.reader.example', 'evilreader.example'), false);
  // Resource types, of the browser's own.
  const all = ['main_frame', 'script', 'xmlhttprequest'];
  assert.deepEqual(guard.partyTypes({ may: ['scripts'] }, all), ['script']);
  assert.deepEqual(guard.partyTypes({ may: ['scripts', 'reads'] }, all), ['script', 'xmlhttprequest']);
  assert.deepEqual(guard.partyTypes({ may: ['reads', 'unknown'] }, ['main_frame']), []);
  // A font host's style sheets and fonts (decision 31, amended): each its own type.
  assert.deepEqual(guard.partyTypes({ may: ['styles', 'fonts'] }, ['stylesheet', 'font', 'script']), ['stylesheet', 'font']);
  assert.deepEqual(guard.thirdPartyProblems({ hosts: [], third_parties: [{ domain: 'fonts.googleapis.com', purpose: "the site's fonts", may: ['styles'] }, { domain: 'fonts.gstatic.com', purpose: "the site's fonts", may: ['fonts'] }] }, registrable), []);
  const fonts = guard.thirdParties({ third_parties: [{ domain: 'fonts.googleapis.com', purpose: 'f', may: ['styles'] }, { domain: 'fonts.gstatic.com', purpose: 'f', may: ['fonts'] }] });
  const get = (type, url) => guard.partyRequest(fonts, { method: 'GET', type, url });
  assert.equal(get('stylesheet', 'https://fonts.googleapis.com/css2?family=X').host, 'fonts.googleapis.com');
  assert.equal(get('font', 'https://fonts.gstatic.com/s/x.woff2').host, 'fonts.gstatic.com');
  for (const [type, url] of [['script', 'https://fonts.googleapis.com/x.js'], ['font', 'https://fonts.googleapis.com/x.woff2'], ['stylesheet', 'https://fonts.gstatic.com/x.css'], ['xmlhttprequest', 'https://fonts.gstatic.com/x']]) {
    assert.equal(get(type, url), undefined, `${type} ${url}`);
  }
  // A picture host's images (Il Conto's runtime API 0.1.1, Loblaw's dis-prod.assetful.loblaw.ca): images
  // (Firefox's imagesets too, where the browser has them), nothing else of it.
  assert.deepEqual(guard.partyTypes({ may: ['images'] }, ['image', 'imageset', 'script', 'xmlhttprequest']), ['image', 'imageset']);
  assert.deepEqual(guard.partyTypes({ may: ['images'] }, ['image', 'script']), ['image']);
  assert.deepEqual(guard.thirdPartyProblems({ hosts: [], third_parties: [{ domain: 'pictures.example', purpose: "the site's pictures", may: ['images'] }] }, registrable), []);
  const pictures = guard.thirdParties({ third_parties: [{ domain: 'pictures.example', purpose: 'p', may: ['images'] }] });
  for (const type of ['image', 'imageset']) assert.equal(guard.partyRequest(pictures, { method: 'GET', type, url: 'https://pictures.example/p.png' }).host, 'pictures.example', type);
  for (const [method, type] of [['GET', 'script'], ['GET', 'xmlhttprequest'], ['GET', 'stylesheet'], ['GET', 'sub_frame'], ['POST', 'image']]) {
    assert.equal(guard.partyRequest(pictures, { method, type, url: 'https://pictures.example/p.png' }), undefined, `${method} ${type}`);
  }
  assert.deepEqual(guard.partiesOf(PARTIES, ['main_frame']), []);
  assert.deepEqual(guard.partiesOf(PARTIES, all).length, 3);
  // The method-override headers come off a reader's requests too.
  assert.deepEqual(guard.headerDomains(PARTIES), ['www.loblaws.ca', 'api.pcexpress.ca', 'reader.example']);

  assert.deepEqual(guard.thirdPartyProblems(PARTIES, registrable), []);
  assert.deepEqual(guard.thirdPartyProblems({ hosts: [] }, registrable), []);
  const bad = guard.thirdPartyProblems({
    hosts: [],
    known_blocked: [{ host: 'ads.example', note: 'Synthetic' }, { host: '*.tracker.example', note: 'Synthetic' }],
    third_parties: [
      { domain: '*.co.uk', purpose: 'a suffix' },
      { domain: '*.www.techlab-cdn.com', purpose: 'not a registrable domain' },
      { domain: 'github.io', purpose: 'a private suffix' },
      { domain: 'ok.example', purpose: 'what it may', may: [] },
      { domain: 'ok2.example', purpose: 'twice', may: ['scripts', 'scripts'] },
      { domain: 'ok3.example', purpose: 'unknown', may: ['frames'] },
      { domain: 'ok4.example', purpose: 'not a list', may: 'reads' },
      { domain: 'ads.example', purpose: 'known blocked' },
      { domain: 'a.tracker.example', purpose: 'under a known blocked wildcard' },
      { domain: '*.ads.example', purpose: 'over a known blocked host' },
    ],
  }, registrable);
  assert.deepEqual(bad.map((p) => p.at), [
    'third_parties[0].domain', 'third_parties[1].domain', 'third_parties[2].domain', 'third_parties[3].may', 'third_parties[4].may',
    'third_parties[5].may', 'third_parties[6].may', 'third_parties[7].domain', 'third_parties[8].domain', 'third_parties[9].domain',
  ]);
  assert.match(bad[0].what, /a wildcard only over a registrable domain/);
  assert.match(bad[2].what, /`github\.io` is a public suffix/);
  assert.match(bad[3].what, /one or more of "scripts", "styles", "fonts", "images" and "reads"/);
  assert.match(bad[7].what, /overlaps known_blocked/);
  assert.match(guard.problemsText(bad.slice(0, 2)), /^third_parties\[0\]\.domain: .*; third_parties\[1\]\.domain: /);
  // Without the Public Suffix List every host is refused.
  assert.equal(guard.thirdPartyProblems(PARTIES, () => null).length, 3);
  assert.equal(guard.thirdPartyProblems(PARTIES, () => '').length, 3);

  // What a request may be: a GET over https, default port, to a host one covers, of a type it lets through.
  const parties = guard.thirdParties(PARTIES);
  const sent = (over) => guard.partyRequest(parties, { method: 'GET', type: 'script', url: 'https://p11.techlab-cdn.com/bot.js', ...over });
  assert.equal(sent({}).host, 'p11.techlab-cdn.com');
  assert.equal(sent({ url: 'https://p11.techlab-cdn.com:443/bot.js' }).host, 'p11.techlab-cdn.com');
  assert.equal(sent({ url: 'https://x.reader.example/data', type: 'xmlhttprequest' }).host, '*.reader.example');
  for (const over of [
    { type: 'xmlhttprequest' }, { type: 'sub_frame' }, { type: 'stylesheet' }, { type: 'image' }, { method: 'POST' }, { method: 'HEAD' },
    { url: 'http://p11.techlab-cdn.com/bot.js' }, { url: 'https://p11.techlab-cdn.com:8443/bot.js' }, { url: 'https://p11.techlab-cdn.com.evil.example/bot.js' },
    { url: 'https://x.p11.techlab-cdn.com/bot.js' }, { url: 'https://reader.example/x.js' }, { url: 'not a url' },
  ]) assert.equal(sent(over), undefined, JSON.stringify(over));
});

test("the guard lets each third party's scripts through, and its reads where it may, in both browsers; frames, writes and lookalikes stay blocked", async () => {
  const types = { declarativeNetRequest: { ResourceType: { MAIN_FRAME: 'main_frame', SCRIPT: 'script', XHR: 'xmlhttprequest', SUB_FRAME: 'sub_frame' } } };
  const chrome = Object.values(types.declarativeNetRequest.ResourceType);
  // The DNR rules: one allow per third party, at priority 3, its host's reads' filter, GET, its types.
  const first = guard.rules(PARTIES, [], 0, 'e', chrome);
  const allows = first.filter((r) => r.action.type === 'allow' && r.condition.regexFilter && r.condition.requestMethods.length === 1);
  assert.deepEqual(allows.map((r) => [r.priority, r.condition.regexFilter, r.condition.requestMethods, r.condition.resourceTypes]), [
    [3, guard.readFilter('p11.techlab-cdn.com'), ['get'], ['script']],
    [3, guard.readFilter('cdn.cookielaw.org'), ['get'], ['script']],
    [3, guard.readFilter('*.reader.example'), ['get'], ['script', 'xmlhttprequest']],
  ]);
  assert.equal(first.length, 1 + 4 + 2 * 2 + 3);
  assert.equal(guard.tabRules(PARTIES, 7, 0, chrome)[0].id, first.at(-1).id + 1, 'numbered after the first ones');
  const headers = first.find((r) => r.action.type === 'modifyHeaders');
  assert.deepEqual(headers.condition.requestDomains, ['www.loblaws.ca', 'api.pcexpress.ca', 'reader.example']);
  for (const firefox of [false, true]) {
    const api = { declarativeNetRequest: { ...dnr(), ...types.declarativeNetRequest }, webRequest: webRequest() };
    const g = await guard.install({ api, runtime, firefox, extension: 'e', first: 0, sleep: async () => {}, registrable }, PARTIES, []);
    await g.addTab(7);
    assert.deepEqual(g.thirdParties.map((p) => p.host), ['p11.techlab-cdn.com', 'cdn.cookielaw.org', '*.reader.example']);
    assert.equal(g.party('P11.techlab-cdn.com').purpose, "the site's bot check");
    assert.equal(g.party('techlab-cdn.com'), undefined);
    if (firefox) {
      const [onRequest] = api.webRequest.onBeforeRequest.listeners;
      assert.deepEqual(onRequest({ method: 'GET', type: 'script', url: 'https://p11.techlab-cdn.com/bot.js', tabId: 7 }), {});
      assert.deepEqual(onRequest({ method: 'GET', type: 'xmlhttprequest', url: 'https://a.reader.example/data', tabId: 7 }), {});
      for (const details of [
        { method: 'GET', type: 'xmlhttprequest', url: 'https://p11.techlab-cdn.com/api' },
        { method: 'POST', type: 'xmlhttprequest', url: 'https://a.reader.example/data' },
        { method: 'GET', type: 'sub_frame', url: 'https://cdn.cookielaw.org/frame' },
        { method: 'GET', type: 'script', url: 'https://p11.techlab-cdn.com.evil.example/bot.js' },
        { method: 'GET', type: 'script', url: 'https://undeclared.example/x.js' },
      ]) assert.deepEqual(onRequest({ ...details, tabId: 7 }), { cancel: true }, JSON.stringify(details));
    }
    // The page's timing: a third party's scripts came, its reads where it may; the rest was blocked.
    const at = '2026-11-29T10:00:00.000Z';
    assert.deepEqual(g.split([
      { host: 'p11.techlab-cdn.com', at, last: at, count: 3, scripts: 1, reads: 1, files: 1 },
      { host: 'x.reader.example', at, last: at, count: 3, scripts: 1, reads: 1, others: 1 },
      { host: 'cdn.cookielaw.org', at, last: at, count: 1, scripts: 1 },
      { host: 'undeclared.example', at, last: at, count: 1, scripts: 1 },
    ]), {
      blocked: [
        { host: 'p11.techlab-cdn.com', at, last: at, count: 2 },
        { host: 'x.reader.example', at, last: at, count: 1 },
        { host: 'undeclared.example', at, last: at, count: 1 },
      ],
      files: [
        { host: 'p11.techlab-cdn.com', at, last: at, count: 1 },
        { host: 'x.reader.example', at, last: at, count: 2 },
        { host: 'cdn.cookielaw.org', at, last: at, count: 1 },
      ],
    });
    await g.remove();
  }
  // A write to a third party's host is a write, as one to a declared host is; anything to a host it doesn't name isn't.
  assert.equal(guard.isWrite(runtime, PARTIES, 'POST', 'https://p11.techlab-cdn.com/collect'), true);
  assert.equal(guard.isWrite(runtime, PARTIES, 'GET', 'https://p11.techlab-cdn.com/collect'), false);
  assert.equal(guard.isWrite(runtime, PARTIES, 'POST', 'https://x.p11.techlab-cdn.com/collect'), false);
});

/**
 * What Chrome's DNR does with a request (`{url, method, type, tabId, initiator}`) under `rules`:
 * of the rules it matches, the highest priority's; at one priority allow before block.
 */
function dnrAction(rules, request) {
  const url = new URL(request.url);
  const under = (host, list) => list.some((d) => host === d || host.endsWith(`.${d}`));
  const urlMatches = (c) => {
    if (c.regexFilter) return new RegExp(c.regexFilter, c.isUrlFilterCaseSensitive === false ? 'i' : '').test(request.url);
    if (!c.urlFilter) return true;
    const body = c.urlFilter.slice(1);
    if (body.endsWith('|')) return request.url === body.slice(0, -1);
    return request.url.startsWith(body);
  };
  const matches = ({ condition: c }) => urlMatches(c)
    && (!c.tabIds || c.tabIds.includes(request.tabId))
    && (!c.excludedTabIds || !c.excludedTabIds.includes(request.tabId))
    && (!c.initiatorDomains || under(request.initiator, c.initiatorDomains))
    && (!c.requestDomains || under(url.hostname, c.requestDomains))
    && (!c.requestMethods || c.requestMethods.includes(request.method))
    && (!c.excludedRequestMethods || !c.excludedRequestMethods.includes(request.method))
    && (!c.resourceTypes || c.resourceTypes.includes(request.type));
  const hit = rules.filter((r) => r.action.type !== 'modifyHeaders' && matches(r));
  if (hit.length === 0) return 'allow';
  const top = Math.max(...hit.map((r) => r.priority));
  return hit.some((r) => r.priority === top && r.action.type === 'allow') ? 'allow' : 'block';
}

test("every bundled adapter's run has rules of its own: one's writes (Amazon's Your Payments form) never let another's third parties fetch more than they may, or write, on its tab or from its pages", async () => {
  const adapters = path.join(ROOT, 'adapters');
  const manifests = fs.readdirSync(adapters).filter((d) => fs.existsSync(path.join(adapters, d, 'adapter.json'))).sort()
    .map((d) => JSON.parse(fs.readFileSync(path.join(adapters, d, 'adapter.json'), 'utf8')));
  assert.ok(manifests.some((m) => (m.writes || []).length > 0 && m.id.startsWith('ilconto.amazon-')));
  const parties = manifests.filter((m) => (m.third_parties || []).length > 0);
  // Scripts-only third parties (Loblaw's bot check, Amazon's sign-in script) and ones that may read (AliExpress's CDNs).
  const mays = parties.flatMap((m) => m.third_parties.map((p) => p.may || ['scripts']));
  assert.ok(mays.some((may) => may.length === 1 && may[0] === 'scripts'), 'scripts only');
  assert.ok(mays.some((may) => may.includes('reads')), 'reads');
  // Every bundled adapter's run at once, each in its own tab.
  const api = { declarativeNetRequest: dnr(), webRequest: webRequest() };
  const runs = [];
  for (const [seq, m] of manifests.entries()) {
    const g = await guard.install({ api, runtime, firefox: false, extension: 'e', first: guard.FIRST_ID + seq * guard.RUN_IDS, sleep: async () => {}, registrable }, m, []);
    await g.addTab(100 + seq);
    runs.push({ m, g, tabId: 100 + seq });
  }
  const rules = [...api.declarativeNetRequest.session.values()];
  assert.equal(new Set(rules.map((r) => r.id)).size, rules.length);
  for (const m of parties) {
    const tabId = runs.find((r) => r.m === m).tabId;
    // Its pages: the first of its hosts.
    const initiator = m.hosts.map((h) => (typeof h === 'string' ? h : h.host)).find((h) => !h.startsWith('*.'));
    for (const [where, tab] of [[`${m.id}'s tab`, tabId], [`${m.id}'s pages in another tab`, 1]]) {
      const ask = (method, type, url) => dnrAction(rules, { method, type, url, tabId: tab, initiator });
      for (const { domain, may = ['scripts'] } of m.third_parties) {
        const host = domain.replace(/^\*\./, 'files.');
        assert.equal(ask('get', 'script', `https://${host}/app.js`), may.includes('scripts') ? 'allow' : 'block', `${where}: ${host}'s scripts`);
        assert.equal(ask('get', 'xmlhttprequest', `https://${host}/__test/read`), may.includes('reads') ? 'allow' : 'block', `${where}: ${host}'s fetch`);
        assert.equal(ask('post', 'xmlhttprequest', `https://${host}/__test/collect`), 'block', `${where}: ${host}'s write`);
        assert.equal(ask('post', 'ping', `https://${host}/__test/collect`), 'block', `${where}: ${host}'s beacon`);
      }
      // Another adapter's declared write is no write of this one's.
      if (!m.id.startsWith('ilconto.amazon-')) assert.equal(ask('post', 'xmlhttprequest', 'https://www.amazon.ca/cpe/yourpayments/transactions'), 'block', where);
    }
  }
  for (const { g } of runs) await g.remove();
  assert.equal(api.declarativeNetRequest.session.size, 0);
});

test('a blocked request is a write when it would change something at a declared host', () => {
  const w = (method, url) => guard.isWrite(runtime, MANIFEST, method, url);
  assert.equal(w('POST', 'https://bank.example/transfers'), true);
  assert.equal(w('GET', 'https://bank.example/x?_method=DELETE'), true);
  assert.equal(w('GET', 'https://bank.example/graphql?query=mutation%7B'), true);
  assert.equal(w('GET', 'https://bank.example/x'), false);
  assert.equal(w('POST', 'https://tracker.example/beacon'), false, 'trackers are listed only');
  assert.equal(w('GET', 'not a url'), false);
  assert.equal(guard.initiatorHost({ initiator: 'https://bank.example' }), 'bank.example');
  assert.equal(guard.initiatorHost({ documentUrl: 'https://a.bank.example/p', originUrl: 'https://x.example/' }), 'a.bank.example');
  assert.equal(guard.initiatorHost({ originUrl: 'https://x.example/' }), 'x.example');
  assert.equal(guard.initiatorHost({}), null);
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

test('Firefox holds a write narrowed to named calls (ADR-1009) to them once its headers are known: Aura actions in its body, a server action in its header', () => {
  const manifest = {
    hosts: [{ host: 'bank.example', purpose: 'Your accounts' }],
    writes: [
      { method: 'POST', url: 'https://bank.example/aura', aura_actions: ['apex://Plans/ACTION$getPlans'] },
      { method: 'POST', url: 'https://bank.example/statements', server_actions: ['00ab'] },
      { method: 'POST', url: 'https://bank.example/clients/{client}/plans' },
    ],
  };
  const checks = { hosts: manifest.hosts, writes: runtime.writeRules(manifest) };
  assert.equal(guard.narrowed(runtime, checks, 'post', 'https://bank.example/aura'), true);
  assert.equal(guard.narrowed(runtime, checks, 'POST', 'https://bank.example/statements?x'), true);
  assert.equal(guard.narrowed(runtime, checks, 'POST', 'https://bank.example/clients/1/plans'), false);
  assert.equal(guard.narrowed(runtime, checks, 'GET', 'https://bank.example/aura'), false);
  assert.equal(guard.narrowed(runtime, checks, 'POST', 'not a url'), false);
  assert.deepEqual(guard.uncalled(checks).writes.map((w) => w.calls), [undefined, undefined, undefined]);
  assert.deepEqual(guard.headerMap({ requestHeaders: [{ name: 'Next-Action', value: '00ab' }, { name: 'X', value: undefined }] }), { 'next-action': '00ab', x: '' });
  assert.deepEqual(guard.headerMap({}), {});
  const aura = (actions) => `message=${encodeURIComponent(JSON.stringify({ actions }))}`;
  const apex = (method) => ({ descriptor: 'aura://ApexActionController/ACTION$execute', params: { namespace: '', classname: 'Plans', method } });
  const form = (text) => ({ raw: [{ bytes: new TextEncoder().encode(text) }] });
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'POST', url: 'https://bank.example/aura' }, {}, aura([apex('getPlans')])), {});
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'POST', url: 'https://bank.example/aura', requestBody: form(aura([apex('deletePlan')])) }), { cancel: true });
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'POST', url: 'https://bank.example/statements' }, { 'next-action': '00ab' }, '[]'), {});
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'POST', url: 'https://bank.example/statements' }, { 'next-action': 'ffff' }, '[]'), { cancel: true });
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'POST', url: 'https://bank.example/clients/8180/plans', requestBody: form('{}') }), {});
  assert.deepEqual(guard.verdict(runtime, checks, { method: 'POST', url: 'https://bank.example/clients/8180/x/plans', requestBody: form('{}') }), { cancel: true });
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

const webRequest = () => ({ onBeforeRequest: event(), onBeforeSendHeaders: event(), onErrorOccurred: event(), onBeforeRedirect: event() });
const TYPES = { declarativeNetRequest: { ResourceType: { MAIN_FRAME: 'main_frame' } } };

test("the guard goes on before the run's tab, then on it, and off: DNR in both, webRequest's checks in Firefox", async () => {
  for (const firefox of [false, true]) {
    const api = { declarativeNetRequest: { ...dnr(), ...TYPES.declarativeNetRequest }, webRequest: webRequest() };
    const g = await guard.install({ api, runtime, firefox, extension: 'e', first: 5000, sleep: async () => {} }, MANIFEST, [1, 2]);
    assert.equal(api.declarativeNetRequest.session.size, 11);
    assert.ok([...api.declarativeNetRequest.session.values()].every((r) => r.condition.resourceTypes[0] === 'main_frame'));
    await g.addTab(7);
    assert.equal(api.declarativeNetRequest.session.size, 21);
    assert.equal(api.webRequest.onBeforeRequest.listeners.length, firefox ? 1 : 0);
    assert.equal(api.webRequest.onErrorOccurred.listeners.length, 1);
    const [onError] = api.webRequest.onErrorOccurred.listeners;
    const failed = (over) => onError({ requestId: String(Math.random()), error: firefox ? 'NS_ERROR_ABORT' : 'net::ERR_BLOCKED_BY_CLIENT', method: 'get', url: 'https://evil.example/x?secret=1', timeStamp: Date.parse('2026-11-24T10:00:00Z'), tabId: 7, ...over });
    failed({});
    failed({ requestId: 'same', tabId: -1, initiator: 'https://bank.example', method: 'POST', url: 'https://bank.example/transfers' });
    failed({ requestId: 'same', tabId: -1, initiator: 'https://bank.example', method: 'POST', url: 'https://bank.example/transfers' });
    failed({ tabId: 1, initiator: 'https://bank.example' }); // the person's tab
    failed({ tabId: 9, initiator: 'https://elsewhere.example' }); // not the institution's
    failed({ tabId: 9, initiator: 'not a url' });
    failed({ error: 'net::ERR_CONNECTION_REFUSED' }); // not the guard's
    if (firefox) {
      const [onRequest] = api.webRequest.onBeforeRequest.listeners;
      assert.deepEqual(onRequest({ method: 'GET', url: 'https://evil.example/', tabId: 7 }), { cancel: true });
      assert.deepEqual(onRequest({ method: 'GET', url: 'https://evil.example/', tabId: 1, originUrl: 'https://bank.example/' }), {}, "the person's tab");
      const [onHeaders] = api.webRequest.onBeforeSendHeaders.listeners;
      assert.deepEqual(onHeaders({ requestId: 'h', tabId: 7, requestHeaders: [] }), {});
      assert.deepEqual(onHeaders({ requestId: 'o', tabId: 7, requestHeaders: [{ name: 'X-Method-Override', value: 'PUT' }] }), { cancel: true });
      assert.deepEqual(onHeaders({ requestId: 'p', tabId: 1, requestHeaders: [{ name: 'X-Method-Override', value: 'PUT' }] }), {});
      failed({ requestId: 'o', url: 'https://bank.example/accounts' });
    }
    const blocked = g.blocked();
    // A write with where it was blocked: its path, whether it had a query (never the query).
    assert.deepEqual(blocked.slice(0, 2), [
      { host: 'evil.example', method: 'GET', at: '2026-11-24T10:00:00.000Z', write: false },
      { host: 'bank.example', method: 'POST', at: '2026-11-24T10:00:00.000Z', write: true, path: '/transfers', query: false },
    ]);
    assert.equal(blocked.length, firefox ? 3 : 2);
    if (firefox) assert.deepEqual(blocked[2], { host: 'bank.example', method: 'GET', at: '2026-11-24T10:00:00.000Z', write: true, path: '/accounts', query: false }, 'an override header is a write');
    // The ones the background sent for the adapter, by method and the URL it started as.
    const isOwn = (method, url) => method === 'POST' && url === 'https://bank.example/transfers';
    assert.deepEqual(g.blocked(isOwn).map((b) => b.own === true), [false, true, ...(firefox ? [false] : [])]);
    // Only a request's own block counts: by its method and URL (no fragment), in its tab.
    const own = (tab, since, method, url) => g.blockedFor(tab, since, method, url);
    assert.equal(own(7, Date.parse('2026-11-24T10:00:00Z'), 'get', 'https://evil.example/x?secret=1#top'), true);
    assert.equal(own(7, Date.parse('2026-11-24T10:00:00Z'), 'POST', 'https://evil.example/x?secret=1'), false);
    assert.equal(own(7, Date.parse('2026-11-24T10:00:00Z'), 'GET', 'https://evil.example/y'), false);
    assert.equal(own(7, Date.parse('2026-11-24T10:00:01Z'), 'GET', 'https://evil.example/x?secret=1'), false);
    assert.equal(own(8, 0, 'GET', 'https://evil.example/x?secret=1'), false);
    assert.equal(own(7, 0, 'GET', 'not a url'), false);
    // Its own scope, for the person's view of a tab (ADR-1021): the run's tab, what the institution's pages start, never the person's tabs.
    assert.deepEqual([g.covered({ tabId: 7 }), g.covered({ tabId: 9, initiator: 'https://www.bank.example' }), g.covered({ tabId: 1, initiator: 'https://bank.example' })], [true, true, false]);
    assert.deepEqual(g.hosts, guard.hostNames(MANIFEST));
    // The rules go at once; it still hears, for a moment, what it blocked.
    const removed = g.remove();
    await Promise.resolve();
    assert.equal(api.declarativeNetRequest.session.size, 0);
    await removed;
    assert.equal(api.webRequest.onBeforeRequest.listeners.length, 0);
    assert.equal(api.webRequest.onErrorOccurred.listeners.length, 0);
  }
});

test('in Firefox a POST to a narrowed write waits for its headers: its body kept until then, its calls judged with them, a refusal a write', async () => {
  const manifest = {
    hosts: ['bank.example'],
    writes: [
      { method: 'POST', url: 'https://bank.example/aura', aura_actions: ['apex://Plans/ACTION$getPlans'] },
      { method: 'POST', url: 'https://bank.example/statements', server_actions: ['00ab'] },
    ],
  };
  const api = { declarativeNetRequest: { ...dnr(), ...TYPES.declarativeNetRequest }, webRequest: webRequest() };
  const g = await guard.install({ api, runtime, firefox: true, extension: 'e', first: 5000, sleep: async () => {} }, manifest, []);
  await g.addTab(7);
  const [onRequest] = api.webRequest.onBeforeRequest.listeners;
  const [onHeaders] = api.webRequest.onBeforeSendHeaders.listeners;
  const [onError] = api.webRequest.onErrorOccurred.listeners;
  const form = (text) => ({ raw: [{ bytes: new TextEncoder().encode(text) }] });
  const aura = (method) => `message=${encodeURIComponent(JSON.stringify({ actions: [{ descriptor: 'aura://ApexActionController/ACTION$execute', params: { classname: 'Plans', method } }] }))}`;
  // Aura: its body passes the rest at once, and its actions with its headers.
  assert.deepEqual(onRequest({ requestId: 'a1', tabId: 7, method: 'POST', url: 'https://bank.example/aura', requestBody: form(aura('getPlans')) }), {});
  assert.deepEqual(onHeaders({ requestId: 'a1', tabId: 7, method: 'POST', url: 'https://bank.example/aura', requestHeaders: [{ name: 'Content-Type', value: 'application/x-www-form-urlencoded' }] }), {});
  assert.deepEqual(onRequest({ requestId: 'a2', tabId: 7, method: 'POST', url: 'https://bank.example/aura', requestBody: form(aura('deletePlans')) }), {});
  assert.deepEqual(onHeaders({ requestId: 'a2', tabId: 7, method: 'POST', url: 'https://bank.example/aura', requestHeaders: [] }), { cancel: true });
  // A server action: by its header.
  assert.deepEqual(onRequest({ requestId: 's1', tabId: 7, method: 'POST', url: 'https://bank.example/statements', requestBody: form('[]') }), {});
  assert.deepEqual(onHeaders({ requestId: 's1', method: 'POST', url: 'https://bank.example/statements', tabId: 7, requestHeaders: [{ name: 'Next-Action', value: '00ab' }] }), {});
  assert.deepEqual(onRequest({ requestId: 's2', tabId: 7, method: 'POST', url: 'https://bank.example/statements' }), {});
  assert.deepEqual(onHeaders({ requestId: 's2', method: 'POST', url: 'https://bank.example/statements', tabId: 7, requestHeaders: [{ name: 'next-action', value: 'ffff' }] }), { cancel: true });
  // What fails before its headers fails at once (a mutation), and keeps no body.
  assert.deepEqual(onRequest({ requestId: 's3', tabId: 7, method: 'POST', url: 'https://bank.example/statements', requestBody: form('{"query":"mutation { a }"}') }), { cancel: true });
  assert.deepEqual(onHeaders({ requestId: 's3', method: 'POST', url: 'https://bank.example/statements', tabId: 7, requestHeaders: [{ name: 'Next-Action', value: '00ab' }] }), {});
  // Another tab's is none of the guard's.
  assert.deepEqual(onHeaders({ requestId: 's4', method: 'POST', url: 'https://bank.example/statements', tabId: 2, requestHeaders: [{ name: 'Next-Action', value: 'ffff' }] }), {});
  onError({ requestId: 's2', error: 'NS_ERROR_ABORT', method: 'POST', url: 'https://bank.example/statements', timeStamp: 0, tabId: 7 });
  assert.deepEqual(g.blocked(), [{ host: 'bank.example', method: 'POST', at: '1970-01-01T00:00:00.000Z', write: true, path: '/statements', query: false }]);
  await g.remove();
});

test("the run's domains: each host a request reached and each one blocked, with its method and time only", async () => {
  const api = { declarativeNetRequest: dnr(), webRequest: { ...webRequest(), onResponseStarted: event(), onBeforeRedirect: event() } };
  const seen = [];
  const record = {
    contacted: (...a) => seen.push(['contacted', ...a]),
    blocked: (...a) => seen.push(['blocked', ...a]),
    refusedByNetwork: (...a) => seen.push(['refused', ...a]),
  };
  const g = await guard.install({ api, runtime, firefox: false, extension: 'e', first: 0, sleep: async () => {}, record }, MANIFEST, [1]);
  await g.addTab(3);
  const at = 1_000;
  // A redirect's two hops, each host once; the response of the second.
  api.webRequest.onBeforeRedirect.fire({ requestId: 'r', method: 'GET', url: 'https://bank.example/old?token=x', timeStamp: at, tabId: 3 });
  api.webRequest.onResponseStarted.fire({ requestId: 'r', method: 'GET', url: 'https://a.cdn.example/new', timeStamp: at + 1, tabId: 3 });
  api.webRequest.onResponseStarted.fire({ requestId: 'r', method: 'GET', url: 'https://a.cdn.example/new', timeStamp: at + 1, tabId: 3 });
  api.webRequest.onResponseStarted.fire({ requestId: 'w', method: 'POST', url: 'https://bank.example/graphql', timeStamp: at + 2, tabId: -1, initiator: 'https://bank.example' });
  // Not the run's (the person's tab, another site), and the browser's cache.
  api.webRequest.onResponseStarted.fire({ requestId: 'p', method: 'GET', url: 'https://bank.example/', timeStamp: at, tabId: 1, initiator: 'https://bank.example' });
  api.webRequest.onResponseStarted.fire({ requestId: 'o', method: 'GET', url: 'https://bank.example/', timeStamp: at, tabId: 9, initiator: 'https://elsewhere.example' });
  api.webRequest.onResponseStarted.fire({ requestId: 'c', method: 'GET', url: 'https://bank.example/', timeStamp: at, tabId: 3, fromCache: true });
  api.webRequest.onResponseStarted.fire({ requestId: 'x', method: 'GET', url: 'chrome-extension://ext/runner/page-world.js', timeStamp: at, tabId: 3 });
  // Blocked: a tracker, a write to a declared host; past the notice's records too.
  api.webRequest.onErrorOccurred.fire({ requestId: 'b1', error: 'net::ERR_BLOCKED_BY_CLIENT', method: 'GET', url: 'https://tracker.example/p?id=1', timeStamp: at + 3, tabId: 3 });
  api.webRequest.onErrorOccurred.fire({ requestId: 'b2', error: 'net::ERR_BLOCKED_BY_CLIENT', method: 'POST', url: 'https://bank.example/transfers?amount=1', timeStamp: at + 4, tabId: 3 });
  // A tracker's beacon: a write by its method, its path kept too.
  api.webRequest.onErrorOccurred.fire({ requestId: 'b3', error: 'net::ERR_BLOCKED_BY_CLIENT', method: 'POST', url: 'https://tracker.example/collect', timeStamp: at + 5, tabId: 3 });
  // Let through, then refused by the person's network (each browser's words, once per request):
  // never blocked; the person's tab and an error of the page's own (a reset) aren't counted.
  for (const [id, error] of [['n1', 'net::ERR_CONNECTION_REFUSED'], ['n1', 'net::ERR_CONNECTION_REFUSED'], ['n2', 'NS_ERROR_UNKNOWN_HOST'], ['n3', 'net::ERR_ADDRESS_INVALID']]) {
    api.webRequest.onErrorOccurred.fire({ requestId: id, error, method: 'get', url: 'https://cdn.bank.example/font.woff2', timeStamp: at + 6, tabId: 3 });
  }
  api.webRequest.onErrorOccurred.fire({ requestId: 'n4', error: 'net::ERR_CONNECTION_REFUSED', method: 'GET', url: 'https://bank.example/', timeStamp: at + 6, tabId: 1, initiator: 'https://bank.example' });
  api.webRequest.onErrorOccurred.fire({ requestId: 'n5', error: 'net::ERR_CONNECTION_RESET', method: 'GET', url: 'https://bank.example/', timeStamp: at + 6, tabId: 3 });
  assert.deepEqual(seen.filter(([kind]) => kind === 'refused'), [
    ['refused', 'cdn.bank.example', 'get', at + 6],
    ['refused', 'cdn.bank.example', 'get', at + 6],
    ['refused', 'cdn.bank.example', 'get', at + 6],
  ]);
  seen.splice(seen.findIndex(([kind]) => kind === 'refused'));
  assert.deepEqual(seen, [
    ['contacted', 'bank.example', 'GET', at],
    ['contacted', 'a.cdn.example', 'GET', at + 1],
    ['contacted', 'bank.example', 'POST', at + 2],
    ['blocked', 'tracker.example', 'GET', at + 3, false, undefined, undefined],
    ['blocked', 'bank.example', 'POST', at + 4, true, undefined, { path: '/transfers', query: true }],
    ['blocked', 'tracker.example', 'POST', at + 5, false, undefined, { path: '/collect', query: false }],
  ]);
  assert.deepEqual(guard.whereOf('https://bank.example/a/b?x=1#f'), { path: '/a/b', query: true });
  // The site sent the run's tab elsewhere and the guard kept it (a top frame's navigation blocked):
  // its hosts, once each, first first; never the person's tab's, nor a frame's.
  assert.deepEqual(g.sentAway(), []);
  for (const [id, url, tabId, type] of [['m1', 'https://signin.elsewhere.example/public/home', 3, 'main_frame'], ['m2', 'https://signin.elsewhere.example/again', 3, 'main_frame'],
    ['m3', 'https://other.example/', 1, 'main_frame'], ['m4', 'https://frame.example/', 3, 'sub_frame'], ['m5', 'https://next.example/', 3, 'main_frame']]) {
    api.webRequest.onErrorOccurred.fire({ requestId: id, error: 'NS_ERROR_ABORT', method: 'GET', url, timeStamp: at + 7, tabId, type, initiator: tabId === 1 ? 'https://elsewhere.example' : undefined });
  }
  assert.deepEqual(g.sentAway(), ['signin.elsewhere.example', 'next.example']);
  await g.remove();
  assert.equal(api.webRequest.onResponseStarted.listeners.length, 0);
  assert.equal(api.webRequest.onBeforeRedirect.listeners.length, 0);
  // Without a recorder, nothing listens for what was reached.
  const bare = { declarativeNetRequest: dnr(), webRequest: { ...webRequest(), onResponseStarted: event(), onBeforeRedirect: event() } };
  await guard.install({ api: bare, runtime, firefox: false, extension: 'e', first: 0, sleep: async () => {} }, MANIFEST, []);
  assert.equal(bare.webRequest.onResponseStarted.listeners.length, 0);
});

test('a run keeps so many blocked requests for its notice, no more', async () => {
  const api = { declarativeNetRequest: dnr(), webRequest: webRequest() };
  const g = await guard.install({ api, runtime, firefox: false, extension: 'e', first: 0, sleep: async () => {} }, MANIFEST, []);
  await g.addTab(3);
  for (let i = 0; i <= guard.RECORDS; i += 1) {
    api.webRequest.onErrorOccurred.fire({ requestId: String(i), error: 'net::ERR_BLOCKED_BY_CLIENT', method: 'GET', url: `https://h${i}.example/`, timeStamp: 0, tabId: 3 });
  }
  assert.equal(g.blocked().length, guard.RECORDS);
});

test('a background that stopped mid-run has its rules cleared, and no one else\'s', async () => {
  const api = { declarativeNetRequest: dnr() };
  await api.declarativeNetRequest.updateSessionRules({ addRules: [{ id: 5 }, { id: guard.FIRST_ID }, { id: guard.FIRST_ID + 7 }] });
  await guard.clear(api);
  assert.deepEqual([...api.declarativeNetRequest.session.keys()], [5]);
  await guard.clear(api);
  assert.deepEqual([...api.declarativeNetRequest.session.keys()], [5]);
});

test('capture keeps the last value of each named header the page sends to the named hosts of its tab', async () => {
  for (const mv3 of [true, false]) {
    const api = { webRequest: { onSendHeaders: event() } };
    const filters = [];
    api.webRequest.onSendHeaders.addListener = (fn, filter, extra) => {
      filters.push({ filter, extra });
      api.webRequest.onSendHeaders.listeners.push(fn);
    };
    const c = capture.start({ api, mv3, ms: () => 0, setTimeout: (fn) => fn(), clearTimeout: () => {} }, { headers: ['authorization'], hosts: ['api.store.example', '*.cdn.example'] }, 4);
    assert.deepEqual(filters[0].filter, { urls: ['https://api.store.example/*', 'https://*.cdn.example/*'], tabId: 4 });
    assert.deepEqual(filters[0].extra, mv3 ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders']);
    const send = (tabId, url, headers) => api.webRequest.onSendHeaders.fire({ tabId, url, requestHeaders: headers });
    send(4, 'https://api.store.example/graphql', [{ name: 'Authorization', value: 'Bearer one' }, { name: 'Cookie', value: 'c' }]);
    send(4, 'https://a.cdn.example/x', [{ name: 'authorization', value: 'Bearer two' }]);
    send(5, 'https://api.store.example/graphql', [{ name: 'authorization', value: 'Bearer other-tab' }]);
    send(4, 'https://www.store.example/', [{ name: 'authorization', value: 'Bearer other-host' }]);
    send(4, 'https://api.store.example/x', undefined);
    send(4, 'https://api.store.example/x', [{ name: 'authorization', value: undefined }]);
    assert.equal(await c.captured('authorization', ['api.store.example']), 'Bearer one');
    assert.equal(await c.captured('authorization', ['api.store.example', '*.cdn.example']), 'Bearer two');
    assert.equal(await c.captured('cookie', ['api.store.example']), null);
    c.stop();
    assert.equal(api.webRequest.onSendHeaders.listeners.length, 0);
    assert.equal(await c.captured('authorization', ['api.store.example']), null);
  }
  assert.equal(capture.matches('*.x.example', 'a.x.example'), true);
  assert.equal(capture.matches('*.x.example', 'x.example'), false);
});

test('with capture paths (ADR-1009) each value is kept per host and the longest declared prefix; a request under none gives nothing', async () => {
  const api = { webRequest: { onSendHeaders: event() } };
  const timers = [];
  const env = { api, mv3: true, ms: () => 0, setTimeout: (fn) => timers.push(fn), clearTimeout: () => {} };
  const c = capture.start(env, { headers: ['authorization'], hosts: ['atwork.example'], paths: ['/graphql', '/rest/', '/rest/participant/'] }, 4);
  const send = (url, value) => api.webRequest.onSendHeaders.fire({ tabId: 4, url, requestHeaders: [{ name: 'Authorization', value }] });
  send('https://atwork.example/graphql', 'Bearer graph');
  send('https://atwork.example/rest/participant/v2/grants', 'Bearer participant');
  send('https://atwork.example/rest/other', 'Bearer rest');
  send('https://atwork.example/sw-ptpapi/v1/x', 'Bearer none');
  assert.equal(await c.captured('authorization', ['atwork.example'], '/graphql'), 'Bearer graph');
  assert.equal(await c.captured('authorization', ['atwork.example'], '/rest/participant/'), 'Bearer participant');
  assert.equal(await c.captured('authorization', ['atwork.example'], '/rest/'), 'Bearer rest');
  // One not sent yet is waited for under its own path only.
  const later = c.captured('authorization', ['atwork.example'], '/sw-ptpapi/');
  send('https://atwork.example/graphql', 'Bearer graph 2');
  send('https://atwork.example/sw-ptpapi/v1/x', 'Bearer still none');
  timers.shift()();
  assert.equal(await later, null);
  assert.equal(await c.captured('authorization', ['atwork.example'], '/graphql'), 'Bearer graph 2');
  c.stop();
  assert.equal(capture.placeOf([], '/x'), '');
  assert.equal(capture.placeOf(['/a/', '/a/b/'], '/a/b/c'), '/a/b/');
  assert.equal(capture.placeOf(['/a/'], '/b'), null);
});

test("capture waits for a header the page hasn't sent yet, until one deadline from the first ask", async () => {
  const api = { webRequest: { onSendHeaders: event() } };
  let now = 1000;
  const timers = new Map();
  let ids = 0;
  const env = {
    api,
    mv3: true,
    ms: () => now,
    setTimeout: (fn, ms) => { ids += 1; timers.set(ids, { fn, ms }); return ids; },
    clearTimeout: (id) => timers.delete(id),
  };
  const c = capture.start(env, { headers: ['authorization', 'x-xsrf-token'], hosts: ['api.store.example'] }, 4);
  const send = (headers) => api.webRequest.onSendHeaders.fire({ tabId: 4, url: 'https://api.store.example/me', requestHeaders: headers });
  assert.equal(c.deadline(), null, 'no ask waited yet');
  // The app signs its requests after the page loaded: the ask waits for it.
  const bearer = c.captured('authorization', ['api.store.example']);
  // The one deadline, from the first ask (the person's own tab counts it down).
  assert.equal(c.deadline(), 1000 + capture.WAIT_MS);
  const xsrf = c.captured('x-xsrf-token', ['api.store.example']);
  assert.deepEqual([...timers.values()].map((t) => t.ms), [capture.WAIT_MS, capture.WAIT_MS]);
  send([{ name: 'Authorization', value: 'Bearer late' }]);
  assert.equal(await bearer, 'Bearer late');
  assert.equal(timers.size, 1);
  // A header the app never sends: null at the deadline, which later asks share.
  now += 4000;
  const other = c.captured('x-xsrf-token', ['api.store.example']);
  assert.equal(c.deadline(), 1000 + capture.WAIT_MS, 'later asks share it');
  assert.deepEqual([...timers.values()].map((t) => t.ms), [capture.WAIT_MS, capture.WAIT_MS - 4000]);
  for (const t of [...timers.values()]) t.fn();
  assert.equal(await xsrf, null);
  assert.equal(await other, null);
  assert.equal(timers.size, 0);
  now += capture.WAIT_MS;
  assert.equal(await c.captured('x-xsrf-token', ['api.store.example']), null);
  assert.equal(timers.size, 0);
  // The run ending answers what still waits.
  const fresh = capture.start({ ...env, ms: () => 0 }, { headers: ['authorization'], hosts: ['api.store.example'] }, 4);
  const pending = fresh.captured('authorization', ['api.store.example']);
  fresh.stop();
  assert.equal(await pending, null);
  assert.equal(timers.size, 0);
});

test("when a header never came, capture says where the page's requests to its hosts came from: the run's tab, the site's workers, by count and header name, never a value (ADR-1002 decision 30)", async () => {
  const api = { webRequest: { onSendHeaders: event() } };
  const filters = [];
  api.webRequest.onSendHeaders.addListener = (fn, filter, extra) => {
    filters.push({ filter, extra });
    api.webRequest.onSendHeaders.listeners.push(fn);
  };
  let now = 0;
  const timers = [];
  const env = { api, mv3: true, ms: () => now, setTimeout: (fn) => timers.push(fn), clearTimeout: () => {} };
  const c = capture.start(env, { headers: ['authorization', 'x-apikey'], hosts: ['api.store.example'] }, 4, 'https://www.store.example');
  // The workers' listener: no tab, the same hosts, read for names only.
  assert.deepEqual(filters.map((f) => f.filter), [{ urls: ['https://api.store.example/*'], tabId: 4 }, { urls: ['https://api.store.example/*'], tabId: -1 }]);
  assert.deepEqual(filters[1].extra, ['requestHeaders', 'extraHeaders']);
  const send = (details) => api.webRequest.onSendHeaders.fire({ url: 'https://api.store.example/orders', ...details });
  // The site's service worker (no tab, from the page's origin): counted, never captured.
  send({ tabId: -1, initiator: 'https://www.store.example', requestHeaders: [{ name: 'Authorization', value: 'Bearer SYNTHETIC-worker' }, { name: 'Accept', value: '*/*' }] });
  send({ tabId: -1, originUrl: 'https://www.store.example/sw.js', requestHeaders: [] });
  // Another site's worker, one of unknown origin, another tab: nothing.
  send({ tabId: -1, initiator: 'https://evil.example', requestHeaders: [{ name: 'x-apikey', value: 'k' }] });
  send({ tabId: -1, requestHeaders: [{ name: 'x-apikey', value: 'k' }] });
  send({ tabId: 5, requestHeaders: [{ name: 'x-apikey', value: 'k' }] });
  // The run's tab: a request with its key, none with the bearer.
  send({ tabId: 4, requestHeaders: [{ name: 'X-ApiKey', value: 'SYNTHETIC-key' }] });
  send({ tabId: 4 });
  assert.equal(c.summary(), null, 'nothing missed yet');
  const bearer = c.captured('authorization', ['api.store.example']);
  timers.shift()();
  assert.equal(await bearer, null);
  assert.equal(await c.captured('x-apikey', ['api.store.example']), 'SYNTHETIC-key');
  const summary = c.summary();
  assert.deepEqual(summary, { hosts: ['api.store.example'], missing: [{ header: 'authorization', path: null, optional: false }], tab: { requests: 2, headers: ['x-apikey'] }, workers: { requests: 2, headers: ['authorization'] } });
  assert.doesNotMatch(JSON.stringify(summary), /SYNTHETIC/);
  assert.equal(capture.summaryLine(summary), "Captured headers: a header the adapter needs never came: authorization. The page's requests to api.store.example during the run, the adapter's own among them: 2 from the run's tab (a copy of yours, loaded again) (x-apikey), 2 from the site's workers (authorization).");
  assert.equal(capture.summaryLine({ hosts: ['a.example', 'b.example'], missing: [{ header: 'authorization', path: null, optional: false }], tab: { requests: 0, headers: [] }, workers: { requests: 1, headers: [] } }), "Captured headers: a header the adapter needs never came: authorization. The page's requests to a.example, b.example during the run, the adapter's own among them: 0 from the run's tab (a copy of yours, loaded again), 1 from the site's workers (none of its headers).");
  assert.equal(capture.summaryLine({ hosts: ['a.example'], missing: [{ header: 'authorization', path: null, optional: false }], tab: { requests: 3, headers: ['authorization'] }, workers: { requests: 0, headers: [] } }, 'own'), "Captured headers: a header the adapter needs never came: authorization. The page's requests to a.example during the run, the adapter's own among them: 3 from your own tab, which the run read in without loading it again (authorization), 0 from the site's workers.");
  assert.equal(capture.summaryLine({ hosts: ['a.example'], missing: [{ header: 'authorization', path: null, optional: false }], tab: { requests: 0, headers: [] }, workers: { requests: 0, headers: [] } }, 'elsewhere'), "Captured headers: a header the adapter needs never came: authorization. The page's requests to a.example during the run, the adapter's own among them: 0 from the run's tab (a copy of yours, loaded again), 0 from the site's workers.");
  assert.equal(capture.summaryLine(null), null);
  assert.equal(capture.summaryLine({ hosts: ['a.example'], missing: [], tab: { requests: 0, headers: [] }, workers: { requests: 0, headers: [] } }), null);
  c.stop();
  assert.equal(api.webRequest.onSendHeaders.listeners.length, 0, 'both listeners go');
  // Past the deadline an ask is missed at once; without the page's origin, no worker is counted.
  now = capture.WAIT_MS + 1;
  const late = capture.start({ ...env, ms: () => now }, { headers: ['authorization'], hosts: ['api.store.example'] }, 4);
  api.webRequest.onSendHeaders.fire({ tabId: -1, initiator: 'https://www.store.example', url: 'https://api.store.example/x', requestHeaders: [] });
  now = 0;
  const first = late.captured('authorization', ['api.store.example']);
  timers.shift()();
  assert.equal(await first, null);
  now = 2 * capture.WAIT_MS;
  assert.equal(await late.captured('authorization', ['api.store.example']), null);
  assert.deepEqual(late.summary().workers, { requests: 0, headers: [] });
  late.stop();
  assert.equal(capture.initiatorOrigin({ documentUrl: 'https://a.example/p' }), 'https://a.example');
  assert.equal(capture.initiatorOrigin({}), null);
});

test("a header never came: the log names each with its path, warns only of a required one, and notes the optional ones (Il Conto's ADR-1411, the operator's Morgan Stanley run of 2026-12-22)", async () => {
  const api = { webRequest: { onSendHeaders: event() } };
  api.webRequest.onSendHeaders.addListener = (fn) => api.webRequest.onSendHeaders.listeners.push(fn);
  const timers = [];
  const env = { api, mv3: false, ms: () => 0, setTimeout: (fn) => timers.push(fn), clearTimeout: () => {} };
  const declared = { headers: ['authorization', 'employeeid', 'rsafootprint'], hosts: ['app.example'], paths: ['/graphql', '/sw/', '/rest/'], optional: ['employeeid', 'rsafootprint'] };
  const c = capture.start(env, declared, 4, 'https://app.example');
  const send = (path, headers) => api.webRequest.onSendHeaders.fire({ tabId: 4, url: `https://app.example${path}`, requestHeaders: headers });
  const bearer = { name: 'Authorization', value: 'Bearer SYNTHETIC-token' };
  // The app sends its token to every API, its ids to some.
  send('/graphql', [bearer, { name: 'EmployeeId', value: 'SYNTHETIC-1' }, { name: 'RsaFootprint', value: 'SYNTHETIC-2' }]);
  send('/sw/x', [bearer, { name: 'EmployeeId', value: 'SYNTHETIC-1' }]);
  send('/rest/x', [bearer]);
  const asked = [];
  for (const path of declared.paths) {
    for (const name of declared.headers) asked.push(c.captured(name, ['app.example'], path));
  }
  while (timers.length > 0) timers.shift()();
  assert.equal((await Promise.all(asked)).filter((v) => v === null).length, 3);
  const summary = c.summary();
  assert.deepEqual(summary.missing, [
    { header: 'rsafootprint', path: '/sw/', optional: true },
    { header: 'employeeid', path: '/rest/', optional: true },
    { header: 'rsafootprint', path: '/rest/', optional: true },
  ]);
  assert.doesNotMatch(JSON.stringify(summary), /SYNTHETIC/);
  // Only optional ones: a note, no warning and no counts.
  assert.equal(capture.summaryLine(summary), 'Captured headers, a note: the page sent no rsafootprint under /sw/, employeeid under /rest/, rsafootprint under /rest/, which the adapter marks optional: it went on without them.');
  assert.equal(capture.summaryLine({ ...summary, missing: summary.missing.slice(0, 1) }), 'Captured headers, a note: the page sent no rsafootprint under /sw/, which the adapter marks optional: it went on without it.');
  // A required one too: the warning names it, and the note follows.
  const both = { ...summary, missing: [{ header: 'authorization', path: '/rest/', optional: false }, ...summary.missing.slice(0, 1)] };
  assert.equal(capture.summaryLine(both), "Captured headers: a header the adapter needs never came: authorization under /rest/. The page's requests to app.example during the run, the adapter's own among them: 3 from the run's tab (a copy of yours, loaded again) (authorization, employeeid, rsafootprint), 0 from the site's workers. Also the page sent no rsafootprint under /sw/, which the adapter marks optional: it went on without it.");
  c.stop();
  // Asked again and answered, a header isn't missing any more.
  const again = capture.start(env, { headers: ['authorization'], hosts: ['app.example'] }, 4);
  const first = again.captured('authorization', ['app.example']);
  timers.shift()();
  assert.equal(await first, null);
  assert.deepEqual(again.summary().missing, [{ header: 'authorization', path: null, optional: false }]);
  send('/x', [bearer]);
  assert.equal(await again.captured('authorization', ['app.example']), 'Bearer SYNTHETIC-token');
  assert.equal(again.summary(), null);
  again.stop();
});

/** One of the browser's privacy settings, faked: its value and who holds it. */
function setting(value, levelOfControl = 'controllable_by_this_extension') {
  const s = {
    value,
    levelOfControl,
    original: value,
    get: async () => ({ value: s.value, levelOfControl: s.levelOfControl }),
    set: async ({ value: v }) => { s.value = v; s.levelOfControl = 'controlled_by_this_extension'; },
    clear: async () => { s.value = s.original; s.levelOfControl = levelOfControl; },
  };
  return s;
}

test("during a run WebRTC and the browser's preconnects are off, and come back after", async () => {
  for (const firefox of [false, true]) {
    const network = firefox
      ? { peerConnectionEnabled: setting(true), networkPredictionEnabled: setting(true) }
      : { webRTCIPHandlingPolicy: setting('default'), networkPredictionEnabled: setting(true) };
    const api = { privacy: { network } };
    const restore = await privacy.quiet(api, firefox);
    if (firefox) assert.equal(network.peerConnectionEnabled.value, false);
    else assert.equal(network.webRTCIPHandlingPolicy.value, 'disable_non_proxied_udp');
    assert.equal(network.networkPredictionEnabled.value, false);
    await restore();
    if (firefox) assert.equal(network.peerConnectionEnabled.value, true);
    else assert.equal(network.webRTCIPHandlingPolicy.value, 'default');
    assert.equal(network.networkPredictionEnabled.value, true);
  }
});

test('a setting already as safe is left alone; one another extension holds stops the run, giving back the rest', async () => {
  const already = { webRTCIPHandlingPolicy: setting('disable_non_proxied_udp', 'controlled_by_other_extensions'), networkPredictionEnabled: setting(false) };
  const restore = await privacy.quiet({ privacy: { network: already } }, false);
  assert.equal(already.networkPredictionEnabled.levelOfControl, 'controllable_by_this_extension', 'never set');
  await restore();
  const held = { peerConnectionEnabled: setting(true), networkPredictionEnabled: setting(true, 'controlled_by_other_extensions') };
  await assert.rejects(privacy.quiet({ privacy: { network: held } }, true), (e) => e.code === 'privacy_locked' && /networkPredictionEnabled/.test(e.message));
  assert.equal(held.peerConnectionEnabled.value, true, 'what it had set is back');
});

test('a background that stopped mid-run clears what it had set, and nothing else', async () => {
  const network = { webRTCIPHandlingPolicy: setting('default'), networkPredictionEnabled: setting(true, 'controlled_by_other_extensions') };
  await network.webRTCIPHandlingPolicy.set({ value: 'disable_non_proxied_udp' });
  network.networkPredictionEnabled.value = false;
  await privacy.clear({ privacy: { network } }, false);
  assert.equal(network.webRTCIPHandlingPolicy.value, 'default');
  assert.equal(network.networkPredictionEnabled.value, false);
});

test("Firefox: what each contacted https host's certificate is issued to, once a host, from the response the browser has (no request of its own)", async () => {
  const asked = [];
  const infos = {
    r1: { state: 'secure', certificates: [{ subject: 'CN=www.bank.example,O=Example Bank plc,L=London,C=GB' }] },
    r3: { state: 'secure', certificates: [{ subject: 'CN=cdn.example' }] },
  };
  const api = {
    declarativeNetRequest: dnr(),
    webRequest: {
      ...webRequest(),
      onResponseStarted: event(),
      onBeforeRedirect: event(),
      onHeadersReceived: event(),
      getSecurityInfo: async (requestId, options) => {
        asked.push([requestId, options]);
        if (requestId === 'r4') throw new Error('gone');
        return infos[requestId];
      },
    },
  };
  const seen = [];
  const record = { contacted: () => {}, blocked: () => {}, certificate: (...a) => seen.push(a) };
  const g = await guard.install({ api, runtime, firefox: true, extension: 'e', first: 0, sleep: async () => {}, record }, MANIFEST, [1]);
  await g.addTab(3);
  const [listener] = api.webRequest.onHeadersReceived.listeners;
  assert.deepEqual(await listener({ requestId: 'r1', url: 'https://bank.example/a', tabId: 3 }), {});
  // Once a host; never the person's tab, the cache, or http.
  assert.equal(listener({ requestId: 'r2', url: 'https://bank.example/b', tabId: 3 }), undefined);
  assert.equal(listener({ requestId: 'p', url: 'https://other.example/', tabId: 1 }), undefined);
  assert.equal(listener({ requestId: 'c', url: 'https://cached.example/', tabId: 3, fromCache: true }), undefined);
  assert.equal(listener({ requestId: 'h', url: 'http://plain.example/', tabId: 3 }), undefined);
  // A certificate naming no organisation (a DV one), and security info that failed: nothing said.
  assert.deepEqual(await listener({ requestId: 'r3', url: 'https://a.cdn.example/', tabId: 3 }), {});
  assert.deepEqual(await listener({ requestId: 'r4', url: 'https://auth.idp.example/', tabId: 3 }), {});
  assert.deepEqual(seen, [['bank.example', 'Example Bank plc']]);
  assert.deepEqual(asked.map((a) => a[0]), ['r1', 'r3', 'r4']);
  await g.remove();
  assert.equal(api.webRequest.onHeadersReceived.listeners.length, 0);
  // Chrome has no getSecurityInfo: nothing listens.
  const chrome = { declarativeNetRequest: dnr(), webRequest: { ...webRequest(), onResponseStarted: event(), onBeforeRedirect: event(), onHeadersReceived: event() } };
  await guard.install({ api: chrome, runtime, firefox: false, extension: 'e', first: 0, sleep: async () => {}, record }, MANIFEST, []);
  assert.equal(chrome.webRequest.onHeadersReceived.listeners.length, 0);
});

test("a certificate's organisation: from its subject (quoted, escaped), for a connection the browser trusts only", () => {
  assert.equal(guard.subjectOrganisation('CN=www.bank.example,O=Example Bank plc,C=GB'), 'Example Bank plc');
  assert.equal(guard.subjectOrganisation('CN=x, O="Bank, Trust & Co.", C=US'), 'Bank, Trust & Co.');
  assert.equal(guard.subjectOrganisation('CN=x,O=Bank\\, Inc.+OU=IT'), 'Bank, Inc.');
  assert.equal(guard.subjectOrganisation('cn=x,o = Lower Bank'), 'Lower Bank');
  assert.equal(guard.subjectOrganisation('CN=x,OU=Unit'), null);
  assert.equal(guard.subjectOrganisation('CN=x,O='), null);
  assert.equal(guard.subjectOrganisation('CN=x\\'), null);
  assert.equal(guard.subjectOrganisation(undefined), null);
  const info = (state, subject = 'CN=x,O=Example Bank plc') => ({ state, certificates: [{ subject }] });
  assert.equal(guard.certificateOrganisation(info('secure')), 'Example Bank plc');
  assert.equal(guard.certificateOrganisation(info('weak')), 'Example Bank plc');
  assert.equal(guard.certificateOrganisation(info('insecure')), null, 'a certificate the browser was told to accept says nothing');
  assert.equal(guard.certificateOrganisation(info('broken')), null);
  assert.equal(guard.certificateOrganisation({ state: 'secure', certificates: [] }), null);
  assert.equal(guard.certificateOrganisation({ state: 'secure' }), null);
  assert.equal(guard.certificateOrganisation(null), null);
});

test('a write the manifest knows the page sends is kept with its entry; a request redirected and blocked is its own', async () => {
  const api = { declarativeNetRequest: dnr(), webRequest: { ...webRequest(), onResponseStarted: event() } };
  const seen = [];
  const record = { contacted: () => {}, blocked: (...a) => seen.push(a) };
  const manifest = {
    ...MANIFEST,
    known_page_writes: [{ method: 'POST', url: 'https://bank.example/rb_{id}', note: 'The bank\'s synthetic beacon, not needed, blocked' }],
  };
  const g = await guard.install({ api, runtime, firefox: false, extension: 'e', first: 0, sleep: async () => {}, record }, manifest, []);
  await g.addTab(3);
  const [onError] = api.webRequest.onErrorOccurred.listeners;
  const [onRedirect] = api.webRequest.onBeforeRedirect.listeners;
  const blocked = (over) => onError({ error: 'net::ERR_BLOCKED_BY_CLIENT', timeStamp: 5_000, tabId: 3, ...over });
  blocked({ requestId: 'k', method: 'POST', url: 'https://bank.example/rb_7f?t=1' });
  blocked({ requestId: 'u', method: 'POST', url: 'https://bank.example/rb_7f/x' });
  // A read of the same URL is no write, and no known one.
  blocked({ requestId: 'g', method: 'GET', url: 'https://tracker.example/rb_1' });
  // The adapter's GET, redirected off its hosts: its hop's block is its own.
  onRedirect({ requestId: 'r', method: 'GET', url: 'https://bank.example/api/next', tabId: 3 });
  onRedirect({ requestId: 'r', method: 'GET', url: 'https://bank.example/api/hop', tabId: 3 });
  blocked({ requestId: 'r', method: 'GET', url: 'https://elsewhere.example/landing' });
  const known = { method: 'POST', url: 'https://bank.example/rb_{id}', note: 'The bank\'s synthetic beacon, not needed, blocked' };
  assert.deepEqual(seen, [
    ['bank.example', 'POST', 5_000, true, known, { path: '/rb_7f', query: true }],
    ['bank.example', 'POST', 5_000, true, undefined, { path: '/rb_7f/x', query: false }],
    ['tracker.example', 'GET', 5_000, false, undefined, undefined],
    ['elsewhere.example', 'GET', 5_000, false, undefined, undefined],
  ]);
  assert.deepEqual(g.blocked().slice(0, 2), [
    { host: 'bank.example', method: 'POST', at: '1970-01-01T00:00:05.000Z', write: true, known, path: '/rb_7f', query: true },
    { host: 'bank.example', method: 'POST', at: '1970-01-01T00:00:05.000Z', write: true, path: '/rb_7f/x', query: false },
  ]);
  assert.equal(g.blockedFor(3, 0, 'GET', 'https://bank.example/api/next'), true);
  assert.equal(g.blockedFor(3, 0, 'GET', 'https://elsewhere.example/landing'), false, 'by the request it started as');
  assert.equal(g.blockedHost(3, 0, 'GET', 'https://bank.example/api/next'), 'elsewhere.example', 'where its hop was blocked');
  assert.equal(g.blockedHost(3, 0, 'GET', 'https://tracker.example/rb_1'), 'tracker.example', 'a request blocked itself: its own host');
  assert.equal(g.blockedHost(3, 0, 'GET', 'https://elsewhere.example/landing'), null);
  await g.remove();
  assert.equal(api.webRequest.onBeforeRedirect.listeners.length, 0);
});

test('capture says whether a path holds a value it captured (ADR-1037): the value, its credential, either in base64 or base64url; short forms none', () => {
  const api = { webRequest: { onSendHeaders: event() } };
  const c = capture.start({ api, mv3: true, ms: () => 0, setTimeout: () => 0, clearTimeout: () => {} }, { headers: ['authorization', 'x-key'], hosts: ['api.store.example'] }, 4);
  assert.equal(c.holds('/accounts/SYNTHETIC-TOKEN-1'), false, 'nothing captured yet');
  const send = (headers) => api.webRequest.onSendHeaders.fire({ tabId: 4, url: 'https://api.store.example/me', requestHeaders: headers });
  send([{ name: 'Authorization', value: 'Bearer SYNTHETIC-TOKEN-1' }, { name: 'X-Key', value: 'short' }]);
  const b64 = Buffer.from('SYNTHETIC-TOKEN-1').toString('base64').replace(/=+$/, '');
  assert.deepEqual(capture.secretForms('Bearer SYNTHETIC-TOKEN-1'), ['bearer synthetic-token-1', Buffer.from('Bearer SYNTHETIC-TOKEN-1').toString('base64').replace(/=+$/, '').toLowerCase(), Buffer.from('Bearer SYNTHETIC-TOKEN-1').toString('base64url').toLowerCase(), 'synthetic-token-1', b64.toLowerCase(), Buffer.from('SYNTHETIC-TOKEN-1').toString('base64url').toLowerCase()]);
  assert.equal(c.holds('/accounts/synthetic-token-1/x'), true, 'the credential, case aside');
  assert.equal(c.holds(`/x/${b64}`), true, 'in base64');
  assert.equal(c.holds('/accounts/short'), false, 'shorter than MIN_SECRET: none');
  assert.equal(c.holds('/accounts/chq-1001'), false);
  assert.deepEqual(capture.secretForms('short'), [], `forms shorter than ${capture.MIN_SECRET}`);
  c.stop();
  assert.equal(c.holds('/accounts/synthetic-token-1'), false, 'dropped with the run');
});

test("the guard's only layers are DNR and webRequest: the extension sets no proxy or PAC, so a connection refused during a run is the browser's own network setup's, never the guard's", () => {
  for (const file of ['manifests/chrome.json', 'manifests/firefox.json']) {
    const m = JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
    assert.equal([...(m.permissions || []), ...(m.optional_permissions || [])].includes('proxy'), false, file);
  }
  for (const file of fs.readdirSync(path.join(ROOT, 'runner')).filter((f) => f.endsWith('.js'))) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'runner', file), 'utf8'), /\.proxy\.(?:settings|onRequest|register)|pacScript/, file);
  }
});

test("GitHub's API is the publishing page's alone: no adapter may name it, as a host or a third party (ADR-1182 decision 3)", () => {
  const registrable = (h) => getDomain(h, { allowPrivateDomains: true });
  assert.deepEqual(guard.RESERVED_HOSTS, ['api.github.com']);
  const said = (manifest) => guard.thirdPartyProblems({ hosts: [], ...manifest }, registrable).map((p) => p.at);
  assert.deepEqual(said({ hosts: ['bank.example', 'api.github.com'] }), ['hosts[1]']);
  assert.deepEqual(said({ hosts: [{ host: '*.github.com', purpose: 'x' }] }), ['hosts[0]']);
  assert.deepEqual(said({ hosts: ['github.com', 'raw.githubusercontent.com'] }), [], 'its other hosts are hosts as any');
  assert.deepEqual(said({ third_parties: [{ domain: 'api.github.com', purpose: 'x', may: ['reads'] }] }), ['third_parties[0].domain']);
  assert.match(guard.problemsText(guard.thirdPartyProblems({ hosts: ['api.github.com'] }, registrable)), /reached only by the publishing page, never by an adapter/);
});
