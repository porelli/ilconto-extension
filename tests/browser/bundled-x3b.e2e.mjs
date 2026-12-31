// SPDX-License-Identifier: AGPL-3.0-or-later
// X-3b's bundled adapters (adapters/<name>/, ADR-1003, tests/helpers/bundled.mjs) in both browsers: each,
// run by the extension on its synthetic pages (served for its own hosts by
// the local proxy, never reached), gives exactly what its harness run gives
// (its expected.json, tests/adapters-x3b.test.mjs); and during its run the
// guard holds the page to its manifest: page code sending to a host it
// doesn't declare, or a POST it doesn't declare, reaches nothing, is in the
// run's notice (a write with its path), and the run goes on (ADR-1002
// decisions 26 and 27). ING and Vanguard run in the person's own tab
// (ADR-1002 decisions 32 and 37), each shown against a run in a copy of it,
// as they ran before 1.0.2 (the operator's report of 2026-12-19): ING's
// synthetic app keeps its session in the page's memory only, so a copy
// starts at its sign-in; Vanguard's renews its tokens through Okta's host
// (identity.vanguard.com.au) in a copy, which the guard blocks.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, expectedOf, runOn, Site, suite } from './harness.mjs';
import { ROOT } from './extension.mjs';
import { STREAMS } from '../helpers/bundled.mjs';

const ADAPTERS = path.join(ROOT, 'adapters');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const js = (source) => ({ status: 200, type: 'text/javascript', body: Buffer.from(source) });

const bundled = STREAMS.x3b.map((name) => {
  const dir = path.join(ADAPTERS, name);
  const setup = readJson(path.join(dir, 'harness.json'));
  // Where it runs (its extension.json, ADR-1002 decision 32): the person's own tab, or a copy.
  const extension = path.join(dir, 'extension.json');
  const ownTab = fs.existsSync(extension) && readJson(extension).run_in === 'own_tab';
  return { name, dir, manifest: readJson(path.join(dir, 'adapter.json')), setup, expected: readJson(path.join(dir, 'expected.json')), site: new Site(path.resolve(dir, setup.pages)), ownTab };
}).sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
const byName = (name) => bundled.find((a) => a.name === name);

/** ING and Vanguard as they ran before 1.0.2: their code and manifests, in a copy of the person's tab. */
const ING_COPY = 'test.ing-au-copy';
const VANGUARD_COPY = 'test.vanguard-au-copy';

/** A POST ING's signed-out page sends as it starts (as its GetPublicToggleFeatures): no read the adapter needs, never declared. */
const ING_SIGNED_OUT_POST = 'https://www.ing.com.au/api/SYNTHETIC/GetPublicToggleFeatures';

/**
 * ING's synthetic app with its session in the page's memory only: the first
 * document of a tab is signed in (its token on <ing-globals>, its key store),
 * and a document that loads after it (a copy of the tab, which brings its
 * session storage, or the page loaded again) starts at ING's sign-in with
 * nothing in memory, as the live copy did.
 */
const ING_APP = `(function () {
  if (sessionStorage.getItem('ingSynthetic') === '1') {
    document.title = 'Log in to ING (SYNTHETIC)';
    fetch(${JSON.stringify(ING_SIGNED_OUT_POST)}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(function () {});
    return;
  }
  sessionStorage.setItem('ingSynthetic', '1');
  var globals = document.createElement('ing-globals');
  globals.client = { token: 'ing.SYNTHETIC-token-2b7e41f09c3d' };
  document.documentElement.appendChild(globals);
  var store = document.createElement('ing-key-store');
  store.signMessage = function (message) {
    var sum = 7;
    for (var i = 0; i < message.length; i += 1) sum = (sum * 31 + message.charCodeAt(i)) % 4294967291;
    return 'ing.SYNTHETIC-signature-' + sum.toString(16);
  };
  document.documentElement.appendChild(store);
})();`;

/** Okta's host, where Vanguard's app renews its tokens: not one of the adapter's hosts. */
const OKTA_HOST = 'identity.vanguard.com.au';

/**
 * Vanguard's synthetic app: signed in, its calls carry its headers every
 * 300 ms. A document that loads after the tab's first (a copy, which brings
 * its session storage and so the Okta client's saved transaction) renews its
 * tokens first, through Okta's host, as the live copy did three times.
 */
const vanguardApp = (headers) => `(() => {
  if (sessionStorage.getItem('okta-transaction-storage') !== null) {
    console.warn('[okta-auth-sdk] WARN: a saved auth transaction exists in storage (SYNTHETIC)');
    location.replace(${JSON.stringify(`https://${OKTA_HOST}/oauth2/SYNTHETIC/v1/authorize?prompt=none&redirect_uri=${encodeURIComponent('https://www.vanguard.com.au/personal/vanguardonline/implicit/callback')}`)});
    return;
  }
  sessionStorage.setItem('okta-transaction-storage', '{"SYNTHETIC":true}');
  setInterval(() => {
${headers.map((h) => `    fetch(${JSON.stringify(`https://${h.host}/__synthetic/ping`)}, { headers: { ${JSON.stringify(h.name)}: ${JSON.stringify(h.value)} } }).catch(() => {});`).join('\n')}
  }, 300);
})();`;

/** A manifest's host patterns, without their purposes (a host may be `{host, purpose}`, ADR-1009). */
const hostNames = (manifest) => manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));

/** Scripts from the site itself only (no eval, no inline script), its APIs on its own hosts. */
const strict = (hosts) => `default-src 'self' ${hosts.map((h) => `https://${h}`).join(' ')}; script-src 'self'; object-src 'none'`;

for (const name of BROWSERS) {
  describe(`X-3b's bundled adapters in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name, { variants: [{ from: 'ing-au', id: ING_COPY, manifest: (m) => m }, { from: 'vanguard-au', id: VANGUARD_COPY, manifest: (m) => m }] });
    });
    after(() => world.close());

    for (const a of bundled) {
      const { id, version } = a.manifest;
      const hosts = hostNames(a.manifest);
      const page = new URL(a.setup.page.url);
      const clock = { now: Date.parse(`${a.setup.today}T12:00:00Z`) };

      /** Serves the adapter's site, with test scripts in its pages. */
      const serve = (scripts) => {
        const { state } = world.sites;
        state.hosts = new Set(hosts);
        state.csp = strict(hosts);
        for (const [file, source] of Object.entries(scripts)) state.pages.set(`${page.origin}/__test/${file}`, js(source));
        const tags = Object.keys(scripts).map((file) => `<script src="/__test/${file}"></script>`).join('');
        state.inject = (url) => (url.origin === page.origin ? tags : '');
      };
      const reset = () => {
        Object.assign(world.sites.state, { hosts: new Set(), csp: null, inject: null });
      };
      // The page's own code sends the headers capture_header reads a second
      // after the page loaded, as a single-page app signs its API calls once
      // it has started: the capture waits for them (ADR-1003).
      // In the person's own tab (ADR-1002 decision 32) nothing loads again: the capture waits for
      // the app's next calls, which go on as the person uses it.
      const pings = (a.setup.page.sent_headers || []).map((h) => `fetch(${JSON.stringify(`https://${h.host}/__synthetic/ping`)}, { headers: { ${JSON.stringify(h.name)}: ${JSON.stringify(h.value)} } }).catch(() => {});`).join('\n');
      const app = pings === '' ? '' : a.ownTab ? `setInterval(() => {\n${pings}\n}, 300);` : `addEventListener('load', () => setTimeout(() => {\n${pings}\n}, 1000));`;
      /** Runs `code` in the run's tab only: a copy loads with the flag; the person's own tab once the run's strip is in it. */
      const inRunTab = (code) => (a.ownTab
        ? `(() => {
  let did = false;
  const once = () => {
    if (did || document.querySelector('[data-ilconto-sign-in]') === null) return;
    did = true;
    ${code}
  };
  new MutationObserver(once).observe(document.documentElement, { childList: true, subtree: true });
})();`
        : `if (sessionStorage.getItem('__ilconto_leak') === '1') {\n${code}\n}`);

      test(`${id} gives what its harness gives`, async () => {
        serve({ 'app.js': app });
        try {
          const report = await runOn(world, { site: a.site, url: page.href, setup: a.setup.page, adapter: { kind: 'bundled', id }, since: a.setup.since, clock });
          assert.deepEqual(expectedOf(report), a.expected);
          assert.deepEqual(report.adapter, { kind: 'bundled', id, version });
          assert.equal(report.notice, null);
        } finally {
          reset();
        }
      });

      test(`${id}: page code past its manifest reaches nothing, is in the notice with its write's path, and the run goes on`, async () => {
        // Only in the run's tab: the person's tab loads before the flag is set.
        const leak = inRunTab(`fetch('https://tracker.test/pixel?id=1').catch(() => {});
  fetch('https://${hosts[0]}/__synthetic/transfer', { method: 'POST', body: 'to=elsewhere' }).catch(() => {});`);
        serve({ 'app.js': app, 'leak.js': leak });
        // A page whose policy lets it reach the tracker: the guard, not the page, stops it.
        world.sites.state.csp = strict([...hosts, 'tracker.test']);
        const from = world.sites.log.length;
        try {
          const setup = { ...a.setup.page, session_storage: { ...(a.setup.page.session_storage || {}), __ilconto_leak: '1' } };
          const report = await runOn(world, { site: a.site, url: page.href, setup, adapter: { kind: 'bundled', id }, since: a.setup.since, clock });
          // The page's own write stays blocked and stops nothing (the user's decision of 2026-11-29).
          assert.deepEqual(expectedOf(report), a.expected);
          assert.equal(report.notice.write, false);
          assert.deepEqual(report.notice.page_writes, [`POST ${hosts[0]}/__synthetic/transfer`]);
          const blocked = report.notice.blocked.map((b) => b.host);
          for (const host of ['tracker.test', hosts[0]]) assert.ok(blocked.includes(host), `${host} in ${blocked.join()}`);
          assert.doesNotMatch(JSON.stringify(report.notice), /elsewhere|pixel\?id/, 'no query or body in the notice');
          const log = world.sites.log.slice(from);
          assert.deepEqual(log.filter((e) => e.connect === 'tracker.test'), [], 'no connection to the undeclared host');
          assert.deepEqual(log.filter((e) => e.url && !e.proxied && new URL(e.url).pathname === '/__synthetic/transfer'), [], 'the undeclared POST reached nothing');
        } finally {
          reset();
        }
      });

      // ADR-1009: a write narrowed to named calls takes no other in Firefox,
      // which sees bodies and headers; Chrome's guard sees neither and holds
      // the page's own requests to the write's URL only (the adapter's own
      // calls are held to them by ctx.fetch in both).
      const narrowed = (a.manifest.writes || []).find((w) => w.aura_actions || w.server_actions);
      if (narrowed) {
        test(`${id}: page code's call its narrowed write doesn't name is blocked in Firefox, held to the URL in Chrome`, async () => {
          const init = narrowed.aura_actions
            ? { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `message=${encodeURIComponent(JSON.stringify({ actions: [{ descriptor: 'aura://RecordUiController/ACTION$deleteRecord', params: {} }] }))}` }
            : { method: 'POST', headers: { 'next-action': 'f'.repeat(40) }, body: '[]' };
          const other = inRunTab(`fetch(${JSON.stringify(`${narrowed.url}?__synthetic=other-call`)}, ${JSON.stringify(init)}).catch(() => {});`);
          serve({ 'app.js': app, 'other.js': other });
          const from = world.sites.log.length;
          try {
            const setup = { ...a.setup.page, session_storage: { ...(a.setup.page.session_storage || {}), __ilconto_leak: '1' } };
            const report = await runOn(world, { site: a.site, url: page.href, setup, adapter: { kind: 'bundled', id }, since: a.setup.since, clock });
            const reached = world.sites.log.slice(from).filter((e) => e.url && !e.proxied && new URL(e.url).search.includes('other-call'));
            if (name === 'firefox') {
              // The page's own call is blocked, listed with its path ("with a query"), and stops nothing.
              assert.deepEqual(expectedOf(report), a.expected);
              assert.equal(report.notice.write, false);
              assert.deepEqual(report.notice.page_writes, [`POST ${new URL(narrowed.url).host}${new URL(narrowed.url).pathname} with a query`]);
              assert.deepEqual(reached, [], 'the call reached nothing');
            } else {
              assert.ok(reached.length >= 1, "Chrome can't see the call: the URL is the write's");
              assert.deepEqual(expectedOf(report), a.expected);
            }
          } finally {
            reset();
          }
        });
      }
    }

    /** A run of `a`'s adapter, or the one under `id`, on its pages, with `scripts` in them; the site's `extra` hosts served too. */
    async function runWith(a, id, { app, pages = {}, extra = [] }) {
      const page = new URL(a.setup.page.url);
      const { state } = world.sites;
      state.hosts = new Set([...hostNames(a.manifest), ...extra]);
      for (const [url, source] of Object.entries(pages)) state.pages.set(url, js(source));
      if (app !== undefined) {
        state.pages.set(`${page.origin}/__test/app.js`, js(app));
        state.inject = (url) => (url.origin === page.origin ? '<script src="/__test/app.js"></script>' : '');
      }
      try {
        return await runOn(world, { site: a.site, url: page.href, setup: a.setup.page, adapter: { kind: 'bundled', id }, since: a.setup.since, clock: { now: Date.parse(`${a.setup.today}T12:00:00Z`) } });
      } finally {
        for (const url of Object.keys(pages)) state.pages.delete(url);
        state.pages.delete(`${page.origin}/__test/app.js`);
        Object.assign(state, { hosts: new Set(), csp: null, inject: null });
      }
    }

    test("ing-au runs in the person's own tab, where its session is in the page's memory; a copy starts at ING's sign-in and ends signed out", async () => {
      const a = byName('ing-au');
      assert.equal(a.ownTab, true, 'ing-au says run_in own_tab');
      const pages = { 'https://www.ing.com.au/__synthetic/app.js': ING_APP };
      const mine = await runWith(a, a.manifest.id, { pages });
      assert.deepEqual(expectedOf(mine), a.expected);
      assert.equal(mine.notice, null, "the person's page, already started, sends nothing the guard holds");
      assert.equal(mine.personUrl, a.setup.page.url, "the person's tab stays where it was");
      // As 1.0.1 ran: a copy of the tab, a new document with nothing in its memory.
      const copy = await runWith(a, ING_COPY, { pages });
      assert.deepEqual([copy.result.outcome, copy.result.reason], ['signed_out', 'the ING page holds no session']);
      assert.deepEqual(copy.outputs, {}, 'nothing read');
      // The signed-out page's own POST is blocked as a page write; never declared, as no run needs it.
      assert.ok(copy.notice.page_writes.includes(`POST www.ing.com.au${new URL(ING_SIGNED_OUT_POST).pathname}`), JSON.stringify(copy.notice));
      assert.ok(!a.manifest.writes.some((w) => /GetPublicToggleFeatures|LoggingProxy/.test(w.url)), 'neither of the signed-out page\'s POSTs is declared');
    });

    test("vanguard-au runs in the person's own tab with the headers of its app's next call; in a copy its app renews through Okta's host, which the guard blocks", async () => {
      const a = byName('vanguard-au');
      assert.equal(a.ownTab, true, 'vanguard-au says run_in own_tab');
      assert.ok(!hostNames(a.manifest).includes(OKTA_HOST) && !(a.manifest.third_parties || []).some((p) => p.domain.endsWith('vanguard.com.au')), 'the adapter never reaches the identity host');
      const app = vanguardApp(a.setup.page.sent_headers);
      // Okta's host is served (a round trip back to the app), so only the guard keeps the run from it.
      const from = world.sites.log.length;
      const mine = await runWith(a, a.manifest.id, { app, extra: [OKTA_HOST] });
      assert.deepEqual(expectedOf(mine), a.expected);
      assert.equal(mine.personUrl, a.setup.page.url, "the person's tab stays where it was, never loaded again");
      // As 1.0.1 ran: a copy of the tab, whose app renews its tokens through Okta first.
      const copy = await runWith(a, VANGUARD_COPY, { app, extra: [OKTA_HOST] });
      assert.equal(copy.result.outcome, 'signed_out', JSON.stringify(copy.result));
      // Chrome names where the site sent the copy, as the live run said. Firefox's webRequest doesn't
      // hear of a host the extension may not reach (Known limits): there the copy sent no sign-in.
      assert.match(copy.result.reason, name === 'chromium'
        ? /^the site sent you to identity\.vanguard\.com\.au, which Test: Vanguard Australia, before its fix doesn't reach/
        : /^Vanguard Online sent no sign-in while the run went on/);
      assert.deepEqual(copy.outputs, {}, 'nothing read');
      const okta = world.sites.log.slice(from).filter((e) => e.connect === OKTA_HOST || (e.url && new URL(e.url).hostname === OKTA_HOST));
      assert.deepEqual(okta, [], 'nothing reached Okta\'s host');
    });

    /**
     * A run of Bitstamp in the person's own tab (its `run_in: own_tab`): each request of
     * its web history goes to `security(url)` (a security page's path, Bitstamp's redirect
     * there), or answers its data when that says null: the site's own, or `answers`'s (by
     * URL) when given; `asked` when each was asked.
     */
    async function bitstampRun(security, answers = null) {
      const a = byName('bitstamp');
      const { state } = world.sites;
      const windows = answers === null ? a.site.routes.filter((r) => r.url.pathname.endsWith('/history-transactions/')).map((r) => r.url) : Object.keys(answers).map((href) => new URL(href));
      state.hosts = new Set(hostNames(a.manifest));
      const asked = [];
      for (const url of windows) {
        state.pages.set(url.href, () => {
          asked.push(Date.now());
          const to = security(url);
          if (to !== null) return { status: 302, type: 'text/plain', headers: { location: `https://www.bitstamp.net${to}` }, body: Buffer.alloc(0) };
          return answers === null ? a.site.respond('GET', url, '', undefined) : { status: 200, type: 'application/json', body: Buffer.from(JSON.stringify(answers[url.href])) };
        });
      }
      const from = world.sites.log.length;
      try {
        const report = await runOn(world, { site: a.site, url: a.setup.page.url, setup: a.setup.page, adapter: { kind: 'bundled', id: a.manifest.id }, since: a.setup.since, clock: { now: Date.parse(`${a.setup.today}T12:00:00Z`) } });
        return { a, report, asked, log: world.sites.log.slice(from).filter((e) => e.url && !e.proxied) };
      } finally {
        for (const url of windows) state.pages.delete(url.href);
        Object.assign(state, { hosts: new Set(), csp: null, inject: null });
      }
    }

    // Bitstamp's web history with 1000 rows through 2026-05-01 (synthetic trades, an hour apart), as many as
    // its request with no range gives, then the windows to the fixtures' today, newest first.
    const HISTORY_URL = 'https://www.bitstamp.net/api-internal/users/me/history-transactions/';
    const thousand = {
      [`${HISTORY_URL}?limit=1000&type=all&currency=all&tradeAccount=all&sort_by=datetime&sort=asc`]: { data: Array.from({ length: 1000 }, (_, i) => ({ type: 'Buy', timestamp: String(Date.parse('2026-05-01T06:00:00Z') / 1000 - (999 - i) * 3600), amount: '0.00100000 BTC', value: '50.00 EUR', fee: '0.25 EUR', tradeAccount: 'Main Account' })) },
      ...Object.fromEntries([['2026-08-23', '2026-11-20'], ['2026-05-25', '2026-08-22'], ['2026-05-01', '2026-05-24']].map(([f, t]) => [`${HISTORY_URL}?limit=1000&type=all&from_date=${f}&to_date=${t}&currency=all&tradeAccount=all&sort_by=datetime&sort=desc`, { data: [] }])),
    };

    test("bitstamp runs in the person's own tab, never navigated: its history page first, the card history in one request, with the page's CSRF header", async () => {
      const { a, report, log, asked } = await bitstampRun(() => null);
      assert.equal(a.ownTab, true, 'bitstamp says run_in own_tab');
      assert.deepEqual(expectedOf(report), a.expected);
      assert.equal(report.personUrl, a.setup.page.url, "the person's tab stays where it was");
      const navigations = log.filter((e) => e.headers && e.headers['sec-fetch-mode'] === 'navigate').map((e) => new URL(e.url).pathname);
      assert.deepEqual(navigations.filter((p) => p !== new URL(a.setup.page.url).pathname), [], 'no page opened by the run');
      const calls = log.filter((e) => new URL(e.url).pathname === '/api-internal/users/me/history-transactions/');
      assert.equal(calls.length, 1, 'under 1000 rows: the request with no range is the whole history');
      for (const c of calls) {
        assert.equal(c.headers['x-csrftoken'], a.setup.page.cookies.csrftoken);
        assert.equal(c.headers['x-requested-with'], 'XMLHttpRequest');
      }
      assert.ok(!JSON.stringify(report).includes(a.setup.page.cookies.csrftoken), 'the cookie is never reported');
      // The Transaction History page first (a GET, not a navigation), then Bitstamp's strong authentication status (a run past 90 days).
      const paths = log.map((e) => new URL(e.url).pathname).filter((p) => p !== new URL(a.setup.page.url).pathname);
      assert.deepEqual(paths.slice(0, 2), ['/account/transactions/', '/api-internal/users/me/sca/']);
      assert.equal(asked.length, 1);
      // What it keeps for the source, for the balances' tolerance: counted through the day before its run.
      assert.equal(report.kept.through, '2026-11-19');
    });

    test('bitstamp: at 1000 rows, the windows from the last row\'s day to today, each at least two seconds after the request before', async () => {
      const { report, asked } = await bitstampRun(() => null, thousand);
      assert.equal(report.result.outcome, 'complete', JSON.stringify(report.result));
      // Paced by the extension's pause (ADR-1002 decision 41).
      assert.equal(asked.length, 4);
      for (let i = 1; i < asked.length; i += 1) assert.ok(asked[i] - asked[i - 1] >= 1900, `request ${i}: ${asked[i] - asked[i - 1]} ms after`);
    });

    test("bitstamp: a window sent to Bitstamp's security page, with its code form or without, keeps the export, says which days of the card history weren't read and keeps them to read again", async () => {
      const second = (to) => (url) => (url.searchParams.get('to_date') === '2026-08-22' ? to : null);
      const code = await bitstampRun(second('/security/request-token/'), thousand);
      assert.equal(code.report.result.outcome, 'partial', JSON.stringify(code.report.result));
      assert.match(code.report.result.accounts[0].reason, /^Bitstamp asks you to confirm it's you: .* \(card purchases from 2026-05-01 to 2026-08-22 weren't read\)$/);
      assert.deepEqual(code.report.outputs.investments, code.a.expected.outputs.investments, 'the export is kept');
      // The operator's run of 2026-12-23: sent to the security page with no code asked.
      const none = await bitstampRun(second('/security/check/'), thousand);
      assert.equal(none.report.result.outcome, 'partial');
      assert.equal(none.report.result.accounts[0].reason, "Bitstamp's security check holds back the card history until its Transaction History has loaded in this tab: press Open Transaction History, or open it in this tab (card purchases from 2026-05-01 to 2026-08-22 weren't read)");
      // Its last progress names that page, for the extension's "Open Transaction History" (ADR-1005 decision 17).
      assert.deepEqual(none.report.progress.at(-1).page, { url: 'https://www.bitstamp.net/account/transactions/', title: 'Transaction History' });
      // Cut only there: it keeps its count and the part to read again (ADR-1005 decision 16).
      assert.deepEqual(none.report.kept.resumes, { cards: ['2026-05-01', '2026-08-22'] });
      assert.deepEqual(none.report.outputs.investments, none.a.expected.outputs.investments, 'the export is kept');
    });

    // Canada Life's pages that send nothing (a page left idle): the run opens the page whose load
    // sends the calls the operator traced (2026-12-31), reads the session from them, and the
    // guard lets them through (ADR-1009's aura_actions, which Firefox holds the page to).
    for (const [adapter, opened, said] of [
      ['canada-life', '/s/savings/your-portfolio', 'opened your portfolio in Canada Life, as its page sent nothing to read the session from'],
      ['canada-life-benefits', '/identity/s/benefits/claim-history', 'opened your claim history in Canada Life, as its page sent nothing to read the session from'],
    ]) {
      test(`${adapter}: its page sending nothing, the run opens ${opened}, whose load's own calls give the session, none blocked (ADR-1002 decision 43)`, async () => {
        const a = byName(adapter);
        const { state } = world.sites;
        state.hosts = new Set(hostNames(a.manifest));
        state.csp = strict(hostNames(a.manifest));
        state.pages.set(a.setup.page.url, { status: 200, type: 'text/html', body: Buffer.from('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Canada Life (synthetic, idle)</title></head><body><p>A synthetic page that sends nothing.</p></body></html>') });
        const from = world.sites.log.length;
        try {
          const report = await runOn(world, { site: a.site, url: a.setup.page.url, setup: a.setup.page, adapter: { kind: 'bundled', id: a.manifest.id }, since: a.setup.since, clock: { now: Date.parse(`${a.setup.today}T12:00:00Z`) } });
          assert.deepEqual(expectedOf(report), a.expected);
          assert.ok(report.logs.includes(said), JSON.stringify(report.logs));
          assert.equal(report.notice, null, 'the page\'s own calls are declared');
          const log = world.sites.log.slice(from).filter((e) => e.url && !e.proxied);
          const navigations = log.filter((e) => e.headers['sec-fetch-mode'] === 'navigate').map((e) => new URL(e.url).pathname);
          assert.ok(navigations.includes(opened), navigations.join());
          // The opened page's own calls reached the site (the run's own are r=901 on).
          const own = log.filter((e) => e.method === 'POST' && Number(new URL(e.url).searchParams.get('r')) < 900).map((e) => JSON.parse(new URLSearchParams(e.body).get('message')).actions[0].params.method);
          assert.ok(own.length >= 2, JSON.stringify(own));
        } finally {
          state.pages.delete(a.setup.page.url);
          Object.assign(state, { hosts: new Set(), csp: null, inject: null });
        }
      });
    }

    test('no rule of the guard is left once the runs end', async () => {
      const rules = await world.browser.send({ ilcontoTest: 'rules' });
      assert.deepEqual(rules.value, []);
    });
  });
}
