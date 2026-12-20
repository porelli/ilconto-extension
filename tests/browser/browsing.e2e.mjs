// SPDX-License-Identifier: AGPL-3.0-or-later
// A tab's domains while the person browses a supported site, with no run
// (ADR-1021), in both browsers: live in the side panel's "This tab now"
// (the popup is about its tab's source only, since the redesign of
// 2026-12-19), allowed (the site's adapters' hosts), outside the list (a host the
// extension may reach and one it may not, *.test: neither blocked, both
// reach their site), kept in the session only, cleared when the tab leaves
// the site; each request counted once; during a run, what the guard blocked
// in the tabs it holds (the run's own, one the person opens on the site
// meanwhile), by the running adapter's list, and nothing in the person's
// tab; and nothing recorded on a paused site. Hosts, counts and times
// only: no path or query.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite, eventually } from './harness.mjs';

const KEY = 'ilconto.browsing';
const URL_ = 'https://bank.example/browse';
const UNLISTED = "Not one of this site script's sites; not in a known list";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const html = (body) => ({ status: 200, type: 'text/html', body: Buffer.from(body) });
const svg = { status: 200, type: 'image/svg+xml', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') };

/** A synthetic bank page: its CDN (listed), a pixel the extension may reach and one it may not (outside the list), then a late call. */
const PAGE = html(`<!doctype html><title>Example Bank</title>
<img src="https://cdn.bank.example/logo.svg?v=SYNTHETIC">
<img src="https://outside.example/pixel.svg?id=SYNTHETIC">
<img src="https://unlisted.test/pixel.svg?id=SYNTHETIC">
<script>setTimeout(() => { const i = new Image(); i.src = 'https://late.test/ping.svg?id=SYNTHETIC'; document.body.appendChild(i); }, 2500);</script>`);

for (const name of BROWSERS) {
  describe(`a tab's domains while browsing, in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
      const pages = world.sites.state.pages;
      pages.set(URL_, PAGE);
      for (const u of ['https://cdn.bank.example/logo.svg?v=SYNTHETIC', 'https://outside.example/pixel.svg?id=SYNTHETIC', 'https://unlisted.test/pixel.svg?id=SYNTHETIC', 'https://late.test/ping.svg?id=SYNTHETIC']) pages.set(u, svg);
      pages.set('https://elsewhere.example/', html('<!doctype html><title>Elsewhere</title>'));
    });
    after(() => world.close());

    const send = async (message) => {
      const answer = await world.browser.send(message);
      if (!answer.ok) throw new Error(answer.error);
      return answer.value;
    };
    const text = (page, id) => world.browser.evaluate(page, `(document.getElementById(${JSON.stringify(id)}) || { textContent: null }).textContent`);
    /** A group's rows: host, counts, what it is (by their classes: a write's badge sits between). */
    const rows = (page, id) => world.browser.evaluate(page, `[...(document.getElementById(${JSON.stringify(id)}) || { children: [] }).children].map((li) => ['be-activity-host', 'be-activity-count', 'be-activity-what'].map((c) => (li.querySelector(':scope > .' + c) || { textContent: null }).textContent))`);
    const kept = (page) => world.browser.evaluate(page, `(globalThis.browser || globalThis.chrome).storage.session.get(${JSON.stringify(KEY)}).then((got) => got[${JSON.stringify(KEY)}] || null)`);
    const until = (fn, what) => eventually(fn, `never: ${what}`);

    test('live in the side panel: allowed and outside the list, nothing blocked; cleared when the tab leaves the site', async () => {
      assert.equal(await send({ ilcontoTest: 'ready' }), true);
      const from = world.sites.log.length;
      const tab = await world.browser.open(URL_);
      const tabId = await send({ ilcontoTest: 'tab', prefix: URL_ });
      const view = await world.browser.page('sidepanel/panel.html');
      let panel;
      try {
        // A panel in a tab shows the tab asked (as one beside it shows the active one): the pixels first, the late call live.
        await world.browser.evaluate(view, `IlContoPanelBrowsing.show(${tabId}).then(() => true)`);
        await until(async () => /unlisted\.test/.test((await text(view, 'be-browsing-outside')) || ''), 'the pixels shown');
        assert.equal(await text(view, 'be-browsing-title'), "Sites this tab reached");
        // No status region of its own: the screen's one says the run's state.
        assert.equal(await world.browser.evaluate(view, "document.getElementById('be-browsing-summary').getAttribute('role')"), null);
        await until(async () => /late\.test/.test((await text(view, 'be-browsing-outside')) || ''), 'the late call shown, live');
        assert.match(await text(view, 'be-browsing-summary'), /^Example Bank, since \d\d:\d\d:\d\d: 2 allowed, 3 outside the list, 0 blocked\.$/);
        const allowed = Object.fromEntries((await rows(view, 'be-browsing-allowed')).map((r) => [r[0], r]));
        assert.deepEqual(Object.keys(allowed).sort(), ['bank.example', 'cdn.bank.example']);
        // Each request once, from one source (webRequest, as the extension may reach the page and them): the page and its CDN's logo.
        const counted = (row) => Number(/^(\d+) requests?, /.exec(row[1])[1]);
        assert.equal(counted(allowed['bank.example']), world.sites.reached('bank.example', from).length, 'as many as the site answered (its page, its icon)');
        assert.match(allowed['cdn.bank.example'][1], /^1 request, at /);
        assert.equal(allowed['bank.example'][2], "Example Bank's own site");
        const outside = Object.fromEntries((await rows(view, 'be-browsing-outside')).map((r) => [r[0], r]));
        assert.deepEqual(Object.keys(outside).sort(), ['late.test', 'outside.example', 'unlisted.test']);
        assert.match(outside['outside.example'][1], /^1 request, not blocked, at \d\d:\d\d:\d\d$/);
        assert.equal(outside['unlisted.test'][2], UNLISTED);
        assert.equal(await text(view, 'be-browsing-outside-title'), 'Not listed for this site (3)');
        assert.equal(await text(view, 'be-browsing-blocked'), null, 'a group with no domain left out');
        // Not blocked: each reached its site.
        for (const host of ['outside.example', 'unlisted.test', 'late.test', 'cdn.bank.example']) assert.equal(world.sites.reached(host, from).length, 1, host);
        // "Who owns it?" on each row, asked only on a click.
        assert.equal(await world.browser.evaluate(view, "document.querySelectorAll('#be-browsing .be-owner-button').length"), 5);

        // Kept in the session only: hosts, counts and times, no path or query.
        const record = (await kept(view)).tabs[tabId];
        assert.deepEqual(record.seen.map((e) => [e.host, e.status]).sort(), [
          ['bank.example', 'allowed'], ['cdn.bank.example', 'allowed'], ['late.test', 'outside'], ['outside.example', 'outside'], ['unlisted.test', 'outside'],
        ]);
        assert.doesNotMatch(JSON.stringify(record), /SYNTHETIC|logo|pixel|ping|browse/);
        assert.equal(await world.browser.evaluate(view, `(globalThis.browser || globalThis.chrome).storage.local.get(null).then((all) => JSON.stringify(all).includes('outside.example'))`), false, 'nothing in the local storage');

        // The side panel follows its window's active tab: the same, live (the same page: Firefox's driver finds one by its address).
        await world.browser.evaluate(view, `IlContoPanelBrowsing.show(null).then(() => true, () => true)`);
        await world.browser.front(tab);
        await until(async () => /^Example Bank, since /.test((await text(view, 'be-browsing-summary')) || ''), "the side panel shows the tab's domains");
        assert.match(await text(view, 'be-browsing-summary'), /: 2 allowed, 3 outside the list, 0 blocked\.$/);

        // Leaving the site clears the tab's domains.
        await world.browser.navigate(tab, 'https://elsewhere.example/');
        await until(async () => ((await kept(view)) || { tabs: {} }).tabs[tabId] === undefined, 'cleared off the site');
        await world.browser.evaluate(view, `IlContoPanelBrowsing.show(${tabId}).then(() => true)`);
        assert.match(await text(view, 'be-browsing-empty'), /^This tab isn't on a site an installed site script supports, so nothing is recorded here\./);
      } finally {
        if (panel) await world.browser.closeTab(panel);
        await world.browser.closeTab(view);
        await world.browser.closeTab(tab);
      }
    });

    test("during a run, the tabs the guard holds say what it blocked, by the running adapter's list; the person's tab blocks nothing", async () => {
      const accounts = 'https://bank.example/accounts';
      world.sites.state.pages.set(accounts, PAGE);
      world.sites.state.pages.set('https://bank.example/transfers', html('done'));
      world.sites.state.pages.set('https://tracker.example/collect?id=SYNTHETIC', svg);
      world.sites.state.pages.set('https://tracker.example/collect?id=SYNTHETIC-2', svg);
      const tab = await world.browser.open(accounts);
      const tabId = await send({ ilcontoTest: 'tab', prefix: accounts });
      const view = await world.browser.page('sidepanel/panel.html');
      try {
        const id = await send({ ilcontoTest: 'run-start', tabId, adapter: { kind: 'bundled', id: 'test.domains' } });
        const own = await until(async () => {
          const running = await send({ ilcontoTest: 'running' });
          return typeof running === 'number' ? running : null;
        }, "the run's own tab");
        const record = await until(async () => {
          const r = ((await kept(view)) || { tabs: {} }).tabs[own];
          // The tracker's block and the blocked write are reported apart: wait for both.
          const write = r && r.seen.some((e) => e.host === 'bank.example' && e.status === 'blocked' && e.writes >= 1);
          return write && r.seen.some((e) => e.host === 'tracker.example' && e.status === 'blocked') ? r : null;
        }, "the tracker and the write blocked in the run's tab");
        assert.ok(record.seen.some((e) => e.host === 'bank.example' && e.status === 'blocked' && e.writes === 1), 'the blocked write, once');
        // The page's CDN only the site's other adapter lists: its logo, a file under the bank's own
        // domain, the guard lets through in the run's tab (ADR-1002 decision 29), and the tab says so.
        const cdn = await until(async () => {
          const r = ((await kept(view)) || { tabs: {} }).tabs[own];
          return r && r.seen.some((e) => e.host === 'cdn.bank.example') ? r : null;
        }, "the CDN in the run's tab");
        assert.deepEqual(cdn.seen.filter((e) => e.host === 'cdn.bank.example').map((e) => e.status), ['allowed']);
        // A tab the person opens on the site during the run: the guard holds what its page starts, and it says what was blocked.
        const opened = await world.browser.open(URL_);
        const openedId = (await send({ ilcontoTest: 'tabs' })).filter((t) => t.url === URL_).map((t) => t.id).find((t) => t !== tabId && t !== own);
        const held = await until(async () => {
          const r = ((await kept(view)) || { tabs: {} }).tabs[openedId];
          return r && r.seen.some((e) => e.host === 'outside.example') ? r : null;
        }, 'the pixel blocked in the tab opened during the run');
        assert.deepEqual(held.seen.filter((e) => e.host === 'outside.example').map((e) => e.status), ['blocked']);
        assert.deepEqual(held.seen.filter((e) => e.status === 'outside' && e.host !== 'late.test'), [], 'nothing outside the list goes unblocked there (the late call may come once the run ended)');
        await world.browser.closeTab(opened);
        await world.browser.evaluate(view, `IlContoPanelBrowsing.show(${own}).then(() => true)`);
        assert.match(await text(view, 'be-browsing-blocked-title'), /^Blocked \(\d+\)$/);
        const mine = ((await kept(view)) || { tabs: {} }).tabs[tabId];
        assert.deepEqual(mine.seen.filter((e) => e.status === 'blocked'), [], "nothing blocked on the person's own tab");
        await send({ ilcontoTest: 'run-wait', id });
        await until(async () => ((await kept(view)) || { tabs: {} }).tabs[own] === undefined, "the run's tab closed, its domains gone");
      } finally {
        await world.browser.closeTab(view);
        await world.browser.closeTab(tab);
      }
    });

    test('a paused site records nothing; resumed, it records again', async () => {
      const tab = await world.browser.open(URL_);
      const tabId = await send({ ilcontoTest: 'tab', prefix: URL_ });
      const view = await world.browser.page('sidepanel/panel.html');
      try {
        await until(async () => ((await kept(view)) || { tabs: {} }).tabs[tabId], 'recorded before the pause');
        await send({ ilcontoTest: 'action', message: { action: 'pause', scope: 'site', tabId, until: 'resume' } });
        await until(async () => ((await kept(view)) || { tabs: {} }).tabs[tabId] === undefined, 'cleared once paused');
        const paused = await world.browser.open(URL_);
        const pausedId = (await send({ ilcontoTest: 'tabs' })).filter((t) => t.url === URL_).map((t) => t.id).find((id) => id !== tabId);
        await wait(3500);
        const now = (await kept(view)) || { tabs: {} };
        assert.equal(now.tabs[pausedId], undefined, 'nothing on a paused site');
        assert.equal(now.tabs[tabId], undefined);
        await world.browser.evaluate(view, `IlContoPanelBrowsing.show(${pausedId}).then(() => true)`);
        assert.equal(await text(view, 'be-browsing-empty'), "Paused on Example Bank: nothing is recorded here while the extension is paused. Resume to see the sites this tab reaches.");
        await send({ ilcontoTest: 'resume-all' });
        // Resumed, its pages load again and are recorded.
        await until(async () => ((await kept(view)) || { tabs: {} }).tabs[pausedId], 'recorded again once resumed');
        await world.browser.closeTab(paused);
      } finally {
        await send({ ilcontoTest: 'resume-all' });
        await world.browser.closeTab(view);
        await world.browser.closeTab(tab);
      }
    });
  });
}
