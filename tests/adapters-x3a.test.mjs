// Every X-3a bundled adapter (adapters/<name>/, ADR-1003, tests/helpers/bundled.mjs): its manifest as Il
// Conto's runtime and read-only rules hold it, its harness run on its
// synthetic pages giving its expected.json, the ctx guard refusing what its
// manifest doesn't declare, and its pages holding only what its site serves.
// ILCONTO_BLESS=1 rewrites each expected.json from its run.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapterNames, adapterPackage, canariesIn, expectedOf, hostNames, readOnlyRefusal, runPackage, runtime } from './helpers/harness-x3a.mjs';
import { pageGlobals } from './helpers/pages.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const names = adapterNames();

/**
 * The writes Il Conto's read-only rules refuse that an adapter here still
 * declares, each a read the rules can't tell from an action (ADR-1003, X-3a):
 * CTFS's profile, for its word `profile`, which stays refused (ADR-1003,
 * "CTFS's profile call stays refused", 2026-12-02). Such an adapter runs in
 * the extension only; nothing else may be refused, and a rule change that
 * lets this one through fails here, to be looked at.
 */
const REFUSED = { ctfs: /safe_actions\[0\] https:\/\/www\.ctfs\.com\/bank\/v1\/profile\/retrieveProfile: the read-only rules refuse it$/ };

test('the bundled adapters are each a folder of adapters/, with a distinct id', () => {
  assert.ok(names.length > 0);
  const ids = names.map((n) => adapterPackage(n).manifest.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^ilconto\.[a-z0-9-]+$/, 'bundled adapters are Il Conto\'s');
});

for (const name of names) {
  const pkg = adapterPackage(name);

  test(`${name}: its manifest is valid and its writes pass Il Conto's read-only rules`, () => {
    assert.doesNotThrow(() => runtime.readManifest(pkg.manifest));
    if (REFUSED[name] === undefined) assert.equal(readOnlyRefusal(pkg.manifest), null);
    else {
      assert.match(readOnlyRefusal(pkg.manifest), REFUSED[name]);
      // Its other writes pass.
      assert.equal(readOnlyRefusal({ ...pkg.manifest, writes: pkg.manifest.writes.slice(1) }), null);
    }
    assert.equal(pkg.manifest.license, 'AGPL-3.0-or-later');
  });

  test(`${name}: its run on its pages gives its expected.json`, async () => {
    const report = await runPackage(pkg, { pageGlobals: await pageGlobals(name) });
    if (process.env.ILCONTO_BLESS === '1') {
      fs.writeFileSync(path.join(pkg.dir, 'expected.json'), `${JSON.stringify(expectedOf(report), null, 2)}\n`);
    }
    assert.deepEqual(expectedOf(report), pkg.expected);
    assert.deepEqual(report.result.refusals, []);
    assert.deepEqual(report.requests.filter((r) => r.blocked), [], 'nothing it sends is blocked');
    // Its logs and progress name no account, person, payee or amount.
    assert.deepEqual(canariesIn(pkg.canaries, JSON.stringify([report.logs, report.progress])), []);
  });

  test(`${name}: ctx refuses a host or a write its manifest doesn't declare`, () => {
    const rules = { hosts: pkg.manifest.hosts, writes: runtime.writeRules(pkg.manifest) };
    const own = `https://${hostNames(pkg.manifest)[0]}`;
    assert.throws(() => runtime.checkRequest(rules, 'GET', 'https://leak.test/collect', {}, undefined), { code: 'host_not_declared' });
    assert.throws(() => runtime.checkRequest(rules, 'POST', `${own}/undeclared/write`, {}, '{}'), { code: 'write_not_declared' });
    assert.throws(() => runtime.checkRequest(rules, 'DELETE', `${own}/`, {}, undefined), { code: 'method_not_allowed' });
    assert.throws(() => runtime.checkRequest(rules, 'GET', `${own}/?_method=DELETE`, {}, undefined), { code: 'method_override' });
  });

  test(`${name}: its pages are only what its site serves, with canaries`, () => {
    const site = JSON.parse(fs.readFileSync(path.join(pkg.pages, 'site.json'), 'utf8'));
    const served = new Set(['site.json', 'canaries.json', site.not_found, ...site.routes.map((r) => r.file)]);
    const files = fs.readdirSync(pkg.pages, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile()).map((e) => path.relative(pkg.pages, path.join(e.parentPath, e.name)));
    for (const f of files) assert.ok(served.has(f) || f.startsWith('changed/'), `${name}/pages/${f} isn't served`);
    for (const f of served) assert.ok(files.includes(f), `${name}/pages/${f} is missing`);
    for (const r of site.routes) assert.ok(hostNames(pkg.manifest).includes(new URL(r.url).hostname), `${r.url} is on its hosts`);
    assert.ok(pkg.canaries.account_ids.length > 0);
  });
}
