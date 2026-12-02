// CI on a submission (scripts/submission.mjs, ADR-1183 decision 4): a
// synthetic submission adding a host no other adapter reaches, a write and
// a capability that needs trust, said for the reviewer; a fixture holding
// what looks like a real value failing the job, code's findings listed
// only; the folders a pull request adds read from git; the report in the
// job's summary. Synthetic only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as sub from '../scripts/submission.mjs';
import { ROOT } from './helpers/runner.mjs';

const temps = [];
after(() => temps.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-submission-ci-'));
  temps.push(dir);
  return dir;
};
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
const manifest = (over) => JSON.stringify({ manifest_version: 1, version: '1.0.0', license: 'AGPL-3.0-or-later', maintainer: { name: 'M' }, outputs: ['accounts'], ...over }, null, 2);
/** A planted value that looks real: an account reference no synthetic site would hold. */
const CANARY = 'acct7f3k9q2m8x4w1z6b5n';

/** A repository with one other adapter and, unless `plain`, a synthetic submission `example-bank`; `change` alters its files. */
function repository({ change = (files) => files } = {}) {
  const root = temp();
  fs.symlinkSync(path.join(ROOT, 'vendor'), path.join(root, 'vendor'));
  write(root, 'adapters/other/adapter.json', manifest({ id: 'ilconto.other', name: 'Other', institutions: [{ name: 'Other', domain: 'other.example' }], hosts: ['www.other.example', 'shared.example'], capabilities: { page_script: {} } }));
  write(root, 'adapters/other/adapter.js', '// SPDX-License-Identifier: AGPL-3.0-or-later\n');
  const files = change({
    'adapter.json': manifest({
      id: 'ilconto.example-bank', name: 'Example Bank', institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
      hosts: [{ host: 'bank.example', purpose: 'Your accounts' }, 'shared.example'],
      third_parties: [{ domain: 'cdn.example', purpose: "The site's bot check" }],
      writes: [{ method: 'POST', url: 'https://bank.example/graphql', graphql: true }],
      capabilities: { page_script: {}, capture_header: { headers: ['authorization'] }, read_storage: { keys: ['k'] } },
    }),
    'adapter.js': '// SPDX-License-Identifier: AGPL-3.0-or-later\ndefineAdapter(async (ctx) => { await ctx.output.accounts([]); });\n',
    'harness.json': JSON.stringify({ pages: 'pages', page: { url: 'https://bank.example/accounts', sent_headers: [{ host: 'bank.example', name: 'authorization', value: 'Bearer eb.SYNTHETIC-token-1' }] } }),
    'expected.json': JSON.stringify({ result: { outcome: 'complete' }, outputs: {}, files: [{ id: 'file-1', name: 'a.csv', media_type: 'text/csv', size: 3, sha256: 'f4430a9bb54ebdea3ac206a36f8f427b9e05bf987a6e024a93deae2cc449de6b' }] }),
    'pages/site.json': JSON.stringify({ routes: [{ method: 'GET', url: 'https://bank.example/accounts', file: 'accounts.html' }] }),
    'pages/accounts.html': '<table><tr><td>Avery Synthetic</td><td>77.70</td></tr></table>\n',
  });
  for (const [file, text] of Object.entries(files)) write(root, `adapters/example-bank/${file}`, text);
  return root;
}

test('what a submission adds against the other adapters: its new hosts, writes, capabilities and third parties', () => {
  const others = [{ hosts: ['www.other.example', { host: 'shared.example', purpose: 'p' }], capabilities: { page_script: {} } }, { hosts: [] }];
  const adds = sub.addsOf(JSON.parse(manifest({
    institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
    hosts: [{ host: 'bank.example', purpose: 'Your accounts' }, 'shared.example'],
    third_parties: [{ domain: 'cdn.example', purpose: "The site's bot check" }],
    writes: [{ method: 'POST', url: 'https://bank.example/graphql', graphql: true }, { method: 'POST', url: 'https://bank.example/search' }],
    capabilities: { page_script: {}, capture_header: {}, read_storage: {} },
  })), others);
  assert.deepEqual(adds, {
    hosts: [{ host: 'bank.example', purpose: 'Your accounts', new: true }, { host: 'shared.example', purpose: null, new: false }],
    institutions: ['Example Bank (bank.example)'],
    writes: ['POST https://bank.example/graphql (GraphQL queries)', 'POST https://bank.example/search'],
    trust: [{ capability: 'capture_header', others: 0 }, { capability: 'page_script', others: 1 }],
    capabilities: [{ capability: 'read_storage', others: 0 }],
    thirdParties: ["cdn.example: The site's bot check"],
  });
  assert.deepEqual(sub.addsOf(JSON.parse(manifest({})), []), { hosts: [], institutions: [], writes: [], trust: [], capabilities: [], thirdParties: [] });
});

test('the folders a pull request adds: a new adapter.json, never a changed one', () => {
  assert.deepEqual(sub.addedFolders([
    { status: 'A', path: 'adapters/zz/adapter.json' }, { status: 'A', path: 'adapters/zz/pages/a.html' }, { status: 'M', path: 'adapters/bmo/adapter.json' },
    { status: 'A', path: 'adapters/aa/adapter.json' }, { status: 'A', path: 'tests/adapter.json' }, { status: 'D', path: 'adapters/gone/adapter.json' },
  ]), ['aa', 'zz']);
});

test('a good submission: its report, nothing failing; the file digests the harness computes aren\'t scanned', async () => {
  const root = repository();
  const { text, failed } = await sub.report(['example-bank'], { root });
  assert.equal(failed, false);
  for (const line of [
    '### `adapters/example-bank`: Example Bank (`ilconto.example-bank` 1.0.0)',
    '  - `bank.example`: Your accounts (**new**: no other adapter reaches it)',
    '  - `shared.example`',
    '  - `POST https://bank.example/graphql (GraphQL queries)`',
    '  - `capture_header` (0 other adapters have it)',
    '  - `page_script` (1 other adapters have it)',
    "  - `cdn.example: The site's bot check`",
    '- **Scans** (Il Conto\'s `check_fixture`, the token rule): none',
    '**AI review:** not asked for.',
  ]) assert.ok(text.includes(line), `${line}\n---\n${text}`);
  assert.match((await sub.report(['example-bank'], { root, aiReview: true })).text, /\*\*AI review:\*\* asked for \(the `ai-review` label\)/);
  assert.match((await sub.report([], { root })).text, /This pull request adds no adapter\./);
  // Unchanged otherwise, and an expected.json without files or that doesn't read is scanned as it is.
  assert.deepEqual(sub.withoutDigests({ 'a.json': '{}' }), { 'a.json': '{}' });
  assert.deepEqual(sub.withoutDigests({ 'expected.json': 'not json' }), { 'expected.json': 'not json' });
  assert.deepEqual(sub.withoutDigests({ 'expected.json': '{"files":null}' }), { 'expected.json': '{"files":null}' });
  assert.match(sub.withoutDigests({ 'expected.json': '{"files":[{"sha256":"x"},null]}' })['expected.json'], /"sha256": "x"/);
});

test('a fixture with what looks like a real value, or a token not marked SYNTHETIC, fails; code\'s findings are listed only', async () => {
  const leaky = repository({
    change: (f) => ({
      ...f,
      'pages/accounts.html': f['pages/accounts.html'].replace('Avery Synthetic', `Avery Synthetic ${CANARY}`),
      'harness.json': f['harness.json'].replace('eb.SYNTHETIC-token-1', 'eb.token-0001'),
      'adapter.js': `${f['adapter.js']}const ref = '${CANARY}';\n`,
      'pages/logo.png': Buffer.from([0x89, 0x50, 0xff, 0xfe]),
    }),
  });
  const { text, failed } = await sub.report(['example-bank'], { root: leaky });
  assert.equal(failed, true);
  for (const line of [
    '  - `adapter.js`: unmarked (for the reviewer: code)',
    '  - `harness.json`: token_not_synthetic (**fails**: its synthetic site)',
    '  - `pages/accounts.html`: unmarked (**fails**: its synthetic site)',
    '- **Not text** (not scanned, look at them):\n  - `pages/logo.png`',
  ]) assert.ok(text.includes(line), `${line}\n---\n${text}`);
  // Code alone: listed, not failing.
  const code = repository({ change: (f) => ({ ...f, 'adapter.js': `${f['adapter.js']}const ref = '${CANARY}';\n` }) });
  assert.equal((await sub.report(['example-bank'], { root: code })).failed, false);
});

test('the command line: the folders git says the pull request adds, the report to the job\'s summary, the exit code', async () => {
  const root = repository();
  const logs = [];
  const errors = [];
  const summary = path.join(temp(), 'summary.md');
  const diff = (base, head) => {
    assert.deepEqual([base, head], ['b4se', 'HEAD']);
    return [{ status: 'A', path: 'adapters/example-bank/adapter.json' }];
  };
  assert.equal(await sub.main(['--base', 'b4se'], { root, env: { GITHUB_STEP_SUMMARY: summary }, log: (l) => logs.push(l), error: (e) => errors.push(e), diff }), 0);
  assert.match(logs[0], /^## Submissions/);
  assert.equal(fs.readFileSync(summary, 'utf8'), `${logs[0]}\n`);
  const leaky = repository({ change: (f) => ({ ...f, 'pages/accounts.html': `${CANARY}\n` }) });
  assert.equal(await sub.main(['--base', 'b4se', '--ai-review'], { root: leaky, env: {}, log: () => {}, error: (e) => errors.push(e), diff }), 1);
  assert.match(errors.at(-1), /looks like a real value/);
  assert.equal(await sub.main([], { root, env: {}, log: () => {}, error: (e) => errors.push(e), diff }), 2);
  assert.match(errors.at(-1), /--base <commit>/);
  assert.equal(await sub.main(['--nope'], { root, env: {}, log: () => {}, error: (e) => errors.push(e), diff }), 2);
});

test("git's view of a pull request: the files it adds, changes and removes since its base", () => {
  const root = temp();
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
  git('init', '-q', '-b', 'main');
  write(root, 'adapters/bmo/adapter.json', '{}');
  write(root, 'gone.txt', 'x');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();
  write(root, 'adapters/new/adapter.json', '{}');
  write(root, 'adapters/bmo/adapter.json', '{"v":2}');
  fs.rmSync(path.join(root, 'gone.txt'));
  git('add', '-A');
  git('commit', '-q', '-m', 'submission');
  assert.deepEqual(sub.changes(base, 'HEAD', root), [
    { status: 'M', path: 'adapters/bmo/adapter.json' },
    { status: 'A', path: 'adapters/new/adapter.json' },
    { status: 'D', path: 'gone.txt' },
  ]);
});
