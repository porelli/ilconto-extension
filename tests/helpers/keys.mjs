// Test helper: the person's own minisign keys (runner/keys.js) over Node's
// Web Crypto and @noble/hashes, as a page has them. Throwaway keys only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import crypto from 'node:crypto';

import { blake2b } from '@noble/hashes/blake2.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';

import { load } from './runner.mjs';

const keysModule = load('runner/keys.js');

export const nodeKeys = () => keysModule.createKeys({
  subtle: globalThis.crypto.subtle,
  random: (n) => new Uint8Array(crypto.randomBytes(n)),
  scrypt: (password, salt, options) => scryptAsync(password, salt, options),
  blake2b: (bytes, options) => blake2b(bytes, options),
});
