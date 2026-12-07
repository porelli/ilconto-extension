// Il Conto extension: the submitted adapters (adapters/<name> that no
// stream lists, ADR-1183 decision 4), each held to what a bundled adapter
// is: its manifest valid under its folder's id and the extension's licence,
// its synthetic run giving its expected.json exactly (Il Conto's harness's
// result, outputs and files), only declared hosts and writes reached, every
// page served by its site, every token marked SYNTHETIC, and nothing in its
// synthetic site Il Conto's check_fixture refuses. The same checks on a
// synthetic submission (Il Conto's Example Bank as a submission's folder)
// show they pass a good one and catch a bad one. Synthetic only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { adapter, ROOT, run, runtime, submitted } from './helpers/harness-submitted.mjs';
import { STREAMS, submitted as submittedOf } from './helpers/bundled.mjs';
import { scan } from '../scripts/submission.mjs';

const { tokenProblems } = createRequire(import.meta.url)('../runner/publishing.js');

const temps = [];
after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** A manifest's host patterns, without their purposes (a host may be `{host, purpose}`, ADR-1009). */
const hostNames = (manifest) => manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));

/** Every file of `dir`, relative to it, with its text. */
const filesOf = (dir) => Object.fromEntries(fs.readdirSync(dir, { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/')).sort()
  .map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));

/** What keeps the submission in `dir` (its folder named `name`) from being bundled: each problem, none for a good one. */
async function problemsOf(dir, name = path.basename(dir)) {
  const problems = [];
  const a = adapter(dir);
  try {
    const manifest = runtime.readManifest(a.manifest);
    if (manifest.id !== `ilconto.${name}`) problems.push(`its id is ${manifest.id}, not ilconto.${name}`);
  } catch (error) {
    problems.push(`adapter.json: ${error.message}`);
    return problems;
  }
  if (a.manifest.license !== 'AGPL-3.0-or-later') problems.push(`its licence is ${a.manifest.license}, not the extension's`);
  if (!/^\/\/ SPDX-License-Identifier: AGPL-3\.0-or-later\n/.test(fs.readFileSync(a.file, 'utf8'))) problems.push('adapter.js doesn\'t start with its licence');
  const report = await run(dir);
  const got = Object.fromEntries(Object.keys(a.expected).map((k) => [k, report[k]]));
  try {
    assert.deepEqual(got, a.expected);
  } catch {
    problems.push('its synthetic run doesn\'t give expected.json');
  }
  const hosts = hostNames(a.manifest);
  const rules = runtime.writeRules(a.manifest);
  for (const r of report.requests) {
    const url = new URL(r.url);
    if (!hosts.some((h) => runtime.hostAllowed([h], url.hostname))) problems.push(`it reached ${url.hostname}, which it doesn't declare`);
    else if (r.method !== 'GET' && runtime.findWrite(rules, url) === undefined) problems.push(`${r.method} ${url.href} isn't a declared write`);
  }
  const pages = a.setup.pages || 'pages';
  const site = JSON.parse(fs.readFileSync(path.join(dir, pages, 'site.json'), 'utf8'));
  const served = new Set(['site.json', site.not_found, ...site.routes.map((r) => r.file)].map((f) => `${pages}/${f}`));
  const files = filesOf(dir);
  // Beside its code, manifest and run, only its icon (the file its manifest names, Il Conto's ADR-1282).
  const own = ['adapter.js', 'adapter.json', 'harness.json', 'expected.json', ...(a.manifest.icon ? [a.manifest.icon] : [])];
  for (const f of Object.keys(files)) if (!own.includes(f) && !served.has(f)) problems.push(`${f} is a page its site doesn't serve`);
  const synthetic = Object.fromEntries(Object.entries(files).filter(([f]) => f.startsWith(`${pages}/`) || f === 'harness.json' || f === 'expected.json'));
  for (const t of tokenProblems(synthetic)) problems.push(`${t.file}: a token not marked SYNTHETIC`);
  for (const f of (await scan(files)).filter((x) => x.fails)) problems.push(`${f.file}: check_fixture's ${f.rule}`);
  return [...new Set(problems)];
}

for (const name of submitted()) {
  describe(`the submitted ${name} adapter`, () => {
    test('is held to what a bundled adapter is', async () => {
      assert.deepEqual(await problemsOf(path.join(ROOT, 'adapters', name)), []);
    });
  });
}

test('the submitted adapters are the folders of adapters/ no stream lists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-submitted-'));
  temps.push(dir);
  for (const d of ['bmo', 'zz-new', 'aa-new']) fs.mkdirSync(path.join(dir, d));
  fs.writeFileSync(path.join(dir, 'README'), 'not a folder');
  assert.deepEqual(submittedOf(dir, { x: ['bmo'] }), ['aa-new', 'zz-new']);
  assert.deepEqual(STREAMS.submitted, submitted());
});

/** Il Conto's Example Bank as a submission's folder `adapters/example-bank`, changed by `change(dir)`. */
function synthetic(change = () => {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-submission-'));
  temps.push(root);
  const dir = path.join(root, 'example-bank');
  const example = path.join(ROOT, 'tests/fixtures/ilconto/adapters/examples/example-bank');
  fs.cpSync(example, dir, { recursive: true });
  fs.cpSync(path.join(ROOT, 'tests/fixtures/ilconto/crates/plugin-sdk/examples/example-site/pages'), path.join(dir, 'pages'), { recursive: true });
  // Its pages' canaries list and changed pages are Il Conto's tests'; a submission carries neither.
  fs.rmSync(path.join(dir, 'pages', 'canaries.json'), { force: true });
  fs.rmSync(path.join(dir, 'pages', 'changed'), { recursive: true, force: true });
  const json = (file, fn) => fs.writeFileSync(path.join(dir, file), JSON.stringify(fn(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))), null, 2));
  json('harness.json', (h) => ({ ...h, pages: 'pages' }));
  json('adapter.json', (m) => ({ ...m, id: 'ilconto.example-bank', license: 'AGPL-3.0-or-later' }));
  fs.writeFileSync(path.join(dir, 'adapter.js'), `// SPDX-License-Identifier: AGPL-3.0-or-later\n${fs.readFileSync(path.join(dir, 'adapter.js'), 'utf8')}`);
  change(dir, json);
  return dir;
}

test('a synthetic submission passes; one changed in any way a submission may not be is caught', async () => {
  assert.deepEqual(await problemsOf(synthetic()), []);
  assert.deepEqual(await problemsOf(synthetic((dir, json) => json('adapter.json', (m) => ({ ...m, id: 'alice.example-bank', license: 'MIT' })))), [
    'its id is alice.example-bank, not ilconto.example-bank',
    "its licence is MIT, not the extension's",
  ]);
  assert.deepEqual(await problemsOf(synthetic((dir, json) => json('expected.json', (e) => ({ ...e, outputs: {} })))), [
    "its synthetic run doesn't give expected.json",
  ]);
  assert.deepEqual(await problemsOf(synthetic((dir) => fs.writeFileSync(path.join(dir, 'adapter.js'), fs.readFileSync(path.join(dir, 'adapter.js'), 'utf8').replace(/^\/\/ SPDX[^\n]*\n/, '')))), [
    "adapter.js doesn't start with its licence",
  ]);
  assert.deepEqual((await problemsOf(synthetic((dir, json) => json('adapter.json', (m) => ({ ...m, outputs: ['nothing'] }))))).map((p) => p.split(':')[0]), ['adapter.json']);
  // A host it reaches but doesn't declare, a write it doesn't declare: Il Conto's runtime refuses them, so its run isn't the expected one.
  assert.deepEqual(await problemsOf(synthetic((dir, json) => json('adapter.json', (m) => ({ ...m, hosts: ['bank.example'], writes: [] })))), [
    "its synthetic run doesn't give expected.json",
  ]);
  // A page no route serves, a token not marked SYNTHETIC, what looks like a real value.
  const leaky = await problemsOf(synthetic((dir) => {
    fs.writeFileSync(path.join(dir, 'pages', 'stray.html'), '<p>stray</p>');
    const site = path.join(dir, 'pages', 'site.json');
    fs.writeFileSync(site, fs.readFileSync(site, 'utf8').replace('eb.SYNTHETIC-token-4f1c9a7e2b6d8035', 'eb.token-4f1c9a7e2b6d8035x'));
    const accounts = path.join(dir, 'pages', 'accounts.html');
    fs.writeFileSync(accounts, fs.readFileSync(accounts, 'utf8').replace('</body>', '<p data-ref="acct7f3k9q2m8x4w1z6b5n">x</p></body>'));
  }));
  for (const p of ['pages/stray.html is a page its site doesn\'t serve', 'pages/site.json: a token not marked SYNTHETIC']) assert.ok(leaky.includes(p), leaky.join('\n'));
  assert.ok(leaky.some((p) => p.startsWith('pages/accounts.html: check_fixture')), leaky.join('\n'));
});
