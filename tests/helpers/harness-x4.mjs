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
// a bearer `Authorization`.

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
  try {
    return JSON.parse(decoder.decode(body));
  } catch {
    return undefined;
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
      method: r.method, url: new URL(r.url), match: r.match || {}, file: r.file, bearer: r.bearer === true, headers: r.headers || {},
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

  /** What the site answers `request`: its file, `401` without its token, else its `404` page. */
  respond(request) {
    const url = new URL(request.url);
    const json = parsed(request.body);
    const route = this.routes.find((r) => r.method === request.method && r.url.protocol === url.protocol
      && r.url.hostname === url.hostname && r.url.pathname === url.pathname && r.url.search === url.search
      && Object.entries(r.match).every(([at, want]) => pointer(json, at) === want));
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
 * The fake browser, the runtime's `Host`. `answer(request)` (a test's) may
 * answer a request before the site does; `local` is the page's storage, which
 * a test may change while the run goes on.
 */
export class FakeBrowser {
  constructor(site, manifest, page, answer) {
    this.site = site;
    this.manifest = manifest;
    this.answer = answer;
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
    this.page = { run: async () => { throw new Error('the harness runs no page code'); } };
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

  /** The network layer: blocks what the guard blocks, else the site answers. */
  send(request) {
    const url = new URL(request.url);
    const log = (status, blocked) => this.requests.push({ method: request.method, url: request.url, headers: request.headers, body: request.body === undefined ? null : decoder.decode(request.body), status, ...(blocked ? { blocked } : {}) });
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
    return { status: served.status, url: request.url, headers: { 'content-type': served.mediaType }, body: served.body };
  }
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
 * its setup, and `answer` (see FakeBrowser). Answers the report.
 */
export async function run(a, { site = a.site, since = a.setup.since, today = a.setup.today, page = {}, answer } = {}) {
  const run = runtime.loadAdapter((defineAdapter) => {
    // DOMParser as the extension's realm gives it (runner/scope.js), from linkedom as Il Conto's harness has it.
    const context = vm.createContext({ defineAdapter, DOMParser, URL, URLSearchParams, TextEncoder, TextDecoder });
    if (today !== undefined) context.Date = fixedDate(vm.runInContext('Date', context), Date.parse(`${today}T12:00:00Z`));
    new vm.Script(a.source, { filename: a.file }).runInContext(context);
  });
  const browser = new FakeBrowser(site, a.manifest, { ...a.setup.page, ...page }, answer);
  const result = await runtime.runAdapter(a.manifest, run, browser, since === undefined || since === null ? {} : { since });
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
