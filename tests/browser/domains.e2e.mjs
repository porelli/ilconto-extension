// SPDX-License-Identifier: AGPL-3.0-or-later
// A run's domains in both browsers (ADR-1002, decision 14; the user's
// request of 2026-11-25): live while the run goes on, then kept as the
// adapter's last run, on its Details page, the side panel (its Network
// section, tests/browser/network.e2e.mjs) and the adapters page; what it
// blocked, folded under its last run in the toolbar popup over its site
// (the popup shows no run card since the redesign of 2026-12-19). The synthetic bank is contacted; two of the adapter's declared
// hosts are not; a synthetic tracker the extension may reach, a host it
// may not (*.test) and a write to the bank are blocked, the write said as
// such. Each domain says what it is; nothing but hosts, kinds of method,
// counts and times is kept; the card holds at 320px and at 200% zoom.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, FIXTURES, settled, Site, suite } from './harness.mjs';
import { screen } from './exporting.mjs';

const bank = () => new Site(path.join(FIXTURES, 'crates/plugin-sdk/examples/example-site/pages'));
const URL_ = 'https://bank.example/accounts';
const KEY = 'ilconto.activity';
const UNLISTED = "Not one of this site script's sites; not in a known list";
/** The note test.domains's manifest gives the tracker, a known blocked host (ADR-1011). */
const NOTE = 'A synthetic tracker the page loads, not needed, blocked';

for (const name of BROWSERS) {
  describe(`a run's domains in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
      world.sites.state.site = bank();
    });
    after(() => world.close());

    const send = async (message) => {
      const answer = await world.browser.send(message);
      if (!answer.ok) throw new Error(answer.error);
      return answer.value;
    };
    const text = (page, id) => world.browser.evaluate(page, `(document.getElementById(${JSON.stringify(id)}) || { textContent: null }).textContent`);
    /** The rows of one group: each row's host, its counts, what it is and its badges (ADR-1037's card, its lines the shared pages', ADR-1041). */
    const rows = (page, id) => world.browser.evaluate(page, `[...(document.getElementById(${JSON.stringify(id)}) || { children: [] }).children].map((li) => {
      const one = (c) => (li.querySelector(':scope > .' + c) || { textContent: null }).textContent;
      return [one('be-activity-host'), one('be-activity-count'), one('be-activity-what'), [...li.querySelectorAll(':scope > .be-badge')].map((b) => b.textContent)];
    })`);
    /** A list's rows, each its children's text. */
    const plainRows = (page, id) => world.browser.evaluate(page, `[...(document.getElementById(${JSON.stringify(id)}) || { children: [] }).children].map((li) => [...li.children].map((s) => s.textContent))`);
    /** The rows of a group nothing reached: host and what it is. */
    const unused = async (page, id) => (await rows(page, id)).map((r) => [r[0], r[2]]);
    const kept = (page) => world.browser.evaluate(page, `(globalThis.browser || globalThis.chrome).storage.local.get(${JSON.stringify(KEY)}).then((got) => got[${JSON.stringify(KEY)}] || null)`);

    test('live while the run goes on, then kept as its last run, on its Details page, in the side panel and the adapters page; the popup folds what it blocked', async () => {
      const tab = await world.browser.open(URL_);
      const from = world.sites.log.length;
      const found = await send({ ilcontoTest: 'tab', prefix: URL_ });
      // Its Details page: its last run's card, live.
      const popup = await world.browser.page('runner/adapter-details.html?id=test.domains');
      let panel;
      try {
        const id = await send({ ilcontoTest: 'run-start', tabId: found, adapter: { kind: 'bundled', id: 'test.domains' } });
        // Live: the bank reached and the tracker blocked, while the run waits.
        const live = await settled(async () => {
          const title = await text(popup, 'be-activity-title');
          const blocked = await text(popup, 'be-activity-blocked');
          return title === 'Sites in this run' && /tracker\.example/.test(blocked || '');
        });
        assert.ok(live, 'its Details page shows the run live');
        assert.match(await text(popup, 'be-activity-meta'), /^Test Domains · from \d\d:\d\d:\d\d · Running$/);
        // One status region on the page, its own (step 5): the live summary isn't announced at each change.
        assert.deepEqual(await world.browser.evaluate(popup, "[...document.querySelectorAll('[role=status], [role=alert], [aria-live]:not([aria-live=off])')].filter((n) => !n.hidden).map((n) => n.id)"), ['be-status']);
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-activity-summary').getAttribute('role')"), null);

        const ended = await send({ ilcontoTest: 'run-wait', id });
        const sent = JSON.parse(ended.report.logs[0]);
        assert.deepEqual([sent.tracker, sent.unlisted, sent.write, sent.read], ['blocked', 'blocked', 'blocked', 'answered 200']);
        // The page's own write stays blocked and stops nothing (the user's decision of 2026-11-29).
        assert.equal(ended.report.result.outcome, 'complete', JSON.stringify(ended.report.result));
        // Nothing blocked reached a site.
        assert.deepEqual(world.sites.log.slice(from).filter((e) => e.url && !e.proxied && (new URL(e.url).hostname === 'tracker.example' || new URL(e.url).pathname === '/transfers')), []);

        // The last run, as kept: hosts, kinds of method, counts and times; a blocked write's method and path.
        let record;
        await settled(async () => !(record = await kept(popup)).runs['test.domains'].live);
        const run = record.runs['test.domains'];
        assert.equal(record.latest, 'test.domains');
        assert.equal(run.live, false);
        const contacted = Object.fromEntries(run.contacted.map((e) => [e.host, e]));
        const blocked = Object.fromEntries(run.blocked.map((e) => [e.host, e]));
        assert.ok(contacted['bank.example'].reads >= 2, JSON.stringify(run.contacted));
        assert.equal(contacted['api.bank.example'], undefined);
        assert.equal(blocked['tracker.example'].reads, 2, 'counted per request, the extension seeing its method');
        assert.equal(blocked['unlisted.test'].unknown >= 1, true, "a host the extension may not reach: from the page's timing, method not seen");
        assert.equal(blocked['bank.example'].writes, 1, 'the blocked write');
        // Firefox adds what each contacted host's certificate is issued to (decision 17).
        // Firefox adds the certificate of a host webRequest saw (decision 17); the page's own files from its CDN, let through by rule (decision 29), may be its timing's.
        for (const e of run.contacted) assert.deepEqual(Object.keys(e).filter((k) => k !== 'certificate' || e.host !== 'cdn.bank.example').sort(), ['first', 'host', 'last', 'reads', 'writes', ...(name === 'firefox' && e.host !== 'cdn.bank.example' ? ['certificate'] : [])].sort());
        assert.ok(contacted['cdn.bank.example'].reads >= 2, "the page's style sheet and logo from the bank's own CDN, let through (ADR-1002 decision 29)");
        assert.equal(blocked['cdn.bank.example'], undefined);
        assert.deepEqual(run.own_domains, ['bank.example']);
        if (name === 'firefox') assert.equal(contacted['bank.example'].certificate, 'Il Conto Test Sites');
        for (const e of run.blocked) assert.deepEqual(Object.keys(e).sort(), ['first', 'host', 'last', 'reads', 'unknown', 'writes', ...(e.host === 'tracker.example' ? ['note'] : []), ...(e.host === 'bank.example' ? ['blocked_writes'] : [])].sort());
        assert.deepEqual(blocked['bank.example'].blocked_writes, [{ method: 'POST', path: '/transfers', query: false, count: 1, refused: false }]);
        assert.equal(blocked['tracker.example'].note, NOTE, "kept with the host, as the runtime's knownNote gives it");
        // The adapter's own request, by path (ADR-1037); the page's, by domain only.
        assert.deepEqual(run.requests.map((r) => [r.kind, r.method, r.host, r.path, r.status]), [['fetch', 'GET', 'bank.example', '/accounts', 200]]);
        assert.deepEqual(run.outcome, { outcome: 'complete', reason: null });
        assert.doesNotMatch(JSON.stringify(record), /SYNTHETIC|collect|pixel|amount/, 'no path of the page\'s reads, no query or body');

        // The card: the three groups, their counts in the headings, what each domain is.
        await settled(async () => (await text(popup, 'be-activity-title')) === 'Sites in the last run');
        assert.equal(await text(popup, 'be-activity-title'), 'Sites in the last run');
        assert.match(await text(popup, 'be-activity-meta'), /^Test Domains · \d\d:\d\d:\d\d to \d\d:\d\d:\d\d · Complete$/);
        assert.match(await text(popup, 'be-activity-summary'), /^2 contacted · 2 not contacted · \d+ blocked, 1 with a write$/);
        assert.equal(await text(popup, 'be-activity-contacted-title'), 'Contacted (2)');
        assert.equal(await text(popup, 'be-activity-not-contacted-title'), 'Not contacted (2)');
        assert.equal(await text(popup, 'be-activity-requests-title'), "The site script's own requests (1)");
        assert.deepEqual(await plainRows(popup, 'be-activity-requests'), [['GET bank.example/accounts', (await plainRows(popup, 'be-activity-requests'))[0][1]]]);
        assert.match((await plainRows(popup, 'be-activity-requests'))[0][1], /^200, \d+(\.\d)? (B|kB)$/);
        const [bankRow] = await rows(popup, 'be-activity-contacted');
        assert.equal(bankRow[0], 'bank.example');
        assert.match(bankRow[1], /^\d+ reads$/);
        assert.equal(bankRow[2], 'Example Bank');
        assert.match(await world.browser.evaluate(popup, "document.querySelector('#be-activity-contacted .be-activity-when').textContent"), /^\d\d:\d\d:\d\d to \d\d:\d\d:\d\d$/);
        // Each group its colour and icon: the boxes' tones.
        assert.deepEqual(await world.browser.evaluate(popup, "[...document.querySelectorAll('#be-activity .be-group')].map((g) => [g.className, getComputedStyle(g.querySelector('h4'), '::before').content !== 'none'])"),
          [['be-group be-tone-own be-requests', false], ['be-group be-tone-ok', true], ['be-group be-tone-idle', true], ['be-group be-tone-bad', true]]);
        // No explanation unless asked.
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-activity-explain').open"), false);
        assert.deepEqual(await unused(popup, 'be-activity-not-contacted'), [
          ['api.bank.example', 'Example Bank'],
          ['auth.idp.example', 'Allowed by the site script: Signs you in to Example Bank'],
        ]);
        const shown = Object.fromEntries((await rows(popup, 'be-activity-blocked')).map((r) => [r[0], r]));
        assert.equal(shown['tracker.example'][1], '2 reads');
        assert.equal(shown['tracker.example'][2], NOTE, 'a known blocked host says its note instead of the fallback');
        assert.deepEqual(shown['tracker.example'][3], ['blocked, as expected']);
        assert.match(shown['unlisted.test'][1], /^\d+ unseen$/);
        assert.equal(shown['unlisted.test'][2], UNLISTED, 'one the manifest names nothing of, the fallback');
        // What it blocked, folded under its last run in the popup over its tab: the known host with its note.
        const over = await world.browser.page('runner/popup.html');
        try {
          await world.browser.evaluate(over, `IlContoPopup.show({ id: ${found}, windowId: 0 }).then(() => true)`);
          const folded = await settled(async () => {
            const hosts = await world.browser.evaluate(over, "[...document.querySelectorAll('#be-popup-blocked li')].map((li) => li.textContent)");
            return hosts.length > 0 && hosts;
          });
          // Each host, its note if it has one, then "unexpected" when an earlier run didn't block it too.
          assert.ok(folded.some((h) => h.startsWith(`tracker.example (${NOTE})`)), JSON.stringify(folded));
          assert.ok(folded.some((h) => /^unlisted\.test(unexpected)?$/.test(h)), JSON.stringify(folded));
        } finally {
          await world.browser.closeTab(over);
        }
        assert.equal(shown['bank.example'][1], '1 write');
        assert.deepEqual(shown['bank.example'][3], ['1 write blocked'], 'a write is a badge of its own');
        assert.equal(shown['bank.example'][2], 'Example Bank');
        // The page's own CDN, not declared: the bank's, its files let through, said so once, by the
        // shared line from Il Conto's report (ADR-1002 decision 29; `own_files`, its ADR-0987).
        const cdn = (await plainRows(popup, 'be-activity-contacted')).find((r) => r[0] === 'cdn.bank.example');
        assert.deepEqual(cdn.slice(1, 3), ["The site's own files (bank.example)", cdn[2]]);
        assert.match(cdn[2], /^\d+ reads$/);
        assert.equal(cdn.filter((t) => t === "The site's own files (bank.example)").length, 1);
        // Nothing links out (on its own Details page, nor to it).
        assert.deepEqual(await world.browser.evaluate(popup, "[...document.querySelectorAll('#be-activity a')].map((a) => a.href)"), []);
        // Headings for each group, lists named by them.
        assert.deepEqual(await world.browser.evaluate(popup, "[...document.querySelectorAll('#be-activity ul')].map((u) => document.getElementById(u.getAttribute('aria-labelledby')).tagName)"), ['H4', 'H4', 'H4', 'H4']);

        // At 320px, and at 200% zoom of a popup's 800x600 (400x300):
        // every row fits its width, and the page doesn't scroll sideways.
        const fits = () => world.browser.evaluate(popup, `(() => {
          const section = document.getElementById('be-activity');
          const wide = [...section.querySelectorAll('*')].filter((n) => n.getBoundingClientRect().right > section.getBoundingClientRect().right + 0.5).length;
          return { body: document.body.getBoundingClientRect().width, section: section.scrollWidth <= section.clientWidth, wide, width: document.scrollingElement.scrollWidth, client: document.scrollingElement.clientWidth };
        })()`);
        await world.browser.viewport(popup, 320, 600);
        const narrow = await fits();
        assert.deepEqual([narrow.section, narrow.wide], [true, 0], 'every row fits at 320px');
        assert.ok(narrow.width <= narrow.client, `no sideways scroll at 320px: ${narrow.width} in ${narrow.client}`);
        await world.browser.viewport(popup, 400, 300);
        const zoomed = await fits();
        assert.deepEqual([zoomed.section, zoomed.wide], [true, 0]);
        assert.ok(zoomed.width <= zoomed.client, `no sideways scroll at 200%: ${zoomed.width} in ${zoomed.client}`);

        // The side panel shows the same in the history of the site script's screen (its last run's network), for the bank's tab.
        panel = await world.browser.page('sidepanel/panel.html');
        const again = await world.browser.open(URL_);
        await screen(world, panel, 'bundled:test.domains');
        await world.browser.evaluate(panel, "(() => { document.getElementById('be-history').open = true; return true; })()");
        await settled(async () => (await text(panel, 'be-network-adapter')) === 'Test Domains');
        assert.equal(await text(panel, 'be-network-adapter'), 'Test Domains');
        assert.match(await text(panel, 'be-network-meta'), /^\d\d:\d\d:\d\d to \d\d:\d\d:\d\d · Complete$/);
        assert.equal(await text(panel, 'be-network-not-contacted-title'), 'Not contacted (2)');
        const inPanel = Object.fromEntries((await rows(panel, 'be-network-blocked')).map((r) => [r[0], r]));
        assert.equal(inPanel['tracker.example'][2], NOTE, "the side panel's history says the note too");
        await world.browser.closeTab(again);
        await world.browser.closeTab(panel);
        panel = undefined;

        // Its Details page (the one open: Firefox's driver finds a page by its address): the known blocked hosts,
        // said to stay blocked, and its last run's blocked tracker with its note.
        const details = popup;
        {
          await settled(async () => (await text(details, 'be-known-title')) === 'Known blocked hosts');
          await settled(async () => !(await world.browser.evaluate(details, "document.getElementById('be-details').hidden")));
          assert.equal(await text(details, 'be-known-title'), 'Known blocked hosts');
          assert.match(await text(details, 'be-known-note'), /They stay blocked: listing them allows nothing\.$/);
          assert.deepEqual(await plainRows(details, 'be-known'), [['tracker.example', ` ${NOTE}`]]);
          assert.equal(await world.browser.evaluate(details, "document.getElementById('be-s-known').hidden"), false);
          assert.doesNotMatch(await text(details, 'be-hosts'), /tracker\.example/, 'not among the domains it may reach');
          await settled(() => text(details, 'be-activity-blocked'));
          const ran = Object.fromEntries((await rows(details, 'be-activity-blocked')).map((r) => [r[0], r]));
          assert.equal(ran['tracker.example'][2], NOTE);
          assert.match(await text(details, 'be-notice-hosts'), new RegExp(`tracker\\.example \\(${NOTE}\\): GET at `));
        }

        // The adapters page: this adapter's last run, and another that hasn't run.
        const adapters = await world.browser.page('runner/adapters.html');
        try {
          const entry = (id) => world.browser.evaluate(adapters, `(() => { const li = document.querySelector('li[data-id=${JSON.stringify(id)}]'); return li ? li.querySelector('.be-adapter-activity').textContent : null; })()`);
          const mine = await settled(() => entry('test.domains'));
          assert.match(mine, /^Sites in Test Domains's last runSites in the last run/);
          assert.match(mine, /Contacted \(2\).*Not contacted \(2\).*Blocked \(\d+\)/);
          assert.match(await entry('test.slow'), /It has not run in this browser yet\./);
        } finally {
          await world.browser.closeTab(adapters);
        }
      } finally {
        if (panel) await world.browser.closeTab(panel);
        await world.browser.closeTab(popup);
        await world.browser.closeTab(tab);
      }
    });
  });
}
