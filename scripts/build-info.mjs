#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Stamps each build (scripts/build.sh) with what it was built from, so a
// loaded extension says which code it runs (ADR-1002, decision 16): the
// package's version, the git commit (its short hash, "-dirty" when tracked
// files differ from it; "unknown" in a copy without git) and the build's
// date, in UTC (SOURCE_DATE_EPOCH, in seconds, if set).
//
// Each build gets build-info.json, which the popup, the side panel and the
// Details page show (runner/build-info.js); Chrome's manifest also gets it as
// `version_name`, which chrome://extensions shows. Firefox's doesn't: it
// knows no `version_name` and warns of it as an unexpected property.
//
//   node scripts/build-info.mjs <out> <target>...   (targets: firefox, chrome)

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The build's file, beside its manifest. */
export const FILE = 'build-info.json';

/** The commit `root` is at, "-dirty" if a tracked file changed, or "unknown" without git. */
export function commitOf(root, run = execFileSync) {
  const git = (...args) => run('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const hash = git('rev-parse', '--short', 'HEAD');
    return git('status', '--porcelain', '--untracked-files=no') === '' ? hash : `${hash}-dirty`;
  } catch {
    return 'unknown';
  }
}

/** A date as the stamp gives it: `2026-11-25 05:30 UTC`. */
export const dateOf = (date) => `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** When the build is: SOURCE_DATE_EPOCH (seconds) if `env` sets it, else now. */
export const builtAt = (env = process.env, now = () => new Date()) =>
  (env.SOURCE_DATE_EPOCH ? new Date(Number(env.SOURCE_DATE_EPOCH) * 1000) : now());

/** The stamp of `root` built at `date`. */
export function stamp(root = ROOT, date = builtAt(), run = execFileSync) {
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  return { version, commit: commitOf(root, run), date: dateOf(date) };
}

/** The stamp as Chrome's `version_name`. */
export const versionName = (info) => `${info.version} ${info.commit} ${info.date}`;

/** Writes `info` into the build `dir` of `target`; answers its manifest. */
export function write(dir, target, info) {
  fs.writeFileSync(path.join(dir, FILE), `${JSON.stringify(info, null, 2)}\n`);
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (target === 'chrome') {
    manifest.version_name = versionName(info);
    fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return manifest;
}

/** Stamps `out`/<target> for each target, with one stamp. */
export function main([out, ...targets], root = ROOT, date = builtAt()) {
  const info = stamp(root, date);
  for (const target of targets) write(path.join(out, target), target, info);
  return info;
}

/* node:coverage ignore next 3 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`Build ${versionName(main(process.argv.slice(2)))}`);
}
