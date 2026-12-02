// Test helper: a submitted adapter (adapters/<name>, ADR-1183 decision 4) run
// in Node on its synthetic site, as Il Conto's harness runs one
// (adapters/harness) and as the extension's build ran it before it was
// submitted (runner/draft.js): Il Conto's pinned runtime with its guards, the
// adapter's code in the scope the realm page gives it (runner/scope.js), and
// a fake browser answering from its pages (their site.json). A submission
// carries no canaries list of its own (a bundled one's pages/canaries.json):
// its pages are held instead to Il Conto's check_fixture and to the token
// rule publishing holds them to (runner/publishing.js). Loading this locks
// this process's realm (SES), as the runtime locks the realm page: import it
// only from a test file of its own.
// SPDX-License-Identifier: AGPL-3.0-or-later
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import { DOMParser } from 'linkedom';

import { Site } from '../browser/sites.mjs';
import { STREAMS } from './bundled.mjs';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
export const ADAPTERS = path.join(ROOT, 'adapters');

vm.runInThisContext(fs.readFileSync(path.join(ROOT, 'vendor/ilconto/adapter-runtime.js'), 'utf8'));
export const runtime = globalThis.IlContoAdapterRuntime;
const scopes = createRequire(import.meta.url)(path.join(ROOT, 'runner/scope.js'));

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** The submitted adapters' folders (tests/helpers/bundled.mjs). */
export const submitted = () => [...STREAMS.submitted];

/** One adapter's folder (`name` under adapters/, or a folder's path): its manifest, code, setup, site and expectation. */
export function adapter(name) {
  const dir = path.isAbsolute(name) ? name : path.join(ADAPTERS, name);
  const setup = readJson(path.join(dir, 'harness.json'));
  return {
    dir,
    file: path.join(dir, 'adapter.js'),
    manifest: readJson(path.join(dir, 'adapter.json')),
    setup,
    site: new Site(path.join(dir, setup.pages || 'pages')),
    expected: readJson(path.join(dir, 'expected.json')),
  };
}

/**
 * Runs `name` on its synthetic site, as its harness.json says (its page,
 * the headers that page sent, `since`, `now`). Answers the report as
 * expected.json holds it (`result`, `outputs`, `files`) with the requests it
 * made and what it logged.
 */
export async function run(name) {
  const a = adapter(name);
  const sent = a.setup.page.sent_headers || [];
  const now = a.setup.now === undefined ? Date.now() : Date.parse(a.setup.now);
  const { local, session } = a.site.storage(a.setup.page);
  const outputs = {};
  const files = [];
  const logs = [];
  const requests = [];
  const decoder = new TextDecoder();
  const host = {
    network: {
      async fetch(request) {
        const url = new URL(request.url);
        const body = request.body === undefined ? undefined : decoder.decode(request.body);
        requests.push({ method: request.method, url: url.href, headers: { ...request.headers }, body });
        const answer = a.site.respond(request.method, url, body, request.headers.authorization);
        return { status: answer.status, url: url.href, headers: { 'content-type': answer.type }, body: new Uint8Array(answer.body) };
      },
      async captured(header, hosts) {
        const found = sent.filter((h) => h.name === header && hosts.includes(h.host));
        return found.length === 0 ? null : found[found.length - 1].value;
      },
      // A file the adapter downloads, answered by the site as any GET, named by its address's last part.
      async download(request) {
        const url = new URL(request.url);
        requests.push({ method: 'GET', url: url.href, headers: { ...request.headers }, body: undefined, download: true });
        const answer = a.site.respond('GET', url, undefined, request.headers.authorization);
        return { status: answer.status, name: decodeURIComponent(url.pathname.split('/').pop() || 'download'), mediaType: answer.type, bytes: new Uint8Array(answer.body) };
      },
    },
    page: {
      async run() {
        throw new Error('a synthetic site has no page to run code in (ADR-1180, as built)');
      },
      // A page the run's tab opens (Il Conto's ADR-1228): the site's navigation routes first.
      async navigate(url) {
        requests.push({ method: 'GET', url: String(url), headers: {}, body: undefined, navigation: true });
        const answer = a.site.respond('GET', new URL(url), undefined, undefined, true);
        return { status: answer.status, url: String(url), headers: { 'content-type': answer.type }, html: decoder.decode(answer.body) };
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
      async file(file) {
        files.push({ id: file.id, name: file.name, media_type: file.media_type, size: file.size, sha256: crypto.createHash('sha256').update(file.bytes).digest('hex') });
      },
      progress: () => {},
      log: (line) => logs.push(line),
    },
  };
  const manifest = runtime.readManifest(a.manifest);
  const source = fs.readFileSync(a.file, 'utf8');
  const wrapped = vm.compileFunction(
    `with (scope) { return (function () { "use strict"; ${source}\n}).call(undefined); }`,
    ['scope'],
    { filename: a.file },
  );
  const loaded = runtime.loadAdapter((define) => {
    // DOMParser as the extension's realm gives it (runner/scope.js), from linkedom as Il Conto's harness has it.
    const realm = Object.create(globalThis, { Date: { value: scopes.fixedDate(Date, now) }, DOMParser: { value: DOMParser } });
    wrapped(scopes.adapterScope(realm, define, globalThis.harden));
  });
  const since = a.setup.since;
  const result = await runtime.runAdapter(manifest, loaded, host, since === undefined || since === null ? {} : { since });
  return JSON.parse(JSON.stringify({ result, outputs, files, logs, requests }));
}
