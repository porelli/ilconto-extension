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
  /** A local adapter's user-script world: Il Conto's runtime, then the runner's. */
  const WORLD_FILES = ['vendor/ilconto/adapter-runtime.js', 'runner/scope.js', 'runner/host.js', 'runner/user-world.js'];
  /** The user-script worlds' policy: a local adapter's source is evaluated in a compartment. */
  const WORLD_CSP = "script-src 'self' 'unsafe-eval'";

  /** The runner's environment over `root`'s browser APIs. */
  function environment(root) {
    const api = root.browser || root.chrome;
    const mv3 = api.runtime.getManifest().manifest_version >= 3;
    // Chrome has a `browser` namespace too, without getBrowserInfo.
    const firefox = typeof root.browser !== 'undefined' && typeof root.browser.runtime.getBrowserInfo === 'function';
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

    const env = {};
    /** A local adapter's world: Chrome's userScripts world of its own, or Firefox's user script. */
    const userWorld = firefox
      ? {
        async before(run, tab) {
          const code = 'IlContoUserWorld.serve(globalThis, { post: __ilcontoPost, listen: __ilcontoListen });';
          const registered = await api.userScripts.register({
            js: [...WORLD_FILES.map((file) => ({ file })), { code }],
            matches: [`${new URL(tab.url).origin}/*`],
            runAt: 'document_idle',
            scriptMetadata: { ilcontoRun: run.id },
          });
          let gone = false;
          const close = async () => {
            if (gone) return;
            gone = true;
            await registered.unregister();
          };
          try {
            await reloadTab(run.tabId);
          } catch (error) {
            await close();
            throw error;
          }
          return { close, reloaded: true };
        },
        // Its script ran as the page loaded again; it isn't run again elsewhere.
        open: async (run, world) => {
          await world.close();
          return world;
        },
      }
      : {
        async before(run) {
          env.listenUserWorlds();
          const worldId = `ilconto-${run.id}`;
          await api.userScripts.configureWorld({ worldId, csp: WORLD_CSP, messaging: true });
          return { worldId, reloaded: false, close: () => api.userScripts.resetWorldConfiguration(worldId) };
        },
        async open(run, world) {
          const code = `IlContoUserWorld.connect(globalThis, ${JSON.stringify(run.id)});`;
          await api.userScripts.execute({
            target: { tabId: run.tabId, frameIds: [0] },
            world: 'USER_SCRIPT',
            worldId: world.worldId,
            injectImmediately: true,
            js: [...WORLD_FILES.map((file) => ({ file })), { code }],
          });
          return world;
        },
      };

    /** Chrome: a local adapter's page code, as a user script in the page's own world. */
    async function runInPage(tabId, source, args) {
      const [ran] = await api.userScripts.execute({
        target: { tabId, frameIds: [0] },
        world: 'MAIN',
        js: [{ code: `(${source})(...${JSON.stringify(args)})` }],
      });
      if (ran.error !== undefined) throw new Error(String(ran.error));
      return ran.result === undefined ? null : ran.result;
    }

    return Object.assign(env, {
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
      userWorld,
      runInPage: firefox ? undefined : runInPage,
      userScripts: () => root.IlContoCommunity.userScripts(api, firefox),
      now: () => new Date().toISOString(),
      nonce: () => root.crypto.randomUUID(),
      sha256: async (bytes) => hex(await root.crypto.subtle.digest('SHA-256', bytes)),
      setTimeout: (fn, ms) => root.setTimeout(fn, ms),
      clearTimeout: (timer) => root.clearTimeout(timer),
    });
  }

  /**
   * Whether `sender` is one of this extension's own pages (the panel, the
   * adapters page): a content script's URL is its web page's.
   */
  function ownPage(api, sender) {
    return sender.id === api.runtime.id && String(sender.url).startsWith(api.runtime.getURL(''));
  }

  /** The runner over `root`, with its listeners. */
  function install(root) {
    const env = environment(root);
    const { api } = env;
    env.community = root.IlContoCommunity.createCommunity(env);
    const runner = root.IlContoRuns.createRunner(env);
    env.guard.clear(api).catch(() => {});

    const from = (sender) => ({ url: sender.url, tabId: sender.tab && sender.tab.id, frameId: sender.frameId });
    // The realm page, and Firefox's user-script API script for a local adapter.
    api.runtime.onConnect.addListener((port) => {
      const sender = port.sender || {};
      if (port.name === 'ilconto-realm') {
        if (sender.id === api.runtime.id && String(sender.url).startsWith(api.runtime.getURL(REALM))) runner.connect(port, from(sender));
        else port.disconnect();
      } else if (port.name.startsWith('ilconto-user-world:') && env.firefox) {
        if (sender.id === api.runtime.id && sender.tab) runner.connect(port, from(sender));
        else port.disconnect();
      }
    });
    // Chrome's user-script worlds (configureWorld's messaging): its event
    // exists once the person allowed user scripts, which may be after the
    // background started, so it is listened to again before each such run.
    let listening = false;
    env.listenUserWorlds = () => {
      if (listening || !api.runtime.onUserScriptConnect) return;
      listening = true;
      api.runtime.onUserScriptConnect.addListener((port) => {
        const sender = port.sender || {};
        if (port.name.startsWith('ilconto-user-world:') && sender.tab) runner.connect(port, from(sender));
        else port.disconnect();
      });
    };
    env.listenUserWorlds();

    const answer = (promise, sendResponse) => {
      promise.then(
        (value) => sendResponse({ ok: true, value: value === undefined ? null : value }),
        (error) => sendResponse({ ok: false, error: { code: error.code || 'failed', message: error.message } }),
      );
      return true;
    };
    const ACTIONS = {
      'adapter-run': (m) => runner.start({ tabId: m.tabId, adapter: m.adapter, since: m.since }),
      async 'adapters-list'() {
        const bundled = await env.bundled();
        const local = await env.community.all();
        const { summary } = root.IlContoCommunity;
        return {
          userScripts: await env.userScripts(),
          adapters: [
            ...Object.entries(bundled).map(([id, a]) => summary(id, a.manifest, 'bundled')),
            ...Object.entries(local).map(([id, a]) => summary(id, a.manifest, 'local')),
          ],
        };
      },
      'adapter-install': async (m) => env.community.install(m.manifest, m.source, await env.bundled()),
      'adapter-remove': (m) => env.community.remove(m.id),
      'user-scripts-state': () => env.userScripts(),
    };
    api.runtime.onMessage.addListener((message, sender, sendResponse) => {
      const action = message && typeof message.action === 'string' && Object.prototype.hasOwnProperty.call(ACTIONS, message.action)
        ? ACTIONS[message.action] : undefined;
      if (action === undefined || !ownPage(api, sender)) return undefined;
      return answer(Promise.resolve().then(() => action(message)), sendResponse);
    });

    api.tabs.onRemoved.addListener((tabId) => runner.tabClosed(tabId));
    return { env, runner };
  }

  return { REALM, WORLD_FILES, WORLD_CSP, environment, ownPage, install };
});
