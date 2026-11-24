// minisign signatures (runner/minisign.js): Il Conto's own (a synthetic index
// signed by the Rust minisign crate Il Conto signs with), minisign's two
// algorithms, and everything that must not verify.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { blake2b } from '@noble/hashes/blake2.js';

import { load, ROOT } from './helpers/runner.mjs';
import { minisignKeys } from './helpers/catalogue.mjs';

const minisign = load('runner/minisign.js');
const CRYPTO = { subtle: globalThis.crypto.subtle, blake2b };
const RSIGN = path.join(ROOT, 'tests', 'fixtures', 'catalogue', 'rsign');
const bad = (pattern) => (e) => e instanceof minisign.SignatureInvalid && e.code === 'signature_invalid' && pattern.test(e.message);

test("a signature made by the minisign crate Il Conto signs with verifies, its trusted comment answered", async () => {
  const key = minisign.readPublicKey(fs.readFileSync(path.join(RSIGN, 'key.pub'), 'utf8'));
  assert.equal(key.keyId, 'C4FD56275D313251', 'the key id as minisign prints it');
  const bytes = fs.readFileSync(path.join(RSIGN, 'index.json'));
  const signature = fs.readFileSync(path.join(RSIGN, 'index.json.minisig'), 'utf8');
  assert.equal(minisign.readSignature(signature).prehashed, true, "minisign's default, prehashed");
  assert.equal(await minisign.verify(key, bytes, signature, CRYPTO), 'synthetic test index');
  const changed = Buffer.from(bytes);
  changed[changed.length - 2] ^= 1;
  await assert.rejects(minisign.verify(key, changed, signature, CRYPTO), bad(/doesn't match the file/));
});

test('both algorithms verify; a key file of two lines is read as its key', async () => {
  const keys = minisignKeys();
  const bytes = Buffer.from('{"schema_version":1,"packs":[]}');
  const key = minisign.readPublicKey(`untrusted comment: minisign public key\n${keys.publicKey}\n`);
  assert.equal(key.keyId, keys.keyId);
  assert.equal(await minisign.verify(key, bytes, keys.sign(bytes), CRYPTO), 'timestamp:1764000000\tfile:index.json\thashed');
  const legacy = keys.sign(bytes, { legacy: true, trusted: 'legacy' });
  assert.equal(minisign.readSignature(legacy).prehashed, false);
  assert.equal(await minisign.verify(key, bytes, legacy.replace(/\n/g, '\r\n'), CRYPTO), 'legacy');
});

test('what is not a key or a signature, or another key, or a changed trusted comment, is refused', async () => {
  const keys = minisignKeys();
  const other = minisignKeys();
  const key = minisign.readPublicKey(keys.publicKey);
  const bytes = Buffer.from('data');
  for (const [text, why] of [
    ['', /one line of base64/],
    ['a\nb\nc', /one line of base64/],
    ['not base64!', /isn't base64/],
    ['QUJD', /isn't a minisign Ed25519 key/],
    [Buffer.from(`XX${'a'.repeat(40)}`).toString('base64'), /isn't a minisign Ed25519 key/],
  ]) assert.throws(() => minisign.readPublicKey(text), bad(why), text);
  const good = keys.sign(bytes).split('\n');
  const sig = (lines) => lines.join('\n');
  for (const [text, why] of [
    ['one line', /isn't a minisign signature file/],
    [sig([good[0], good[1], 'no trusted comment', good[3]]), /isn't a minisign signature file/],
    [sig(['no untrusted comment', good[1], good[2], good[3]]), /isn't a minisign signature file/],
    [sig([good[0], 'QUJD', good[2], good[3]]), /isn't a minisign Ed25519 signature/],
    [sig([good[0], Buffer.from(`Xx${'a'.repeat(72)}`).toString('base64'), good[2], good[3]]), /isn't a minisign Ed25519 signature/],
    [sig([good[0], good[1], good[2], 'QUJD']), /global signature isn't an Ed25519 signature/],
    [sig([good[0], good[1], good[2], '***']), /global signature isn't base64/],
  ]) assert.throws(() => minisign.readSignature(text), bad(why), text);
  await assert.rejects(minisign.verify(key, bytes, other.sign(bytes), CRYPTO), bad(/signed with key [0-9A-F]{16}, not the repository's/));
  // Another key's signature under this key's id: the signature fails.
  const forged = other.sign(bytes, { keyIdOf: Buffer.from(keys.keyId, 'hex').reverse() });
  await assert.rejects(minisign.verify(key, bytes, forged, CRYPTO), bad(/doesn't match the file/));
  const lines = keys.sign(bytes).split('\n');
  lines[2] = 'trusted comment: changed';
  await assert.rejects(minisign.verify(key, bytes, lines.join('\n'), CRYPTO), bad(/trusted comment isn't the one signed/));
  const noEd25519 = { subtle: { importKey: async () => { throw new Error('NotSupportedError'); } }, blake2b };
  await assert.rejects(minisign.verify(key, bytes, keys.sign(bytes), noEd25519), bad(/can't check Ed25519 signatures: update it/));
});

test('in the browser the file sets IlContoMinisign', async () => {
  const { inBrowser } = await import('./helpers/runner.mjs');
  const realm = inBrowser(['runner/minisign.js'], { atob });
  assert.equal(typeof realm.IlContoMinisign.verify, 'function');
});
