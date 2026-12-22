// SPDX-License-Identifier: AGPL-3.0-or-later
// X-3c's bundled adapters (adapters/<name>, ADR-1003, tests/helpers/bundled.mjs) in both browsers: each, run
// on its synthetic pages served at its own hosts (only through the tests'
// proxy, nothing leaves the machine), gives exactly what the Node harness
// gives (tests/adapters-x3c.test.mjs, its expected.json); and the guard holds the
// page to the adapter's manifest while it runs: an undeclared host is
// blocked and listed, the page's own undeclared writes blocked and listed with
// their paths while the run goes on (ADR-1002 decisions 26 and 27), and
// neither reaches a site. Morgan Stanley's app gets its tokens from a POST
// of its own as it loads, and calls nothing without them: declared as a
// write (1.0.2), it reads; as 1.0.1 ran, the guard refused it and the run
// ended signed out (the operator's report of 2026-12-19).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { ROOT } from './extension.mjs';
import { STREAMS } from '../helpers/bundled.mjs';
import { BROWSERS, expectedOf, runOn, Site, suite } from './harness.mjs';

const ADAPTERS = path.join(ROOT, 'adapters');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const NAMES = STREAMS.x3c;
/** Morgan Stanley at Work's page's token exchange, a read its manifest declares as a write. */
const MS_TOKENS = 'https://atwork.morganstanley.com/rest/participant/v2/auth/tokens';
/** Morgan Stanley at Work as it ran before 1.0.2: its code, its manifest without the token exchange. */
const MS_UNDECLARED = 'test.morgan-stanley-undeclared';

function bundled(name) {
  const dir = path.join(ADAPTERS, name);
  const setup = readJson(path.join(dir, 'harness.json'));
  return {
    manifest: readJson(path.join(ADAPTERS, name, 'adapter.json')),
    setup,
    site: new Site(path.join(dir, setup.pages)),
    expected: readJson(path.join(dir, 'expected.json')),
  };
}

/** A manifest's host patterns, without their purposes (a host may be `{host, purpose}`, ADR-1009). */
const hostNames = (manifest) => manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));

/**
 * The page's own script: the headers its app sends as it loads (each to its
 * path, ADR-1009: a GraphQL query to `/graphql`, a read elsewhere; the
 * headers of one path in one request), then `more`.
 */
function app(world, a, more = '') {
  // Morgan Stanley's app first exchanges its tokens; refused, it never calls its APIs.
  const exchange = a.manifest.institutions[0].domain === 'morganstanley.com';
  const origin = new URL(a.setup.page.url).origin;
  const byPath = new Map();
  for (const h of a.setup.page.sent_headers || []) {
    const key = `https://${h.host}${h.path || '/graphql'}`;
    byPath.set(key, { ...byPath.get(key), [h.name]: h.value });
  }
  const sent = [...byPath].map(([url, headers]) => (new URL(url).pathname === '/graphql'
    ? `fetch(${JSON.stringify(url)}, { method: 'POST', headers: { ...${JSON.stringify(headers)}, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'query Ping { ping }' }) }).catch(() => {});`
    : `fetch(${JSON.stringify(url)}, { headers: ${JSON.stringify(headers)} }).catch(() => {});`));
  const code = exchange
    ? `fetch(${JSON.stringify(MS_TOKENS)}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((r) => {
  if (!r.ok) return;
  ${sent.join('\n  ')}
}, () => {});\n${more}`
    : [...sent, more].join('\n');
  world.sites.state.pages.set(`${origin}/__test/app.js`, { status: 200, type: 'text/javascript', body: Buffer.from(code) });
  world.sites.state.inject = (url) => (url.origin === origin ? '<script src="/__test/app.js"></script>' : '');
}

const run = (world, a, setup = a.setup.page) => runOn(world, {
  site: a.site,
  url: a.setup.page.url,
  setup,
  adapter: { kind: 'bundled', id: a.manifest.id },
  since: a.setup.since,
  clock: { now: Date.parse(a.setup.now) },
});

for (const name of BROWSERS) {
  describe(`X-3c's bundled adapters in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name, { variants: [{ from: 'morgan-stanley', id: MS_UNDECLARED, manifest: (m) => ({ ...m, writes: m.writes.filter((w) => w.url !== MS_TOKENS) }) }] });
      world.sites.state.csp = "default-src 'self' https://*.example; script-src 'self'; object-src 'none'";
    });
    after(() => world.close());

    for (const id of NAMES) {
      const a = bundled(id);
      const reached = (from, test) => world.sites.log.slice(from).filter((e) => e.url && !e.proxied && test(new URL(e.url), e));

      test(`${id} gives what the harness gives`, async () => {
        world.sites.state.hosts = new Set(a.site.hosts());
        app(world, a);
        try {
          const report = await run(world, a);
          const { result, outputs } = expectedOf(report);
          assert.deepEqual({ result, outputs }, a.expected);
          assert.deepEqual(report.adapter, { kind: 'bundled', id: a.manifest.id, version: a.manifest.version });
        } finally {
          world.sites.state.inject = null;
        }
      });

      test(`${id}: what the page sends past its manifest is blocked, its own writes listed with their paths, and the run goes on`, async () => {
        world.sites.state.hosts = new Set(a.site.hosts());
        const origin = new URL(a.setup.page.url).origin;
        const from = world.sites.log.length;
        // Only in the run's tab: the person's tab loads before the flag is set
        // (runOn sets its storage once it loaded), the run's copy has it.
        app(world, a, `if (sessionStorage.getItem('ilconto-test-guard') === '1') {
          fetch('https://tracker.example/pixel?id=1').catch(() => {});
          fetch(${JSON.stringify(`${origin}/api/transfers`)}, { method: 'POST', body: 'amount=1' }).catch(() => {});
          fetch(${JSON.stringify(`${origin}/__synthetic/keepalive?ts=SYNTHETIC-1`)}, { method: 'POST', keepalive: true }).catch(() => {});
        }`);
        try {
          const report = await run(world, a, { ...a.setup.page, session_storage: { 'ilconto-test-guard': '1' } });
          // The page's own writes to its host (as NetBenefits' page sends one the adapter can't
          // declare, the live write_blocked of 2026-11-29): blocked, listed with their paths, and the
          // run goes on with what it read (the user's decision of 2026-11-29).
          const { result, outputs } = expectedOf(report);
          assert.deepEqual({ result, outputs }, a.expected);
          assert.equal(report.notice.write, false);
          const host = new URL(origin).hostname;
          assert.deepEqual([...report.notice.page_writes].sort(), [`POST ${host}/__synthetic/keepalive with a query`, `POST ${host}/api/transfers`]);
          const kept = report.network.blocked.find((b) => b.host === host);
          assert.deepEqual(kept.blocked_writes.map((w) => [w.method, w.path, w.query, w.refused]).sort(), [['POST', '/__synthetic/keepalive', true, false], ['POST', '/api/transfers', false, false]]);
          assert.doesNotMatch(JSON.stringify([report.notice, report.network]), /SYNTHETIC-1|amount=/, 'never the query or the body');
          const hosts = report.notice.blocked.map((b) => `${b.method} ${b.host}`);
          assert.ok(hosts.includes('GET tracker.example'), hosts.join());
          assert.ok(hosts.includes(`POST ${new URL(origin).hostname}`), hosts.join());
          assert.match(report.notice.text, new RegExp(`may reach only ${hostNames(a.manifest).join(', ').replaceAll('.', '\\.')}\\.$`));
          assert.deepEqual(reached(from, (u) => u.hostname === 'tracker.example'), []);
          assert.deepEqual(reached(from, (u) => u.pathname === '/api/transfers'), []);
        } finally {
          world.sites.state.inject = null;
        }
      });
    }

    test("morgan-stanley: the page's token exchange, declared, lets its app call its APIs; refused, as before 1.0.2, no header comes and the run ends signed out", async () => {
      const a = bundled('morgan-stanley');
      assert.ok(a.manifest.writes.some((w) => w.url === MS_TOKENS && w.graphql !== true), 'the token exchange is declared');
      world.sites.state.hosts = new Set(a.site.hosts());
      try {
        app(world, a);
        const from = world.sites.log.length;
        const fixed = await run(world, a);
        const { result, outputs } = expectedOf(fixed);
        assert.deepEqual({ result, outputs }, a.expected);
        assert.ok(world.sites.log.slice(from).some((e) => e.method === 'POST' && e.url === MS_TOKENS), "the run's copy exchanged its tokens");
        const before = await run(world, { ...a, manifest: { ...a.manifest, id: MS_UNDECLARED } });
        assert.equal(before.result.outcome, 'signed_out', JSON.stringify(before.result));
        assert.match(before.result.reason, /open the Morgan Stanley at Work dashboard/);
        assert.ok(before.notice.page_writes.includes('POST atwork.morganstanley.com/rest/participant/v2/auth/tokens'), JSON.stringify(before.notice.page_writes));
        assert.match(before.logs.join('\n'), /a header the adapter needs never came: authorization under \/graphql\./);
      } finally {
        world.sites.state.inject = null;
      }
    });

    test('no rule of the guard is left once the runs end', async () => {
      const rules = await world.browser.send({ ilcontoTest: 'rules' });
      assert.deepEqual(rules.value, []);
      world.sites.state.hosts = new Set();
    });
  });
}
