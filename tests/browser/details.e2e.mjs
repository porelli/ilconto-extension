// SPDX-License-Identifier: AGPL-3.0-or-later
// An adapter's Details page in both browsers (ADR-1002, decision 15; the
// user's request of 2026-11-25): opened from the adapters page ("Details")
// and from a run's domains there (the adapter's name), it shows the installed
// adapter.js as it is, with line numbers, and SHA-256s that are the
// installed files'; it makes no network request; its sections have
// headings, its code block is reached by the keyboard and scrolls inside
// itself, and the page holds at 320px and at 200% zoom. The side panel
// shows where the details are (the user's request of 2026-11-25): its ⚙
// opens the adapters page, whose "Details" are buttons, and "Details of
// <adapter>" on the screen of the adapter's site opens its Details. The
// popup, about its tab's source only (the redesign of 2026-12-19), names
// that source and its last run, never another site's, and links to no
// Details: they are a click away in the panel. Il Conto's synthetic
// examples only.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, eventually, FIXTURES, settled, Site, suite } from './harness.mjs';

const EXAMPLES = path.join(FIXTURES, 'adapters', 'examples');
const read = (file) => fs.readFileSync(path.join(EXAMPLES, file), 'utf8');
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ID = 'example.example-bank';
const PAGE = 'adapter-details.html?id=';
/** The browsers' own services (Chromium's sign-in and search, Firefox's): the tests' proxy refuses them; never the page's. */
const BROWSER_OWN = /(^|\.)(google\.com|googleapis\.com|gstatic\.com|gvt1\.com|mozilla\.(com|net|org)|firefox\.com)(:\d+)?$/;
/** What reached the tests' proxy, but the browsers' own services: the page's would be here. */
const network = (entries) => entries.filter((e) => !BROWSER_OWN.test(e.connect || e.refused || new URL(e.url).host));

/** A run's domains as the background keeps them (runner/activity.js), synthetic. */
const RECORD = {
  adapter: { kind: 'bundled', id: ID, version: '1.0.0', name: 'Example Bank' },
  institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
  hosts: ['bank.example', 'cdn.bank.example'],
  third_parties: [],
  started: '2026-11-25T10:00:00.000Z',
  ended: '2026-11-25T10:00:20.000Z',
  live: false,
  contacted: [{ host: 'bank.example', reads: 3, writes: 0, first: '2026-11-25T10:00:01.000Z', last: '2026-11-25T10:00:05.000Z' }],
  blocked: [{ host: 'tracker.example', reads: 1, writes: 0, unknown: 0, first: '2026-11-25T10:00:06.000Z', last: '2026-11-25T10:00:06.000Z' }],
};
const NOTICE = {
  notice: { text: 'During this run, something on the page tried to reach tracker.example. It was blocked. Example Bank may reach only bank.example, cdn.bank.example.', allowed: RECORD.hosts, blocked: [{ host: 'tracker.example', method: 'GET', at: '2026-11-25T10:00:06.000Z' }], write: false },
  adapter: { kind: 'bundled', id: ID, version: '1.0.0' },
  at: '2026-11-25T10:00:20.000Z',
  seen: true,
};

for (const name of BROWSERS) {
  describe(`an adapter's Details page in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
      world.sites.state.site = new Site(path.join(FIXTURES, 'crates/plugin-sdk/examples/example-site/pages'));
    });
    after(() => world.close());

    const evaluate = (page, expression) => world.browser.evaluate(page, expression);
    const text = (page, id) => evaluate(page, `(document.getElementById(${JSON.stringify(id)}) || { textContent: null }).textContent`);
    /** Until the Details page in `page` has shown its adapter and its digests (it may still be navigating to it). */
    async function shown(page) {
      await eventually(() => evaluate(page, `location.pathname.endsWith('/runner/adapter-details.html') && document.readyState === 'complete'
        && document.getElementById('be-details').hidden === false && Boolean(document.getElementById('be-sum-code'))`).catch(() => false), "the Details page didn't show its adapter");
    }
    /** What the page loaded: every resource's URL (its own files only, if nothing came from the network). */
    const loaded = (page) => evaluate(page, "[location.href, ...performance.getEntriesByType('resource').map((e) => e.name)]");
    const own = (urls) => urls.filter((u) => !/^(chrome|moz)-extension:\/\//.test(u));

    test('from the adapters page: the installed adapter.js as it is, its digests, and no network request', async () => {
      const adapters = await world.browser.page('runner/adapters.html');
      try {
        const link = `li[data-id="${ID}"] a.be-adapter-details`;
        await settled(() => evaluate(adapters, `Boolean(document.querySelector(${JSON.stringify(link)}))`));
        assert.equal(await evaluate(adapters, `document.querySelector(${JSON.stringify(link)}).getAttribute('aria-label')`), 'Details of Example Bank');
        const from = world.sites.log.length;
        await evaluate(adapters, `document.querySelector(${JSON.stringify(link)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(adapters, link);
        await shown(adapters);
        await wait(500);
        assert.deepEqual(network(world.sites.log.slice(from)), [], 'nothing reached the network');
        assert.deepEqual(own(await loaded(adapters)), [], 'it loaded its own files only');
        assert.equal(await text(adapters, 'be-title'), 'Example Bank 1.0.0');
        // The code shown is the installed adapter.js (the bundled file the realm runs), as it is.
        const code = read('example-bank/adapter.js');
        assert.equal(await text(adapters, 'be-code-text'), code);
        assert.equal(await evaluate(adapters, "document.querySelectorAll('#be-code-text .be-code-line').length"), code.split('\n').length - 1);
        // Line numbers, drawn by the page's style, aren't part of the code's text.
        assert.equal(await evaluate(adapters, "getComputedStyle(document.querySelector('.be-code-line'), '::before').content"), 'counter(line)');
        assert.equal(await text(adapters, 'be-sum-code'), sha256(code));
        assert.equal(await text(adapters, 'be-sum-json'), sha256(read('example-bank/adapter.json')));
        // What it may do, in words.
        assert.match(await text(adapters, 'be-who'), /Shipped with the extension \(bundled\)/);
        assert.match(await text(adapters, 'be-hosts'), /bank\.example Example Bank's own site/);
        assert.match(await text(adapters, 'be-writes'), /POST https:\/\/bank\.example\/graphql \(GraphQL queries only, no mutation\)/);
        assert.match(await text(adapters, 'be-caps'), /It reads these keys of the page's storage: eb_session\./);
        assert.match(await text(adapters, 'be-activity-host'), /It has not run in this browser yet\./);

        // Headings per section; the code block labelled, and reached by the keyboard.
        assert.deepEqual(await evaluate(adapters, "[...document.querySelectorAll('#be-details > section')].map((s) => document.getElementById(s.getAttribute('aria-labelledby')).tagName)"), Array(12).fill('H2'));
        // Its code is folded (design B): opened, its block is reached by the keyboard.
        assert.equal(await evaluate(adapters, "document.getElementById('be-code-fold').open"), false);
        await evaluate(adapters, "document.getElementById('be-code-show').scrollIntoView({ block: 'center' })");
        await world.browser.click(adapters, '#be-code-show');
        assert.equal(await evaluate(adapters, "document.getElementById('be-code-fold').open"), true);
        await evaluate(adapters, 'window.scrollTo(0, 0); document.activeElement && document.activeElement.blur(); true');
        assert.equal(await evaluate(adapters, "document.getElementById(document.getElementById('be-code').getAttribute('aria-labelledby')).textContent"), 'Its code: adapter.js');
        await world.browser.front(adapters);
        let focused = null;
        for (let i = 0; i < 40 && focused !== 'be-code'; i += 1) {
          await world.browser.press(adapters, 'Tab');
          focused = await evaluate(adapters, 'document.activeElement && document.activeElement.id');
        }
        assert.equal(focused, 'be-code', 'Tab reaches the code block');

        // At 320px and at 200% zoom (800x600 as 400x300): the page doesn't
        // scroll sideways; the code scrolls inside its block.
        const fits = () => evaluate(adapters, `(() => {
          const page = document.scrollingElement;
          const code = document.getElementById('be-code');
          return { page: page.scrollWidth <= page.clientWidth, inside: code.scrollHeight > code.clientHeight || code.scrollWidth > code.clientWidth, overflow: getComputedStyle(code).overflow };
        })()`);
        for (const [w, h] of [[320, 600], [400, 300]]) {
          await world.browser.viewport(adapters, w, h);
          assert.deepEqual(await fits(), { page: true, inside: true, overflow: 'auto' }, `${w}x${h}`);
        }
      } finally {
        await world.browser.closeTab(adapters);
      }
    });

    test('design B: what it does and its last run first, "On this page" links each section, the code folded with Copy outside (approved 2026-11-29)', async () => {
      const page = await world.browser.page(`runner/${PAGE}${ID}`);
      try {
        await evaluate(page, `(globalThis.browser || globalThis.chrome).storage.local.set(${JSON.stringify({ 'ilconto.activity': { latest: ID, runs: { [ID]: RECORD } } })}).then(() => true)`);
        await world.browser.reload(page);
        await shown(page);
        await settled(async () => (await text(page, 'be-summary-run')).includes('contacted'));
        assert.match(await text(page, 'be-summary-reads'), /^Reads .+ from Example Bank, reaching only 2 domains\.$/);
        assert.equal(await text(page, 'be-summary-sends'), 'It may send one kind of request, to bank.example.');
        assert.match(await text(page, 'be-summary-run'), / · 1 contacted · 1 not contacted · 1 blocked · Its sites during that run$/);
        // Its words are the tables', the page's own included (no English left in the HTML).
        assert.equal(await evaluate(page, 'document.title'), 'Il Conto extension: Example Bank');
        assert.equal(await text(page, 'be-toc-title'), 'On this page');
        // The order: what it does, the links, ... its last run before who made it and its code.
        const top = (id) => evaluate(page, `document.getElementById(${JSON.stringify(id)}).getBoundingClientRect().top`);
        const order = await Promise.all(['be-s-summary', 'be-toc', 'be-s-hosts', 'be-s-run', 'be-s-who', 'be-s-code'].map(top));
        assert.deepEqual([...order].sort((a, b) => a - b), order, 'in that order down the page');
        // What it reaches and produces in the first screen, at 1280 and at 320 px.
        for (const [w, h] of [[1280, 800], [320, 640]]) {
          await world.browser.viewport(page, w, h);
          await evaluate(page, 'window.scrollTo(0, 0); true');
          assert.ok(await evaluate(page, "document.getElementById('be-summary-trust').getBoundingClientRect().bottom") <= h, `${w}px: the summary in the first screen`);
          assert.ok(await evaluate(page, "document.getElementById('be-summary-run').getBoundingClientRect().bottom") <= h * 1.5, `${w}px: its last run near the top`);
        }
        // The code folded; Copy outside the fold, seen without opening it.
        assert.deepEqual(await evaluate(page, "(() => { const f = document.getElementById('be-code-fold'); const c = document.getElementById('be-code-copy'); return [f.open, f.contains(c), c.checkVisibility(), document.getElementById('be-code').checkVisibility()]; })()"), [false, false, true, false]);
        assert.match(await text(page, 'be-code-show'), /^Show its \d+ lines$/);
        // "On this page": at 1280 px a list of links in a column of its own, each to its section; none to
        // the sections hidden (Example Bank names no third party, no known blocked host, no known page write).
        const sections = ['be-s-hosts', 'be-s-writes', 'be-s-caps', 'be-s-outputs', 'be-s-run', 'be-s-who', 'be-s-code'];
        await world.browser.viewport(page, 1280, 800);
        const links = await evaluate(page, "[...document.querySelectorAll('#be-toc a')].filter((a) => a.offsetParent !== null).map((a) => a.getAttribute('href'))");
        assert.deepEqual(links, sections.map((s) => `#${s}`));
        assert.equal(await evaluate(page, "document.getElementById('be-toc-select').checkVisibility()"), false);
        // At 320 px, where the page is longer than the screen, a select of the same sections instead.
        await world.browser.viewport(page, 320, 640);
        assert.equal(await evaluate(page, "document.getElementById('be-toc-list').checkVisibility()"), false);
        assert.deepEqual(await evaluate(page, "[...document.getElementById('be-toc-select').options].map((o) => o.value)"), ['', ...sections]);
        await evaluate(page, "window.scrollTo(0, 0); document.querySelector('main').scrollTop = 0; (() => { const s = document.getElementById('be-toc-select'); s.value = 'be-s-code'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
        await settled(() => evaluate(page, "document.activeElement && document.activeElement.id === 'be-s-code'"));
        assert.equal(await evaluate(page, 'document.activeElement.id'), 'be-s-code', 'the focus on the section chosen');
        // Scrolled down to it, by the page's own scroller (the last section may not reach the top: the page ends).
        const scrolled = "Math.max(window.scrollY, document.querySelector('main').scrollTop)";
        await settled(() => evaluate(page, `${scrolled} > 0`));
        assert.ok(await evaluate(page, scrolled) > 0 && await top('be-s-code') >= -1 && await top('be-s-code') < 640, 'scrolled to its code');
        // The last run's link goes down to its domains.
        await evaluate(page, "window.scrollTo(0, 0); document.getElementById('be-summary-run-link').scrollIntoView({ block: 'center' }); true");
        await world.browser.click(page, '#be-summary-run-link');
        await settled(() => evaluate(page, "location.hash === '#be-s-run'"));
        assert.ok(Math.abs(await top('be-s-run') - await evaluate(page, "document.querySelector('main').getBoundingClientRect().top")) < 50, 'scrolled to its last run');
        // Every link and the fold 24 px tall at least (WCAG 2.5.8).
        assert.deepEqual(await evaluate(page, "[...document.querySelectorAll('#be-toc a, #be-summary-run-link, #be-code-show')].filter((a) => a.offsetParent !== null && a.getBoundingClientRect().height < 24).map((a) => a.id || a.getAttribute('href'))"), []);
      } finally {
        await evaluate(page, "(globalThis.browser || globalThis.chrome).storage.local.remove(['ilconto.activity']).then(() => true)");
        await world.browser.closeTab(page);
      }
    });

    test("the popup over a site names that site's source and its last run, never another site's run since (the usability assessment of 2026-11-29); no Details there", async () => {
      const broker = { ...RECORD, adapter: { kind: 'bundled', id: 'example.example-broker', version: '1.0.0', name: 'Example Broker' }, institutions: [{ name: 'Example Broker', domain: 'broker.example' }], hosts: ['broker.example'], started: '2026-11-25T11:00:00.000Z', ended: '2026-11-25T11:00:10.000Z' };
      const popup = await world.browser.page('runner/popup.html');
      const tab = await world.browser.open('https://bank.example/accounts');
      try {
        await evaluate(popup, `(globalThis.browser || globalThis.chrome).storage.local.set(${JSON.stringify({ 'ilconto.activity': { latest: 'example.example-broker', runs: { [ID]: RECORD, 'example.example-broker': broker } } })}).then(() => true)`);
        const tabs = (await world.browser.send({ ilcontoTest: 'tabs' })).value;
        const bankTab = tabs.filter((t) => t.url === 'https://bank.example/accounts').sort((a, b) => b.id - a.id)[0].id;
        await evaluate(popup, `IlContoPopup.show({ id: ${bankTab}, windowId: 0 }).then(() => true)`);
        assert.equal(await text(popup, 'be-popup-name'), 'Example Bank', "over the bank: the bank's, though the broker ran since");
        assert.equal(await evaluate(popup, "document.getElementById('be-popup-site').hidden"), false);
        // What the bank's own last run blocked, folded: its tracker, not the broker's run.
        assert.match(await settled(() => text(popup, 'be-screen-blocked')) || '', /tracker\.example/);
        // Over a page no adapter serves: nothing of another site.
        const driver = tabs.find((t) => t.url.startsWith('https://driver.example/')).id;
        await evaluate(popup, `IlContoPopup.show({ id: ${driver}, windowId: 0 }).then(() => true, () => true)`);
        assert.deepEqual(await evaluate(popup, "[document.getElementById('be-popup-site').hidden, document.getElementById('be-popup-off').hidden, document.getElementById('be-popup-blocked').textContent]"), [true, false, '']);
        assert.equal(await evaluate(popup, "document.body.textContent.includes('Example Broker')"), false);
        // No Export all, no run card, no Details: the panel has them, "Open the panel" away.
        assert.deepEqual(await evaluate(popup, "[...document.querySelectorAll('#be-open-export, #be-activity, a[href*=\"adapter-details\"]')].length"), 0);
        assert.equal(await text(popup, 'be-open-panel'), 'Open the panel');
      } finally {
        await evaluate(popup, "(globalThis.browser || globalThis.chrome).storage.local.remove(['ilconto.activity']).then(() => true)");
        await world.browser.closeTab(tab);
        await world.browser.closeTab(popup);
      }
    });

    test("from a run's domains on the adapters page: the adapter's name opens its Details, which shows that run and its notice", async () => {
      // The run kept first, then the adapters page that shows it.
      const setter = await world.browser.page('runner/adapters.html');
      await evaluate(setter, `(globalThis.browser || globalThis.chrome).storage.local.set(${JSON.stringify({ 'ilconto.activity': { latest: ID, runs: { [ID]: RECORD } }, 'ilconto.notice': NOTICE })}).then(() => true)`);
      await world.browser.closeTab(setter);
      const popup = await world.browser.page('runner/adapters.html');
      let details = null;
      try {
        const link = `li[data-id="${ID}"] .be-activity .be-activity-adapter`;
        // Its last run's domains, unfolded as a person does.
        const fold = `li[data-id="${ID}"] details.be-adapter-activity > summary`;
        await settled(() => evaluate(popup, `Boolean(document.querySelector(${JSON.stringify(fold)}))`));
        await evaluate(popup, `document.querySelector(${JSON.stringify(fold)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(popup, fold);
        await settled(() => evaluate(popup, `Boolean(document.querySelector(${JSON.stringify(link)}))`));
        assert.equal(await evaluate(popup, `document.querySelector(${JSON.stringify(link)}).textContent`), 'Example Bank');
        // The only links are to the extension's own Details page.
        assert.deepEqual(await evaluate(popup, `[...document.querySelectorAll(${JSON.stringify(`li[data-id="${ID}"] .be-activity a`)})].map((a) => new URL(a.href).pathname)`), ['/runner/adapter-details.html']);
        const from = world.sites.log.length;
        await evaluate(popup, `document.querySelector(${JSON.stringify(link)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(popup, link);
        details = await settled(() => world.browser.find(`${PAGE}${ID}`));
        assert.ok(details !== null, 'the Details page opened in a tab');
        await shown(details);
        await wait(500);
        assert.deepEqual(network(world.sites.log.slice(from)), [], 'nothing reached the network');
        assert.deepEqual(own(await loaded(details)), []);
        assert.equal(await text(details, 'be-title'), 'Example Bank 1.0.0');
        assert.equal(await text(details, 'be-activity-title'), 'Sites in the last run');
        assert.equal(await text(details, 'be-activity-contacted-title'), 'Contacted (1)');
        assert.equal(await text(details, 'be-activity-blocked-title'), 'Blocked (1)');
        assert.equal(await evaluate(details, "document.querySelectorAll('#be-activity a').length"), 0, 'no link to itself');
        assert.equal(await text(details, 'be-notice-text'), NOTICE.notice.text);
        assert.match(await text(details, 'be-notice-hosts'), /^tracker\.example: GET at \d\d:\d\d:\d\d$/);
      } finally {
        await evaluate(popup, "(globalThis.browser || globalThis.chrome).storage.local.remove(['ilconto.activity', 'ilconto.notice']).then(() => true)");
        if (details !== null) await world.browser.closeTab(details);
        await world.browser.closeTab(popup);
      }
    });

    /** The tab the extension opened at `part` of its URL, once it has. */
    async function opened(part) {
      return eventually(() => world.browser.find(part), `no tab opened at ${part}`);
    }
    /** The popup, and the side panel in a window of its own, as pause.e2e.mjs opens them. */
    const both = async () => {
      const popup = await world.browser.page('runner/popup.html');
      const panel = await world.browser.page('sidepanel/panel.html', { window: true });
      await settled(() => evaluate(panel, 'Boolean(globalThis.IlContoPanelScreens && globalThis.IlContoPanelPause)'));
      return { popup, panel };
    };

    test('from the side panel: its ⚙ opens Settings, whose For developers opens the site scripts page, its Details buttons; the popup has none', async () => {
      const { popup, panel } = await both();
      try {
        assert.equal(await evaluate(popup, "document.getElementById('be-open-adapters')"), null);
        for (const [which, page, button] of [['side panel', panel, '#be-settings']]) {
          await world.browser.click(page, button);
          const settings = await opened('runner/settings.html');
          await settled(() => evaluate(settings, "Boolean(document.querySelector('#developers a[href=\"adapters.html\"]')) && document.readyState === 'complete'"));
          await evaluate(settings, "document.querySelector('#developers a[href=\"adapters.html\"]').scrollIntoView({ block: 'center' })");
          await world.browser.click(settings, '#developers a[href="adapters.html"]');
          const adapters = await opened('runner/adapters.html');
          try {
            const link = `li[data-id="${ID}"] a.be-adapter-details`;
            await settled(() => evaluate(adapters, `Boolean(document.querySelector(${JSON.stringify(link)}))`));
            // A button's look: a box with a border, as big as a button, its word "Details".
            const looks = await evaluate(adapters, `(() => {
              const a = document.querySelector(${JSON.stringify(link)});
              const s = getComputedStyle(a);
              return { text: a.textContent, display: s.display, border: parseFloat(s.borderTopWidth) > 0, tall: a.getBoundingClientRect().height >= 24, underline: s.textDecorationLine };
            })()`);
            assert.deepEqual(looks, { text: 'Details', display: 'inline-block', border: true, tall: true, underline: 'none' }, which);
          } finally {
            await world.browser.closeTab(adapters);
          }
        }
      } finally {
        await world.browser.closeTab(popup);
        await world.browser.closeTab(panel);
      }
    });

    test('on the adapter\'s site: "Details of Example Bank" on the side panel\'s screen opens its Details; the popup there names the source, no Details', async () => {
      const site = await world.browser.open('https://bank.example/accounts');
      const { popup, panel } = await both();
      try {
        const tabs = await world.browser.send({ ilcontoTest: 'tabs' });
        const tabId = tabs.value.filter((t) => t.url === 'https://bank.example/accounts').sort((a, b) => b.id - a.id)[0].id;
        // Each on the site's tab (the panel follows its window's active tab, which a Details tab changes): in the
        // panel, the screen of the site, where its pause and the site scripts' Details are.
        const on = { popup: `IlContoPopup.show({ id: ${tabId}, windowId: 0 })`, 'side panel': `IlContoPanelPause.show({ id: ${tabId}, windowId: 0 }).then(() => IlContoPanelScreens.followTab(${tabId}, { activated: true }))` };
        await evaluate(popup, `${on.popup}.then(() => true)`);
        assert.equal(await text(popup, 'be-popup-name'), 'Example Bank');
        assert.equal(await evaluate(popup, "document.querySelectorAll('a[href*=\"adapter-details\"]').length"), 0, 'the popup links to no Details');
        for (const [which, page] of [['side panel', panel]]) {
          await evaluate(page, `${on[which]}.then(() => true)`);
          assert.equal(await text(page, 'be-pause-state'), 'The extension runs on Example Bank.', which);
          // A link per adapter of the site (the test build's own adapters are bank.example's too).
          const links = await evaluate(page, "[...document.querySelectorAll('#be-site-details a')].map((a) => [a.textContent, new URL(a.href).pathname + new URL(a.href).search])");
          assert.deepEqual(links[0], ['Details of Example Bank', `/runner/${PAGE}${ID}`], which);
          assert.ok(links.every(([t, u]) => t.startsWith('Details of ') && u.startsWith(`/runner/${PAGE}`)), which);
          await world.browser.click(page, `#be-site-details a[href$="id=${ID}"]`);
          const details = await opened(`${PAGE}${ID}`);
          try {
            await shown(details);
            assert.equal(await text(details, 'be-title'), 'Example Bank 1.0.0', which);
          } finally {
            await world.browser.closeTab(details);
          }
        }
      } finally {
        await world.browser.closeTab(popup);
        await world.browser.closeTab(panel);
        await world.browser.closeTab(site);
      }
    });

    test('an export source\'s Details: "Export everything again", confirmed first (ADR-1052)', async () => {
      const ask = async (message) => {
        const answer = await world.browser.send({ ilcontoTest: 'action', message });
        assert.equal(answer.ok, true, JSON.stringify(answer));
        return answer.value;
      };
      await ask({ action: 'export-source-add', adapter: { kind: 'bundled', id: ID }, url: 'https://bank.example/accounts' });
      const page = await world.browser.page(`runner/${PAGE}${ID}`);
      // A person's click, the button scrolled into view first (Firefox's pointer stays in the viewport).
      const click = async (selector) => {
        await evaluate(page, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(page, selector);
      };
      try {
        await shown(page);
        await settled(async () => !(await evaluate(page, "document.getElementById('be-export').hidden")));
        assert.equal(await evaluate(page, "document.getElementById('be-export').hidden"), false);
        assert.match(await text(page, 'be-export-list'), /https:\/\/bank\.example\/accounts · Not exported yet/);
        assert.equal(await evaluate(page, "(() => { const b = document.querySelector('#be-export-list button'); b.id = 'test-again'; return b.textContent; })()"), 'Export everything again from Example Bank');
        await click('#test-again');
        assert.equal(await evaluate(page, "document.getElementById('be-again').hidden"), false);
        assert.match(await text(page, 'be-again-text'), /^The next export of Example Bank reads and sends its whole history again, from as far back as the site goes\./);
        await click('#be-again-no');
        assert.equal(await evaluate(page, "document.getElementById('be-again').hidden"), true);
        assert.equal(await text(page, 'be-export-status'), '');
        await click('#test-again');
        await click('#be-again-yes');
        const said = await settled(() => text(page, 'be-export-status'));
        assert.equal(said, "Example Bank's next export sends its whole history.");
        assert.deepEqual((await ask({ action: 'export-sources' })).find((s) => s.key === `bundled:${ID}`).last, { ilconto: null, files: null });
      } finally {
        await world.browser.closeTab(page);
        await ask({ action: 'export-source-remove', key: `bundled:${ID}` });
      }
    });

    test("a local adapter's Details: its code and digests as kept, unreviewed", async () => {
      const manifest = { ...JSON.parse(read('example-broker/adapter.json')), id: 'local.example-broker' };
      const source = read('example-broker/adapter.js');
      // adapter.json's text as the person chose it: kept as it is.
      const json = `${JSON.stringify(manifest, null, 4)}\n`;
      const installed = await world.browser.send({ ilcontoTest: 'install', manifest, source, json });
      assert.equal(installed.ok, true, JSON.stringify(installed));
      const page = await world.browser.page(`runner/${PAGE}local.example-broker`);
      try {
        await shown(page);
        assert.equal(await text(page, 'be-code-text'), source);
        assert.equal(await text(page, 'be-sum-code'), sha256(source));
        assert.equal(await text(page, 'be-sum-json'), sha256(json));
        assert.match(await text(page, 'be-who'), /Local, unreviewed: you added it from its files\./);
      } finally {
        await world.browser.closeTab(page);
        await world.browser.send({ ilcontoTest: 'action', message: { action: 'adapter-remove', id: 'local.example-broker' } });
      }
    });
  });
}
