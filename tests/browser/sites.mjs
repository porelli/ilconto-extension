// SPDX-License-Identifier: AGPL-3.0-or-later
// The synthetic sites the browser tests load (ADR-1002): Il Conto's saved
// pages (tests/fixtures/ilconto, a site.json per site, read as Il Conto's
// harness reads them, adapters/harness/src/site.ts), served over HTTPS
// behind a local proxy that answers only *.example hosts (and *.test), the
// current site's own hosts (a bundled adapter's site has them), and the hosts
// a test names in `state.hosts` (a bundled adapter's own, for its synthetic
// pages: answered here like the others, never reached). Each browser runs
// with this proxy and accepts its throwaway certificate; nothing leaves the
// machine. Every request that reaches a site is logged, so a test can tell a
// request the guard blocked (never logged) from one the site answered. A
// route marked `navigation` (the extension's own adapters' pages, Il Conto's
// ADR-1228) answers only a page's navigation, as the browser marks it
// (`Sec-Fetch-Mode: navigate`), before any route that isn't; a fetch never
// gets it.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const MEDIA_TYPES = {
  html: 'text/html', json: 'application/json', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml',
  csv: 'text/csv', ofx: 'application/x-ofx', pdf: 'application/pdf',
};

export const mediaType = (file) => MEDIA_TYPES[file.split('.').pop().toLowerCase()] || 'application/octet-stream';

function pointer(value, at) {
  return at.split('/').slice(1).map((p) => p.replaceAll('~1', '/').replaceAll('~0', '~'))
    .reduce((v, key) => (v !== null && typeof v === 'object' ? v[key] : undefined), value);
}

/**
 * A request's body as a route's `match` reads it: JSON, else a form's fields
 * (so a route matches a form's field as `/<name>`, as the extension's own
 * adapters' synthetic pages need; Il Conto's sites send only JSON).
 */
function parsed(body) {
  try {
    return JSON.parse(body);
  } catch {
    return typeof body === 'string' && /^[^=&]+=[^&]*(&[^=&]+=[^&]*)*$/.test(body)
      ? Object.fromEntries(new URLSearchParams(body)) : undefined;
  }
}

/** A site's saved pages (a folder with its site.json), as Il Conto's harness serves them. */
export class Site {
  constructor(dir, routes) {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'site.json'), 'utf8'));
    this.dir = dir;
    this.pageToken = raw.page_token;
    this.notFound = raw.not_found;
    this.routes = routes || raw.routes.map((r) => ({ method: r.method, url: new URL(r.url), match: r.match || {}, file: r.file, bearer: r.bearer === true, navigation: r.navigation === true }));
  }

  /** The names of the variants in `changed/`. */
  changes() {
    const dir = path.join(this.dir, 'changed');
    return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
  }

  /** The site with `changed/<change>` served in place of its page. */
  withChange(change) {
    const parts = /^(.+)\.[^.]+\.([^.]+)$/.exec(change);
    const base = parts && `${parts[1]}.${parts[2]}`;
    if (!base || !this.routes.some((r) => r.file === base)) throw new Error(`no page has the variant ${change}`);
    return new Site(this.dir, this.routes.map((r) => (r.file === base ? { ...r, file: `changed/${change}` } : r)));
  }

  hosts() {
    return [...new Set(this.routes.map((r) => r.url.hostname))];
  }

  /** What the site answers `method url` with `body` and `authorization`, a page's navigation when `navigation`. */
  respond(method, url, body, authorization, navigation = false) {
    const json = parsed(body);
    const fits = (r) => r.method === method && r.url.protocol === url.protocol
      && r.url.hostname === url.hostname && r.url.pathname === url.pathname && r.url.search === url.search
      && Object.entries(r.match).every(([at, want]) => pointer(json, at) === want);
    const route = (navigation ? this.routes.find((r) => r.navigation && fits(r)) : undefined) || this.routes.find((r) => !r.navigation && fits(r));
    if (!route) return this.serve(404, this.notFound);
    if (route.bearer && authorization !== `Bearer ${this.pageToken && this.pageToken.value}`) {
      return { status: 401, type: 'text/plain', body: Buffer.alloc(0) };
    }
    return this.serve(200, route.file);
  }

  serve(status, file) {
    return { status, type: mediaType(file), body: fs.readFileSync(path.join(this.dir, file)) };
  }

  /** What the page holds in its storage and its cookies (`cookies`, Il Conto's ADR-1246), as the harness gives it. */
  storage(setup = {}) {
    const local = { ...(setup.local_storage || {}) };
    const session = { ...(setup.session_storage || {}) };
    const cookies = { ...(setup.cookies || {}) };
    const token = this.pageToken;
    if (token) {
      const value = token.field
        ? JSON.stringify(token.field.split('.').reverse().reduce((inner, key) => ({ [key]: inner }), token.value))
        : token.value;
      if (token.from === 'local-storage') local[token.name] = value;
      if (token.from === 'session-storage') session[token.name] = value;
    }
    return { local, session, cookies };
  }
}

/**
 * Several sites at once, each answering its own hosts (Export all runs one
 * after the other, each on its own site).
 */
export class Sites {
  constructor(sites) {
    this.sites = sites;
  }

  hosts() {
    return this.sites.flatMap((s) => s.hosts());
  }

  respond(method, url, body, authorization, navigation = false) {
    const site = this.sites.find((s) => s.hosts().includes(url.hostname));
    return site ? site.respond(method, url, body, authorization, navigation) : { status: 404, type: 'text/plain', body: Buffer.from('no site') };
  }
}

function certificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-ext-tls-'));
  // An organisation in its subject, as a bank's OV certificate names one (Firefox shows it, ADR-1002 decision 17).
  fs.writeFileSync(path.join(dir, 'openssl.cnf'), '[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=example\nO=Il Conto Test Sites\n');
  execFileSync('openssl', ['req', '-config', path.join(dir, 'openssl.cnf'), '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '2', '-subj', '/CN=example/O=Il Conto Test Sites'], { stdio: 'ignore' });
  const pair = { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) };
  fs.rmSync(dir, { recursive: true, force: true });
  return pair;
}

/**
 * Starts the sites: `serve` is the current Site (settable), `extra(req)`
 * answers test-only pages first. Answers `{proxyPort, log, set(site), extra, close}`.
 */
export async function startSites() {
  const log = [];
  // `refused`: hosts the proxy refuses as a person's network can (a proxy, a firewall), whatever they are.
  // `handlers`: a host a test answers itself (`(req, body, url)` to an answer), such as a stand-in GitHub API.
  // A page's or a handler's answer may be a promise: the request waits for it (a test holding a run's step).
  const state = { site: null, pages: new Map(), handlers: new Map(), csp: null, cors: true, hosts: new Set(), loopback: new Set(), refused: new Set() };
  const server = https.createServer(certificate(), (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = new URL(`https://${req.headers.host}${req.url}`);
      log.push({ method: req.method, url: url.href, headers: req.headers, body });
      const headers = {};
      if (state.cors && req.headers.origin) {
        headers['access-control-allow-origin'] = req.headers.origin;
        headers['access-control-allow-credentials'] = 'true';
        headers['access-control-allow-headers'] = req.headers['access-control-request-headers'] || '*';
        headers['access-control-allow-methods'] = 'GET, POST, PATCH, OPTIONS';
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, headers);
        res.end();
        return;
      }
      const page = state.pages.get(url.href);
      const handler = state.handlers.get(url.hostname);
      let answer;
      if (handler) answer = await handler(req, body, url);
      else if (page) answer = await (typeof page === 'function' ? page(req, body) : page);
      else if (state.site) answer = state.site.respond(req.method, url, body, req.headers.authorization, req.headers['sec-fetch-mode'] === 'navigate');
      else answer = { status: 404, type: 'text/plain', body: Buffer.from('no site') };
      headers['content-type'] = answer.type;
      Object.assign(headers, answer.headers || {});
      if (state.csp && answer.type === 'text/html') headers['content-security-policy'] = state.csp;
      let out = answer.body;
      const inject = state.inject && answer.type === 'text/html' && state.inject(url);
      if (inject) out = Buffer.from(String(out).replace('<head>', `<head>${inject}`));
      res.writeHead(answer.status, headers);
      res.end(out);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const proxy = http.createServer((req, res) => {
    log.push({ method: req.method, url: req.url, proxied: true });
    // A test's Il Conto on this computer (state.loopback: its ports, on
    // 127.0.0.1, also asked for as [::1]), which Firefox sends through the
    // proxy too; nothing else.
    const to = /^http:\/\/(?:127\.0\.0\.1|\[::1\]):(\d+)\//.exec(req.url);
    if (to && state.loopback.has(Number(to[1]))) {
      const upstream = http.request({ host: '127.0.0.1', port: Number(to[1]), method: req.method, path: req.url.slice(to[0].length - 1), headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      });
      upstream.on('error', () => res.destroy());
      req.pipe(upstream);
      return;
    }
    res.writeHead(403);
    res.end();
  });
  const sockets = new Set();
  proxy.on('connect', (req, socket, head) => {
    const host = req.url.split(':')[0];
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    // A browser may reset a connection the proxy refuses (Chromium's own
    // services): handled from the start, so a reset is never an uncaught error.
    let upstream = null;
    socket.on('error', () => upstream?.destroy());
    log.push({ connect: host });
    // A bundled adapter's synthetic site answers at its institution's own
    // hosts (tests/browser/bundled*.e2e.mjs), here only: nothing is ever
    // forwarded, so no request reaches the real site.
    const served = (state.site !== null && state.site.hosts().includes(host)) || (state.hosts !== null && state.hosts.has(host));
    if (state.refused.has(host) || (!host.endsWith('.example') && !host.endsWith('.test') && !served)) {
      log.push({ refused: req.url });
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    upstream = net.connect(port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    sockets.add(upstream);
    upstream.on('close', () => sockets.delete(upstream));
    upstream.on('error', () => socket.destroy());
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  return {
    proxyPort: proxy.address().port,
    log,
    state,
    /** Requests that reached `host` since `from` (an index of the log). */
    reached: (host, from = 0) => log.slice(from).filter((e) => e.url && !e.proxied && new URL(e.url).hostname === host),
    close: async () => {
      for (const s of sockets) s.destroy();
      await Promise.all([new Promise((r) => server.close(r)), new Promise((r) => proxy.close(r))]);
    },
  };
}
