// Il Conto extension: the runtime's Host over messages to the background
// (ADR-1002), for the realm page (bundled adapters and recipes) and the
// user-script world (community adapters).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Everything that leaves the adapter (requests, page code, storage reads,
// captured headers, reads of the run's PDFs, what Il Conto already has,
// outputs, files, progress, logs,
// what the runtime refused and the adapter's requests for the run's network
// report, the run's end) is a message `{id, op, ...}` the background takes, checks
// again and answers `{id, ok, value}` (or `{id, ok: false, error}`): the
// same operations as Il Conto's bridge for its remote browser
// (adapters/bridge, ADR-0989). Bytes
// travel as base64, so the messages are plain JSON in both browsers.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.IlContoHost = api;
})(globalThis, () => {
  'use strict';

  // Taken now, before any adapter code runs in this realm.
  const { atob, btoa } = globalThis;
  const CHUNK = 0x8000;

  /** `bytes` as base64, in chunks (`String.fromCharCode` takes so many). */
  function toBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }

  function fromBase64(text) {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  }

  function request(asked) {
    return {
      method: asked.method,
      url: asked.url,
      headers: asked.headers,
      body: asked.body === undefined ? null : toBase64(asked.body),
      // `fetch()`'s credentials for the page's request (ADR-1002, amendment of 2026-11-27).
      credentials: asked.credentials || 'include',
    };
  }

  /** A failure the background answered: its code and what it says. */
  class RunnerRefused extends Error {
    constructor(code, message, host) {
      super(message);
      this.name = 'RunnerRefused';
      this.code = code;
      // Where a request the adapter asked to stay was redirected (`redirected_away`).
      if (typeof host === 'string') this.host = host;
    }
  }

  /**
   * The Host over `post` (sends one message to the background). Answers go
   * to `answer(message)`; `done(result)` tells the run's end.
   */
  function createHost(post) {
    const pending = new Map();
    let last = 0;

    const ask = (op, fields) => {
      last += 1;
      const id = last;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        post({ ...fields, id, op });
      });
    };
    const tell = (op, fields) => post({ ...fields, id: 0, op });

    const host = {
      network: {
        async fetch(asked) {
          // `stay`: a redirect off the adapter's hosts fails only this request (ctx.extension.stay).
          const answer = await ask('fetch', { request: asked.stay === true ? { ...request(asked), stay: true } : request(asked) });
          return { status: answer.status, url: answer.url, headers: answer.headers, body: fromBase64(answer.body) };
        },
        captured: (name, hosts, path) => ask('captured', path === undefined ? { name, hosts: [...hosts] } : { name, hosts: [...hosts], path }),
        async download(asked) {
          const answer = await ask('download', { request: request(asked) });
          const file = { name: answer.name, mediaType: answer.media_type, bytes: fromBase64(answer.bytes) };
          return typeof answer.status === 'number' ? { ...file, status: answer.status } : file;
        },
        // A request of the adapter's own the runtime refused: never sent, so
        // the run's domains learn of it from the runtime (counted blocked), a
        // write with its path and whether it had a query (ADR-1002 decision 27).
        refused: ({ method, host, path, query }) => tell('refused', { method, host, path, query }),
        // One of the adapter's own requests, answered or failed: kept by
        // method, host and path in the run's network report (ADR-1037).
        requested: ({ kind, method, host, path, status, size }) => tell('requested', { kind, method, host, path, status, size }),
      },
      page: {
        run: (source, args) => ask('page', { source, args }),
        // A page of the adapter's hosts, opened in the run's tab (Il Conto's ADR-1228).
        navigate: (url) => ask('navigate', { url }),
      },
      storage: {
        get: (key) => ask('storage', { key }),
      },
      // The page's own cookie of a declared name, as its script reads it (Il Conto's ADR-1246).
      cookies: {
        get: (name) => ask('cookie', { name }),
      },
      // A file the run saved (its id), read as text: `layout` 'lines' or 'cells'.
      pdf: {
        read: (file, layout) => ask('pdf', { file, layout }),
      },
      // What the person's Il Conto already has of the adapter's stores (Il
      // Conto's ADR-1283): the background asked it before the run; a refusal
      // is the runtime's "nothing known".
      known: {
        get: (kinds) => ask('known', { kinds: [...kinds] }),
      },
      // What the adapter keeps for its source (`ctx.extension.keep`, ADR-1002 decision 41): the background holds it with the run's report.
      keep: (value) => ask('keep', { value }),
      // What it keeps of its site's own answers (`ctx.extension.cache`): kept as the run ends, whatever becomes of its export.
      cache: (value) => ask('cache', { value }),
      sink: {
        async output(kind, items) {
          await ask('output', { kind, items });
        },
        async file(file) {
          const { bytes, ...rest } = file;
          await ask('file', { file: { ...rest, bytes: toBase64(bytes) } });
        },
        progress: (progress) => tell('progress', { progress }),
        log: (line) => tell('log', { line }),
      },
    };

    return {
      host,
      done: (result) => tell('done', { result }),
      answer(message) {
        const asked = pending.get(message.id);
        if (asked === undefined) return;
        pending.delete(message.id);
        if (message.ok) asked.resolve(message.value);
        else asked.reject(new RunnerRefused(message.error.code, message.error.message, message.error.host));
      },
    };
  }

  /** A run that ended before the adapter could start. */
  function failedRun(reason) {
    return { outcome: 'failed', reason, accounts: [], refusals: [], counts: {} };
  }

  return { toBase64, fromBase64, createHost, failedRun, RunnerRefused };
});
