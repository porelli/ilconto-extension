// The person's own minisign key (runner/keys.js, ADR-1182 decisions 1 and
// 5): made under a passphrase in minisign's own encrypted format, opened
// only with it, read by minisign's other readers (the release's builder, the
// rsign test key), and signing as the catalogue's readers verify. Throwaway
// keys only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { blake2b } from '@noble/hashes/blake2.js';

import { inBrowser, load, ROOT } from './helpers/runner.mjs';
import { nodeKeys } from './helpers/keys.mjs';
import * as cat from '../scripts/build-catalogue.mjs';

const keysModule = load('runner/keys.js');
const minisign = load('runner/minisign.js');
const verifier = { subtle: globalThis.crypto.subtle, blake2b: (bytes) => blake2b(bytes) };

test("a key made under a passphrase opens only with it, and signs what the catalogue's reader verifies", async () => {
  const keys = nodeKeys();
  await assert.rejects(keys.make('short'), (e) => e.code === 'passphrase_short');
  const made = await keys.make('correct horse battery');
  assert.match(made.key, /^untrusted comment: minisign encrypted secret key [0-9A-F]{16}\n[A-Za-z0-9+/]+=*\n$/);
  assert.match(made.pub, /^untrusted comment: minisign public key [0-9A-F]{16}\n/);
  assert.equal(minisign.readPublicKey(made.pub).keyId, made.keyId);
  assert.equal(minisign.readPublicKey(made.publicKey).keyId, made.keyId);
  assert.doesNotMatch(made.key, new RegExp(made.publicKey.slice(14, 40).replace(/[+/]/g, '.')), 'the secret key file is encrypted');
  await assert.rejects(keys.open(made.key, 'wrong passphrase'), (e) => e.code === 'passphrase_wrong');
  const signer = await keys.open(made.key, 'correct horse battery');
  assert.deepEqual([signer.keyId, signer.publicKey, signer.pub], [made.keyId, made.publicKey, made.pub]);
  const index = new TextEncoder().encode('{"schema_version":1,"packs":[]}\n');
  const signature = await signer.sign(index, 'index.json', 1795700000);
  assert.equal(await minisign.verify(minisign.readPublicKey(made.publicKey), index, signature, verifier), 'timestamp:1795700000\tfile:index.json\thashed');
  assert.equal(minisign.readSignature(signature).prehashed, true, "minisign's prehashed kind, the only one Il Conto takes");
  // Another file isn't what it signed.
  await assert.rejects(minisign.verify(minisign.readPublicKey(made.publicKey), new TextEncoder().encode('{}'), signature, verifier), /doesn't match/);
  // Two keys are two keys.
  const other = await keys.make('another passphrase');
  assert.notEqual(other.keyId, made.keyId);
});

test("the key is minisign's own file: the release's builder opens it, and this opens rsign's", async () => {
  const keys = nodeKeys();
  const made = await keys.make('correct horse battery');
  // scrypt as this extension writes it: N=2^16, r=8, p=1 (64 MiB), named in the file.
  assert.deepEqual(keysModule.scryptParams(keysModule.OPSLIMIT, keysModule.MEMLIMIT), { N: 2 ** 16, r: 8, p: 1 });
  assert.equal(cat.scryptParams, keysModule.scryptParams, 'one rule, shared');
  const node = cat.readSecretKey(made.key, 'correct horse battery');
  assert.equal(node.keyId, made.keyId);
  assert.equal(node.publicKey, made.publicKey);
  assert.throws(() => cat.readSecretKey(made.key, 'wrong'), /doesn't open/);
  // rsign's test key (scrypt over an empty password, minisign's own parameters).
  const dir = path.join(ROOT, 'tests/fixtures/catalogue/rsign-key');
  const rsign = await keys.open(fs.readFileSync(path.join(dir, 'test.key'), 'utf8'), '');
  const pub = fs.readFileSync(path.join(dir, 'test.pub'), 'utf8');
  assert.equal(rsign.keyId, minisign.readPublicKey(pub).keyId);
  assert.equal(rsign.publicKey, pub.trim().split('\n').pop());
  // Not a key, or one without a passphrase (minisign -W): refused, saying which.
  await assert.rejects(keys.open('not a key', 'x'), (e) => e.code === 'key_invalid');
  await assert.rejects(keys.open(made.pub, 'x'), (e) => e.code === 'key_invalid');
  await assert.rejects(keys.open(cat.newKey().key, ''), (e) => e.code === 'key_unencrypted');
  assert.equal(new keysModule.KeyError('a', 'b').name, 'KeyError');
  assert.equal(keysModule.pubText(made.publicKey), made.pub);
  assert.equal(keysModule.keyIdText(Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0])), '0000000000000001');
  assert.deepEqual(keysModule.scryptParams(2 ** 25, 2 ** 20), { N: 2 ** 10, r: 8, p: 1024 }, 'memory-bound');
});

test('in the browser the file sets IlContoKeys', () => {
  const ctx = inBrowser(['runner/keys.js']);
  assert.equal(typeof ctx.IlContoKeys.createKeys, 'function');
});
