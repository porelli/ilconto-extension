// Il Conto extension: minisign signatures, as Il Conto checks a catalogue's
// index.json.minisig (its ADR-0096, ADR-0996).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A repository's public key is minisign's: "Ed", a key id of 8 bytes and the
// Ed25519 key, in base64 (the key file's second line, or the whole file). A
// signature file has four lines: an untrusted comment, the signature ("Ed"
// over the file, or "ED" over its BLAKE2b-512, minisign's default), the
// trusted comment, and the global signature over the signature and the
// trusted comment. Both signatures must verify with the repository's key,
// and the key ids must match. Ed25519 is the browser's (Web Crypto);
// BLAKE2b is @noble/hashes' (vendor/libs, scripts/build-libs.mjs).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoMinisign = api;
})(globalThis, () => {
  'use strict';

  /** A signature or key that isn't minisign's, or doesn't verify. */
  class SignatureInvalid extends Error {
    constructor(message) {
      super(message);
      this.name = 'SignatureInvalid';
      this.code = 'signature_invalid';
    }
  }

  const TRUSTED = 'trusted comment: ';
  const UNTRUSTED = 'untrusted comment: ';

  function decode(text, what) {
    // Strict base64: atob alone takes some text it shouldn't.
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length % 4 !== 0) throw new SignatureInvalid(`${what} isn't base64`);
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  }

  /** A key id as minisign prints it: its 8 bytes as a little-endian number, in hex. */
  const keyIdOf = (bytes) => [...bytes].reverse().map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const algorithm = (bytes) => String.fromCharCode(bytes[0], bytes[1]);

  /** The key in `text` (the key's base64 line, or minisign's .pub file): `{ keyId, key }`. */
  function readPublicKey(text) {
    const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
    const line = lines.length === 2 && lines[0].startsWith(UNTRUSTED) ? lines[1] : lines.length === 1 ? lines[0] : null;
    if (line === null) throw new SignatureInvalid("the public key is one line of base64 (or minisign's .pub file)");
    const bytes = decode(line, 'the public key');
    if (bytes.length !== 42 || algorithm(bytes) !== 'Ed') throw new SignatureInvalid("the public key isn't a minisign Ed25519 key");
    return { keyId: keyIdOf(bytes.slice(2, 10)), key: bytes.slice(10) };
  }

  /** The signature file `text`, read: its algorithm, key id, signature, trusted comment and global signature. */
  function readSignature(text) {
    const lines = String(text).split(/\r?\n/);
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    if (lines.length !== 4 || !lines[0].startsWith(UNTRUSTED) || !lines[2].startsWith(TRUSTED)) {
      throw new SignatureInvalid("the signature isn't a minisign signature file");
    }
    const signed = decode(lines[1].trim(), 'the signature');
    if (signed.length !== 74 || !['Ed', 'ED'].includes(algorithm(signed))) throw new SignatureInvalid("the signature isn't a minisign Ed25519 signature");
    const global = decode(lines[3].trim(), 'the global signature');
    if (global.length !== 64) throw new SignatureInvalid("the global signature isn't an Ed25519 signature");
    return {
      prehashed: algorithm(signed) === 'ED',
      keyId: keyIdOf(signed.slice(2, 10)),
      signature: signed.slice(10),
      trusted: lines[2].slice(TRUSTED.length),
      global,
    };
  }

  /**
   * Checks that `signatureText` signs `bytes` with `publicKey` (readPublicKey's):
   * resolves to the trusted comment, or rejects with SignatureInvalid.
   * `crypto` is { subtle, blake2b }.
   */
  async function verify(publicKey, bytes, signatureText, crypto) {
    const sig = readSignature(signatureText);
    if (sig.keyId !== publicKey.keyId) throw new SignatureInvalid(`signed with key ${sig.keyId}, not the repository's ${publicKey.keyId}`);
    let key;
    try {
      key = await crypto.subtle.importKey('raw', publicKey.key, { name: 'Ed25519' }, false, ['verify']);
    } catch {
      throw new SignatureInvalid("this browser can't check Ed25519 signatures: update it");
    }
    const message = sig.prehashed ? crypto.blake2b(bytes) : bytes;
    if (!(await crypto.subtle.verify({ name: 'Ed25519' }, key, sig.signature, message))) throw new SignatureInvalid("the signature doesn't match the file");
    const trusted = new TextEncoder().encode(sig.trusted);
    const both = new Uint8Array(sig.signature.length + trusted.length);
    both.set(sig.signature);
    both.set(trusted, sig.signature.length);
    if (!(await crypto.subtle.verify({ name: 'Ed25519' }, key, sig.global, both))) throw new SignatureInvalid("the trusted comment isn't the one signed");
    return sig.trusted;
  }

  return { SignatureInvalid, readPublicKey, readSignature, verify };
});
