// Each build's stamp (scripts/build-info.mjs, ADR-1002 decision 16): the
// package's version, the commit ("-dirty" with tracked changes, "unknown"
// without git) and the date, in build-info.json and Chrome's version_name.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { builtAt, commitOf, dateOf, FILE, main, ROOT, stamp, versionName, write } from '../scripts/build-info.mjs';

const DATE = new Date('2026-11-25T05:30:59.000Z');

/** git, faked: its answers to rev-parse and status, and what it was asked. */
function fakeGit(status, hash = 'abc1234') {
  const asked = [];
  const run = (cmd, args) => {
    asked.push([cmd, ...args]);
    return args.includes('rev-parse') ? `${hash}\n` : status;
  };
  return { asked, run };
}

/** A synthetic build folder: a package.json and one manifest. */
function folder(manifest = { manifest_version: 3, name: 'Il Conto', version: '2.3.4' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-build-info-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '2.3.4' }));
  for (const target of ['firefox', 'chrome']) {
    fs.mkdirSync(path.join(dir, target));
    fs.writeFileSync(path.join(dir, target, 'manifest.json'), JSON.stringify(manifest));
  }
  return dir;
}

test('the commit: its short hash, "-dirty" when a tracked file changed, "unknown" without git', () => {
  const clean = fakeGit('');
  assert.equal(commitOf('/repo', clean.run), 'abc1234');
  assert.deepEqual(clean.asked, [['git', '-C', '/repo', 'rev-parse', '--short', 'HEAD'], ['git', '-C', '/repo', 'status', '--porcelain', '--untracked-files=no']]);
  assert.equal(commitOf('/repo', fakeGit(' M runner/popup.js\n').run), 'abc1234-dirty');
  assert.equal(commitOf('/repo', () => { throw new Error('not a git repository'); }), 'unknown');
  // This checkout's, as git says.
  const head = execFileSync('git', ['-C', ROOT, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  assert.match(commitOf(ROOT), new RegExp(`^${head}(-dirty)?$`));
  // A folder outside any repository.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-no-git-'));
  try {
    assert.equal(commitOf(outside), 'unknown');
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('the date: to the minute, in UTC, SOURCE_DATE_EPOCH if set', () => {
  assert.equal(dateOf(DATE), '2026-11-25 05:30 UTC');
  assert.equal(builtAt({ SOURCE_DATE_EPOCH: '1795584600' }).toISOString(), '2026-11-25T05:30:00.000Z');
  assert.equal(builtAt({}, () => DATE), DATE);
  assert.ok(builtAt() instanceof Date);
});

test('the stamp: the package\'s version, the commit and the date; Chrome\'s version_name of it', () => {
  const dir = folder();
  try {
    const info = stamp(dir, DATE, fakeGit('').run);
    assert.deepEqual(info, { version: '2.3.4', commit: 'abc1234', date: '2026-11-25 05:30 UTC' });
    assert.equal(versionName(info), '2.3.4 abc1234 2026-11-25 05:30 UTC');
    assert.equal(stamp(ROOT, DATE).version, JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('each build gets build-info.json; Chrome\'s manifest also version_name, Firefox\'s nothing (it knows no such key)', () => {
  const dir = folder();
  try {
    const info = { version: '2.3.4', commit: 'abc1234-dirty', date: '2026-11-25 05:30 UTC' };
    const firefox = write(path.join(dir, 'firefox'), 'firefox', info);
    assert.equal(firefox.version_name, undefined);
    assert.equal(fs.readFileSync(path.join(dir, 'firefox', 'manifest.json'), 'utf8'), JSON.stringify({ manifest_version: 3, name: 'Il Conto', version: '2.3.4' }));
    assert.equal(write(path.join(dir, 'chrome'), 'chrome', info).version_name, '2.3.4 abc1234-dirty 2026-11-25 05:30 UTC');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'chrome', 'manifest.json'), 'utf8')).version_name, '2.3.4 abc1234-dirty 2026-11-25 05:30 UTC');
    for (const target of ['firefox', 'chrome']) {
      assert.equal(fs.readFileSync(path.join(dir, target, FILE), 'utf8'), `${JSON.stringify(info, null, 2)}\n`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('one stamp for both builds of a run', () => {
  const dir = folder();
  try {
    // A folder outside git: its commit is unknown.
    const info = main([dir, 'firefox', 'chrome'], dir, DATE);
    assert.deepEqual(info, { version: '2.3.4', commit: 'unknown', date: '2026-11-25 05:30 UTC' });
    const read = (target) => JSON.parse(fs.readFileSync(path.join(dir, target, FILE), 'utf8'));
    assert.deepEqual(read('firefox'), info);
    assert.deepEqual(read('chrome'), info);
    assert.equal(FILE, 'build-info.json');
    assert.equal(typeof main([dir, 'firefox']).date, 'string');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
