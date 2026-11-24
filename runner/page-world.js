// Il Conto extension: page-script code in the page's own world (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Injected by the run's agent as an extension file, which the page's
// security policy lets run. A bundled adapter's page functions come first
// (runner/adapters/<id>.page.js, made from its adapter.js at build time), so
// a page whose policy forbids `eval` still runs them: `ctx.page.run(fn)`
// sends fn's source, and the bridge calls the function of that source. Code
// it doesn't have is compiled here, where the page's policy allows it.
//
// It answers only this window, from this origin, with the run's nonce, and
// replies only to this origin.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.install(root, root.document.currentScript);
})(globalThis, () => {
  'use strict';

  function install(root, script) {
    const nonce = script && script.dataset.nonce;
    const origin = root.location.origin;
    const toText = Function.prototype.toString;
    const registry = new Map();
    for (const fn of root.__ilcontoPageFunctions || []) registry.set(`(${toText.call(fn)})`, fn);
    delete root.__ilcontoPageFunctions;

    const compile = (source) => {
      const known = registry.get(source);
      if (known !== undefined) return known;
      try {
        return root.Function(`"use strict"; return ${source};`)();
      } catch (error) {
        throw new Error(`the page's security policy doesn't let this code run: ${error.message}`);
      }
    };

    const listener = async (event) => {
      const m = event.data;
      if (event.source !== root || event.origin !== origin || !m || m.nonce !== nonce) return;
      if (m.type === 'ilconto-page-end') {
        root.removeEventListener('message', listener);
        return;
      }
      if (m.type !== 'ilconto-page-run') return;
      let reply;
      try {
        const value = await compile(m.source)(...m.args);
        reply = { ok: true, value: JSON.parse(JSON.stringify(value === undefined ? null : value)) };
      } catch (error) {
        reply = { ok: false, error: String(error && error.message) };
      }
      root.postMessage({ type: 'ilconto-page-done', nonce, id: m.id, ...reply }, origin);
    };
    root.addEventListener('message', listener);
    root.postMessage({ type: 'ilconto-page-ready', nonce }, origin);
    return { compile, listener };
  }

  return { install };
});
