// Publishing to GitHub (runner/github.js, ADR-1182 decision 3) against a
// stand-in of its API on 127.0.0.1 (no real GitHub in tests): a token that
// may write one repository checked, the files committed to its default
// branch as one commit, GitHub's refusals said; and the publishing's token
// kept under the passphrase, "Forget GitHub", and the address others add.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { getDomain } from 'tldts';

import { inBrowser, load, plain } from './helpers/runner.mjs';
import { nodeKeys } from './helpers/keys.mjs';
import { serveGitHub, TOKEN } from './helpers/github.mjs';
import { codeDraft } from './helpers/drafts.mjs';

const githubModule = load('runner/github.js');
const publishing = load('runner/publishing.js');
const packs = load('runner/packs.js');
const community = load('runner/community.js');
const guard = load('runner/guard.js');
const Draft = load('runner/draft.js');
const runtime = load('tests/helpers/ilconto-runtime.cjs');
const PASS = 'correct horse battery';

test('addresses: owner/name only; the raw files others add, the issues "Works for me" opens', () => {
  for (const ok of ['alice/adapters', ' https://github.com/alice/adapters.git ', 'alice/my.adapters/']) assert.equal(/^alice\/(adapters|my\.adapters)$/.test(githubModule.repositoryOf(ok)), true, ok);
  for (const bad of ['', 'alice', 'alice/adapters/x', 'al ice/adapters', 'alice/.hidden', '../x']) assert.throws(() => githubModule.repositoryOf(bad), (e) => e.code === 'repository_invalid', bad);
  assert.equal(githubModule.rawAddress('alice/adapters', 'main'), 'https://raw.githubusercontent.com/alice/adapters/main/');
  assert.equal(githubModule.issuesAddress('alice/adapters'), 'https://github.com/alice/adapters/issues');
  assert.equal(githubModule.API, 'https://api.github.com');
  assert.equal(githubModule.TOKENS, 'https://github.com/settings/personal-access-tokens');
});

test('a token is checked against its repository, and the files committed as one commit on its default branch', async () => {
  const served = await serveGitHub({ branch: 'trunk' });
  try {
    const gh = githubModule.createGitHub({ fetch: (u, i) => fetch(u, i), api: served.api });
    assert.deepEqual(await gh.check(TOKEN, 'alice/adapters'), { branch: 'trunk', private: false });
    await assert.rejects(gh.check('github_pat_SYNTHETIC_wrong_0000000000', 'alice/adapters'), (e) => e.code === 'token_refused' && /refused the token/.test(e.message));
    await assert.rejects(gh.check(TOKEN, 'alice/other'), (e) => e.code === 'denied' && /\(404\)/.test(e.message));
    const sha = await gh.commit(TOKEN, 'alice/adapters', 'trunk', { 'index.json': '{}\n', 'adapters/alice.x.json': '{"a":1}\n' }, 'Publish alice.x 0.1.0');
    assert.match(sha, /^[0-9a-f]{40}$/);
    assert.deepEqual(served.github.files(), { 'adapters/alice.x.json': '{"a":1}\n', 'index.json': '{}\n' });
    assert.equal(served.github.message(), 'Publish alice.x 0.1.0');
    // A second commit keeps what the first wrote and replaces what changed.
    await gh.commit(TOKEN, 'alice/adapters', 'trunk', { 'index.json': '{"v":2}\n' }, 'Again');
    assert.deepEqual(served.github.files(), { 'adapters/alice.x.json': '{"a":1}\n', 'index.json': '{"v":2}\n' });
    // Every call carried the token, to the stand-in only, and nothing else was asked.
    assert.ok(served.github.state.calls.every((c) => c.path.startsWith('/repos/alice/')));
  } finally {
    await served.close();
  }
  const readOnly = await serveGitHub({ push: false });
  try {
    const gh = githubModule.createGitHub({ fetch: (u, i) => fetch(u, i), api: readOnly.api });
    await assert.rejects(gh.check(TOKEN, 'alice/adapters'), (e) => e.code === 'denied' && /may not write alice\/adapters's contents/.test(e.message));
  } finally {
    await readOnly.close();
  }
  // GitHub unreachable, an answer that isn't JSON, a status it didn't expect, too large, no default branch.
  const answering = (status, text) => githubModule.createGitHub({ fetch: async () => ({ status, ok: status < 300, text: async () => text }) });
  await assert.rejects(githubModule.createGitHub({ fetch: async () => { throw new Error('offline'); } }).check(TOKEN, 'a/b'), (e) => e.code === 'unreachable' && /offline/.test(e.message));
  await assert.rejects(answering(200, 'not json').check(TOKEN, 'a/b'), (e) => e.code === 'answer_invalid');
  await assert.rejects(answering(500, '{}').check(TOKEN, 'a/b'), (e) => e.code === 'failed' && /500/.test(e.message));
  await assert.rejects(answering(200, 'x'.repeat(1024 * 1024 + 1)).check(TOKEN, 'a/b'), (e) => e.code === 'answer_invalid');
  await assert.rejects(answering(200, '{"permissions":{"push":true}}').check(TOKEN, 'a/b'), (e) => e.code === 'answer_invalid');
  await assert.rejects(answering(200, '{}').check(TOKEN, 'a/b'), (e) => e.code === 'denied');
  // A real fetch goes to api.github.com by default (not called here).
  let asked = null;
  await githubModule.createGitHub({ fetch: async (u, init) => { asked = [u, init]; return { status: 200, ok: true, text: async () => '{"default_branch":"main","permissions":{"push":true}}' }; } }).check(TOKEN, 'a/b');
  assert.equal(asked[0], 'https://api.github.com/repos/a/b');
  assert.deepEqual([asked[1].credentials, asked[1].redirect, asked[1].headers.authorization], ['omit', 'error', `Bearer ${TOKEN}`]);
});

test('signed in to GitHub: the token kept under the passphrase, never shown; published there; "Forget GitHub" deletes it', async () => {
  const served = await serveGitHub();
  const store = {};
  const api = { storage: { local: { get: async (key) => ({ [key]: structuredClone(store[key]) }), set: async (values) => Object.assign(store, structuredClone(values)) } } };
  const registrable = (h) => getDomain(h, { allowPrivateDomains: true });
  const kept = community.createCommunity({ api, runtime, guard, guardEnv: { registrable }, now: () => 'now', diff: Draft.diffLines });
  const draft = Draft.checkDraft(codeDraft(), { domain: 'bank.example', hosts: [], requests: [], storageKeys: [], description: '', bundled: [], installed: [], repair: null }, { runtime, recipes: runtime.recipes, registrable }).draft;
  await kept.keepBuilt(draft, {}, ['bank.example'], null, []);
  const pub = publishing.createPublishing({
    api, keys: nodeKeys(), packs, shape: runtime.recipes, draft: Draft, runtime, runtimeApi: async () => '0.1.0',
    github: githubModule.createGitHub({ fetch: (u, i) => fetch(u, i), api: served.api }), githubApi: githubModule,
    sha256: async (b) => crypto.createHash('sha256').update(b).digest('hex'), now: () => '2026-12-01T10:00:00.000Z', seconds: () => 1795700000,
  });
  try {
    for (const call of [() => pub.signInGitHub({ token: TOKEN, repo: 'alice/adapters', passphrase: PASS }), () => pub.setFeedback('https://a.example/'), () => pub.publishGitHub({ ids: [], passphrase: PASS })]) {
      await assert.rejects(call(), (e) => e.code === 'publishing_unset');
    }
    assert.deepEqual(plain(await pub.forgetGitHub()), { revoke: githubModule.TOKENS }, 'nothing to forget');
    await pub.setup({ prefix: 'alice', name: "Alice's adapters", passphrase: PASS });
    await assert.rejects(pub.publishGitHub({ ids: ['local.example-bank-code'], passphrase: PASS }), (e) => e.code === 'not_signed_in');
    await assert.rejects(pub.signInGitHub({ token: 'short', repo: 'alice/adapters', passphrase: PASS }), (e) => e.code === 'token_invalid');
    await assert.rejects(pub.signInGitHub({ token: TOKEN, repo: 'alice/adapters', passphrase: 'wrong passphrase' }), (e) => e.code === 'passphrase_wrong', 'the signing key\'s passphrase');
    await assert.rejects(pub.signInGitHub({ token: 'github_pat_SYNTHETIC_wrong_0000000000', repo: 'alice/adapters', passphrase: PASS }), (e) => e.code === 'token_refused');
    const state = plain(await pub.signInGitHub({ token: TOKEN, repo: 'alice/adapters', passphrase: PASS }));
    assert.deepEqual(state.github, { repo: 'alice/adapters', branch: 'main', private: false, at: '2026-12-01T10:00:00.000Z' });
    assert.equal(state.address, 'https://raw.githubusercontent.com/alice/adapters/main/');
    assert.equal(state.feedback, 'https://github.com/alice/adapters/issues', 'its issues, by default');
    assert.ok(!JSON.stringify(store).includes(TOKEN), 'the token is kept encrypted only');
    assert.ok(!JSON.stringify(state).includes('token'), 'the page never gets it');
    await assert.rejects(pub.publishGitHub({ ids: ['local.example-bank-code'], passphrase: 'wrong passphrase' }), (e) => e.code === 'passphrase_wrong');
    const got = plain(await pub.publishGitHub({ ids: ['local.example-bank-code'], passphrase: PASS }));
    assert.match(got.commit, /^[0-9a-f]{40}$/);
    assert.equal(got.address, 'https://raw.githubusercontent.com/alice/adapters/main/');
    const files = served.github.files();
    assert.deepEqual(Object.keys(files).sort(), ['adapters/alice.example-bank-code.json', 'index.json', 'index.json.minisig']);
    assert.equal(JSON.parse(files['index.json']).feedback, 'https://github.com/alice/adapters/issues');
    assert.equal(JSON.parse(files['adapters/alice.example-bank-code.json']).source_repository, 'https://raw.githubusercontent.com/alice/adapters/main/');
    assert.equal(served.github.message(), 'Publish alice.example-bank-code 0.1.0');
    // A scan's finding sends nothing.
    store['ilconto.adapters']['local.example-bank-code'].seen = ['Plain Synthetic'];
    const before = served.github.state.calls.length;
    assert.ok((await pub.publishGitHub({ ids: ['local.example-bank-code'], passphrase: PASS })).findings.length > 0);
    assert.equal(served.github.state.calls.length, before, 'no call to GitHub');
    // A feedback address of the person's own, or none; https only.
    await assert.rejects(pub.setFeedback('http://tracker.example/'), (e) => e.code === 'feedback_invalid');
    await assert.rejects(pub.setFeedback('not a url'), (e) => e.code === 'feedback_invalid');
    assert.equal(plain(await pub.setFeedback('https://tracker.example/adapters')).feedback, 'https://tracker.example/adapters');
    assert.equal(plain(await pub.setFeedback('')).feedback, null);
    // Forgotten: gone here, and the page links to GitHub's revocation.
    assert.deepEqual(plain(await pub.forgetGitHub()), { revoke: 'https://github.com/settings/personal-access-tokens' });
    assert.equal(plain(await pub.state()).github, null);
    assert.equal(store['ilconto.publishing'].github, undefined);
  } finally {
    await served.close();
  }
});

test('in the browser the file sets IlContoGitHub', () => {
  assert.equal(typeof inBrowser(['runner/github.js']).IlContoGitHub.createGitHub, 'function');
});

test('the token is sealed under the passphrase: AES-GCM with a key scrypt makes of it', async () => {
  const keys = nodeKeys();
  const sealed = await keys.seal(PASS, TOKEN);
  assert.deepEqual([sealed.kdf, sealed.N, sealed.r, sealed.p], ['scrypt', 65536, 8, 1]);
  assert.ok(!JSON.stringify(sealed).includes(TOKEN));
  assert.equal(await keys.unseal(sealed, PASS), TOKEN);
  await assert.rejects(keys.unseal(sealed, 'wrong passphrase'), (e) => e.code === 'passphrase_wrong');
  await assert.rejects(keys.unseal(null, PASS), (e) => e.code === 'sealed_invalid');
});
