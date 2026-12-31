// SPDX-License-Identifier: AGPL-3.0-or-later
// The Il Conto the export tests send to, on this computer (loopback only):
// - `fakeIlConto()`: a small stand-in speaking Il Conto's device grant and
//   import API as Il Conto's OpenAPI document has them (with the network
//   reports of ADR-1031: a batch's and the grants' field, a source run's
//   PUT), which records every request (so a test sees exactly what the
//   extension sent, and that no cookie went with it), and keeps one grant
//   per installation of the extension as Il Conto does (2026-11-28): a link
//   names its installation (`installation_id`, `installation_name`), a
//   second installation's link makes a second grant, the same
//   installation's link again replaces its own (its tokens revoked), each
//   grant's refresh token rotating on its own;
// - `realIlConto(bin)`: Il Conto's own release binary (ILCONTO_BIN), on a
//   fresh data directory (SQLite), set up through its first-run API, the
//   way Il Conto's own end-to-end tests start it (web/e2e/support/server.ts);
//   it also answers its data directory and an upload with the first user's
//   session.
// The stand-in also speaks the adapter builds' endpoint (Il Conto's ADR-1135,
// the AI adapters' contract): a token without `adapters:build` is refused
// `missing_scope` as Il Conto's core refuses it, and each step is answered
// by a scripted stand-in model (`model`, never a real provider), every body
// sent kept (`builds`) for the tests' canary sweeps.
// It also answers what it already has of an adapter's stores (Il Conto's
// ADR-1283, `GET /api/v1/import/known`): what a test set (`known`), nothing
// by default; and, once a test sets them (`institutions`), the institutions
// the person has accounts with (Il Conto's ADR-1352,
// `GET /api/v1/import/institutions`, each with its accounts' own days when
// the test lists them), else 404 as an Il Conto from before it;
// and, once a test sets them (`adapters`), the person's adapters (Il Conto's
// ADR-1353): those that brought data, kept as the extension says, and those
// stopped, else 404 for each of those routes too.
// Its side of Il Conto's ADR-1391 (the extension's runs as they ran) as
// Il Conto has it: each part only once its capability is listed (a review
// batch's `started_at`, `ended_at` and `accounts` refused as unknown fields
// before, `POST /api/v1/import/source-runs` 404), every answer with its
// `review_path`, a run report checked as Il Conto checks it (an outcome of
// the common ones, codes only, accounts with an id or a label, at most
// 1,000), and a receipts upload's times kept in its query.
// Both answer { url, approve(userCode), close() }; synthetic data only.

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const read = (req) => new Promise((resolve) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
});

/** The stand-in: device grant, token refresh and revocation, review batches, grants, receipts. */
export async function fakeIlConto() {
  const requests = [];
  const devices = new Map();
  /** The grants, by id: { id, installation_id, installation_name, live }. */
  const grants = new Map();
  /** Each live token's grant. */
  const tokens = { access: new Map(), refresh: new Map() };
  let n = 0;
  let base = '';
  // What it takes beyond the oldest shape (Il Conto's `GET /api/v1/version`), as today's Il Conto
  // lists it; `null`, a server from before the list, which refuses a provenance field it doesn't know.
  const shape = { capabilities: ['import.provenance.countries', 'network.blocked_writes', 'network.own_files'] };
  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  /** The import routes that fail (as an Il Conto that is down answers 503) until a test lets them work again. */
  const failing = new Set();
  /** The import routes that answer only once a test lets them (path: a promise), as an Il Conto importing slowly. */
  const holding = new Map();
  /** What it already has (`GET /api/v1/import/known`'s answer): none until a test says. */
  const has = { receipts: [], item_details: [] };
  /** The institutions the person has accounts with (`[{domain, last_day, accounts}]`), or null: no such route (an older Il Conto). */
  let institutions = null;
  /** The person's adapters (`{used, stopped}`), or null: no such routes (an older Il Conto). */
  let mine = null;
  /** Whether a review batch's records land in mapped accounts (inserted, ADR-1005 decision 15's rows it took), else held for the mapping. */
  let mapped = false;
  /** Each access token's scope. */
  const scopes = new Map();
  /** The builds: what each request sent, and the scripted model's answers, in order. */
  const builds = { started: [], steps: [], ended: [], model: [], open: new Set() };
  const issue = (grant) => {
    n += 1;
    const pair = { access_token: `ilca_fake${n}`, refresh_token: `ilcr_fake${n}`, token_type: 'Bearer', expires_in: 3600, scope: grant.scope || 'import:write' };
    scopes.set(pair.access_token, pair.scope);
    tokens.access.set(pair.access_token, grant.id);
    tokens.refresh.set(pair.refresh_token, grant.id);
    return pair;
  };
  /** Grant `id` revoked: its tokens no longer work. */
  const revoke = (id) => {
    grants.get(id).live = false;
    for (const kind of [tokens.access, tokens.refresh]) for (const [t, g] of kind) if (g === id) kind.delete(t);
  };
  /** A device approved: a new grant, replacing its installation's live one. */
  const grantFor = (device) => {
    if (device.installation_id) {
      for (const g of grants.values()) if (g.live && g.installation_id === device.installation_id) revoke(g.id);
    }
    const grant = { id: `grant-${grants.size + 1}`, installation_id: device.installation_id || null, installation_name: device.installation_name || null, live: true, scope: device.scope };
    grants.set(grant.id, grant);
    return grant;
  };
  const server = http.createServer(async (req, res) => {
    const body = await read(req);
    const url = new URL(req.url, base);
    const form = req.headers['content-type'] === 'application/x-www-form-urlencoded' ? Object.fromEntries(new URLSearchParams(body)) : null;
    const entry = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body, form };
    requests.push(entry);
    if (req.method === 'POST' && url.pathname === '/oauth/device_authorization') {
      if (form.client_id !== 'ilconto-extension' || !['import:write', 'import:write adapters:build'].includes(form.scope)) return json(res, 400, { error: 'invalid_request' });
      const made = requests.filter((r) => r.path === '/oauth/device_authorization').length;
      const device = { device_code: `dc-${made}`, user_code: `BCDF-GH${made + 10}`, approved: false, installation_id: form.installation_id, installation_name: form.installation_name, scope: form.scope };
      devices.set(device.device_code, device);
      // Its pages at the address it was asked at (127.0.0.1, or [::1] through the proxy).
      const at = `http://${req.headers.host}`;
      return json(res, 200, {
        device_code: device.device_code, user_code: device.user_code, verification_uri: `${at}/oauth/device`,
        verification_uri_complete: `${at}/oauth/device?user_code=${device.user_code}`, expires_in: 600, interval: 1,
      });
    }
    if (req.method === 'GET' && url.pathname === '/oauth/device') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<!doctype html><title>Approve a device</title>');
    }
    if (req.method === 'POST' && url.pathname === '/oauth/token') {
      if (form.grant_type === 'urn:ietf:params:oauth:grant-type:device_code') {
        const device = devices.get(form.device_code);
        if (!device) return json(res, 400, { error: 'invalid_grant' });
        if (!device.approved) return json(res, 400, { error: 'authorization_pending' });
        devices.delete(form.device_code);
        return json(res, 200, issue(grantFor(device)));
      }
      if (form.grant_type === 'refresh_token' && tokens.refresh.has(form.refresh_token)) {
        const grant = grants.get(tokens.refresh.get(form.refresh_token));
        tokens.refresh.delete(form.refresh_token);
        return json(res, 200, issue(grant));
      }
      return json(res, 400, { error: 'invalid_grant' });
    }
    if (req.method === 'POST' && url.pathname === '/oauth/revoke') {
      // Revoking a refresh token revokes its grant, as Il Conto does.
      if (tokens.refresh.has(form.token)) revoke(tokens.refresh.get(form.token));
      return json(res, 200, {});
    }
    // What it already has of an adapter's stores (Il Conto's ADR-1283): the test's answer, of the stores asked, with a token only.
    if (req.method === 'GET' && url.pathname === '/api/v1/import/known') {
      const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (!tokens.access.has(bearer)) return json(res, 401, { error: 'unauthorized', message: 'sign in' });
      entry.grant = tokens.access.get(bearer);
      const stores = (url.searchParams.get('stores') || '').split(',').filter(Boolean);
      const kinds = (url.searchParams.get('kinds') || '').split(',');
      const of = (list) => list.filter((x) => stores.includes(x.store));
      return json(res, 200, {
        stores,
        receipts: kinds.includes('receipts') ? of(has.receipts) : [],
        item_details: kinds.includes('item_details') ? of(has.item_details) : [],
        receipts_truncated: false,
        item_details_truncated: false,
      });
    }
    // The institutions asked about that the person has accounts with (Il Conto's ADR-1352): the test's, of the domains asked.
    if (req.method === 'GET' && url.pathname === '/api/v1/import/institutions') {
      if (institutions === null) return json(res, 404, { error: 'not_found' });
      const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (!tokens.access.has(bearer)) return json(res, 401, { error: 'unauthorized', message: 'sign in' });
      const asked = (url.searchParams.get('institutions') || '').split(',').map((i) => i.split('=')[0]);
      return json(res, 200, institutions.filter((i) => asked.includes(i.domain)));
    }
    // The person's adapters (Il Conto's ADR-1353): read, a use kept (today, per id and package), a suggestion stopped and back.
    if (url.pathname.startsWith('/api/v1/import/adapters')) {
      if (mine === null) return json(res, 404, { error: 'not_found' });
      const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (!tokens.access.has(bearer)) return json(res, 401, { error: 'unauthorized', message: 'sign in' });
      const stopped = url.pathname.match(/^\/api\/v1\/import\/adapters\/stopped\/([^/]+)$/);
      if (req.method === 'GET' && url.pathname === '/api/v1/import/adapters') return json(res, 200, mine);
      if (req.method === 'POST' && url.pathname === '/api/v1/import/adapters/used') {
        const value = JSON.parse(body);
        entry.json = value;
        const kept = { ...value, last_used: new Date().toISOString().slice(0, 10) };
        mine.used = [kept, ...mine.used.filter((u) => u.adapter_id !== value.adapter_id || u.package_sha256 !== value.package_sha256)];
        return json(res, 200, kept);
      }
      if (req.method === 'PUT' && stopped) {
        const id = decodeURIComponent(stopped[1]);
        if (!mine.stopped.some((x) => x.adapter_id === id)) mine.stopped.unshift({ adapter_id: id, stopped_at: new Date().toISOString() });
        return json(res, 200, mine.stopped.find((x) => x.adapter_id === id));
      }
      if (req.method === 'DELETE' && stopped) {
        const id = decodeURIComponent(stopped[1]);
        if (!mine.stopped.some((x) => x.adapter_id === id)) return json(res, 404, { error: 'not_found', message: 'stopped suggestion' });
        mine.stopped = mine.stopped.filter((x) => x.adapter_id !== id);
        res.writeHead(204);
        return res.end();
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/version') {
      return json(res, 200, shape.capabilities === null ? { build: null } : { build: null, capabilities: shape.capabilities });
    }
    if (url.pathname.startsWith('/api/v1/adapter-builds')) {
      const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (!tokens.access.has(bearer)) return json(res, 401, { error: 'unauthenticated', message: 'sign in' });
      // As Il Conto's core refuses a token without the route's scope.
      if (!String(scopes.get(bearer)).split(' ').includes('adapters:build')) return json(res, 403, { error: 'forbidden', code: 'missing_scope', message: 'this token may not build adapters' });
      const value = body ? JSON.parse(body) : null;
      entry.json = value;
      if (req.method === 'POST' && url.pathname === '/api/v1/adapter-builds') {
        if (builds.open.size > 0) return json(res, 409, { error: 'busy' });
        const id = `00000000-0000-4000-9000-${String(builds.started.length + 1).padStart(12, '0')}`;
        builds.started.push(value);
        builds.open.add(id);
        return json(res, 201, { id, engine: { engine: 'stand-in', model: 'scripted', local: true }, needs_confirmation: false, steps_left: 12 });
      }
      const step = /^\/api\/v1\/adapter-builds\/([0-9a-f-]+)\/steps$/.exec(url.pathname);
      if (req.method === 'POST' && step) {
        if (!builds.open.has(step[1])) return json(res, 404, { error: 'no_build' });
        builds.steps.push(value);
        const next = builds.model.shift();
        const answered = typeof next === 'function' ? next(value) : next;
        if (answered === undefined) return json(res, 200, { step: builds.steps.length, steps_left: 12 - builds.steps.length, answer: { kind: 'give_up', why: 'the stand-in has no more answers' } });
        if (Array.isArray(answered)) return json(res, answered[0], answered[1]);
        return json(res, 200, { step: builds.steps.length, steps_left: 12 - builds.steps.length, engine: { engine: 'stand-in', model: 'scripted', local: true }, answer: answered });
      }
      const end = /^\/api\/v1\/adapter-builds\/([0-9a-f-]+)$/.exec(url.pathname);
      if (req.method === 'DELETE' && end) {
        builds.ended.push(end[1]);
        builds.open.delete(end[1]);
        res.writeHead(204);
        return res.end();
      }
    }
    if (url.pathname.startsWith('/api/v1/import/') || url.pathname.startsWith('/api/v1/source-runs/')) {
      const bearer = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (!tokens.access.has(bearer)) return json(res, 401, { error: 'unauthorized', message: 'sign in' });
      if (failing.has(url.pathname)) return json(res, 503, { error: 'internal', message: 'synthetic outage' });
      if (holding.has(url.pathname)) await holding.get(url.pathname);
      const value = JSON.parse(body);
      entry.json = value;
      entry.grant = tokens.access.get(bearer);
      // As Il Conto refuses a field it doesn't know (deny_unknown_fields), and the whole body with it.
      const known = ['adapter_id', 'adapter_name', 'adapter_version', 'review', ...(shape.capabilities !== null && shape.capabilities.includes('import.provenance.countries') ? ['countries'] : [])];
      const unknown = value && value.provenance ? Object.keys(value.provenance).find((k) => !known.includes(k)) : undefined;
      if (unknown !== undefined) return json(res, 400, { code: 'invalid_body', message: `unknown field \`${unknown}\`, expected one of ${known.join(', ')}` });
      // An Il Conto without `network.own_files` doesn't know the kind: it refused the whole body over it (live, 2026-11-29).
      const kinds = value && value.network_report ? [...value.network_report.contacted, ...value.network_report.blocked].map((h) => h.what.kind) : [];
      if (kinds.includes('own_files') && !(shape.capabilities !== null && shape.capabilities.includes('network.own_files'))) {
        return json(res, 400, { code: 'invalid_body', message: 'unknown variant `own_files`, expected one of `known`, `host_purpose`, `institution`, `third_party`, `declared`, `other`' });
      }
      const takes = (c) => shape.capabilities !== null && shape.capabilities.includes(c);
      if (url.pathname === '/api/v1/import/review-batches') {
        // Its fields, as Il Conto's ReviewBatch (deny_unknown_fields): those of ADR-1391 only once it lists them.
        const fields = ['records', 'balances', 'provenance', 'export', 'network_report', 'place', ...(takes('import.run_times') ? ['started_at', 'ended_at'] : []), ...(takes('import.account_names') ? ['accounts'] : [])];
        const odd = Object.keys(value).find((k) => !fields.includes(k));
        if (odd !== undefined) return json(res, 400, { code: 'invalid_body', message: `unknown field \`${odd}\`` });
        if (value.accounts !== undefined && (value.accounts.length > 1000 || value.accounts.some((a) => typeof a.account_id !== 'string' || typeof a.institution_name !== 'string'))) {
          return json(res, 400, { code: 'invalid_body', field: 'accounts', message: 'bad accounts' });
        }
        const held = mapped ? 0 : value.records.length;
        const sourceRun = `00000000-0000-4000-8000-${String(requests.length).padStart(12, '0')}`;
        return json(res, 200, {
          accepted: false,
          summary: { inserted: value.records.length - held, duplicates: 0, attached: 0, replaced: 0, held, invalid: 0, forbidden: 0, review: 0 },
          counts: { new: value.records.length - held, duplicates: 0, refused: 0, unmapped: held, waiting: 0, waiting_because: [] },
          results: value.records.map((_, index) => ({ index, status: mapped ? 'inserted' : 'held' })),
          balances: { kept: value.balances.length, results: value.balances.map((_, index) => ({ index, status: 'kept' })) },
          review_run_id: null,
          run_id: null,
          source_run_id: sourceRun,
          // Held for an account nobody mapped: Account mapping; else the history on its run.
          review_path: held > 0 ? '/imports/accounts' : `/imports?run=${sourceRun}`,
        });
      }
      // A run's report (ADR-1391), checked as Il Conto checks it.
      if (url.pathname === '/api/v1/import/source-runs') {
        if (!takes('import.source_runs')) return json(res, 404, { error: 'not_found' });
        const fields = ['provenance', 'outcome', 'reason', 'export', 'place', 'trigger', 'started_at', 'ended_at', 'since', 'network_report', 'accounts_failed'];
        const odd = Object.keys(value).find((k) => !fields.includes(k));
        if (odd !== undefined) return json(res, 400, { code: 'invalid_body', message: `unknown field \`${odd}\`` });
        const code = (c) => typeof c === 'string' && /^[a-z0-9_]{1,64}$/.test(c);
        const outcomes = ['complete', 'partial', 'signed_out', 'site_changed', 'failed', 'needs_reauth', 'interrupted'];
        if (!value.provenance || !outcomes.includes(value.outcome)) return json(res, 400, { code: 'invalid_body', message: 'a provenance and a common outcome' });
        if (value.reason !== undefined && value.reason !== null && !code(value.reason)) return json(res, 400, { code: 'invalid', field: 'reason', message: 'a code' });
        if (value.trigger !== undefined && !['manual', 'schedule', 'file', 'update_all'].includes(value.trigger)) return json(res, 400, { code: 'invalid_body', message: 'unknown variant' });
        const failed = value.accounts_failed || [];
        if (failed.length > 1000 || failed.some((a) => !code(a.problem) || (!a.account_id && !a.label))) return json(res, 400, { code: 'invalid', field: 'accounts_failed', message: 'bad accounts' });
        const id = value.export || `00000000-0000-4000-9000-${String(requests.length).padStart(12, '0')}`;
        return json(res, 200, { source_run_id: id, review_path: `/imports?run=${id}` });
      }
      if (url.pathname === '/api/v1/import/grants') {
        return json(res, 200, { run_id: `00000000-0000-4000-8000-${String(requests.length).padStart(12, '0')}`, grants_added: new Set(value.rows.map((r) => r.grant_id)).size, grants_updated: 0, tranches_added: value.rows.length, tranches_updated: 0, tranches_unchanged: 0, tranches_missing: 0, invalid: 0, issues: [], unmapped_accounts: 0 });
      }
      if (url.pathname === '/api/v1/import/receipts') {
        const run = `00000000-0000-4000-8000-${String(requests.length).padStart(12, '0')}`;
        // A receipt's document alone (ADR-1454) is kept on the receipt sent before, as Il Conto does: unchanged, its document added.
        const alone = value.receipts.filter((r) => r.document_only).length;
        return json(res, 200, { source: value.source, run_id: run, source_run_id: run, review_path: `/imports?run=${run}`, added: value.receipts.length - alone, updated: 0, unchanged: alone, edited_here: 0, not_yours: 0, held: 0, refused: 0, documents_added: alone, receipts: [] });
      }
      if (req.method === 'PUT' && /^\/api\/v1\/source-runs\/[0-9a-f-]+\/network$/.test(url.pathname)) {
        res.writeHead(204);
        return res.end();
      }
    }
    return json(res, 404, { error: 'not_found' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  return {
    url: base,
    port: server.address().port,
    requests,
    async approve(userCode) {
      const device = [...devices.values()].find((d) => d.user_code === userCode);
      if (!device) throw new Error(`no device waits with ${userCode}`);
      device.approved = true;
    },
    /** The import routes failing now (paths), as an Il Conto that is down. */
    failing,
    /** The import routes answering only once their promise settles (paths), as an Il Conto importing slowly. */
    holding,
    /** Its capabilities: a list, or `null` for a server from before the list. */
    set capabilities(list) {
      shape.capabilities = list;
    },
    /** What it already has of the stores (Il Conto's ADR-1283): `{receipts, item_details}`, each entry with its `store`. */
    set known(answer) {
      has.receipts = answer.receipts || [];
      has.item_details = answer.item_details || [];
    },
    /** Whether review batches' records land in mapped accounts (`inserted`), else held for their mapping (the default). */
    set mapped(on) {
      mapped = on === true;
    },
    /**
     * The institutions the person has accounts with (Il Conto's ADR-1352): `[{domain, last_day, accounts}]`
     * (`accounts`, each `{account_id, last_day}` by the id its source sent, as Il Conto lists them since
     * 2026-12-24; left out, an Il Conto from before them), or `null` for an Il Conto without the route.
     */
    set institutions(answer) {
      institutions = answer;
    },
    /** The person's adapters (Il Conto's ADR-1353): `{used, stopped}` (kept as the extension says), or `null` for an Il Conto without the routes. */
    set adapters(answer) {
      mine = answer === null ? null : { used: [...answer.used], stopped: [...answer.stopped] };
    },
    get adapters() {
      return mine;
    },
    /** The builds' requests and the scripted model's answers to come (`builds.model`). */
    builds,
    /** The grants made, oldest first: { id, installation_id, installation_name, live }. */
    grants: () => [...grants.values()].map((g) => ({ ...g })),
    /** Every access token ends now, as an hour does: the next call refreshes. */
    expire: () => tokens.access.clear(),
    /** The grant the access token sent to `path` last belongs to. */
    grantOf: (p) => {
      const sent = requests.filter((r) => r.path === p && r.json !== undefined).at(-1);
      return sent ? sent.grant : null;
    },
    /** What the extension sent to `path` (a string, or a regular expression), parsed. */
    sent: (p) => requests.filter((r) => (typeof p === 'string' ? r.path === p : p.test(r.path)) && r.json !== undefined).map((r) => r.json),
    /** The requests to `path`, as recorded (with their query). */
    to: (p) => requests.filter((r) => (typeof p === 'string' ? r.path === p : p.test(r.path))),
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

async function freePort() {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

/** The synthetic first user, as Il Conto's end-to-end tests make it. */
const USER = { email: 'ann@example.com', display_name: 'Ann Example', household_name: 'Example household', password: 'correct horse battery staple' };
// The first-run setup's token the server starts with (Il Conto's ADR-1381); an
// Il Conto before it ignores both the setting and the field.
const SETUP_TOKEN = 'synthetic-setup-token-for-tests';
const CSRF = { 'x-requested-with': 'ilconto' };

/** Il Conto's release binary on a fresh data directory, with its first user signed in (`api`). */
export async function realIlConto(bin) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ilconto-ext-e2e-data-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('ILCONTO_')));
  Object.assign(env, {
    ILCONTO_DATA_DIR: dataDir,
    ILCONTO_LISTEN_ADDR: `127.0.0.1:${port}`,
    ILCONTO_PUBLIC_URL: base,
    ILCONTO_LOG_LEVEL: 'warn',
    ILCONTO_SETUP_TOKEN: SETUP_TOKEN,
    // Offline, as Il Conto's own end-to-end servers (web/e2e/support/server.ts):
    // no default catalogue (its ADR-1357, fetched by default from the
    // extension's published one) and no merchant lists, else the server
    // downloads them into the data directory while a test reads it.
    ILCONTO_ADAPTERS__DEFAULT_CATALOGUE: '',
    ILCONTO_ADAPTERS__DEFAULT_CATALOGUE_KEY: '',
    ILCONTO_MERCHANTS__REPOSITORY: '',
    ILCONTO_MERCHANTS__REPOSITORY_KEY: '',
    // Nothing else: Il Conto's defaults reach no market data provider and
    // leave the ECB's rates off, and it refuses settings it no longer has
    // (market_data.enabled is gone).
  });
  const child = spawn(bin, ['serve'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let log = '';
  child.stderr.on('data', (c) => { log += c; });
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`ilconto exited with ${child.exitCode}: ${log.slice(-2000)}`);
    try {
      if ((await fetch(`${base}/health/ready`)).ok) break;
    } catch {
      // Not serving yet.
    }
    if (Date.now() > deadline) throw new Error(`ilconto did not become ready: ${log.slice(-2000)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  const setup = await fetch(`${base}/api/v1/setup`, { method: 'POST', headers: { ...CSRF, 'content-type': 'application/json' }, body: JSON.stringify({ ...USER, setup_token: SETUP_TOKEN }) });
  if (setup.status !== 201) throw new Error(`first-run setup failed: HTTP ${setup.status}`);
  const cookie = setup.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  /** The first user's request, with their session. */
  async function api(method, p, body) {
    const response = await fetch(`${base}${p}`, {
      method,
      headers: { ...CSRF, cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }
  return {
    url: base,
    port,
    api,
    /** Its data directory, for a test that looks at what it kept. */
    dataDir,
    /** `form` (a FormData) posted to `p` with the first user's session: an upload. */
    async upload(p, form) {
      const response = await fetch(`${base}${p}`, { method: 'POST', headers: { ...CSRF, cookie }, body: form });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null };
    },
    async approve(userCode) {
      const decided = await api('POST', '/api/v1/oauth/device/decision', { user_code: userCode, approve: true });
      if (decided.status !== 204) throw new Error(`the device wasn't approved: HTTP ${decided.status} ${JSON.stringify(decided.body)}`);
    },
    async close() {
      child.kill();
      if (child.exitCode === null) await once(child, 'exit');
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
