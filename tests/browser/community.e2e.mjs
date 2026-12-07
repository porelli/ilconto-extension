// SPDX-License-Identifier: AGPL-3.0-or-later
// Local (community) adapters as user scripts, in both browsers (ADR-1002,
// design Decision 1): the adapters page guides the person through allowing
// user scripts (Chrome asks once; Firefox needs nothing), adds a local
// adapter from its two files once the person approved, in plain text, what
// it may reach and send (an update adding a domain needs approval again),
// and a local copy of each of Il Conto's examples gives what the harness
// gives, run as a user script under the same guard: page code a local
// adapter runs (Chrome's MAIN-world user script, Firefox's page bridge) is
// blocked as a bundled adapter's is, and its own code reaches no network.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, example, expectedOf, FIXTURES, runOn, Site, suite } from './harness.mjs';
import { TEST_ADAPTERS } from './extension.mjs';

/** One of the tests' own adapters (tests/browser/adapters), as a local adapter of its own id. */
function localTest(which) {
  const dir = path.join(TEST_ADAPTERS, which);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'adapter.json'), 'utf8'));
  return { manifest: { ...manifest, id: `local.${which}` }, source: fs.readFileSync(path.join(dir, 'adapter.js'), 'utf8') };
}
const bank = () => new Site(path.join(FIXTURES, 'crates/plugin-sdk/examples/example-site/pages'));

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
          return true;
        })()`);
        // What it may do, shown before it is added.
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-approve').hidden"), false);
        const lines = await text(world.browser, page, 'be-approve-lines');
        assert.match(lines, /Example Broker \(local\) may reach only: broker\.example\./);
        assert.match(lines, /It sends nothing: it only reads\./);
        assert.match(lines, /It runs code in the page: this needs your trust\./);
        assert.equal(await text(world.browser, page, 'be-add'), 'Approve and add');
        await world.browser.evaluate(page, 'IlContoAdaptersPage.add()');
        await until(async () => (await world.browser.evaluate(page, `!!document.querySelector('[data-id="${manifest.id}"]')`)));
        const shown = await world.browser.evaluate(page, `document.querySelector('[data-id="${manifest.id}"]').textContent`);
        assert.match(shown, /Example Broker \(local\) 1\.0\.0/);
        assert.match(shown, /reaches only broker\.example/);
        assert.match(shown, /runs code in the page: needs trust/);
        assert.match(shown, /Local, unreviewed/);
        assert.match(await text(world.browser, page, 'be-add-status'), new RegExp(`Added ${manifest.id.replace('.', '\\.')}\\.`));
      } finally {
        await world.browser.closeTab(page);
      }
    });

    test('the approval lists the known blocked hosts with their notes; a host both allowed and known blocked is refused', async () => {
      const { manifest, source } = localTest('domains');
      const page = await world.browser.page('runner/adapters.html');
      const pick = (m) => world.browser.evaluate(page, `(async () => {
        const files = [new File([${JSON.stringify(JSON.stringify(m))}], 'adapter.json'), new File([${JSON.stringify(source)}], 'adapter.js')];
        await IlContoAdaptersPage.pick(files);
        return true;
      })()`);
      try {
        await until(async () => (await world.browser.evaluate(page, "document.getElementById('be-list').children.length")) > 0);
        await pick(manifest);
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-approve').hidden"), false);
        const lines = await world.browser.evaluate(page, "[...document.getElementById('be-approve-lines').children].map((li) => li.textContent)");
        const at = lines.findIndex((l) => /They stay blocked: listing them allows nothing\.$/.test(l));
        assert.ok(at > 0, lines.join(' | '));
        assert.equal(lines[at + 1], 'tracker.example: A synthetic tracker the page loads, not needed, blocked');
        // The same host in hosts and known_blocked: refused before anything is shown or kept (ADR-1011).
        const both = { ...manifest, id: 'local.both', known_blocked: [{ host: 'bank.example', note: 'Synthetic: listed in both' }] };
        await pick(both);
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-approve').hidden"), true);
        assert.equal(await world.browser.evaluate(page, "document.getElementById('be-add').disabled"), true);
        assert.match(await text(world.browser, page, 'be-add-status'), /^Not added: invalid adapter\.json: known_blocked\[0\]\.host: `bank\.example` overlaps hosts/);
        // Nor does the background keep it when asked directly.
        const installed = await world.browser.send({ ilcontoTest: 'install', manifest: both, source });
        assert.equal(installed.ok, false);
        assert.match(installed.error, /known_blocked\[0\]\.host: `bank\.example` overlaps hosts/);
        assert.equal(await world.browser.evaluate(page, "!!document.querySelector('[data-id=\"local.both\"]')"), false);
      } finally {
        await world.browser.closeTab(page);
      }
    });

    test('an update that adds a domain shows it, and is refused until the person approves it', async () => {
      const { manifest, source } = local('example-store');
      await world.browser.send({ ilcontoTest: 'install', manifest, source });
      const wider = { ...manifest, version: '1.1.0', hosts: [...manifest.hosts, 'cdn.store.example'] };
      const refused = await world.browser.send({ ilcontoTest: 'install', manifest: wider, source, approved: manifest.hosts });
      assert.equal(refused.ok, false);
      assert.match(refused.error, /approve the domains local\.example-store may reach first: cdn\.store\.example/);
      const page = await world.browser.page('runner/adapters.html');
      try {
        await until(async () => (await world.browser.evaluate(page, "document.getElementById('be-list').children.length")) > 0);
        await world.browser.evaluate(page, `IlContoAdaptersPage.pick([new File([${JSON.stringify(JSON.stringify(wider))}], 'adapter.json'), new File([${JSON.stringify(source)}], 'adapter.js')]).then(() => true)`);
        const lines = await text(world.browser, page, 'be-approve-lines');
        assert.match(lines, /This updates Example Store \(local\) 1\.0\.0 to 1\.1\.0\./);
        assert.match(lines, /It adds domains, third parties or what Il Conto tells it, which need your approval: cdn\.store\.example\./);
        assert.equal(await text(world.browser, page, 'be-add'), 'Approve and update');
        await world.browser.evaluate(page, 'IlContoAdaptersPage.add()');
        await until(async () => /Updated local\.example-store\./.test(await text(world.browser, page, 'be-add-status')));
        assert.match(await world.browser.evaluate(page, `document.querySelector('[data-id="local.example-store"]').textContent`), /1\.1\.0/);
      } finally {
        await world.browser.closeTab(page);
      }
    });

    test("an update that adds a third party the site can't run without (ADR-1002 decision 31) shows it, and is refused until the person approves it", async () => {
      const { manifest, source } = local('example-store');
      const base = { ...manifest, id: 'local.party-store' };
      assert.equal((await world.browser.send({ ilcontoTest: 'install', manifest: base, source })).value, base.id);
      const wider = { ...base, version: '1.1.0', third_parties: [...(base.third_parties || []), { domain: 'p11.techlab-cdn.com', purpose: "the site's bot check" }] };
      const refused = await world.browser.send({ ilcontoTest: 'install', manifest: wider, source, approved: base.hosts });
      assert.equal(refused.ok, false);
      assert.match(refused.error, /approve the domains local\.party-store may reach first: p11\.techlab-cdn\.com \(scripts\)/);
      const page = await world.browser.page('runner/adapters.html');
      try {
        await until(async () => (await world.browser.evaluate(page, "document.getElementById('be-list').children.length")) > 0);
        await world.browser.evaluate(page, `IlContoAdaptersPage.pick([new File([${JSON.stringify(JSON.stringify(wider))}], 'adapter.json'), new File([${JSON.stringify(source)}], 'adapter.js')]).then(() => true)`);
        const lines = await text(world.browser, page, 'be-approve-lines');
        assert.match(lines, /It adds domains, third parties or what Il Conto tells it, which need your approval: p11\.techlab-cdn\.com \(scripts\)\./);
        assert.match(lines, /Allowed by the adapter: the site's bot check\. During a run the page may load its scripts \(GET only\) from p11\.techlab-cdn\.com; nothing else, no frame, no write\./);
        await world.browser.evaluate(page, 'IlContoAdaptersPage.add()');
        await until(async () => /Updated local\.party-store\./.test(await text(world.browser, page, 'be-add-status')));
        // Approved: the same update asks for nothing more.
        assert.equal((await world.browser.send({ ilcontoTest: 'install', manifest: wider, source, approved: [...base.hosts, 'p11.techlab-cdn.com (scripts)', ...base.known.map((k) => `known ${k}`)] })).value, base.id);
      } finally {
        await world.browser.closeTab(page);
        await world.browser.send({ ilcontoTest: 'action', message: { action: 'adapter-remove', id: base.id } });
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
          assert.deepEqual(report.adapter, { kind: 'community', id: manifest.id, version: manifest.version, review: 'local' });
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

    // Chrome runs a local adapter's page code as a MAIN-world user script,
    // past the page's policy; Firefox through the page bridge, where the
    // page's policy allows it.
    test(`a local adapter's page code is held by the guard as a bundled one's${name === 'chromium' ? ', on a strict page' : ''}`, async () => {
      const { manifest, source } = localTest('page-bypass');
      await world.browser.send({ ilcontoTest: 'install', manifest, source });
      world.sites.state.csp = name === 'chromium' ? STRICT : null;
      const from = world.sites.log.length;
      try {
        const report = await runOn(world, { site: bank(), url: 'https://bank.example/accounts', adapter: { kind: 'community', id: manifest.id } });
        const sent = JSON.parse(report.logs[0]);
        for (const k of ['host', 'post', 'override', 'encoded', 'getMutation', 'hiddenMutation']) assert.equal(sent[k], 'blocked', k);
        assert.equal(sent.read, 'answered 200');
        const reached = world.sites.log.slice(from).filter((e) => e.url && !e.proxied);
        assert.deepEqual(reached.filter((e) => new URL(e.url).hostname === 'evil.example' || new URL(e.url).pathname === '/transfers'), []);
        // Its page code's writes are the page's own to the guard: blocked, listed, and the run goes on.
        assert.notEqual(report.result.reason, 'write_blocked');
        assert.ok(report.notice.page_writes.includes('POST bank.example/transfers'), report.notice.page_writes.join());
        assert.ok(report.notice.blocked.some((b) => b.host === 'evil.example'));
      } finally {
        world.sites.state.csp = null;
      }
    });

    test("a local adapter's own code has no network in its world, and ctx refuses what it doesn't declare", async () => {
      const manifest = { ...localTest('undeclared-host').manifest, id: 'local.world' };
      const source = `defineAdapter(async (ctx) => {
        ctx.log(JSON.stringify(['fetch', 'XMLHttpRequest', 'WebSocket', 'Image', 'navigator', 'document', 'window', 'chrome', 'browser', 'RTCPeerConnection'].map((n) => typeof globalThis[n])));
        try { await ctx.fetch('https://evil.example/from-world'); } catch (error) { ctx.log('refused: ' + error.code); }
      });`;
      await world.browser.send({ ilcontoTest: 'install', manifest, source });
      const from = world.sites.log.length;
      const report = await runOn(world, { site: bank(), url: 'https://bank.example/accounts', adapter: { kind: 'community', id: manifest.id } });
      assert.deepEqual(JSON.parse(report.logs[0]), Array(10).fill('undefined'));
      assert.equal(report.logs[1], 'refused: host_not_declared');
      assert.equal(report.result.reason, 'host_not_declared');
      assert.deepEqual(world.sites.log.slice(from).filter((e) => e.url && new URL(e.url).hostname === 'evil.example'), []);
    });

    test('no rule of the guard is left once the runs end', async () => {
      assert.deepEqual((await world.browser.send({ ilcontoTest: 'rules' })).value, []);
    });
  });
}
