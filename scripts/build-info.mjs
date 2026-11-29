#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Stamps each build (scripts/build.sh) with what it was built from, so a
// loaded extension says which code it runs (ADR-1002, decision 16): the
// package's version, the build number (how many commits the checkout's
// history holds: it grows with every commit; 0 in a copy without git), the
// git commit (its short hash, "-dirty" when tracked files differ from it;
// "unknown" in a copy without git) and the build's date, in UTC
// (SOURCE_DATE_EPOCH, in seconds, if set).
//
// Each build gets build-info.json, which the popup, the side panel and the
// Details page show (runner/build-info.js), with the build's id: a hash of
// every file of the build, so two builds of different code never share one.
// Both manifests' `version` becomes <version>.<build> (Chrome and Firefox
// take four numbers), so the browser sees each rebuild as a new version;
// Chrome's manifest also gets the stamp as `version_name`, which
// chrome://extensions shows. Firefox's doesn't: it knows no `version_name`
// and warns of it as an unexpected property. The background's entry
// (background/background.js) gets the id too: Chrome's service worker loads
// the runner's scripts with it in their URLs, so a worker never runs one
// build's scripts with another's (a rebuilt extension loaded at the same path
// kept running the old runs.js, 2026-11-29), and the sources page compares
// the worker's id with its own (ADR-1002, amendment of 2026-11-29).
//
//   node scripts/build-info.mjs <out> <target>...   (targets: firefox, chrome)

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The build's file, beside its manifest. */
export const FILE = 'build-info.json';

/** The background's entry, which carries the build's id. */
export const ENTRY = 'background/background.js';
/** What the entry says before a build stamps it. */
export const UNBUILT = "globalThis.IlContoBuild = 'unbuilt';";

const gitOf = (root, run) => (...args) => run('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** The commit `root` is at, "-dirty" if a tracked file changed, or "unknown" without git. */
export function commitOf(root, run = execFileSync) {
  const git = gitOf(root, run);
  try {
    const hash = git('rev-parse', '--short', 'HEAD');
    return git('status', '--porcelain', '--untracked-files=no') === '' ? hash : `${hash}-dirty`;
  } catch {
    return 'unknown';
  }
}

/** The build number of `root`: the commits its history holds (0 without git). */
export function buildOf(root, run = execFileSync) {
  try {
    const count = Number(gitOf(root, run)('rev-list', '--count', 'HEAD'));
    return Number.isSafeInteger(count) && count >= 0 ? count : 0;
  } catch {
    return 0;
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
  return { version, build: buildOf(root, run), commit: commitOf(root, run), date: dateOf(date) };
}

/** The manifests' version of a stamp: the package's, then the build number. */
export const manifestVersion = (info) => `${info.version}.${info.build}`;

/** The stamp as Chrome's `version_name`. */
export const versionName = (info) => `${manifestVersion(info)} ${info.commit} ${info.date}`;

/** Every file under `dir`, by its path from it (`/`-separated), sorted. */
function filesUnder(dir, from = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? filesUnder(full, from) : [path.relative(from, full).split(path.sep).join('/')];
  }).sort();
}

/** The id of the build `dir`: a hash of each of its files' path and bytes (but the stamp's own). */
export function idOf(dir) {
  const hash = createHash('sha256');
  for (const file of filesUnder(dir).filter((f) => f !== FILE)) {
    hash.update(`${file}\0`);
    hash.update(fs.readFileSync(path.join(dir, file)));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * Writes `info` into the build `dir` of `target`, with the build's id:
 * build-info.json, the manifest's version (and Chrome's version_name), and
 * the background entry's id. Answers the manifest.
 */
export function write(dir, target, info) {
  const id = idOf(dir);
  fs.writeFileSync(path.join(dir, FILE), `${JSON.stringify({ ...info, id }, null, 2)}\n`);
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  manifest.version = manifestVersion(info);
  if (target === 'chrome') manifest.version_name = versionName(info);
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  const entry = path.join(dir, ENTRY);
  const code = fs.readFileSync(entry, 'utf8');
  if (!code.includes(UNBUILT)) throw new Error(`${ENTRY} doesn't say ${UNBUILT}`);
  fs.writeFileSync(entry, code.replace(UNBUILT, `globalThis.IlContoBuild = ${JSON.stringify(id).replaceAll('"', "'")};`));
  return manifest;
}

/** Stamps `out`/<target> for each target, with one stamp (each its own id); answers the stamp. */
export function main([out, ...targets], root = ROOT, date = builtAt()) {
  const info = stamp(root, date);
  for (const target of targets) write(path.join(out, target), target, info);
  return info;
}

/* node:coverage ignore next 3 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(`Build ${versionName(main(process.argv.slice(2)))}`);
}
