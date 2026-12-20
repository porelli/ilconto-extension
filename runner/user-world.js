// Il Conto extension: a local (community) adapter's code, in a user-script
// world (ADR-1002, design Decision 1).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A local adapter is code the person added, not code the extension ships, so
// its code runs only as a user script: in a world of its own in the bank's
// tab (Chrome's userScripts world for the run, once the person allowed user
// scripts; Firefox's user script). Its ctx stays with Il Conto's runtime in
// the run's realm page (runner/realm.js), where every check is made: here
// the code gets a ctx whose every call goes, as JSON text, to the background
// and on to the realm, and comes back with the realm's answer or refusal.
//
// The world is locked (SES's lockdown) and the code evaluated in an SES
// compartment whose globals are JavaScript's and what an adapter gets
// (DOMParser, URL, URLSearchParams, the text codecs, Date and Math): never
// the page's document, window, storage or network, as in Il Conto's remote
// browser (ADR-0989). Il Conto's runtime is loaded here for SES only.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoUserWorld = api;
})(globalThis, () => {
  'use strict';

  const OUTPUTS = ['accounts', 'transactions', 'investments', 'receipts', 'balances', 'statements', 'grants', 'claims'];
  const GIVEN = ['DOMParser', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'Date', 'Math'];

  /** A copy as JSON, read once: what is sent is what was checked. */
  const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

  /** The ctx the adapter's code gets: each call is `call(method, args)` on the realm's ctx. */
  function proxyContext(root, start, call, tell) {
    const { atob, TextDecoder: Decoder } = root;
    const decoder = new Decoder();
    const response = (r) => {
      const body = Uint8Array.from(atob(r.body), (c) => c.charCodeAt(0));
      return {
        status: r.status,
        ok: r.ok,
        url: r.url,
        headers: r.headers,
        bytes: () => body,
        text: () => decoder.decode(body),
        json: () => JSON.parse(decoder.decode(body)),
      };
    };
    const output = {};
    for (const kind of OUTPUTS) output[kind] = async (items) => { await call('output', [kind, copy(items)]); };
    return {
      manifest: copy(start.manifest),
      since: start.since,
      fetch: async (url, init) => response(await call('fetch', [String(url), copy(init)])),
      page: { run: (fn, ...args) => call('page', [String(fn), ...copy(args)]), navigate: (url) => call('page.navigate', [String(url)]) },
      storage: { get: (key) => call('storage.get', [String(key)]) },
      cookies: { get: (name) => call('cookies.get', [String(name)]) },
      headers: {
        captured: (name, host, path) => call('headers.captured', path !== undefined
          ? [String(name), host === undefined ? null : String(host), String(path)]
          : host === undefined ? [String(name)] : [String(name), String(host)]),
      },
      download: (url, init) => call('download', [String(url), copy(init)]),
      // Bytes travel as a list of byte values (JSON has no typed arrays).
      saveFile: (init) => call('saveFile', [copy({ ...init, bytes: init && init.bytes instanceof Uint8Array ? Array.from(init.bytes) : init && init.bytes })]),
      // Only for an adapter declaring the pdf capability, as Il Conto's ctx.
      ...((start.manifest.capabilities || {}).pdf ? { pdf: { read: (file, options) => call('pdf.read', [copy(file), copy(options)]) } } : {}),
      // What Il Conto already has of its stores (Il Conto's ADR-1283): a Map by id, as Il Conto's ctx answers.
      known: {
        receipts: async (store) => new Map(await call('known.receipts', store === undefined ? [] : [String(store)])),
        items: async (store) => new Map(await call('known.items', store === undefined ? [] : [String(store)])),
      },
      output,
      progress: (progress) => tell('progress', [copy(progress)]),
      log: (message) => tell('log', [String(message)]),
      status: (outcome, detail) => tell('status', detail === undefined ? [String(outcome)] : [String(outcome), copy(detail)]),
      accountFailed: (accountId, reason) => tell('accountFailed', [String(accountId), String(reason)]),
    };
  }

  /** The compartment's globals beside defineAdapter: hardened where the world lets them be. */
  function endowments(root, defineAdapter) {
    const given = { defineAdapter };
    for (const name of GIVEN) {
      if (root[name] === undefined) continue;
      try {
        given[name] = root.harden(root[name]);
      } catch {
        // Firefox gives a user script the page's own constructors (Xrays),
        // which can't be frozen from here; the compartment still holds them.
        given[name] = root[name];
      }
    }
    return given;
  }

  /** The error a refused call throws into the adapter: its name, code and message. */
  function refusal(error) {
    const thrown = new Error(String(error.message));
    Object.defineProperty(thrown, 'name', { value: String(error.name || 'Error') });
    if (error.code !== undefined) Object.defineProperty(thrown, 'code', { value: String(error.code), enumerable: true });
    return thrown;
  }

  /**
   * Serves one run over `channel` ({post(text), listen(fn)}): waits for
   * `start`, locks the world, evaluates the code, runs it on the proxy ctx
   * and tells the end (with what the code threw, if it threw).
   */
  function serve(root, channel) {
    const send = (message) => channel.post(JSON.stringify(message));
    const pending = new Map();
    let last = 0;
    const call = (method, args) => {
      last += 1;
      const id = last;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ op: 'call', id, method, args });
      });
    };
    const tell = (method, args) => send({ op: 'call', id: 0, method, args });
    let started = false;

    async function run(start) {
      const defined = [];
      try {
        root.lockdown({ consoleTaming: 'unsafe' });
        const compartment = new root.Compartment(endowments(root, (fn) => defined.push(fn)));
        compartment.evaluate(String(start.source));
        if (defined.length !== 1 || typeof defined[0] !== 'function') throw new Error('adapter.js must call defineAdapter once, with a function');
        await defined[0](root.harden(proxyContext(root, start, call, tell)));
        send({ op: 'end' });
      } catch (error) {
        let said;
        try {
          said = String(error && error.message);
        } catch {
          said = "(its message couldn't be read)";
        }
        send({ op: 'end', error: said });
      }
    }

    channel.listen((text) => {
      const message = JSON.parse(text);
      if (message.op === 'start' && !started) {
        started = true;
        run(message);
        return;
      }
      if (message.op !== 'called') return;
      const asked = pending.get(message.id);
      if (asked === undefined) return;
      pending.delete(message.id);
      if (message.ok) asked.resolve(message.value);
      else asked.reject(refusal(message.error));
    });
  }

  /** Chrome: the world's own messaging (userScripts.configureWorld's `messaging`). */
  function connect(root, runId) {
    const port = root.chrome.runtime.connect({ name: `ilconto-user-world:${runId}` });
    serve(root, { post: (text) => port.postMessage(text), listen: (fn) => port.onMessage.addListener(fn) });
    return port;
  }

  return { OUTPUTS, GIVEN, copy, proxyContext, endowments, refusal, serve, connect };
});
