// SPDX-License-Identifier: AGPL-3.0-or-later
// An adapter's Details page in both browsers (ADR-1002, decision 15; the
// user's request of 2026-11-25): opened from the adapters page ("Details")
// and from a run's domains (the adapter's name), it shows the installed
// adapter.js as it is, with line numbers, and SHA-256s that are the
// installed files'; it makes no network request; its sections have
// headings, its code block is reached by the keyboard and scrolls inside
// itself, and the page holds at 320px and at 200% zoom. The popup and the
// side panel show where the details are (the user's request of 2026-11-25):
// "Adapters and their details" opens the adapters page, whose "Details" are
// buttons, and "Details of <adapter>" on the adapter's site opens its
// Details. Il Conto's synthetic examples only.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, FIXTURES, Site, suite } from './harness.mjs';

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
      for (let i = 0; i < 100; i += 1) {
        const ready = await evaluate(page, `location.pathname.endsWith('/runner/adapter-details.html') && document.readyState === 'complete'
          && document.getElementById('be-details').hidden === false && Boolean(document.getElementById('be-sum-code'))`).catch(() => false);
        if (ready) return;
        await wait(100);
      }
      throw new Error("the Details page didn't show its adapter");
    }
    /** What the page loaded: every resource's URL (its own files only, if nothing came from the network). */
    const loaded = (page) => evaluate(page, "[location.href, ...performance.getEntriesByType('resource').map((e) => e.name)]");
    const own = (urls) => urls.filter((u) => !/^(chrome|moz)-extension:\/\//.test(u));

    test('from the adapters page: the installed adapter.js as it is, its digests, and no network request', async () => {
      const adapters = await world.browser.page('runner/adapters.html');
      try {
        const link = `li[data-id="${ID}"] a.be-adapter-details`;
        for (let i = 0; i < 100 && !(await evaluate(adapters, `Boolean(document.querySelector(${JSON.stringify(link)}))`)); i += 1) await wait(100);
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
        assert.deepEqual(await evaluate(adapters, "[...document.querySelectorAll('#be-details > section')].map((s) => document.getElementById(s.getAttribute('aria-labelledby')).tagName)"), Array(11).fill('H2'));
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

    test("the popup over a site shows that site's adapter's last run, not another site's run since (the usability assessment of 2026-11-29)", async () => {
      const broker = { ...RECORD, adapter: { kind: 'bundled', id: 'example.example-broker', version: '1.0.0', name: 'Example Broker' }, institutions: [{ name: 'Example Broker', domain: 'broker.example' }], hosts: ['broker.example'], started: '2026-11-25T11:00:00.000Z', ended: '2026-11-25T11:00:10.000Z' };
      const popup = await world.browser.page('runner/popup.html');
      const tab = await world.browser.open('https://bank.example/accounts');
      try {
        await evaluate(popup, `(globalThis.browser || globalThis.chrome).storage.local.set(${JSON.stringify({ 'ilconto.activity': { latest: 'example.example-broker', runs: { [ID]: RECORD, 'example.example-broker': broker } } })}).then(() => true)`);
        const tabs = (await world.browser.send({ ilcontoTest: 'tabs' })).value;
        const bankTab = tabs.filter((t) => t.url === 'https://bank.example/accounts').sort((a, b) => b.id - a.id)[0].id;
        const meta = () => evaluate(popup, "(document.getElementById('be-activity-meta') || { textContent: '' }).textContent");
        await evaluate(popup, `IlContoPopup.show({ id: ${bankTab}, windowId: 0 }).then(() => true)`);
        assert.match(await meta(), /^Example Bank · /, "over the bank: the bank's run, though the broker ran since");
        // Over a page no adapter serves: the latest run of any.
        const driver = tabs.find((t) => t.url.startsWith('https://driver.example/')).id;
        await evaluate(popup, `IlContoPopup.show({ id: ${driver}, windowId: 0 }).then(() => true, () => true)`);
        assert.match(await meta(), /^Example Broker · /);
        // "Update all…" says it leads on to the sources, and sits right after the pause, before the domains.
        assert.deepEqual(await evaluate(popup, "(() => { const u = document.getElementById('be-open-export'); const a = document.getElementById('be-activity-host'); return [u.textContent, u.title, Boolean(u.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)]; })()"),
          ['Update all…', 'Opens your sources in a tab, to update them all', true]);
      } finally {
        await evaluate(popup, "(globalThis.browser || globalThis.chrome).storage.local.remove(['ilconto.activity']).then(() => true)");
        await world.browser.closeTab(tab);
        await world.browser.closeTab(popup);
      }
    });

    test("from a run's domains: the adapter's name opens its Details, which shows that run and its notice", async () => {
      const popup = await world.browser.page('runner/popup.html');
      let details = null;
      try {
        await evaluate(popup, `(globalThis.browser || globalThis.chrome).storage.local.set(${JSON.stringify({ 'ilconto.activity': { latest: ID, runs: { [ID]: RECORD } }, 'ilconto.notice': NOTICE })}).then(() => true)`);
        const link = '#be-activity .be-activity-adapter';
        for (let i = 0; i < 100 && !(await evaluate(popup, `Boolean(document.querySelector(${JSON.stringify(link)}))`)); i += 1) await wait(100);
        assert.equal(await evaluate(popup, `document.querySelector(${JSON.stringify(link)}).textContent`), 'Example Bank');
        // The only links are to the extension's own Details page.
        assert.deepEqual(await evaluate(popup, "[...document.querySelectorAll('#be-activity a')].map((a) => new URL(a.href).pathname)"), ['/runner/adapter-details.html']);
        const from = world.sites.log.length;
        await evaluate(popup, `document.querySelector(${JSON.stringify(link)}).scrollIntoView({ block: 'center' })`);
        await world.browser.click(popup, link);
        for (let i = 0; i < 100 && details === null; i += 1) {
          details = await world.browser.find(`${PAGE}${ID}`);
          if (details === null) await wait(100);
        }
        assert.ok(details !== null, 'the Details page opened in a tab');
        await shown(details);
        await wait(500);
        assert.deepEqual(network(world.sites.log.slice(from)), [], 'nothing reached the network');
        assert.deepEqual(own(await loaded(details)), []);
        assert.equal(await text(details, 'be-title'), 'Example Bank 1.0.0');
        assert.equal(await text(details, 'be-activity-title'), 'Domains during the last run');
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
      for (let i = 0; i < 100; i += 1) {
        const found = await world.browser.find(part);
        if (found !== null) return found;
        await wait(100);
      }
      throw new Error(`no tab opened at ${part}`);
    }
    /** The popup, and the side panel in a window of its own, as pause.e2e.mjs opens them. */
    const both = async () => ({ popup: await world.browser.page('runner/popup.html'), panel: await world.browser.page('sidepanel/panel.html', { window: true }) });

    test('from the popup and the side panel: "Adapters and their details" opens the adapters page, its Details buttons', async () => {
      const { popup, panel } = await both();
      try {
        for (const [which, page] of [['popup', popup], ['side panel', panel]]) {
          assert.equal(await text(page, 'be-open-adapters'), 'Adapters and their details', which);
          await world.browser.click(page, '#be-open-adapters');
          const adapters = await opened('runner/adapters.html');
          try {
            const link = `li[data-id="${ID}"] a.be-adapter-details`;
            for (let i = 0; i < 100 && !(await evaluate(adapters, `Boolean(document.querySelector(${JSON.stringify(link)}))`)); i += 1) await wait(100);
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

    test('on the adapter\'s site: "Details of Example Bank" in the popup and the side panel opens its Details', async () => {
      const site = await world.browser.open('https://bank.example/accounts');
      const { popup, panel } = await both();
      try {
        const tabs = await world.browser.send({ ilcontoTest: 'tabs' });
        const tabId = tabs.value.filter((t) => t.url === 'https://bank.example/accounts').sort((a, b) => b.id - a.id)[0].id;
        // Each on the site's tab (the panel follows its window's active tab, which a Details tab changes).
        const on = { popup: `IlContoPopup.show({ id: ${tabId}, windowId: 0 })`, 'side panel': `IlContoPanelPause.show({ id: ${tabId}, windowId: 0 })` };
        for (const [which, page] of [['popup', popup], ['side panel', panel]]) {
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
        // A page of no adapter's site: no Details link.
        const other = await world.browser.open('https://driver.example/');
        try {
          const otherId = (await world.browser.send({ ilcontoTest: 'tabs' })).value.filter((t) => t.url === 'https://driver.example/').sort((a, b) => b.id - a.id)[0].id;
          await evaluate(popup, `IlContoPopup.show({ id: ${otherId}, windowId: 0 }).then(() => true)`);
          assert.equal(await evaluate(popup, "document.getElementById('be-site-details').hidden"), true);
        } finally {
          await world.browser.closeTab(other);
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
        for (let i = 0; i < 50 && (await evaluate(page, "document.getElementById('be-export').hidden")); i += 1) await wait(100);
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
        let said = '';
        for (let i = 0; i < 50 && said === ''; i += 1) {
          said = await text(page, 'be-export-status');
          if (said === '') await wait(100);
        }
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
