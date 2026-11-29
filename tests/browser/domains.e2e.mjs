// SPDX-License-Identifier: AGPL-3.0-or-later
// A run's domains in both browsers (ADR-1002, decision 14; the user's
// request of 2026-11-25): live while the run goes on, then kept as the
// adapter's last run, in the toolbar popup, the side panel (its Network
// section, tests/browser/network.e2e.mjs) and the adapters page. The synthetic bank is contacted; two of the adapter's declared
// hosts are not; a synthetic tracker the extension may reach, a host it
// may not (*.test) and a write to the bank are blocked, the write said as
// such. Each domain says what it is; nothing but hosts, kinds of method,
// counts and times is kept; the popup holds it at 340px and at 200% zoom.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, FIXTURES, Site, suite } from './harness.mjs';

const bank = () => new Site(path.join(FIXTURES, 'crates/plugin-sdk/examples/example-site/pages'));
const URL_ = 'https://bank.example/accounts';
const KEY = 'ilconto.activity';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const UNLISTED = "Not one of this adapter's domains; not in a known list";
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

    test('live while the run goes on, then kept as its last run, in the popup, the side panel and the adapters page', async () => {
      const tab = await world.browser.open(URL_);
      const from = world.sites.log.length;
      const found = await send({ ilcontoTest: 'tab', prefix: URL_ });
      const popup = await world.browser.page('runner/popup.html');
      let panel;
      try {
        const id = await send({ ilcontoTest: 'run-start', tabId: found, adapter: { kind: 'bundled', id: 'test.domains' } });
        // Live: the bank reached and the tracker blocked, while the run waits.
        let live = null;
        for (let i = 0; i < 80 && live === null; i += 1) {
          const title = await text(popup, 'be-activity-title');
          const blocked = await text(popup, 'be-activity-blocked');
          if (title === 'Domains during this run' && /tracker\.example/.test(blocked || '')) live = { title, blocked };
          else await wait(100);
        }
        assert.ok(live !== null, 'the popup shows the run live');
        assert.match(await text(popup, 'be-activity-meta'), /^Test Domains · from \d\d:\d\d:\d\d · Running$/);
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-activity-summary').getAttribute('role')"), 'status');
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-activity-summary').getAttribute('aria-live')"), 'off', 'not announced at each change while live');

        const ended = await send({ ilcontoTest: 'run-wait', id });
        const sent = JSON.parse(ended.report.logs[0]);
        assert.deepEqual([sent.tracker, sent.unlisted, sent.write, sent.read], ['blocked', 'blocked', 'blocked', 'answered 200']);
        // The page's own write stays blocked and stops nothing (the user's decision of 2026-11-29).
        assert.equal(ended.report.result.outcome, 'complete', JSON.stringify(ended.report.result));
        // Nothing blocked reached a site.
        assert.deepEqual(world.sites.log.slice(from).filter((e) => e.url && !e.proxied && (new URL(e.url).hostname === 'tracker.example' || new URL(e.url).pathname === '/transfers')), []);

        // The last run, as kept: hosts, kinds of method, counts and times; a blocked write's method and path.
        let record = await kept(popup);
        for (let i = 0; i < 50 && record.runs['test.domains'].live; i += 1) {
          await wait(100);
          record = await kept(popup);
        }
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

        // The popup: the three groups, their counts in the headings, what each domain is.
        for (let i = 0; i < 50 && (await text(popup, 'be-activity-title')) !== 'Domains during the last run'; i += 1) await wait(100);
        assert.equal(await text(popup, 'be-activity-title'), 'Domains during the last run');
        assert.match(await text(popup, 'be-activity-meta'), /^Test Domains · \d\d:\d\d:\d\d to \d\d:\d\d:\d\d · Complete$/);
        assert.match(await text(popup, 'be-activity-summary'), /^2 contacted · 2 not contacted · \d+ blocked, 1 with a write$/);
        assert.equal(await text(popup, 'be-activity-contacted-title'), 'Contacted (2)');
        assert.equal(await text(popup, 'be-activity-not-contacted-title'), 'Not contacted (2)');
        assert.equal(await text(popup, 'be-activity-requests-title'), "The adapter's own requests (1)");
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
          ['auth.idp.example', 'Allowed by the adapter: Signs you in to Example Bank'],
        ]);
        const shown = Object.fromEntries((await rows(popup, 'be-activity-blocked')).map((r) => [r[0], r]));
        assert.equal(shown['tracker.example'][1], '2 reads');
        assert.equal(shown['tracker.example'][2], NOTE, 'a known blocked host says its note instead of the fallback');
        assert.deepEqual(shown['tracker.example'][3], ['blocked, as expected']);
        assert.match(shown['unlisted.test'][1], /^\d+ unseen$/);
        assert.equal(shown['unlisted.test'][2], UNLISTED, 'one the manifest names nothing of, the fallback');
        // The run's notice, in the popup: the known host with its note.
        await world.browser.evaluate(popup, `IlContoPopup.show({ id: ${found}, windowId: 0 }).then(() => true)`);
        assert.match(await text(popup, 'be-notice-hosts'), new RegExp(`tracker\\.example \\(${NOTE}\\): GET at \\d\\d:\\d\\d:\\d\\d`));
        assert.match(await text(popup, 'be-notice-hosts'), /unlisted\.test: a request at /);
        assert.equal(shown['bank.example'][1], '1 write');
        assert.deepEqual(shown['bank.example'][3], ['1 write blocked'], 'a write is a badge of its own');
        assert.equal(shown['bank.example'][2], 'Example Bank');
        // The page's own CDN, not declared: the bank's, its files let through, said so once, by the
        // shared line from Il Conto's report (ADR-1002 decision 29; `own_files`, its ADR-0987).
        const cdn = (await plainRows(popup, 'be-activity-contacted')).find((r) => r[0] === 'cdn.bank.example');
        assert.deepEqual(cdn.slice(1, 3), ["The site's own files (bank.example)", cdn[2]]);
        assert.match(cdn[2], /^\d+ reads$/);
        assert.equal(cdn.filter((t) => t === "The site's own files (bank.example)").length, 1);
        // Nothing links out: the adapter's name links to its Details page, the extension's own.
        assert.deepEqual(await world.browser.evaluate(popup, "[...document.querySelectorAll('#be-activity a')].map((a) => [a.textContent, a.protocol.startsWith('http'), new URL(a.href).pathname + new URL(a.href).search])"),
          [['Test Domains', false, '/runner/adapter-details.html?id=test.domains']]);
        // Headings for each group, lists named by them.
        assert.deepEqual(await world.browser.evaluate(popup, "[...document.querySelectorAll('#be-activity ul')].map((u) => document.getElementById(u.getAttribute('aria-labelledby')).tagName)"), ['H4', 'H4', 'H4', 'H4']);

        // In the popup's 340px, and at 200% zoom (its 800x600 as 400x300):
        // every row fits its width, and the page doesn't scroll sideways.
        const fits = () => world.browser.evaluate(popup, `(() => {
          const section = document.getElementById('be-activity');
          const wide = [...section.querySelectorAll('*')].filter((n) => n.getBoundingClientRect().right > section.getBoundingClientRect().right + 0.5).length;
          return { body: document.body.getBoundingClientRect().width, section: section.scrollWidth <= section.clientWidth, wide, width: document.scrollingElement.scrollWidth, client: document.scrollingElement.clientWidth };
        })()`);
        await world.browser.viewport(popup, 25, 25);
        const narrow = await fits();
        assert.equal(narrow.body, 340);
        assert.deepEqual([narrow.section, narrow.wide], [true, 0], 'every row fits the popup');
        await world.browser.viewport(popup, 400, 300);
        const zoomed = await fits();
        assert.deepEqual([zoomed.section, zoomed.wide], [true, 0]);
        assert.ok(zoomed.width <= zoomed.client, `no sideways scroll at 200%: ${zoomed.width} in ${zoomed.client}`);

        // The side panel shows the same under its log (its Network section), for the bank's tab.
        panel = await world.browser.page('sidepanel/panel.html');
        const again = await world.browser.open(URL_);
        for (let i = 0; i < 50 && (await text(panel, 'be-network-adapter')) !== 'Test Domains'; i += 1) await wait(100);
        assert.equal(await text(panel, 'be-network-adapter'), 'Test Domains');
        assert.match(await text(panel, 'be-network-meta'), /^\d\d:\d\d:\d\d to \d\d:\d\d:\d\d · Complete$/);
        assert.equal(await text(panel, 'be-network-not-contacted-title'), 'Not contacted (2)');
        const inPanel = Object.fromEntries((await rows(panel, 'be-network-blocked')).map((r) => [r[0], r]));
        assert.equal(inPanel['tracker.example'][2], NOTE, "the side panel's Network section says the note too");
        await world.browser.closeTab(again);
        await world.browser.closeTab(panel);
        panel = undefined;

        // Its Details page: the known blocked hosts, said to stay blocked, and its last run's blocked tracker with its note.
        const details = await world.browser.page('runner/adapter-details.html?id=test.domains');
        try {
          for (let i = 0; i < 100 && (await text(details, 'be-known-title')) !== 'Known blocked hosts'; i += 1) await wait(100);
          for (let i = 0; i < 100 && (await world.browser.evaluate(details, "document.getElementById('be-details').hidden")); i += 1) await wait(100);
          assert.equal(await text(details, 'be-known-title'), 'Known blocked hosts');
          assert.match(await text(details, 'be-known-note'), /They stay blocked: listing them allows nothing\.$/);
          assert.deepEqual(await plainRows(details, 'be-known'), [['tracker.example', ` ${NOTE}`]]);
          assert.equal(await world.browser.evaluate(details, "document.getElementById('be-known-none').hidden"), true);
          assert.doesNotMatch(await text(details, 'be-hosts'), /tracker\.example/, 'not among the domains it may reach');
          for (let i = 0; i < 50 && !(await text(details, 'be-activity-blocked')); i += 1) await wait(100);
          const ran = Object.fromEntries((await rows(details, 'be-activity-blocked')).map((r) => [r[0], r]));
          assert.equal(ran['tracker.example'][2], NOTE);
          assert.match(await text(details, 'be-notice-hosts'), new RegExp(`tracker\\.example \\(${NOTE}\\): GET at `));
        } finally {
          await world.browser.closeTab(details);
        }

        // The adapters page: this adapter's last run, and another that hasn't run.
        const adapters = await world.browser.page('runner/adapters.html');
        try {
          const entry = (id) => world.browser.evaluate(adapters, `(() => { const li = document.querySelector('li[data-id=${JSON.stringify(id)}]'); return li ? li.querySelector('.be-adapter-activity').textContent : null; })()`);
          let mine = null;
          for (let i = 0; i < 50 && !mine; i += 1) {
            mine = await entry('test.domains');
            if (!mine) await wait(100);
          }
          assert.match(mine, /^Domains in Test Domains's last runDomains during the last run/);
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
