// SPDX-License-Identifier: AGPL-3.0-or-later
// An adapter's Details page in both browsers (ADR-1002, decision 15; the
// user's request of 2026-11-25): opened from the adapters page ("Details")
// and from a run's domains (the adapter's name), it shows the installed
// adapter.js as it is, with line numbers, and SHA-256s that are the
// installed files'; it makes no network request; its sections have
// headings, its code block is reached by the keyboard and scrolls inside
// itself, and the page holds at 320px and at 200% zoom. Il Conto's
// synthetic examples only.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, FIXTURES, suite } from './harness.mjs';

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
        assert.deepEqual(await evaluate(adapters, "[...document.querySelectorAll('#be-details > section')].map((s) => document.getElementById(s.getAttribute('aria-labelledby')).tagName)"), ['H2', 'H2', 'H2', 'H2', 'H2', 'H2', 'H2']);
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
