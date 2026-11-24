// Test helper: the runner's scripts in Node, and fakes of the browser APIs
// they call (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const require = createRequire(import.meta.url);

/** A runner script as a CommonJS module. */
export const load = (file) => require(path.join(ROOT, file));

/**
 * Scripts run as the browser runs them: in a context of their own (its own
 * JavaScript built-ins, the host's few APIs and `globals`), named for
 * coverage. Values from it have its built-ins: compare them as `plain`.
 */
export function inBrowser(files, globals = {}) {
  // `globals` itself becomes the global (a page's window is its own global).
  const host = { console, URL, URLSearchParams, TextEncoder, TextDecoder, atob, btoa, setTimeout, clearTimeout, queueMicrotask, Headers };
  for (const [name, value] of Object.entries(host)) if (!(name in globals)) globals[name] = value;
  const context = vm.isContext(globals) ? globals : vm.createContext(globals);
  context.globalThis = context;
  for (const file of [].concat(files)) {
    const full = path.join(ROOT, file);
    vm.runInContext(fs.readFileSync(full, 'utf8'), context, { filename: full });
  }
  return context;
}

/** An event of the extension APIs: listeners, and a way to fire them. */
export function event() {
  const listeners = [];
  return {
    listeners,
    addListener: (fn) => listeners.push(fn),
    removeListener: (fn) => {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    hasListener: (fn) => listeners.includes(fn),
    fire: (...args) => listeners.map((fn) => fn(...args)),
  };
}

/** A port: what it posted, and its peer's side. */
export function port(name, sender = {}) {
  const onMessage = event();
  const onDisconnect = event();
  const posted = [];
  return {
    name,
    sender,
    posted,
    onMessage,
    onDisconnect,
    disconnected: false,
    postMessage: (m) => posted.push(m),
    disconnect() {
      this.disconnected = true;
    },
  };
}

export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** A value as plain JSON of this realm. */
export const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
