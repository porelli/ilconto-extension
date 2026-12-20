// SPDX-License-Identifier: AGPL-3.0-or-later
// A run's network report in both browsers (ADR-1037, Il Conto's ADR-1031;
// the sources design's test): a run that contacts an undeclared host shows
// it blocked in the report, which holds the adapter's own requests by path
// and no query value, a path segment holding the token it read withheld;
// its card on the adapter's Details page shows them apart from the domains,
// live as the run goes on, then as it ended. Synthetic sites only.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, FIXTURES, Site, suite, eventually } from './harness.mjs';

const bank = () => new Site(path.join(FIXTURES, 'crates/plugin-sdk/examples/example-site/pages'));
const URL_ = 'https://bank.example/accounts';
const KEY = 'ilconto.activity';

for (const name of BROWSERS) {
  describe(`a run's network report in ${name}`, { concurrency: false }, () => {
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
    const until = (fn, what) => eventually(fn, `never: ${what}`);

    test('an undeclared host blocked; the adapter\'s requests by path, no query value, the token withheld; live, then kept', async () => {
      const tab = await world.browser.open(URL_);
      // The adapter's Details page: its last run's card (the popup shows none since the redesign of 2026-12-19).
      const popup = await world.browser.page('runner/adapter-details.html?id=test.network-report');
      try {
        // The person is signed in: the page's storage holds the synthetic session.
        const { local } = bank().storage();
        await world.browser.evaluate(tab, `(() => { for (const [k, v] of Object.entries(${JSON.stringify(local)})) localStorage.setItem(k, v); return true; })()`);
        const token = JSON.parse(Object.values(local)[0]).access_token;
        const from = world.sites.log.length;
        const tabId = await send({ ilcontoTest: 'tab', prefix: URL_ });
        const id = await send({ ilcontoTest: 'run-start', tabId, adapter: { kind: 'bundled', id: 'test.network-report' } });

        // Live: the adapter's requests listed as they are answered, before the run ends.
        const live = await until(async () => {
          const meta = await text(popup, 'be-activity-meta');
          const requests = await text(popup, 'be-activity-requests');
          return / · Running$/.test(meta || '') && /chq-1001\/activity/.test(requests || '') ? requests : null;
        }, 'the requests live');
        assert.match(live, /GET bank\.example\/accounts/);

        const ended = await send({ ilcontoTest: 'run-wait', id });
        assert.deepEqual(ended.report.logs, ['refused: host_not_declared']);
        const report = ended.report.network;
        // The undeclared host the adapter asked for: blocked, never sent.
        assert.deepEqual(report.blocked.filter((b) => b.host === 'evil.example').map((b) => b.reads), [1]);
        assert.ok(report.blocked.some((b) => b.host === 'tracker.example'), "the page's tracker: blocked by the guard");
        assert.deepEqual(world.sites.log.slice(from).filter((e) => e.url && !e.proxied && ['evil.example', 'tracker.example'].includes(new URL(e.url).hostname)), []);
        // The site script's own requests: method, host and path, with status and size; no query, the token's segment withheld.
        assert.deepEqual(report.requests.map((r) => [r.kind, r.method, r.host, r.path]), [
          ['fetch', 'GET', 'bank.example', '/accounts'],
          ['fetch', 'GET', 'bank.example', '/accounts/chq-1001/activity'],
          ['fetch', 'GET', 'bank.example', '/s/{withheld}/accounts'],
        ]);
        assert.deepEqual(report.requests.map((r) => r.status), [404, 200, 404], "the synthetic site's answers: a query it doesn't know, a page, no such page");
        assert.ok(report.requests.every((r) => Number.isInteger(r.size) && r.size > 0));
        const kept = await world.browser.evaluate(popup, `(globalThis.browser || globalThis.chrome).storage.local.get(${JSON.stringify(KEY)}).then((got) => got[${JSON.stringify(KEY)}])`);
        for (const said of [JSON.stringify(report), JSON.stringify(kept)]) {
          assert.doesNotMatch(said, /SYNTHETIC-QUERY|\?|page=2|collect/, 'no query value, no path of the page\'s');
          assert.equal(said.includes(token), false, 'never the token the adapter read');
          assert.equal(said.includes(encodeURIComponent(token)), false);
        }

        // The card, as the run ended: the requests apart, the blocked host in the Blocked box.
        await until(async () => / · Failed: the site script asked for a site its manifest doesn't list, and was stopped: its author needs to update it \(it said: evil\.example isn't one of the manifest's hosts\)$/.test((await text(popup, 'be-activity-meta')) || ''), 'the run ended');
        assert.match(await text(popup, 'be-activity-summary'), /^\d+ contacted · 1 not contacted · \d+ blocked$/);
        assert.equal(await text(popup, 'be-activity-requests-title'), "The site script's own requests (3)");
        assert.deepEqual(await world.browser.evaluate(popup, "[...document.querySelectorAll('#be-activity-requests .be-request-line')].map((l) => l.textContent)"), [
          'GET bank.example/accounts',
          'GET bank.example/accounts/chq-1001/activity',
          'GET bank.example/s/{withheld}/accounts',
        ]);
        assert.deepEqual(await world.browser.evaluate(popup, "[...document.querySelectorAll('#be-activity-blocked .be-activity-host')].map((h) => h.textContent).filter((h) => h === 'evil.example')"), ['evil.example']);
        assert.equal(await world.browser.evaluate(popup, "document.getElementById('be-activity-blocked').closest('.be-group').className"), 'be-group be-tone-bad');
      } finally {
        await world.browser.closeTab(popup);
        await world.browser.closeTab(tab);
      }
    });
  });
}
