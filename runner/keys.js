// Il Conto extension: the person's own minisign key, for publishing their
// adapters (ADR-1182 decisions 1 and 5).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The key is minisign's (ADR-1016's format, so minisign, rsign, Il Conto
// and the extension's catalogue all read it): an Ed25519 key pair whose
// secret key file is scrypt-encrypted under the person's passphrase, as
// `minisign -G` writes one. The extension keeps that file's text and the
// public key's; the passphrase is never kept. "Export the key" saves both
// files as they are, "Import a key" takes them back.
//
// The secret key file holds, in base64: "Ed", the KDF ("Sc", scrypt), the
// checksum's algorithm ("B2"), the KDF's salt (32 bytes), its opslimit and
// memlimit (8 bytes each, little-endian), then the key id (8 bytes), the
// secret key (the seed and the public key, 64) and their BLAKE2b-256
// checksum (32), those 104 bytes XORed with scrypt's output for the
// passphrase. This extension writes opslimit 2^21 and memlimit 2^27
// (scrypt N=2^16, r=8, p=1: 64 MiB, about a second in a browser) instead
// of minisign's 1 GiB, which a browser's page can't spare; every minisign
// reader takes the parameters the file names.
//
// A GitHub token (ADR-1182 decision 3) is kept under the same passphrase:
// AES-256-GCM, its key scrypt's of the passphrase with a salt of its own.
//
// Signatures are minisign's prehashed ones (BLAKE2b-512 of the file, "ED"),
// the only kind Il Conto takes, with the trusted comment
// `timestamp:<seconds>\tfile:<name>\thashed`, as scripts/build-catalogue.mjs
// signs. Ed25519 is Web Crypto's (Node's in the tests); scrypt and BLAKE2b
// are @noble/hashes' (vendor/libs).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoKeys = api;
})(globalThis, () => {
  'use strict';

  /** What this extension writes: scrypt N=2^16, r=8, p=1. */
  const OPSLIMIT = 2 ** 21;
  const MEMLIMIT = 2 ** 27;
  /** A secret key file's bytes, and where its parts are. */
  const BOX = 158;
  const KEYNUM = 54;
  /** Ed25519's PKCS #8 prefix: the 32-byte seed follows. */
  const PKCS8 = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

  /** A key that isn't minisign's, or a passphrase that doesn't open it. */
  class KeyError extends Error {
    constructor(code, message) {
      super(message);
      this.name = 'KeyError';
      this.code = code;
    }
  }

  const ascii = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  const concat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };
  const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
  const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  /** A key id as minisign prints it: its 8 bytes as a little-endian number, in hex. */
  const keyIdText = (bytes) => [...bytes].reverse().map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const u64 = (n) => {
    const out = new Uint8Array(8);
    let v = BigInt(n);
    for (let i = 0; i < 8; i += 1) {
      out[i] = Number(v & 0xffn);
      v >>= 8n;
    }
    return out;
  };
  const readU64 = (bytes, at) => {
    let v = 0n;
    for (let i = 7; i >= 0; i -= 1) v = (v << 8n) | BigInt(bytes[at + i]);
    return Number(v);
  };

  /**
   * libsodium's scrypt parameters for an opslimit and memlimit, as minisign
   * (and the minisign crate's raw_scrypt_params) picks them.
   */
  function scryptParams(opslimit, memlimit) {
    const ops = Math.max(32768, opslimit);
    const r = 8;
    let p;
    let log2 = 1;
    const grow = (maxN) => {
      while (log2 < 63 && 2 ** log2 <= maxN / 2) log2 += 1;
    };
    if (ops < Math.floor(memlimit / 32)) {
      p = 1;
      grow(Math.floor(ops / (r * 4)));
    } else {
      grow(Math.floor(memlimit / (r * 128)));
      p = Math.floor(Math.min(0x3fffffff, Math.floor(Math.floor(ops / 4) / 2 ** log2)) / r);
    }
    return { N: 2 ** log2, r, p };
  }

  /** The base64 line of a public key: "Ed", the key id and the Ed25519 key. */
  const publicLine = (keyId, raw) => b64(concat(ascii('Ed'), keyId, raw));

  /** minisign's .pub file for a public key's base64 line. */
  function pubText(line) {
    const keyId = keyIdText(unb64(line).slice(2, 10));
    return `untrusted comment: minisign public key ${keyId}\n${line}\n`;
  }

  /** The base64 line of a key file (`text`: the file, or its line alone), as bytes. */
  function boxOf(text) {
    const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '' && !l.startsWith('untrusted comment:'));
    const bytes = lines.length === 1 && /^[A-Za-z0-9+/]+={0,2}$/.test(lines[0]) ? unb64(lines[0]) : new Uint8Array(0);
    if (bytes.length !== BOX || !same(bytes.slice(0, 2), ascii('Ed')) || !same(bytes.slice(4, 6), ascii('B2'))) {
      throw new KeyError('key_invalid', "this isn't a minisign secret key file (a .key file)");
    }
    if (!same(bytes.slice(2, 4), ascii('Sc'))) throw new KeyError('key_unencrypted', "this key isn't encrypted with a passphrase: make one with a passphrase");
    return bytes;
  }

  /**
   * The keys over `env`: { subtle (Web Crypto), random(n) (n random bytes),
   * scrypt(password, salt, {N, r, p, dkLen}) (a promise of the bytes),
   * blake2b(bytes, {dkLen}) }.
   */
  function createKeys(env) {
    const checksum = (keyId, sk) => env.blake2b(concat(ascii('Ed'), keyId, sk), { dkLen: 32 });
    const stream = async (passphrase, salt, ops, mem) => {
      const { N, r, p } = scryptParams(ops, mem);
      return env.scrypt(new TextEncoder().encode(String(passphrase)), salt, { N, r, p, dkLen: 104 });
    };
    const xor = (bytes, mask) => bytes.map((b, i) => b ^ mask[i]);
    /** An AES-256-GCM key scrypt makes of `passphrase` with `salt`. */
    const aesKey = async (passphrase, salt, { N, r, p }) => env.subtle.importKey(
      'raw', await env.scrypt(new TextEncoder().encode(String(passphrase)), salt, { N, r, p, dkLen: 32 }), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'],
    );

    /** A signer of files with secret key `sk` (seed and public key) and key id `keyId`. */
    async function signer(keyId, sk) {
      const privateKey = await env.subtle.importKey('pkcs8', concat(PKCS8, sk.slice(0, 32)), { name: 'Ed25519' }, false, ['sign']);
      const line = publicLine(keyId, sk.slice(32));
      return {
        keyId: keyIdText(keyId),
        publicKey: line,
        pub: pubText(line),
        /** minisign's prehashed signature file for `bytes` named `file`, at `seconds`. */
        async sign(bytes, file, seconds) {
          const trusted = `timestamp:${seconds}\tfile:${file}\thashed`;
          const signature = new Uint8Array(await env.subtle.sign({ name: 'Ed25519' }, privateKey, env.blake2b(bytes, { dkLen: 64 })));
          const global = new Uint8Array(await env.subtle.sign({ name: 'Ed25519' }, privateKey, concat(signature, new TextEncoder().encode(trusted))));
          return `untrusted comment: signature from minisign secret key\n${b64(concat(ascii('ED'), keyId, signature))}\ntrusted comment: ${trusted}\n${b64(global)}\n`;
        },
      };
    }

    return {
      /**
       * A new key pair under `passphrase`: `{ key, pub, keyId, publicKey }`,
       * the secret key file's text (encrypted), the .pub file's, the key id
       * and the public key's base64 line.
       */
      async make(passphrase) {
        if (String(passphrase).length < 8) throw new KeyError('passphrase_short', 'a passphrase has 8 characters at least');
        const pair = await env.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
        const pkcs8 = new Uint8Array(await env.subtle.exportKey('pkcs8', pair.privateKey));
        const raw = new Uint8Array(await env.subtle.exportKey('raw', pair.publicKey));
        const sk = concat(pkcs8.slice(pkcs8.length - 32), raw);
        const keyId = env.random(8);
        const salt = env.random(32);
        const keynum = concat(keyId, sk, checksum(keyId, sk));
        const box = concat(ascii('EdScB2'), salt, u64(OPSLIMIT), u64(MEMLIMIT), xor(keynum, await stream(passphrase, salt, OPSLIMIT, MEMLIMIT)));
        const id = keyIdText(keyId);
        const line = publicLine(keyId, raw);
        return { key: `untrusted comment: minisign encrypted secret key ${id}\n${b64(box)}\n`, pub: pubText(line), keyId: id, publicKey: line };
      },
      /** The secret key file `text` opened with `passphrase`: a signer, or a KeyError. */
      async open(text, passphrase) {
        const bytes = boxOf(text);
        const keynum = xor(bytes.slice(KEYNUM), await stream(passphrase, bytes.slice(6, 38), readU64(bytes, 38), readU64(bytes, 46)));
        const keyId = keynum.slice(0, 8);
        const sk = keynum.slice(8, 72);
        if (!same(checksum(keyId, sk), keynum.slice(72))) throw new KeyError('passphrase_wrong', "the passphrase doesn't open this key");
        return signer(keyId, sk);
      },
      /**
       * `text` (a GitHub token, ADR-1182 decision 3) encrypted under
       * `passphrase`: AES-256-GCM with a key scrypt makes of it (the key's own
       * parameters, a salt of its own), as `{kdf, N, r, p, salt, iv, data}`.
       */
      async seal(passphrase, text) {
        const salt = env.random(32);
        const iv = env.random(12);
        const { N, r, p } = scryptParams(OPSLIMIT, MEMLIMIT);
        const key = await aesKey(passphrase, salt, { N, r, p });
        const data = new Uint8Array(await env.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(String(text))));
        return { kdf: 'scrypt', N, r, p, salt: b64(salt), iv: b64(iv), data: b64(data) };
      },
      /** What `seal` encrypted, opened with `passphrase`, or a KeyError. */
      async unseal(sealed, passphrase) {
        if (!sealed || sealed.kdf !== 'scrypt') throw new KeyError('sealed_invalid', "this isn't text the extension encrypted");
        const key = await aesKey(passphrase, unb64(sealed.salt), sealed);
        try {
          return new TextDecoder().decode(await env.subtle.decrypt({ name: 'AES-GCM', iv: unb64(sealed.iv) }, key, unb64(sealed.data)));
        } catch {
          throw new KeyError('passphrase_wrong', "the passphrase doesn't open it");
        }
      },
    };
  }

  return { OPSLIMIT, MEMLIMIT, KeyError, scryptParams, pubText, keyIdText, createKeys };
});
