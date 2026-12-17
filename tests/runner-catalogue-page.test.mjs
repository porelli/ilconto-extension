// The catalogue page (runner/catalogue-page.js), on a small fake DOM: the
// entries as the app shows them, adding once approved (then signing in), an
// update that asks for more, the repositories, and "Copy as a new site script".
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { strToU8, unzipSync, zipSync } from 'fflate';
import { createTar, parseTar } from 'nanotar';

import { load } from './helpers/runner.mjs';

const page = load('runner/catalogue-page.js');
const I18n = load('runner/i18n.js');

/** Just enough DOM for the page: elements by id, children, text, events, properties. */
function dom(ids) {
  const make = (tag) => {
    const el = {
      tag, children: [], dataset: {}, hidden: false, className: '', listeners: {}, attributes: {}, value: '',
      get textContent() { return el.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(''); },
      set textContent(v) { el.children = [String(v)]; },
      append: (...kids) => el.children.push(...kids),
      appendChild: (kid) => el.children.push(kid),
      replaceChildren: (...kids) => { el.children = kids; },
      addEventListener: (type, fn) => { (el.listeners[type] ||= []).push(fn); },
      setAttribute: (name, value) => { el.attributes[name] = String(value); },
      click: () => (el.listeners.click || []).map((fn) => fn()),
      remove: () => { el.removed = true; },
      focus: () => { el.focused = true; },
    };
    return el;
  };
  const byId = Object.fromEntries(ids.map((id) => [id, make('div')]));
  const body = make('body');
  return { byId, body, make, doc: { getElementById: (id) => byId[id], createElement: make, body, querySelectorAll: () => [] } };
}
const IDS = ['be-repos', 'be-repos-empty', 'be-entries', 'be-entries-empty', 'be-repo-name', 'be-repo-url', 'be-repo-key', 'be-repo-add', 'be-repo-status',
  'be-approve', 'be-approve-lines', 'be-approve-ok', 'be-approve-cancel', 'be-approve-status', 'be-signin', 'be-copy', 'be-copy-lines', 'be-copy-add', 'be-copy-save'];

const NONE = { hosts: [], capabilities: [], storage: [], headers: [], captureHosts: [], writes: [], thirdParties: [] };
// Il Conto's own catalogue's: no "Not reviewed by Il Conto" (someone's repository is tested apart).
const REPO = { id: 'repo-1', name: 'Example adapters', url: 'https://catalogue.example/', keyId: 'ABCD', added: 'now', official: true };
const ENTRY = {
  repository: { id: 'repo-1', name: 'Example adapters', url: 'https://catalogue.example/', keyId: 'ABCD', official: true },
  source: 'adapter',
  id: 'example.example-bank',
  name: 'Example Bank',
  version: '1.1.0',
  description: { en: 'Accounts and statements.', fr: 'Comptes et relevés.' },
  institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
  countries: ['CA'],
  outputs: ['accounts', 'statements', 'grants', 'other'],
  maintainers: ['a-maintainer'],
  review: { state: 'reviewed', reviewers: ['a-reviewer', 'b-reviewer'] },
  changes: [{ version: '1.1.0', summary: { en: 'More.', fr: 'Plus.' } }, { version: '1.0.0', summary: { en: 'First.' } }],
  hosts: ['bank.example', 'cdn.bank.example'],
  third_parties: [{ domain: 'cdn.example', purpose: 'its documents', may: ['scripts', 'images'] }],
  grants: ['cdn.example (scripts, images)'],
  trust: ['page_script', 'capture_header'],
  reads: ['read_storage', 'download'],
  storage: ['eb_session'],
  capture: { headers: ['authorization'], hosts: ['bank.example'] },
  writes: [{ method: 'POST', url: 'https://bank.example/graphql', graphql: true }, { method: 'POST', url: 'https://bank.example/search', graphql: false }, { method: 'POST', url: 'https://bank.example/token', refresh: true }],
  icon: 'data:image/svg+xml;base64,PHN2Zy8+',
  pack: { sha256: 'a'.repeat(64) },
  installed: null,
  waiting: null,
  elsewhere: null,
};
const RECIPE = {
  ...ENTRY, source: 'recipe', id: 'recipe.bank.example', name: 'Example Bank', version: '2026.11.0', review: null, changes: [], countries: [], description: undefined,
  trust: [], reads: [], storage: [], capture: null, writes: [], third_parties: [], icon: 'javascript:alert(1)', outputs: ['accounts'],
};

function fakeApi(over = {}) {
  const sent = [];
  const answers = {
    'catalogue-repositories': [REPO],
    'catalogue-entries': [ENTRY, RECIPE],
    'catalogue-repository-add': REPO,
    'catalogue-refresh': { entries: 2, problems: [], updated: [] },
    'catalogue-repository-remove': { origins: [] },
    'catalogue-review': { ...ENTRY, update: null, replaces: null, approve: { version: '1.1.0', sha256: 'a'.repeat(64) } },
    'catalogue-install': ENTRY.id,
    'catalogue-copy': { id: 'copy.example.example-bank', folder: 'copy.example.example-bank', manifest: { id: 'copy.example.example-bank', hosts: ['bank.example'] }, source: 'code', package: 'copy.example.example-bank.ilconto-adapter', files: { 'adapter.json': '{}\n', 'adapter.js': 'code', SHA256SUMS: 'sums\n', 'pages/a.html': '<p>' } },
    'adapter-review': { id: 'copy.example.example-bank', name: 'Example Bank (copy)', version: '0.1.0', hosts: ['bank.example'], third_parties: [{ host: 'cdn.example', purpose: 'its documents', may: ['scripts', 'reads'] }], grants: ['cdn.example (scripts, reads)'], writes: [], trust: ['page_script'], update: null },
    'adapter-install': 'copy.example.example-bank',
    ...over,
  };
  const api = {
    sent,
    answers,
    runtime: {
      sendMessage: async (m) => {
        sent.push(m);
        const a = answers[m.action];
        if (a instanceof Error) return { ok: false, error: { message: a.message } };
        if (a === 'silent') return undefined;
        return { ok: true, value: typeof a === 'function' ? a(m) : structuredClone(a) };
      },
    },
    permissions: { contains: async () => false, request: async () => true, remove: async (p) => { sent.push(['remove', p]); return true; } },
    tabs: { create: async (d) => sent.push(['create', d]) },
  };
  return api;
}

const texts = (el) => el.children.map((c) => c.textContent);

test('the words the page uses: review states, what an update adds, what the person approves', () => {
  assert.equal(page.reviewText(ENTRY), 'Reviewed by a-reviewer, b-reviewer');
  assert.equal(page.reviewText({ ...ENTRY, review: { state: 'unreviewed', reviewers: [] } }), 'Unreviewed: nobody has reviewed this version');
  assert.equal(page.reviewText(RECIPE), "Data only, no code: Il Conto's engine runs it");
  assert.deepEqual(page.addedLines(NONE), []);
  assert.deepEqual(page.addedLines({
    hosts: ['api.bank.example'], capabilities: ['page_script', 'download', 'pdf'], storage: ['k'], headers: ['x-auth'], captureHosts: ['api.bank.example'], writes: ['POST https://bank.example/q'], thirdParties: ['cdn.example (scripts, reads)'],
  }), [
    'It adds domains: api.bank.example.',
    'It now runs code in the page: this needs your trust.',
    'It now downloads files.',
    'It now reads the PDF statements this run saved; makes no request.',
    "It reads more of the page's storage: k.",
    'It reads more headers: x-auth.',
    'It reads headers sent to more hosts: api.bank.example.',
    'It may send more: POST https://bank.example/q.',
    'It lets the page load more from third parties: cdn.example (scripts, reads).',
  ]);
  const added = page.approval({ ...ENTRY, update: null, replaces: null });
  assert.equal(added.button, 'Approve and add');
  assert.deepEqual(added.lines, [
    'Example Bank 1.1.0, from Example adapters. Reviewed by a-reviewer, b-reviewer.',
    'It may reach only: bank.example, cdn.bank.example.',
    "cdn.example isn't Example Bank's. Allowed by the site script: its documents. During a run the page may load its scripts and pictures (GET only) from it; nothing else, no frame, no write.",
    'It may send: POST https://bank.example/graphql (GraphQL queries only); POST https://bank.example/search; POST https://bank.example/token (token refresh).',
    'It runs code in the page: this needs your trust.',
    'It reads headers the page sends: this needs your trust.',
    'It reads the headers authorization sent to bank.example.',
    "It reads the page's storage: eb_session.",
    'It downloads files from those domains.',
    'It runs in the page, held to those sites.',
  ]);
  // A page cookie it reads, flagged and named (Il Conto's ADR-1246); an update adding one says so.
  assert.deepEqual(page.approval({ ...ENTRY, trust: ['read_cookie'], capture: null, storage: [], reads: [], cookies: ['csrftoken'], update: null, replaces: null }).lines.slice(-3), [
    "It reads cookies of the site's page: this needs your trust.",
    "It reads these cookies of the site's page: csrftoken.",
    'It runs in the page, held to those sites.',
  ]);
  // What Il Conto tells it it already has (its `known`, ADR-1329): at approval, and what an update adds of it.
  assert.deepEqual(page.approval({ ...ENTRY, known: ['receipts'], update: null, replaces: null }).lines.slice(3, 5), [
    'Il Conto tells this site script which orders and receipts it already has from Example Bank.',
    'Their numbers only, never names or amounts, and only yours, for a run that sends to your Il Conto alone: it skips the pages it would only read again.',
  ]);
  assert.deepEqual(page.addedLines({ ...NONE, known: ['receipts', 'item_details', 'other'] }), ["Il Conto would newly tell it which orders and receipts it already has, which items' details it already has."]);
  assert.deepEqual(page.knownLines(undefined, []), []);
  assert.deepEqual(page.addedLines({ ...NONE, capabilities: ['read_cookie'], cookies: ['csrftoken'] }), [
    "It now reads cookies of the site's page: this needs your trust.",
    "It reads more cookies of the site's page: csrftoken.",
  ]);
  assert.deepEqual(page.approval({ ...ENTRY, reads: ['pdf'], update: null, replaces: null }).lines.slice(-2), [
    'It reads the PDF statements this run saved; makes no request.',
    'It runs in the page, held to those sites.',
  ]);
  const update = page.approval({ ...ENTRY, update: { version: '1.0.0', added: { ...NONE, hosts: ['cdn.bank.example'] } }, replaces: 'your local site script of that id' });
  assert.equal(update.button, 'Approve and update');
  assert.deepEqual(update.lines.slice(0, 4), [
    'It replaces your local site script of that id.',
    'This updates Example Bank 1.0.0 to 1.1.0.',
    'It asks for more, which needs your approval:',
    'It adds domains: cdn.bank.example.',
  ]);
  assert.equal(page.approval({ ...RECIPE, update: { version: '2026.10.0', added: NONE }, replaces: null }).lines[1], 'It asks for nothing new.');
  assert.ok(page.approval({ ...RECIPE, update: null, replaces: null }).lines.includes('It sends nothing: it only reads.'));
  // The known blocked hosts with their notes, which stay blocked (ADR-1011).
  const known = page.approval({ ...ENTRY, update: null, replaces: null, known_blocked: [{ host: 'tracker.example', note: 'A synthetic tracker, not needed, blocked' }] });
  assert.deepEqual(known.lines.slice(3, 5), [I18n.say('en', page.KNOWN_BLOCKED), 'tracker.example: A synthetic tracker, not needed, blocked']);
  // The known page writes with their notes (ADR-1011's amendment of 2026-11-27).
  const writes = page.approval({ ...ENTRY, update: null, replaces: null, known_page_writes: [{ method: 'POST', url: 'https://broker.example/rb_{id}', note: 'A synthetic beacon, not needed, blocked' }] });
  assert.deepEqual(writes.lines.slice(3, 5), [I18n.say('en', page.KNOWN_WRITES), 'POST https://broker.example/rb_{id}: A synthetic beacon, not needed, blocked']);
  // What a refresh says of an update it put in place.
  const u = { id: 'example.example-bank', name: 'Example Bank', from: '1.0.0', to: '1.0.1', unreviewed: false, wasReviewed: false };
  assert.equal(page.updatedText(u), 'Updated Example Bank from 1.0.0 to 1.0.1: it asks for nothing new.');
  assert.equal(page.updatedText({ ...u, unreviewed: true, wasReviewed: true }),
    'Updated Example Bank from 1.0.0 to 1.0.1: it asks for nothing new. Nobody has reviewed 1.0.1, unlike 1.0.0: it runs unreviewed now.');
  assert.equal(page.updatedText({ ...u, unreviewed: true }),
    'Updated Example Bank from 1.0.0 to 1.0.1: it asks for nothing new. Nobody has reviewed 1.0.1: it runs unreviewed now.');
  // An entry's lines: in the page's language, and its state here.
  assert.deepEqual(page.entryLines(ENTRY, 'fr'), [
    'Comptes et relevés.',
    'Site script for Example Bank (CA)',
    'Fetches accounts, statements, equity grants, other',
    'Maintained by a-maintainer · from Example adapters',
    'Reviewed by a-reviewer, b-reviewer',
    'Reaches only bank.example, cdn.bank.example',
  ]);
  assert.equal(page.entryLines(ENTRY, 'de')[0], 'Accounts and statements.');
  assert.equal(page.entryLines(RECIPE, 'en')[0], 'Site script for Example Bank, data only');
  assert.equal(page.entryLines({ ...ENTRY, elsewhere: 'a local adapter' }, 'en').at(-1), 'Already added from a local adapter');
  assert.equal(page.entryLines({ ...ENTRY, installed: { version: '1.0.0' } }, 'en').at(-1), 'Added, version 1.0.0');
  assert.equal(page.entryLines({ ...ENTRY, installed: { version: '1.0.0' }, waiting: { version: '1.1.0', added: { ...NONE, hosts: ['x.example'] } } }, 'en').at(-1),
    'Added, version 1.0.0. Version 1.1.0 waits for your approval: It adds domains: x.example.');
  assert.equal(page.entryLines({ ...ENTRY, installed: { version: '1.0.0' }, waiting: { version: '1.1.0', added: NONE } }, 'en').at(-1),
    'Added, version 1.0.0. Version 1.1.0 waits for your approval.');
});

test("a copy's package is the tar Il Conto's package builder writes: three files, no owners or times, valid headers", () => {
  const files = { 'adapter.json': '{"id":"copy.x.y"}\n', 'adapter.js': 'x'.repeat(700), SHA256SUMS: 'a  adapter.js\nb  adapter.json\n', 'README.md': 'not in it' };
  const tar = page.packageOf(files, { createTar, strToU8 });
  assert.equal(tar.length % 512, 0);
  // Two zero blocks close it.
  assert.ok(tar.subarray(-1024).every((b) => b === 0));
  const entries = parseTar(tar);
  assert.deepEqual(entries.map((f) => [f.name, f.type, f.text]), [['adapter.json', 'file', files['adapter.json']], ['adapter.js', 'file', files['adapter.js']], ['SHA256SUMS', 'file', files.SHA256SUMS]]);
  for (const f of entries) assert.deepEqual([f.attrs.mode, f.attrs.uid, f.attrs.gid, f.attrs.mtime, f.attrs.user, f.attrs.group], ['0000644', 0, 0, 0, '', '']);
  // Each header's checksum is the sum of its bytes, its own field as spaces (what tar readers check).
  let at = 0;
  for (const f of entries) {
    const header = Buffer.from(tar.subarray(at, at + 512));
    const said = parseInt(header.subarray(148, 156).toString('latin1').replace(/\0.*$/s, '').trim(), 8);
    header.fill(0x20, 148, 156);
    assert.equal(said, header.reduce((sum, b) => sum + b, 0), f.name);
    assert.equal(header.subarray(257, 263).toString('latin1'), 'ustar\0');
    at += 512 + Math.ceil(f.size / 512) * 512;
  }
});

test('the page lists repositories and entries, icons as images only, changes per version, and its buttons', async () => {
  const { doc, byId } = dom(IDS);
  const api = fakeApi();
  const p = page.createPage(doc, api, 'en', null);
  await p.refresh();
  assert.equal(byId['be-repos-empty'].hidden, true);
  const repo = byId['be-repos'].children[0];
  assert.deepEqual(texts(repo).slice(0, 2), ['Example adapters', 'https://catalogue.example/ · key ABCD']);
  const [bank, recipe] = byId['be-entries'].children;
  assert.equal(bank.dataset.id, ENTRY.id);
  assert.equal(bank.dataset.repository, 'repo-1');
  const name = bank.children[0];
  assert.equal(name.children[0].tag, 'img');
  assert.equal(name.children[0].src, ENTRY.icon);
  assert.equal(name.textContent, 'Example Bank 1.1.0runs code in the page: needs trustreads headers the page sends: needs trust');
  assert.equal(recipe.children[0].children[0].tag, 'span', 'an icon that is no image is not shown');
  const changes = bank.children.find((c) => c.tag === 'details');
  assert.deepEqual(texts(changes.children[1]), ['1.1.0: More.', '1.0.0: First.']);
  assert.equal(recipe.children.find((c) => c.tag === 'details'), undefined);
  const buttons = (li) => li.children.at(-1).children.map((b) => b.textContent);
  assert.deepEqual(buttons(bank), ['Add', 'Copy as a new site script']);
  assert.deepEqual(buttons(recipe), ['Add']);
  assert.equal(bank.children.at(-1).children[1].attributes['aria-label'], 'Copy as a new site script: Example Bank', 'its name starts with what it shows (axe label-content-name-mismatch)');
  // Added already: no Add; an update waiting: Review the update.
  api.answers['catalogue-entries'] = [{ ...ENTRY, installed: { version: '1.0.0' } }, { ...RECIPE, installed: { version: '2026.10.0' }, waiting: { version: '2026.11.0', added: NONE } }];
  await p.refresh();
  assert.deepEqual(byId['be-entries'].children.map(buttons), [['Copy as a new site script'], ['Review the update']]);
  api.answers['catalogue-entries'] = [];
  api.answers['catalogue-repositories'] = [];
  await p.refresh();
  assert.equal(byId['be-entries-empty'].hidden, false);
  assert.equal(byId['be-repos-empty'].hidden, false);
});

test('adding a repository asks the browser for its host, then refreshes it and says what it found', async () => {
  const { doc, byId } = dom(IDS);
  const api = fakeApi();
  const p = page.createPage(doc, api);
  byId['be-repo-url'].value = 'not a url';
  assert.equal(await p.addRepository(), false);
  assert.equal(byId['be-repo-status'].textContent, 'Not added: the address is not a URL.');
  assert.equal(byId['be-repo-status'].attributes.role, 'alert');
  byId['be-repo-url'].value = 'https://catalogue.example/';
  byId['be-repo-name'].value = 'Example adapters';
  byId['be-repo-key'].value = 'RWQ...';
  api.permissions.request = async () => false;
  assert.equal(await p.addRepository(), false);
  assert.match(byId['be-repo-status'].textContent, /needs to reach catalogue\.example to read the repository/);
  api.permissions.request = async (wanted) => { api.sent.push(['request', wanted]); return true; };
  api.answers['catalogue-repository-add'] = new Error('https://catalogue.example/ is already a repository');
  assert.equal(await p.addRepository(), false);
  assert.equal(byId['be-repo-status'].textContent, 'Not added: https://catalogue.example/ is already a repository');
  api.answers['catalogue-repository-add'] = REPO;
  api.answers['catalogue-refresh'] = { entries: 1, problems: [], updated: [{ id: 'example.example-bank', name: 'Example Bank', from: '1.0.0', to: '1.0.1', unreviewed: false, wasReviewed: false }] };
  assert.equal(await p.addRepository(), true);
  assert.deepEqual(api.sent.find((m) => m[0] === 'request')[1], { origins: ['https://catalogue.example/*'] });
  assert.deepEqual(api.sent.find((m) => m.action === 'catalogue-repository-add'), { action: 'catalogue-repository-add', name: 'Example adapters', url: 'https://catalogue.example/', publicKey: 'RWQ...' });
  assert.equal(byId['be-repo-status'].textContent, 'Example adapters: 1 entry, the signature checked. Updated Example Bank from 1.0.0 to 1.0.1: it asks for nothing new.');
  assert.equal(byId['be-repo-status'].className, 'be-status success');
  // Its Refresh and Remove buttons.
  api.answers['catalogue-refresh'] = { entries: 2, problems: ['adapters/x: its SHA-256 isn\'t the index\'s'], updated: [] };
  await Promise.all(byId['be-repos'].children[0].children[2].click());
  assert.equal(byId['be-repo-status'].textContent, "Example adapters: 2 entries, the signature checked. Left out: adapters/x: its SHA-256 isn't the index's.");
  assert.equal(byId['be-repo-status'].className, 'be-status error');
  api.answers['catalogue-refresh'] = new Error("the index's signature doesn't verify");
  await p.refreshRepository(REPO);
  assert.equal(byId['be-repo-status'].textContent, "Example adapters wasn't refreshed: the index's signature doesn't verify");
  await Promise.all(byId['be-repos'].children[0].children[3].click());
  assert.equal(byId['be-repo-status'].textContent, 'Removed Example adapters. What you added from it stays, at the version you approved.');
  assert.deepEqual(api.sent.filter((m) => m.action === 'catalogue-repository-remove'), [{ action: 'catalogue-repository-remove', id: 'repo-1' }]);
  assert.equal(api.sent.find((m) => m[0] === 'remove'), undefined, 'a host something else reaches keeps its permission');
  // The host's permission goes back once nothing reaches it; one the browser keeps (a required host) is no failure.
  api.answers['catalogue-repository-remove'] = { origins: ['https://catalogue.example/*'] };
  await p.removeRepository(REPO);
  assert.deepEqual(api.sent.filter((m) => m[0] === 'remove'), [['remove', { origins: ['https://catalogue.example/*'] }]]);
  api.permissions.remove = async () => { throw new Error('You cannot remove required permissions.'); };
  await p.removeRepository(REPO);
  assert.equal(byId['be-repo-status'].textContent, 'Removed Example adapters. What you added from it stays, at the version you approved.');
  // The button calls it too, and an answer the background never gave is said.
  api.answers['catalogue-repository-add'] = 'silent';
  await Promise.all(byId['be-repo-add'].click());
  assert.equal(byId['be-repo-status'].textContent, "Not added: the extension didn't answer");
});

test('an entry is added once the person approved what it may do, the browser allowed its hosts; then sign in', async () => {
  const { doc, byId } = dom(IDS);
  const api = fakeApi();
  const p = page.createPage(doc, api);
  assert.equal(await p.approve(), false, 'nothing to approve yet');
  await p.refresh();
  await Promise.all(byId['be-entries'].children[0].children.at(-1).children[0].click());
  assert.equal(byId['be-approve'].hidden, false);
  assert.equal(byId['be-approve-ok'].textContent, 'Approve and add');
  assert.match(texts(byId['be-approve-lines']).join('\n'), /It may reach only: bank\.example, cdn\.bank\.example\./);
  api.permissions.request = async () => false;
  assert.equal(await p.approve(), false);
  assert.equal(byId['be-approve-status'].textContent, 'Example Bank needs to reach bank.example, cdn.bank.example: allow it to add it.');
  api.permissions.request = async () => true;
  api.answers['catalogue-install'] = new Error('Example Bank changed since you reviewed it');
  assert.equal(await p.approve(), false);
  assert.equal(byId['be-approve-status'].textContent, 'Not added: Example Bank changed since you reviewed it');
  api.answers['catalogue-install'] = ENTRY.id;
  assert.equal(await Promise.all(byId['be-approve-ok'].click()).then((r) => r[0]), true);
  assert.deepEqual(api.sent.find((m) => m.action === 'catalogue-install'), {
    action: 'catalogue-install', repository: 'repo-1', id: ENTRY.id, approved: { version: '1.1.0', sha256: 'a'.repeat(64), hosts: [...ENTRY.hosts, 'cdn.example (scripts, images)'] }, replace: false,
  });
  assert.equal(byId['be-approve'].hidden, true);
  assert.equal(byId['be-approve-status'].textContent, 'Added Example Bank 1.1.0. Sign in to Example Bank to use it.');
  assert.equal(byId['be-signin'].hidden, false);
  assert.equal(byId['be-signin'].textContent, 'Sign in to Example Bank');
  await Promise.all(byId['be-signin'].click());
  assert.deepEqual(api.sent.at(-1), ['create', { url: 'https://bank.example/' }]);
  // An update replacing another's: confirmed by approving it.
  api.answers['catalogue-review'] = { ...ENTRY, update: { version: '1.0.0', added: NONE }, replaces: 'the one from Other', approve: { version: '1.1.0', sha256: 'b'.repeat(64) } };
  api.permissions.contains = async () => true;
  await p.review(ENTRY);
  assert.equal(byId['be-approve-ok'].textContent, 'Approve and update');
  await p.approve();
  assert.equal(api.sent.filter((m) => m.action === 'catalogue-install').at(-1).replace, true);
  assert.match(byId['be-approve-status'].textContent, /^Updated Example Bank 1\.1\.0\./);
  // A review the background refuses; and Cancel.
  api.answers['catalogue-review'] = new Error('Example Bank 1.1.0 is already added');
  assert.equal(await p.review(ENTRY), null);
  assert.equal(byId['be-approve'].hidden, true);
  assert.equal(byId['be-approve-status'].textContent, 'Not added: Example Bank 1.1.0 is already added');
  api.answers['catalogue-review'] = { ...ENTRY, update: null, replaces: null, approve: {} };
  await p.review(ENTRY);
  await Promise.all(byId['be-approve-cancel'].click());
  assert.equal(byId['be-approve'].hidden, true);
  assert.equal(await p.approve(), false);
});

test('"Copy as a new site script": what the local copy may do, added once approved, and its files saved as a zip', async () => {
  const { doc, byId, body } = dom(IDS);
  const api = fakeApi();
  const urls = [];
  let timer = null;
  page.setRoot({
    URL: { createObjectURL: (blob) => { urls.push(blob); return 'blob:copy'; }, revokeObjectURL: (u) => urls.push(['revoked', u]) },
    Blob: class { constructor(parts, options) { this.parts = parts; this.type = options.type; } },
    setTimeout: (fn) => { timer = fn; },
  });
  const p = page.createPage(doc, api, 'en', { strToU8, zipSync, createTar });
  assert.equal(await p.addCopy(), false);
  assert.equal(p.saveCopy(), null);
  api.answers['catalogue-copy'] = new Error('only a site script with code can be copied as a new one');
  assert.equal(await p.copy(RECIPE), null);
  assert.equal(byId['be-copy'].hidden, true);
  assert.equal(byId['be-approve-status'].textContent, 'Not copied: only a site script with code can be copied as a new one');
  api.answers['catalogue-copy'] = fakeApi().answers['catalogue-copy'];
  await p.refresh();
  await Promise.all(byId['be-entries'].children[0].children.at(-1).children[1].click());
  assert.equal(byId['be-copy'].hidden, false);
  assert.deepEqual(texts(byId['be-copy-lines']), [
    'Example Bank (copy) 0.1.0, id copy.example.example-bank: a local, unreviewed site script of yours, made from Example Bank 1.1.0.',
    'It may reach only: bank.example.',
    "cdn.example isn't Example Bank's. Allowed by the site script: its documents. During a run the page may load its scripts and reads (GET only) from it; nothing else, no frame, no write.",
    'It sends nothing: it only reads.',
    'It runs code in the page: this needs your trust.',
  ]);
  api.permissions.request = async () => false;
  assert.equal(await p.addCopy(), false);
  assert.equal(byId['be-approve-status'].textContent, 'The copy needs to reach bank.example: allow it to add it.');
  api.permissions.request = async () => true;
  api.answers['adapter-install'] = new Error('adapter.js is larger than 1 MiB');
  assert.equal(await p.addCopy(), false);
  assert.equal(byId['be-approve-status'].textContent, 'Not added: adapter.js is larger than 1 MiB');
  api.answers['adapter-install'] = 'copy.example.example-bank';
  assert.equal(await Promise.all(byId['be-copy-add'].click()).then((r) => r[0]), true);
  assert.deepEqual(api.sent.find((m) => m.action === 'adapter-install'), { action: 'adapter-install', manifest: { id: 'copy.example.example-bank', hosts: ['bank.example'] }, source: 'code', json: '{}\n', approved: ['bank.example', 'cdn.example (scripts, reads)'] });
  assert.equal(byId['be-approve-status'].textContent, 'Added copy.example.example-bank, local and unreviewed: find it on the Site scripts page.');
  byId['be-copy-save'].click();
  const link = body.children[0];
  assert.equal(link.download, 'copy.example.example-bank.zip');
  assert.equal(link.href, 'blob:copy');
  assert.equal(link.removed, true);
  assert.equal(urls[0].type, 'application/zip');
  const files = unzipSync(urls[0].parts[0]);
  assert.deepEqual(Object.keys(files).sort(), [
    'copy.example.example-bank/SHA256SUMS', 'copy.example.example-bank/adapter.js', 'copy.example.example-bank/adapter.json',
    'copy.example.example-bank/copy.example.example-bank.ilconto-adapter', 'copy.example.example-bank/pages/a.html',
  ]);
  assert.equal(new TextDecoder().decode(files['copy.example.example-bank/adapter.js']), 'code');
  // The package an admin uploads as is: the three files, in a tar.
  assert.deepEqual(parseTar(files['copy.example.example-bank/copy.example.example-bank.ilconto-adapter']).map((f) => [f.name, f.text]),
    [['adapter.json', '{}\n'], ['adapter.js', 'code'], ['SHA256SUMS', 'sums\n']]);
  timer();
  assert.deepEqual(urls.at(-1), ['revoked', 'blob:copy']);
  // A second copy replaces the first, which it says.
  api.answers['adapter-review'] = { ...api.answers['adapter-review'], writes: [{ method: 'POST', url: 'https://bank.example/q' }], trust: [], update: { version: '0.1.0', added: [] } };
  await p.copy(ENTRY);
  assert.deepEqual(texts(byId['be-copy-lines']).filter((l) => /replaces|send/.test(l)), ['It replaces your copy 0.1.0.', 'It may send: POST https://bank.example/q.']);
  // Reviewing an entry puts the copy away.
  await p.review(ENTRY);
  assert.equal(byId['be-copy'].hidden, true);
  page.setRoot(globalThis);
});

test('in the browser the page starts itself, in the browser\'s language', async () => {
  const { doc, byId } = dom(IDS);
  const api = fakeApi();
  const at = { document: doc, navigator: { language: 'fr-CA' }, chrome: api, IlContoLibs: { strToU8, zipSync, createTar } };
  page.start(at);
  assert.equal(typeof at.IlContoCataloguePage.refresh, 'function');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(byId['be-entries'].children[0].children.find((c) => c.className === 'be-adapter-meta').textContent, 'Comptes et relevés.');
  const other = { document: dom(IDS).doc, navigator: {}, browser: fakeApi() };
  page.start(other);
  assert.equal(typeof other.IlContoCataloguePage.copy, 'function');
  page.setRoot(globalThis);
  // The file itself, as the page loads it.
  const { inBrowser } = await import('./helpers/runner.mjs');
  const realm = inBrowser(['runner/catalogue-page.js'], { document: dom(IDS).doc, navigator: { language: 'en' }, chrome: fakeApi() });
  assert.equal(typeof realm.IlContoCataloguePage.refresh, 'function');
});

test('"Review" of an update waiting for approval (Design C): the page opens at that entry\'s approval, focused; an entry no longer listed shows the list', async () => {
  const waiting = { ...ENTRY, installed: { version: '1.0.0' }, waiting: { version: '1.1.0', added: { ...NONE, hosts: ['api.bank.example'] } } };
  const update = { ...ENTRY, update: { version: '1.0.0', added: { ...NONE, hosts: ['api.bank.example'] } }, replaces: null, approve: { version: '1.1.0', sha256: 'a'.repeat(64) } };
  const { doc, byId } = dom(IDS);
  const api = fakeApi({ 'catalogue-entries': [waiting, RECIPE], 'catalogue-review': update });
  let scrolled = null;
  byId['be-approve'].scrollIntoView = (o) => { scrolled = o; };
  let focused = 0;
  byId['be-approve-ok'].focus = () => { focused += 1; };
  const p = page.createPage(doc, api);
  const got = await p.openReview('repo-1', ENTRY.id);
  assert.equal(got.id, ENTRY.id);
  assert.equal(byId['be-approve'].hidden, false);
  // What it adds first, then the rest.
  assert.deepEqual(texts(byId['be-approve-lines']).slice(0, 3), ['This updates Example Bank 1.0.0 to 1.1.0.', 'It asks for more, which needs your approval:', 'It adds domains: api.bank.example.']);
  assert.equal(byId['be-approve-ok'].textContent, 'Approve and update');
  assert.deepEqual([scrolled, focused], [{ block: 'start' }, 1]);
  // In a page without scrolling (none here), still opened and focused.
  delete byId['be-approve'].scrollIntoView;
  assert.equal((await p.openReview('repo-1', ENTRY.id)).id, ENTRY.id);
  assert.equal(focused, 2);
  // Not listed (another repository, or approved meanwhile): the list as it is.
  assert.equal(await p.openReview('repo-2', ENTRY.id), null);
  assert.equal(await p.openReview('repo-1', 'nope'), null);
  // Its review refused: said, nothing focused.
  api.answers['catalogue-review'] = new Error('gone');
  assert.equal(await p.openReview('repo-1', ENTRY.id), null);
  assert.equal(focused, 2);
  // From its address, as the popup opens it.
  page.setRoot(globalThis);
  const at = { document: dom(IDS).doc, navigator: { language: 'en' }, chrome: fakeApi({ 'catalogue-entries': [waiting], 'catalogue-review': update }), location: { search: '?repository=repo-1&review=example.example-bank' } };
  page.start(at);
  assert.equal((await at.IlContoCataloguePage.ready).id, ENTRY.id);
});

test('the page in French: its static words from the tables, English for those without French; an error the background words, worded here', async () => {
  const { doc, byId } = dom(IDS);
  const marked = byId['be-approve-cancel'];
  marked.attributes['data-i18n'] = 'catalogue_cancel';
  marked.getAttribute = (k) => marked.attributes[k] ?? null;
  doc.querySelectorAll = () => [marked];
  const api = fakeApi({ 'catalogue-review': 'silent' });
  page.start({ document: doc, navigator: { language: 'fr-FR' }, chrome: api });
  assert.equal(marked.textContent, I18n.say('fr', 'catalogue_cancel'));
  assert.equal(marked.attributes.lang, I18n.langOf('fr', 'catalogue_cancel'));
  page.setRoot(globalThis);
  // A coded error: worded by the page.
  const shown = dom(IDS);
  const q = page.createPage(shown.doc, { ...api, runtime: { sendMessage: async () => ({ ok: false, error: { code: 'busy', message: 'english', word: 'error_busy', params: {} } }) } }, 'fr');
  assert.equal(await q.review(ENTRY), null);
  assert.equal(shown.byId['be-approve-status'].textContent, I18n.say('fr', 'catalogue_not_added', { error: I18n.say('fr', 'error_busy') }));
  // No answer at all: the page's own words.
  const none = dom(IDS);
  const r = page.createPage(none.doc, { ...api, runtime: { sendMessage: async () => undefined } });
  await r.review(ENTRY);
  assert.equal(none.byId['be-approve-status'].textContent, "Not added: the extension didn't answer");
});

// Someone's repository (ADR-1182 decisions 5 and 6): whose its adapters are, wherever they are named.
const SOMEONES = { id: 'repo-2', name: "Alice's adapters", url: 'https://alice.example/adapters/', keyId: 'A1B2C3D4E5F60718', official: false };

test("someone's repository's entries say whose they are, \"Not reviewed by Il Conto\", and a clash or a key change", async () => {
  const label = "Not reviewed by Il Conto: from Alice's adapters (https://alice.example/adapters/), key A1B2C3D4E5F60718";
  assert.equal(page.someonesText(SOMEONES), label);
  assert.equal(page.someonesText(ENTRY.repository), null, "Il Conto's own catalogue's needs no label");
  const entry = { ...ENTRY, repository: SOMEONES };
  const lines = page.entryLines(entry, 'en');
  assert.equal(lines[2], label, 'right after what it is');
  assert.equal(page.entryLines(entry, 'fr', I18n.words('fr'))[2], "Non relu par Il Conto : de Alice's adapters (https://alice.example/adapters/), clé A1B2C3D4E5F60718");
  for (const [clash, said] of [
    [{ kind: 'bundled' }, "Not offered: the extension has a site script of that id, and someone's repository never takes it."],
    [{ kind: 'local' }, "Not offered: a site script of yours has that id, and someone's repository never takes it."],
    [{ kind: 'repository', name: 'Example adapters' }, "Not offered: Example adapters already lists that id, and someone's repository never takes another's."],
  ]) assert.equal(page.entryLines({ ...entry, clash }, 'en').at(-1), said);
  const approval = page.approval({ ...entry, update: { version: '1.0.0', added: NONE }, replaces: null, key_change: { from: 'A1B2C3D4E5F60718', to: '0011223344556677' } });
  assert.deepEqual(approval.lines.slice(0, 4), [
    label,
    'This repository changed its key: from A1B2C3D4E5F60718 to 0011223344556677, said by a statement its old key signed.',
    'This updates Example Bank 1.0.0 to 1.1.0.',
    'It asks for nothing new.',
  ]);

  // On the page: no Add for a clash; the repository says it is someone's, its key change, its altered files.
  const { doc, byId } = dom(IDS);
  const broken = { ...SOMEONES, added: 'now', keyChange: { from: 'A1B2C3D4E5F60718', to: '0011223344556677', at: 'then' }, broken: { at: 'now' } };
  const api = fakeApi({ 'catalogue-repositories': [broken], 'catalogue-entries': [{ ...entry, clash: { kind: 'bundled' } }], 'catalogue-repository-readd': { ...SOMEONES, id: 'repo-3' } });
  const p = page.createPage(doc, api);
  await p.refresh();
  const item = byId['be-entries'].children[0];
  assert.equal(item.children.at(-1).children.length, 1, 'only Copy: nothing to add');
  const repo = byId['be-repos'].children[0];
  assert.deepEqual(texts(repo).slice(1, 5), [
    'https://alice.example/adapters/ · key A1B2C3D4E5F60718',
    "Someone's repository: its site scripts aren't reviewed by Il Conto, and each install and update waits for your approval.",
    'This repository changed its key: from A1B2C3D4E5F60718 to 0011223344556677, said by a statement its old key signed.',
    "This repository's key changed or its files were altered: nothing from it is used",
  ]);
  // "Add it again with a new key": a new repository of the same name and address.
  repo.children[5].click();
  assert.deepEqual([byId['be-repo-name'].value, byId['be-repo-url'].value, byId['be-repo-key'].focused], ["Alice's adapters", 'https://alice.example/adapters/', true]);
  assert.match(byId['be-repo-status'].textContent, /it counts as a new repository/);
  byId['be-repo-key'].value = 'RWQnew';
  assert.equal(await p.addRepository(), true);
  assert.deepEqual(api.sent.find((m) => m.action === 'catalogue-repository-readd'), { action: 'catalogue-repository-readd', id: 'repo-2', publicKey: 'RWQnew' });
  // A second Add is a plain one.
  await p.addRepository();
  assert.ok(api.sent.some((m) => m.action === 'catalogue-repository-add'));
});
