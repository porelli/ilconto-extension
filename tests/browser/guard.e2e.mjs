// SPDX-License-Identifier: AGPL-3.0-or-later
// The guard under a run, in both browsers (ADR-1002, design Decision 2): an
// undeclared host and an undeclared POST are refused by ctx, and blocked at
// the network layer when page code sends them past ctx (the sites never see
// them); Firefox blocks a GraphQL mutation to a declared write there too,
// Chrome only in ctx. Once the run ends the guard is gone.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, FIXTURES, runOn, Site, suite } from './harness.mjs';

const bank = () => new Site(path.join(FIXTURES, 'crates/plugin-sdk/examples/example-site/pages'));
const URL_ = 'https://bank.example/accounts';

for (const name of BROWSERS) {
  describe(`the guard in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
    });
    after(() => world.close());

    const reachedSince = (from, test) => world.sites.log.slice(from).filter((e) => e.url && !e.proxied && test(new URL(e.url), e));

    test('ctx refuses an undeclared host, and nothing reaches it', async () => {
      const from = world.sites.log.length;
      const report = await runOn(world, { site: bank(), url: URL_, adapter: { kind: 'bundled', id: 'test.undeclared-host' } });
      assert.equal(report.result.outcome, 'failed');
      assert.equal(report.result.reason, 'host_not_declared');
      assert.deepEqual(report.result.refusals.map((r) => r.code), ['host_not_declared']);
      assert.deepEqual(report.logs, ['refused: host_not_declared']);
      assert.deepEqual(reachedSince(from, (u) => u.hostname === 'evil.example'), []);
    });

    test('ctx refuses an undeclared POST and a GraphQL mutation, and neither is sent', async () => {
      const from = world.sites.log.length;
      const report = await runOn(world, { site: bank(), url: URL_, adapter: { kind: 'bundled', id: 'test.undeclared-post' } });
      assert.equal(report.result.outcome, 'failed');
      assert.deepEqual(report.result.refusals.map((r) => r.code), ['write_not_declared', 'graphql_mutation']);
      assert.deepEqual(reachedSince(from, (u, e) => u.hostname === 'bank.example' && e.method === 'POST'), []);
    });

    test('page code past ctx is held to the manifest by the network guard', async () => {
      const from = world.sites.log.length;
      const report = await runOn(world, { site: bank(), url: URL_, adapter: { kind: 'bundled', id: 'test.page-bypass' } });
      assert.equal(report.result.outcome, 'complete');
      const sent = JSON.parse(report.logs[0]);
      assert.equal(sent.host, 'blocked');
      assert.equal(sent.post, 'blocked');
      assert.equal(sent.read, 'answered 200');
      assert.match(sent.query, /^answered /);
      assert.deepEqual(reachedSince(from, (u) => u.hostname === 'evil.example'), []);
      assert.deepEqual(reachedSince(from, (u) => u.pathname === '/transfers'), []);
      const mutations = reachedSince(from, (u, e) => u.pathname === '/graphql' && e.body.includes('mutation'));
      if (name === 'firefox') {
        // Firefox checks bodies at the network layer (webRequest).
        assert.equal(sent.mutation, 'blocked');
        assert.deepEqual(mutations, []);
      } else {
        // Chrome's network layer checks method and URL only (Decision 2).
        assert.match(sent.mutation, /^answered /);
        assert.equal(mutations.length, 1);
      }
    });

    test('once the run ends, the guard is gone', async () => {
      const rules = await world.browser.send({ ilcontoTest: 'rules' });
      assert.deepEqual(rules.value, []);
      world.sites.state.site = bank();
      const tab = await world.browser.open(URL_);
      try {
        const from = world.sites.log.length;
        const status = await world.browser.evaluate(tab, "fetch('https://evil.example/after').then((r) => r.status, () => 'blocked')");
        assert.equal(status, 404);
        assert.equal(reachedSince(from, (u) => u.hostname === 'evil.example').length, 1);
      } finally {
        await world.browser.closeTab(tab);
      }
    });
  });
}
