// SPDX-License-Identifier: AGPL-3.0-or-later
// The Network section under the export logs in both browsers (ADR-1002,
// decision 17; the user's request of 2026-11-25): on the export page, one
// source's run live with its three groups (the synthetic bank contacted, two
// declared hosts not, a tracker, a host the extension may not reach and a
// write blocked), a "Details of" link, and "Who owns it?": the consent said
// once, then the synthetic registry the synthetic bootstrap names asked for
// the domain alone (GET, no cookie, no referrer), the bank told nothing, a
// redacted registrant said so, a published one named, the answer kept; an
// "Export all" of two sources, a part per adapter; the side panel's, for
// the site of its active tab; in Firefox, the organisation the test sites'
// certificate names. The section fits 340px and 200% zoom.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, FIXTURES, Site, suite } from './harness.mjs';
import { TEST_BOOTSTRAP } from './extension.mjs';

const URL_ = 'https://bank.example/accounts';
const REGISTRY = 'https://rdap.registry.example/rdap/';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (value, type = 'application/rdap+json') => ({ status: 200, type, body: Buffer.from(JSON.stringify(value)) });
const card = (props) => ['vcard', [['version', {}, 'text', '4.0'], ...props]];

/** A synthetic registry's answer for `domain`: its registrant as given, a registrar, a registration day. */
function domainAnswer(domain, registrant) {
  return json({
    objectClassName: 'domain',
    ldhName: domain.toUpperCase(),
    entities: [
      { objectClassName: 'entity', roles: ['registrar'], vcardArray: card([['fn', {}, 'text', 'Example Registrar Inc.']]) },
      { objectClassName: 'entity', roles: ['registrant'], vcardArray: card(registrant) },
    ],
    events: [{ eventAction: 'registration', eventDate: '2001-02-03T04:05:06Z' }],
  });
}

for (const name of BROWSERS) {
  describe(`the Network section in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
      world.sites.state.site = new Site(path.join(FIXTURES, 'crates/plugin-sdk/examples/example-site/pages'));
      const pages = world.sites.state.pages;
      pages.set(TEST_BOOTSTRAP, json({ version: '1.0', services: [[['example', 'test'], [REGISTRY]]] }, 'application/json'));
      pages.set(`${REGISTRY}domain/bank.example`, domainAnswer('bank.example', [['fn', {}, 'text', 'Domain Administrator'], ['org', {}, 'text', 'Example Bank plc']]));
      pages.set(`${REGISTRY}domain/tracker.example`, domainAnswer('tracker.example', [['fn', {}, 'text', 'REDACTED FOR PRIVACY'], ['org', {}, 'text', 'REDACTED FOR PRIVACY']]));
    });
    after(() => world.close());

    const action = async (message) => {
      const answer = await world.browser.send({ ilcontoTest: 'action', message });
      if (!answer.ok) throw new Error(answer.error);
      return answer.value;
    };
    const text = (page, id) => world.browser.evaluate(page, `(document.getElementById(${JSON.stringify(id)}) || { textContent: null }).textContent`);
    /** A group's rows: host, counts, what it is, then anything else said (a certificate), its badges last (ADR-1037's card). */
    const rows = (page, id) => world.browser.evaluate(page, `[...(document.getElementById(${JSON.stringify(id)}) || { children: [] }).children].map((li) => {
      const one = (c) => (li.querySelector(':scope > .' + c) || { textContent: null }).textContent;
      const rest = [...li.querySelectorAll(':scope > .be-activity-certificate, :scope > .be-activity-known, :scope > .be-activity-write')].map((x) => x.textContent);
      return [one('be-activity-host'), one('be-activity-count'), one('be-activity-what'), ...rest].filter((x) => x !== null);
    })`);
    const badges = (page, id, host) => world.browser.evaluate(page, `[...document.getElementById(${JSON.stringify(id)}).children].filter((li) => li.querySelector('.be-activity-host').textContent === ${JSON.stringify(host)}).flatMap((li) => [...li.querySelectorAll(':scope > .be-badge')].map((b) => b.textContent))`);
    const until = async (fn, what, tries = 150) => {
      for (let i = 0; i < tries; i += 1) {
        const value = await fn();
        if (value) return value;
        await wait(100);
      }
      throw new Error(`never: ${what}`);
    };
    /** A person's click on `selector`, scrolled into view first (Firefox's pointer stays in the viewport). */
    const click = async (page, selector) => {
      await world.browser.evaluate(page, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' }), true`);
      await world.browser.click(page, selector);
    };
    const ask = (group, domain, what = 'ask') => `[data-focus="be-network-${group} ${domain} ${what}"]`;
    const said = (page, group, domain) => world.browser.evaluate(page, `(() => {
      const b = document.querySelector(${JSON.stringify(ask(group, domain))});
      return b ? b.parentElement.querySelector('.be-owner-said').innerText : null;
    })()`);
    /** RDAP requests the synthetic registry and bootstrap got since `from`. */
    const registry = (from) => world.sites.log.slice(from).filter((e) => e.url && !e.proxied && /^rdap(-bootstrap)?\.registry\.example$|^rdap-bootstrap\.example$/.test(new URL(e.url).hostname));
    /** The page's width holds at `width` x `height`: nothing in the section past it, no sideways scroll. */
    const fits = async (page, width, height) => {
      await world.browser.viewport(page, width, height);
      return world.browser.evaluate(page, `(() => {
        const section = document.getElementById('be-network');
        const right = section.getBoundingClientRect().right + 0.5;
        // What the person sees: a folded "What's this?" holds its text out of sight (Firefox still lays it out).
        const wide = [...section.querySelectorAll('*')].filter((n) => n.checkVisibility() && n.getBoundingClientRect().right > right).map((n) => n.className || n.tagName);
        return { wide, scroll: document.scrollingElement.scrollWidth <= document.scrollingElement.clientWidth };
      })()`);
    };

    test('the export page: one source\'s run live, its groups, then "Who owns it?" asked once, of the registry only', async () => {
      await action({ action: 'export-source-add', adapter: { kind: 'bundled', id: 'test.domains' }, url: URL_ });
      const page = await world.browser.page('runner/export.html');
      try {
        assert.equal(await until(() => text(page, 'be-network-title'), 'the section'), 'Network');
        assert.match(await text(page, 'be-network-empty'), /once it starts/);
        const from = world.sites.log.length;
        // The person's clicks: its row's "Run", then "Save files".
        await world.browser.evaluate(page, "document.getElementById('be-to-files').checked = true; true");
        // (The list is drawn again as the page loads: its one source's first button, found afresh.)
        const go = '#be-src-list li:first-child .be-source-run';
        await until(() => world.browser.evaluate(page, `(document.querySelector(${JSON.stringify(go)}) || {}).getAttribute?.('aria-label') === 'Run: Test Domains'`), 'the source listed');
        await click(page, go);
        // Its menu: Save files (Design D).
        await world.browser.evaluate(page, `(() => { const b = document.querySelector(${JSON.stringify(go)}); document.getElementById(b.getAttribute('aria-controls')).querySelector('[data-to="files"]').id = 'test-run-files'; return true; })()`);
        await click(page, '#test-run-files');
        // Live: still running, the tracker blocked already.
        await until(async () => / · Running$/.test((await text(page, 'be-network-meta')) || '') && /tracker\.example/.test((await text(page, 'be-network-blocked')) || ''), 'the run live');
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-network-summary').getAttribute('role')"), 'status');
        // Its requests and domains folded under the summary; opened, they stay open as the run goes on.
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-network-more').open"), false);
        await click(page, '#be-network-more > summary');
        // While the run goes on the lookup waits for its end: nothing goes out.
        await click(page, ask('blocked', 'tracker.example'));
        await until(async () => /Ask again once the run has ended/.test((await said(page, 'blocked', 'tracker.example')) || ''), 'busy said');
        assert.deepEqual(registry(from), []);
        // The run ends; the three groups, what each domain is.
        // The page's own write stays blocked and stops nothing (ADR-1002 decision 26).
        await until(async () => /^\d\d:\d\d:\d\d to \d\d:\d\d:\d\d · Complete$/.test((await text(page, 'be-network-meta')) || ''), 'the run ended');
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-network-more').open"), true, 'still open once the run ended');
        // Contacted: the bank, and its own CDN, whose files the guard lets through (ADR-1002 decision 29).
        assert.match(await text(page, 'be-network-summary'), /^2 contacted · 2 not contacted · \d+ blocked, 1 with a write$/);
        assert.equal(await text(page, 'be-network-adapter'), 'Test Domains');
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-network-adapter').getAttribute('aria-label')"), 'Details of Test Domains');
        assert.equal(await world.browser.evaluate(page, "new URL(document.getElementById('be-network-adapter').href).pathname + new URL(document.getElementById('be-network-adapter').href).search"), '/runner/adapter-details.html?id=test.domains');
        // The adapter's own request, apart from the domains.
        assert.match(await text(page, 'be-network-requests'), /^GET bank\.example\/accounts200, /);
        assert.deepEqual([await text(page, 'be-network-contacted-title'), await text(page, 'be-network-not-contacted-title')], ['Contacted (2)', 'Not contacted (2)']);
        assert.match(await text(page, 'be-network-blocked-title'), /^Blocked \(\d+\)$/);
        const [bank] = await rows(page, 'be-network-contacted');
        assert.deepEqual(bank.slice(0, 1), ['bank.example']);
        assert.equal(bank[2], 'Example Bank');
        if (name === 'firefox') assert.equal(bank[3], 'Certificate issued to Il Conto Test Sites', "Firefox: the organisation the sites' certificate names");
        else assert.equal(bank.length, 3, 'Chrome has no such API: nothing said');
        const blocked = Object.fromEntries((await rows(page, 'be-network-blocked')).map((r) => [r[0], r]));
        assert.equal(blocked['tracker.example'][1], '2 reads');
        assert.deepEqual(await badges(page, 'be-network-blocked', 'bank.example'), ['1 write blocked']);
        // Its blocked write by method, host and path, under its host (ADR-1002 decision 27).
        assert.ok(blocked['bank.example'].includes('POST bank.example/transfers'), JSON.stringify(blocked['bank.example']));
        assert.deepEqual(await badges(page, 'be-network-blocked', 'tracker.example'), ['blocked, as expected']);
        assert.match(blocked['unlisted.test'][1], /^\d+ unseen$/);
        // A known blocked host (ADR-1011) says its note; one the manifest doesn't know, the fallback.
        assert.equal(blocked['tracker.example'][2], 'A synthetic tracker the page loads, not needed, blocked');
        assert.equal(blocked['unlisted.test'][2], "Not one of this adapter's domains; not in a known list");
        assert.deepEqual(await rows(page, 'be-network-not-contacted'), [['api.bank.example', 'Example Bank'], ['auth.idp.example', 'Allowed by the adapter: Signs you in to Example Bank']]);
        // "Who owns it?" is a small action, lighter than the domain.
        assert.ok(await world.browser.evaluate(page, `(() => {
          const b = document.querySelector(${JSON.stringify(ask('blocked', 'tracker.example'))});
          const host = b.closest('li').querySelector('.be-activity-host');
          return parseFloat(getComputedStyle(b).fontSize) < parseFloat(getComputedStyle(host).fontSize) && Number(getComputedStyle(b).fontWeight) < Number(getComputedStyle(host).fontWeight);
        })()`));

        // "Who owns it?" on a blocked domain: first, whom it asks; nothing asked of the registry yet.
        const before = world.sites.log.length;
        await click(page, ask('blocked', 'tracker.example'));
        const consent = await until(() => world.browser.evaluate(page, "(document.querySelector('.be-owner-consent') || {}).textContent"), 'the consent');
        assert.equal(consent, "This asks rdap.registry.example who registered tracker.example. The bank isn't told.");
        assert.equal(await world.browser.evaluate(page, 'document.activeElement.textContent'), 'Ask rdap.registry.example', 'the focus on its "Ask"');
        assert.deepEqual(registry(before).map((e) => new URL(e.url).pathname), ['/rdap/dns.json'], "only IANA's list (here the synthetic one)");
        await click(page, ask('blocked', 'tracker.example', 'yes'));
        const hidden = await until(async () => {
          const t = await said(page, 'blocked', 'tracker.example');
          return /Registrar/.test(t || '') ? t : null;
        }, 'the answer');
        assert.match(hidden, /Who registered it is hidden: the registry redacts it, as most do for privacy/);
        assert.match(hidden, /Registrar: Example Registrar Inc\./);
        assert.match(hidden, /Registered on 2001-02-03/);
        assert.match(hidden, /Asked rdap\.registry\.example about tracker\.example at \d\d:\d\d:\d\d/);
        assert.equal(await world.browser.evaluate(page, `document.querySelector(${JSON.stringify(ask('blocked', 'tracker.example'))}).parentElement.querySelector('.be-owner-raw').href`), `${REGISTRY}domain/tracker.example`);
        // What went out: a GET of the domain alone, to the registry; no cookie, no referrer; the bank told nothing.
        const asked = registry(before).filter((e) => e.url.includes('/domain/'));
        assert.deepEqual(asked.map((e) => [e.method, e.url]), [['GET', `${REGISTRY}domain/tracker.example`]]);
        for (const e of registry(before)) {
          assert.equal(e.headers.cookie, undefined);
          assert.equal(e.headers.referer, undefined);
          assert.equal(e.body, '');
        }
        assert.deepEqual(world.sites.reached('bank.example', before), []);

        // A contacted domain: no consent again, its registrant named; then kept (nothing asked again).
        await click(page, ask('contacted', 'bank.example'));
        const named = await until(async () => {
          const t = await said(page, 'contacted', 'bank.example');
          return /Registered to/.test(t || '') ? t : null;
        }, 'the bank\'s answer');
        assert.match(named, /Registered to Example Bank plc/);
        const now = world.sites.log.length;
        await click(page, ask('not-contacted', 'api.bank.example'));
        assert.match(await until(async () => {
          const t = await said(page, 'not-contacted', 'api.bank.example');
          return /Registered to/.test(t || '') ? t : null;
        }, 'kept'), /about bank\.example/);
        assert.deepEqual(registry(now), [], 'the answer kept a day');

        // 340px, and 200% zoom (1280x800 as 640x400): nothing past the section, no sideways scroll.
        assert.deepEqual(await fits(page, 340, 700), { wide: [], scroll: true });
        assert.deepEqual(await fits(page, 640, 400), { wide: [], scroll: true });
        assert.deepEqual(await fits(page, 320, 600), { wide: [], scroll: true });
        // "What's this?" opened: its explanations fit too.
        await click(page, '#be-network-explain > summary');
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-network-explain').open"), true);
        assert.match(await world.browser.evaluate(page, "document.getElementById('be-network-explain').innerText"), /Allowed domains reached during the run\./);
        assert.deepEqual(await fits(page, 320, 600), { wide: [], scroll: true });
      } finally {
        await world.browser.closeTab(page);
      }
    });

    test('"Export all" of two sources: a part per adapter, each headed by its name, a link to its Details page', async () => {
      await action({ action: 'export-source-add', adapter: { kind: 'bundled', id: 'test.page-trackers' }, url: URL_ });
      const page = await world.browser.page('runner/export.html');
      try {
        await until(() => text(page, 'be-network-title'), 'the section');
        await until(() => world.browser.evaluate(page, "!document.getElementById('be-export-all').disabled && document.querySelectorAll('#be-src-list li').length === 2"), 'both sources listed');
        await click(page, '#be-export-all');
        await until(async () => /^Done: /.test((await text(page, 'be-progress-ended')) || '') && (await text(page, 'be-progress-counted')) === '2 of 2 done', 'the export ended', 900);
        await until(() => text(page, 'be-network-test-page-trackers-adapter'), 'its part');
        assert.equal(await text(page, 'be-network-test-domains-adapter'), 'Test Domains');
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-network-test-domains-adapter').parentElement.tagName"), 'H3');
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-network-test-domains-card').tagName"), 'ARTICLE', 'each run a card of its own');
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-network-test-domains-adapter').getAttribute('aria-label')"), 'Details of Test Domains');
        assert.match(await text(page, 'be-network-test-page-trackers-blocked-title'), /^Blocked \(\d+\)$/);
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-network-test-page-trackers-blocked-title').tagName"), 'H4');
        assert.equal(await text(page, 'be-network-summary'), null, 'no single summary');
        assert.deepEqual(await fits(page, 340, 700), { wide: [], scroll: true });
      } finally {
        await world.browser.closeTab(page);
      }
    });

    test("the side panel: its site's adapter's last run, in its Network view, following the active tab", async () => {
      const panel = await world.browser.page('sidepanel/panel.html');
      let tab;
      try {
        // The panel's own words once it followed its tab (the export page's, "once it starts", come first).
        const own = /Open a bank|No adapter/;
        await until(async () => own.test((await text(panel, 'be-network-empty')) || ''), 'nothing for the panel\'s own page');
        assert.match(await text(panel, 'be-network-empty'), own);
        // A view of its own, the last (the usability review of 2026-12-11).
        assert.deepEqual(await world.browser.evaluate(panel, "[...document.querySelector('main').children].at(-1).id"), 'be-view-network');
        assert.equal(await world.browser.evaluate(panel, "document.getElementById('be-view-network').contains(document.getElementById('be-network-host'))"), true);
        await world.browser.click(panel, '#be-view-network-tab');
        tab = await world.browser.open(URL_);
        // The latest run on the bank's site (Export all's last: the trackers' page).
        await until(async () => /^Test/.test((await text(panel, 'be-network-adapter')) || ''), 'the bank\'s run');
        assert.match(await text(panel, 'be-network-contacted-title'), /^Contacted \(\d+\)$/);
        assert.match(await world.browser.evaluate(panel, "document.getElementById('be-network-adapter').getAttribute('aria-label')"), /^Details of /);
        assert.equal(await world.browser.evaluate(panel, `!!document.querySelector('[data-focus^="be-network-blocked tracker.example"]')`), true, 'with its "Who owns it?"');
      } finally {
        if (tab) await world.browser.closeTab(tab);
        await world.browser.closeTab(panel);
      }
    });
  });
}
