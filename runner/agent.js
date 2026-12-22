// Il Conto extension: the run's agent in the bank's tab (ADR-1002).
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Injected into the tab's top frame (the content scripts' isolated world)
// when a run starts. It does, for the background only, what needs the page:
// requests with the page's own session (Firefox: `content.fetch`, as the page
// sends them), downloads, reads of the page's storage, and page code through
// the main-world bridge (runner/page-world.js). The background has checked
// each request before it comes here; the network guard underneath checks
// them again. It holds nothing the adapter reads.
//
// For the run's notice and its domains it tells the background the hosts the
// page's document sent requests to (the page's resource timing: a request
// the guard blocked is listed too), with when each was first and last tried
// and how many times, and how many of them were files (a script, a style
// sheet, an image or what a style sheet loads, by the entry's initiator),
// scripts, reads (fetch, XHR) and others: the background keeps those the
// manifest doesn't declare, which the guard blocked, but for what it let
// through: the files, reads and others from the institution's own domains
// (ADR-1002 decisions 29 and 31) and a declared third party's scripts, and
// its reads where it may (decision 31). Hosts and times only, never a path.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (!root.__ilcontoAgent) root.__ilcontoAgent = api.install(root);
})(globalThis, () => {
  'use strict';

  const CHUNK = 0x8000;
  /** How long the page's code (`ctx.page.run`) may take before the bridge gives up on it: an adapter's own waits stay well under it. */
  const PAGE_MS = 60_000;
  /** The most hosts the agent lists for the notice. */
  const HOSTS = 200;
  /**
   * The resource timing initiators of the page's files: an element's script,
   * style sheet (`link`) or image, and what a style sheet loads (`css`: its
   * fonts and images).
   */
  const FILE_INITIATORS = ['script', 'link', 'img', 'image', 'css'];
  /** The resource timing initiators of the page's reads: fetch() and XHR (decision 31). */
  const READ_INITIATORS = ['fetch', 'xmlhttprequest'];
  /** Each entry's counts by its initiator: [field, whether the entry is one]. */
  const KINDS = [
    ['files', (t) => FILE_INITIATORS.includes(t)],
    ['scripts', (t) => t === 'script'],
    // A style sheet's link, and what a style sheet loads (its fonts): a third party's styles and fonts (decision 31).
    ['styles', (t) => t === 'link'],
    ['fonts', (t) => t === 'css'],
    // An element's image (`img`, or an SVG's `image`): a third party's images.
    ['images', (t) => t === 'img' || t === 'image'],
    ['reads', (t) => READ_INITIATORS.includes(t)],
    ['others', (t) => t === 'other'],
  ];

  /**
   * An op's error for the background: a browser's abort (the page loading
   * again or closing under a request) said plainly, as `aborted`.
   */
  function failed(error) {
    if (error && error.name === 'AbortError') return { code: 'aborted', message: 'the request stopped: the page was loaded again or closed' };
    if (error && error.code === 'network') return { code: 'network', message: String(error.message) };
    return { code: 'page', message: String(error && error.message) };
  }

  /** The page's fetch() failed (a CORS refusal or the network): the background says whether its guard blocked it. */
  const NETWORK = "the page's fetch() failed";
  /** `fetch()`'s credentials a request may ask for, `include` unless it asks otherwise (ADR-1002, amendment of 2026-11-27). */
  const CREDENTIALS = ['include', 'same-origin', 'omit'];

  /** The agent in `root` (a content script's global). */
  function install(root) {
    const api = root.browser || root.chrome;
    const { atob, btoa } = root;
    // As the page itself sends it: Firefox's content scripts fetch as the
    // extension unless they use the page's own `fetch`.
    const send = root.content && typeof root.content.fetch === 'function'
      ? root.content.fetch.bind(root.content)
      : root.fetch.bind(root);
    const decoder = new root.TextDecoder();
    // The page's window: Firefox's content scripts have a global of their own.
    const win = root.window || root;
    let run = null;

    const toBase64 = (bytes) => {
      let binary = '';
      for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
      return btoa(binary);
    };
    const body = (text) => (text === null ? undefined : decoder.decode(Uint8Array.from(atob(text), (c) => c.charCodeAt(0))));

    // Firefox's page fetch takes the page's own objects: a copy of the init there.
    const own = typeof root.cloneInto === 'function' ? (value) => root.cloneInto(value, root.window) : (value) => value;

    async function fetchAs(request) {
      const credentials = CREDENTIALS.includes(request.credentials) ? request.credentials : 'include';
      const init = { method: request.method, headers: request.headers, credentials, redirect: 'follow' };
      const text = body(request.body);
      if (text !== undefined) init.body = text;
      let response;
      try {
        response = await send(request.url, own(init));
      } catch (error) {
        if (error && error.name === 'AbortError') throw error;
        throw Object.assign(new Error(NETWORK), { code: 'network' });
      }
      const headers = {};
      response.headers.forEach((value, name) => {
        headers[name.toLowerCase()] = value;
      });
      // A copy in this world: Firefox's page buffer can't be sliced from here.
      const view = new Uint8Array(await response.arrayBuffer());
      const bytes = new Uint8Array(view.length);
      bytes.set(view);
      return { status: response.status, url: response.url, headers, bytes };
    }

    function fileName(url, disposition) {
      const named = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(disposition || '');
      if (named) return decodeURIComponent(named[1]);
      return new URL(url).pathname.split('/').pop() || 'download';
    }

    function storage(key) {
      for (const area of ['localStorage', 'sessionStorage']) {
        try {
          const value = root[area].getItem(key);
          if (value !== null) return value;
        } catch {
          // A storage the page's settings close: as if empty.
        }
      }
      return null;
    }

    /**
     * The page's own cookie `name` as its script reads it (`document.cookie`:
     * never an HttpOnly cookie, never another site's), or null.
     */
    function cookie(name) {
      let jar = '';
      try {
        jar = String(root.document.cookie || '');
      } catch {
        // A document whose cookies are closed (a sandbox): as if none.
      }
      for (const part of jar.split(';')) {
        const at = part.indexOf('=');
        if (at < 0) continue;
        if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
      }
      return null;
    }

    /** Injects the page-world bridge (and the adapter's page functions first). */
    function bridge(files, nonce) {
      const doc = root.document;
      return new Promise((resolve, reject) => {
        const timer = root.setTimeout(() => reject(new Error("the page's bridge didn't start")), 10_000);
        const ready = (event) => {
          if (event.source !== win || !event.data || event.data.type !== 'ilconto-page-ready' || event.data.nonce !== nonce) return;
          win.removeEventListener('message', ready);
          root.clearTimeout(timer);
          resolve();
        };
        win.addEventListener('message', ready);
        for (const file of [...files, 'runner/page-world.js']) {
          const script = doc.createElement('script');
          script.src = api.runtime.getURL(file);
          script.dataset.nonce = nonce;
          script.async = false;
          script.onload = () => script.remove();
          (doc.head || doc.documentElement).appendChild(script);
        }
      });
    }

    // The hosts of the document's requests, from its resource timing (all of
    // it, past the timing buffer's size, once the observer runs), each entry
    // counted once (the buffer and the observer both list it), its files
    // (FILE_INITIATORS), scripts, reads and others apart.
    const hosts = new Map();
    const counted = new Set();
    const perf = root.performance;
    const note = (entries) => {
      for (const entry of entries) {
        let host;
        try {
          host = new URL(entry.name).hostname;
        } catch {
          continue;
        }
        const key = `${entry.name} ${entry.startTime}`;
        if (counted.has(key)) continue;
        const at = new Date(perf.timeOrigin + entry.startTime).toISOString();
        const seen = hosts.get(host);
        if (seen === undefined && hosts.size >= HOSTS) continue;
        counted.add(key);
        const h = seen === undefined ? { at, last: at, count: 0, files: 0, scripts: 0, styles: 0, fonts: 0, images: 0, reads: 0, others: 0 } : seen;
        if (seen === undefined) hosts.set(host, h);
        Object.assign(h, { at: at < h.at ? at : h.at, last: at > h.last ? at : h.last, count: h.count + 1 });
        for (const [kind, is] of KINDS) if (is(entry.initiatorType)) h[kind] += 1;
      }
    };
    note(perf.getEntriesByType('resource'));
    new root.PerformanceObserver((list) => note(list.getEntries())).observe({ type: 'resource', buffered: true });

    function pageRun(source, args) {
      const nonce = run.nonce;
      run.calls += 1;
      const id = run.calls;
      return new Promise((resolve, reject) => {
        const timer = root.setTimeout(() => {
          win.removeEventListener('message', answered);
          reject(new Error("the page's code didn't answer"));
        }, PAGE_MS);
        const answered = (event) => {
          const m = event.data;
          if (event.source !== win || !m || m.type !== 'ilconto-page-done' || m.nonce !== nonce || m.id !== id) return;
          win.removeEventListener('message', answered);
          root.clearTimeout(timer);
          if (m.ok) resolve(m.value);
          else reject(new Error(m.error));
        };
        win.addEventListener('message', answered);
        win.postMessage(own({ type: 'ilconto-page-run', nonce, id, source, args }), win.location.origin);
      });
    }

    const ops = {
      async hello(message) {
        run = { id: message.run, nonce: message.nonce, calls: 0 };
        if (message.page) await bridge(message.page, message.nonce);
        return { origin: win.location.origin };
      },
      async fetch(message) {
        const got = await fetchAs(message.request);
        return { status: got.status, url: got.url, headers: got.headers, body: toBase64(got.bytes) };
      },
      async download(message) {
        const got = await fetchAs(message.request);
        if (got.status !== 200) throw new Error(`the download answered ${got.status}`);
        const type = (got.headers['content-type'] || 'application/octet-stream').split(';')[0].trim();
        return { name: fileName(got.url, got.headers['content-disposition']), media_type: type, bytes: toBase64(got.bytes) };
      },
      storage: async (message) => storage(message.key),
      cookie: async (message) => cookie(String(message.name)),
      // The page as it is once it loaded (ADR-1228): where it is, and its markup.
      document: async () => ({ url: win.location.href, html: root.document.documentElement.outerHTML }),
      page: (message) => pageRun(message.source, message.args),
      async blocked() {
        note(perf.getEntriesByType('resource'));
        return [...hosts].map(([host, h]) => ({ host, at: h.at, last: h.last, count: h.count, files: h.files, scripts: h.scripts, styles: h.styles, fonts: h.fonts, images: h.images, reads: h.reads, others: h.others }));
      },
      async end() {
        if (run) win.postMessage(own({ type: 'ilconto-page-end', nonce: run.nonce }), win.location.origin);
        run = null;
        return null;
      },
    };

    api.runtime.onMessage.addListener((message, sender, sendResponse) => {
      // Only the background (no tab) of this extension, for this run.
      if (!message || typeof message.ilcontoAgent !== 'string' || sender.id !== api.runtime.id || sender.tab) return undefined;
      const op = ops[message.ilcontoAgent];
      if (op === undefined) return undefined;
      if (message.ilcontoAgent !== 'hello' && (run === null || message.run !== run.id)) {
        sendResponse({ ok: false, error: { code: 'not_running', message: 'no run of this id in the tab' } });
        return undefined;
      }
      op(message).then(
        (value) => sendResponse({ ok: true, value }),
        (error) => sendResponse({ ok: false, error: failed(error) }),
      );
      return true;
    });
    return { ops, fileName, storage, cookie };
  }

  return { failed, install, CREDENTIALS, PAGE_MS };
});
