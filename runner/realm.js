// Il Conto extension: one adapter run in the realm page (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The background opens this page for a run, sends `start` (the checked
// manifest, the adapter's file, the recipe for a recipe adapter, the run's
// options) and answers every operation the runtime's Host asks for. The page
// loads the adapter's wrapped file, locks the realm (SES, through the
// runtime's loadAdapter), calls the file's function with the adapter's scope
// (runner/scope.js) and runs it with Il Conto's runtime.
//
// The extension adds `ctx.extension` to a bundled adapter's or a recipe's
// ctx (ADR-1002 decision 41), what Il Conto's runtime doesn't give yet:
// `wait(ms)`, a pause of at most a minute (an adapter's scope has no
// timers), for a site that wants its calls spaced; `kept`, what the
// adapter kept for its source after its last export to Il Conto (frozen
// JSON, or undefined); `keep(value)`, what to keep (JSON, at most
// KEPT_CHARS), kept by the export once Il Conto took a complete run;
// `cached` and `cache(value)`, the same for what the adapter keeps of its
// site's own answers (JSON, at most KEPT_CHARS too), kept as the run ends
// whatever becomes of its export (2026-12-27); `takes`, for a run whose data
// goes to Il Conto, the capabilities its Il Conto lists that an adapter
// reads more for (`receipts.store_document`, frozen; undefined otherwise);
// `stay(url)`, for the adapter's next GET of `url`: redirected to a host its
// manifest doesn't declare, the hop is blocked as any is, but the request
// fails alone (coded `redirected_away`, with `host`), not the run (2026-12-28);
// `startedOn`, the page the run started on, `{host, path}` (no query or
// fragment; frozen; undefined when the runner didn't say), for a site whose
// calls answer differently by the app the tab is in (TD EasyWeb, 2026-12-31).
// A local adapter's code, in the tab, has none of it.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else api.connect(root);
})(globalThis, () => {
  'use strict';

  // The adapter files the extension ships: wrapped adapters, and the recipe runner.
  const FILE = /^runner\/adapters\/[a-z0-9][a-z0-9._-]*\.js$/;
  /** The longest pause `ctx.extension.wait` gives. */
  const MAX_WAIT_MS = 60_000;

  /**
   * `ctx.extension` for one run: its pause on `root`'s timer (taken now,
   * before any adapter code runs), `kept`, `cached` and `takes` (the run's
   * options') frozen, and `keep` and `cache` through `host`, of JSON that
   * holds no token the adapter read (`holds`); `startedOn` its host and path only.
   */
  function extensionOf(root, host, kept, holds, cached, takes, staying = new Set(), startedOn = undefined) {
    const timer = root.setTimeout.bind(root);
    const freeze = (value) => {
      if (value !== null && typeof value === 'object') {
        for (const v of Object.values(value)) freeze(v);
        Object.freeze(value);
      }
      return value;
    };
    return Object.freeze({
      wait: (ms) => new Promise((resolve) => {
        timer(() => resolve(), Math.min(MAX_WAIT_MS, Math.max(0, Number(ms) || 0)));
      }),
      kept: frozen(kept),
      keep: (value) => send('keep', value),
      cached: frozen(cached),
      cache: (value) => send('cache', value),
      takes: frozen(takes),
      startedOn: startedOn === undefined ? undefined : frozen({ host: String(startedOn.host), path: String(startedOn.path) }),
      stay: (url) => {
        staying.add(new URL(String(url)).href);
      },
    });

    /** `value` as JSON, frozen; undefined when none. */
    function frozen(value) {
      return value === undefined ? undefined : freeze(JSON.parse(JSON.stringify(value)));
    }

    /** `value`, JSON holding no token the adapter read, to `host[op]`. */
    async function send(op, value) {
      let text;
      try {
        text = JSON.stringify(value);
      } catch {
        text = undefined;
      }
      if (text === undefined) throw new TypeError(`ctx.extension.${op} keeps JSON`);
      if (holds(text)) throw new TypeError(`ctx.extension.${op} would keep a token the adapter read`);
      await host[op](JSON.parse(text));
    }
  }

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
      // Refused for a local adapter, whose code runs in the tab (ADR-1228): said so, not a missing function.
      'page.navigate': (url) => ctx.page.navigate(url),
      'storage.get': (key) => ctx.storage.get(key),
      'cookies.get': (name) => ctx.cookies.get(name),
      'headers.captured': (name, host, path) => ctx.headers.captured(name, given(host), path),
      download: (url, init) => ctx.download(url, given(init)),
      saveFile: (init) => ctx.saveFile(init),
      // ctx.pdf is there only for an adapter declaring the pdf capability.
      'pdf.read': (file, options) => {
        if (ctx.pdf === undefined) throw Object.assign(new Error('ctx.pdf.read needs the pdf capability'), { code: 'capability_missing' });
        return ctx.pdf.read(file, given(options));
      },
      // What Il Conto already has (ADR-1283), as entries: a Map isn't JSON.
      'known.receipts': async (store) => [...(await ctx.known.receipts(given(store))).entries()],
      'known.items': async (store) => [...(await ctx.known.items(given(store))).entries()],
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

  /**
   * Names the output field a `secret_in_output` refusal is about (its path,
   * "receipts[4].lines[0].product.image_url", never its value), where the
   * runtime names only the item: `host` watched as the runtime reads the
   * page (its page code's answers, storage, cookies, captured headers, and
   * the answers of `manifest`'s refresh writes, as the runtime reads them)
   * into a `Secrets` of its own, the adapter's `ctx.output` watched for the
   * refusal, and the run's result amended (`amend`). Without `manifest`, a
   * refresh's token is the runtime's alone, and its words stay as they were.
   */
  function fieldNames(runtime, host, manifest, staying = new Set()) {
    const secrets = new runtime.Secrets();
    const named = new Map();
    const rules = manifest === undefined ? [] : runtime.writeRules(manifest);
    /** Whether `request` is one of the manifest's refresh writes, whose answer the runtime keeps as credentials. */
    const refresh = (request) => {
      if (String(request.method).toUpperCase() === 'GET') return false;
      try {
        const write = runtime.findWrite(rules, new URL(request.url));
        return write !== undefined && write.refresh;
      } catch {
        return false;
      }
    };
    const watched = {
      ...host,
      page: {
        ...host.page,
        async run(source, args) {
          const value = await host.page.run(source, args);
          secrets.addRead(value);
          return value;
        },
      },
      storage: {
        ...host.storage,
        async get(key) {
          const value = await host.storage.get(key);
          if (value !== null) secrets.addRead(value, runtime.credentialKey(key));
          return value;
        },
      },
      // A cookie's value is a credential, as a captured header is (ADR-1246).
      ...(host.cookies === undefined ? {} : {
        cookies: {
          async get(name) {
            const value = await host.cookies.get(name);
            if (value !== null) secrets.addCredential(value);
            return value;
          },
        },
      }),
      network: {
        ...host.network,
        async fetch(request) {
          // A GET `ctx.extension.stay` named: once.
          const stay = String(request.method).toUpperCase() === 'GET' && staying.delete(request.url);
          const response = await host.network.fetch(stay ? { ...request, stay: true } : request);
          if (refresh(request) && response.status >= 200 && response.status < 300) secrets.addRead(new TextDecoder().decode(response.body), true);
          return response;
        },
        async captured(...args) {
          const value = await host.network.captured(...args);
          if (value !== null) secrets.addCredential(value);
          return value;
        },
      },
    };
    /** The first field of `value` (at `at`) holding a token: its path, a key's said as one; null if none. */
    function pathIn(value, at) {
      if (typeof value === 'string') return secrets.holds(value) ? at : null;
      if (value === null || typeof value !== 'object') return null;
      for (const [key, item] of Object.entries(value)) {
        const here = Array.isArray(value) ? `${at}[${key}]` : `${at}.${key}`;
        if (!Array.isArray(value) && secrets.holds(key)) return `${at} (one of its keys)`;
        const found = pathIn(item, here);
        if (found !== null) return found;
      }
      return null;
    }
    /** Where in `items` of `kind` the runtime found a token, or null. */
    function pathOf(kind, items) {
      let list;
      try {
        list = JSON.parse(JSON.stringify(Array.isArray(items) ? items : [items]));
      } catch {
        return null;
      }
      for (const [i, item] of list.entries()) {
        const found = pathIn(item, `${kind}[${i}]`);
        if (found !== null) return secrets.holds(found) ? null : found;
      }
      return null;
    }
    const output = (ctx) => Object.fromEntries(Object.entries(ctx.output).map(([kind, emit]) => [kind, async (items) => {
      try {
        return await emit(items);
      } catch (error) {
        const path = error && error.code === 'secret_in_output' ? pathOf(kind, items) : null;
        if (path !== null) named.set(error.message, `${path} holds a token the adapter read`);
        throw error;
      }
    }]));
    return {
      host: watched,
      wrap: (run) => (ctx) => run({ ...ctx, output: output(ctx) }),
      // Whether `text` holds a token the adapter read (what it keeps never does).
      holds: (text) => secrets.holds(text),
      amend(result) {
        if (result && Array.isArray(result.refusals)) {
          for (const r of result.refusals) if (named.has(r.message)) r.message = named.get(r.message);
        }
        return result;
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
    const staying = new Set();
    const names = fieldNames(runtime, host, checked, staying);
    if (message.relay === true) return names.amend(await runtime.runAdapter(checked, names.wrap(relayed.run), names.host, runOptions));
    if (!FILE.test(String(file))) return hosts.failedRun(`${String(file)} isn't an adapter file of the extension`);
    // Made before the adapter's file loads: its timer is the realm's own.
    const extension = extensionOf(root, host, options.kept, names.holds, options.cached, options.takes, staying, options.startedOn);
    const withExtension = (fn) => (ctx) => fn({ ...ctx, extension });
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
    return names.amend(await runtime.runAdapter(checked, names.wrap(withExtension(run)), names.host, runOptions));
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

  return { FILE, MAX_WAIT_MS, load, relay, extensionOf, fieldNames, start, connect };
});
