// The release's same-bytes check (scripts/check-release.mjs, ADR-1358): the
// catalogue built from the repository holds the very adapters both builds
// bundle, and any difference in a pack's code, manifest text, package hash
// or runtime, or an adapter one side lacks, is listed. Synthetic keys only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as cat from '../scripts/build-catalogue.mjs';
import * as adapters from '../scripts/build-adapters.mjs';
import * as check from '../scripts/check-release.mjs';
import { ROOT } from './helpers/runner.mjs';

const temps = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-release-test-'));
  temps.push(dir);
  return dir;
};
after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const ID = 'ilconto.costco';

/** A release's catalogue and its two builds, as release.yml makes them from one commit. */
function release() {
  const catalogue = path.join(temp(), 'catalogue');
  cat.build({ out: catalogue, key: cat.readSecretKey(cat.newKey().key), maintainers: ['a-maintainer'], reviewers: ['a-reviewer'] });
  const builds = ['chrome', 'firefox'].map((target) => {
    const dir = path.join(temp(), target);
    adapters.build(dir, ROOT, '');
    return dir;
  });
  return { catalogue, builds };
}

const registryOf = (dir) => path.join(dir, 'runner/adapters/bundled.json');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('the catalogue and both builds of one commit hold the same adapters, byte for byte', async () => {
  const { catalogue, builds } = release();
  assert.deepEqual(await check.problems(catalogue, builds), []);
  const logs = [];
  assert.equal(await check.main([catalogue, ...builds], (l) => logs.push(l)), 0);
  assert.deepEqual(logs, [`the catalogue's adapters are the ones ${builds.join(' and ')} bundle, byte for byte`]);
});

test('a build whose adapter.js, adapter.json or runtime differs, or that bundles another set, stops the release', async () => {
  const { catalogue, builds } = release();
  const [chrome, firefox] = builds;
  const registry = readJson(registryOf(chrome));
  const entry = registry.adapters[ID];
  // adapter.json written again another way: the same JSON, other bytes, another package.
  const json = path.join(chrome, entry.json);
  fs.writeFileSync(json, JSON.stringify(JSON.parse(fs.readFileSync(json, 'utf8'))));
  // adapter.js changed in the other build.
  const code = path.join(firefox, readJson(registryOf(firefox)).adapters[ID].file);
  fs.writeFileSync(code, fs.readFileSync(code, 'utf8').replace('defineAdapter', 'defineAdapter /* changed */'));
  // The chrome build bundles one more, and one fewer; its runtime is another.
  const gone = Object.keys(registry.adapters).find((id) => id !== ID);
  registry.adapters['ilconto.extra'] = entry;
  delete registry.adapters[gone];
  registry.runtime = '9.9.9';
  fs.writeFileSync(registryOf(chrome), JSON.stringify(registry));
  const found = await check.problems(catalogue, builds);
  const pack = readJson(path.join(catalogue, 'adapters', `${ID}.json`));
  assert.ok(found.includes(`${chrome}: bundles ilconto.extra, which the catalogue lacks`), found.join('\n'));
  assert.ok(found.includes(`${chrome}: ${gone}: not bundled`));
  assert.ok(found.includes(`${chrome}: ${ID}: its adapter.json isn't the pack's manifest, byte for byte`));
  assert.ok(found.some((p) => p.startsWith(`${chrome}: ${ID}: its package hash `) && p.endsWith(`isn't the pack's package_sha256 ${pack.package_sha256}`)));
  assert.ok(found.includes(`${chrome}: ${ID}: the pack's runtime ${pack.runtime} isn't the build's 9.9.9`));
  assert.ok(found.includes(`${firefox}: ${ID}: its adapter.js isn't the pack's code`));
  assert.ok(found.some((p) => p.startsWith(`${firefox}: ${ID}: its package hash `)));
  assert.ok(!found.some((p) => p.startsWith(`${firefox}: ${ID}: its adapter.json`)), 'the other build\'s adapter.json is the pack\'s');
  const logs = [];
  assert.equal(await check.main([catalogue, ...builds], (l) => logs.push(l)), 1);
  assert.deepEqual(logs, found);
});

test("a pack that isn't the one the index lists, or whose digest isn't its code's, stops it too", async () => {
  const { catalogue, builds } = release();
  const file = path.join(catalogue, 'adapters', `${ID}.json`);
  const pack = readJson(file);
  fs.writeFileSync(file, `${JSON.stringify({ ...pack, sha256: 'f'.repeat(64) }, null, 2)}\n`);
  const found = await check.problems(catalogue, builds.slice(0, 1));
  assert.deepEqual(found, [`adapters/${ID}.json: not the pack the index lists`, `${builds[0]}: ${ID}: the pack's sha256 isn't its code's`]);
  assert.notEqual(sha256(fs.readFileSync(file)), readJson(path.join(catalogue, 'index.json')).packs.find((p) => p.id === ID).sha256);
});

test('the command needs the catalogue and at least one build', async () => {
  const logs = [];
  assert.equal(await check.main(['only-one'], (l) => logs.push(l)), 2);
  assert.match(logs[0], /^usage: node scripts\/check-release\.mjs <catalogue dir> <build dir>/);
});
