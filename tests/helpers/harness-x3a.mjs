// Test helper: a bundled adapter's run on its synthetic pages, in Node, as
// Il Conto's harness runs one (adapters/harness, ADR-0987): its adapter.js
// evaluated with defineAdapter, its ctx Il Conto's pinned runtime, its
// browser a fake whose network layer blocks what the extension's guard
// blocks (hosts the manifest doesn't list, non-GETs that aren't declared
// writes), whoever sends them. The test file's process locks its realm
// (SES), as the realm page does: load this helper before anything else.
//
// An adapter's folder (adapters/<name>/, ADR-1003) holds adapter.json,
// adapter.js, harness.json (the pages, the page the run starts on, `since`,
// and `now`, the run's clock) and expected.json (what expectedOf gives).
// SPDX-License-Identifier: AGPL-3.0-or-later
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

import { Site } from '../browser/sites.mjs';
import { hostReader } from './pdf.mjs';
import { ROOT, load } from './runner.mjs';
import { STREAMS } from './bundled.mjs';

// The browser tests' time zone, so local dates are the same everywhere.
process.env.TZ = 'UTC';

vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'vendor/ilconto/adapter-runtime.js'), 'utf8'));
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'vendor/ilconto/recipe-adapter.js'), 'utf8'));
export const runtime = globalThis.IlContoAdapterRuntime;
const recipes = globalThis.IlContoRecipeAdapter;
const scopes = load('runner/scope.js');

export const ADAPTERS = path.join(ROOT, 'adapters');

// Names an adapter must not reach (they aren't in its scope in the realm):
// shadowed, so a test fails if adapter.js uses one.
const SHADOWED = ['window', 'document', 'fetch', 'XMLHttpRequest', 'WebSocket', 'process', 'require', 'module',
  'setTimeout', 'setInterval', 'chrome', 'browser', 'localStorage', 'sessionStorage', 'indexedDB', 'navigator', 'crypto'];

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** An adapter's folder: its manifest, code, setup, site and expectation. */
export function adapterPackage(name) {
  const dir = path.join(ADAPTERS, name);
  const setup = readJson(path.join(dir, 'harness.json'));
  const pages = path.resolve(dir, setup.pages);
  return {
    dir,
    file: path.join(dir, 'adapter.js'),
    manifest: readJson(path.join(dir, 'adapter.json')),
    source: fs.readFileSync(path.join(dir, 'adapter.js'), 'utf8'),
    setup,
    pages,
    site: new Site(pages),
    canaries: readJson(path.join(pages, 'canaries.json')),
    expected: readJson(path.join(dir, 'expected.json')),
  };
}

/** A manifest's host patterns, without their purposes (a host may be `{host, purpose}`, ADR-1009). */
export const hostNames = (manifest) => manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));

/** X-3a's bundled adapters' folder names (tests/helpers/bundled.mjs). */
export function adapterNames() {
  return [...STREAMS.x3a];
}

/**
 * The fake browser: the runtime's Host over `site`. `page` is what the page
 * holds (the setup's storage and the headers its code sends) and `pageGlobals`
 * what its own scripts give page code (functions and objects, beside fetch).
 */
export function fakeBrowser(site, manifest, setup, { pageGlobals = {}, without = [], file, adapterSource = '' } = {}) {
  const requests = [];
  const outputs = {};
  const files = [];
  const saved = new Map();
  const progress = [];
  const logs = [];
  const page = setup.page;

  function send(request) {
    const url = new URL(request.url);
    const body = request.body === undefined ? undefined : decoder.decode(request.body);
    const navigation = request.navigation === true ? { navigation: true } : {};
    const log = (status, blocked) => requests.push({ method: request.method, url: request.url, headers: request.headers, body, status, ...(blocked ? { blocked } : {}), ...navigation });
    if (!runtime.hostAllowed(manifest.hosts, url.hostname)) {
      log(0, 'host');
      throw new TypeError(`network: ${url.hostname} is blocked`);
    }
    const read = ['GET', 'HEAD', 'OPTIONS'].includes(request.method);
    if (!read && runtime.findWrite(runtime.writeRules(manifest), url) === undefined) {
      log(0, 'write');
      throw new TypeError(`network: ${request.method} ${url.origin}${url.pathname} is blocked`);
    }
    const served = without.includes(request.url) ? site.serve(404, site.notFound)
      : site.respond(request.method, url, body, request.headers.authorization, request.navigation === true);
    log(served.status);
    // An answer may say where its redirects ended (`url`), as the browser's tab does.
    return { status: served.status, url: served.url ?? request.url, headers: { 'content-type': served.type }, body: new Uint8Array(served.body) };
  }

  // A function of adapter.js runs as its own script in the page, named and
  // placed as it is in adapter.js, so the coverage report counts its lines
  // there: the rest of the file blanked, and the function assigned.
  const pageScript = (source) => {
    const fn = source.slice(1, -1);
    const at = file === undefined ? -1 : adapterSource.indexOf(fn);
    if (at < 0) return [source];
    const blank = adapterSource.replace(/[^\n]/g, ' ');
    const lead = 'globalThis.__ilcontoPageFunction = ';
    const text = (blank.slice(0, at) + fn + blank.slice(at + fn.length)).split('');
    // The assignment goes over the blanks before the function (its own line has some).
    const start = at - lead.length;
    for (let i = 0; i < lead.length; i += 1) text[start + i] = lead[i];
    return [`${text.join('')};globalThis.__ilcontoPageFunction`, { filename: file }];
  };

  const { local, session } = site.storage(page);
  const stored = (key) => (key in local ? local[key] : key in session ? session[key] : null);

  const host = {
    network: {
      fetch: async (request) => send(request),
      captured: async (name, hosts) => {
        const sent = (page.sent_headers || []).filter((h) => h.name === name && hosts.includes(h.host));
        return sent.length === 0 ? null : sent[sent.length - 1].value;
      },
      download: async (request) => {
        const response = send(request);
        if (response.status !== 200) throw new Error(`download answered ${response.status}`);
        return { name: new URL(request.url).pathname.split('/').pop() || 'download', mediaType: response.headers['content-type'], bytes: response.body };
      },
    },
    storage: { get: async (key) => stored(key) },
    // The page's own cookies its script reads (Il Conto's ADR-1246), as the harness gives them.
    cookies: { get: async (name) => (Object.hasOwn(page.cookies || {}, name) ? page.cookies[name] : null) },
    page: {
      run: async (source, args) => {
        const context = vm.createContext({
          setTimeout,
          ...pageGlobals,
          location: { href: page.url, origin: new URL(page.url).origin, hostname: new URL(page.url).hostname },
          localStorage: { getItem: (k) => (k in local ? local[k] : null) },
          sessionStorage: { getItem: (k) => (k in session ? session[k] : null) },
          // The page's own requests: the network layer, not the runtime, checks them.
          fetch: async (target, init = {}) => {
            const response = send({
              method: (init.method || 'GET').toUpperCase(),
              url: new URL(target, page.url).href,
              headers: Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v])),
              body: init.body === undefined ? undefined : encoder.encode(init.body),
            });
            const text = decoder.decode(response.body);
            return { status: response.status, ok: response.status >= 200 && response.status < 300, text: async () => text, json: async () => JSON.parse(text) };
          },
        });
        const [code, options] = pageScript(source);
        const fn = vm.runInContext(code, context, options);
        const value = await fn(...args);
        return JSON.parse(JSON.stringify(value === undefined ? null : value));
      },
      // A page the run's tab opens (Il Conto's ADR-1228): the same network layer, as a navigation, where it landed.
      navigate: async (url) => {
        const opened = send({ method: 'GET', url: String(url), headers: {}, body: undefined, navigation: true });
        return { status: opened.status, url: opened.url, headers: opened.headers, html: decoder.decode(opened.body) };
      },
    },
    sink: {
      output: (kind, items) => {
        (outputs[kind] ||= []).push(...items);
      },
      file: (file) => {
        saved.set(file.id, file.bytes);
        const sha256 = crypto.createHash('sha256').update(file.bytes).digest('hex');
        files.push({ id: file.id, name: file.name, media_type: file.media_type, size: file.size, sha256 });
      },
      progress: (p) => progress.push(p),
      log: (line) => logs.push(line),
    },
  };
  // The extension's own PDF reader reads the files the run saved (ctx.pdf.read).
  host.pdf = hostReader((id) => saved.get(id));
  return { host, requests, outputs, files, progress, logs };
}

/**
 * Runs `pkg`'s adapter (or `source`) on its pages; answers the report:
 * {result, outputs, files, progress, logs, requests}. `site` replaces the
 * package's (a changed page), `setup` merges into its harness.json. `pdf`,
 * a function of a saved file and the read's options, is the run's
 * `ctx.pdf.read` (a fake PDF reader answering the tests' own text, as the
 * runtime's would); without it the run's ctx is the runtime's own, reading
 * with the extension's reader, and `pdf: null` gives it a runner that reads
 * no PDFs (it answers `pdf_unavailable`, as Il Conto's apps do). `extension`
 * is the run's `ctx.extension` (the extension's realm's `wait` and the like),
 * absent without it as in Il Conto's harness.
 */
export async function runPackage(pkg, { site = pkg.site, setup = {}, pageGlobals, without, source = pkg.source, pdf, extension } = {}) {
  const merged = { ...pkg.setup, ...setup, page: { ...pkg.setup.page, ...(setup.page || {}) } };
  const manifest = runtime.readManifest(pkg.manifest);
  const Clock = merged.now === undefined ? Date : scopes.fixedDate(Date, Date.parse(merged.now));
  const loaded = runtime.loadAdapter((defineAdapter) => {
    // Named for the coverage report: the lines are adapter.js's own.
    const fn = vm.compileFunction(source, ['defineAdapter', 'Date', ...SHADOWED], { filename: pkg.file });
    fn(defineAdapter, Clock);
  });
  // What the extension's realm adds to ctx (ADR-1002 decision 41: its pause), when a test gives it.
  const added = extension === undefined ? {} : { extension };
  const reading = pdf === undefined || pdf === null ? {} : { pdf: { read: async (file, options) => pdf(file, options) } };
  const run = (ctx) => loaded({ ...ctx, ...reading, ...added });
  const browser = fakeBrowser(site, manifest, merged, { pageGlobals, without, file: source === pkg.source ? pkg.file : undefined, adapterSource: source });
  if (pdf === null) delete browser.host.pdf;
  const options = merged.since === undefined ? {} : { since: merged.since };
  const result = await runtime.runAdapter(manifest, run, browser.host, options);
  return { result, outputs: browser.outputs, files: browser.files, progress: browser.progress, logs: browser.logs, requests: browser.requests };
}

/**
 * `pkg`'s site with `answer(method, url, body, navigation)` answering first:
 * {status, body (text or JSON), type, and `url` where a page's redirects
 * ended}, or undefined for the site's own answer.
 */
export function answering(pkg, answer) {
  const site = new Site(pkg.pages);
  const respond = site.respond.bind(site);
  site.respond = (method, url, body, auth, navigation = false) => {
    const a = answer(method, url.href, body === undefined || body === '' ? undefined : JSON.parse(body), navigation);
    if (a === undefined) return respond(method, url, body, auth, navigation);
    const text = typeof a.body === 'string' ? a.body : JSON.stringify(a.body ?? {});
    return { status: a.status, type: a.type || 'application/json', body: Buffer.from(text), ...(a.url === undefined ? {} : { url: a.url }) };
  };
  return site;
}

/** What expected.json holds of a report: its result, outputs and files. */
export function expectedOf(report) {
  return JSON.parse(JSON.stringify({ result: report.result, outputs: report.outputs, files: report.files }));
}

/** `"2316.45"` as a page groups it, `"2,316.45"`. */
const grouped = (amount) => {
  const [whole, cents] = amount.split('.');
  const digits = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return cents === undefined ? digits : `${digits}.${cents}`;
};

/** Every canary value of a site's pages (Il Conto's canaries.json), amounts also grouped. */
export function needles(canaries) {
  const amounts = (canaries.amounts || []).flatMap((a) => [a, grouped(a)]);
  return [...new Set([...canaries.holder, ...canaries.account_ids, ...canaries.account_numbers, ...canaries.account_names,
    ...canaries.payees, ...(canaries.securities || []), ...amounts])];
}

/** The canaries `text` holds. */
export const canariesIn = (canaries, text) => needles(canaries).filter((n) => text.includes(n));

/**
 * Whether Il Conto's read-only rules (the safe-action rules its recipe
 * adapter holds a recipe's writes to, as crates/adapter-manifest holds an
 * adapter's) let every write of `manifest` through: answers the refusal, or null.
 */
export function readOnlyRefusal(manifest) {
  const writes = manifest.writes || [];
  if (writes.length === 0) return null;
  const entry = {
    domain: manifest.institutions[0].domain,
    bank: { name: manifest.name, version: manifest.version, licence: manifest.license },
    maintainer: manifest.maintainer,
    recipe: JSON.stringify({ domains: hostNames(manifest), kinds: {}, safe_actions: writes.map((w) => ({ method: w.method, url: w.url, graphql: w.graphql === true })) }),
  };
  try {
    recipes.recipeManifest(entry);
    return null;
  } catch (error) {
    return error.message;
  }
}
