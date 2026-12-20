// One build of an adapter as the build page drives it (runner/build.js,
// runner/build-page.js; ADR-1180, ADR-1185): every step's shape masked and
// checked before it is sent (a planted value stops it, nothing sent), a
// look paced 5 seconds after the build's previous request (a fake clock),
// one read a step, stops at a rate limit, a robot check and a sign-in, a
// draft's failures sent back as notes, approval; against a scripted
// stand-in of the background and the model (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { fakeDom, inBrowser, load } from './helpers/runner.mjs';
import { fakeShape } from './helpers/shape.mjs';

const Build = load('runner/build.js');
const Page = load('runner/build-page.js');
const Draft = load('runner/draft.js');
const Ai = load('runner/ai.js');
const I18n = globalThis.IlContoI18n;

const PAGE = '<html><body><h1>Accounts</h1><p class="balance">1,234.56</p></body></html>';
const DRAFT = { id: 'local.example-bank-ai', target: 'recipe', manifest: { name: 'Example Bank (AI)', hosts: ['bank.example', { host: 'cdn.bank.example' }], writes: [] }, entry: { recipe: '{"version":1}' }, reasons: [], summary: '', files: { 'adapter.json': '{}', 'pages/a.html': '<p>Plain Synthetic</p>' } };

/**
 * A scripted world: `model` the stand-in's answers in order, `answers`
 * other actions' answers by name (a function of the message).
 */
function world({ model = [], answers = {}, html = PAGE } = {}) {
  let clock = 1_000_000;
  const sent = [];
  const sleeps = [];
  const steps = [...model];
  const ask = async (m) => {
    sent.push(m);
    if (answers[m.action]) return answers[m.action](m);
    switch (m.action) {
      case 'build-open': return { url: 'https://bank.example/accounts', host: 'bank.example', domain: 'bank.example', repair: null };
      case 'build-read': return { url: 'https://bank.example/accounts', html, storage_keys: ['eb_session'], requests: [{ method: 'GET', url: 'https://bank.example/api/cards/cc-2002/transactions', headerNames: ['accept'] }, { method: 'POST', url: 'https://bank.example/graphql', headerNames: [], body: '{}' }], hosts: ['bank.example', 'cdn.bank.example'] };
      case 'build-start': return { id: 'b-1', engine: { engine: 'ollama', model: 'small', local: true }, needs_confirmation: false, steps_left: 12 };
      case 'build-step': {
        const next = steps.shift();
        if (next instanceof Error) throw next;
        return { step: sent.filter((s) => s.action === 'build-step').length, steps_left: 11, answer: next };
      }
      case 'build-look': return { status: 200, url: m.url, redirected: false, type: 'application/json', text: '{"balance": 612.40}' };
      case 'build-draft': return { problems: [], draft: DRAFT };
      case 'build-check': return { ok: true, outcome: 'complete', refusals: [], counts: { accounts: 1 }, rows: { accounts: [{ name: 'Plain Live' }] }, contacted: ['bank.example'], blocked: [], values: ['Plain Live Account'], stopped: null };
      case 'build-synthetic': return { matches: true, outcome: 'complete', refusals: [] };
      case 'build-install': return { id: DRAFT.id, waiting: false };
      case 'build-end': return null;
      default: throw new Error(`no answer for ${m.action}`);
    }
  };
  const states = [];
  const build = Build.createBuild({
    ask,
    shape: fakeShape,
    draft: Draft,
    ai: Ai,
    now: () => clock,
    sleep: async (ms) => { sleeps.push(ms); clock += ms; },
    onChange: (s) => states.push(s.phase),
  });
  return { build, sent, sleeps, states, tick: (ms) => { clock += ms; }, steps: () => sent.filter((s) => s.action === 'build-step').map((s) => s.body) };
}

test('a build: the shape shown and checked, sent, a look paced and read, a draft refused as a note, then checked and approved', async () => {
  const w = world({
    model: [
      { kind: 'look', url: 'https://bank.example/api/cards', why: 'the card answers' },
      { kind: 'draft', files: [] },
      { kind: 'draft', files: [] },
    ],
    answers: {
      'build-draft': (() => {
        let n = 0;
        return () => (n++ === 0 ? { problems: [{ code: 'host_not_seen', field: 'adapter.json hosts[12]' }] } : { problems: [], draft: DRAFT });
      })(),
    },
  });
  const { build } = w;
  await build.open({ tabId: 7 });
  assert.equal(build.state.phase, 'opened');
  await build.begin({ description: `  my card's transactions ${'x'.repeat(600)}` });
  assert.equal(build.state.description.length, Build.DESCRIPTION_CHARS);
  const start = w.sent.find((s) => s.action === 'build-start').body;
  assert.deepEqual([start.kind, start.domain, start.target, start.hosts, start.repair], ['build', 'bank.example', 'recipe', ['bank.example', 'cdn.bank.example'], undefined]);
  // What goes to the AI: masked, shown in full before anything is sent.
  assert.equal(build.state.phase, 'ready');
  assert.match(build.state.payload.outline, /9,999\.99/);
  assert.equal(build.state.payload.outline.includes('1,234.56'), false);
  assert.deepEqual(build.state.payload.requests, ['GET bank.example/api/cards/{}/transactions [accept]', 'POST bank.example/graphql []']);
  assert.ok(build.state.seen.includes('234.56'), 'what the masker replaced is seen');
  assert.equal(w.steps().length, 0);
  await build.send();
  // The look: one GET, 5 seconds after the build's previous request (none yet: at once).
  assert.deepEqual(w.sleeps, []);
  assert.equal(build.state.looks, 1);
  assert.deepEqual(build.state.answers, [{ request: 'GET bank.example/api/cards []', shape: '{"balance": 999.99}' }]);
  assert.equal(build.state.phase, 'ready');
  // The next step carries the answer; the draft's refusal comes back as a note, digits as 9.
  w.tick(1000);
  await build.send();
  assert.deepEqual(build.state.payload.notes, ['draft refused: host_not_seen at adapter.json hosts[99]']);
  assert.equal(w.sent.filter((s) => s.action === 'build-check').length, 0, 'never run before its checks');
  w.tick(1000);
  await build.send();
  // The check run waits for the 5 seconds since the look: 3 seconds more.
  assert.deepEqual(w.sleeps, [3000]);
  assert.equal(build.state.phase, 'review');
  assert.equal(w.sent.find((s) => s.action === 'build-check').since, Ai.checkSince(1_005_000));
  assert.ok(build.state.seen.includes('Plain Live Account'), 'what the check run read is seen');
  // Each step sent what was shown.
  const bodies = w.steps();
  assert.deepEqual(bodies[1].answers, [{ request: 'GET bank.example/api/cards []', shape: '{"balance": 999.99}' }]);
  assert.equal(bodies[0].cloud_confirmed, false);
  await build.approve(['bank.example']);
  assert.deepEqual([build.state.phase, build.state.added], ['added', { id: DRAFT.id, waiting: false }]);
  assert.equal(w.sent.at(-1).repair, null);
  await build.close();
  assert.deepEqual(w.sent.at(-1), { action: 'build-end', tabId: 7, id: 'b-1' });
  assert.equal(build.state.draft, null);
});

test('a page with a planted value stops before sending: the part and the rule, nothing sent', async () => {
  const w = world({ html: '<html><body><p>12345</p></body></html>' });
  const planted = Build.createBuild({ ask: async (m) => (m.action === 'build-read' ? { url: '', html: '<p>Robin</p>', storage_keys: [], requests: [], hosts: [] } : { id: 'b', needs_confirmation: false, url: 'https://bank.example/', host: 'bank.example', domain: 'bank.example', repair: null }), shape: { ...fakeShape, outlinePage: async () => ({ text: '<p>Robin</p>', seen: [] }), checkShape: async (s) => (s.outline.includes('Robin') ? [{ field: 'outline', rule: 'letters' }] : []) }, draft: Draft, ai: Ai, now: () => 0, sleep: async () => {} });
  await planted.open({ tabId: 1 });
  await planted.begin({ description: '' });
  assert.deepEqual([planted.state.phase, planted.state.leaks], ['refused', [{ field: 'outline', rule: 'letters' }]]);
  assert.equal(await planted.send(), planted.state, 'nothing is sent from a refusal');
  // The fake masker keeps digit runs out; a value already seen is refused too.
  await w.build.open({ tabId: 1 });
  await w.build.begin({ description: 'x' });
  assert.equal(w.build.state.phase, 'ready');
  assert.equal(w.steps().length, 0);
});

test('a rate limit, a robot check and a sign-in redirect each stop the build; a look off the hosts goes back as a note', async () => {
  const stopped = async (look) => {
    const w = world({ model: [{ kind: 'look', url: 'https://bank.example/next' }], answers: { 'build-look': () => look } });
    await w.build.open({ tabId: 1 });
    await w.build.begin({ description: 'x' });
    await w.build.send();
    return w.build.state;
  };
  assert.deepEqual([(await stopped({ status: 429, url: 'https://bank.example/next' })).stop], ['busy']);
  assert.deepEqual([(await stopped({ status: 200, url: 'https://bank.example/next', text: '<iframe src="https://challenges.example/cdn-cgi/challenge-platform/x">' })).stop], ['robot_check']);
  const signIn = await stopped({ status: 200, url: 'https://login.elsewhere.test/', redirected: true, text: '' });
  assert.deepEqual([signIn.phase, signIn.stop], ['stopped', 'signed_out']);
  // Never retried on its own: one look, no further step.
  const w = world({ model: [{ kind: 'look', url: 'http://bank.example/x' }, { kind: 'look', url: 'https://elsewhere.test/' }, { kind: 'look', url: 'not a url' }, { kind: 'look', url: 'https://bank.example/page' }] });
  await w.build.open({ tabId: 1 });
  await w.build.begin({ description: 'x' });
  for (let i = 0; i < 3; i += 1) {
    await w.build.send();
    assert.deepEqual(w.build.state.payload.notes, ["look refused: not https on one of the build's hosts"]);
  }
  assert.equal(w.build.state.looks, 0);
  // An HTML answer is outlined as a page; requests counted and paced.
  w.build.state.lastRequest = 1_000_000 - 1000;
  await w.build.send();
  assert.deepEqual(w.sleeps, [4000]);
  assert.equal(w.build.state.looks, 1);
  const failing = world({ model: [{ kind: 'look', url: 'https://bank.example/x' }], answers: { 'build-look': () => { throw Object.assign(new Error('the tab closed'), { code: 'failed' }); } } });
  await failing.build.open({ tabId: 1 });
  await failing.build.begin({ description: 'x' });
  await failing.build.send();
  assert.deepEqual([failing.build.state.phase, failing.build.state.error.message], ['failed', 'the tab closed']);
});

test("a draft's check run that stops, fails or reads nothing; a synthetic site it doesn't match; fixtures holding a value", async () => {
  const run = async (answers, count = 1) => {
    const w = world({ model: Array.from({ length: count }, () => ({ kind: 'draft' })), answers });
    await w.build.open({ tabId: 1 });
    await w.build.begin({ description: 'x' });
    await w.build.send();
    return w;
  };
  const check = (over) => () => ({ ok: true, outcome: 'complete', refusals: [], counts: { accounts: 1 }, values: [], stopped: null, ...over });
  assert.equal((await run({ 'build-check': check({ stopped: 'robot_check' }) })).build.state.stop, 'robot_check');
  let w = await run({ 'build-check': check({ ok: false, outcome: 'site_changed', refusals: ['output_invalid'], counts: { accounts: 12 } }) });
  assert.deepEqual(w.build.state.payload.notes, ['check run: outcome site_changed; refusals output_invalid; counts {"accounts":99}']);
  w = await run({ 'build-check': check({ ok: false, outcome: 'complete', counts: {} }) });
  assert.match(w.build.state.payload.notes[0], /refusals none/);
  w = await run({ 'build-synthetic': () => ({ matches: false, outcome: 'failed', refusals: [] }) });
  assert.deepEqual(w.build.state.payload.notes, ['synthetic site: outcome failed; refusals none; expected.json not matched']);
  w = await run({ 'build-synthetic': () => ({ matches: false, outcome: 'failed', refusals: ['x'] }) });
  assert.match(w.build.state.payload.notes[0], /refusals x/);
  w = await run({ 'build-check': check({ values: ['Plain Synthetic'] }) });
  assert.deepEqual(w.build.state.payload.notes, ['fixture refused: seen at pages/a.html']);
  w = await run({ 'build-draft': () => { throw Object.assign(new Error('gone'), { code: 'failed' }); } });
  assert.equal(w.build.state.phase, 'failed');
});

test('a cloud engine is asked first, once a build; the endpoint\'s outcomes end it in their words; give_up ends it', async () => {
  const w = world({ model: [Object.assign(new Error('needs it'), { code: 'needs_confirmation' }), { kind: 'give_up', why: 'no table' }], answers: { 'build-start': () => ({ id: 'b-2', engine: { engine: 'cloud', model: 'big', local: false }, needs_confirmation: true, steps_left: 12 }) } });
  await w.build.open({ tabId: 1 });
  await w.build.begin({ description: 'x' });
  assert.equal(w.build.state.phase, 'confirm');
  assert.equal(await w.build.send(), w.build.state, 'not before the person says yes');
  w.build.confirm();
  assert.equal(w.build.state.phase, 'ready');
  w.build.confirm();
  await w.build.send();
  assert.equal(w.build.state.phase, 'confirm', 'Il Conto asked again');
  w.build.confirm();
  await w.build.send();
  assert.deepEqual([w.build.state.phase, w.build.state.why], ['gave_up', 'no table']);
  assert.equal(w.steps().at(-1).cloud_confirmed, true);
  const odd = world({ model: [{ kind: 'something', why: 3 }] });
  await odd.build.open({ tabId: 1 });
  await odd.build.begin({ description: 'x' });
  await odd.build.send();
  assert.deepEqual([odd.build.state.phase, odd.build.state.why], ['gave_up', '']);
  const scope = world({ model: [Object.assign(new Error('Connect again'), { code: 'missing_scope', word: 'error_build_missing_scope', params: {}, setup: null })] });
  await scope.build.open({ tabId: 1 });
  await scope.build.begin({ description: 'x' });
  await scope.build.send();
  assert.deepEqual([scope.build.state.phase, scope.build.state.error.code, scope.build.state.error.word.word], ['failed', 'missing_scope', 'error_build_missing_scope']);
  // Each step of the way may fail.
  for (const action of ['build-open', 'build-start', 'build-install']) {
    const f = world({ model: [{ kind: 'draft' }], answers: { [action]: () => { throw new Error(`${action} failed`); } } });
    await f.build.open({ tabId: 1 });
    if (action !== 'build-open') await f.build.begin({ description: 'x' });
    if (action === 'build-install') {
      await f.build.send();
      await f.build.approve([]);
    }
    assert.deepEqual([f.build.state.phase, f.build.state.error.code], ['failed', 'failed'], action);
  }
  let reads = 0;
  const lost = world({ answers: { 'build-read': () => { reads += 1; if (reads > 1) throw new Error('tab gone'); return { url: '', html: '', storage_keys: [], requests: [], hosts: [] }; } } });
  await lost.build.open({ tabId: 1 });
  await lost.build.begin({ description: 'x' });
  assert.equal(lost.build.state.phase, 'failed');
  // No pinned shape functions: nothing is sent, said so.
  const none = Build.createBuild({ ask: async () => ({}), shape: null, draft: Draft, ai: Ai, now: () => 0, sleep: async () => {} });
  await none.begin({ description: 'x' });
  assert.equal(none.state.error.word.word, 'error_build_shape_missing');
  const ended = world({ answers: { 'build-end': () => { throw new Error('x'); } } });
  await ended.build.close();
});

test('a repair sends the original and its failure, digits masked; the answers kept within their limits', async () => {
  const repair = { id: 'example.example-bank', origin: 'bundled', version: '1.0.0', name: 'Example Bank', files: [{ path: 'adapter.js', text: 'code' }], failure: 'outcome site_changed; counts 12' };
  const w = world({ answers: { 'build-open': () => ({ url: 'https://bank.example/', host: 'bank.example', domain: 'bank.example', repair }) } });
  await w.build.open({ tabId: 1 });
  await w.build.begin({ description: 'x' });
  const body = w.sent.find((s) => s.action === 'build-start').body;
  assert.deepEqual([body.kind, body.repair], ['repair', { adapter_id: 'example.example-bank', version: '1.0.0', files: [{ path: 'adapter.js', text: 'code' }], failure: 'outcome site_changed; counts 99' }]);
  w.build.state.answers.push({ request: 'GET a', shape: 'x'.repeat(Build.ANSWERS_CHARS) }, { request: 'GET b', shape: 'y' });
  await w.build.prepare();
  assert.equal(w.build.state.payload.answers.length, 1);
  await w.build.approve([]);
  assert.deepEqual(w.sent.at(-1).repair, { id: 'example.example-bank', origin: 'bundled', version: '1.0.0' });
});

test('the build page: what goes to the AI in full, the refusal, the approval with the model\'s reasons, each stop said', async () => {
  const ids = ['be-build-heading', 'be-build-site', 'be-build-description', 'be-build-start', 'be-build-step', 'be-build-engine', 'be-build-confirm', 'be-build-confirm-text', 'be-build-confirm-yes', 'be-build-shape-text', 'be-build-send', 'be-build-review', 'be-build-review-lines', 'be-build-rows', 'be-build-code', 'be-build-approve', 'be-status'];
  const { doc, byId } = fakeDom(ids);
  let granted = false;
  const requested = [];
  const api = { permissions: { contains: async () => granted, request: async (w) => { requested.push(w); return granted; } } };
  const page = Page.createPage(doc, api);
  const w = world();
  const controller = { ...w.build, state: w.build.state, open: (o) => w.build.open(o), begin: (o) => w.build.begin(o), send: () => w.build.send(), confirm: () => w.build.confirm(), approve: (a) => w.build.approve(a) };
  await page.open(controller, 7, null);
  page.draw(w.build.state);
  assert.deepEqual([byId('be-build-heading').textContent, byId('be-build-site').hidden, byId('be-build-start').disabled], ['Build a site script for bank.example', true, false]);
  assert.deepEqual([byId('be-status').textContent, byId('be-status').className], ['Say what it should read, then start.', 'be-status info']);
  // The site's permission first.
  await byId('be-build-start').click();
  assert.deepEqual(requested, [{ origins: ['https://bank.example/*', 'https://*.bank.example/*'] }]);
  assert.match(byId('be-status').textContent, /needs your permission to read bank\.example/);
  assert.equal(byId('be-status').className, 'be-status error');
  granted = true;
  byId('be-build-description').value = 'my card';
  await page.start();
  page.draw(w.build.state);
  assert.equal(byId('be-build-engine').textContent, 'Your Il Conto will use small (ollama), on your own network.');
  const shown = byId('be-build-shape-text').textContent;
  assert.match(shown, /^The page's outline:\n/);
  assert.match(shown, /The requests the page made:\nGET bank\.example/);
  assert.equal(byId('be-build-send').hidden, false);
  assert.equal(byId('be-build-send').textContent, "Send step 1 to your Il Conto's AI");
  // A refusal, a confirmation, stops and ends, each said.
  const said = (state) => {
    page.draw({ ...w.build.state, ...state });
    return byId('be-status').textContent;
  };
  // The page's one status region: a refusal there too, as an error.
  assert.equal(said({ phase: 'refused', leaks: [{ field: 'outline', rule: 'digits' }] }), 'Nothing was sent: these parts held something that looks like a value: outline (digits).');
  assert.equal(byId('be-status').className, 'be-status error');
  page.draw({ ...w.build.state, phase: 'confirm', build: { engine: { model: 'big', engine: 'cloud', local: false } } });
  assert.match(byId('be-build-confirm-text').textContent, /cloud model, big/);
  assert.match(byId('be-build-engine').textContent, /a cloud model/);
  page.draw({ ...w.build.state, build: { engine: null } });
  assert.match(byId('be-build-engine').textContent, /\(\), a cloud model/);
  page.draw({ ...w.build.state, phase: 'confirm', build: {} });
  assert.match(byId('be-build-confirm-text').textContent, /cloud model, ,/);
  assert.match(said({ phase: 'stopped', stop: 'busy' }), /busy or limiting/);
  assert.match(said({ phase: 'stopped', stop: 'robot_check' }), /robot check/);
  assert.match(said({ phase: 'stopped', stop: 'signed_out' }), /sign in/);
  assert.equal(said({ phase: 'gave_up', why: 'no table' }), "Your Il Conto's AI gave up: no table");
  assert.equal(said({ phase: 'failed', error: { word: I18n.coded('error_build_missing_scope'), message: 'x' } }), "Connect again to let this browser build site scripts (the site scripts page, Your Il Conto's AI).");
  assert.equal(said({ phase: 'failed', error: { word: null, message: 'plain' } }), 'plain');
  assert.equal(said({ phase: 'sending' }), "Waiting for your Il Conto's AI...");
  assert.equal(said({ phase: 'other' }), '');
  assert.match(said({ phase: 'added', added: { id: 'local.x', waiting: true } }), /waits in Waiting updates/);
  assert.equal(said({ phase: 'added', added: { id: 'local.x', waiting: false } }), 'Added local.x, a local site script.');
  assert.equal(byId('be-status').className, 'be-status success');
  page.draw({ ...w.build.state, repair: { name: 'Example Bank' } });
  assert.equal(byId('be-build-heading').textContent, 'Repair Example Bank');
  page.draw({ ...w.build.state, site: null, build: null });
  // Opened without a site: where to start, and nothing to start yet.
  assert.deepEqual([byId('be-build-heading').textContent, byId('be-build-site').textContent, byId('be-build-site').hidden, byId('be-build-start').disabled],
    ['Build a site script', 'Open a site first: on its page, the side panel offers to build one.', false, true]);
  // The approval: recipe or code and why, what needs trust with the model's reason, the checks.
  const review = {
    ...w.build.state,
    phase: 'review',
    draft: { ...DRAFT, target: 'code', source: 'defineAdapter(() => {})', code_reason: 'post_reads', code_reason_detail: '', summary: 'Reads the cards.', reasons: [{ capability: 'capture_header', reason: 'its API needs the header' }], manifest: { name: 'Example Bank (AI)', hosts: ['bank.example', { host: 'api.bank.example' }], writes: [{ method: 'POST', url: 'https://bank.example/graphql' }], capabilities: { capture_header: { headers: ['authorization'], hosts: ['bank.example'] }, page_script: true, read_storage: { keys: ['eb_session'] } }, third_parties: [{ domain: 'cdn.party.example', may: ['styles'] }, { domain: 'js.party.example' }] } },
    check: { counts: { accounts: 2, transactions: 9 }, contacted: ['bank.example'], blocked: [], rows: { accounts: [] } },
    synthetic: { matches: true },
  };
  page.draw(review);
  const lines = byId('be-build-review-lines').textContent;
  assert.match(lines, /Built with your Il Conto's AI, not reviewed\./);
  assert.match(lines, /A site script with code, because: post_reads/);
  assert.match(lines, /may reach only: bank\.example, api\.bank\.example/);
  assert.match(lines, /reads headers the page sends: this needs your trust\. The AI's reason: its API needs the header/);
  assert.match(lines, /runs code in the page: this needs your trust\. The AI's reason: reads/);
  assert.match(lines, /On this page it read: accounts 2, transactions 9/);
  assert.match(lines, /Blocked from: -/);
  assert.match(lines, /It passed on its own synthetic site\./);
  assert.match(lines, /in the AI's words: Reads the cards\./);
  // A page cookie it reads: flagged with the AI's reason, and named (Il Conto's ADR-1246).
  const cookieLines = Page.reviewLines({ ...review, draft: { ...review.draft, reasons: [], manifest: { ...review.draft.manifest, capabilities: { read_cookie: { names: ['csrftoken'] } } } } }).join('\n');
  assert.match(cookieLines, /reads cookies of the site's page, which may be your sign-in: this needs your trust\. The AI's reason: $/m);
  assert.match(cookieLines, /It reads these cookies of the site's page: csrftoken\./);
  assert.equal(byId('be-build-code').textContent, 'defineAdapter(() => {})');
  const recipeLines = Page.reviewLines({ ...review, draft: DRAFT, check: { counts: {}, contacted: [], blocked: ['x.example'] }, synthetic: { matches: false } }).join('\n');
  assert.match(recipeLines, /A site script of data only, no code: Il Conto's engine reads it\./);
  assert.match(recipeLines, /It sends nothing: it only reads\./);
  assert.match(recipeLines, /On this page it read: 0/);
  assert.match(recipeLines, /It didn't pass on its own synthetic site\./);
  // Approve: its hosts' permission, then kept with what the person approved.
  w.build.state.draft = review.draft;
  granted = false;
  await page.approve();
  assert.match(byId('be-status').textContent, /needs to reach bank\.example, api\.bank\.example/);
  granted = true;
  await page.approve();
  const install = w.sent.find((s) => s.action === 'build-install');
  assert.deepEqual(install.approved, ['bank.example', 'api.bank.example', 'cdn.party.example (styles)', 'js.party.example (scripts)']);
  page.draw({ ...review, draft: DRAFT });
  assert.equal(byId('be-build-code').textContent, '{"version":1}');
  assert.equal(Page.shapeText({ outline: 'o', answers: [{ request: 'r', shape: 's' }], requests: [], notes: ['n'] }), "The page's outline:\no\n\nAnswer 1:\nr\ns\n\nThe requests the page made:\n\n\nNotes on the last step:\nn");
  await byId('be-build-confirm-yes').click();
  w.build.state.phase = 'ready';
  await byId('be-build-send').click();
  await byId('be-build-approve').click();
});

test('in its page the file reads its tab and repair from the address, masks with the pin, and drops the draft on leaving', async () => {
  const ids = ['be-build-heading', 'be-build-site', 'be-build-description', 'be-build-start', 'be-build-step', 'be-build-engine', 'be-build-confirm', 'be-build-confirm-text', 'be-build-confirm-yes', 'be-build-shape-text', 'be-build-send', 'be-build-review', 'be-build-review-lines', 'be-build-rows', 'be-build-code', 'be-build-approve', 'be-status'];
  const { doc } = fakeDom(ids);
  doc.querySelectorAll = () => [];
  doc.documentElement = { setAttribute() {} };
  const sent = [];
  const listeners = {};
  const chrome = { runtime: { sendMessage: async (m) => { sent.push(m); return m.action === 'build-open' ? { ok: false, error: { code: 'disabled', message: 'off', word: 'error_ai_off', params: {} } } : undefined; } }, permissions: {} };
  const ctx = inBrowser(['runner/draft.js', 'runner/ai.js', 'runner/build.js', 'runner/build-page.js'], {
    document: doc, chrome, location: { href: 'chrome-extension://x/runner/build.html?tab=7&repair=example.example-bank' }, addEventListener: (t, fn) => { listeners[t] = fn; },
    IlContoRecipeAdapter: fakeShape,
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(JSON.parse(JSON.stringify(sent[0])), { action: 'build-open', tabId: 7, repair: 'example.example-bank' });
  assert.equal(ctx.IlContoBuildPage.build.state.error.word.word, 'error_ai_off');
  await listeners.pagehide();
  assert.equal(sent.at(-1).action, 'build-end');
  // The controller's environment: the pin's functions, else none.
  const env = Page.environment({ chrome, IlContoRecipeAdapter: {}, setTimeout }, () => {});
  assert.equal(env.shape, null);
  await assert.rejects(env.ask({ action: 'x' }), /no answer/);
  await env.sleep(1);
  assert.equal(typeof env.now(), 'number');
  const ok = Page.environment({ browser: { runtime: { sendMessage: async () => ({ ok: true, value: 3 }) } }, IlContoRecipeAdapter: fakeShape, setTimeout }, () => {});
  assert.equal(await ok.ask({}), 3);
  assert.equal(typeof ok.shape.outlinePage, 'function');
});
