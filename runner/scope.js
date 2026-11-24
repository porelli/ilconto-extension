// Il Conto extension: the scope a bundled adapter's code runs in (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A bundled adapter is a file of the extension, wrapped at build time
// (scripts/build-adapters.mjs) as
//
//   __ilcontoAdapterFile(function (scope) { with (scope) { return (function () {
//     "use strict"; <adapter.js> }).call(undefined); } });
//
// and run in the realm page once the realm is locked (SES). Its free names
// resolve through `scope`: JavaScript's own globals, and the few the harness
// gives an adapter (DOMParser, URL, URLSearchParams, the text codecs; Il
// Conto's compartment, ADR-0989), nothing of the page it runs in: no
// `document`, `window`, `chrome`, `fetch`, storage or timers. This is SES's
// scope proxy without its evaluator (the extension's pages may not `eval`).
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoScope = api;
})(globalThis, () => {
  'use strict';

  // ECMAScript's global names (the frozen intrinsics once the realm is locked).
  const LANGUAGE = [
    'AggregateError', 'Array', 'ArrayBuffer', 'Atomics', 'BigInt', 'BigInt64Array', 'BigUint64Array',
    'Boolean', 'DataView', 'Date', 'Error', 'EvalError', 'FinalizationRegistry', 'Float32Array',
    'Float64Array', 'Infinity', 'Int8Array', 'Int16Array', 'Int32Array', 'Intl', 'Iterator', 'JSON',
    'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise', 'Proxy', 'RangeError', 'ReferenceError',
    'Reflect', 'RegExp', 'Set', 'SharedArrayBuffer', 'String', 'Symbol', 'SyntaxError', 'TypeError',
    'URIError', 'Uint8Array', 'Uint8ClampedArray', 'Uint16Array', 'Uint32Array', 'WeakMap', 'WeakRef',
    'WeakSet', 'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'isFinite',
    'isNaN', 'parseFloat', 'parseInt', 'undefined',
  ];

  // What the harness and Il Conto's compartment give an adapter beside them.
  const GIVEN = ['DOMParser', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder'];

  // What the recipe runner needs beside those (ADR-0988 §10): WebAssembly,
  // and the timers its replays yield on.
  const RECIPE = ['WebAssembly', 'setTimeout', 'clearTimeout', 'queueMicrotask'];

  // The host's functions among them, bound to this realm's global: called by
  // their bare name in a `with` block, they would get the scope as `this`.
  const BOUND = ['setTimeout', 'clearTimeout', 'queueMicrotask'];
  const WINDOW = globalThis;

  /**
   * The globals of one run: `names` taken from `realm` (each hardened when
   * `harden` is given), then `extra` (defineAdapter, the recipe), with
   * `globalThis` the record itself. Frozen.
   */
  function globalsOf(realm, names, extra, harden) {
    const record = Object.create(null);
    for (const name of names) {
      if (!(name in realm)) continue;
      const value = BOUND.includes(name) ? realm[name].bind(WINDOW) : realm[name];
      record[name] = harden ? harden(value) : value;
    }
    Object.assign(record, extra);
    record.globalThis = record;
    return Object.freeze(record);
  }

  /**
   * The `with` scope over `record`: every name resolves here (so none
   * reaches the realm's global), to the record's value or `undefined`, and
   * none can be set.
   */
  function scopeOf(record) {
    return new Proxy(record, {
      has: () => true,
      get: (target, name) => (typeof name === 'string' && Object.prototype.hasOwnProperty.call(target, name)
        ? target[name] : undefined),
      set: (target, name) => {
        throw new TypeError(`an adapter can't set the global ${String(name)}`);
      },
      defineProperty: () => false,
      deleteProperty: () => false,
    });
  }

  /** The scope a code adapter runs in. */
  function adapterScope(realm, defineAdapter, harden) {
    return scopeOf(globalsOf(realm, [...LANGUAGE, ...GIVEN], { defineAdapter }, harden));
  }

  /** The scope the recipe runner runs in: an adapter's, the recipe and its own needs. */
  function recipeScope(realm, defineAdapter, recipe, harden) {
    return scopeOf(globalsOf(realm, [...LANGUAGE, ...GIVEN, ...RECIPE], { defineAdapter, ILCONTO_RECIPE: recipe }, harden));
  }

  /**
   * A `Date` whose clock is `now` (milliseconds), for runs with a fixed
   * clock (the conformance cases' "today"); dates built from values are
   * untouched.
   */
  function fixedDate(RealDate, now) {
    function FixedDate(...args) {
      if (!new.target) return new RealDate(now).toString();
      return args.length === 0 ? new RealDate(now) : new RealDate(...args);
    }
    Object.setPrototypeOf(FixedDate, RealDate);
    // Defined, not assigned: a locked realm's Date has a read-only `now` it would inherit.
    Object.defineProperty(FixedDate, 'prototype', { value: RealDate.prototype });
    Object.defineProperty(FixedDate, 'now', { value: () => now });
    return FixedDate;
  }

  return { LANGUAGE, GIVEN, RECIPE, BOUND, globalsOf, scopeOf, adapterScope, recipeScope, fixedDate };
});
