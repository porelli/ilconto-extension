// Test helper: what a synthetic site's own scripts give page code in Node
// (tests/helpers/harness-x3a.mjs's page.run), per bundled adapter. The browser
// tests give the same from a page script (tests/browser/bundled-x3a.e2e.mjs).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { webcrypto } from 'node:crypto';

/**
 * IndexedDB as BMO's app uses it, in memory: `stores` maps a database to its
 * object stores' records; `fail` names a step that errs ('open', 'read').
 */
export function fakeIndexedDB(stores, fail = null) {
  const later = (request, ok) => queueMicrotask(() => (ok ? request.onsuccess() : request.onerror()));
  return {
    open(name) {
      const db = stores[name] || {};
      const request = {
        result: {
          objectStoreNames: { contains: (store) => store in db },
          transaction: (store) => ({
            objectStore: () => {
              const all = { result: db[store] };
              later(all, fail !== 'read');
              return { getAll: () => all };
            },
          }),
          close() {},
        },
      };
      later(request, fail !== 'open');
      return request;
    },
  };
}

/** BMO's app key: an RSA-PSS pair, its private key not extractable, as the app makes it. */
export async function bmoKey() {
  const pair = await webcrypto.subtle.generateKey(
    { name: 'RSA-PSS', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, false, ['sign', 'verify'],
  );
  const jwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  return { pair, jwk: { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'PS256' } };
}

/** One key for the runs that don't name theirs: an RSA key takes a while to make. */
let shared = null;

/** BMO's page: its key in IndexedDB, its XSRF cookie, a browser. */
export async function bmoPage({ key, records, fail, cookie = 'theme=dark; XSRF-TOKEN=xsrf%2Dsynthetic%2D4Lp' } = {}) {
  const k = key || (await (shared ||= bmoKey()));
  const kept = records || [
    { userId: 'user-synthetic-0', privateKey: k.pair.privateKey, jwk: k.jwk },
    { userId: 'user-synthetic-1', privateKey: k.pair.privateKey, jwk: k.jwk },
  ];
  return {
    // The app's moments pass at once here (bmoMoment waits for its requests).
    setTimeout: (fn) => queueMicrotask(fn),
    crypto: webcrypto,
    btoa,
    TextEncoder,
    document: { cookie },
    navigator: { userAgent: 'SyntheticBrowser/1.0' },
    indexedDB: fakeIndexedDB({ 'biometric-plugin': { 'dpop-keys': kept } }, fail),
  };
}

/** What `name`'s page gives page code. */
export async function pageGlobals(name) {
  return name === 'bmo' ? bmoPage() : {};
}
