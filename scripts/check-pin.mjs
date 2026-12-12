#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// Holds vendor/ilconto/ and tests/fixtures/ilconto/ to vendor/ilconto/PIN.json
// (ADR-1002): the runtime API's version is a semantic version, each built
// file has its SHA-256, each fixture its git blob at the pinned Il Conto
// commit, and nothing else is there. CI runs it on every push;
// scripts/pin-ilconto.mjs --check (where Il Conto is checked out) also rebuilds
// the files from that commit and compares them.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ROOT, SEMVER, sha256, stored, storedId, walk } from './pin-ilconto.mjs';

/** What is wrong with the pinned files under `root`: none when in step with PIN.json. */
export function problems(root = ROOT) {
  const vendor = path.join(root, 'vendor', 'ilconto');
  const fixtures = path.join(root, 'tests', 'fixtures', 'ilconto');
  const pin = JSON.parse(fs.readFileSync(path.join(vendor, 'PIN.json'), 'utf8'));
  const out = [];
  if (!/^[0-9a-f]{40}$/.test(pin.commit)) out.push('PIN.json: commit is not a full commit id');
  if (typeof pin.runtime !== 'string' || !SEMVER.test(pin.runtime)) out.push("PIN.json: runtime is not the adapter runtime API's version (semver)");

  const built = new Set(walk(vendor).filter((f) => f !== 'PIN.json'));
  for (const [file, want] of Object.entries(pin.built)) {
    if (!built.delete(file)) out.push(`vendor/ilconto/${file}: missing`);
    else if (sha256(fs.readFileSync(path.join(vendor, file))) !== want) out.push(`vendor/ilconto/${file}: changed`);
  }
  for (const file of built) out.push(`vendor/ilconto/${file}: not pinned`);

  const present = new Set(fs.existsSync(fixtures) ? walk(fixtures) : []);
  for (const [file, want] of Object.entries(pin.fixtures)) {
    if (!present.delete(file)) out.push(`tests/fixtures/ilconto/${file}: missing`);
    else if (storedId(stored(path.join(fixtures, file))) !== want) out.push(`tests/fixtures/ilconto/${file}: changed`);
  }
  for (const file of present) out.push(`tests/fixtures/ilconto/${file}: not pinned`);
  return out;
}

/** The command line: 0 when in step, else 1 with each problem. */
export function main(root = ROOT, log = console.error) {
  const found = problems(root);
  for (const problem of found) log(problem);
  if (found.length === 0) log('vendor/ilconto and tests/fixtures/ilconto are as PIN.json pins them');
  return found.length === 0 ? 0 : 1;
}

/* node:coverage ignore next 3 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
