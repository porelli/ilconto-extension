// Test helper: load extension content scripts into an isolated vm context with
// SPDX-License-Identifier: AGPL-3.0-or-later
// browser stubs, and serve BE.pageFetch from a fixture function.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');

function storage(initial = {}) {
  const data = { ...initial };
  return {
    getItem: (k) => (k in data ? String(data[k]) : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: (k) => { delete data[k]; },
    key: (i) => Object.keys(data)[i] ?? null,
    get length() { return Object.keys(data).length; },
  };
}

export function loadBank(files, {
  sessionStorage = {},
  localStorage = {},
  hostname = 'www.ubank.com.au',
  pathname = '/welcome/my/accounts',
  responses = () => ({ status: 404, body: {} }),
  chromeStorage = null, // object backing chrome.storage.local (callback API)
} = {}) {
  const calls = [];
  const listeners = { message: [], connect: [] };
  const context = {
    console,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    setTimeout,
    clearTimeout,
    crypto: webcrypto,
    location: { hostname, pathname, origin: `https://${hostname}`, search: '' },
    sessionStorage: storage(sessionStorage),
    localStorage: storage(localStorage),
    document: { cookie: '', createElement: () => ({}), head: { appendChild() {} } },
    chrome: {
      runtime: {
        onMessage: { addListener(fn) { listeners.message.push(fn); } },
        onConnect: { addListener(fn) { listeners.connect.push(fn); } },
        getURL: (p) => p,
        sendMessage() {},
        lastError: null,
      },
      storage: chromeStorage && {
        local: {
          get(keys, cb) {
            const list = keys == null ? Object.keys(chromeStorage) : (Array.isArray(keys) ? keys : [keys]);
            const out = {};
            for (const k of list) if (k in chromeStorage) out[k] = JSON.parse(JSON.stringify(chromeStorage[k]));
            cb(out);
          },
          set(items, cb) { Object.assign(chromeStorage, JSON.parse(JSON.stringify(items))); cb && cb(); },
        },
      },
    },
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), 'utf8'), context, { filename: f });
  }
  const BE = context.BankExtract;
  // Panel-only scripts (no common.js) have no BankExtract to stub.
  if (BE) BE.pageFetch = async (url, opts = {}) => {
    calls.push({ url, opts });
    const { status = 200, body = {} } = (await responses(url, opts)) || {};
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => JSON.parse(text),
      text: async () => text,
    };
  };
  return { BE, calls, listeners, context };
}
