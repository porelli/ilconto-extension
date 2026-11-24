// SPDX-License-Identifier: AGPL-3.0-or-later
// The bundled Costco and Loblaw adapters (ADR-1004) in both browsers, under
// the runner's guard, on their synthetic pages (adapters/<id>/pages) served
// for their own hosts by the local sites, which reach nothing outside this
// machine: each gives exactly what the harness gives (its expected.json),
// with the page's token from its storage (Costco) or the headers its own
// code sends the API (Loblaw), and the guard leaves only the declared reads.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, expectedOf, readJson, runOn, Site, suite } from './harness.mjs';
import { ROOT } from './extension.mjs';
import { STREAMS } from '../helpers/bundled.mjs';

const STORES = {
  costco: { clock: { now: Date.parse('2026-11-20T12:00:00Z') } },
  loblaw: {},
};

function store(id) {
  const dir = path.join(ROOT, 'adapters', id);
  const setup = readJson(path.join(dir, 'harness.json'));
  return { dir, setup, manifest: readJson(path.join(dir, 'adapter.json')), site: new Site(path.resolve(dir, setup.pages)), expected: readJson(path.join(dir, 'expected.json')) };
}

for (const name of BROWSERS) {
  describe(`the store adapters in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
    });
    after(() => world.close());

    test('the store adapters are X-4\'s (tests/helpers/bundled.mjs)', () => {
      assert.deepEqual(Object.keys(STORES).sort(), STREAMS.x4);
    });

    for (const [id, { clock }] of Object.entries(STORES)) {
      test(`${id} gives what the harness gives, reaching only its declared reads`, async () => {
        const s = store(id);
        const origin = new URL(s.setup.page.url).origin;
        // The page's own code calls its API with the headers capture_header reads, as it loads.
        const sent = s.setup.page.sent_headers || [];
        world.sites.state.pages.set(`${origin}/__test/app.js`, {
          status: 200,
          type: 'text/javascript',
          body: Buffer.from(sent.length === 0 ? '' : `fetch(${JSON.stringify(`https://${sent[0].host}/__test/ping`)}, { headers: ${JSON.stringify(Object.fromEntries(sent.map((h) => [h.name, h.value])))} }).catch(() => {});`),
        });
        world.sites.state.inject = (url) => (url.origin === origin ? '<script src="/__test/app.js"></script>' : '');
        world.sites.state.hosts = new Set(s.site.hosts());
        const from = world.sites.log.length;
        try {
          const report = await runOn(world, {
            site: s.site,
            url: s.setup.page.url,
            setup: s.setup.page,
            adapter: { kind: 'bundled', id: s.manifest.id },
            since: s.setup.since,
            clock,
          });
          assert.deepEqual(expectedOf(report), s.expected);
          assert.deepEqual(report.adapter, { kind: 'bundled', id: s.manifest.id, version: s.manifest.version });
          const apis = world.sites.log.slice(from).filter((e) => e.url && !e.proxied && !e.url.includes('/__test/') && new URL(e.url).origin !== origin);
          assert.ok(apis.length > 0);
          for (const e of apis) {
            const url = new URL(e.url);
            assert.ok(s.manifest.hosts.includes(url.hostname), e.url);
            assert.ok(['GET', 'OPTIONS'].includes(e.method) || (s.manifest.writes || []).some((w) => w.url === `${url.origin}${url.pathname}`), `${e.method} ${e.url}`);
          }
        } finally {
          world.sites.state.inject = null;
          world.sites.state.hosts = null;
        }
      });
    }

    test('no rule of the guard is left once the runs end', async () => {
      const rules = await world.browser.send({ ilcontoTest: 'rules' });
      assert.deepEqual(rules.value, []);
    });
  });
}
