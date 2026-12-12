#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// The release's same-bytes check (ADR-1358, Il Conto's ADR-1357 design
// section 1): the catalogue a release publishes holds the very adapters its
// store builds bundle. For every pack of the catalogue's index, in every
// build given (the store zips' trees), the build bundles that adapter and
//
// - the pack's file is the one the index lists (its SHA-256),
// - its `code` is the build's adapter.js (unwrapped as the background reads
//   it) and its `sha256` that code's,
// - its `manifest` is the build's adapter.json, byte for byte,
// - its `package_sha256` is what the built extension's packageOf gives
//   (runner/background.js, the package it records of a run, ADR-1353),
// - its `runtime` is the runtime API the build's adapters were tested
//   against (the build's registry, from vendor/ilconto/PIN.json);
//
// and the build bundles no adapter the catalogue lacks. Any difference is
// listed and the command fails, so the release stops before anything is
// public. Only read: the catalogue's folder and the builds'.
//
//   node scripts/check-release.mjs <catalogue dir> <build dir>...

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const packs = require('../runner/packs.js');
const background = require('../runner/background.js');

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The built extension's reading of its bundled adapters, in the build at `dir`. */
function builtExtension(dir, registry) {
  return {
    sha256: async (bytes) => sha256(bytes),
    packs,
    bundled: async () => registry.adapters,
    packagedText: async (file) => fs.readFileSync(path.join(dir, file), 'utf8'),
  };
}

/** What differs between the catalogue in `catalogueDir` and the builds in `builds`: none when they hold the same adapters. */
export async function problems(catalogueDir, builds) {
  const out = [];
  const index = readJson(path.join(catalogueDir, 'index.json'));
  const listed = index.packs.filter((item) => item.type === 'adapters');
  const packed = {};
  for (const item of listed) {
    const bytes = fs.readFileSync(path.join(catalogueDir, item.path));
    if (sha256(bytes) !== item.sha256) out.push(`${item.path}: not the pack the index lists`);
    packed[item.id] = JSON.parse(bytes.toString('utf8'));
  }
  for (const dir of builds) {
    const registry = readJson(path.join(dir, 'runner', 'adapters', 'bundled.json'));
    const env = builtExtension(dir, registry);
    for (const id of Object.keys(registry.adapters)) if (!Object.prototype.hasOwnProperty.call(packed, id)) out.push(`${dir}: bundles ${id}, which the catalogue lacks`);
    for (const [id, pack] of Object.entries(packed)) {
      const what = `${dir}: ${id}`;
      if (!Object.prototype.hasOwnProperty.call(registry.adapters, id)) {
        out.push(`${what}: not bundled`);
        continue;
      }
      const shown = await background.details(env, id);
      if (shown.code.text !== pack.code) out.push(`${what}: its adapter.js isn't the pack's code`);
      if (sha256(Buffer.from(pack.code)) !== pack.sha256) out.push(`${what}: the pack's sha256 isn't its code's`);
      if (shown.json.text !== pack.manifest) out.push(`${what}: its adapter.json isn't the pack's manifest, byte for byte`);
      const made = await background.packageOf(env, id);
      if (made !== pack.package_sha256) out.push(`${what}: its package hash ${made} isn't the pack's package_sha256 ${pack.package_sha256}`);
      if (pack.runtime !== registry.runtime) out.push(`${what}: the pack's runtime ${pack.runtime} isn't the build's ${registry.runtime}`);
    }
  }
  return out;
}

/** The command line (see the header). Answers the exit code. */
export async function main(argv, log = console.error) {
  if (argv.length < 2) {
    log('usage: node scripts/check-release.mjs <catalogue dir> <build dir>...');
    return 2;
  }
  const [catalogueDir, ...builds] = argv;
  const found = await problems(catalogueDir, builds);
  for (const problem of found) log(problem);
  if (found.length > 0) return 1;
  log(`the catalogue's adapters are the ones ${builds.join(' and ')} bundle, byte for byte`);
  return 0;
}

/* node:coverage ignore next 3 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
