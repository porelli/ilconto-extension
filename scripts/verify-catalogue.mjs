#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// The release's own check of the catalogue it signed (ADR-1358), before
// anything is uploaded: the catalogue in <dir> read as the extension's
// catalogue and Il Conto's refresh read it, with the public key alone.
//
//   node scripts/verify-catalogue.mjs <catalogue dir> <minisign.pub>
//
// - index.json.minisig verifies index.json with the key in <minisign.pub>
//   (runner/minisign.js, the extension's own reader), and is minisign's
//   prehashed signature, the only kind Il Conto takes;
// - index.json is Il Conto's index (its pinned schema: an adapter's
//   `remote_browser` note beside its pack too, ADR-1369), and every pack it
//   lists is at its path with the size and SHA-256 it gives, with its type,
//   id and version, and is an `adapters` pack Il Conto's schema and the
//   extension's checks (runner/catalogue.js) take, its `sha256` its code's
//   and its `package_sha256` the package hash of its code and manifest
//   (runner/packs.js).
//
// The placeholder catalogue/minisign.pub, or a key that isn't minisign's,
// stops it at once. Every other problem is listed, and the command fails.
// Only read. The release runs `minisign -V -H` on the same files as well.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { blake2b } from '@noble/hashes/blake2.js';

import { readPublicKeyFile, validators } from './build-catalogue.mjs';

const require = createRequire(import.meta.url);
const minisign = require('../runner/minisign.js');
const catalogue = require('../runner/catalogue.js');
const packs = require('../runner/packs.js');

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const verifyCrypto = { subtle: globalThis.crypto.subtle, blake2b };

/** What is wrong with the catalogue in `dir` signed by the public key file `publicKeyFile`: none when it verifies. */
export async function problems(dir, publicKeyFile) {
  const { keyId, publicKey } = readPublicKeyFile(publicKeyFile);
  const key = minisign.readPublicKey(publicKey);
  const out = [];
  let bytes;
  let signature;
  try {
    bytes = fs.readFileSync(path.join(dir, 'index.json'));
    signature = fs.readFileSync(path.join(dir, 'index.json.minisig'), 'utf8');
  } catch (error) {
    return [`${dir}: ${error.code === 'ENOENT' ? `no ${path.basename(error.path)}` : error.message}`];
  }
  try {
    if (!minisign.readSignature(signature).prehashed) out.push("index.json.minisig: not minisign's prehashed signature, the only kind Il Conto takes");
    await minisign.verify(key, bytes, signature, verifyCrypto);
  } catch (error) {
    out.push(`index.json.minisig: ${error.message} (the key is ${keyId})`);
  }
  let index;
  try {
    index = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    return [...out, `index.json: ${error.message}`];
  }
  const check = validators();
  if (!check.index(index)) return [...out, ...check.index.errors.map((e) => `index.json: Il Conto's index schema: ${e.instancePath || '/'}: ${e.message}`)];
  for (const item of index.packs) {
    let packBytes;
    try {
      packBytes = fs.readFileSync(path.join(dir, item.path));
    } catch {
      out.push(`${item.path}: missing`);
      continue;
    }
    if (packBytes.length !== item.size) out.push(`${item.path}: ${packBytes.length} bytes, not the index's ${item.size}`);
    if (sha256(packBytes) !== item.sha256) out.push(`${item.path}: not the pack the index lists (its SHA-256)`);
    let pack;
    try {
      pack = JSON.parse(packBytes.toString('utf8'));
    } catch (error) {
      out.push(`${item.path}: ${error.message}`);
      continue;
    }
    if (item.type !== 'adapters') {
      out.push(`${item.path}: a ${item.type} pack, which the extension's catalogue doesn't publish`);
      continue;
    }
    for (const field of ['id', 'version']) if (pack[field] !== item[field]) out.push(`${item.path}: its ${field} isn't the index's`);
    // The digests the extension checks again on adding it, and Il Conto on installing it (its ADR-1357).
    const codeSum = sha256(Buffer.from(String(pack.code)));
    if (pack.sha256 !== codeSum) out.push(`${item.path}: its sha256 isn't its code's`);
    if (pack.package_sha256 !== sha256(Buffer.from(packs.packageList(codeSum, sha256(Buffer.from(String(pack.manifest))))))) out.push(`${item.path}: its package_sha256 isn't its code's and manifest's`);
    if (!check.adapters(pack)) for (const e of check.adapters.errors) out.push(`${item.path}: Il Conto's adapters schema: ${e.instancePath || '/'}: ${e.message}`);
    for (const p of catalogue.adapterPackProblems(pack)) out.push(`${item.path}: ${p}`);
  }
  return out;
}

/** The command line (see the header). Answers the exit code. */
export async function main(argv, { log = console.error } = {}) {
  if (argv.length !== 2) {
    log('usage: node scripts/verify-catalogue.mjs <catalogue dir> <minisign.pub>');
    return 2;
  }
  const [dir, publicKeyFile] = argv;
  let found;
  try {
    found = await problems(dir, publicKeyFile);
  } catch (error) {
    log(error.message);
    return 1;
  }
  if (found.length > 0) {
    for (const p of found) log(p);
    return 1;
  }
  const { packs } = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
  log(`${dir}: index.json verifies with ${publicKeyFile} (key id ${readPublicKeyFile(publicKeyFile).keyId}), and its ${packs.length} packs with it`);
  return 0;
}

/* node:coverage ignore next 3 */
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
