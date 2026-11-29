// SPDX-License-Identifier: AGPL-3.0-or-later
// The bundled Costco and Loblaw adapters (ADR-1004) in both browsers, under
// the runner's guard, on their synthetic pages (adapters/<id>/pages) served
// for their own hosts by the local sites, which reach nothing outside this
// machine: each gives exactly what the harness gives (its expected.json),
// with the page's token from its storage (Costco) or the headers its own
// code sends the API (Loblaw), and the guard leaves only the declared reads.
// Loblaw's single-page app also loads its code from a host of its own the
// manifest doesn't declare (the live run of 2026-11-29: assets.loblaws.ca),
// which the guard lets through as the site's own files (ADR-1002 decision
// 29), while a third party's script, a fetch to that host and a lookalike
// domain stay blocked.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, expectedOf, readJson, runOn, Site, suite } from './harness.mjs';
import { ROOT } from './extension.mjs';
import { STREAMS } from '../helpers/bundled.mjs';
import { action, exportAll } from './exporting.mjs';

const STORES = {
  costco: { clock: { now: Date.parse('2026-11-20T12:00:00Z') } },
  loblaw: {},
};

function store(id) {
  const dir = path.join(ROOT, 'adapters', id);
  const setup = readJson(path.join(dir, 'harness.json'));
  return { dir, setup, manifest: readJson(path.join(dir, 'adapter.json')), site: new Site(path.resolve(dir, setup.pages)), expected: readJson(path.join(dir, 'expected.json')) };
}

for (const name of BROWSERS) {
  describe(`the store adapters in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
    });
    after(() => world.close());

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
          const apis = world.sites.log.slice(from).filter((e) => e.url && !e.proxied && !e.url.includes('/__test/') && new URL(e.url).origin !== origin);
          assert.ok(apis.length > 0);
          for (const e of apis) {
            const url = new URL(e.url);
            assert.ok(s.manifest.hosts.includes(url.hostname), e.url);
            assert.ok(['GET', 'OPTIONS'].includes(e.method) || (s.manifest.writes || []).some((w) => w.url === `${url.origin}${url.pathname}`), `${e.method} ${e.url}`);
          }
        } finally {
          world.sites.state.inject = null;
          world.sites.state.hosts = null;
        }
      });
    }

    test("Loblaw's app boots from its own domain's files, and its API call is captured; a third party, a fetch there and a lookalike stay blocked", async () => {
      const s = store('loblaw');
      const origin = new URL(s.setup.page.url).origin;
      const sent = s.setup.page.sent_headers;
      const page = (type, body) => ({ status: 200, type, body: Buffer.from(body) });
      const APP = 'https://assets.loblaws.ca/__test/app.js';
      // The app's code, style sheet, font and image on hosts under loblaws.ca the manifest doesn't declare.
      world.sites.state.pages.set(APP, page('text/javascript', [
        `fetch(${JSON.stringify(`https://${sent[0].host}/__test/ping`)}, { headers: ${JSON.stringify(Object.fromEntries(sent.map((h) => [h.name, h.value])))} }).catch(() => {});`,
        // A read of that host by fetch: not a file, blocked.
        "fetch('https://assets.loblaws.ca/__test/api').catch(() => {});",
      ].join('\n')));
      world.sites.state.pages.set('https://assets.loblaws.ca/__test/app.css', page('text/css', "@font-face { font-family: Synthetic; src: url(https://assets.loblaws.ca/__test/font.woff2); } body { font-family: Synthetic; }"));
      world.sites.state.pages.set('https://assets.loblaws.ca/__test/font.woff2', page('font/woff2', 'not a font'));
      world.sites.state.pages.set('https://assets.shop.loblaws.ca/__test/logo.svg', page('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'));
      // A third party's script, and a lookalike domain's.
      world.sites.state.pages.set('https://cdn.cookielaw.org/__test/banner.js', page('text/javascript', ''));
      world.sites.state.pages.set('https://loblaws.ca.evil.example/__test/x.js', page('text/javascript', ''));
      // Only in the run's tab: the person's tab, which the guard leaves alone, loads the page first, without the app.
      let loads = 0;
      world.sites.state.inject = (url) => (url.origin === origin && (loads += 1) > 1 ? [
        '<link rel="stylesheet" href="https://assets.loblaws.ca/__test/app.css">',
        `<script src="${APP}"></script>`,
        '<script src="https://cdn.cookielaw.org/__test/banner.js"></script>',
        '<script src="https://loblaws.ca.evil.example/__test/x.js"></script>',
        '<img src="https://assets.shop.loblaws.ca/__test/logo.svg" alt="">',
      ].join('') : '');
      world.sites.state.hosts = new Set([...s.site.hosts(), 'assets.loblaws.ca', 'assets.shop.loblaws.ca', 'cdn.cookielaw.org']);
      const from = world.sites.log.length;
      try {
        const report = await runOn(world, { site: s.site, url: s.setup.page.url, setup: s.setup.page, adapter: { kind: 'bundled', id: s.manifest.id }, since: s.setup.since });
        // The app booted from its own domain's files and called its API: the headers were captured.
        assert.deepEqual(expectedOf(report), s.expected, JSON.stringify(report.result));
        const reached = (test) => world.sites.log.slice(from).filter((e) => e.url && !e.proxied && test(new URL(e.url)));
        const paths = (host) => [...new Set(reached((u) => u.hostname === host).map((e) => new URL(e.url).pathname))].sort();
        assert.deepEqual(paths('assets.loblaws.ca'), ['/__test/app.css', '/__test/app.js', '/__test/font.woff2']);
        assert.deepEqual(paths('assets.shop.loblaws.ca'), ['/__test/logo.svg']);
        assert.deepEqual(reached((u) => ['cdn.cookielaw.org', 'loblaws.ca.evil.example'].includes(u.hostname)), []);
        // The notice names what stayed blocked: the third party, the lookalike, and the fetch to the files' host.
        const blocked = new Set(report.notice.blocked.map((b) => b.host));
        for (const host of ['cdn.cookielaw.org', 'loblaws.ca.evil.example', 'assets.loblaws.ca']) assert.ok(blocked.has(host), `${host}: ${[...blocked].join()}`);
        assert.equal(blocked.has('assets.shop.loblaws.ca'), false, 'its files came, nothing of it was blocked');
        // The run's domains: the files' hosts contacted, said as the site's own files.
        const contacted = new Set(report.network.contacted.map((c) => c.host));
        assert.ok(contacted.has('assets.loblaws.ca') && contacted.has('assets.shop.loblaws.ca'), [...contacted].join());
        assert.deepEqual(report.network.own_domains.sort(), ['atlanticsuperstore.ca', 'dominionstores.ca', 'fortinos.ca', 'independentcitymarket.ca', 'loblaws.ca', 'maxi.ca', 'nofrills.ca', 'pcexpress.ca', 'provigo.ca', 'realcanadiansuperstore.ca', 'valumart.ca', 'wholesaleclub.ca', 'yourindependentgrocer.ca', 'zehrs.ca']);
        const popup = await world.browser.page('runner/popup.html');
        try {
          const row = (host) => world.browser.evaluate(popup, `[...document.querySelectorAll('#be-activity-contacted li')].map((li) => li.textContent).find((t) => t.startsWith(${JSON.stringify(host)})) || null`);
          let line = null;
          for (let i = 0; i < 50 && line === null; i += 1) {
            line = await row('assets.shop.loblaws.ca');
            if (line === null) await new Promise((r) => setTimeout(r, 100));
          }
          assert.match(line || '', /The site's own files \(loblaws\.ca\)/);
        } finally {
          await world.browser.closeTab(popup);
        }
      } finally {
        world.sites.state.inject = null;
        world.sites.state.hosts = null;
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
