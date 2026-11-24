// Il Conto extension: one adapter run in the realm page (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The background opens this page for a run, sends `start` (the checked
// manifest, the adapter's file, the recipe for a recipe adapter, the run's
// options) and answers every operation the runtime's Host asks for. The page
// loads the adapter's wrapped file, locks the realm (SES, through the
// runtime's loadAdapter), calls the file's function with the adapter's scope
// (runner/scope.js) and runs it with Il Conto's runtime.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.connect(root);
})(globalThis, () => {
  'use strict';

  // The adapter files the extension ships: wrapped adapters, and the recipe runner.
  const FILE = /^runner\/adapters\/[a-z0-9][a-z0-9._-]*\.js$/;

  /** Loads `file` (a path in the extension) as a script of `doc`. */
  function load(doc, file) {
    return new Promise((resolve, reject) => {
      const script = doc.createElement('script');
      script.src = `../${file}`;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`${file} didn't load`));
      doc.head.appendChild(script);
    });
  }

  /** Runs one start message in `root` (the realm's global): answers the result. */
  async function start(root, message, host) {
    const { IlContoAdapterRuntime: runtime, IlContoScope: scopes, IlContoHost: hosts } = root;
    const { manifest, file, recipe, options = {}, clock } = message;
    if (!FILE.test(String(file))) return hosts.failedRun(`${String(file)} isn't an adapter file of the extension`);
    let checked;
    try {
      checked = runtime.readManifest(manifest);
    } catch (error) {
      return hosts.failedRun(error.message);
    }
    const wrapped = [];
    root.__ilcontoAdapterFile = (fn) => {
      wrapped.push(fn);
    };
    try {
      await load(root.document, file);
    } catch (error) {
      return hosts.failedRun(error.message);
    }
    const [fn] = wrapped;
    if (wrapped.length !== 1 || typeof fn !== 'function') return hosts.failedRun(`${file} isn't a wrapped adapter`);
    let run;
    try {
      run = runtime.loadAdapter((define) => {
        const realm = clock === undefined ? root : Object.create(root, { Date: { value: scopes.fixedDate(root.Date, clock.now) } });
        const scope = recipe === undefined
          ? scopes.adapterScope(realm, define, root.harden)
          : scopes.recipeScope(realm, define, recipe, root.harden);
        fn(scope);
      });
    } catch (error) {
      return hosts.failedRun(`adapter.js stopped as it loaded: ${error && error.message}`);
    }
    return runtime.runAdapter(checked, run, host, options.since === undefined ? {} : { since: options.since });
  }

  /** Connects the realm in `root` to the background and runs what it sends. */
  function connect(root) {
    const api = root.browser || root.chrome;
    const port = api.runtime.connect({ name: 'ilconto-realm' });
    // Messages travel as JSON text: no object of this (locked) realm crosses
    // into the background's, nor one of the background's into this.
    const { host, done, answer } = root.IlContoHost.createHost((m) => port.postMessage(JSON.stringify(m)));
    let started = false;
    port.onMessage.addListener((text) => {
      const message = JSON.parse(text);
      if (message.op !== 'start') {
        answer(message);
        return;
      }
      if (started) return;
      started = true;
      start(root, message, host).then(done);
    });
    return port;
  }

  return { FILE, load, start, connect };
});
