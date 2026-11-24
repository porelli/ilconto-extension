// Il Conto extension: Firefox's user-script API script (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Firefox runs it beside every user script the extension registers. For a
// community adapter's run (its script's metadata names the run), it opens
// the run's port to the background and gives the script two functions, to
// send and to receive JSON text: the only way out of the user script.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.install(root);
})(globalThis, () => {
  'use strict';

  function install(root) {
    const browser = root.browser;
    browser.userScripts.onBeforeScript.addListener((script) => {
      const run = script.metadata && script.metadata.ilcontoRun;
      if (typeof run !== 'string') return;
      const port = browser.runtime.connect({ name: `ilconto-user-world:${run}` });
      const queued = [];
      let deliver = null;
      port.onMessage.addListener((text) => {
        if (deliver) deliver(String(text));
        else queued.push(String(text));
      });
      script.defineGlobals({
        __ilcontoPost(text) {
          port.postMessage(String(text));
        },
        __ilcontoListen(fn) {
          deliver = (text) => fn(text);
          for (const text of queued.splice(0)) deliver(text);
        },
      });
    });
  }

  return { install };
});
