// SPDX-License-Identifier: AGPL-3.0-or-later
// The bundled Amazon stores', Costco and Loblaw adapters (ADR-1004) in both browsers, under
// the runner's guard, on their synthetic pages (adapters/<id>/pages) served
// for their own hosts by the local sites, which reach nothing outside this
// machine: each gives exactly what the harness gives (its expected.json),
// with the page's token from its storage (Costco) or the headers its own
// code sends the API (Loblaw), and the guard leaves only the declared reads.
// Loblaw's single-page app also loads its code from a host of its own the
// manifest doesn't declare (the live run of 2026-11-29: assets.loblaws.ca),
// which the guard lets through as the site's own files (ADR-1002 decision
// 29), with its reads there (decision 31), while an undeclared third party's
// script, a write to that host and a lookalike domain stay blocked. Its app
// also waits for its bot check's script (p11.techlab-cdn.com), a third party
// its manifest declares (decision 31, the user's decision of 2026-11-29):
// that host's scripts come, its fetches, writes and frames, its subdomains
// and lookalikes don't. Its app also needs its fonts' style sheet
// (fonts.googleapis.com, `may: ["styles"]`) and that style sheet's font
// (fonts.gstatic.com, `may: ["fonts"]`, Loblaw 1.0.5): it boots with them,
// and their other files and Google Tag Manager stay blocked. Its product
// pictures' host (dis-prod.assetful.loblaw.ca, `may: ["images"]`, Loblaw
// 1.0.11) serves its pictures, never a script or a read. A third party
// that may read is held by the guard itself, on a tab. AliExpress's orders
// page boots its app from two third parties its manifest declares (scripts
// only: assets.alicdn.com, assets.aliexpress-media.com with the site's
// security SDK), and the adapter asks that app's own client (page_script)
// for the orders: every request to acs.aliexpress.com is the page's, its
// one POST the declared read; an undeclared third party, a lookalike and a
// declared script host's fetch and write stay blocked. Its app may define
// that client only after the page loaded: the run waits for it (AliExpress
// 1.1.1; 1.1.0 ended such a run signed out, the operator's run of
// 2026-12-01). Costco runs in the person's own tab (Costco 1.0.4): its
// synthetic app, as the live one did in a copy of the tab (the operator's
// report of 2026-12-19), clears its token and goes to the home page when a
// second tab of it loads, so a copy ends signed out at once and the
// person's own tab reads.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, expectedOf, FIXTURES, readJson, runOn, settled, Site, suite } from './harness.mjs';
import { ROOT } from './extension.mjs';
import { STREAMS } from '../helpers/bundled.mjs';
import { action, exportAll } from './exporting.mjs';

/** Costco as it ran before 1.0.4: its code and manifest, in a copy of the person's tab. */
const COSTCO_COPY = 'test.costco-copy';

/**
 * Costco's synthetic app: a second tab of it (one that loaded before, as a
 * copy of the tab says) is signed out as it loads (its token gone from the
 * shared storage, the tab sent to the home page), and the first tab, still
 * signed in, writes its token back a while after (as the person's tab
 * showed a new one after the live run).
 */
const COSTCO_APP = `(() => {
  // A tab that says it loaded before (a copy of it, which brings its session storage, or a reload) is a second one.
  if (sessionStorage.getItem('costcoLoaded') === '1' && location.pathname !== '/') {
    localStorage.removeItem('idToken');
    location.replace('https://www.costco.ca/');
    return;
  }
  sessionStorage.setItem('costcoLoaded', '1');
  // Still signed in here: the token another tab dropped is written back a while after.
  window.addEventListener('storage', (event) => {
    if (event.key === 'idToken' && event.newValue === null && event.oldValue) setTimeout(() => localStorage.setItem('idToken', event.oldValue), 2000);
  });
})();`;

const STORES = {
  aliexpress: { clock: { now: Date.parse('2026-11-20T12:00:00Z') } },
  ...Object.fromEntries(['amazon-ca', 'amazon-com', 'amazon-com-au', 'amazon-de', 'amazon-fr', 'amazon-it'].map((id) => [id, { clock: { now: Date.parse('2026-11-20T12:00:00Z') } }])),
  costco: { clock: { now: Date.parse('2026-11-20T12:00:00Z') } },
  loblaw: {},
};

function store(id) {
  const dir = path.join(ROOT, 'adapters', id);
  const setup = readJson(path.join(dir, 'harness.json'));
  return { dir, setup, manifest: readJson(path.join(dir, 'adapter.json')), site: new Site(path.resolve(dir, setup.pages)), expected: readJson(path.join(dir, 'expected.json')) };
}

/** Loblaw's product pictures' host, a third party that may serve only images (Loblaw 1.0.11). */
const PICTURES = 'https://dis-prod.assetful.loblaw.ca';

/** Google Fonts' two hosts, as Loblaw's app loads them (ADR-1002 decision 31, amended 2026-11-29). */
const FONT_CSS = 'https://fonts.googleapis.com/css2?family=Synthetic';
const FONT = 'https://fonts.gstatic.com/s/synthetic/v1/f.woff2';

/**
 * Loblaw's synthetic app for `world`, in the run's tab only (the person's
 * tab loads the page first, without it), needing its fonts' style sheet:
 * it calls its API once that style sheet has loaded, and stops ("Loading
 * CSS chunk failed") when it can't; the style sheet names a font on the
 * other host. It also tries what neither host may (a script of the style
 * host's, a style sheet of the font host's) and Google Tag Manager, which
 * the manifest doesn't declare. `fonts`: whether the font host answers
 * here. Answers the store and a function that undoes it.
 */
function fontsApp(world, fonts) {
  const s = store('loblaw');
  const origin = new URL(s.setup.page.url).origin;
  const sent = s.setup.page.sent_headers;
  const page = (type, body) => ({ status: 200, type, body: Buffer.from(body) });
  world.sites.state.pages.set('https://assets.loblaws.ca/__test/fonts-app.js', page('text/javascript', [
    "const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = " + JSON.stringify(FONT_CSS) + ';',
    'l.onload = () => {',
    "  window.__ilcontoFonts = 'loaded';",
    // Its text in that font first (so the run sees the font's request end), then its API.
    "  document.fonts.load('16px Synthetic').catch(() => {}).then(() => new Promise((r) => setTimeout(r, 300))).then(() =>",
    `  fetch(${JSON.stringify(`https://${sent[0].host}/__test/ping`)}, { headers: ${JSON.stringify(Object.fromEntries(sent.map((h) => [h.name, h.value])))} }).catch(() => {}));`,
    '};',
    "l.onerror = () => { window.__ilcontoFonts = 'Loading CSS chunk 9999 failed'; };",
    'document.head.appendChild(l);',
  ].join('\n')));
  world.sites.state.pages.set(FONT_CSS, page('text/css', `@font-face { font-family: Synthetic; src: url(${FONT}) format('woff2'); } body { font-family: Synthetic; }`));
  // A font is fetched with CORS: its host allows any origin, as Google's does.
  world.sites.state.pages.set(FONT, { ...page('font/woff2', 'not a font'), headers: { 'access-control-allow-origin': '*' } });
  for (const url of ['https://fonts.googleapis.com/__test/x.js', 'https://www.googletagmanager.com/gtm.js']) world.sites.state.pages.set(url, page('text/javascript', ''));
  world.sites.state.pages.set('https://fonts.gstatic.com/__test/x.css', page('text/css', ''));
  let loads = 0;
  world.sites.state.inject = (url) => (url.origin === origin && (loads += 1) > 1 ? [
    '<script src="https://assets.loblaws.ca/__test/fonts-app.js"></script>',
    '<script src="https://fonts.googleapis.com/__test/x.js"></script>',
    '<link rel="stylesheet" href="https://fonts.gstatic.com/__test/x.css">',
    '<script src="https://www.googletagmanager.com/gtm.js"></script>',
  ].join('') : '');
  world.sites.state.hosts = new Set([...s.site.hosts(), 'assets.loblaws.ca', 'fonts.googleapis.com', 'www.googletagmanager.com', ...(fonts ? ['fonts.gstatic.com'] : [])]);
  return { s, undo: () => { world.sites.state.inject = null; world.sites.state.hosts = null; } };
}

/** The last run's card's row for `host` in its `list` box (`#be-activity-<list>`, on the adapter's Details page), waiting for it: its text, or null. */
async function popupRow(world, popup, list, host) {
  const row = () => world.browser.evaluate(popup, `(([...document.querySelectorAll(${JSON.stringify(`#be-activity-${list} li`)})].find((li) => li.firstElementChild && li.firstElementChild.textContent === ${JSON.stringify(host)})) || { textContent: null }).textContent`);
  return settled(row);
}

for (const name of BROWSERS) {
  describe(`the store adapters in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name, { variants: [{ from: 'costco', id: COSTCO_COPY, manifest: (m) => m }] });
    });
    after(() => world.close());

    test("costco runs in the person's own tab, where its token is; in a copy, Costco's app signs the copy out and the run ends signed out", async () => {
      const s = store('costco');
      assert.equal(readJson(path.join(s.dir, 'extension.json')).run_in, 'own_tab');
      const origin = new URL(s.setup.page.url).origin;
      world.sites.state.pages.set(`${origin}/__test/costco-app.js`, { status: 200, type: 'text/javascript', body: Buffer.from(COSTCO_APP) });
      world.sites.state.inject = (url) => (url.origin === origin ? '<script src="/__test/costco-app.js"></script>' : '');
      world.sites.state.hosts = new Set(s.site.hosts());
      const go = (id) => runOn(world, { site: s.site, url: s.setup.page.url, setup: s.setup.page, adapter: { kind: 'bundled', id }, since: s.setup.since, clock: STORES.costco.clock });
      try {
        const mine = await go(s.manifest.id);
        assert.deepEqual(expectedOf(mine), s.expected);
        assert.equal(mine.personUrl, s.setup.page.url, "the person's tab stays where it was");
        // As 1.0.3 ran: a copy, a second tab of the site, which its app signs out at once.
        const copy = await go(COSTCO_COPY);
        // Signed out, as the live run; or, where the copy went to the home page while the run went in
        // (Firefox), its page gone under it: either way the copy read nothing.
        const end = copy.result.outcome;
        assert.ok(end === 'signed_out' ? /sign in to costco\.ca/.test(copy.result.reason) : end === 'failed', JSON.stringify(copy.result));
        assert.deepEqual(copy.outputs.receipts || [], []);
      } finally {
        world.sites.state.inject = null;
        world.sites.state.hosts = null;
      }
    });

    test('the store adapters are X-4\'s (tests/helpers/bundled.mjs)', () => {
      assert.deepEqual(Object.keys(STORES).sort(), STREAMS.x4);
    });

    for (const [id, { clock }] of Object.entries(STORES)) {
      test(`${id} gives what the harness gives, reaching only its declared reads`, async () => {
        const s = store(id);
        const origin = new URL(s.setup.page.url).origin;
        // The page's own code calls its API with the headers capture_header reads, as it loads.
        const sent = s.setup.page.sent_headers || [];
        world.sites.state.pages.set(`${origin}/__test/app.js`, {
          status: 200,
          type: 'text/javascript',
          body: Buffer.from(sent.length === 0 ? '' : `fetch(${JSON.stringify(`https://${sent[0].host}/__test/ping`)}, { headers: ${JSON.stringify(Object.fromEntries(sent.map((h) => [h.name, h.value])))} }).catch(() => {});`),
        });
        world.sites.state.inject = (url) => (url.origin === origin ? '<script src="/__test/app.js"></script>' : '');
        world.sites.state.hosts = new Set(s.site.hosts());
        const from = world.sites.log.length;
        try {
          const report = await runOn(world, {
            site: s.site,
            url: s.setup.page.url,
            setup: s.setup.page,
            adapter: { kind: 'bundled', id: s.manifest.id },
            since: s.setup.since,
            clock,
          });
          assert.deepEqual(expectedOf(report), s.expected);
          assert.deepEqual(report.adapter, { kind: 'bundled', id: s.manifest.id, version: s.manifest.version });
          if (id === 'loblaw') {
            // Its log, where the person reads it: the run's card on its Details page, with "Copy log";
            // the fields its orders have when a gap remains (Loblaw 1.0.5) among its lines.
            const gap = report.logs.find((l) => l.includes("don't reach Loblaw's subtotal"));
            assert.match(gap, /their orders' fields: .*subTotal/);
            const details = await world.browser.page(`runner/adapter-details.html?id=${s.manifest.id}`);
            try {
              const lines = () => world.browser.evaluate(details, "JSON.stringify([...document.querySelectorAll('#be-activity-log-lines li')].map((li) => li.textContent))");
              let shown = [];
              await settled(async () => (shown = JSON.parse(await lines())).length > 0);
              assert.deepEqual(shown, report.logs);
              assert.equal(await world.browser.evaluate(details, "document.getElementById('be-activity-copy-log').textContent"), 'Copy log');
            } finally {
              await world.browser.closeTab(details);
            }
          }
          if (id.startsWith('amazon-')) {
            // Its order lists opened in the run's tab (Il Conto's ADR-1228): navigations, the site
            // answering a fetch of one without its orders' links; details and Your Payments fetched.
            const ours = world.sites.log.slice(from).filter((e) => e.url && !e.proxied && new URL(e.url).origin === origin);
            const lists = ours.filter((e) => new URL(e.url).pathname === '/your-orders/orders' && e.url.includes('timeFilter='));
            assert.ok(lists.length > 0);
            for (const e of lists) assert.equal(e.headers['sec-fetch-mode'], 'navigate', e.url);
            for (const e of ours.filter((x) => /order-details|yourpayments/.test(x.url))) assert.notEqual(e.headers['sec-fetch-mode'], 'navigate', e.url);
            const kinds = report.network.requests.map((r) => [r.kind, r.path]);
            assert.ok(kinds.some(([k, p]) => k === 'navigation' && p === '/your-orders/orders'), JSON.stringify(kinds));
            assert.ok(kinds.some(([k, p]) => k === 'fetch' && p === '/your-orders/order-details'), JSON.stringify(kinds));
            // The person's tab stays where it was: the run works in its own copy.
            assert.equal(report.personUrl, s.setup.page.url);
          }
          // A manifest's host is a name or `{ host, purpose }`; Amazon.ca reads its pages on the page's own host.
          const hosts = s.manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));
          const own = hosts.includes(new URL(origin).hostname);
          // The browser's own favicon request for a tab (Firefox's lands in the log at times) is no read of the adapter's.
          const browsers = (e) => new URL(e.url).pathname === '/favicon.ico' && e.method === 'GET';
          const apis = world.sites.log.slice(from).filter((e) => e.url && !e.proxied && !e.url.includes('/__test/') && !browsers(e) && (own || new URL(e.url).origin !== origin));
          assert.ok(apis.length > 0);
          // The third parties the site can't run without: GETs of what each may only (ADR-1002 decision 31).
          const parties = (s.manifest.third_parties || []).map((p) => p.domain);
          const party = (host) => parties.some((d) => (d.startsWith('*.') ? host.endsWith(d.slice(1)) : host === d));
          for (const e of apis) {
            const url = new URL(e.url);
            if (party(url.hostname) && e.method === 'GET') continue;
            assert.ok(hosts.includes(url.hostname), e.url);
            assert.ok(['GET', 'OPTIONS'].includes(e.method) || (s.manifest.writes || []).some((w) => w.url === `${url.origin}${url.pathname}`), `${e.method} ${e.url}`);
          }
        } finally {
          world.sites.state.inject = null;
          world.sites.state.hosts = null;
        }
      });
    }

    test("Loblaw's app calls its API from a blob worker, as the live page does (2026-11-29): its headers are captured all the same and the run gives what the harness gives", async () => {
      const s = store('loblaw');
      const origin = new URL(s.setup.page.url).origin;
      const sent = s.setup.page.sent_headers;
      // The page's code starts a worker from a blob of its own, and the worker calls the API with the headers.
      const call = `fetch(${JSON.stringify(`https://${sent[0].host}/__test/ping`)}, { headers: ${JSON.stringify(Object.fromEntries(sent.map((h) => [h.name, h.value])))} }).catch(() => {});`;
      world.sites.state.pages.set(`${origin}/__test/worker-app.js`, {
        status: 200,
        type: 'text/javascript',
        body: Buffer.from(`window.__ilcontoWorker = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(call)}], { type: 'text/javascript' })));`),
      });
      world.sites.state.inject = (url) => (url.origin === origin ? '<script src="/__test/worker-app.js"></script>' : '');
      world.sites.state.hosts = new Set(s.site.hosts());
      const from = world.sites.log.length;
      try {
        const report = await runOn(world, { site: s.site, url: s.setup.page.url, setup: s.setup.page, adapter: { kind: 'bundled', id: s.manifest.id }, since: s.setup.since });
        const pinged = world.sites.log.slice(from).filter((e) => e.url && !e.proxied && e.method === 'GET' && e.url.endsWith('/__test/ping'));
        assert.ok(pinged.length > 0, 'the worker called the API');
        assert.equal(pinged[0].headers.authorization, sent[0].value);
        assert.deepEqual(expectedOf(report), s.expected, JSON.stringify([report.result, report.logs]));
      } finally {
        world.sites.state.inject = null;
        world.sites.state.hosts = null;
      }
    });

    test("AliExpress's orders page boots its app from its declared third parties' scripts and the run goes through the page's own client; an undeclared third party, a lookalike and a declared host's write stay blocked; its fetch, which it may, passes", async () => {
      const s = store('aliexpress');
      const origin = new URL(s.setup.page.url).origin;
      // A declared host's script that tries a fetch, which AliExpress's CDNs may (1.1.2), and a write, which no third party may;
      // an undeclared third party's and a lookalike's. Never cached, so the run's copy of the
      // person's tab asks for them again (Firefox's copy would take them from its cache).
      const fresh = (type, body) => ({ status: 200, type, body: Buffer.from(body), headers: { 'cache-control': 'no-store' } });
      world.sites.state.pages.set(s.setup.page.url, fresh('text/html', fs.readFileSync(path.join(s.site.dir, 'index.html'))));
      world.sites.state.pages.set('https://assets.alicdn.com/__test/probe.js', fresh('text/javascript', [
        "fetch('https://assets.alicdn.com/__test/read', { mode: 'no-cors' }).catch(() => {});",
        "fetch('https://assets.alicdn.com/__test/collect', { method: 'POST', mode: 'no-cors', body: 'x' }).catch(() => {});",
      ].join('\n')));
      for (const url of ['https://assets.alicdn.com/__test/read', 'https://assets.alicdn.com/__test/collect', 'https://tags.undeclared.example/__test/tag.js', 'https://assets.alicdn.com.evil.example/__test/x.js']) {
        world.sites.state.pages.set(url, fresh('text/javascript', ''));
      }
      world.sites.state.inject = (url) => (url.origin === origin ? [
        '<script src="https://assets.alicdn.com/__test/probe.js"></script>',
        '<script src="https://tags.undeclared.example/__test/tag.js"></script>',
        '<script src="https://assets.alicdn.com.evil.example/__test/x.js"></script>',
      ].join('') : '');
      world.sites.state.hosts = new Set(s.site.hosts());
      world.sites.state.site = s.site;
      // The person's tab, which the guard leaves alone, loads the page first: what it asks isn't the run's.
      const before = world.sites.log.length;
      const tab = await world.browser.open(s.setup.page.url);
      try {
        const found = await world.browser.send({ ilcontoTest: 'tab', prefix: s.setup.page.url });
        // Its probe's fetch and write reach the server too, as nothing holds them, but a load doesn't
        // wait for them: they can come after it, and would be taken for the run's. Both first, so
        // whatever comes after the run starts is the run's own.
        const probed = () => new Set(world.sites.log.slice(before).filter((e) => e.url && !e.proxied && /^https:\/\/assets\.alicdn\.com\/__test\/(?:read|collect)$/.test(e.url)).map((e) => `${e.method} ${e.url}`));
        await settled(() => probed().size >= 2);
        assert.deepEqual([...probed()].sort(), ['GET https://assets.alicdn.com/__test/read', 'POST https://assets.alicdn.com/__test/collect'], "the person's tab is left alone");
        const from = world.sites.log.length;
        const ran = await world.browser.send({ ilcontoTest: 'run', tabId: found.value, adapter: { kind: 'bundled', id: s.manifest.id }, since: s.setup.since, clock: STORES.aliexpress.clock });
        assert.ok(ran.ok, ran.error);
        const report = ran.value;
        // The app booted from its third parties' scripts, and its client read every order.
        assert.deepEqual(expectedOf(report), s.expected, JSON.stringify(report.result));
        const reached = (test) => world.sites.log.slice(from).filter((e) => e.url && !e.proxied && test(new URL(e.url)));
        const seen = (host) => [...new Set(reached((u) => u.hostname === host).map((e) => `${e.method} ${new URL(e.url).pathname}`))].sort();
        // Of the declared hosts only what they may came (the app's and the SDK's may come
        // from the browser's cache, as the person's tab loaded them): the probe and its fetch, never its write.
        const app = ['GET /g/ae-fe/order-list/app.js', 'GET /g/ae-fe/sec/lzd_sec.js'];
        assert.deepEqual(seen('assets.alicdn.com').filter((r) => !app.includes(r)), ['GET /__test/probe.js', 'GET /__test/read']);
        assert.deepEqual(seen('assets.aliexpress-media.com').filter((r) => !app.includes(r)), []);
        const contacted = new Set(report.network.contacted.map((c) => c.host));
        for (const host of ['assets.alicdn.com', 'assets.aliexpress-media.com', 'acs.aliexpress.com']) assert.ok(contacted.has(host), `${host}: ${[...contacted].join()}`);
        assert.deepEqual(reached((u) => ['tags.undeclared.example', 'assets.alicdn.com.evil.example'].includes(u.hostname)), []);
        // Every request to the API is the page's own client's (from the page's origin), its only POST the list's next page.
        const api = reached((u) => u.hostname === 'acs.aliexpress.com');
        assert.deepEqual(api.map((e) => `${e.method} ${new URL(e.url).pathname}`), [
          'GET /h5/mtop.aliexpress.trade.buyer.order.list/1.0/',
          'POST /h5/mtop.aliexpress.trade.buyer.order.list/1.0/',
          'POST /h5/mtop.aliexpress.trade.buyer.order.list/1.0/',
          ...Array(6).fill('GET /h5/mtop.aliexpress.trade.buyer.order.detail/1.0/'),
        ]);
        for (const e of api) assert.equal(e.headers.origin, origin, e.url);
        const blocked = new Set(report.notice.blocked.map((b) => b.host));
        // Its write never reached the server (above); the notice names the hosts blocked outright.
        for (const host of ['tags.undeclared.example', 'assets.alicdn.com.evil.example']) assert.ok(blocked.has(host), `${host}: ${[...blocked].join()}`);
        assert.deepEqual(report.network.third_parties, s.manifest.third_parties.map((p) => ({ ...p, may: p.may ?? ['scripts'] })));
      } finally {
        await world.browser.closeTab(tab);
        for (const url of [s.setup.page.url, 'https://assets.alicdn.com/__test/probe.js']) world.sites.state.pages.delete(url);
        world.sites.state.inject = null;
        world.sites.state.hosts = null;
      }
    });

    test("AliExpress's page defines its own client (lib.mtop) a second after it loaded: the run's tab, a fresh load, waits for it and reads every order, never ending signed out", async () => {
      const s = store('aliexpress');
      // The app, never cached, so the run's copy of the person's tab boots it again, late.
      const app = 'https://assets.alicdn.com/g/ae-fe/order-list/app.js';
      world.sites.state.pages.set(app, { status: 200, type: 'text/javascript', body: fs.readFileSync(path.join(s.site.dir, 'changed', 'app.after-load.js')), headers: { 'cache-control': 'no-store' } });
      world.sites.state.hosts = new Set(s.site.hosts());
      try {
        const report = await runOn(world, { site: s.site, url: s.setup.page.url, adapter: { kind: 'bundled', id: s.manifest.id }, since: s.setup.since, clock: STORES.aliexpress.clock });
        assert.deepEqual(expectedOf(report), s.expected, JSON.stringify([report.result, report.logs]));
        assert.ok(report.logs.some((l) => /^AliExpress: the page's own client came \d+(\.\d+)? s after the run began$/.test(l)), JSON.stringify(report.logs));
      } finally {
        world.sites.state.pages.delete(app);
        world.sites.state.hosts = null;
      }
    });

    test("Loblaw's app boots from its own domain's files and reads, and its API call is captured; an undeclared third party, a write there and a lookalike stay blocked", async () => {
      const s = store('loblaw');
      const origin = new URL(s.setup.page.url).origin;
      const sent = s.setup.page.sent_headers;
      const page = (type, body) => ({ status: 200, type, body: Buffer.from(body) });
      const APP = 'https://assets.loblaws.ca/__test/app.js';
      // The app's code, style sheet, font and image on hosts under loblaws.ca the manifest doesn't declare.
      world.sites.state.pages.set(APP, page('text/javascript', [
        `fetch(${JSON.stringify(`https://${sent[0].host}/__test/ping`)}, { headers: ${JSON.stringify(Object.fromEntries(sent.map((h) => [h.name, h.value])))} }).catch(() => {});`,
        // A read of that host by fetch: since decision 31, let through; a write there stays blocked.
        "fetch('https://assets.loblaws.ca/__test/api', { mode: 'no-cors' }).catch(() => {});",
        "fetch('https://assets.loblaws.ca/__test/write', { method: 'POST', mode: 'no-cors', body: 'x' }).catch(() => {});",
        `fetch('${PICTURES}/__test/read', { mode: 'no-cors' }).catch(() => {});`,
      ].join('\n')));
      world.sites.state.pages.set('https://assets.loblaws.ca/__test/api', page('application/json', '{}'));
      world.sites.state.pages.set('https://assets.loblaws.ca/__test/write', page('application/json', '{}'));
      world.sites.state.pages.set('https://assets.loblaws.ca/__test/app.css', page('text/css', "@font-face { font-family: Synthetic; src: url(https://assets.loblaws.ca/__test/font.woff2); } body { font-family: Synthetic; }"));
      world.sites.state.pages.set('https://assets.loblaws.ca/__test/font.woff2', page('font/woff2', 'not a font'));
      world.sites.state.pages.set('https://assets.shop.loblaws.ca/__test/logo.svg', page('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'));
      // Its product pictures' host, a third party that may serve only its images (Loblaw 1.0.11):
      // a product's picture comes, a script and a read of that host stay blocked.
      world.sites.state.pages.set(`${PICTURES}/__test/product.svg`, page('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'));
      world.sites.state.pages.set(`${PICTURES}/__test/x.js`, page('text/javascript', ''));
      world.sites.state.pages.set(`${PICTURES}/__test/read`, page('application/json', '{}'));
      // A third party its manifest doesn't declare, and a lookalike domain's script.
      world.sites.state.pages.set('https://tags.undeclared.example/__test/tag.js', page('text/javascript', ''));
      world.sites.state.pages.set('https://loblaws.ca.evil.example/__test/x.js', page('text/javascript', ''));
      // Only in the run's tab: the person's tab, which the guard leaves alone, loads the page first, without the app.
      let loads = 0;
      world.sites.state.inject = (url) => (url.origin === origin && (loads += 1) > 1 ? [
        '<link rel="stylesheet" href="https://assets.loblaws.ca/__test/app.css">',
        `<script src="${APP}"></script>`,
        '<script src="https://tags.undeclared.example/__test/tag.js"></script>',
        '<script src="https://loblaws.ca.evil.example/__test/x.js"></script>',
        '<img src="https://assets.shop.loblaws.ca/__test/logo.svg" alt="">',
        `<img src="${PICTURES}/__test/product.svg" alt="">`,
        `<script src="${PICTURES}/__test/x.js"></script>`,
      ].join('') : '');
      world.sites.state.hosts = new Set([...s.site.hosts(), 'assets.loblaws.ca', 'assets.shop.loblaws.ca', new URL(PICTURES).hostname]);
      const from = world.sites.log.length;
      try {
        const report = await runOn(world, { site: s.site, url: s.setup.page.url, setup: s.setup.page, adapter: { kind: 'bundled', id: s.manifest.id }, since: s.setup.since });
        // The app booted from its own domain's files and called its API: the headers were captured.
        assert.deepEqual(expectedOf(report), s.expected, JSON.stringify(report.result));
        const reached = (test) => world.sites.log.slice(from).filter((e) => e.url && !e.proxied && test(new URL(e.url)));
        const paths = (host) => [...new Set(reached((u) => u.hostname === host).map((e) => new URL(e.url).pathname))].sort();
        assert.deepEqual(paths('assets.loblaws.ca'), ['/__test/api', '/__test/app.css', '/__test/app.js', '/__test/font.woff2']);
        assert.deepEqual(paths('assets.shop.loblaws.ca'), ['/__test/logo.svg']);
        assert.deepEqual(paths(new URL(PICTURES).hostname), ['/__test/product.svg'], 'its pictures only');
        assert.deepEqual(reached((u) => ['tags.undeclared.example', 'loblaws.ca.evil.example'].includes(u.hostname)), []);
        // The notice names what stayed blocked: the undeclared third party and the lookalike.
        const blocked = new Set(report.notice.blocked.map((b) => b.host));
        for (const host of ['tags.undeclared.example', 'loblaws.ca.evil.example', new URL(PICTURES).hostname]) assert.ok(blocked.has(host), `${host}: ${[...blocked].join()}`);
        assert.equal(blocked.has('assets.shop.loblaws.ca'), false, 'its files came, nothing of it was blocked');
        // The run's domains: the files' hosts contacted, said as the site's own files.
        const contacted = new Set(report.network.contacted.map((c) => c.host));
        assert.ok(contacted.has('assets.loblaws.ca') && contacted.has('assets.shop.loblaws.ca'), [...contacted].join());
        assert.deepEqual(report.network.own_domains.sort(), ['atlanticsuperstore.ca', 'dominionstores.ca', 'fortinos.ca', 'independentcitymarket.ca', 'loblaws.ca', 'maxi.ca', 'nofrills.ca', 'pcexpress.ca', 'provigo.ca', 'realcanadiansuperstore.ca', 'valumart.ca', 'wholesaleclub.ca', 'yourindependentgrocer.ca', 'zehrs.ca']);
        const popup = await world.browser.page(`runner/adapter-details.html?id=${s.manifest.id}`);
        try {
          const row = (host) => world.browser.evaluate(popup, `[...document.querySelectorAll('#be-activity-contacted li')].map((li) => li.textContent).find((t) => t.startsWith(${JSON.stringify(host)})) || null`);
          const line = await settled(() => row('assets.shop.loblaws.ca'));
          assert.match(line || '', /The site's own files \(loblaws\.ca\)/);
          // Said once: by the shared line, from the report Il Conto gets, which says `own_files`.
          assert.equal(line.split("The site's own files").length, 2, line);
          const sent = await world.browser.evaluate(popup, `IlContoActivity.report(${JSON.stringify(report.network)}).contacted.filter((c) => c.host.startsWith('assets.')).map((c) => [c.host, c.what]).sort()`);
          assert.deepEqual(sent, [
            ['assets.loblaws.ca', { kind: 'own_files', domain: 'loblaws.ca' }],
            ['assets.shop.loblaws.ca', { kind: 'own_files', domain: 'loblaws.ca' }],
          ]);
        } finally {
          await world.browser.closeTab(popup);
        }
      } finally {
        world.sites.state.inject = null;
        world.sites.state.hosts = null;
      }
    });

    test("Loblaw's app waits for its bot check's script, a third party its manifest declares, before it calls its API: it boots and is captured; the bot check's fetches, writes and frames, its subdomains, lookalikes and undeclared third parties stay blocked", async () => {
      const s = store('loblaw');
      const origin = new URL(s.setup.page.url).origin;
      const sent = s.setup.page.sent_headers;
      const page = (type, body) => ({ status: 200, type, body: Buffer.from(body) });
      const BOT = 'https://p11.techlab-cdn.com/__test/bot.js';
      // The bot check: says the page is checked, then tries what a declared script host may not.
      world.sites.state.pages.set(BOT, page('text/javascript', [
        'window.__ilcontoBotChecked = true;',
        "fetch('https://p11.techlab-cdn.com/__test/read', { mode: 'no-cors' }).catch(() => {});",
        "fetch('https://p11.techlab-cdn.com/__test/collect', { method: 'POST', mode: 'no-cors', body: 'x' }).catch(() => {});",
        "{ const f = document.createElement('iframe'); f.src = 'https://cdn.cookielaw.org/__test/frame.html'; document.documentElement.appendChild(f); }",
      ].join('\n')));
      // The app, from the site's own asset host, calls its API only once the bot check has run.
      world.sites.state.pages.set('https://assets.loblaws.ca/__test/waits.js', page('text/javascript',
        `const go = () => (window.__ilcontoBotChecked ? fetch(${JSON.stringify(`https://${sent[0].host}/__test/ping`)}, { headers: ${JSON.stringify(Object.fromEntries(sent.map((h) => [h.name, h.value])))} }).catch(() => {}) : setTimeout(go, 50)); go();`));
      world.sites.state.pages.set('https://cdn.cookielaw.org/__test/banner.js', page('text/javascript', ''));
      for (const url of ['https://p11.techlab-cdn.com/__test/read', 'https://p11.techlab-cdn.com/__test/collect', 'https://cdn.cookielaw.org/__test/frame.html',
        'https://x.p11.techlab-cdn.com/__test/x.js', 'https://p11.techlab-cdn.com.evil.example/__test/x.js', 'https://tags.undeclared.example/__test/tag.js']) {
        world.sites.state.pages.set(url, page(url.endsWith('.html') ? 'text/html' : 'text/javascript', ''));
      }
      let loads = 0;
      world.sites.state.inject = (url) => (url.origin === origin && (loads += 1) > 1 ? [
        '<script src="https://assets.loblaws.ca/__test/waits.js"></script>',
        `<script src="${BOT}" async></script>`,
        '<script src="https://cdn.cookielaw.org/__test/banner.js"></script>',
        '<script src="https://x.p11.techlab-cdn.com/__test/x.js"></script>',
        '<script src="https://p11.techlab-cdn.com.evil.example/__test/x.js"></script>',
        '<script src="https://tags.undeclared.example/__test/tag.js"></script>',
      ].join('') : '');
      world.sites.state.hosts = new Set([...s.site.hosts(), 'assets.loblaws.ca', 'p11.techlab-cdn.com', 'x.p11.techlab-cdn.com', 'cdn.cookielaw.org']);
      const from = world.sites.log.length;
      try {
        const report = await runOn(world, { site: s.site, url: s.setup.page.url, setup: s.setup.page, adapter: { kind: 'bundled', id: s.manifest.id }, since: s.setup.since });
        // The app booted once its bot check ran, and called its API: the headers were captured.
        assert.deepEqual(expectedOf(report), s.expected, JSON.stringify(report.result));
        const reached = (test) => world.sites.log.slice(from).filter((e) => e.url && !e.proxied && test(new URL(e.url)));
        // Each page load asks again (the run's copy, then the capture's reload).
        const seen = (host) => [...new Set(reached((u) => u.hostname === host).map((e) => `${e.method} ${new URL(e.url).pathname}`))].sort();
        // Only the declared third parties' scripts came: no fetch, write or frame of theirs.
        assert.deepEqual(seen('p11.techlab-cdn.com'), ['GET /__test/bot.js']);
        assert.deepEqual(seen('cdn.cookielaw.org'), ['GET /__test/banner.js']);
        // A subdomain of a declared host, a lookalike and an undeclared third party: nothing.
        assert.deepEqual(reached((u) => ['x.p11.techlab-cdn.com', 'p11.techlab-cdn.com.evil.example', 'tags.undeclared.example'].includes(u.hostname)), []);
        const blocked = new Set(report.notice.blocked.map((b) => b.host));
        for (const host of ['x.p11.techlab-cdn.com', 'p11.techlab-cdn.com.evil.example', 'tags.undeclared.example', 'p11.techlab-cdn.com']) {
          assert.ok(blocked.has(host), `${host}: ${[...blocked].join()}`);
        }
        // The run's domains: the bot check contacted, said as allowed by the adapter, with its purpose.
        assert.ok(report.network.contacted.some((c) => c.host === 'p11.techlab-cdn.com'), JSON.stringify(report.network.contacted));
        assert.deepEqual(report.network.third_parties, [
          { domain: 'p11.techlab-cdn.com', purpose: "the site's bot check", may: ['scripts'] },
          { domain: 'cdn.cookielaw.org', purpose: "the site's consent banner", may: ['scripts'] },
          { domain: 'fonts.googleapis.com', purpose: "the site's fonts", may: ['styles'] },
          { domain: 'fonts.gstatic.com', purpose: "the site's fonts", may: ['fonts'] },
          { domain: '*.pcid.ca', purpose: "PC iD, Loblaw's own sign-in for all its banners, where the orders page sends you to sign in", may: ['reads'] },
          { domain: '*.online-metrix.net', purpose: "ThreatMetrix (LexisNexis Risk Solutions), the anti-fraud check of your device that PC iD's sign-in runs", may: ['scripts'] },
          { domain: 'dis-prod.assetful.loblaw.ca', purpose: "Loblaw's own host of the site's product pictures", may: ['images'] },
        ]);
        const popup = await world.browser.page(`runner/adapter-details.html?id=${s.manifest.id}`);
        try {
          const row = (list, host) => world.browser.evaluate(popup, `(([...document.querySelectorAll(${JSON.stringify(`#be-activity-${list} li`)})].find((li) => li.firstElementChild && li.firstElementChild.textContent === ${JSON.stringify(host)})) || { textContent: null }).textContent`);
          const line = await settled(() => row('contacted', 'p11.techlab-cdn.com'));
          assert.match(line || '', /Allowed by the site script: the site's bot check/);
          assert.match(await row('blocked', 'p11.techlab-cdn.com') || '', /Allowed by the site script: the site's bot check \(its scripts only; the rest stays blocked\)/);
        } finally {
          await world.browser.closeTab(popup);
        }
        // Its Details page lists both, with why and what they may.
        const details = await world.browser.page(`runner/adapter-details.html?id=${s.manifest.id}`);
        try {
          let parties = '';
          await settled(async () => (parties = await world.browser.evaluate(details, "document.getElementById('be-parties').textContent")).includes('assetful.loblaw.ca'));
          assert.equal(parties, "p11.techlab-cdn.com Allowed by the site script: the site's bot check. Its scripts only.cdn.cookielaw.org Allowed by the site script: the site's consent banner. Its scripts only."
            + "fonts.googleapis.com Allowed by the site script: the site's fonts. Its style sheets only.fonts.gstatic.com Allowed by the site script: the site's fonts. Its fonts only."
            + "*.pcid.ca Allowed by the site script: PC iD, Loblaw's own sign-in for all its banners, where the orders page sends you to sign in. Its reads (fetch, XHR) only. Any host under pcid.ca."
            + "*.online-metrix.net Allowed by the site script: ThreatMetrix (LexisNexis Risk Solutions), the anti-fraud check of your device that PC iD's sign-in runs. Its scripts only. Any host under online-metrix.net."
            + "dis-prod.assetful.loblaw.ca Allowed by the site script: Loblaw's own host of the site's product pictures. Its pictures only.");
        } finally {
          await world.browser.closeTab(details);
        }
      } finally {
        world.sites.state.inject = null;
        world.sites.state.hosts = null;
      }
    });

    test("Loblaw's app needs its fonts' style sheet (fonts.googleapis.com, styles only) and that style sheet's font (fonts.gstatic.com, fonts only): it boots and is captured; their other files and Google Tag Manager stay blocked", async () => {
      const { s, undo } = fontsApp(world, true);
      const from = world.sites.log.length;
      try {
        const report = await runOn(world, { site: s.site, url: s.setup.page.url, setup: s.setup.page, adapter: { kind: 'bundled', id: s.manifest.id }, since: s.setup.since });
        // The style sheet loaded, so the app called its API: the headers were captured.
        assert.deepEqual(expectedOf(report), s.expected, JSON.stringify(report.result));
        const reached = (test) => world.sites.log.slice(from).filter((e) => e.url && !e.proxied && test(new URL(e.url)));
        const seen = (host) => [...new Set(reached((u) => u.hostname === host).map((e) => `${e.method} ${new URL(e.url).pathname}`))].sort();
        assert.deepEqual(seen('fonts.googleapis.com'), ['GET /css2']);
        assert.deepEqual(seen('fonts.gstatic.com'), ['GET /s/synthetic/v1/f.woff2']);
        assert.deepEqual(seen('www.googletagmanager.com'), []);
        const blocked = new Set(report.notice.blocked.map((b) => b.host));
        for (const host of ['fonts.googleapis.com', 'fonts.gstatic.com', 'www.googletagmanager.com']) assert.ok(blocked.has(host), `${host}: ${[...blocked].join()}`);
        // The run's domains: the style host contacted, said as allowed by the adapter, and what
        // of each stayed blocked. (The synthetic font isn't one: the browsers leave a font they
        // can't decode out of the page's timing, so only the sites' log shows it came.)
        const popup = await world.browser.page(`runner/adapter-details.html?id=${s.manifest.id}`);
        try {
          assert.match(await popupRow(world, popup, 'contacted', 'fonts.googleapis.com') || '', /Allowed by the site script: the site's fonts/);
          assert.match(await popupRow(world, popup, 'blocked', 'fonts.googleapis.com') || '', /Allowed by the site script: the site's fonts \(its style sheets only; the rest stays blocked\)/);
          assert.match(await popupRow(world, popup, 'blocked', 'fonts.gstatic.com') || '', /Allowed by the site script: the site's fonts \(its fonts only; the rest stays blocked\)/);
        } finally {
          await world.browser.closeTab(popup);
        }
      } finally {
        undo();
      }
    });

    test("a third party that may read, or load style sheets or fonts (decision 31's `may`), gets only those through, the guard on a tab; one that may only load scripts doesn't; none takes a write, and a lookalike matches none", async () => {
      const PAGE = 'https://www.shop.example/__test/reads.html';
      const page = (type, body) => ({ status: 200, type, body: Buffer.from(body) });
      world.sites.state.pages.set(PAGE, page('text/html', '<!doctype html><html><head><title>Reads</title></head><body>Reads</body></html>'));
      for (const url of ['https://scripts.vendor.example/__test/r', 'https://api.reader.example/__test/r', 'https://api.reader.example/__test/w', 'https://api.reader.example.evil.example/__test/r']) {
        world.sites.state.pages.set(url, page('application/json', '{}'));
      }
      for (const url of ['https://scripts.vendor.example/__test/s.js', 'https://api.reader.example/__test/s.js', 'https://undeclared.example/__test/s.js', 'https://styles.fonts.example/__test/s.js']) {
        world.sites.state.pages.set(url, page('text/javascript', ''));
      }
      // A font service's style sheet (styles only) naming a font on another host (fonts only), as Google Fonts' two hosts do.
      world.sites.state.pages.set('https://styles.fonts.example/__test/css', page('text/css', "@font-face { font-family: Synthetic; src: url(https://files.fonts.example/__test/f.woff2); } body { font-family: Synthetic; }"));
      world.sites.state.pages.set('https://files.fonts.example/__test/f.woff2', page('font/woff2', 'not a font'));
      world.sites.state.pages.set('https://files.fonts.example/__test/other.css', page('text/css', ''));
      const manifest = {
        institutions: [{ name: 'Shop', domain: 'shop.example' }],
        hosts: ['www.shop.example'],
        third_parties: [
          { domain: 'scripts.vendor.example', purpose: 'a synthetic script host' },
          { domain: 'api.reader.example', purpose: 'a synthetic reader', may: ['scripts', 'reads'] },
          { domain: 'styles.fonts.example', purpose: "the site's fonts", may: ['styles'] },
          { domain: 'files.fonts.example', purpose: "the site's fonts", may: ['fonts'] },
        ],
      };
      const tab = await world.browser.open(PAGE);
      try {
        const found = await world.browser.send({ ilcontoTest: 'tab', prefix: PAGE });
        const on = await world.browser.send({ ilcontoTest: 'guard-on', manifest, tabId: found.value });
        assert.deepEqual(on.value.map((p) => [p.host, p.may]), [['scripts.vendor.example', ['scripts']], ['api.reader.example', ['scripts', 'reads']], ['styles.fonts.example', ['styles']], ['files.fonts.example', ['fonts']]]);
        const from = world.sites.log.length;
        const said = JSON.parse(await world.browser.evaluate(tab, `(async () => {
          const r = {};
          const sent = async (k, url, init) => { try { await fetch(url, { mode: 'no-cors', cache: 'no-store', ...init }); r[k] = 'answered'; } catch { r[k] = 'blocked'; } };
          const loaded = (k, src) => new Promise((done) => { const s = document.createElement('script'); s.src = src; s.onload = () => { r[k] = 'loaded'; done(); }; s.onerror = () => { r[k] = 'blocked'; done(); }; document.head.appendChild(s); });
          await sent('scriptsHostRead', 'https://scripts.vendor.example/__test/r');
          await sent('read', 'https://api.reader.example/__test/r');
          await sent('write', 'https://api.reader.example/__test/w', { method: 'POST', body: 'x' });
          await sent('lookalike', 'https://api.reader.example.evil.example/__test/r');
          await loaded('script', 'https://scripts.vendor.example/__test/s.js');
          await loaded('readerScript', 'https://api.reader.example/__test/s.js');
          await loaded('undeclared', 'https://undeclared.example/__test/s.js');
          await loaded('styleHostScript', 'https://styles.fonts.example/__test/s.js');
          const linked = (k, href) => new Promise((done) => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; l.onload = () => { r[k] = 'loaded'; done(); }; l.onerror = () => { r[k] = 'blocked'; done(); }; document.head.appendChild(l); });
          await linked('styles', 'https://styles.fonts.example/__test/css');
          await linked('fontHostStyles', 'https://files.fonts.example/__test/other.css');
          await document.fonts.load('16px Synthetic').catch(() => {});
          await new Promise((done) => setTimeout(done, 300));
          await sent('fontHostRead', 'https://files.fonts.example/__test/f.woff2');
          return JSON.stringify(r);
        })()`));
        assert.deepEqual(said, {
          scriptsHostRead: 'blocked', read: 'answered', write: 'blocked', lookalike: 'blocked',
          script: 'loaded', readerScript: 'loaded', undeclared: 'blocked',
          styleHostScript: 'blocked', styles: 'loaded', fontHostStyles: 'blocked', fontHostRead: 'blocked',
        });
        const reached = world.sites.log.slice(from).filter((e) => e.url && !e.proxied).map((e) => `${e.method} ${e.url}`).sort();
        assert.deepEqual(reached, [
          'GET https://api.reader.example/__test/r',
          'GET https://api.reader.example/__test/s.js',
          'GET https://files.fonts.example/__test/f.woff2',
          'GET https://scripts.vendor.example/__test/s.js',
          'GET https://styles.fonts.example/__test/css',
        ]);
      } finally {
        await world.browser.send({ ilcontoTest: 'guard-off' });
        await world.browser.closeTab(tab);
      }
    });

    test("Export all, as live: the person's only Loblaw tab, signed in on its order history, copied; the copy loads again under the capture and its app calls the API late; the person's tab left as it is", async () => {
      const s = store('loblaw');
      const PAGE = 'https://www.loblaws.ca/en/account/order-history';
      const sent = s.setup.page.sent_headers;
      const page = (type, body) => ({ status: 200, type, body: Buffer.from(body) });
      world.sites.state.pages.set(PAGE, page('text/html', '<!doctype html><html><head><title>Order history</title></head><body>Orders</body></html>'));
      // The app, from the site's own asset host, signs its API calls a while after the page loaded.
      world.sites.state.pages.set('https://assets.loblaws.ca/__test/spa.js', page('text/javascript',
        `setTimeout(() => fetch(${JSON.stringify(`https://${sent[0].host}/pcx-bff/api/v1/ecommerce/v2/loblaw/customers/orders`)}, { headers: ${JSON.stringify(Object.fromEntries(sent.map((h) => [h.name, h.value])))} }).catch(() => {}), 1500);`));
      world.sites.state.inject = (url) => (url.href === PAGE ? '<script src="https://assets.loblaws.ca/__test/spa.js"></script>' : '');
      world.sites.state.hosts = new Set([...s.site.hosts(), 'assets.loblaws.ca']);
      world.sites.state.site = s.site;
      const k = `bundled:${s.manifest.id}`;
      await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: s.manifest.id }, url: PAGE, from: s.setup.since });
      const tab = await world.browser.open(PAGE);
      try {
        await world.browser.evaluate(tab, "(() => { window.__ilcontoTestKept = 'still here'; return true; })()");
        const from = world.sites.log.length;
        const done = await exportAll(world, { ilconto: false, files: true, keys: [k] });
        assert.equal(done.results[0].status, 'complete', JSON.stringify(done.results[0]));
        // The page loaded again (in the copy: the person's tab wasn't), and its late API call came with the headers.
        const reached = world.sites.log.slice(from).filter((e) => e.url && !e.proxied);
        assert.ok(reached.some((e) => e.url === PAGE), 'the copy loaded the page again');
        const call = reached.find((e) => e.method === 'GET' && e.url.endsWith('/customers/orders'));
        assert.equal(call.headers.authorization, sent[0].value);
        const left = await world.browser.evaluate(tab, 'JSON.stringify({ href: location.href, kept: window.__ilcontoTestKept || null })');
        assert.deepEqual(JSON.parse(left), { href: PAGE, kept: 'still here' });
      } finally {
        await world.browser.closeTab(tab);
        await action(world, { action: 'export-source-remove', key: k }).catch(() => {});
        world.sites.state.inject = null;
        world.sites.state.hosts = null;
      }
    });

    test('no rule of the guard is left once the runs end', async () => {
      const rules = await world.browser.send({ ilcontoTest: 'rules' });
      assert.deepEqual(rules.value, []);
    });
  });
}

// A request the guard lets through that the person's network refuses
// (ADR-1002 decision 31, amended 2026-11-29: the live run's
// `net::ERR_CONNECTION_REFUSED`) is said "refused by your network", never
// blocked or contacted. Chromium reaches the refusing hosts directly, at a
// closed port of this computer (net::ERR_CONNECTION_REFUSED); Firefox
// through the tests' proxy, which refuses them as a person's proxy can
// (NS_ERROR_PROXY_FORBIDDEN). Nothing leaves this machine. The extension
// hears of a request only where it may see its host (webRequest): in these
// tests the synthetic `.example` hosts, not Google's font host.
const REFUSING = ['api.refused.example', 'styles.refused.example', 'fonts.gstatic.com'];
for (const name of BROWSERS) {
  describe(`hosts the network refuses, in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name, { args: [`--proxy-bypass-list=${REFUSING.join(';')}`, `--host-resolver-rules=${REFUSING.map((h) => `MAP ${h} 127.0.0.1:9`).join(', ')}`] });
      for (const host of REFUSING) world.sites.state.refused.add(host);
    });
    after(() => world.close());

    test('a declared host and a third party that refuse the connection: said refused by your network, neither contacted nor blocked; what the guard blocked stays blocked', async () => {
      const bank = new Site(path.join(FIXTURES, 'crates/plugin-sdk/examples/example-site/pages'));
      const from = world.sites.log.length;
      const report = await runOn(world, { site: bank, url: 'https://bank.example/accounts', adapter: { kind: 'bundled', id: 'test.refused' } });
      assert.deepEqual(JSON.parse(report.logs.at(-1)), { read: 'failed', styles: 'failed', script: 'failed' });
      assert.deepEqual(world.sites.log.slice(from).filter((e) => e.url && !e.proxied && REFUSING.includes(new URL(e.url).hostname)), []);
      assert.deepEqual(report.network.network_refused.map((e) => [e.host, e.reads, e.writes]).sort(), [['api.refused.example', 1, 0], ['styles.refused.example', 1, 0]]);
      assert.equal(report.network.contacted.some((e) => REFUSING.includes(e.host)), false);
      // The third party's script, which it may not load: the guard's, blocked.
      assert.deepEqual(report.network.blocked.filter((e) => REFUSING.includes(e.host)).map((e) => [e.host, e.reads]), [['styles.refused.example', 1]]);
      const popup = await world.browser.page('runner/adapter-details.html?id=test.refused');
      try {
        assert.match(await popupRow(world, popup, 'refused-network', 'api.refused.example') || '', /^api\.refused\.examplerefused by your networkOne of Test Refused's sites/);
        assert.match(await popupRow(world, popup, 'refused-network', 'styles.refused.example') || '', /^styles\.refused\.examplerefused by your networkAllowed by the site script: a synthetic style host/);
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-activity-refused-network-title').textContent"), 'Refused by your network (2)');
        assert.match(await world.browser.evaluate(popup, "document.getElementById('be-activity-summary').textContent"), / · 2 refused by your network/);
      } finally {
        await world.browser.closeTab(popup);
      }
    });

    test("Loblaw's font host refuses the connection: the app boots and is captured all the same", async () => {
      const { s, undo } = fontsApp(world, false);
      const from = world.sites.log.length;
      try {
        const report = await runOn(world, { site: s.site, url: s.setup.page.url, setup: s.setup.page, adapter: { kind: 'bundled', id: s.manifest.id }, since: s.setup.since });
        // A font that never came breaks nothing: the style sheet loaded, the app called its API.
        assert.deepEqual(expectedOf(report), s.expected, JSON.stringify(report.result));
        const reached = (host) => world.sites.log.slice(from).filter((e) => e.url && !e.proxied && new URL(e.url).hostname === host);
        assert.deepEqual(reached('fonts.gstatic.com'), []);
        assert.ok(reached('fonts.googleapis.com').length > 0);
      } finally {
        undo();
      }
    });
  });
}
