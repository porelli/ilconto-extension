// SPDX-License-Identifier: AGPL-3.0-or-later
// X-3b's bundled adapters (adapters/<name>/, ADR-1003, tests/helpers/bundled.mjs) in both browsers: each,
// run by the extension on its synthetic pages (served for its own hosts by
// the local proxy, never reached), gives exactly what its harness run gives
// (its expected.json, tests/adapters-x3b.test.mjs); and during its run the
// guard holds the page to its manifest: page code sending to a host it
// doesn't declare, or a POST it doesn't declare, reaches nothing, is in the
// run's notice (a write with its path), and the run goes on (ADR-1002
// decisions 26 and 27).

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
  return { dir, manifest: readJson(path.join(dir, 'adapter.json')), setup, expected: readJson(path.join(dir, 'expected.json')), site: new Site(path.resolve(dir, setup.pages)) };
}).sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));

/** A manifest's host patterns, without their purposes (a host may be `{host, purpose}`, ADR-1009). */
const hostNames = (manifest) => manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));

/** Scripts from the site itself only (no eval, no inline script), its APIs on its own hosts. */
const strict = (hosts) => `default-src 'self' ${hosts.map((h) => `https://${h}`).join(' ')}; script-src 'self'; object-src 'none'`;

for (const name of BROWSERS) {
  describe(`X-3b's bundled adapters in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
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
      const pings = (a.setup.page.sent_headers || []).map((h) => `fetch(${JSON.stringify(`https://${h.host}/__synthetic/ping`)}, { headers: { ${JSON.stringify(h.name)}: ${JSON.stringify(h.value)} } }).catch(() => {});`).join('\n');
      const app = pings === '' ? '' : `addEventListener('load', () => setTimeout(() => {\n${pings}\n}, 1000));`;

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
        const leak = `if (sessionStorage.getItem('__ilconto_leak') === '1') {
  fetch('https://tracker.test/pixel?id=1').catch(() => {});
  fetch('https://${hosts[0]}/__synthetic/transfer', { method: 'POST', body: 'to=elsewhere' }).catch(() => {});
}`;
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
          const other = `if (sessionStorage.getItem('__ilconto_leak') === '1') {
  fetch(${JSON.stringify(`${narrowed.url}?__synthetic=other-call`)}, ${JSON.stringify(init)}).catch(() => {});
}`;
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

    test('no rule of the guard is left once the runs end', async () => {
      const rules = await world.browser.send({ ilcontoTest: 'rules' });
      assert.deepEqual(rules.value, []);
    });
  });
}
