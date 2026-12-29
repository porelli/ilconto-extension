// SPDX-License-Identifier: AGPL-3.0-or-later
// Test helper: the extension's own adapters (adapters/<id>/) run on their
// synthetic pages, as Il Conto's harness runs its examples
// (adapters/harness in Il Conto: run.ts, browser.ts, site.ts, canaries.ts,
// read the same way): `adapter.js` in a `vm` context of its own, its `ctx`
// the pinned runtime's (vendor/ilconto), its browser a fake one whose network
// layer blocks what the runner's guard blocks.
//
// An adapter's folder holds `adapter.json`, `adapter.js`, `harness.json`
// (the pages, the page the run starts on, `since`, and `today`, the run's
// clock), `expected.json` (what `expectedOf` gives for the run) and its
// pages (`site.json`, `canaries.json`). A route of `site.json` may name
// `headers` the request must carry (else `401`), for sites whose token isn't
// a bearer `Authorization`, and `match` a form's field as `/<name>`, as the
// browser tests' sites do (tests/browser/sites.mjs), and be marked
// `navigation`: it answers only a page the run's tab opens
// (`ctx.page.navigate`, Il Conto's ADR-1228), before any route that isn't,
// for a site that answers a fetch of the same URL with other markup; a
// fetch never gets it.
//
// Page code (`page_script`) runs as harness-x3c runs it, in a page of its
// own: the start page (harness.json's `page.url`, served by the site, its
// `location`) with its scripts run as a browser would under the runner's guard (ADR-1002
// decisions 29 and 31): those of the institutions' own domains and of the
// manifest's `third_parties` that may load scripts, the others blocked. The
// page's `fetch` goes through the same network layer as `ctx.fetch`, so its
// requests are the guard's too; its timers don't wait (`browser.pauses`
// holds what they asked). Each page function runs as a script placed where
// it is in adapter.js, so coverage counts its lines. What a script left for
// the page's load event runs once every script ran.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import { DOMParser } from 'linkedom';

const require = createRequire(import.meta.url);
const { fixedDate } = require('../../runner/scope.js');

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
export const ADAPTERS = path.join(ROOT, 'adapters');

// The pinned runtime in this process's own realm, as Il Conto's harness has
// it: its first run locks the realm (SES), which a realm of its own can't
// take (Node's URL and text codecs come from this one). So a test file
// running adapters runs nothing else that changes JavaScript's built-ins.
vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'vendor/ilconto/adapter-runtime.js'), 'utf8'), { filename: 'vendor/ilconto/adapter-runtime.js' });
const runtime = globalThis.IlContoAdapterRuntime;

const MEDIA_TYPES = { html: 'text/html', json: 'application/json', js: 'text/javascript', csv: 'text/csv', pdf: 'application/pdf' };
const mediaType = (file) => MEDIA_TYPES[file.split('.').pop().toLowerCase()] || 'application/octet-stream';
const decoder = new TextDecoder();

function pointer(value, at) {
  return at.split('/').slice(1).map((p) => p.replaceAll('~1', '/').replaceAll('~0', '~'))
    .reduce((v, key) => (v !== null && typeof v === 'object' ? v[key] : undefined), value);
}

function parsed(body) {
  const text = body === undefined ? '' : decoder.decode(body);
  try {
    return JSON.parse(text);
  } catch {
    return /^[^=&]+=[^&]*(&[^=&]+=[^&]*)*$/.test(text) ? Object.fromEntries(new URLSearchParams(text)) : undefined;
  }
}

/** A site's saved pages (a folder with its site.json). */
export class Site {
  constructor(dir, routes) {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'site.json'), 'utf8'));
    this.dir = dir;
    this.pageToken = raw.page_token;
    this.notFound = raw.not_found;
    this.routes = routes || raw.routes.map((r) => ({
      method: r.method, url: new URL(r.url), match: r.match || {}, file: r.file, bearer: r.bearer === true, headers: r.headers || {}, navigation: r.navigation === true,
    }));
  }

  /** The names of the variants in `changed/`. */
  changes() {
    const dir = path.join(this.dir, 'changed');
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  }

  /** The site with `changed/<page>.<variant>.<ext>` served in place of `<page>.<ext>`. */
  withChange(change) {
    const parts = /^(.+)\.[^.]+\.([^.]+)$/.exec(change);
    const base = parts && `${parts[1]}.${parts[2]}`;
    if (!base || !this.routes.some((r) => r.file === base)) throw new Error(`no page has the variant ${change}`);
    return new Site(this.dir, this.routes.map((r) => (r.file === base ? { ...r, file: `changed/${change}` } : r)));
  }

  /** Every file the routes serve. */
  files() {
    return [...new Set([this.notFound, ...this.routes.map((r) => r.file)])];
  }

  /** What the site answers `request` (a page the tab opens when `request.navigation`): its file, `401` without its token, else its `404` page. */
  respond(request) {
    const url = new URL(request.url);
    const json = parsed(request.body);
    const fits = (r) => r.method === request.method && r.url.protocol === url.protocol
      && r.url.hostname === url.hostname && r.url.pathname === url.pathname && r.url.search === url.search
      && Object.entries(r.match).every(([at, want]) => pointer(json, at) === want);
    const route = (request.navigation ? this.routes.find((r) => r.navigation && fits(r)) : undefined) || this.routes.find((r) => !r.navigation && fits(r));
    if (!route) return this.serve(404, this.notFound);
    const authorized = (!route.bearer || request.headers.authorization === `Bearer ${this.pageToken && this.pageToken.value}`)
      && Object.entries(route.headers).every(([name, want]) => request.headers[name] === want);
    if (!authorized) return { status: 401, mediaType: 'text/plain', body: new Uint8Array() };
    return this.serve(200, route.file);
  }

  serve(status, file) {
    return { status, mediaType: mediaType(file), body: new Uint8Array(fs.readFileSync(path.join(this.dir, file))) };
  }
}

/**
 * The fake browser, the runtime's `Host`. `answer(request)` (a test's, its `headers` beside the content type) may
 * answer a request before the site does; `local` is the page's storage, which
 * a test may change while the run goes on.
 */
export class FakeBrowser {
  constructor(site, manifest, page, answer, code = {}) {
    this.site = site;
    this.manifest = manifest;
    this.answer = answer;
    this.code = code;
    this.startUrl = page.url;
    this.pauses = [];
    this.window = null;
    this.local = { ...(page.local_storage || {}) };
    this.requests = [];
    this.outputs = {};
    this.files = [];
    this.progressed = [];
    this.logs = [];
    this.network = {
      fetch: async (request) => this.send(request),
      captured: async (name, hosts) => {
        const sent = (page.sent_headers || []).filter((h) => h.name === name && hosts.includes(h.host));
        return sent.length ? sent[sent.length - 1].value : null;
      },
      download: async () => {
        throw new Error('the harness downloads nothing');
      },
    };
    this.page = {
      run: async (source, args) => this.pageRun(source, args),
      // A page the run's tab opens (Il Conto's ADR-1228): the same network layer, as a navigation.
      navigate: async (url) => {
        const page = this.send({ method: 'GET', url, headers: {}, body: undefined, navigation: true });
        return { status: page.status, url: page.url, headers: page.headers, html: decoder.decode(page.body) };
      },
    };
    this.storage = { get: async (key) => (Object.hasOwn(this.local, key) ? this.local[key] : (page.session_storage || {})[key] ?? null) };
    this.sink = {
      output: (kind, items) => {
        (this.outputs[kind] ||= []).push(...items);
      },
      file: (file) => {
        this.files.push({ id: file.id, name: file.name, media_type: file.media_type, size: file.size, sha256: crypto.createHash('sha256').update(file.bytes).digest('hex') });
      },
      progress: (p) => this.progressed.push(p),
      log: (line) => this.logs.push(line),
    };
  }

  /**
   * The page, loaded once per run: its start page's scripts run in a
   * context of its own whose `window` is its global, as a browser would
   * load them under the guard. Answers its context.
   */
  boot() {
    if (this.window) return this.window;
    // What waits for the page's load event runs once its scripts ran, as a browser fires it.
    const loads = [];
    const context = vm.createContext({
      URL, URLSearchParams, TextEncoder, TextDecoder,
      location: new URL(this.startUrl),
      addEventListener: (type, fn) => type === 'load' && loads.push(fn),
      fetch: (url, init = {}) => this.pageFetch(url, init),
      setTimeout: (fn, ms) => {
        this.pauses.push(ms);
        setImmediate(fn);
        return this.pauses.length;
      },
    });
    vm.runInContext('globalThis.window = globalThis', context);
    this.window = context;
    const page = new URL(this.startUrl);
    const html = this.site.respond({ method: 'GET', url: page.href, headers: {} });
    this.requests.push({ method: 'GET', url: page.href, headers: {}, body: null, status: html.status, initiator: 'page' });
    const doc = new DOMParser().parseFromString(decoder.decode(html.body), 'text/html');
    const own = this.manifest.institutions.map((i) => i.domain);
    const parties = (this.manifest.third_parties || []).filter((p) => (p.may || ['scripts']).includes('scripts')).map((p) => p.domain);
    for (const script of doc.querySelectorAll('script[src]')) {
      const src = new URL(script.getAttribute('src'), page);
      const allowed = src.protocol === 'https:' && (own.some((d) => src.hostname === d || src.hostname.endsWith(`.${d}`)) || runtime.hostAllowed(parties, src.hostname));
      if (!allowed) {
        this.requests.push({ method: 'GET', url: src.href, headers: {}, body: null, status: 0, blocked: 'third_party', initiator: 'page' });
        continue;
      }
      const asked = { method: 'GET', url: src.href, headers: {} };
      const served = (this.answer && this.answer(asked, this)) || this.site.respond(asked);
      this.requests.push({ method: 'GET', url: src.href, headers: {}, body: null, status: served.status, initiator: 'page' });
      if (served.status === 200) vm.runInContext(decoder.decode(served.body), context, { filename: src.href });
    }
    for (const fn of loads) fn();
    return this.window;
  }

  /** The page's `fetch`: the same network layer, answered as a browser's Response. */
  async pageFetch(url, init) {
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = init.body === undefined ? undefined : new TextEncoder().encode(init.body);
    const answer = this.send({ method: init.method || 'GET', url: String(url), headers, body }, 'page');
    const text = decoder.decode(answer.body);
    return { status: answer.status, ok: answer.status >= 200 && answer.status < 300, url: answer.url, text: async () => text, json: async () => JSON.parse(text) };
  }

  /** `ctx.page.run`: the function of `source` called with `args` in the page. */
  async pageRun(source, args) {
    const context = this.boot();
    const [code, placed] = pageScript(source, this.code.source, this.code.file);
    const fn = vm.runInContext(code, context, placed);
    const value = await fn(...args);
    return JSON.parse(JSON.stringify(value === undefined ? null : value));
  }

  /** The network layer: blocks what the guard blocks, else the site answers. */
  send(request, initiator) {
    const url = new URL(request.url);
    const log = (status, blocked) => this.requests.push({ method: request.method, url: request.url, headers: request.headers, body: request.body === undefined ? null : decoder.decode(request.body), status, ...(blocked ? { blocked } : {}), ...(initiator ? { initiator } : {}), ...(request.navigation ? { navigation: true } : {}) });
    if (!runtime.hostAllowed(this.manifest.hosts, url.hostname)) {
      log(0, 'host');
      throw new TypeError(`network: ${url.hostname} is blocked`);
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && runtime.findWrite(runtime.writeRules(this.manifest), url) === undefined) {
      log(0, 'write');
      throw new TypeError(`network: ${request.method} ${url.origin}${url.pathname} is blocked`);
    }
    const served = (this.answer && this.answer(request, this)) || this.site.respond(request);
    log(served.status);
    return { status: served.status, url: request.url, headers: { 'content-type': served.mediaType, ...served.headers }, body: served.body };
  }
}

/**
 * A page function's source as a script of adapter.js (as harness-x3c has
 * it): the rest of the file blanked, the function where it is, assigned on
 * the first line, so its lines are adapter.js's.
 */
function pageScript(source, adapterSource, file) {
  const fn = source.slice(1, -1);
  const at = adapterSource.indexOf(fn);
  if (at < 0) throw new Error('the page function isn\'t in adapter.js');
  // The assignment over the file's first line, blanked: every line keeps its number.
  const lead = 'globalThis.__ilcontoPageFunction=';
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  const before = blank(adapterSource.slice(0, at));
  if (before.indexOf('\n') < lead.length) throw new Error('adapter.js\'s first line is too short to place a page function');
  return [`${lead}${before.slice(lead.length)}${fn}${blank(adapterSource.slice(at + fn.length))};globalThis.__ilcontoPageFunction`, { filename: file }];
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** An adapter's folder: its manifest, source, setup (pages resolved), site and canaries. */
export function adapter(id) {
  const dir = path.join(ADAPTERS, id);
  const setup = readJson(path.join(dir, 'harness.json'));
  const pages = path.resolve(dir, setup.pages);
  return {
    dir,
    file: path.join(dir, 'adapter.js'),
    raw: readJson(path.join(dir, 'adapter.json')),
    manifest: runtime.readManifest(readJson(path.join(dir, 'adapter.json'))),
    source: fs.readFileSync(path.join(dir, 'adapter.js'), 'utf8'),
    setup: { ...setup, pages },
    site: new Site(pages),
    canaries: readJson(path.join(pages, 'canaries.json')),
    expected: readJson(path.join(dir, 'expected.json')),
  };
}

/**
 * Runs adapter `a` (from `adapter`) on `site` (its own by default), with
 * `since` and `today` from its harness.json unless given, `page` changes to
 * its setup, `answer` (see FakeBrowser), and `known`, what Il Conto
 * already has (`ctx.known`'s answer; nothing without), or `knows`, the
 * Host's `known` itself (runner/host.js's over a run of the runner's, so the
 * answer is the runner's mapping of Il Conto's), and `extension`,
 * the run's `ctx.extension` (what the extension's realm adds: `wait`,
 * `kept`, `keep`; absent without it, as in Il Conto's harness). Answers the report.
 */
export async function run(a, { site = a.site, since = a.setup.since, today = a.setup.today, page = {}, answer, known, knows, extension } = {}) {
  const run = runtime.loadAdapter((defineAdapter) => {
    // DOMParser as the extension's realm gives it (runner/scope.js), from linkedom as Il Conto's harness has it.
    const context = vm.createContext({ defineAdapter, DOMParser, URL, URLSearchParams, TextEncoder, TextDecoder });
    if (today !== undefined) context.Date = fixedDate(vm.runInContext('Date', context), Date.parse(`${today}T12:00:00Z`));
    new vm.Script(a.source, { filename: a.file }).runInContext(context);
  });
  const browser = new FakeBrowser(site, a.manifest, { ...a.setup.page, ...page }, answer, { file: a.file, source: a.source });
  // What Il Conto already has (its `GET /api/v1/import/known`'s answer, Il Conto's ADR-1283), as Il Conto's harness takes it: none without.
  if (known !== undefined) {
    browser.asked = [];
    browser.known = { get: async (kinds) => {
      browser.asked.push(kinds);
      return known;
    } };
  }
  if (knows !== undefined) browser.known = knows;
  const withExtension = extension === undefined ? run : (ctx) => run({ ...ctx, extension });
  const result = await runtime.runAdapter(a.manifest, withExtension, browser, since === undefined || since === null ? {} : { since });
  return {
    result: JSON.parse(JSON.stringify(result)),
    outputs: JSON.parse(JSON.stringify(browser.outputs)),
    files: browser.files,
    progress: JSON.parse(JSON.stringify(browser.progressed)),
    logs: browser.logs,
    requests: browser.requests,
    browser,
  };
}

/** What expected.json holds of a run. */
export const expectedOf = (report) => ({ result: report.result, outputs: report.outputs, files: report.files });

/** `"2316.45"` as a page groups it, `"2,316.45"`. */
const grouped = (amount) => {
  const [whole, cents] = amount.split('.');
  const digits = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return cents === undefined ? digits : `${digits}.${cents}`;
};

/**
 * The canaries `text` holds: of `kinds` (canaries.json's keys; amounts also
 * grouped as a page shows them), all of them by default.
 */
export function canariesIn(canaries, text, kinds = Object.keys(canaries)) {
  const needles = kinds.flatMap((k) => (k === 'amounts' ? canaries[k].flatMap((a) => [a, grouped(a)]) : canaries[k] || []));
  return [...new Set(needles)].filter((n) => text.includes(n));
}

const luhn = (digits) => [...digits].reverse().reduce((sum, c, i) => {
  const d = Number(c) * (i % 2 === 1 ? 2 : 1);
  return sum + (d > 9 ? d - 9 : d);
}, 0) % 10 === 0;

/**
 * Whether `text` holds a card number as Il Conto's receipts import finds
 * one (crates/receipt-files, `has_card_number`): 13 to 19 digits passing the
 * check digit, in one group or in groups split by single spaces or dashes.
 */
export function hasCardNumber(text) {
  for (const run of text.match(/\d+(?:[ -]\d+)*/g) || []) {
    const groups = run.split(/[ -]/);
    for (let start = 0; start < groups.length; start++) {
      let digits = '';
      for (const group of groups.slice(start)) {
        digits += group;
        if (digits.length > 19) break;
        if (digits.length >= 13 && luhn(digits)) return true;
      }
    }
  }
  return false;
}

/** Every string of `value` but its barcodes (`gtin`, `gtins`), which the import doesn't scan. */
export function scanned(value, key = null) {
  if (key === 'gtin' || key === 'gtins') return [];
  if (typeof value === 'string') return [value];
  if (typeof value === 'number') return [String(value)];
  if (Array.isArray(value)) return value.flatMap((v) => scanned(v));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => scanned(v, k));
  return [];
}

export { runtime };
