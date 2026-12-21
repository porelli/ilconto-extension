// SPDX-License-Identifier: AGPL-3.0-or-later
// Every X-3b bundled adapter (adapters/<name>/, ADR-1003, tests/helpers/bundled.mjs): its manifest, its run on
// its synthetic pages giving its expected.json (ILCONTO_BLESS=1 writes it;
// the browser tests hold both browsers to the same file), no token it read
// in anything it reports, the guard refusing what its manifest doesn't
// declare, and fixtures that are its pages only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { adapterAt, adapterDirs, expectedOf, runAdapter, runtime } from './helpers/harness-x3b.mjs';

const BLESS = process.env.ILCONTO_BLESS === '1';
const dirs = adapterDirs();

test('there are bundled adapters, each in a folder named by its id', () => {
  assert.ok(dirs.length >= 6);
  for (const dir of dirs) assert.equal(adapterAt(dir).raw.id, `ilconto.${path.basename(dir)}`);
});

/** The token-like values the page holds: storage, captured headers, the page script's. */
function secretsOf(a) {
  const page = a.setup.page;
  const values = [
    ...Object.values(page.local_storage || {}),
    ...Object.values(page.session_storage || {}),
    ...(page.sent_headers || []).map((h) => h.value),
    ...Object.values(page.cookies || {}),
  ];
  const found = [];
  for (const v of values) found.push(...(String(v).match(/[a-z]+\.SYNTHETIC-[A-Za-z0-9-]+/g) || []));
  if (page.script) {
    const script = fs.readFileSync(path.resolve(a.dir, a.setup.pages, page.script), 'utf8');
    found.push(...(script.match(/[a-z]+\.SYNTHETIC-[A-Za-z0-9-]+/g) || []));
  }
  return found;
}

/** A manifest's host patterns, without their purposes (a host may be `{host, purpose}`, ADR-1009). */
const hostNames = (manifest) => manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));

for (const dir of dirs) {
  const a = adapterAt(dir);
  const id = a.raw.id;

  test(`${id}: its manifest is valid, AGPL-3.0-or-later, its hosts within its institutions`, () => {
    const manifest = runtime.readManifest(a.raw);
    assert.equal(manifest.license, 'AGPL-3.0-or-later');
    const domains = manifest.institutions.map((i) => i.domain);
    for (const host of hostNames(manifest)) assert.ok(domains.some((d) => host === d || host.endsWith(`.${d}`)), host);
  });

  test(`${id}: its run on its synthetic pages gives its expected.json`, async () => {
    const report = await runAdapter(dir);
    if (BLESS) fs.writeFileSync(path.join(dir, 'expected.json'), `${JSON.stringify(expectedOf(report), null, 2)}\n`);
    assert.deepEqual(expectedOf(report), adapterAt(dir).expected);
    assert.equal(report.result.outcome, 'complete');
    assert.deepEqual(report.requests.filter((r) => r.blocked), [], 'nothing it sent was blocked');
  });

  test(`${id}: no token it read is in what it reports`, async () => {
    const secrets = secretsOf(a);
    // Tokens come only from the page: captured headers, storage, page code (saving or reading a file reads none).
    const { capture_header, read_storage, page_script, read_cookie } = a.raw.capabilities || {};
    assert.ok(secrets.length > 0 || !(capture_header || read_storage || page_script || read_cookie), 'its fixtures hold the tokens it reads');
    const report = await runAdapter(dir);
    const told = JSON.stringify({ result: report.result, outputs: report.outputs, progress: report.progress, logs: report.logs });
    for (const secret of secrets) assert.ok(!told.includes(secret), `${secret} is reported`);
  });

  test(`${id}: what its manifest doesn't declare is refused, by ctx and by the network layer`, async () => {
    const [host] = hostNames(a.raw);
    const elsewhere = await runAdapter(dir, { source: 'defineAdapter(async (ctx) => { await ctx.fetch("https://elsewhere.test/collect"); });' });
    assert.equal(elsewhere.result.outcome, 'failed');
    assert.equal(elsewhere.result.reason, 'host_not_declared');
    const post = await runAdapter(dir, { source: `defineAdapter(async (ctx) => { await ctx.fetch("https://${host}/transfers/new", { method: "POST", body: "to=x" }); });` });
    assert.equal(post.result.reason, 'write_not_declared');
    assert.deepEqual(post.requests, []);
    // Page code past ctx: the network layer, the guard's stand-in here.
    const page = await runAdapter(dir, {
      manifest: { ...a.raw, capabilities: { ...(a.raw.capabilities || {}), page_script: true } },
      source: `defineAdapter(async (ctx) => {
        const tried = await ctx.page.run(async () => {
          const out = [];
          for (const [url, init] of [["https://elsewhere.test/collect", {}], ["https://${host}/transfers/new", { method: "POST", body: "to=x" }]]) {
            try { await fetch(url, init); out.push("sent"); } catch (e) { out.push("blocked"); }
          }
          return out;
        });
        ctx.log(tried.join(","));
      });`,
    });
    assert.deepEqual(page.logs, ['blocked,blocked']);
    assert.deepEqual(page.requests.filter((r) => r.blocked).map((r) => r.blocked), ['host', 'write']);
  });

  const narrowed = (a.raw.writes || []).filter((w) => w.aura_actions || w.server_actions);
  if (narrowed.length > 0) {
    test(`${id}: its narrowed write takes only the calls it names, from ctx and from page code (ADR-1009)`, async () => {
      for (const w of narrowed) {
        // Another call at the declared URL: an Aura action, or a server action id.
        const init = w.aura_actions
          ? { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `message=${encodeURIComponent(JSON.stringify({ actions: [{ descriptor: 'aura://RecordUiController/ACTION$deleteRecord', params: {} }] }))}` }
          : { method: 'POST', headers: { 'next-action': 'ffffffffffffffffffffffffffffffffffffffff' }, body: '[]' };
        const own = await runAdapter(dir, { source: `defineAdapter(async (ctx) => { await ctx.fetch(${JSON.stringify(w.url)}, ${JSON.stringify(init)}); });` });
        assert.equal(own.result.reason, 'action_not_declared');
        assert.deepEqual(own.requests, []);
        const page = await runAdapter(dir, {
          manifest: { ...a.raw, capabilities: { ...(a.raw.capabilities || {}), page_script: true } },
          pageSource: '',
          source: `defineAdapter(async (ctx) => {
            ctx.log(await ctx.page.run(async () => {
              try { await fetch(${JSON.stringify(w.url)}, ${JSON.stringify(init)}); return "sent"; } catch (e) { return "blocked"; }
            }));
          });`,
        });
        assert.deepEqual(page.logs, ['blocked']);
        assert.deepEqual(page.requests.map((r) => r.blocked), ['write']);
      }
    });
  }

  test(`${id}: its fixtures are its synthetic pages, each a route of its site, none large`, () => {
    const pages = path.resolve(dir, a.setup.pages);
    const used = new Set(['site.json', a.site.notFound, ...a.site.routes.map((r) => r.file)]);
    const files = fs.readdirSync(pages, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
      .map((e) => path.relative(pages, path.join(e.parentPath, e.name)));
    for (const f of files) {
      assert.ok(used.has(f), `${f} is no page of the site`);
      assert.ok(fs.statSync(path.join(pages, f)).size <= 16 * 1024, `${f} is larger than a synthetic page`);
    }
    // extension.json, where it says where the adapter runs (ADR-1002 decision 32), is the build's, never a page.
    const own = fs.readdirSync(dir).filter((f) => f !== 'extension.json').sort();
    assert.deepEqual(own, ['adapter.js', 'adapter.json', 'expected.json', 'harness.json', path.basename(pages)].sort());
  });
}
