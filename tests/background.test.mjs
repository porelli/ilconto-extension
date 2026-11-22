import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ACTIVE = 7;

// background.js with just enough chrome.* to exercise the panel relays.
function background() {
  const listeners = { message: [], connect: [] };
  const sent = [];
  const connected = [];
  const chrome = {
    runtime: {
      onMessage: { addListener: (fn) => listeners.message.push(fn) },
      onConnect: { addListener: (fn) => listeners.connect.push(fn) },
      getManifest: () => ({ manifest_version: 2 }),
      getURL: (p) => p,
      lastError: null,
    },
    tabs: {
      query: (q, cb) => cb([{ id: ACTIVE }]),
      sendMessage: (tabId, msg, cb) => { sent.push({ tabId, msg }); cb({ ok: true }); },
      connect: (tabId, opts) => {
        const port = { tabId, opts, posted: [], postMessage(m) { this.posted.push(m); },
          onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, disconnect() {} };
        connected.push(port);
        return port;
      },
    },
  };
  const context = { chrome, console, URL, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(new URL('../background/background.js', import.meta.url), 'utf8'), context);
  const send = (message) => new Promise((resolve) => {
    for (const fn of listeners.message) fn(message, {}, resolve);
  });
  const connect = () => {
    const panel = { name: 'fetch-transactions', posted: [], postMessage(m) { this.posted.push(m); },
      onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, disconnect() {} };
    for (const fn of listeners.connect) fn(panel);
    return panel;
  };
  return { send, connect, sent, connected };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

test('relay sends to the active tab when no tabId is given', async () => {
  const bg = background();
  assert.deepEqual(await bg.send({ target: 'background', action: 'detect-bank' }), { ok: true });
  assert.equal(bg.sent[0].tabId, ACTIVE);
});

test('relay honours an explicit tabId', async () => {
  const bg = background();
  await bg.send({ target: 'background', action: 'download-csv', tabId: 42 });
  assert.equal(bg.sent[0].tabId, 42);
});

test('fetch port tells the panel which tab it is bound to', async () => {
  const bg = background();
  const panel = bg.connect();
  await tick();
  assert.equal(bg.connected[0].tabId, ACTIVE);
  assert.deepEqual(JSON.parse(JSON.stringify(panel.posted[0])), { type: 'tab', tabId: ACTIVE });
});
