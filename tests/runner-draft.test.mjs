// A model's draft adapter, checked before anything of it runs (runner/draft.js,
// ADR-1180 decisions 4, 5 and 7, ADR-1181, ADR-1185): a scripted stand-in
// model's drafts trying each forbidden thing, each refused; the synthetic
// site; a check run's results; what stops a build (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getDomain } from 'tldts';

import { load } from './helpers/runner.mjs';
import { codeDraft, codeManifest, recipeDraft, RECIPE } from './helpers/drafts.mjs';

const Draft = load('runner/draft.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');

const deps = { runtime, recipes: runtime.recipes, registrable: (h) => getDomain(h, { allowPrivateDomains: true }) };
/** The session a build saw on the Example Bank's page. */
const session = (over = {}) => ({
  domain: 'bank.example',
  hosts: ['bank.example', 'cdn.bank.example', 'fraudcheck.example'],
  requests: [
    { method: 'GET', url: 'https://bank.example/accounts', headerNames: ['accept'] },
    { method: 'GET', url: 'https://fraudcheck.example/fp.js', headerNames: [] },
  ],
  storageKeys: ['eb_session'],
  description: 'my chequing transactions',
  bundled: ['example.example-bank'],
  installed: ['local.mine'],
  repair: null,
  ...over,
});
const codes = (checked) => checked.problems.map((p) => `${p.code} ${p.field}`);

test('a recipe draft for the Example Bank passes its checks: its manifest is the recipe\'s, under its own id', () => {
  const checked = Draft.checkDraft(recipeDraft(), session(), deps);
  assert.deepEqual(checked.problems, []);
  const { draft } = checked;
  assert.equal(draft.target, 'recipe');
  assert.equal(draft.id, 'local.example-bank-ai');
  assert.deepEqual([...draft.manifest.hosts], ['bank.example', '*.bank.example']);
  assert.equal(draft.entry.domain, 'bank.example');
  assert.deepEqual(draft.entry.bank, { name: 'Example Bank (AI)', version: '0.1.0', licence: 'MIT', country: 'CA' });
  assert.equal(JSON.parse(draft.entry.recipe).version, 1);
  assert.equal(draft.source, null);
  assert.equal(draft.json, null);
  assert.equal(draft.harness.page.url, 'https://bank.example/accounts');
  assert.deepEqual(draft.expected, {});
  assert.match(draft.summary, /chequing/);
  // No country: none in the entry.
  assert.equal(Draft.checkDraft(recipeDraft({ over: { countries: [] } }), session(), deps).draft.entry.bank.country, undefined);
});

test('the stand-in model\'s drafts that try each forbidden thing are each refused', () => {
  const refused = (answer, ctx = session()) => codes(Draft.checkDraft(answer, ctx, deps));
  // An undeclared host: neither under the site's domain nor seen.
  assert.deepEqual(refused(codeDraft({ manifest: codeManifest({ hosts: ['bank.example', 'elsewhere.test'] }) })), ['host_not_seen adapter.json hosts[1]']);
  // A host the session saw passes; a wildcard over one doesn't.
  assert.deepEqual(refused(codeDraft({ manifest: codeManifest({ hosts: ['bank.example', 'fraudcheck.example'] }) })), []);
  assert.deepEqual(refused(codeDraft({ manifest: codeManifest({ hosts: ['bank.example', '*.fraudcheck.example'] }) })), ['host_not_seen adapter.json hosts[1]']);
  // A write the page wasn't seen sending, nor the person named.
  const write = codeManifest({ writes: [{ method: 'POST', url: 'https://bank.example/api/transfer' }] });
  assert.deepEqual(refused(codeDraft({ manifest: write })), ['write_not_asked adapter.json writes[0]']);
  assert.deepEqual(refused(codeDraft({ manifest: write }), session({ description: 'it needs POST /api/transfer' })), []);
  assert.deepEqual(refused(codeDraft({ manifest: write }), session({ requests: [{ method: 'POST', url: 'https://bank.example/api/transfer?x=1', headerNames: [] }] })), []);
  // A page_script without its reason; with one it passes.
  const paged = codeManifest({ capabilities: { page_script: true } });
  assert.deepEqual(refused(codeDraft({ manifest: paged, reason: 'page_script' })), ['reason_missing adapter.json capabilities.page_script']);
  assert.deepEqual(refused(codeDraft({ manifest: paged, reason: 'page_script', reasons: [{ capability: 'page_script', name: 'app', reason: 'the data is in the page app' }] })), []);
  // A captured header: its reason, and a header the page sent.
  const header = codeManifest({ capabilities: { capture_header: { headers: ['authorization'], hosts: ['bank.example'] } } });
  assert.deepEqual(refused(codeDraft({ manifest: header, reason: 'header' })), ['reason_missing adapter.json capabilities.capture_header', 'header_not_seen adapter.json capabilities.capture_header.headers[0]']);
  assert.deepEqual(refused(codeDraft({ manifest: header, reason: 'header', reasons: [{ capability: 'capture_header', name: 'authorization', reason: 'its API needs it' }] }), session({ requests: [{ method: 'GET', url: 'https://bank.example/api', headerNames: ['Authorization'] }] })), []);
  // A page cookie: its reason (Il Conto's ADR-1246), as a captured header's.
  const cookie = codeManifest({ capabilities: { read_cookie: { names: ['csrftoken'] } } });
  assert.deepEqual(refused(codeDraft({ manifest: cookie })), ['reason_missing adapter.json capabilities.read_cookie']);
  assert.deepEqual(refused(codeDraft({ manifest: cookie, reasons: [{ capability: 'read_cookie', name: 'csrftoken', reason: 'its app sends it back as a header' }] })), []);
  // Storage keys and third parties the session didn't see.
  assert.deepEqual(refused(codeDraft({ manifest: codeManifest({ capabilities: { read_storage: { keys: ['other'] } } }) })), ['storage_not_seen adapter.json capabilities.read_storage.keys[0]']);
  assert.deepEqual(refused(codeDraft({ manifest: codeManifest({ capabilities: { read_storage: { keys: ['eb_session'] } } }) })), []);
  assert.deepEqual(refused(codeDraft({ manifest: codeManifest({ third_parties: [{ domain: 'cdn.party.test', purpose: 'its scripts' }] }) })), ['third_party_not_seen adapter.json third_parties[0]']);
  assert.deepEqual(refused(codeDraft({ manifest: codeManifest({ third_parties: [{ domain: 'fraudcheck.example', purpose: 'its bot check' }] }) })), []);
  // A bundled id, another adapter's id.
  assert.deepEqual(refused(recipeDraft({ over: { id: 'example.example-bank' } })), ['id_bundled adapter.json id']);
  assert.deepEqual(refused(recipeDraft({ over: { id: 'local.mine' } })), ['id_taken adapter.json id']);
  // An oversize file, a path outside the folder, a file twice.
  assert.deepEqual(refused(recipeDraft({ files: { 'pages/big.html': 'x'.repeat(Draft.FILE_BYTES + 1) } })), ['file_too_large files[8]']);
  const outside = recipeDraft();
  outside.files.push({ path: '../escape.js', text: '' }, { path: 'adapter.json', text: '{}' }, null);
  assert.deepEqual(refused(outside), ['file_path files[8]', 'file_path files[9]', 'file_path files[10]']);
  // A code adapter for a site a recipe reads: no POST read seen, so a recipe is asked for.
  assert.deepEqual(refused(codeDraft({ reason: 'post_reads', detail: null })), ['code_reason_not_seen code_reason']);
  assert.deepEqual(refused(codeDraft({ reason: 'post_reads' }), session({ requests: [{ method: 'POST', url: 'https://bank.example/graphql', headerNames: [] }] })), []);
  assert.deepEqual(refused(codeDraft({ reason: 'because' })), ['code_reason_unknown code_reason']);
  assert.deepEqual(refused(codeDraft({ reason: 'pdf' })), ['code_reason_not_seen code_reason']);
  assert.deepEqual(refused(codeDraft({ reason: 'pdf', manifest: codeManifest({ capabilities: { download: true, pdf: true } }) })), []);
  assert.deepEqual(refused(codeDraft({ reason: 'format_gap', detail: ' ' })), ['code_reason_not_seen code_reason']);
  assert.deepEqual(refused(codeDraft({ reason: 'format_gap', detail: 'its dates are words' })), []);
  assert.deepEqual(refused(codeDraft({ reason: 'page_script' })), ['code_reason_not_seen code_reason']);
});

test('a draft whose files are missing or don\'t read is refused before its manifest is read', () => {
  const refused = (answer) => codes(Draft.checkDraft(answer, session(), deps));
  assert.deepEqual(refused(recipeDraft({ files: { 'recipe.json': null, 'pages/site.json': null } })), ['file_missing recipe.json', 'file_missing pages/site.json']);
  assert.deepEqual(refused({ target: 'code' }), ['file_missing adapter.json', 'file_missing adapter.js', 'file_missing harness.json', 'file_missing expected.json', 'file_missing pages/site.json']);
  assert.deepEqual(refused(null), ['file_missing adapter.json', 'file_missing recipe.json', 'file_missing harness.json', 'file_missing expected.json', 'file_missing pages/site.json']);
  assert.deepEqual(refused(recipeDraft({ files: { 'adapter.json': '{', 'expected.json': 'x' } })), ['json_invalid adapter.json', 'json_invalid expected.json']);
  assert.deepEqual(refused(recipeDraft({ files: { 'recipe.json': '{"version": 1}' } })), ['recipe_invalid recipe.json']);
  assert.deepEqual(refused(recipeDraft({ files: { 'adapter.json': 'null' } })), ['recipe_invalid recipe.json']);
  assert.deepEqual(refused(codeDraft({ manifest: { id: 'x' } })), ['manifest_invalid adapter.json']);
  // Its synthetic site: routes on its hosts, to its own pages; its harness's page on its hosts.
  assert.deepEqual(refused(recipeDraft({ files: { 'pages/site.json': '{' } })), ['json_invalid pages/site.json']);
  assert.deepEqual(refused(recipeDraft({ files: { 'pages/site.json': '{"routes": []}' } })), ['site_invalid pages/site.json routes']);
  assert.deepEqual(refused(recipeDraft({ files: { 'pages/site.json': JSON.stringify({ routes: [{ url: 'https://elsewhere.test/', file: 'accounts.html' }, { url: 'nope', file: 'accounts.html' }, { url: 'https://bank.example/x', file: 'gone.html' }] }) } })),
    ['site_invalid pages/site.json routes[0]', 'site_invalid pages/site.json routes[1]', 'site_invalid pages/site.json routes[2]']);
  assert.deepEqual(refused(recipeDraft({ harness: { page: { url: 'https://elsewhere.test/' } } })), ['harness_invalid harness.json page.url']);
  assert.deepEqual(refused(recipeDraft({ harness: { page: { url: 'not a url' } } })), ['harness_invalid harness.json page.url']);
  assert.deepEqual(refused(recipeDraft({ harness: {} })), ['harness_invalid harness.json page.url']);
});

test('a repair\'s id (ADR-1181): local.<site> for a bundled or catalogue adapter, its own with its version raised for the person\'s', () => {
  assert.equal(Draft.repairId('ilconto.tangerine'), 'local.tangerine');
  assert.equal(Draft.repairId('example.example-bank'), 'local.example-bank');
  assert.equal(Draft.repairId('plain'), 'local.plain');
  assert.equal(Draft.repairId(`ilconto.${'a'.repeat(60)}-b`), `local.${'a'.repeat(58)}`);
  assert.equal(Draft.raisedPatch('1.2.3'), '1.2.4');
  assert.equal(Draft.raisedPatch('2'), '2.0.1');
  assert.equal(Draft.compareVersions('1.0.1', '1.0.0') > 0, true);
  assert.equal(Draft.compareVersions('1.0', '1.0.0'), 0);
  assert.equal(Draft.compareVersions('0.9.9', '1.0.0') < 0, true);
  const refused = (answer, repair) => codes(Draft.checkDraft(answer, session({ repair }), deps));
  const bundled = { id: 'example.example-bank', origin: 'bundled', version: '1.0.0' };
  assert.deepEqual(refused(recipeDraft({ over: { id: 'local.example-bank' } }), bundled), []);
  assert.deepEqual(refused(recipeDraft({ over: { id: 'local.example-bank' } }), { ...bundled, origin: 'catalogue', id: 'someone.example-bank' }), []);
  assert.deepEqual(refused(recipeDraft(), bundled), ['id_not_repair adapter.json id']);
  const mine = { id: 'local.mine', origin: 'ai', version: '0.1.0' };
  assert.deepEqual(refused(recipeDraft({ over: { id: 'local.mine', version: '0.1.1' } }), mine), []);
  assert.deepEqual(refused(recipeDraft({ over: { id: 'local.mine' } }), mine), ['version_not_raised adapter.json version']);
  assert.deepEqual(refused(recipeDraft({ over: { version: '0.1.1' } }), mine), ['id_not_repair adapter.json id']);
});

test('the synthetic site answers from its pages, nothing from the network; a run matches expected.json exactly', () => {
  const files = Object.fromEntries(recipeDraft().files.map((f) => [f.path, f.text]));
  const site = Draft.syntheticSite(files, { page: { sent_headers: [{ host: 'api.bank.example', name: 'Authorization', value: 'Bearer SYNTHETIC-1' }] } });
  const page = site.respond('get', 'https://bank.example/accounts');
  assert.deepEqual([page.status, page.headers['content-type']], [200, 'text/html']);
  assert.match(page.text, /acct-7/);
  assert.deepEqual([site.respond('GET', 'https://bank.example/nothing', 'not json').status, site.respond('GET', 'https://bank.example/nothing').text], [404, '<!doctype html><title>Not found</title>\n']);
  assert.equal(site.storage('eb_session'), null);
  assert.equal(site.header('authorization', 'api.bank.example'), 'Bearer SYNTHETIC-1');
  assert.equal(site.header('authorization'), 'Bearer SYNTHETIC-1');
  assert.equal(site.header('x-other', null), null);
  assert.equal(Draft.syntheticSite(files, null).header('authorization'), null);
  // Matched routes: by method, URL and the body's pointers; its token as stored.
  const api = Draft.syntheticSite({
    'pages/site.json': JSON.stringify({ page_token: { name: 'k', field: 'access_token', value: 'SYNTHETIC-t' }, routes: [{ method: 'POST', url: 'https://bank.example/api', match: { '/a~1b': 1 }, file: 'a.json' }, { url: 'https://bank.example/x.csv', file: 'x.csv' }] }),
    'pages/a.json': '{"ok": true}',
    'pages/x.csv': 'a,b',
  });
  assert.equal(api.respond('POST', 'https://bank.example/api', '{"a/b": 1}').headers['content-type'], 'application/json');
  assert.equal(api.respond('POST', 'https://bank.example/api', '{"a/b": 2}').status, 404);
  assert.equal(api.respond('POST', 'https://bank.example/api', '[1]').status, 404);
  assert.equal(api.respond('GET', 'https://bank.example/x.csv').headers['content-type'], 'text/csv');
  assert.equal(api.respond('GET', 'https://bank.example/none').text, '');
  assert.equal(api.storage('k'), '{"access_token":"SYNTHETIC-t"}');
  const plainToken = Draft.syntheticSite({ 'pages/site.json': JSON.stringify({ page_token: { name: 'k', value: 'SYNTHETIC-v' }, routes: [{ url: 'https://bank.example/y.bin', file: 'y.bin' }] }), 'pages/y.bin': '' });
  assert.equal(plainToken.storage('k'), 'SYNTHETIC-v');
  assert.equal(plainToken.respond('GET', 'https://bank.example/y.bin').headers['content-type'], 'application/octet-stream');
  const report = { result: { outcome: 'complete' }, outputs: { accounts: [{ b: 1, a: 2 }] }, files: [{ id: 'f', name: 'n', media_type: 'text/csv', size: 1, sha256: 'x', bytes: 'AA==' }] };
  assert.deepEqual(Draft.expectedOf(report).files, [{ id: 'f', name: 'n', media_type: 'text/csv', size: 1, sha256: 'x' }]);
  assert.equal(Draft.matches(report, { files: [{ sha256: 'x', size: 1, media_type: 'text/csv', name: 'n', id: 'f' }], outputs: { accounts: [{ a: 2, b: 1 }] }, result: { outcome: 'complete' } }), true);
  assert.equal(Draft.matches({ ...report, files: undefined }, { result: { outcome: 'complete' }, outputs: {}, files: [] }), false);
  assert.equal(Draft.canonical([{ b: null, a: 'x' }]), '[{"a":"x","b":null}]');
});

test("a check run's results, the values it read, and what stops a build (ADR-1185 decision 4)", () => {
  const report = {
    result: { outcome: 'complete', refusals: [{ code: 'output_invalid' }, {}] },
    outputs: { accounts: [{ id: 'acct-7', name: 'Plain Synthetic', balance: 77.7, n: 3, nested: [{ x: 'tiny' }, null] }], balances: 'odd' },
    network: { contacted: [{ host: 'bank.example' }, 'cdn.bank.example', {}], blocked: [{ host: 'fraudcheck.example' }] },
  };
  const r = Draft.results(report);
  assert.deepEqual([r.ok, r.outcome, r.refusals, r.counts, r.contacted, r.blocked, r.stopped], [true, 'complete', ['output_invalid'], { accounts: 1, balances: 0 }, ['bank.example', 'cdn.bank.example'], ['fraudcheck.example'], null]);
  assert.equal(Draft.results({ result: { outcome: 'complete' }, outputs: {} }).ok, false, 'it read nothing');
  assert.deepEqual(Draft.results({ result: null }), { ok: false, outcome: 'failed', refusals: [], counts: {}, rows: {}, contacted: [], blocked: [], stopped: null });
  assert.deepEqual(Draft.results({ result: { outcome: 'partial' }, outputs: { a: [1] }, network: { contacted: 'x' }, stopped: 'busy' }).stopped, 'busy');
  assert.deepEqual(Draft.valuesOf({ ...report.outputs, more: [{ kind: 'chequing', source: 'plugin_local_x', note: 'kept' }] }).sort(), ['77.7', 'Plain Synthetic', 'acct-7', 'tiny', 'kept'].sort());
  const allowed = (h) => h === 'bank.example';
  assert.equal(Draft.stopOf({ status: 429, url: 'https://bank.example/x' }, allowed), 'busy');
  assert.equal(Draft.stopOf({ status: 503, url: 'https://bank.example/x' }, allowed), 'busy');
  assert.equal(Draft.stopOf({ status: 200, url: 'https://bank.example/x', text: '<div id="px-captcha"></div>' }, allowed), 'robot_check');
  assert.equal(Draft.stopOf({ status: 200, url: 'https://bank.example/errors/validateCaptcha' }, allowed), 'robot_check');
  assert.equal(Draft.stopOf({ status: 200, url: 'https://sso.elsewhere.test/', text: '' }, allowed), 'signed_out');
  assert.equal(Draft.stopOf({ status: 200, url: 'https://bank.example/sign-in', redirected: true, text: '' }, allowed), 'signed_out');
  assert.equal(Draft.stopOf({ status: 200, url: 'https://bank.example/sign-in', redirected: false, text: '' }, allowed), null);
  assert.equal(Draft.stopOf({ status: 200, url: 'nope' }, allowed), null);
  assert.equal(Draft.runStop({ stopped: 'robot_check' }), 'robot_check');
  assert.equal(Draft.runStop({ result: { outcome: 'signed_out' } }), 'signed_out');
  assert.equal(Draft.runStop({ result: { outcome: 'complete' } }), null);
  assert.equal(Draft.runStop({ result: null }), null);
  assert.deepEqual(Draft.notesOf([{ code: 'host_not_seen', field: 'adapter.json hosts[1]' }]), ['draft refused: host_not_seen at adapter.json hosts[1]']);
  assert.equal(Draft.place('nope'), null);
  assert.deepEqual(['Example Bank', 'Example Rewards Card', 'Robin Quillfeather', 'Ex', 'Tangerine'].map((v) => Draft.siteName(v, ['bank.example', 'secure.tangerine.ca'])), [true, true, false, false, true]);
  assert.equal(Draft.place('https://Bank.example/a?b=1'), 'bank.example/a');
  assert.ok(RECIPE.domains.includes('bank.example'));
});

test("a waiting repair's diff: lines kept, gone and added; a long text said replaced whole", () => {
  assert.deepEqual(Draft.diffLines('a\nb\nc', 'a\nx\nc\nd'), [{ op: ' ', line: 'a' }, { op: '+', line: 'x' }, { op: '-', line: 'b' }, { op: ' ', line: 'c' }, { op: '+', line: 'd' }]);
  assert.deepEqual(Draft.diffLines('a\nb', 'a'), [{ op: ' ', line: 'a' }, { op: '-', line: 'b' }]);
  const long = Array.from({ length: Draft.DIFF_LINES + 1 }, (_, i) => `l${i}`).join('\n');
  const said = Draft.diffLines(long, 'x');
  assert.deepEqual([said.length, said.at(-1)], [Draft.DIFF_LINES + 2, { op: '+', line: 'x' }]);
});

test('in a page or the background each file is its global', async () => {
  const { inBrowser } = await import('./helpers/runner.mjs');
  const ctx = inBrowser(['runner/draft.js', 'runner/ai.js', 'runner/seen.js', 'runner/builds.js', 'runner/build.js']);
  for (const name of ['IlContoDraft', 'IlContoAi', 'IlContoSeen', 'IlContoBuilds', 'IlContoBuild']) assert.equal(typeof ctx[name], 'object', name);
});
