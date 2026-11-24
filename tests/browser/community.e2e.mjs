// SPDX-License-Identifier: AGPL-3.0-or-later
// Local (community) adapters as user scripts, in both browsers (ADR-1002,
// design Decision 1): the adapters page guides the person through allowing
// user scripts (Chrome asks once; Firefox needs nothing), adds a local
// adapter from its two files, and a local copy of each of Il Conto's examples
// gives what the harness gives, run as a user script under the same guard.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, example, expectedOf, runOn, suite } from './harness.mjs';

/** One of Il Conto's examples, as a local adapter of its own id. */
function local(which) {
  const ex = example(which);
  const manifest = { ...ex.manifest, id: `local.${which}`, name: `${ex.manifest.name} (local)` };
  return { ex, manifest, source: fs.readFileSync(path.join(ex.dir, 'adapter.js'), 'utf8') };
}

const text = (browser, page, id) => browser.evaluate(page, `document.getElementById(${JSON.stringify(id)}).textContent`);
const until = async (check) => {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the page never got there');
};

for (const name of BROWSERS) {
  describe(`local adapters in ${name}`, { concurrency: false }, () => {
    let world;
    before(async () => {
      world = await suite(name);
    });
    after(() => world.close());

    test('the adapters page guides the person through allowing user scripts', async () => {
      const page = await world.browser.page('runner/adapters.html');
      try {
        await until(async () => (await text(world.browser, page, 'be-us-state')) !== '');
        if (name === 'firefox') {
          assert.equal(await text(world.browser, page, 'be-us-state'), 'Firefox runs local adapters as user scripts: there is nothing to switch on.');
          assert.equal(await world.browser.evaluate(page, "document.getElementById('be-us-steps').hidden"), true);
          return;
        }
        assert.equal(await text(world.browser, page, 'be-us-state'), 'Local adapters run as user scripts, which Chrome asks you to allow once for the extension.');
        assert.match(await text(world.browser, page, 'be-us-steps'), /Switch on Allow User Scripts\./);
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-us-open').hidden"), false);
        // A local adapter doesn't run until then, and says why.
        const { manifest, source } = local('example-bank');
        assert.equal((await world.browser.send({ ilcontoTest: 'install', manifest, source })).value, manifest.id);
        const refused = await runOn(world, { site: example('example-bank').site, url: 'https://bank.example/accounts', adapter: { kind: 'community', id: manifest.id } }).catch((e) => e);
        assert.match(String(refused.message), /allow user scripts/);
        await world.browser.allowUserScripts();
        await page.locator('#be-us-check').click();
        await until(async () => (await text(world.browser, page, 'be-us-state')) === 'User scripts are allowed: local adapters can run.');
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-us-open').hidden"), true);
      } finally {
        await world.browser.closeTab(page);
      }
    });

    test('a local adapter is added from its two files, unreviewed, its strong capabilities flagged', async () => {
      const { manifest, source } = local('example-broker');
      const page = await world.browser.page('runner/adapters.html');
      try {
        await until(async () => (await world.browser.evaluate(page, "document.getElementById('be-list').children.length")) > 0);
        // The file picker's two files, as the page reads them.
        await world.browser.evaluate(page, `(async () => {
          const files = [new File([${JSON.stringify(JSON.stringify(manifest))}], 'adapter.json'), new File([${JSON.stringify(source)}], 'adapter.js')];
          await IlContoAdaptersPage.pick(files);
          return IlContoAdaptersPage.add();
        })()`);
        await until(async () => (await world.browser.evaluate(page, `!!document.querySelector('[data-id="${manifest.id}"]')`)));
        const shown = await world.browser.evaluate(page, `document.querySelector('[data-id="${manifest.id}"]').textContent`);
        assert.match(shown, /Example Broker \(local\) 1\.0\.0/);
        assert.match(shown, /runs code in the page: needs trust/);
        assert.match(shown, /Local, unreviewed/);
        assert.match(await text(world.browser, page, 'be-add-status'), new RegExp(`Added ${manifest.id.replace('.', '\\.')}\\.`));
      } finally {
        await world.browser.closeTab(page);
      }
    });

    const STRICT = "default-src 'self' https://*.example; script-src 'self'; object-src 'none'";
    const cases = [
      ['example-bank', STRICT],
      ['example-store', STRICT],
      // Page code: Chrome runs a local adapter's as a user script in the page's
      // world, past its policy; Firefox's build compiles it in the page, so
      // only where the page's policy allows it (ADR-1002, known limits).
      ['example-broker', name === 'chromium' ? STRICT : null],
    ];
    for (const [which, csp] of cases) {
      test(`a local copy of ${which} runs as a user script and gives what the harness gives${csp ? ', on a strict page' : ''}`, async () => {
        const { ex, manifest, source } = local(which);
        world.sites.state.csp = csp;
        await world.browser.send({ ilcontoTest: 'install', manifest, source });
        const sent = ex.setup.page.sent_headers || [];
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
            adapter: { kind: 'community', id: manifest.id },
            since: ex.setup.since,
          });
          assert.deepEqual(expectedOf(report), ex.expected);
          assert.deepEqual(report.adapter, { kind: 'community', id: manifest.id, version: manifest.version });
        } finally {
          world.sites.state.inject = null;
          world.sites.state.csp = null;
        }
      });
    }

    if (name === 'firefox') {
      test("on a strict page, Firefox can't run a local adapter's page code, and says so", async () => {
        const { ex, manifest, source } = local('example-broker');
        await world.browser.send({ ilcontoTest: 'install', manifest, source });
        world.sites.state.csp = STRICT;
        try {
          const report = await runOn(world, { site: ex.site, url: ex.setup.page.url, adapter: { kind: 'community', id: manifest.id } });
          assert.equal(report.result.outcome, 'failed');
          assert.match(report.result.reason, /the page's security policy doesn't let this code run/);
        } finally {
          world.sites.state.csp = null;
        }
      });
    }

    test('no rule of the guard is left once the runs end', async () => {
      assert.deepEqual((await world.browser.send({ ilcontoTest: 'rules' })).value, []);
    });
  });
}
