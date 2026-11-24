// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests only (never in a release build): the background's side of the test
// driver. It answers https://driver.example/'s content script only, and
// gives the tests the runner (with a fixed clock for the conformance cases),
// the session rules and the tabs.
(function () {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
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
          return globalThis.IlContoRunner.runner.start({ tabId: message.tabId, adapter: message.adapter, since: message.since, clock: message.clock });
        case 'rules':
          return api.declarativeNetRequest.getSessionRules();
        case 'open-page':
          return (await api.tabs.create({ url: api.runtime.getURL(message.path) })).id;
        case 'install':
          return globalThis.IlContoRunner.env.community.install(message.manifest, message.source, await globalThis.IlContoRunner.env.bundled());
        case 'user-scripts':
          return globalThis.IlContoRunner.env.userScripts();
        default:
          throw new Error(`no test command ${message.ilcontoTest}`);
      }
    })().then((value) => sendResponse({ ok: true, value }), (error) => sendResponse({ ok: false, error: String(error && error.message) }));
    return true;
  });
})();
