// The publishing page (runner/publish-page.js, ADR-1182), on a small fake
// DOM over a stand-in publishing: set up, import, export, a new key, the
// adapters to tick, a publish's findings with their files, the zip saved,
// and the address with what to give others. Synthetic only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { blake2b } from '@noble/hashes/blake2.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { strToU8, unzipSync, zipSync } from 'fflate';

import fs from 'node:fs';
import path from 'node:path';

import { inBrowser, load, plain, ROOT } from './helpers/runner.mjs';

const page = load('runner/publish-page.js');
const I18n = load('runner/i18n.js');

/** Just enough DOM for the page: elements by id, children, text, events, properties. */
function dom(ids) {
  const focused = { id: null };
  const make = (tag) => {
    const el = {
      tag, children: [], dataset: {}, hidden: false, className: '', listeners: {}, attributes: {}, value: '', checked: false, disabled: false,
      get textContent() { return el.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); },
      set textContent(v) { el.children = [String(v)]; },
      append: (...kids) => el.children.push(...kids),
      appendChild: (kid) => el.children.push(kid),
      replaceChildren: (...kids) => { el.children = kids; },
      addEventListener: (type, fn) => { (el.listeners[type] ||= []).push(fn); },
      setAttribute: (name, value) => { el.attributes[name] = String(value); },
      click: () => (el.listeners.click || []).map((fn) => fn()),
      focus: () => { focused.id = el; },
    };
    return el;
  };
  const byId = Object.fromEntries(ids.map((id) => [id, make('div')]));
  return { byId, focused, doc: { getElementById: (id) => byId[id], createElement: make } };
}
const IDS = ['be-status', 'be-pub-setup', 'be-pub-prefix', 'be-pub-name', 'be-pub-pass', 'be-pub-pass2', 'be-pub-setup-ok', 'be-pub-import-files', 'be-pub-import-pass', 'be-pub-import-ok', 'be-pub-setup-status',
  'be-pub-key', 'be-pub-who', 'be-pub-public', 'be-pub-key-change', 'be-pub-export', 'be-pub-old-pass', 'be-pub-new-pass', 'be-pub-new-key-ok', 'be-pub-key-status',
  'be-pub-adapters', 'be-pub-none', 'be-pub-list', 'be-pub-passphrase', 'be-pub-go', 'be-pub-status', 'be-pub-findings', 'be-pub-done', 'be-pub-save', 'be-pub-address', 'be-pub-address-ok', 'be-pub-address-status', 'be-pub-give',
  'be-pub-feedback', 'be-pub-feedback-ok', 'be-gh', 'be-gh-state', 'be-gh-in', 'be-gh-repo', 'be-gh-token', 'be-gh-pass', 'be-gh-signin', 'be-gh-out', 'be-gh-forget', 'be-gh-revoke', 'be-gh-status', 'be-pub-go-github',
  'be-sub', 'be-sub-state', 'be-sub-send', 'be-sub-none', 'be-sub-list', 'be-sub-form', 'be-sub-which', 'be-sub-name', 'be-sub-desc', 'be-sub-desc-fr', 'be-sub-change', 'be-sub-change-fr',
  'be-sub-certify', 'be-sub-github', 'be-sub-pass', 'be-sub-needs-github', 'be-sub-pull', 'be-sub-save', 'be-sub-status', 'be-sub-findings'];

const PUB = 'untrusted comment: minisign public key A1B2C3D4E5F60718\nRWQYB/bl1MOyoVSYNTHETICKEYSYNTHETICKEYSYNTHETICKEY1234\n';
const SET = { set: true, prefix: 'alice', name: "Alice's adapters", keyId: 'A1B2C3D4E5F60718', pub: PUB, created: 'now', keyChange: null, previous: [], published: {}, address: null };
const LIST = [
  { id: 'local.example-bank-ai', name: 'Example Bank (AI)', version: '0.1.0', kind: 'recipe', as: 'bank.example', country: null, summary: '', repairs: null, why: null },
  { id: 'local.example-bank', name: 'Example Bank', version: '0.2.0', kind: 'code', as: 'alice.example-bank', country: 'CA', summary: '', repairs: { id: 'ilconto.example-bank', version: '1.0.0' }, why: null },
  { id: 'local.by-hand', name: 'By hand', version: '1.0.0', kind: 'code', as: 'alice.by-hand', country: null, summary: '', repairs: null, why: 'publish_no_site' },
];

/** A stand-in publishing: answers set by the test, calls recorded. */
function standIn(answers = {}) {
  const calls = [];
  const all = { state: { set: false }, publishable: LIST, ...answers };
  const answer = (name) => async (arg) => {
    calls.push([name, arg]);
    const a = all[name];
    if (a instanceof Error) throw a;
    return typeof a === 'function' ? a(arg) : structuredClone(a);
  };
  return { calls, all, publishing: Object.fromEntries(['state', 'setup', 'importKey', 'exportKey', 'newKey', 'publishable', 'prepare', 'setAddress', 'setFeedback', 'signInGitHub', 'forgetGitHub', 'publishGitHub'].map((n) => [n, answer(n)])) };
}

/** A stand-in of Submit (runner/submit.js): closed, nothing to submit, unless the test says otherwise. */
function standInSubmit(answers = {}) {
  const calls = [];
  const all = { state: { config: { open: false, repository: null, sendTo: null }, adapters: [] }, ...answers };
  const answer = (name) => async (arg) => {
    calls.push([name, arg]);
    const a = all[name];
    if (a instanceof Error) throw a;
    return typeof a === 'function' ? a(arg) : structuredClone(a);
  };
  return { calls, all, submit: Object.fromEntries(['state', 'save', 'pullRequest'].map((n) => [n, answer(n)])) };
}

function world(answers, submitAnswers) {
  const { doc, byId, focused } = dom(IDS);
  const s = standIn(answers);
  const sub = standInSubmit(submitAnswers);
  const saved = [];
  const granted = { value: true, removed: [] };
  const api = { permissions: { contains: async () => false, request: async () => granted.value, remove: async (p) => { granted.removed.push(p); return true; } } };
  const p = page.createPage(doc, { api, publishing: s.publishing, submit: sub.submit, libs: { strToU8, zipSync }, save: (name, bytes, type) => saved.push({ name, bytes, type }) });
  return { p, byId, s, sub, saved, granted, focused };
}

test('not set up: the setup asks for a prefix, a name and the passphrase twice; refusals said', async () => {
  const w = world();
  await w.p.refresh();
  assert.deepEqual([w.byId['be-pub-setup'].hidden, w.byId['be-pub-key'].hidden, w.byId['be-pub-adapters'].hidden], [false, true, true]);
  Object.assign(w.byId['be-pub-prefix'], { value: 'alice' });
  Object.assign(w.byId['be-pub-name'], { value: "Alice's adapters" });
  Object.assign(w.byId['be-pub-pass'], { value: 'correct horse battery' });
  Object.assign(w.byId['be-pub-pass2'], { value: 'correct horse batterz' });
  assert.equal(await w.p.setup(), false);
  assert.equal(w.byId['be-pub-setup-status'].textContent, 'The two passphrases differ.');
  w.byId['be-pub-pass2'].value = 'correct horse battery';
  w.s.all.setup = I18n.fail('prefix_invalid', 'error_publish_prefix', { prefix: 'alice' });
  assert.equal(await w.p.setup(), false);
  assert.match(w.byId['be-pub-setup-status'].textContent, /^alice isn't a prefix you may take/);
  assert.equal(w.byId['be-pub-setup-status'].attributes.role, undefined, 'no region of its own');
  assert.match(w.byId['be-status'].textContent, /^alice isn't a prefix you may take/, "the page's one status region");
  w.s.all.setup = SET;
  w.s.all.state = SET;
  assert.equal(await w.p.setup(), true);
  assert.deepEqual(w.s.calls.find((c) => c[0] === 'setup')[1], { prefix: 'alice', name: "Alice's adapters", passphrase: 'correct horse battery' });
  assert.deepEqual([w.byId['be-pub-pass'].value, w.byId['be-pub-pass2'].value], ['', ''], 'the passphrase is cleared');
  assert.match(w.byId['be-pub-key-status'].textContent, /^Your key is made\. Export it/);
  assert.equal(w.byId['be-pub-who'].textContent, "Publishing as Alice's adapters: your site scripts are alice.<site>, signed with key A1B2C3D4E5F60718.");
  assert.equal(w.byId['be-pub-public'].value, PUB);
  assert.equal(w.byId['be-pub-key-change'].hidden, true);
});

test('a key imported from its two files, exported as them, and a new key, signed or not', async () => {
  const w = world();
  await w.p.refresh();
  assert.equal(await w.p.importKey([{ name: 'alice.key', text: async () => 'KEY' }]), false);
  assert.equal(w.byId['be-pub-setup-status'].textContent, "Choose the key's .key and .pub files.");
  w.byId['be-pub-import-pass'].value = 'correct horse battery';
  w.byId['be-pub-prefix'].value = 'alice';
  w.byId['be-pub-name'].value = 'A';
  w.s.all.importKey = I18n.fail('passphrase_wrong', 'error_publish_passphrase');
  assert.equal(await w.p.importKey([{ name: 'alice.key', text: async () => 'KEY' }, { name: 'alice.pub', text: async () => 'PUB' }]), false);
  assert.equal(w.byId['be-pub-setup-status'].textContent, "the passphrase doesn't open your key");
  w.s.all.importKey = SET;
  w.s.all.state = SET;
  assert.equal(await w.p.importKey([{ name: 'alice.key', text: async () => 'KEY' }, { name: 'alice.pub', text: async () => 'PUB' }]), true);
  assert.deepEqual(w.s.calls.find((c) => c[0] === 'importKey' && c[1].key === 'KEY')[1], { key: 'KEY', pub: 'PUB', passphrase: 'correct horse battery', prefix: 'alice', name: 'A' });
  assert.equal(await w.p.importKey(null), false, 'no files');
  w.s.all.exportKey = { 'alice.key': 'K', 'alice.pub': 'P' };
  await w.p.exportKey();
  assert.deepEqual(w.saved.map((f) => [f.name, new TextDecoder().decode(f.bytes)]), [['alice.key', 'K'], ['alice.pub', 'P']]);
  assert.match(w.byId['be-pub-key-status'].textContent, /^Saved alice\.key, alice\.pub: the \.key is still encrypted/);
  w.s.all.newKey = I18n.fail('passphrase_short', 'error_publish_passphrase_short');
  assert.equal(await w.p.newKey(), false);
  w.s.all.newKey = SET;
  w.s.all.state = { ...SET, keyId: '0011223344556677', keyChange: { from: 'A1B2C3D4E5F60718', to: '0011223344556677', at: 'now' }, previous: [{ keyId: 'A1B2C3D4E5F60718', signed: true }] };
  w.byId['be-pub-old-pass'].value = 'old';
  w.byId['be-pub-new-pass'].value = 'new passphrase';
  assert.equal(await w.p.newKey(), true);
  assert.deepEqual(w.s.calls.filter((c) => c[0] === 'newKey').at(-1)[1], { passphrase: 'new passphrase', oldPassphrase: 'old' });
  assert.match(w.byId['be-pub-key-change'].textContent, /^Your key changed from A1B2C3D4E5F60718 to 0011223344556677: the old key signed/);
  w.s.all.state = { ...SET, keyId: '0011223344556677', previous: [{ keyId: 'A1B2C3D4E5F60718', signed: false }] };
  await w.p.refresh();
  assert.match(w.byId['be-pub-key-change'].textContent, /without a signed statement: others must add your repository again/);
});

test('the adapters to tick: what each is published as, why one can\'t be; a publish\'s findings with their files, or the zip', async () => {
  const w = world({ state: SET });
  await w.p.refresh();
  const items = w.byId['be-pub-list'].children;
  assert.equal(items.length, 3);
  assert.equal(items[0].children[1].textContent, 'A site script of data only, published as site-recipes/bank.example.json');
  assert.equal(items[1].children[1].textContent, 'A site script with code, published as alice.example-bank It repairs ilconto.example-bank 1.0.0.');
  assert.equal(items[2].children[0].children[0].disabled, true);
  assert.match(items[2].children[2].textContent, /no synthetic site/);
  assert.equal(items[0].children.length, 4, 'what changed and, for a recipe without one, its country');
  assert.equal(items[1].children.length, 3);
  w.byId['be-pub-none'].hidden = false;
  // Nothing ticked: the publishing says so.
  w.s.all.prepare = I18n.fail('nothing_chosen', 'error_publish_none');
  await w.p.publish();
  assert.equal(w.byId['be-pub-status'].textContent, 'tick a site script to publish');
  // Ticked, with what changed and a country.
  items[0].children[0].children[0].checked = true;
  items[0].children[2].value = 'First.';
  items[0].children[3].value = 'ca';
  items[1].children[0].children[0].checked = true;
  w.byId['be-pub-passphrase'].value = 'correct horse battery';
  w.s.all.prepare = { findings: [{ id: 'local.example-bank', file: 'pages/a.html', rule: 'seen', text: '<p>x</p>' }, { id: 'local.example-bank', file: 'pages/site.json', rule: 'token_not_synthetic', text: '{}' }, { id: 'local.example-bank', file: 'b', rule: 'digits', text: '' }] };
  await w.p.publish();
  assert.deepEqual(w.s.calls.filter((c) => c[0] === 'prepare').at(-1)[1], { ids: ['local.example-bank-ai', 'local.example-bank'], passphrase: 'correct horse battery', details: { 'local.example-bank-ai': { changes: 'First.', country: 'ca' }, 'local.example-bank': { changes: '' } } });
  assert.equal(w.byId['be-pub-passphrase'].value, '');
  assert.match(w.byId['be-pub-status'].textContent, /^Nothing was published/);
  const found = w.byId['be-pub-findings'].children;
  assert.equal(found[0].children[0].textContent, 'local.example-bank, pages/a.html: it holds a value seen on your live page or read by its check run.');
  assert.equal(found[1].children[0].textContent, 'local.example-bank, pages/site.json: it holds a token not marked SYNTHETIC.');
  assert.equal(found[2].children[0].textContent, 'local.example-bank, b: digits.');
  assert.equal(found[0].children[1].children[1].textContent, '<p>x</p>', 'the file, to read');
  assert.equal(w.saved.length, 0, 'nothing saved');
  // Clean: the zip saved, the upload's guidance shown.
  w.s.all.prepare = { files: { 'index.json': '{}\n', 'index.json.minisig': 'sig\n', 'adapters/alice.example-bank.json': '{}\n' }, index: { packs: [{}] } };
  await w.p.publish();
  assert.equal(w.byId['be-pub-status'].textContent, 'Saved alice-adapters.zip: 1 packs, signed.');
  assert.equal(w.byId['be-pub-done'].hidden, false);
  assert.deepEqual(Object.keys(unzipSync(w.saved[0].bytes)).sort(), ['adapters/alice.example-bank.json', 'index.json', 'index.json.minisig']);
  assert.deepEqual([w.saved[0].name, w.saved[0].type], ['alice-adapters.zip', 'application/zip']);
  w.p.save();
  assert.equal(w.saved.length, 2, 'saved again');
});

test('the address uploaded to: https only, then what others are given', async () => {
  const w = world({ state: { ...SET, address: 'https://alice.example/old/' } });
  await w.p.refresh();
  assert.equal(w.byId['be-pub-address'].value, 'https://alice.example/old/');
  w.s.all.setAddress = I18n.fail('address_invalid', 'error_publish_address_file');
  w.byId['be-pub-address'].value = 'file:///home/me/';
  assert.equal(await w.p.address(), null);
  assert.match(w.byId['be-pub-address-status'].textContent, /^a local folder is only where the files are prepared/);
  assert.equal(w.byId['be-pub-give'].hidden, true);
  w.s.all.setAddress = { ...SET, address: 'https://alice.example/adapters/' };
  assert.equal(await w.p.address(), 'https://alice.example/adapters/');
  assert.equal(w.byId['be-pub-give'].textContent, "Give others:\nAddress: https://alice.example/adapters/\nPublic key: RWQYB/bl1MOyoVSYNTHETICKEYSYNTHETICKEYSYNTHETICKEY1234\nName: Alice's adapters");
  assert.equal(w.byId['be-pub-give'].hidden, false);
});

test('its buttons, and in the browser the page starts itself over its own crypto and the pinned scans', async () => {
  const w = world({ state: SET });
  await w.p.refresh();
  for (const id of ['be-pub-setup-ok', 'be-pub-import-ok', 'be-pub-export', 'be-pub-new-key-ok', 'be-pub-go', 'be-pub-address-ok']) assert.equal(w.byId[id].listeners.click.length, 1, id);
  w.s.all.exportKey = {};
  await Promise.all(w.byId['be-pub-export'].click());
  w.s.all.prepare = { files: { 'index.json': '{}' }, index: { packs: [] } };
  await Promise.all(w.byId['be-pub-go'].click());
  w.byId['be-pub-save'].click();
  w.s.all.setAddress = SET;
  for (const id of ['be-pub-setup-ok', 'be-pub-new-key-ok', 'be-pub-address-ok']) await Promise.all(w.byId[id].click());
  await Promise.all(w.byId['be-pub-import-ok'].click());
  assert.ok(w.s.calls.some((c) => c[0] === 'setAddress'));

  // In a page: its environment (Web Crypto, vendor/libs, Il Conto's pinned scans) and its start.
  const runtime = load('tests/helpers/ilconto-runtime.cjs');
  const store = {};
  const links = [];
  const revoked = [];
  const root = {
    chrome: {
      storage: { local: { get: async (k) => ({ [k]: structuredClone(store[k]) }), set: async (v) => Object.assign(store, structuredClone(v)) } },
      runtime: { getURL: (file) => `chrome-extension://synthetic/${file}` },
    },
    crypto: globalThis.crypto,
    IlContoLibs: { strToU8, zipSync, blake2b, scryptAsync },
    IlContoKeys: load('runner/keys.js'),
    IlContoPacks: load('runner/packs.js'),
    IlContoPublishing: load('runner/publishing.js'),
    IlContoDraft: load('runner/draft.js'),
    IlContoRecipeAdapter: runtime.recipes,
    IlContoAdapterRuntime: runtime,
    IlContoGitHub: load('runner/github.js'),
    IlContoSubmit: load('runner/submit.js'),
    // The extension's own files only (Submit's target as built in, the bundled adapters); no network.
    fetch: async (url) => {
      const own = { 'chrome-extension://synthetic/catalogue/submit.json': fs.readFileSync(path.join(ROOT, 'catalogue/submit.json'), 'utf8'), 'chrome-extension://synthetic/runner/adapters/bundled.json': '{"adapters":{}}' };
      if (!Object.prototype.hasOwnProperty.call(own, url)) throw new Error('no network in this test');
      return { json: async () => JSON.parse(own[url]) };
    },
    document: { createElement: () => ({ click() { links.push(this); }, remove() { this.removed = true; } }), body: { appendChild: () => {} } },
    URL: { createObjectURL: () => 'blob:synthetic', revokeObjectURL: (u) => revoked.push(u) },
    Blob,
    setTimeout: (fn) => fn(),
  };
  const env = page.environment(root);
  const made = await env.publishing.setup({ prefix: 'alice', name: 'A', passphrase: 'correct horse battery' });
  assert.match(made.keyId, /^[0-9A-F]{16}$/);
  assert.deepEqual(Object.keys(await env.publishing.exportKey()), ['alice.key', 'alice.pub']);
  env.save('alice-adapters.zip', new Uint8Array([1]), 'application/zip');
  assert.deepEqual([links[0].href, links[0].download, links[0].removed, revoked], ['blob:synthetic', 'alice-adapters.zip', true, ['blob:synthetic']]);
  assert.deepEqual(await env.publishing.publishable(), []);

  // Started in a page: it draws itself from the publishing's state.
  const { doc, byId } = dom(IDS);
  const ctx = inBrowser(['runner/publish-page.js'], {
    ...root,
    document: { ...doc, querySelectorAll: () => [] },
    navigator: { language: 'en' },
  });
  await ctx.IlContoPublishPage.ready;
  assert.equal(byId['be-pub-key'].hidden, false, 'set up in this profile');
  assert.equal(byId['be-pub-who'].textContent, 'Publishing as A: your site scripts are alice.<site>, signed with key ' + made.keyId + '.');
  // Submit, as built in: open, the repository being public.
  assert.equal(byId['be-sub'].hidden, false);
  assert.equal(byId['be-sub-state'].textContent, 'Submissions are open: a pull request on porelli/ilconto-extension, from your GitHub account.');
  assert.equal(byId['be-sub-none'].hidden, false);
  assert.deepEqual(plain(await env.submit.state()), { config: {
    open: true, forge: 'github', repository: 'porelli/ilconto-extension', url: 'https://github.com/porelli/ilconto-extension',
    catalogue: { address: 'https://porelli.github.io/ilconto-extension/', key: 'RWSbjDAwCVXB9DGb5pVpILai+WQCp4OGlq/HNK2qumRNC4fM2vtGplqV' },
    sendTo: 'https://github.com/porelli/ilconto-extension/issues/new',
  }, adapters: [] });
});

test('GitHub, optional: signed in from the page with the browser\'s leave, publishing there, forgotten; the feedback address', async () => {
  const w = world({ state: SET });
  await w.p.refresh();
  assert.deepEqual([w.byId['be-gh'].hidden, w.byId['be-gh-in'].hidden, w.byId['be-gh-out'].hidden, w.byId['be-pub-go-github'].hidden], [false, false, true, true]);
  assert.equal(w.byId['be-gh-state'].textContent, 'Not signed in to GitHub.');
  w.granted.value = false;
  assert.equal(await w.p.signIn(), false);
  assert.equal(w.byId['be-gh-status'].textContent, 'The extension needs your leave to reach api.github.com from this page.');
  w.granted.value = true;
  w.s.all.signInGitHub = I18n.fail('denied', 'error_github_no_write', { repo: 'alice/adapters' });
  Object.assign(w.byId['be-gh-repo'], { value: 'alice/adapters' });
  Object.assign(w.byId['be-gh-token'], { value: 'github_pat_SYNTHETIC_0123456789abcdefghij' });
  Object.assign(w.byId['be-gh-pass'], { value: 'correct horse battery' });
  assert.equal(await w.p.signIn(), false);
  assert.match(w.byId['be-gh-status'].textContent, /may not write alice\/adapters's contents/);
  const signed = { ...SET, github: { repo: 'alice/adapters', branch: 'main', private: false, at: 'now' }, address: 'https://raw.githubusercontent.com/alice/adapters/main/', feedback: 'https://github.com/alice/adapters/issues' };
  w.s.all.signInGitHub = signed;
  w.s.all.state = signed;
  assert.equal(await w.p.signIn(), true);
  assert.deepEqual(w.s.calls.filter((c) => c[0] === 'signInGitHub').at(-1)[1], { token: 'github_pat_SYNTHETIC_0123456789abcdefghij', repo: 'alice/adapters', passphrase: 'correct horse battery' });
  assert.deepEqual([w.byId['be-gh-token'].value, w.byId['be-gh-pass'].value], ['', ''], 'the token and passphrase are cleared');
  assert.equal(w.byId['be-gh-state'].textContent, 'Signed in to GitHub for alice/adapters: publishing commits to main.');
  assert.deepEqual([w.byId['be-gh-in'].hidden, w.byId['be-gh-out'].hidden, w.byId['be-pub-go-github'].hidden], [true, false, false]);
  assert.equal(w.byId['be-pub-feedback'].value, 'https://github.com/alice/adapters/issues');
  // Publish to GitHub: the same adapters, committed there; what others add said.
  w.byId['be-pub-list'].children[1].children[0].children[0].checked = true;
  w.byId['be-pub-passphrase'].value = 'correct horse battery';
  w.s.all.publishGitHub = { commit: 'abcdef0123456789abcdef', address: signed.address, index: { packs: [{}] }, files: {} };
  await w.p.publish(true);
  assert.equal(w.s.calls.filter((c) => c[0] === 'publishGitHub').length, 1);
  assert.equal(w.byId['be-pub-status'].textContent, 'Committed 1 packs to GitHub (abcdef012345).');
  assert.match(w.byId['be-pub-give'].textContent, /Address: https:\/\/raw\.githubusercontent\.com\/alice\/adapters\/main\//);
  assert.equal(w.saved.length, 0, 'no zip');
  w.s.all.publishGitHub = { findings: [{ id: 'local.example-bank', file: 'pages/a.html', rule: 'seen', text: '' }] };
  await w.p.publish(true);
  assert.match(w.byId['be-pub-status'].textContent, /^Nothing was published/);
  // The feedback address.
  w.s.all.setFeedback = I18n.fail('feedback_invalid', 'error_publish_feedback');
  assert.equal(await w.p.feedback(), null);
  assert.equal(w.byId['be-pub-key-status'].textContent, 'the feedback address must be https');
  w.s.all.setFeedback = { ...signed, feedback: 'https://tracker.example/' };
  assert.equal(await w.p.feedback(), 'https://tracker.example/');
  assert.match(w.byId['be-pub-key-status'].textContent, /^Kept: your next publish names https:\/\/tracker\.example\//);
  w.s.all.setFeedback = { ...signed, feedback: null };
  assert.equal(await w.p.feedback(), null);
  assert.match(w.byId['be-pub-key-status'].textContent, /^No feedback address/);
  // Forgotten: the token deleted, the browser's leave given back, GitHub's revocation linked.
  w.s.all.forgetGitHub = { revoke: 'https://github.com/settings/personal-access-tokens' };
  w.s.all.state = SET;
  assert.equal(await w.p.forget(), 'https://github.com/settings/personal-access-tokens');
  assert.deepEqual(w.granted.removed, [{ origins: ['https://api.github.com/*'] }]);
  assert.match(w.byId['be-gh-status'].textContent, /Revoke it on GitHub too/);
  assert.equal(w.byId['be-gh-revoke'].attributes.href, 'https://github.com/settings/personal-access-tokens');
  for (const id of ['be-gh-signin', 'be-gh-forget', 'be-pub-feedback-ok', 'be-pub-go-github']) assert.equal(w.byId[id].listeners.click.length, 1, id);
  await Promise.all([...w.byId['be-gh-signin'].click(), ...w.byId['be-gh-forget'].click(), ...w.byId['be-pub-feedback-ok'].click(), ...w.byId['be-pub-go-github'].click()]);
});

test('Submit to Il Conto: closed, it says submissions open later and saves the submission as a zip; open, with GitHub, a pull request', async () => {
  const adapters = [
    { id: 'local.example-bank-code', name: 'Example Bank (AI code)', version: '0.1.0', as: 'example-bank-code', why: null, submitted: null },
    { id: 'local.example-bank-ai', name: 'Example Bank (AI)', version: '0.1.0', as: 'example-bank-ai', why: 'error_submit_recipe', submitted: { id: 'ilconto.x', version: '0.1.0', pull: null, saved: true } },
  ];
  const closed = { config: { open: false, repository: null, sendTo: null }, adapters };
  const w = world({ state: SET }, { state: closed });
  await w.p.refresh();
  assert.equal(w.byId['be-sub'].hidden, false);
  assert.equal(w.byId['be-sub-state'].textContent, "Submissions open when the extension's repository is public. Until then you can save the submission (its files and description, as a zip) and keep it.");
  assert.equal(w.byId['be-sub-send'].textContent, 'Where to send it is said here once submissions open.');
  assert.deepEqual([w.byId['be-sub-pull'].hidden, w.byId['be-sub-github'].hidden, w.byId['be-sub-needs-github'].hidden, w.byId['be-sub-none'].hidden, w.byId['be-sub-form'].hidden], [true, true, true, true, true]);
  const [ready, recipe] = w.byId['be-sub-list'].children;
  assert.deepEqual(ready.children.map((c) => c.textContent), ['Example Bank (AI code) 0.1.0', 'Proposed as ilconto.example-bank-code', 'Submit Example Bank (AI code)']);
  assert.deepEqual(recipe.children.map((c) => c.textContent), [
    'Example Bank (AI) 0.1.0',
    'Example Bank (AI) is data only: Submit takes site scripts with code for now, as the extension ships none of data only; publishing shares it',
    'Submission saved (0.1.0).',
  ]);
  // Its form, proposed; then saved.
  await Promise.all(ready.children[2].click());
  assert.deepEqual([w.byId['be-sub-form'].hidden, w.byId['be-sub-name'].value, w.focused.id], [false, 'example-bank-code', w.byId['be-sub-name']]);
  w.byId['be-sub-desc'].value = 'Reads the accounts.';
  w.byId['be-sub-certify'].checked = true;
  w.sub.all.save = { files: { 'SUBMISSION.md': '## x\n' }, name: 'example-bank-code', id: 'ilconto.example-bank-code', version: '0.1.0', sendTo: null };
  await Promise.all(w.byId['be-sub-save'].click());
  assert.deepEqual(w.sub.calls.find((c) => c[0] === 'save')[1], { id: 'local.example-bank-code', said: { name: 'example-bank-code', description: 'Reads the accounts.', descriptionFr: '', change: '', changeFr: '', certify: true } });
  assert.equal(w.saved.at(-1).name, 'ilconto-submission-example-bank-code-0.1.0.zip');
  assert.deepEqual(Object.keys(unzipSync(w.saved.at(-1).bytes)), ['SUBMISSION.md']);
  assert.equal(w.byId['be-sub-status'].textContent, 'Saved ilconto-submission-example-bank-code-0.1.0.zip. Where to send it is said here once submissions open.');
  // With somewhere to send it, said.
  w.sub.all.save = { ...w.sub.all.save, sendTo: 'mailto:submissions@ilconto.example' };
  await w.p.submitSave();
  assert.equal(w.byId['be-sub-status'].textContent, 'Saved ilconto-submission-example-bank-code-0.1.0.zip. Send the saved zip to mailto:submissions@ilconto.example.');
  // Findings stop it, each shown; a refusal is said.
  w.sub.all.save = { findings: [{ id: 'local.example-bank-code', file: 'pages/accounts.html', rule: 'seen', text: '<p>x</p>' }] };
  const savedBefore = w.saved.length;
  await w.p.submitSave();
  assert.equal(w.saved.length, savedBefore);
  assert.match(w.byId['be-sub-status'].textContent, /^Nothing was submitted: the scans found what follows/);
  assert.equal(w.byId['be-sub-findings'].children.length, 1);
  w.sub.all.save = I18n.fail('id_taken', 'error_submit_taken', { id: 'ilconto.example-bank-code' });
  assert.equal(await w.p.submitSave(), null);
  assert.equal(w.byId['be-sub-status'].textContent, 'the catalogue already has ilconto.example-bank-code: choose another name');

  // Open, not signed in to GitHub: said; signed in: a pull request.
  w.sub.all.state = { config: { open: true, repository: 'ilconto/ilconto-extension', sendTo: 'https://ilconto.example/submit' }, adapters };
  await w.p.refresh();
  assert.equal(w.byId['be-sub-state'].textContent, 'Submissions are open: a pull request on ilconto/ilconto-extension, from your GitHub account.');
  assert.equal(w.byId['be-sub-send'].textContent, 'Send the saved zip to https://ilconto.example/submit.');
  assert.deepEqual([w.byId['be-sub-pull'].hidden, w.byId['be-sub-needs-github'].hidden, w.byId['be-sub-form'].hidden], [true, false, false]);
  w.s.all.state = { ...SET, github: { repo: 'alice/adapters', branch: 'main', private: false, at: 'now' } };
  await w.p.refresh();
  assert.deepEqual([w.byId['be-sub-pull'].hidden, w.byId['be-sub-github'].hidden, w.byId['be-sub-needs-github'].hidden], [false, false, true]);
  w.byId['be-sub-pass'].value = 'correct horse battery';
  w.sub.all.pullRequest = { pull: { url: 'https://github.com/ilconto/ilconto-extension/pull/7', number: 7 }, branch: 'submit/example-bank-code-0.1.0', repository: 'alice/ilconto-extension', files: {} };
  await Promise.all(w.byId['be-sub-pull'].click());
  assert.equal(w.sub.calls.find((c) => c[0] === 'pullRequest')[1].passphrase, 'correct horse battery');
  assert.equal(w.byId['be-sub-pass'].value, '', 'the passphrase is cleared');
  assert.equal(w.byId['be-sub-status'].textContent, 'Pull request #7 opened: https://github.com/ilconto/ilconto-extension/pull/7');
  w.sub.all.pullRequest = { findings: [{ id: 'local.example-bank-code', file: 'harness.json', rule: 'token_not_synthetic', text: '{}' }] };
  await w.p.submitPull();
  assert.match(w.byId['be-sub-status'].textContent, /^Nothing was submitted/);
  w.sub.all.pullRequest = I18n.fail('not_certified', 'error_submit_certify');
  assert.equal(await w.p.submitPull(), null);
  assert.equal(w.byId['be-sub-status'].textContent, 'tick that you may submit it under its licence first');
  // A pull request opened shows on the adapter; an adapter no longer ready closes the form.
  w.sub.all.state = { config: { open: true, repository: 'ilconto/ilconto-extension', sendTo: null }, adapters: [{ ...adapters[0], why: 'error_submit_unpublished', submitted: { id: 'ilconto.example-bank-code', version: '0.1.0', pull: { url: 'https://github.com/ilconto/ilconto-extension/pull/7', number: 7 }, saved: false } }] };
  await w.p.refresh();
  assert.equal(w.byId['be-sub-list'].children[0].children.at(-1).textContent, 'Submitted (0.1.0): https://github.com/ilconto/ilconto-extension/pull/7');
  assert.deepEqual([w.byId['be-sub-form'].hidden, w.byId['be-sub-none'].hidden], [true, false]);
});
