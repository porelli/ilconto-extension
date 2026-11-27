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

  /**
   * A local adapter's run (runner/user-world.js): its code runs in the tab's
   * user-script world, its ctx here, the runtime's. `post` tells the
   * background; `call` and `end` take the world's messages.
   */
  function relay(post, toBase64) {
    let ctx = null;
    let settle = null;
    const ended = new Promise((resolve, reject) => {
      settle = { resolve, reject };
    });
    // JSON has no undefined: an option the code left out comes as null.
    const given = (value) => (value === null ? undefined : value);
    const calls = {
      async fetch(url, init) {
        const r = await ctx.fetch(url, given(init));
        return { status: r.status, ok: r.ok, url: r.url, headers: r.headers, body: toBase64(r.bytes()) };
      },
      page: (source, ...args) => ctx.page.run(source, ...args),
      'storage.get': (key) => ctx.storage.get(key),
      'headers.captured': (name, host, path) => ctx.headers.captured(name, given(host), path),
      download: (url, init) => ctx.download(url, given(init)),
      saveFile: (init) => ctx.saveFile(init),
      // ctx.pdf is there only for an adapter declaring the pdf capability.
      'pdf.read': (file, options) => {
        if (ctx.pdf === undefined) throw Object.assign(new Error('ctx.pdf.read needs the pdf capability'), { code: 'capability_missing' });
        return ctx.pdf.read(file, given(options));
      },
      async output(kind, items) {
        if (!Object.prototype.hasOwnProperty.call(ctx.output, kind)) throw new Error(`${kind} isn't an output`);
        await ctx.output[kind](items);
        return null;
      },
      progress: (progress) => ctx.progress(progress),
      log: (line) => ctx.log(line),
      status: (...args) => ctx.status(...args),
      accountFailed: (...args) => ctx.accountFailed(...args),
    };
    return {
      async run(given) {
        ctx = given;
        post({ id: 0, op: 'ready' });
        await ended;
      },
      async call(message) {
        let reply;
        try {
          if (!Object.prototype.hasOwnProperty.call(calls, message.method)) throw new Error(`${message.method} isn't on ctx`);
          const value = await calls[message.method](...message.args);
          reply = { op: 'called', id: message.id, ok: true, value: value === undefined ? null : value };
        } catch (error) {
          reply = { op: 'called', id: message.id, ok: false, error: { name: error.name, code: error.code, message: error.message } };
        }
        if (message.id !== 0) post(reply);
      },
      end(message) {
        if (message.error === undefined) settle.resolve();
        else settle.reject(new Error(String(message.error)));
      },
    };
  }

  /** Runs one start message in `root` (the realm's global): answers the result. */
  async function start(root, message, host, relayed) {
    const { IlContoAdapterRuntime: runtime, IlContoScope: scopes, IlContoHost: hosts } = root;
    const { manifest, file, recipe, options = {}, clock } = message;
    let checked;
    try {
      checked = runtime.readManifest(manifest);
    } catch (error) {
      return hosts.failedRun(error.message);
    }
    const runOptions = options.since === undefined ? {} : { since: options.since };
    if (message.relay === true) return runtime.runAdapter(checked, relayed.run, host, runOptions);
    if (!FILE.test(String(file))) return hosts.failedRun(`${String(file)} isn't an adapter file of the extension`);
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
    return runtime.runAdapter(checked, run, host, runOptions);
  }

  /** Connects the realm in `root` to the background and runs what it sends. */
  function connect(root) {
    const api = root.browser || root.chrome;
    const port = api.runtime.connect({ name: 'ilconto-realm' });
    // Messages travel as JSON text: no object of this (locked) realm crosses
    // into the background's, nor one of the background's into this.
    const post = (m) => port.postMessage(JSON.stringify(m));
    const { host, done, answer } = root.IlContoHost.createHost(post);
    const relayed = relay(post, root.IlContoHost.toBase64);
    let started = false;
    port.onMessage.addListener((text) => {
      const message = JSON.parse(text);
      if (message.op === 'call') relayed.call(message);
      else if (message.op === 'end') relayed.end(message);
      else if (message.op !== 'start') answer(message);
      else if (!started) {
        started = true;
        start(root, message, host, relayed).then(done);
      }
    });
    return port;
  }

  return { FILE, load, relay, start, connect };
});
