// Test helper: a bundled adapter (adapters/<id>) run in Node on its synthetic
// pages, as Il Conto's harness runs one (adapters/harness): Il Conto's pinned
// runtime with its guards, the adapter's code in the scope the realm page
// gives it (runner/scope.js), and a fake browser answering from the pages.
// Loading this locks this process's realm (SES), as the runtime locks the
// realm page: import it only from a test file of its own.
// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import { Site } from '../browser/sites.mjs';
import { STREAMS } from './bundled.mjs';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
export const ADAPTERS = path.join(ROOT, 'adapters');

vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'vendor/ilconto/adapter-runtime.js'), 'utf8'));
export const runtime = globalThis.IlContoAdapterRuntime;
const scopes = createRequire(import.meta.url)(path.join(ROOT, 'runner/scope.js'));
const realm = createRequire(import.meta.url)(path.join(ROOT, 'runner/realm.js'));

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** X-3c's bundled adapters' folders (tests/helpers/bundled.mjs). */
export const bundled = () => [...STREAMS.x3c];

/** One adapter's folder: its manifest, code, fixtures and expectation. */
export function adapter(name) {
  const dir = path.join(ADAPTERS, name);
  const setup = readJson(path.join(dir, 'harness.json'));
  return {
    dir,
    file: path.join(dir, 'adapter.js'),
    manifest: readJson(path.join(dir, 'adapter.json')),
    setup,
    site: new Site(path.join(dir, setup.pages)),
    expected: readJson(path.join(dir, 'expected.json')),
    canaries: readJson(path.join(dir, setup.pages, 'canaries.json')),
  };
}

/**
 * Runs `name` on its fixtures. `site` replaces its pages, `respond(method,
 * url, body, headers)` answers before them (null: the pages answer),
 * `sentHeaders` replaces the headers the page sent, `since` and `now`
 * (milliseconds) the harness's, `html` the page's own HTML (page code reads
 * the start page's by default), `realm` the realm page's watch of what the
 * adapter read (runner/realm.js's fieldNames: a refusal names its field).
 * Answers the report: `{result, outputs, logs, progress, requests}`.
 */
export async function run(name, options = {}) {
  const a = adapter(name);
  const site = options.site || a.site;
  const sent = options.sentHeaders || a.setup.page.sent_headers || [];
  const since = Object.prototype.hasOwnProperty.call(options, 'since') ? options.since : a.setup.since;
  const now = options.now === undefined ? Date.parse(a.setup.now) : options.now;
  const { local, session } = site.storage(a.setup.page);
  const outputs = {};
  const logs = [];
  const progress = [];
  const requests = [];
  const decoder = new TextDecoder();
  const host = {
    network: {
      async fetch(request) {
        const url = new URL(request.url);
        const body = request.body === undefined ? undefined : decoder.decode(request.body);
        requests.push({ method: request.method, url: url.href, headers: { ...request.headers }, body });
        const answer = (options.respond && options.respond(request.method, url, body, request.headers))
          || site.respond(request.method, url, body, request.headers.authorization);
        return { status: answer.status, url: url.href, headers: { 'content-type': answer.type }, body: new Uint8Array(answer.body) };
      },
      // A header the page sent to `path` (its request's path, `/` when
      // harness.json names none), kept where a runner keeps it: under the
      // longest declared capture path, apart per path (ADR-1009).
      async captured(header, hosts, path) {
        const paths = (a.manifest.capabilities && a.manifest.capabilities.capture_header && a.manifest.capabilities.capture_header.paths) || [];
        const found = sent.filter((h) => h.name === header && hosts.includes(h.host)
          && runtime.capturePlace(paths, h.path || '/') === (path === undefined ? '' : path));
        return found.length === 0 ? null : found[found.length - 1].value;
      },
      async download() {
        throw new Error('the harness has no downloads');
      },
    },
    page: {
      // Page code (page_script) in a page of its own: the start page's
      // document, its HTML as the site serves it. The function runs as a
      // script placed where it is in adapter.js, so coverage counts its lines.
      async run(fnSource, args) {
        const html = options.html !== undefined ? options.html
          : site.respond('GET', new URL(a.setup.page.url), undefined).body.toString('utf8');
        // `html` as a list: the page's markup as its app draws it, one look after the other (the last stays).
        const drawn = [html].flat();
        let looks = 0;
        const documentElement = { get outerHTML() { return drawn[Math.min(looks++, drawn.length - 1)]; } };
        const context = vm.createContext({ document: { documentElement }, setTimeout: (fn) => setImmediate(fn) });
        const [code, placed] = pageScript(fnSource, fs.readFileSync(a.file, 'utf8'), a.file);
        const fn = vm.runInContext(code, context, placed);
        const value = await fn(...args);
        return JSON.parse(JSON.stringify(value === undefined ? null : value));
      },
    },
    storage: {
      async get(key) {
        if (Object.prototype.hasOwnProperty.call(local, key)) return local[key];
        return Object.prototype.hasOwnProperty.call(session, key) ? session[key] : null;
      },
    },
    sink: {
      async output(kind, items) {
        (outputs[kind] ||= []).push(...items);
      },
      async file() {},
      progress: (p) => progress.push(p),
      log: (line) => logs.push(line),
    },
  };
  const manifest = runtime.readManifest(a.manifest);
  // The adapter's code compiled as the build wraps it (scripts/build-adapters.mjs),
  // its first line kept the first line, so coverage names its own lines.
  const source = fs.readFileSync(a.file, 'utf8');
  const wrapped = vm.compileFunction(
    `with (scope) { return (function () { "use strict"; ${source}\n}).call(undefined); }`,
    ['scope'],
    { filename: a.file },
  );
  const loaded = runtime.loadAdapter((define) => {
    const realm = Object.create(globalThis, { Date: { value: scopes.fixedDate(Date, now) } });
    wrapped(scopes.adapterScope(realm, define, globalThis.harden));
  });
  const given = since === undefined || since === null ? {} : { since };
  const names = options.realm ? realm.fieldNames(runtime, host, manifest) : null;
  const result = names === null
    ? await runtime.runAdapter(manifest, loaded, host, given)
    : names.amend(await runtime.runAdapter(manifest, names.wrap(loaded), names.host, given));
  return JSON.parse(JSON.stringify({ result, outputs, logs, progress, requests }));
}

/**
 * A page function's source as a script of adapter.js: the rest of the file
 * blanked and the function assigned where it is, so its lines are adapter.js's.
 */
function pageScript(source, adapterSource, file) {
  const fn = source.slice(1, -1);
  const at = adapterSource.indexOf(fn);
  if (at < 0) return [source, {}];
  const blank = adapterSource.replace(/[^\n]/g, ' ');
  const lead = 'globalThis.__ilcontoPageFunction = ';
  const text = (blank.slice(0, at) + fn + blank.slice(at + fn.length)).split('');
  const start = at - lead.length;
  for (let i = 0; i < lead.length; i += 1) text[start + i] = lead[i];
  return [`${text.join('')};globalThis.__ilcontoPageFunction`, { filename: file }];
}

/** A copy of `name`'s pages with `file` answering `replace(json)` instead. */
export function changed(name, file, replace) {
  const a = adapter(name);
  const site = new Site(path.join(a.dir, a.setup.pages));
  const original = site.serve.bind(site);
  site.serve = (status, served) => {
    const answer = original(status, served);
    if (served !== file) return answer;
    const out = replace(JSON.parse(answer.body.toString('utf8')));
    return { ...answer, body: Buffer.from(JSON.stringify(out)) };
  };
  return site;
}
