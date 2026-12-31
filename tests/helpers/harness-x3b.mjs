// SPDX-License-Identifier: AGPL-3.0-or-later
// Test helper: an X-3b bundled adapter (adapters/<name>/) run on its synthetic pages,
// as Il Conto's harness runs its examples (adapters/harness, ADR-0987) and the
// realm page runs a bundled adapter (ADR-1002):
//
// - adapter.js is evaluated in a context of its own with only what the
//   realm's scope gives an adapter (JavaScript's globals, URL,
//   URLSearchParams, the text codecs, defineAdapter): no timers, no `fetch`,
//   no `crypto`, no `atob`, nothing of a page; its `Date` keeps the fixture's
//   day (harness.json `today`, at noon UTC), as a run with a fixed clock;
// - its `ctx` is Il Conto's pinned runtime (vendor/ilconto), the host this
//   file's fake browser: a network layer that blocks what the extension's
//   guard blocks (hosts outside the manifest, non-reads that aren't declared
//   writes), whoever sends them, then the site's saved pages (site.json, read
//   by tests/browser/sites.mjs, as the browser tests serve them);
// - page code (`ctx.page.run`) runs in a second context, the page's: the
//   page's own script (harness.json `page.script`, the same file the browser
//   tests' pages load) first, over a small DOM, then adapter.js itself, as
//   the build's <id>.page.js gives the page bridge every function of it; the
//   function whose source the adapter sent is called there.
//
// An adapter folder holds adapter.json, adapter.js, harness.json, expected.json
// (what `expectedOf` gives for the run) and its synthetic pages.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { Site } from '../browser/sites.mjs';
import { hostReader } from './pdf.mjs';
import { ROOT, load } from './runner.mjs';
import { STREAMS } from './bundled.mjs';

// The runtime in this process's own realm, which its loadAdapter locks (SES),
// as the realm page's is: run a file of these tests in a process of its own.
if (globalThis.IlContoAdapterRuntime === undefined) {
  vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'vendor/ilconto/adapter-runtime.js'), 'utf8'));
}
export const runtime = globalThis.IlContoAdapterRuntime;
const scopes = load('runner/scope.js');

export const ADAPTERS = path.join(ROOT, 'adapters');
const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** X-3b's bundled adapters' folders (tests/helpers/bundled.mjs). */
export const adapterDirs = () => STREAMS.x3b.map((name) => path.join(ADAPTERS, name));

export const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Noon UTC on `today` (`YYYY-MM-DD`), the fixtures' clock. */
export const noon = (today) => Date.parse(`${today}T12:00:00Z`);

/** An adapter folder's manifest, setup, site and expectation. */
export function adapterAt(dir) {
  const setup = readJson(path.join(dir, 'harness.json'));
  const expectedFile = path.join(dir, 'expected.json');
  return {
    dir,
    file: path.join(dir, 'adapter.js'),
    source: fs.readFileSync(path.join(dir, 'adapter.js'), 'utf8'),
    raw: readJson(path.join(dir, 'adapter.json')),
    setup,
    site: new Site(path.resolve(dir, setup.pages)),
    expected: fs.existsSync(expectedFile) ? readJson(expectedFile) : null,
  };
}

/** A small DOM for the page's script and page code: elements by tag, and inputs by name. */
function pageDom() {
  const elements = [];
  const make = (tagName) => ({ tagName: tagName.toUpperCase(), attributes: {}, setAttribute(k, v) { this.attributes[k] = String(v); } });
  const root = { appendChild: (el) => { elements.push(el); return el; } };
  return {
    createElement: make,
    documentElement: root,
    head: root,
    body: root,
    querySelector(selector) {
      const named = /^([a-z-]+)\[name="([^"]+)"\]$/.exec(selector);
      return elements.find((el) => (named
        ? el.tagName === named[1].toUpperCase() && el.attributes.name === named[2]
        : el.tagName === selector.toUpperCase())) || null;
    },
  };
}

/** The page's XMLHttpRequest: its requests go through the network layer. */
function pageXhr(send) {
  return class XMLHttpRequest {
    open(method, url) {
      this.request = { method: String(method).toUpperCase(), url };
    }
    setRequestHeader() {}
    send(body) {
      // A blocked request is an error of the request, as in a browser, not of the page's script.
      try {
        this.sent = send(this.request.method, this.request.url, body === undefined || body === null ? undefined : String(body));
      } catch (error) {
        this.error = error;
      }
    }
  };
}

/**
 * Runs the adapter in `dir`. `options`: `setup` (merged over harness.json's
 * page), `since` (else harness.json's), `answer(method, url, body, headers,
 * navigation)` (a response `{status, type, body}` served before the site's,
 * or undefined; `navigation` when the run's tab opens the page),
 * `source` (adapter.js replaced), `manifest` (adapter.json replaced),
 * `pageSource` (the page's own script, in place of harness.json's),
 * `pdf(file, init)` (what the runtime's PDF reader, `ctx.pdf.read`, answers
 * for a file of this run, `file` as the run saved it, bytes included: the
 * adapter's fixtures stand in for real statements; given to an adapter
 * whose manifest asks for `pdf`, never to another). Without it the
 * extension's own reader reads the run's files; `pdf: null` gives a runner
 * that reads no PDFs (it answers `pdf_unavailable`, as Il Conto's apps do).
 * `extension` is the run's `ctx.extension`, what the extension's realm adds
 * (`wait`, `kept`, `keep`), absent without it as in Il Conto's harness.
 */
export async function runAdapter(dir, options = {}) {
  const a = adapterAt(dir);
  const raw = options.manifest || a.raw;
  const manifest = runtime.readManifest(raw);
  const page = { ...a.setup.page, ...(options.setup || {}) };
  const since = 'since' in options ? options.since : a.setup.since;
  const now = noon(a.setup.today);
  const source = options.source || a.source;
  // A replaced source isn't adapter.js: named apart, so coverage counts only adapter.js's runs.
  const filename = options.source ? `${a.dir}/replaced-adapter.js` : a.file;
  const report = { outputs: {}, files: [], progress: [], logs: [], requests: [] };
  // The page's address: where the run started, then the last page its tab opened (ADR-1228).
  let pageUrl = new URL(page.url);

  // The network layer: blocks as the guard does, else the site answers.
  // `credentials` is the runtime's, listed when it leaves the page's cookies out.
  const send = (method, target, body, headers = {}, credentials = 'include', navigation = false) => {
    const url = new URL(target, pageUrl);
    const sent = credentials === 'include' ? {} : { credentials };
    const log = (status, blocked) => report.requests.push({ method, url: url.href, status, ...(blocked ? { blocked } : {}), ...sent, ...(navigation ? { navigation } : {}) });
    if (url.protocol !== 'https:' || !runtime.hostAllowed(manifest.hosts, url.hostname)) {
      log(0, 'host');
      throw new TypeError(`network: ${url.hostname} is blocked`);
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      // A write, as Firefox's guard holds it: a declared one, its calls those
      // it names (ADR-1009), whoever sends it.
      let allowed = method === 'POST';
      if (allowed) {
        try {
          const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
          runtime.checkRequest({ hosts: manifest.hosts, writes: runtime.writeRules(manifest) }, method, url.href, lower, body ?? '');
        } catch {
          allowed = false;
        }
      }
      if (!allowed) {
        log(0, 'write');
        throw new TypeError(`network: ${method} ${url.pathname} is blocked`);
      }
    }
    const answer = (options.answer && options.answer(method, url, body, headers, navigation)) || a.site.respond(method, url, body, headers.authorization, navigation);
    log(answer.status);
    // An answer may say where a redirect ended (`url`), as a browser's fetch does.
    return { status: answer.status, url: answer.url ?? url.href, headers: { 'content-type': answer.type }, body: new Uint8Array(answer.body) };
  };

  const stored = (area, key) => {
    const { local, session } = a.site.storage(page);
    const values = area === 'local' ? local : session;
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null;
  };

  let pageContext = null;
  const pageWorld = () => {
    if (pageContext !== null) return pageContext;
    const document = pageDom();
    pageContext = vm.createContext({
      document,
      location: { href: pageUrl.href, origin: pageUrl.origin, pathname: pageUrl.pathname, hostname: pageUrl.hostname },
      localStorage: { getItem: (k) => stored('local', k) },
      sessionStorage: { getItem: (k) => stored('session', k) },
      setTimeout,
      clearTimeout,
      setInterval: (fn, ms) => { const t = setInterval(fn, ms); t.unref(); return t; },
      clearInterval,
      URLSearchParams,
      XMLHttpRequest: pageXhr(send),
      fetch: async (target, init = {}) => {
        const r = send(String(init.method || 'GET').toUpperCase(), target, init.body === undefined ? undefined : String(init.body), init.headers || {});
        const text = decoder.decode(r.body);
        return { status: r.status, ok: r.status >= 200 && r.status < 300, text: async () => text };
      },
      defineAdapter: () => {},
    });
    pageContext.window = pageContext;
    if (options.pageSource !== undefined) {
      vm.runInContext(options.pageSource, pageContext, { filename: `${a.dir}/test-page.js` });
    } else if (page.script) {
      const file = path.resolve(a.dir, a.setup.pages, page.script);
      vm.runInContext(fs.readFileSync(file, 'utf8'), pageContext, { filename: file });
    }
    vm.runInContext(source, pageContext, { filename });
    return pageContext;
  };

  const host = {
    network: {
      fetch: async (request) => send(request.method, request.url, request.body === undefined ? undefined : decoder.decode(request.body), request.headers, request.credentials),
      captured: async (name, hosts) => {
        const sent = (page.sent_headers || []).filter((h) => h.name === name && hosts.includes(h.host));
        return sent.length === 0 ? null : sent[sent.length - 1].value;
      },
      // A download is a GET of the site's pages, as X-3a's harness answers it.
      download: async (request) => {
        const response = await send('GET', request.url, undefined, request.headers, request.credentials);
        if (response.status !== 200) throw new Error(`download answered ${response.status}`);
        return { name: new URL(request.url).pathname.split('/').pop() || 'download', mediaType: response.headers['content-type'], bytes: response.body };
      },
    },
    page: {
      run: async (fnSource, args) => {
        const world = pageWorld();
        const fn = Object.values(world).find((v) => typeof v === 'function' && `(${Function.prototype.toString.call(v)})` === fnSource)
          || vm.runInContext(fnSource, world);
        const value = await fn(...args);
        return JSON.parse(JSON.stringify(value === undefined ? null : value));
      },
      // A page the run's tab opens (Il Conto's ADR-1228): the same network layer, as a navigation.
      // The page loaded is a new document: its script runs again, from scratch, at its address.
      navigate: async (url) => {
        const opened = send('GET', url, undefined, {}, 'include', true);
        pageUrl = new URL(opened.url);
        pageContext = null;
        return { status: opened.status, url: opened.url, headers: opened.headers, html: decoder.decode(opened.body) };
      },
    },
    // The page's own cookies its script reads (Il Conto's ADR-1246), as the harness gives them.
    cookies: { get: async (name) => (Object.hasOwn(page.cookies || {}, name) ? page.cookies[name] : null) },
    storage: { get: async (key) => stored('local', key) ?? stored('session', key) },
    sink: {
      output: (kind, items) => {
        (report.outputs[kind] ??= []).push(...JSON.parse(JSON.stringify(items)));
      },
      file: (file) => report.files.push({ ...file, sha256: crypto.createHash('sha256').update(file.bytes).digest('hex') }),
      progress: (p) => report.progress.push(JSON.parse(JSON.stringify(p))),
      log: (line) => report.logs.push(line),
    },
  };

  const run = runtime.loadAdapter((defineAdapter) => {
    const context = vm.createContext({ defineAdapter, URL, URLSearchParams, TextEncoder, TextDecoder });
    context.Date = scopes.fixedDate(vm.runInContext('Date', context), now);
    vm.runInContext(source, context, { filename });
  });
  // The PDF reader: the agreed API's checks (a file this run saved, a
  // known layout), then the test's answer, a copy.
  const pdf = {
    read: async (file, init = {}) => {
      const id = typeof file === 'string' ? file : file?.id;
      const saved = report.files.find((f) => f.id === id);
      if (saved === undefined) throw Object.assign(new Error('ctx.pdf.read reads only the files this run saved'), { name: 'Refused', code: 'pdf_unreadable' });
      if (!['lines', 'cells'].includes(init.layout)) throw Object.assign(new Error('ctx.pdf.read takes the layout lines or cells'), { name: 'Refused', code: 'pdf_unreadable' });
      return JSON.parse(JSON.stringify(await options.pdf(saved, init)));
    },
  };
  if (options.pdf !== null) host.pdf = hostReader((id) => report.files.find((f) => f.id === id).bytes);
  const reads = options.pdf !== undefined && options.pdf !== null && manifest.capabilities?.pdf === true;
  // What the extension's realm adds to ctx (ADR-1002 decision 41: its pause, what it keeps for the source), when a test gives it.
  const extension = options.extension === undefined ? {} : { extension: options.extension };
  const runWith = (ctx) => run({ ...ctx, ...(reads ? { pdf } : {}), ...extension });
  report.result = JSON.parse(JSON.stringify(await runtime.runAdapter(manifest, runWith, host, since === undefined ? {} : { since })));
  return report;
}

/** What expected.json holds of a run (as tests/browser/harness.mjs reads a browser's report): each file without its bytes. */
export function expectedOf(report) {
  const files = report.files.map(({ id, name, media_type, size, sha256 }) => ({ id, name, media_type, size, sha256 }));
  return JSON.parse(JSON.stringify({ result: report.result, outputs: report.outputs, files }));
}

/** A response for `answer`: JSON, or text of `type`. */
export const json = (value, status = 200) => ({ status, type: 'application/json', body: Buffer.from(JSON.stringify(value)) });
export const text = (value, status = 200, type = 'text/plain') => ({ status, type, body: Buffer.from(value) });

export { encoder };
