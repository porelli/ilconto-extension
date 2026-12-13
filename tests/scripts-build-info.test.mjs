// Each build's stamp (scripts/build-info.mjs, ADR-1002 decision 16): the
// package's version, the build number (the commits of the history), the
// commit ("-dirty" with tracked changes, "unknown" without git) and the date,
// in build-info.json with the build's id, both manifests' version
// (<version>.<build>), Chrome's version_name, and the background's entry,
// whose service worker loads its scripts with the id (amendment of
// 2026-11-29).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildOf, builtAt, commitOf, dateOf, ENTRY, FILE, idOf, main, manifestVersion, ROOT, stamp, UNBUILT, versionName, write } from '../scripts/build-info.mjs';

const DATE = new Date('2026-11-25T05:30:59.000Z');

/** git, faked: its answers to rev-parse, rev-list and status, and what it was asked. */
function fakeGit(status, hash = 'abc1234', count = '214') {
  const asked = [];
  const run = (cmd, args) => {
    asked.push([cmd, ...args]);
    if (args.includes('rev-list')) return `${count}\n`;
    return args.includes('rev-parse') ? `${hash}\n` : status;
  };
  return { asked, run };
}

/** The background entry a build carries, unstamped. */
const ENTRY_CODE = `'use strict';\n\n${UNBUILT}\n`;

/** This checkout's git answer to `args`, or null in a copy without git history (a build host's, which has no .git). */
function gitHere(...args) {
  try {
    return execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** A synthetic build folder: a package.json, and for each target its manifest and background entry. */
function folder(manifest = { manifest_version: 3, name: 'Il Conto', version: '2.3.4' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-build-info-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '2.3.4' }));
  for (const target of ['firefox', 'chrome']) {
    fs.mkdirSync(path.join(dir, target, 'background'), { recursive: true });
    fs.writeFileSync(path.join(dir, target, 'manifest.json'), JSON.stringify({ ...manifest, name: `Il Conto ${target}` }));
    fs.writeFileSync(path.join(dir, target, ENTRY), ENTRY_CODE);
  }
  return dir;
}

test('the commit: its short hash, "-dirty" when a tracked file changed, "unknown" without git', () => {
  const clean = fakeGit('');
  assert.equal(commitOf('/repo', clean.run), 'abc1234');
  assert.deepEqual(clean.asked, [['git', '-C', '/repo', 'rev-parse', '--short', 'HEAD'], ['git', '-C', '/repo', 'status', '--porcelain', '--untracked-files=no']]);
  assert.equal(commitOf('/repo', fakeGit(' M runner/popup.js\n').run), 'abc1234-dirty');
  assert.equal(commitOf('/repo', () => { throw new Error('not a git repository'); }), 'unknown');
  // This checkout's, as git says; a copy without its history (a build host's), unknown.
  const head = gitHere('rev-parse', '--short', 'HEAD');
  if (head === null) assert.equal(commitOf(ROOT), 'unknown');
  else assert.match(commitOf(ROOT), new RegExp(`^${head}(-dirty)?$`));
  // A folder outside any repository.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-no-git-'));
  try {
    assert.equal(commitOf(outside), 'unknown');
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('the build number: the commits of the history, 0 without git or with a count that is none', () => {
  const git = fakeGit('');
  assert.equal(buildOf('/repo', git.run), 214);
  assert.deepEqual(git.asked, [['git', '-C', '/repo', 'rev-list', '--count', 'HEAD']]);
  assert.equal(buildOf('/repo', fakeGit('', 'abc1234', 'many').run), 0);
  assert.equal(buildOf('/repo', () => { throw new Error('not a git repository'); }), 0);
  // This checkout's, as git counts it; a copy without its history (a build host's), 0.
  const count = gitHere('rev-list', '--count', 'HEAD');
  assert.equal(buildOf(ROOT), count === null ? 0 : Number(count));
});

test('the date: to the minute, in UTC, SOURCE_DATE_EPOCH if set', () => {
  assert.equal(dateOf(DATE), '2026-11-25 05:30 UTC');
  assert.equal(builtAt({ SOURCE_DATE_EPOCH: '1795584600' }).toISOString(), '2026-11-25T05:30:00.000Z');
  assert.equal(builtAt({}, () => DATE), DATE);
  assert.ok(builtAt() instanceof Date);
});

test('the stamp: the package\'s version, the build number, the commit and the date; the manifests\' version and Chrome\'s version_name of it', () => {
  const dir = folder();
  try {
    const info = stamp(dir, DATE, fakeGit('').run);
    assert.deepEqual(info, { version: '2.3.4', build: 214, commit: 'abc1234', date: '2026-11-25 05:30 UTC' });
    assert.equal(manifestVersion(info), '2.3.4.214');
    assert.equal(versionName(info), '2.3.4.214 abc1234 2026-11-25 05:30 UTC');
    assert.equal(stamp(ROOT, DATE).version, JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the build\'s id: a hash of its files\' paths and bytes, but its stamp\'s own; any change gives another', () => {
  const dir = folder();
  try {
    const chrome = path.join(dir, 'chrome');
    const id = idOf(chrome);
    assert.match(id, /^[0-9a-f]{16}$/);
    assert.equal(idOf(chrome), id, 'the same files, the same id');
    fs.writeFileSync(path.join(chrome, FILE), '{}');
    assert.equal(idOf(chrome), id, 'not its own stamp');
    assert.notEqual(idOf(path.join(dir, 'firefox')), id, 'another manifest');
    fs.writeFileSync(path.join(chrome, 'background', 'other.js'), '');
    assert.notEqual(idOf(chrome), id, 'one more file');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('each build gets build-info.json with its id, its manifest\'s version, the id in its background entry; Chrome\'s manifest also version_name, Firefox\'s not (it knows no such key)', () => {
  const dir = folder();
  try {
    const info = { version: '2.3.4', build: 214, commit: 'abc1234-dirty', date: '2026-11-25 05:30 UTC' };
    const ids = { firefox: idOf(path.join(dir, 'firefox')), chrome: idOf(path.join(dir, 'chrome')) };
    const firefox = write(path.join(dir, 'firefox'), 'firefox', info);
    assert.equal(firefox.version_name, undefined);
    assert.equal(fs.readFileSync(path.join(dir, 'firefox', 'manifest.json'), 'utf8'), `${JSON.stringify({ manifest_version: 3, name: 'Il Conto firefox', version: '2.3.4.214' }, null, 2)}\n`);
    assert.equal(write(path.join(dir, 'chrome'), 'chrome', info).version_name, '2.3.4.214 abc1234-dirty 2026-11-25 05:30 UTC');
    const chrome = JSON.parse(fs.readFileSync(path.join(dir, 'chrome', 'manifest.json'), 'utf8'));
    assert.deepEqual([chrome.version, chrome.version_name], ['2.3.4.214', '2.3.4.214 abc1234-dirty 2026-11-25 05:30 UTC']);
    for (const target of ['firefox', 'chrome']) {
      assert.equal(fs.readFileSync(path.join(dir, target, FILE), 'utf8'), `${JSON.stringify({ ...info, id: ids[target] }, null, 2)}\n`);
      assert.equal(fs.readFileSync(path.join(dir, target, ENTRY), 'utf8'), `'use strict';\n\nglobalThis.IlContoBuild = '${ids[target]}';\n`);
    }
    // An entry that doesn't say it is unbuilt (stamped already, or changed): the build stops.
    assert.throws(() => write(path.join(dir, 'chrome'), 'chrome', info), /background\/background\.js doesn't say globalThis\.IlContoBuild = 'unbuilt';/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('one stamp for both builds of a run, each with its own id', () => {
  const dir = folder();
  try {
    // A folder outside git: its build number is 0, its commit unknown.
    const info = main([dir, 'firefox', 'chrome'], dir, DATE);
    assert.deepEqual(info, { version: '2.3.4', build: 0, commit: 'unknown', date: '2026-11-25 05:30 UTC' });
    const read = (target) => JSON.parse(fs.readFileSync(path.join(dir, target, FILE), 'utf8'));
    const [firefox, chrome] = [read('firefox'), read('chrome')];
    assert.deepEqual({ ...firefox, id: undefined }, { ...info, id: undefined });
    assert.deepEqual({ ...chrome, id: undefined }, { ...info, id: undefined });
    assert.notEqual(firefox.id, chrome.id);
    assert.equal(FILE, 'build-info.json');
    const again = folder();
    try {
      assert.equal(typeof main([again, 'firefox']).date, 'string');
    } finally {
      fs.rmSync(again, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
