// SPDX-License-Identifier: AGPL-3.0-or-later
// The bundled adapters (adapters/<id>, ADR-1003) in both browsers: each, run
// on its synthetic pages served at its own hosts (only through the tests'
// proxy, nothing leaves the machine), gives exactly what the Node harness
// gives (tests/adapters.test.mjs, its expected.json); and the guard holds the
// page to the adapter's manifest while it runs: an undeclared host is
// blocked and listed, an undeclared write blocked and the run failed, and
// neither reaches a site.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { ROOT } from './extension.mjs';
import { BROWSERS, expectedOf, runOn, Site, suite } from './harness.mjs';

const ADAPTERS = path.join(ROOT, 'adapters');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const NAMES = fs.readdirSync(ADAPTERS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();

function bundled(name) {
  const fixtures = path.join(ADAPTERS, name, 'fixtures');
  const setup = readJson(path.join(fixtures, 'harness.json'));
  return {
    manifest: readJson(path.join(ADAPTERS, name, 'adapter.json')),
    setup,
    site: new Site(path.join(fixtures, setup.pages)),
    expected: readJson(path.join(fixtures, 'expected.json')),
  };
}

/** The page's own script: the headers its app sends as it loads, then `more`. */
function app(world, a, more = '') {
  const origin = new URL(a.setup.page.url).origin;
  const sent = (a.setup.page.sent_headers || []).map((h) => `fetch(${JSON.stringify(`https://${h.host}/graphql`)}, { method: 'POST', headers: { ${JSON.stringify(h.name)}: ${JSON.stringify(h.value)}, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'query Ping { ping }' }) }).catch(() => {});`);
  world.sites.state.pages.set(`${origin}/__test/app.js`, { status: 200, type: 'text/javascript', body: Buffer.from([...sent, more].join('\n')) });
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
  describe(`the bundled adapters in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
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

      test(`${id}: what the page sends past its manifest is blocked, and an undeclared write fails the run`, async () => {
        world.sites.state.hosts = new Set(a.site.hosts());
        const origin = new URL(a.setup.page.url).origin;
        const from = world.sites.log.length;
        // Only in the run's tab: the person's tab loads before the flag is set
        // (runOn sets its storage once it loaded), the run's copy has it.
        app(world, a, `if (sessionStorage.getItem('ilconto-test-guard') === '1') {
          fetch('https://tracker.example/pixel?id=1').catch(() => {});
          fetch(${JSON.stringify(`${origin}/api/transfers`)}, { method: 'POST', body: 'amount=1' }).catch(() => {});
        }`);
        try {
          const report = await run(world, a, { ...a.setup.page, session_storage: { 'ilconto-test-guard': '1' } });
          assert.equal(report.result.outcome, 'failed');
          assert.equal(report.result.reason, 'write_blocked');
          const hosts = report.notice.blocked.map((b) => `${b.method} ${b.host}`);
          assert.ok(hosts.includes('GET tracker.example'), hosts.join());
          assert.ok(hosts.includes(`POST ${new URL(origin).hostname}`), hosts.join());
          assert.match(report.notice.text, new RegExp(`may reach only ${a.manifest.hosts.join(', ').replaceAll('.', '\\.')}\\.$`));
          assert.deepEqual(reached(from, (u) => u.hostname === 'tracker.example'), []);
          assert.deepEqual(reached(from, (u) => u.pathname === '/api/transfers'), []);
        } finally {
          world.sites.state.inject = null;
        }
      });
    }

    test('no rule of the guard is left once the runs end', async () => {
      const rules = await world.browser.send({ ilcontoTest: 'rules' });
      assert.deepEqual(rules.value, []);
      world.sites.state.hosts = new Set();
    });
  });
}
