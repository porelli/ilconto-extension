// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only (never in a release build): the background's side of the test
// driver. It answers https://driver.example/'s content script only, and
// gives the tests the runner (with a fixed clock for the conformance cases;
// a run can be started and awaited apart), the session rules, the tabs, the
// browser's privacy settings and the pause (as the popup asks for it); the
// faults in its reads of its own files (faults.js), in Firefox, its
// background started again, and the connection to Il Conto's access token
// aged to its end (so the next call refreshes it) and this installation's
// kept id; and the guard itself on a tab for a manifest the test gives
// (runner/guard.js as a run installs it, ADR-1002 decision 31: a third party
// that may read, which Il Conto's pinned schema has no field for yet).
(function () {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  const started = new Map();
  const guards = [];
  let last = 0;
  const own = () => globalThis.IlContoRunner;
  /** One of the background's actions, as the extension's own pages send it. */
  const action = (message) => new Promise((resolve, reject) => {
    const sender = { id: api.runtime.id, url: api.runtime.getURL('runner/popup.html') };
    const listeners = own().actions;
    listeners(message, sender, (answer) => (answer.ok ? resolve(answer.value) : reject(new Error(answer.error.message))));
  });
  const runOf = (message) => ({ tabId: message.tabId, url: message.url, adapter: message.adapter, since: message.since, clock: message.clock, trigger: message.trigger, known: message.known });
  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message.ilcontoTest !== 'string') return undefined;
    if (!sender.tab || !String(sender.url).startsWith('https://driver.example/')) return undefined;
    (async () => {
      switch (message.ilcontoTest) {
        case 'tab': {
          const tabs = await api.tabs.query({});
          const found = tabs.find((t) => t.url && t.url.startsWith(message.prefix));
          return found ? found.id : null;
        }
        case 'run':
          return own().runner.start(runOf(message));
        case 'run-start': {
          last += 1;
          started.set(last, own().runner.start(runOf(message)).then((report) => ({ report }), (error) => ({ error: String(error && error.message) })));
          return last;
        }
        case 'run-wait':
          return started.get(message.id);
        case 'running':
          return own().runner.current === null ? null : own().runner.current.tabId === undefined ? 'starting' : own().runner.current.tabId;
        // The banners' words the background put in tabs from now on (their strip is in a closed shadow root).
        case 'banners': {
          const env = own().env;
          if (env.testBanners === undefined) {
            const shown = [];
            const banner = env.banner;
            env.banner = (tabId, words) => {
              shown.push({ tabId, words });
              return banner(tabId, words);
            };
            env.testBanners = shown;
          }
          return env.testBanners.slice(message.from || 0);
        }
        // A press of the sign-in banner's button `what` in tab `tabId`, as its message reaches the background
        // (runner/sign-in-banner.js; its strip is in a closed shadow root a test can't click into).
        case 'banner-press':
          return own().env.exporter.fromBanner(message.tabId, message.what).then(() => true);
        case 'tabs':
          return (await api.tabs.query({})).map((t) => ({ id: t.id, url: t.url, openerTabId: t.openerTabId, active: t.active, windowId: t.windowId }));
        case 'close-tab':
          await api.tabs.remove(message.tabId);
          return null;
        case 'privacy': {
          const out = {};
          for (const name of ['webRTCIPHandlingPolicy', 'peerConnectionEnabled', 'networkPredictionEnabled']) {
            if (api.privacy.network[name]) out[name] = (await api.privacy.network[name].get({})).value;
          }
          return out;
        }
        case 'resume-all': {
          const { everywhere, sites } = own().env.pause.view();
          for (const site of sites) await action({ action: 'resume', id: site.id });
          if (everywhere) await action({ action: 'resume', id: 'everywhere' });
          return true;
        }
        case 'ready':
          await own().env.ready;
          return true;
        case 'badge':
          return (api.action || api.browserAction).getBadgeText({ tabId: message.tabId });
        case 'action':
          return action(message.message);
        case 'rules':
          return api.declarativeNetRequest.getSessionRules();
        case 'open-page':
          if (message.window) return (await api.windows.create({ url: api.runtime.getURL(message.path) })).tabs[0].id;
          return (await api.tabs.create({ url: api.runtime.getURL(message.path) })).id;
        case 'install':
          return globalThis.IlContoRunner.env.community.install(message.manifest, message.source, await globalThis.IlContoRunner.env.bundled(), message.approved === undefined ? [...message.manifest.hosts, ...globalThis.IlContoCommunity.knownGrants(message.manifest)] : message.approved,
            message.json === undefined ? JSON.stringify(message.manifest) : message.json);
        case 'catalogue-kept': {
          const kept = await globalThis.IlContoRunner.env.community.get(message.id);
          return kept === undefined ? null : { version: kept.catalogue.version, hosts: kept.approved.hosts };
        }
        // A synthetic PDF read as a run's is (runner/pdf.js with the background's pdf.js): its pages or the reader's refusal.
        case 'pdf-read': {
          const bytes = Uint8Array.from(atob(message.base64), (c) => c.charCodeAt(0));
          try {
            return { read: await own().env.readPdf(bytes, message.layout) };
          } catch (error) {
            return { refused: { name: error.name, code: error.code, message: error.message } };
          }
        }
        case 'user-scripts':
          return globalThis.IlContoRunner.env.userScripts();
        // The next fetches of the extension's own files that abort (driver/faults.js), by file.
        case 'faults':
          await api.storage.local.set({ ilcontoTestFaults: message.faults });
          return true;
        // Firefox: the background starts again (the extension is loaded again; its storage stays).
        case 'reload-extension':
          setTimeout(() => api.runtime.reload(), 100);
          return true;
        // The kept access token at its end: the next call to Il Conto refreshes it first.
        case 'ilconto-age': {
          const key = 'ilconto.server';
          const kept = (await api.storage.local.get(key))[key];
          await api.storage.local.set({ [key]: { ...kept, expires_at: 0 } });
          return true;
        }
        // The guard for `manifest` on tab `tabId`, as a run puts it on (its rule ids past any run's).
        case 'guard-on': {
          const guard = globalThis.IlContoGuard;
          const g = await guard.install({ ...own().env.guardEnv, first: guard.FIRST_ID + 999 * guard.RUN_IDS }, message.manifest, []);
          guards.push(g);
          await g.addTab(message.tabId);
          return g.thirdParties;
        }
        case 'guard-off':
          for (const g of guards.splice(0)) await g.remove();
          return true;
        // What a build's draft gives on its own synthetic site (the stand-in model's expected.json is made from it).
        case 'draft-expected': {
          const { actions } = own().env.builds;
          const checked = await actions['build-draft']({ answer: message.answer, context: message.context });
          if (checked.problems.length > 0) throw new Error(JSON.stringify(checked.problems));
          const { draft } = checked;
          const site = globalThis.IlContoDraft.syntheticSite(draft.files, draft.harness);
          const where = draft.target === 'code' ? { tabId: message.tabId } : { url: draft.harness.page.url };
          const adapter = { kind: 'draft', manifest: draft.manifest, ...(draft.target === 'code' ? { source: draft.source } : { entry: draft.entry }) };
          const report = await own().runner.start({ ...where, adapter, since: draft.harness.since, synthetic: site });
          return globalThis.IlContoDraft.expectedOf(report);
        }
        // A kept repair as if its original were an older version (its official fix "arrived").
        case 'repair-version': {
          const key = 'ilconto.adapters';
          const kept = (await api.storage.local.get(key))[key];
          kept[message.id].repairs.version = message.version;
          await api.storage.local.set({ [key]: kept });
          return true;
        }
        // Each site's builds of the day forgotten (runner/ai.js), so a suite builds more than three times on one site.
        case 'ai-builds-reset':
          await api.storage.local.remove('ilconto.ai.builds');
          return true;
        case 'installation':
          return (await api.storage.local.get('ilconto.installation'))['ilconto.installation'] || null;
        default:
          throw new Error(`no test command ${message.ilcontoTest}`);
      }
    })().then((value) => sendResponse({ ok: true, value }), (error) => sendResponse({ ok: false, error: String(error && error.message) }));
    return true;
  });
})();
