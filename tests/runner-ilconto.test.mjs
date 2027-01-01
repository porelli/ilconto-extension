// The person's Il Conto (runner/ilconto.js): the instance's address, the
// device grant, tokens refreshed and forgotten, the import API's routes and
// its refusals, this installation's id and name, over a fake Il Conto
// (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { load } from './helpers/runner.mjs';

const server = load('runner/ilconto.js');
const I18n = globalThis.IlContoI18n;

const BASE = 'https://money.example';

/** A storage area of the extension's, faked. */
function area() {
  const kept = {};
  return {
    kept,
    get: async (key) => ({ [key]: kept[key] }),
    set: async (values) => Object.assign(kept, structuredClone(values)),
    remove: async (key) => {
      delete kept[key];
    },
  };
}

/** A response of the fake instance's. */
const answer = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => (body === undefined ? Promise.reject(new Error('no json')) : body) });

/**
 * The connection over a fake Il Conto: `routes` maps "METHOD path" to a
 * function of the request answering [status, body].
 */
function world(routes = {}, over = {}) {
  const requests = [];
  let clock = 1_000_000;
  let ids = 0;
  const env = {
    randomUUID: () => `00000000-0000-4000-8000-${String((ids += 1)).padStart(12, '0')}`,
    platform: async () => ({ firefox: true, name: 'Firefox', brands: null, os: 'linux' }),
    local: area(),
    session: area(),
    permitted: async (origins) => origins.every((o) => o.startsWith(BASE) || o.startsWith('http://127.0.0.1')),
    now: () => clock,
    busy: () => false,
    fetch: async (url, init) => {
      const u = new URL(url);
      const request = { url, path: u.pathname, init, form: init.headers['content-type'] === 'application/x-www-form-urlencoded' ? Object.fromEntries(new URLSearchParams(init.body)) : null };
      requests.push(request);
      const route = routes[`${init.method} ${u.pathname}`];
      if (route === undefined) return answer(404, { error: 'not_found' });
      const [status, body] = route(request);
      return answer(status, body);
    },
    ...over,
  };
  return { env, requests, conn: server.createServer(env), tick: (ms) => { clock += ms; } };
}

const DEVICE = () => [200, {
  device_code: 'dc-1', user_code: 'BCDF-GHJK', verification_uri: `${BASE}/oauth/device`,
  verification_uri_complete: `${BASE}/oauth/device?user_code=BCDF-GHJK`, expires_in: 600, interval: 5,
}];
const TOKENS = (n) => [200, { access_token: `ilca_${n}`, refresh_token: `ilcr_${n}`, token_type: 'Bearer', expires_in: 3600, scope: 'import:write' }];

/** A world connected with tokens `ilca_1`/`ilcr_1`. */
async function connected(routes = {}) {
  const w = world({ 'POST /oauth/device_authorization': DEVICE, 'POST /oauth/token': () => TOKENS(1), ...routes });
  await w.conn.connect(BASE);
  assert.deepEqual(await w.conn.poll(), { status: 'connected' });
  return w;
}

test("the instance's address: https, or http on this computer, nothing else", () => {
  assert.equal(server.baseUrl(' https://money.example/ '), 'https://money.example');
  assert.equal(server.baseUrl('https://example.org/ilconto//'), 'https://example.org/ilconto');
  assert.equal(server.baseUrl('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(server.baseUrl('http://localhost:3000/'), 'http://localhost:3000');
  assert.equal(server.baseUrl('http://[::1]:9/'), 'http://[::1]:9');
  // A bare host: https assumed, spaces and a trailing slash dropped, a port and a sub-path kept.
  assert.equal(server.baseUrl('ilconto.example.org'), 'https://ilconto.example.org');
  assert.equal(server.baseUrl('  ilconto.example.org/  '), 'https://ilconto.example.org');
  assert.equal(server.baseUrl('ilconto.example.org:8443/ilconto/'), 'https://ilconto.example.org:8443/ilconto');
  assert.equal(server.baseUrl('localhost:3000'), 'https://localhost:3000');
  assert.equal(server.baseUrl('[::1]:9'), 'https://[::1]:9');
  assert.equal(server.baseUrl('HTTPS://Money.Example/'), 'https://money.example');
  for (const [bad, word] of [['nonsense', 'error_server_not_address'], ['money example', 'error_server_not_address'], ['http:money.example', 'error_server_not_address'],
    ['money.example/?x=1', 'error_server_address_only'], ['u:p@money.example', 'error_server_address_only'], ['money.example#a', 'error_server_address_only']]) {
    assert.throws(() => server.baseUrl(bad), (e) => e.code === 'url_invalid' && e.word === word, bad);
  }
  for (const bad of ['http://money.example', 'ftp://money.example', 'https://u:p@money.example', 'https://money.example/?x=1', 'https://money.example/#a']) {
    assert.throws(() => server.baseUrl(bad), (e) => e.code === 'url_invalid', bad);
  }
  assert.equal(server.originPattern('https://example.org/ilconto'), 'https://example.org/*');
  assert.equal(server.originPattern('http://127.0.0.1:8080'), 'http://127.0.0.1/*');
  assert.equal(I18n.word('en', server.said(500, null)), 'Il Conto answered 500');
  assert.equal(I18n.word('en', server.said(400, { error: 'invalid_grant', error_description: 'gone' })), 'Il Conto answered 400: gone');
  assert.equal(I18n.word('en', server.said(400, { error: 'invalid_request' })), 'Il Conto answered 400: invalid_request');
});

test('the device grant: the code, the approval page, waiting, slowing down, connected', async () => {
  let polls = 0;
  const w = world({
    'POST /oauth/device_authorization': DEVICE,
    'POST /oauth/token': () => {
      polls += 1;
      if (polls === 1) return [400, { error: 'authorization_pending' }];
      if (polls === 2) return [400, { error: 'slow_down' }];
      return TOKENS(1);
    },
  });
  assert.deepEqual(await w.conn.state(), { connected: false, url: null, connected_at: null, installation_name: 'Firefox on Linux', pending: null });
  const started = await w.conn.connect(`${BASE}/`);
  assert.deepEqual(started, { user_code: 'BCDF-GHJK', verification_uri: `${BASE}/oauth/device`, verification_uri_complete: `${BASE}/oauth/device?user_code=BCDF-GHJK`, interval: 5 });
  const [device] = w.requests;
  assert.deepEqual(device.form, {
    client_id: 'ilconto-extension', scope: 'import:write',
    installation_id: '00000000-0000-4000-8000-000000000001', installation_name: 'Firefox on Linux',
  });
  assert.deepEqual({ credentials: device.init.credentials, redirect: device.init.redirect }, { credentials: 'omit', redirect: 'error' });
  assert.equal((await w.conn.state()).pending.user_code, 'BCDF-GHJK');
  assert.equal((await w.conn.state()).url, BASE);
  // The device code is this session's only, never in local storage (only this installation's id is).
  assert.deepEqual(Object.keys(w.env.local.kept), [server.INSTALLATION]);
  assert.deepEqual(await w.conn.poll(), { status: 'pending', interval: 5 });
  assert.deepEqual(w.requests[1].form, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: 'dc-1', client_id: 'ilconto-extension' });
  assert.deepEqual(await w.conn.poll(), { status: 'pending', interval: 10 });
  assert.deepEqual(await w.conn.poll(), { status: 'connected' });
  const state = await w.conn.state();
  assert.deepEqual({ connected: state.connected, url: state.url, pending: state.pending }, { connected: true, url: BASE, pending: null });
  assert.equal(w.env.local.kept[server.KEY].refresh_token, 'ilcr_1');
  // Polled again after the approval (another page's poll got it first): connected, nothing asked.
  const asked = w.requests.length;
  assert.deepEqual(await w.conn.poll(), { status: 'connected' });
  assert.equal(w.requests.length, asked);
  // Neither connected nor connecting: start connecting first.
  const none = world({});
  await assert.rejects(none.conn.poll(), (e) => e.code === 'not_connecting');
});

test('a sign-in refused, expired, or failing ends there', async () => {
  for (const [said, code] of [[[400, { error: 'access_denied' }], 'access_denied'], [[400, { error: 'expired_token' }], 'expired'], [[500, undefined], 'failed']]) {
    const w = world({ 'POST /oauth/device_authorization': DEVICE, 'POST /oauth/token': () => said });
    await w.conn.connect(BASE);
    await assert.rejects(w.conn.poll(), (e) => e.code === code);
    assert.equal((await w.conn.state()).pending, null);
  }
  // Waited too long: no request at all.
  const late = world({ 'POST /oauth/device_authorization': DEVICE });
  await late.conn.connect(BASE);
  late.tick(601_000);
  assert.equal((await late.conn.state()).pending, null);
  await assert.rejects(late.conn.poll(), (e) => e.code === 'expired');
  assert.equal(late.requests.length, 1);
});

test('connecting needs the browser\'s permission and an answer that names pages of the instance', async () => {
  const w = world({ 'POST /oauth/device_authorization': DEVICE });
  await assert.rejects(w.conn.connect('https://elsewhere.example'), (e) => e.code === 'permission_missing');
  await assert.rejects(w.conn.connect('nonsense'), (e) => e.code === 'url_invalid');
  const off = world({ 'POST /oauth/device_authorization': () => [200, { ...DEVICE()[1], verification_uri_complete: 'https://evil.example/x' }] });
  await assert.rejects(off.conn.connect(BASE), /a page off https:\/\/money\.example/);
  const junk = world({ 'POST /oauth/device_authorization': () => [200, { ...DEVICE()[1], verification_uri: 'not a url' }] });
  await assert.rejects(junk.conn.connect(BASE), /a page off/);
  const refused = world({ 'POST /oauth/device_authorization': () => [400, { error: 'invalid_client' }] });
  await assert.rejects(refused.conn.connect(BASE), /Il Conto answered 400: invalid_client/);
  const unreachable = world({}, { fetch: async () => { throw new Error('connection refused'); } });
  await assert.rejects(unreachable.conn.connect(BASE), (e) => e.code === 'unreachable' && /didn't answer \(connection refused\)/.test(e.message));
  // Defaults when the instance leaves the interval and lifetime out.
  const plain = world({ 'POST /oauth/device_authorization': () => [200, { ...DEVICE()[1], interval: undefined, expires_in: undefined }] });
  assert.equal((await plain.conn.connect(BASE)).interval, 5);
});

test('while an adapter runs (the guard blocks the extension meanwhile): a connect refused, a waiting sign-in not asked about', async () => {
  let running = true;
  const w = world({ 'POST /oauth/device_authorization': DEVICE, 'POST /oauth/token': () => TOKENS(1) }, { busy: () => running });
  await assert.rejects(w.conn.connect(BASE), (e) => e.code === 'busy' && /connect once it ends/.test(e.message));
  assert.deepEqual(w.requests, [], 'nothing sent');
  running = false;
  await w.conn.connect(BASE);
  running = true;
  const before = w.requests.length;
  // Still pending, at its interval, and still followed: nothing asked of the instance.
  assert.deepEqual(await w.conn.poll(), { status: 'pending', interval: 5 });
  assert.deepEqual(await w.conn.poll(), { status: 'pending', interval: 5 });
  assert.equal(w.requests.length, before);
  assert.notEqual((await w.conn.state()).pending, null);
  // The run ended: asked, and approved.
  running = false;
  assert.deepEqual(await w.conn.poll(), { status: 'connected' });
});

test("the import API's routes, with the access token; refreshed when it is near its end or refused", async () => {
  const sent = [];
  let tokens = 1;
  const w = await connected({
    'POST /oauth/token': (r) => {
      if (r.form.grant_type === 'refresh_token') {
        sent.push(['refresh', r.form.refresh_token]);
        tokens += 1;
        // The second refresh keeps the refresh token (the instance may).
        return tokens === 3 ? [200, { access_token: 'ilca_3', expires_in: 3600 }] : TOKENS(tokens);
      }
      return TOKENS(1);
    },
    'POST /api/v1/import/review-batches': (r) => {
      sent.push(['batch', r.init.headers.authorization, JSON.parse(r.init.body)]);
      return r.init.headers.authorization === 'Bearer ilca_stale' ? [401, { error: 'unauthorized' }] : [200, { summary: {}, results: [], balances: { kept: 0, results: [] } }];
    },
    'POST /api/v1/import/grants': (r) => {
      sent.push(['grants', JSON.parse(r.init.body)]);
      return [200, { grants_added: 1 }];
    },
    'POST /api/v1/import/claims': (r) => [200, { run_id: 'run-claims', added: JSON.parse(r.init.body).rows.length }],
    'POST /api/v1/import/receipts': (r) => {
      sent.push(['receipts', r.init.body, r.init.headers['content-type']]);
      return [200, { added: 1 }];
    },
    'POST /api/v1/import/source-runs': (r) => {
      sent.push(['report', JSON.parse(r.init.body), r.init.headers['content-type']]);
      return [200, { source_run_id: 'sr-1', review_path: '/imports?run=sr-1' }];
    },
    'PUT /api/v1/source-runs/run%2F1/network': (r) => {
      sent.push(['network', JSON.parse(r.init.body), r.init.headers['content-type']]);
      return [204, null];
    },
  });
  assert.deepEqual(await w.conn.reviewBatch({ records: [] }), { summary: {}, results: [], balances: { kept: 0, results: [] } });
  assert.deepEqual(sent.at(-1), ['batch', 'Bearer ilca_1', { records: [] }]);
  assert.deepEqual(await w.conn.grants({ rows: [{ grant_id: 'G' }], run_source: 'plugin_x' }), { grants_added: 1 });
  assert.deepEqual(sent.at(-1), ['grants', { rows: [{ grant_id: 'G' }], run_source: 'plugin_x' }]);
  assert.deepEqual(await w.conn.claims({ rows: [{ canonical_id: 'SYN-1' }] }), { run_id: 'run-claims', added: 1 });
  // A receipts file's provenance goes in its query (the file stays as it is); what is left out isn't sent.
  assert.deepEqual(await w.conn.receipts('{"format":"ilconto.receipts"}', { run_source: 'plugin_x', adapter_id: 'a b', with_run: null, adapter_review: undefined }), { added: 1 });
  assert.equal(w.requests.at(-1).url, `${BASE}/api/v1/import/receipts?run_source=plugin_x&adapter_id=a+b`);
  // A run's report (Il Conto's ADR-1391): how it ended, posted as it is.
  assert.deepEqual(await w.conn.sourceRun({ outcome: 'failed', reason: 'timeout' }), { source_run_id: 'sr-1', review_path: '/imports?run=sr-1' });
  assert.deepEqual(sent.at(-1), ['report', { outcome: 'failed', reason: 'timeout' }, 'application/json']);
  assert.equal(w.requests.at(-1).init.method, 'POST');
  // A run's network report, kept with its source run (ADR-1037): its id a path segment.
  assert.equal(await w.conn.network('run/1', { contacted: [] }), null);
  assert.deepEqual(sent.at(-1), ['network', { contacted: [] }, 'application/json']);
  assert.equal(w.requests.at(-1).init.method, 'PUT');
  assert.deepEqual(await w.conn.receipts('{"format":"ilconto.receipts"}'), { added: 1 });
  assert.deepEqual(sent.at(-1), ['receipts', '{"format":"ilconto.receipts"}', 'application/json']);
  const request = w.requests.at(-1);
  assert.deepEqual({ credentials: request.init.credentials, redirect: request.init.redirect, url: request.url }, { credentials: 'omit', redirect: 'error', url: `${BASE}/api/v1/import/receipts` });
  // Near its end: refreshed first, and the new refresh token kept.
  w.tick(3_600_000 - server.EARLY_MS + 1);
  await w.conn.reviewBatch({ records: [] });
  assert.deepEqual(sent.slice(-2).map((s) => s.slice(0, 2)), [['refresh', 'ilcr_1'], ['batch', 'Bearer ilca_2']]);
  // Refused by the instance: refreshed once and sent again; a refresh without a new refresh token keeps the old one.
  w.env.local.kept[server.KEY].access_token = 'ilca_stale';
  await w.conn.reviewBatch({ records: [] });
  assert.deepEqual(sent.slice(-3).map((s) => s.slice(0, 2)), [['batch', 'Bearer ilca_stale'], ['refresh', 'ilcr_2'], ['batch', 'Bearer ilca_3']]);
  assert.equal(w.env.local.kept[server.KEY].refresh_token, 'ilcr_2');
});

test('calls refused together share one refresh: a rotated refresh token never signs the person out', async () => {
  // As Il Conto: a refresh token works once, and only the newest access token is good.
  let n = 1;
  let good = 'ilca_1';
  const refreshes = [];
  const w = await connected({
    'POST /oauth/token': (r) => {
      if (r.form.grant_type !== 'refresh_token') return TOKENS(1);
      refreshes.push(r.form.refresh_token);
      if (r.form.refresh_token !== `ilcr_${n}`) return [400, { error: 'invalid_grant' }];
      n += 1;
      good = `ilca_${n}`;
      return TOKENS(n);
    },
    'POST /api/v1/import/grants': (r) => (r.init.headers.authorization === `Bearer ${good}` ? [200, { grants_added: 0 }] : [401, { error: 'unauthorized' }]),
  });
  // Il Conto forgets the access token (it expired there); two calls meet it at once, then one more after.
  good = 'none';
  const both = await Promise.all([w.conn.grants([]), w.conn.grants([])]);
  assert.deepEqual(both, [{ grants_added: 0 }, { grants_added: 0 }]);
  assert.deepEqual(refreshes, ['ilcr_1']);
  // Near its end, two at once: one refresh too.
  w.tick(3_600_000);
  await Promise.all([w.conn.grants([]), w.conn.grants([])]);
  assert.deepEqual(refreshes, ['ilcr_1', 'ilcr_2']);
  assert.equal((await w.conn.state()).connected, true);
  assert.equal(w.env.local.kept[server.KEY].refresh_token, 'ilcr_3');
});

test('signed out by the instance: the connection is forgotten and the person is told to connect again', async () => {
  // The refresh token no longer works.
  const gone = await connected({ 'POST /oauth/token': (r) => (r.form.grant_type === 'refresh_token' ? [400, { error: 'invalid_grant' }] : TOKENS(1)) });
  gone.tick(3_600_000);
  await assert.rejects(gone.conn.grants([]), (e) => e.code === 'signed_out');
  assert.equal((await gone.conn.state()).connected, false);
  await assert.rejects(gone.conn.grants([]), (e) => e.code === 'not_connected');
  // The instance is down while refreshing.
  const down = await connected({ 'POST /oauth/token': (r) => (r.form.grant_type === 'refresh_token' ? [503, { message: 'starting' }] : TOKENS(1)) });
  down.tick(3_600_000);
  await assert.rejects(down.conn.grants([]), /Il Conto answered 503: starting/);
  assert.equal((await down.conn.state()).connected, true);
  // A fresh token still refused.
  const refused = await connected({ 'POST /api/v1/import/grants': () => [401, { error: 'unauthorized' }] });
  await assert.rejects(refused.conn.grants([]), (e) => e.code === 'signed_out');
  assert.equal((await refused.conn.state()).connected, false);
});

test("the import API's refusals, plainly", async () => {
  const w = await connected({
    'POST /api/v1/import/review-batches': () => [403, { error: 'forbidden', code: 'unreviewed_source', message: 'refused' }],
    'POST /api/v1/import/grants': () => [400, { error: 'invalid', code: 'too_many', message: 'more than 5,000 rows' }],
    'POST /api/v1/import/receipts': () => [500, undefined],
    'PUT /api/v1/source-runs/run-1/network': () => [400, { error: 'invalid', field: 'network_report', message: "a run's network report" }],
  });
  await assert.rejects(w.conn.reviewBatch({}), (e) => e.code === 'unreviewed_source' && /refuses data from site scripts nobody reviewed/.test(e.message));
  await assert.rejects(w.conn.grants([]), (e) => e.code === 'too_many' && e.message === 'Il Conto answered 400: more than 5,000 rows' && e.field === null);
  await assert.rejects(w.conn.receipts('{}'), (e) => e.code === 'failed' && e.message === 'Il Conto answered 500');
  // The field at fault, as Il Conto names it: a refused network report is told apart.
  await assert.rejects(w.conn.network('run-1', {}), (e) => e.field === 'network_report' && e.message === "Il Conto answered 400: a run's network report");
  // The person took the extension's permission for the instance back.
  w.env.permitted = async () => false;
  await assert.rejects(w.conn.grants([]), (e) => e.code === 'permission_missing');
});

test('disconnect: the refresh token revoked at the instance, both forgotten', async () => {
  const w = await connected({ 'POST /oauth/revoke': () => [200, {}] });
  await w.conn.disconnect();
  assert.deepEqual(w.requests.at(-1).form, { token: 'ilcr_1', token_type_hint: 'refresh_token', client_id: 'ilconto-extension' });
  assert.equal((await w.conn.state()).connected, false);
  // Nothing to forget; an instance that doesn't answer, or that the extension may no longer reach.
  await w.conn.disconnect();
  const down = await connected();
  down.env.fetch = async () => { throw new Error('down'); };
  await down.conn.disconnect();
  assert.equal((await down.conn.state()).connected, false);
  const taken = await connected();
  taken.env.permitted = async () => false;
  const before = taken.requests.length;
  await taken.conn.disconnect();
  assert.equal(taken.requests.length, before);
  // Cancelling a sign-in waiting for approval.
  const waiting = world({ 'POST /oauth/device_authorization': DEVICE });
  await waiting.conn.connect(BASE);
  await waiting.conn.disconnect();
  assert.equal((await waiting.conn.state()).pending, null);
});

test("this installation's id: made once, sent on every connect, kept through a disconnect, a sign-out and a new connect", async () => {
  const w = world({
    'POST /oauth/device_authorization': DEVICE,
    'POST /oauth/token': (r) => (r.form.grant_type === 'refresh_token' ? [400, { error: 'invalid_grant' }] : TOKENS(1)),
    'POST /oauth/revoke': () => [200, {}],
  });
  const sentIds = () => w.requests.filter((r) => r.path === '/oauth/device_authorization').map((r) => r.form.installation_id);
  // Nothing made before a connect is sent; a connect refused for permission makes none either.
  await assert.rejects(w.conn.connect('https://elsewhere.example'), (e) => e.code === 'permission_missing');
  assert.deepEqual(w.env.local.kept, {});
  await w.conn.connect(BASE);
  await w.conn.poll();
  const id = w.env.local.kept[server.INSTALLATION];
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  // Disconnected: the connection forgotten, the id kept.
  await w.conn.disconnect();
  assert.deepEqual(Object.keys(w.env.local.kept), [server.INSTALLATION]);
  await w.conn.connect(BASE);
  await w.conn.poll();
  // Signed out by the instance: the same.
  w.tick(3_600_000);
  await assert.rejects(w.conn.grants([]), (e) => e.code === 'signed_out');
  assert.deepEqual(Object.keys(w.env.local.kept), [server.INSTALLATION]);
  await w.conn.connect(BASE);
  assert.deepEqual(sentIds(), [id, id, id]);
  // Another installation (its own storage) has its own id.
  const other = world({ 'POST /oauth/device_authorization': DEVICE }, { randomUUID: () => 'AAAAAAAA-0000-4000-8000-00000000000B' });
  await other.conn.connect(BASE);
  assert.equal(other.requests[0].form.installation_id, 'aaaaaaaa-0000-4000-8000-00000000000b');
  assert.notEqual(other.requests[0].form.installation_id, id);
  // A kept value that isn't an id is replaced by a new one.
  const odd = world({ 'POST /oauth/device_authorization': DEVICE });
  odd.env.local.kept[server.INSTALLATION] = 'not-an-id';
  await odd.conn.connect(BASE);
  assert.equal(odd.requests[0].form.installation_id, '00000000-0000-4000-8000-000000000001');
  assert.equal(odd.env.local.kept[server.INSTALLATION], '00000000-0000-4000-8000-000000000001');
});

test("this installation's name: the browser's and the system's names, nothing else", async () => {
  const chromium = (...brands) => ({ firefox: false, name: null, brands: ['Not=A?Brand', 'Chromium', ...brands], os: 'linux' });
  const cases = [
    [{ firefox: true, name: 'Firefox', brands: null, os: 'mac' }, 'Firefox on macOS'],
    [{ firefox: true, name: undefined, os: 'win' }, 'Firefox on Windows'],
    [{ firefox: true, name: 'Firefox <Nightly> 2.0/x', os: 'linux' }, 'Firefox Nightly 20x on Linux'],
    [{ firefox: true, name: '!!!', os: 'android' }, 'Firefox on Android'],
    [{ ...chromium('Google Chrome'), os: 'win' }, 'Chrome on Windows'],
    [{ ...chromium('Microsoft Edge'), os: 'mac' }, 'Edge on macOS'],
    [{ ...chromium('Brave'), os: 'cros' }, 'Brave on ChromeOS'],
    [{ ...chromium('Opera'), os: 'openbsd' }, 'Opera on OpenBSD'],
    [{ ...chromium(), os: 'fuchsia' }, 'Chromium on Fuchsia'],
    [chromium(), 'Chromium on Linux'],
    [{ firefox: false, brands: [], os: 'linux' }, 'Browser on Linux'],
    [{ firefox: false, brands: null, os: 'toaster' }, 'Browser'],
    [{ ...chromium('Google Chrome'), os: undefined }, 'Chrome'],
    [{ firefox: false, brands: ['Chromium'], os: 'hasOwnProperty' }, 'Chromium'],
    [null, 'Browser'],
  ];
  for (const [platform, named] of cases) assert.equal(server.installationName(platform), named, JSON.stringify(platform));
  assert.ok(server.installationName({ firefox: true, name: 'x'.repeat(500), os: 'linux' }).length <= 100);
  // Sent as is, and only it and the id besides the client and scope; a browser that won't say is "Browser".
  for (const [platform, named] of [[async () => chromium('Google Chrome'), 'Chrome on Linux'], [async () => { throw new Error('no'); }, 'Browser']]) {
    const w = world({ 'POST /oauth/device_authorization': DEVICE }, { platform });
    await w.conn.connect(BASE);
    const { form, init } = w.requests[0];
    assert.deepEqual(Object.keys(form).sort(), ['client_id', 'installation_id', 'installation_name', 'scope']);
    assert.equal(form.installation_name, named);
    assert.deepEqual(Object.keys(init.headers), ['content-type']);
  }
});

test("what the instance takes beyond the oldest shape: its version route's capabilities, none from one that lists none, answers no list, fails or isn't connected", async () => {
  assert.deepEqual(await world().conn.capabilities(), [], 'not connected');
  const listed = await connected({ 'GET /api/v1/version': () => [200, { build: null, capabilities: ['import.provenance.countries', 7, 'network.blocked_writes'] }] });
  assert.deepEqual(await listed.conn.capabilities(), ['import.provenance.countries', 'network.blocked_writes']);
  const asked = listed.requests.at(-1);
  assert.deepEqual([asked.url, asked.init.method, asked.init.credentials, asked.init.headers.authorization], [`${BASE}/api/v1/version`, 'GET', 'omit', undefined], 'open, no token, no cookie');
  const old = await connected({ 'GET /api/v1/version': () => [200, { build: null }] });
  assert.deepEqual(await old.conn.capabilities(), [], 'a server from before the list');
  const missing = await connected();
  assert.deepEqual(await missing.conn.capabilities(), [], 'no such route');
  const down = await connected();
  down.env.fetch = async () => { throw new TypeError('Failed to fetch'); };
  assert.deepEqual(await down.conn.capabilities(), []);
});

test("the connection's errors carry their words' key and values, for a page to word them in its language", async () => {
  const error = (() => { try { server.baseUrl('ftp://money.example'); } catch (e) { return e; } return null; })();
  assert.equal(error.code, 'url_invalid');
  assert.equal(error.word, 'error_server_not_https');
  assert.equal(I18n.word('fr', error), 'Il Conto doit être en https (ou en http sur cet ordinateur)');
  const plain = new server.ServerError('failed', 'plain words');
  assert.deepEqual([plain.message, plain.word], ['plain words', undefined]);
});

test('with AI on, the connection asks for adapters:build too, and keeps what it was granted (ADR-1135 decision 3)', async () => {
  const w = world({ 'POST /oauth/device_authorization': DEVICE, 'POST /oauth/token': () => [200, { access_token: 'ilca_b', refresh_token: 'ilcr_b', expires_in: 3600 }] });
  assert.deepEqual(await w.conn.scopes(), []);
  await w.conn.connect(BASE, { build: true });
  assert.equal(w.requests[0].form.scope, 'import:write adapters:build');
  assert.deepEqual(await w.conn.poll(), { status: 'connected' });
  // The token answer named no scope: the one asked for.
  assert.deepEqual(await w.conn.scopes(), ['import:write', 'adapters:build']);
  // A refresh keeps it.
  w.tick(3600_000);
  await w.conn.capabilities();
  w.env.local.kept['ilconto.server'].expires_at = 0;
  await w.conn.buildEnd('b-1').catch(() => null);
  assert.deepEqual(await w.conn.scopes(), ['import:write', 'adapters:build']);
  // One made before: import only.
  const old = await connected();
  assert.deepEqual(await old.conn.scopes(), ['import:write']);
  delete old.env.local.kept['ilconto.server'].scope;
  assert.deepEqual(await old.conn.scopes(), ['import:write']);
});

test("the build endpoint's calls, and its outcomes said with their fix", async () => {
  const sent = [];
  let refuse = null;
  const w = await connected({
    'POST /api/v1/adapter-builds': (r) => {
      sent.push(JSON.parse(r.init.body));
      return refuse || [201, { id: 'b-1', engine: { engine: 'ollama', model: 'm', local: true }, needs_confirmation: false, steps_left: 12 }];
    },
    'POST /api/v1/adapter-builds/b-1/steps': (r) => [200, { step: 1, steps_left: 11, answer: { kind: 'give_up', why: JSON.parse(r.init.body).outline } }],
    'DELETE /api/v1/adapter-builds/b-1': () => [204, undefined],
  });
  assert.equal((await w.conn.buildStart({ kind: 'build' })).id, 'b-1');
  assert.deepEqual(sent, [{ kind: 'build' }]);
  assert.equal(w.requests.at(-1).init.headers.authorization, 'Bearer ilca_1');
  assert.equal((await w.conn.buildStep('b-1', { outline: 'aaa' })).answer.why, 'aaa');
  assert.equal(await w.conn.buildEnd('b-1'), null);
  const refusal = async (status, body) => {
    refuse = [status, body];
    return w.conn.buildStart({}).then(() => assert.fail('answered'), (e) => e);
  };
  // Il Conto's core says it as `code`: the scope the token lacks.
  let e = await refusal(403, { error: 'forbidden', code: 'missing_scope', message: 'the token lacks adapters:build' });
  assert.deepEqual([e.code, I18n.word('en', e)], ['missing_scope', "Connect again to let this browser build site scripts (the site scripts page, Your Il Conto's AI)."]);
  e = await refusal(404, { error: 'module_off' });
  assert.equal(e.code, 'module_off');
  e = await refusal(422, { error: 'values', field: 'outline', rule: 'digits' });
  assert.deepEqual([e.code, e.field, e.rule, I18n.word('en', e)], ['values', 'outline', 'digits', 'Your Il Conto refused the step: outline held something like a value (digits). Nothing was kept.']);
  e = await refusal(503, { error: 'ai_unavailable', setup: '/settings/ai' });
  assert.deepEqual([e.code, e.setup, e.rule, e.field], ['ai_unavailable', '/settings/ai', null, null]);
  e = await refusal(500, { error: 'boom' });
  assert.deepEqual([e.code, I18n.word('en', e)], ['failed', 'Il Conto answered 500: boom']);
  e = await refusal(500, null);
  assert.equal(e.code, 'failed');
  assert.equal(server.outcomeOf({ code: 'a', error: 'b' }), 'a');
  assert.equal(server.outcomeOf({ error: 'b' }), 'b');
  assert.equal(server.outcomeOf(null), null);
  assert.equal(server.BUILD_OUTCOMES.length, Object.keys(server.BUILD_WORDS).length);
});

test('a request Il Conto doesn\'t answer in time is given up: unreachable, saying how long it waited (an import and an AI build step wait longer)', async () => {
  const w = await connected({
    'POST /api/v1/import/review-batches': () => [200, { id: 'r-1' }],
    'POST /api/v1/import/grants': () => [200, { imported: 1 }],
    'POST /api/v1/import/receipts': () => [200, { imported: 2 }],
    'PUT /api/v1/source-runs/run-1/network': () => [204, null],
    'POST /api/v1/adapter-builds': () => [201, { id: 'b-1' }],
  });
  const asked = [];
  // The signal `timeout(ms)` makes is passed to each request.
  w.env.timeout = (ms) => {
    asked.push(ms);
    return { ms };
  };
  const fetch = w.env.fetch;
  let slow = false;
  w.env.fetch = async (url, init) => {
    assert.deepEqual(init.signal, { ms: asked.at(-1) });
    if (slow) throw Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' });
    return fetch(url, init);
  };
  // Small calls: 90 seconds.
  await w.conn.network('run-1', { contacted: [] });
  assert.deepEqual(asked, [server.SEND_MS]);
  // Imports, whatever their size: ten minutes, as a build step.
  asked.length = 0;
  assert.deepEqual(await w.conn.reviewBatch({}), { id: 'r-1' });
  assert.deepEqual(await w.conn.grants({ rows: [] }), { imported: 1 });
  assert.deepEqual(await w.conn.receipts('{}', { run_source: 's-1' }), { imported: 2 });
  assert.equal((await w.conn.buildStart({})).id, 'b-1');
  assert.deepEqual(asked, [server.IMPORT_MS, server.IMPORT_MS, server.IMPORT_MS, server.BUILD_MS]);
  assert.equal(server.SEND_MS, 90_000);
  assert.equal(server.IMPORT_MS, 600_000);
  slow = true;
  await assert.rejects(w.conn.network('run-1', {}), (e) => e.code === 'unreachable' && e.message === `Il Conto at ${BASE} didn't answer within 90 seconds`);
  for (const sent of [() => w.conn.reviewBatch({}), () => w.conn.grants({}), () => w.conn.receipts('{}')]) {
    await assert.rejects(sent(), (e) => e.code === 'unreachable' && e.message === `Il Conto at ${BASE} didn't answer within 600 seconds`);
  }
  await assert.rejects(w.conn.buildStart({}), (e) => e.code === 'unreachable' && e.word === 'error_server_timeout' && e.params.seconds === '600');
  // Without a timer of the browser's, no signal at all.
  delete w.env.timeout;
  slow = false;
  w.env.fetch = async (url, init) => {
    assert.equal('signal' in init, false);
    return fetch(url, init);
  };
  assert.deepEqual(await w.conn.reviewBatch({}), { id: 'r-1' });
});

test("what Il Conto already has of an adapter's stores (Il Conto's ADR-1283): one GET with the import token, the adapter, its kinds and its institutions' domains", async () => {
  const w = await connected({
    'GET /api/v1/import/known': (r) => [200, { stores: ['store.example'], receipts: [{ store: 'store.example', id: 'R-1', complete: true, imported_at: 't' }], item_details: [], seen: r.init.headers.authorization }],
  });
  const manifest = { id: 'example.example-store', institutions: [{ name: 'Example Store', domain: 'store.example' }, { name: 'Outlet', domain: 'outlet.example' }] };
  const got = await w.conn.known(manifest, ['receipts', 'item_details']);
  assert.deepEqual(got.receipts, [{ store: 'store.example', id: 'R-1', complete: true, imported_at: 't' }]);
  assert.equal(got.seen, 'Bearer ilca_1');
  const asked = new URL(w.requests.at(-1).url);
  assert.deepEqual([asked.pathname, Object.fromEntries(asked.searchParams)], ['/api/v1/import/known', { adapter: 'example.example-store', kinds: 'receipts,item_details', stores: 'store.example,outlet.example' }]);
  assert.equal(w.requests.at(-1).init.credentials, 'omit');
  // Not connected: refused, as every import call is (the runner then knows nothing).
  await assert.rejects(world().conn.known(manifest, ['receipts']), (e) => e.code === 'not_connected');
});

test("the institutions the person has accounts with (Il Conto's ADR-1352): asked by domain and names, in the adapter's countries, 64 at a time, a domain and a day back; an older Il Conto refuses", async () => {
  let answers = [[200, [{ domain: 'bank.example', last_day: '2026-11-30' }]], [200, null]];
  const w = await connected({ 'GET /api/v1/import/institutions': () => answers.shift() });
  const many = Array.from({ length: 64 }, (_, n) => ({ name: `Bank ${n}`, domain: `bank${n}.example` }));
  const asked = [{ name: 'Example Bank', domain: 'bank.example' }, { name: 'Example, Bank', domain: 'comma.example' }, ...many];
  assert.deepEqual(await w.conn.institutions(asked), [{ domain: 'bank.example', last_day: '2026-11-30' }]);
  const [first, second] = w.requests.slice(-2).map((r) => new URL(r.url));
  assert.equal(first.pathname, '/api/v1/import/institutions');
  const names = first.searchParams.get('institutions').split(',');
  assert.deepEqual([names.length, names[0], names[1]], [64, 'bank.example=Example Bank', 'comma.example']);
  assert.equal(second.searchParams.get('institutions'), 'bank62.example=Bank 62,bank63.example=Bank 63');
  assert.equal(first.searchParams.get('countries'), null);
  // An institution's other names (its aliases) are asked too, in the adapter's countries; a name with a comma isn't.
  answers = [[200, []]];
  const aliased = [{ name: 'Fund', domain: 'fund.example', aliases: ['Synthetic Fund', 'Fund, Synthetic'] }, { name: 'A, B', domain: 'ab.example', aliases: ['AB'] }];
  assert.deepEqual(await w.conn.institutions(aliased, ['AU', 'NZ']), []);
  const third = new URL(w.requests.at(-1).url);
  assert.deepEqual(Object.fromEntries(third.searchParams), { institutions: 'fund.example=Fund,fund.example=Synthetic Fund,ab.example=AB', countries: 'AU,NZ' });
  // An Il Conto without the route: refused, and the caller does without.
  answers = [[404, { code: 'not_found', message: 'no such route' }]];
  await assert.rejects(w.conn.institutions(asked.slice(0, 1)), (e) => e.code === 'not_found');
});

test("the person's adapters (Il Conto's ADR-1353): read, a use said, a suggestion stopped and back, with the import token; an older Il Conto's 404 is none", async () => {
  const mine = { used: [{ adapter_id: 'example.example-bank', adapter_version: '1.0.0', package_sha256: 'a'.repeat(64), last_used: '2026-12-10' }], stopped: [] };
  let list = [200, mine];
  let again = [204, null];
  const w = await connected({
    'GET /api/v1/import/adapters': () => list,
    'POST /api/v1/import/adapters/used': (r) => [200, { ...JSON.parse(r.init.body), last_used: '2026-12-11' }],
    'PUT /api/v1/import/adapters/stopped/example.example-bank': () => [200, { adapter_id: 'example.example-bank', stopped_at: '2026-12-11T10:00:00Z' }],
    'DELETE /api/v1/import/adapters/stopped/example.example-bank': () => again,
  });
  assert.deepEqual(await w.conn.adapters(), mine);
  assert.equal(w.requests.at(-1).init.headers.authorization, 'Bearer ilca_1');
  const body = { adapter_id: 'example.example-bank', adapter_version: '1.1.0', package_sha256: 'b'.repeat(64) };
  assert.deepEqual(await w.conn.adapterUsed(body), { ...body, last_used: '2026-12-11' });
  assert.deepEqual(JSON.parse(w.requests.at(-1).init.body), body);
  assert.equal((await w.conn.stopSuggesting('example.example-bank')).adapter_id, 'example.example-bank');
  assert.equal(w.requests.at(-1).init.method, 'PUT');
  assert.equal(await w.conn.suggestAgain('example.example-bank'), undefined);
  assert.equal(w.requests.at(-1).init.method, 'DELETE');
  // Suggested again already (404): done; another refusal is said.
  again = [404, { error: 'not_found', message: 'stopped suggestion' }];
  assert.equal(await w.conn.suggestAgain('example.example-bank'), undefined);
  again = [500, { message: 'down' }];
  await assert.rejects(w.conn.suggestAgain('example.example-bank'), (e) => e.code === 'failed' && I18n.word('en', e.message).includes('down'));
  // An Il Conto without the route, or an answer that isn't the list: none.
  list = [404, { code: 'not_found', message: 'no such route' }];
  assert.equal(await w.conn.adapters(), null);
  list = [200, { used: [] }];
  assert.equal(await w.conn.adapters(), null);
});
