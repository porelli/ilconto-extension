// SPDX-License-Identifier: AGPL-3.0-or-later
// The runner in both browsers (ADR-1002, plan stream X-2): Il Conto's example
// adapters (A-2) give exactly what Il Conto's harness gives (their
// expected.json), and every recipe of Il Conto's conformance list, with each
// changed page, ends as Il Conto's Rust runner ends it (A-3), on the same
// synthetic pages, served with a strict content security policy.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, CASES, entry, example, expectedOf, folders, readJson, runOn, rustRecords, Site, suite, FIXTURES } from './harness.mjs';

// Scripts only from the site itself, so no eval and no inline script: what a
// bank's page often allows; its own APIs (connect-src) on its own hosts.
const STRICT = "default-src 'self' https://*.example; script-src 'self'; object-src 'none'";
const EXAMPLES = ['example-bank', 'example-broker', 'example-store'];

/** Noon UTC on `today`, as Il Conto's conformance runs have it. */
const noon = (today) => ({ now: Date.parse(`${today}T12:00:00Z`) });

/** What a report says of a recipe's ending, in the Rust test's shapes (expected.json). */
function ending(report) {
  const { outcome, reason } = report.result;
  if (outcome === 'complete' || outcome === 'partial') {
    const { transactions = [], investments = [], balances = [] } = report.outputs;
    return { read: { transactions, investments, balances } };
  }
  if (outcome === 'site_changed') return { site_changed: reason };
  if (outcome === 'signed_out') return { signed_out: true };
  return { failed: true };
}

function wanted(want) {
  if (want.read) return { read: rustRecords(want) };
  if (want.site_changed) return { site_changed: `step ${want.site_changed.step}: ${want.site_changed.check}` };
  return want.signed_out ? { signed_out: true } : { failed: true };
}

for (const name of BROWSERS) {
  describe(`the runner in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
      world.sites.state.csp = STRICT;
    });
    after(() => world.close());

    for (const which of EXAMPLES) {
      test(`Il Conto's ${which} gives what the harness gives`, async () => {
        const ex = example(which);
        const sent = ex.setup.page.sent_headers || [];
        // The page's own code sends the headers capture_header reads, as it loads.
        world.sites.state.pages.set(`${new URL(ex.setup.page.url).origin}/__test/app.js`, {
          status: 200,
          type: 'text/javascript',
          body: Buffer.from(sent.map((h) => `fetch(${JSON.stringify(`https://${h.host}/graphql`)}, { method: 'POST', headers: { ${JSON.stringify(h.name)}: ${JSON.stringify(h.value)}, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'query Ping { ping }' }) }).catch(() => {});`).join('\n')),
        });
        world.sites.state.inject = (url) => (url.origin === new URL(ex.setup.page.url).origin ? '<script src="/__test/app.js"></script>' : '');
        try {
          const report = await runOn(world, {
            site: ex.site,
            url: ex.setup.page.url,
            setup: ex.setup.page,
            adapter: { kind: 'bundled', id: ex.manifest.id },
            since: ex.setup.since,
          });
          assert.deepEqual(expectedOf(report), ex.expected);
          assert.deepEqual(report.adapter, { kind: 'bundled', id: ex.manifest.id, version: ex.manifest.version });
        } finally {
          world.sites.state.inject = null;
        }
      });
    }

    for (const folder of folders()) {
      const want = readJson(path.join(CASES, `${folder.name}.json`));
      const base = new Site(path.join(FIXTURES, folder.pages));
      const runs = [[null, want.run], ...base.changes().map((c) => [c, want.changed[c] === 'same' ? want.run : want.changed[c]])];
      for (const [change, end] of runs) {
        test(`the recipe ${folder.name}${change ? ` with changed/${change}` : ''} ends as Il Conto's runner ends it`, async () => {
          const report = await runOn(world, {
            site: change ? base.withChange(change) : base,
            url: `https://${folder.domain}/`,
            adapter: { kind: 'recipe', entry: entry(folder) },
            since: folder.since,
            clock: noon(folder.today),
          });
          assert.deepEqual(ending(report), wanted(end));
          assert.equal(report.adapter.id, `recipe.${folder.domain}`);
          if (change === null) assert.deepEqual(report.result.refusals, []);
        });
      }
    }

    test('no rule of the guard is left once the runs end', async () => {
      const rules = await world.browser.send({ ilcontoTest: 'rules' });
      assert.deepEqual(rules.value, []);
    });
  });
}
