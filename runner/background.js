// Il Conto extension: the runner's side of the background (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Builds the runner (runner/runs.js) over this browser's APIs (Chrome's
// service worker or Firefox's background page) and listens for:
// - `adapter-run` from the extension's own pages (the panel): one run on a tab;
// - the realm page's port, for the run that opened it;
// - a closed tab, which ends its run.
// Loaded after Il Conto's runtime (vendor/ilconto) and the runner's scripts.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root.IlContoAdapterRuntime) root.IlContoRunner = api.install(root);
})(globalThis, () => {
  'use strict';

  const REALM = 'runner/realm.html';
  const RELOAD_MS = 30_000;

  /** The runner's environment over `root`'s browser APIs. */
  function environment(root) {
    const api = root.browser || root.chrome;
    const mv3 = api.runtime.getManifest().manifest_version >= 3;
    const firefox = typeof root.browser !== 'undefined';
    const extension = new URL(api.runtime.getURL('')).host;
    let registry = null;

    const hex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

    function reloadTab(tabId) {
      return new Promise((resolve, reject) => {
        let loading = false;
        const timer = root.setTimeout(() => {
          api.tabs.onUpdated.removeListener(updated);
          reject(new Error("the page didn't load again"));
        }, RELOAD_MS);
        const updated = (id, info) => {
          if (id !== tabId) return;
          if (info.status === 'loading') loading = true;
          if (info.status === 'complete' && loading) {
            api.tabs.onUpdated.removeListener(updated);
            root.clearTimeout(timer);
            resolve();
          }
        };
        api.tabs.onUpdated.addListener(updated);
        api.tabs.reload(tabId);
      });
    }

    async function openRealm(runId) {
      const url = `${REALM}?run=${encodeURIComponent(runId)}`;
      if (mv3) {
        if (await api.offscreen.hasDocument()) await api.offscreen.closeDocument();
        await api.offscreen.createDocument({
          url,
          reasons: ['DOM_PARSER'],
          justification: 'Runs a bank adapter, which parses the bank\'s pages, in a realm of its own',
        });
        return { close: () => api.offscreen.closeDocument() };
      }
      const frame = root.document.createElement('iframe');
      frame.src = api.runtime.getURL(url);
      root.document.body.appendChild(frame);
      return { close: async () => frame.remove() };
    }

    return {
      api,
      mv3,
      firefox,
      runtime: root.IlContoAdapterRuntime,
      recipes: root.IlContoRecipeAdapter,
      guard: root.IlContoGuard,
      capture: root.IlContoCapture,
      guardEnv: { api, runtime: root.IlContoAdapterRuntime, firefox, extension },
      captureEnv: { api, mv3 },
      async bundled() {
        if (registry === null) {
          const response = await root.fetch(api.runtime.getURL('runner/adapters/bundled.json'));
          registry = (await response.json()).adapters;
        }
        return registry;
      },
      tab: (tabId) => api.tabs.get(tabId),
      permitted: (origins) => api.permissions.contains({ origins }),
      injectAgent: (tabId) => (mv3
        ? api.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['runner/agent.js'] })
        : api.tabs.executeScript(tabId, { file: '/runner/agent.js', frameId: 0 })),
      sendAgent: (tabId, message) => api.tabs.sendMessage(tabId, message, { frameId: 0 }),
      reloadTab,
      openRealm,
      nonce: () => root.crypto.randomUUID(),
      sha256: async (bytes) => hex(await root.crypto.subtle.digest('SHA-256', bytes)),
      setTimeout: (fn, ms) => root.setTimeout(fn, ms),
      clearTimeout: (timer) => root.clearTimeout(timer),
    };
  }

  /** Whether `sender` is one of this extension's own pages (not a content script). */
  function ownPage(api, sender) {
    return sender.id === api.runtime.id && !sender.tab && String(sender.url).startsWith(api.runtime.getURL(''));
  }

  /** The runner over `root`, with its listeners. */
  function install(root) {
    const env = environment(root);
    const { api } = env;
    const runner = root.IlContoRuns.createRunner(env);
    env.guard.clear(api).catch(() => {});

    api.runtime.onConnect.addListener((port) => {
      if (port.name !== 'ilconto-realm') return;
      const sender = port.sender || {};
      if (sender.id !== api.runtime.id || !String(sender.url).startsWith(api.runtime.getURL(REALM))) {
        port.disconnect();
        return;
      }
      runner.connect(port, sender.url);
    });

    api.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (!message || message.action !== 'adapter-run' || !ownPage(api, sender)) return undefined;
      runner.start({ tabId: message.tabId, adapter: message.adapter, since: message.since }).then(
        (report) => sendResponse({ report }),
        (error) => sendResponse({ error: { code: error.code || 'failed', message: error.message } }),
      );
      return true;
    });

    api.tabs.onRemoved.addListener((tabId) => runner.tabClosed(tabId));
    return { env, runner };
  }

  return { REALM, environment, ownPage, install };
});
