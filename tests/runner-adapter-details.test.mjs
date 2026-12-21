// One adapter's Details page (runner/adapter-details.js): its model for a
// bundled, a catalogue and a local adapter (and a recipe), the capability
// sentences, the digests, the last run's notice, and the page on a small
// fake DOM. Synthetic adapters only (and BMO's own bundled files).
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { event, fakeDom, inBrowser, load, plain, ROOT, tick } from './helpers/runner.mjs';
import './helpers/source-pages.mjs';

const details = load('runner/adapter-details.js');
const I18n = load('runner/i18n.js');
const say = (key, params) => I18n.say('en', key, params);
/** A note's text as shown: its first sentence, then "What's this?" and the rest, folded (when there is a rest). */
const folded = (words) => { const [first, rest] = I18n.noteParts('en', words); return rest === '' ? first : `${first}What's this?${rest}`; };
const activity = load('runner/activity.js');
const activityUi = load('runner/activity-ui.js');
const { subtle } = crypto.webcrypto;

const hex = (text) => crypto.createHash('sha256').update(text).digest('hex');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

/** BMO, as the background answers for a bundled adapter: its manifest, its adapter.js, its adapter.json. */
/** How many lines BMO's adapter.js has (each ends in a newline). */
const BMO_LINES = read('adapters/bmo/adapter.js').split('\n').length - 1;
const BUNDLED = {
  id: 'ilconto.bmo',
  origin: 'bundled',
  manifest: JSON.parse(read('adapters/bmo/adapter.json')),
  code: { kind: 'adapter', text: read('adapters/bmo/adapter.js') },
  json: { text: read('adapters/bmo/adapter.json') },
  kept: null,
};

const CATALOGUE_MANIFEST = {
  manifest_version: 1,
  id: 'catalogue.broker',
  name: 'Example Broker',
  version: '2.1.0',
  license: 'MIT OR Apache-2.0',
  maintainer: { name: 'a-maintainer' },
  institutions: [{ name: 'Example Broker', domain: 'broker.example' }],
  countries: ['CA', 'US'],
  hosts: ['www.broker.example', '*.cdn.example', 'auth.idp.example', 'api.other.example'],
  third_parties: [{ domain: 'idp.example', purpose: 'Signs you in' }],
  known_blocked: [{ host: 'analytics.example', note: 'Synthetic analytics, not needed, blocked' }, { host: '*.ads.example', note: '<b>Synthetic</b> ads' }],
  known_page_writes: [{ method: 'POST', url: 'https://broker.example/rb_{id}', note: "The broker's <i>synthetic</i> beacon" }],
  outputs: ['accounts', 'investments', 'something-new'],
  capabilities: { read_storage: { keys: ['session', 'token'] } },
  writes: [
    { method: 'POST', url: 'https://www.broker.example/graphql', graphql: true, operations: ['Accounts', 'Holdings'] },
    { method: 'POST', url: 'https://auth.idp.example/token', refresh: true },
  ],
};
const CODE = 'defineAdapter(async (ctx) => {\n  return ctx;\n});\n';
const CATALOGUE_JSON = `${JSON.stringify(CATALOGUE_MANIFEST, null, 2)}\n`;
const SIGNED = { name: 'Example adapters', url: 'https://catalogue.example/adapters/', keyId: 'ABCD', official: true, version: '2.1.0', path: 'adapters/catalogue.broker.json', sha256: 'b'.repeat(64), code: hex(CODE), manifest: hex(CATALOGUE_JSON), package: 'c'.repeat(64) };
const CATALOGUE = {
  id: 'catalogue.broker',
  origin: 'catalogue',
  manifest: CATALOGUE_MANIFEST,
  code: { kind: 'adapter', text: CODE },
  json: { text: CATALOGUE_JSON },
  kept: { review: 'reviewed', reviewers: ['a-reviewer', 'b-reviewer'], added: '2026-11-25T09:00:00.000Z', catalogue: SIGNED },
};

const LOCAL_MANIFEST = {
  manifest_version: 1,
  id: 'local.shop',
  name: 'Corner Shop',
  version: '0.1.0',
  maintainer: { name: 'Me' },
  institutions: [{ name: 'Corner Shop', domain: 'shop.example' }],
  hosts: ['shop.example'],
  outputs: ['receipts'],
};
const LOCAL_JSON = JSON.stringify(LOCAL_MANIFEST);
const LOCAL = {
  id: 'local.shop',
  origin: 'local',
  manifest: LOCAL_MANIFEST,
  code: { kind: 'adapter', text: 'defineAdapter(() => {})' },
  json: { text: LOCAL_JSON },
  kept: { review: 'local', reviewers: [], added: '2026-11-24T08:00:00.000Z', catalogue: null },
};

const RECIPE_TEXT = `${JSON.stringify({ steps: [{ fetch: 'https://bank.example/a' }] }, null, 2)}\n`;
const RECIPE = {
  id: 'recipe.bank.example',
  origin: 'recipe',
  manifest: { ...LOCAL_MANIFEST, id: 'recipe.bank.example', name: 'Example Bank', version: '2026.11.0', license: 'CC0-1.0', institutions: [{ name: 'Example Bank', domain: 'bank.example' }], hosts: ['bank.example'], outputs: ['transactions'] },
  code: { kind: 'recipe', text: RECIPE_TEXT },
  json: null,
  kept: { review: null, reviewers: [], added: '2026-11-25T09:30:00.000Z', catalogue: { ...SIGNED, path: 'site-recipes/bank.example.json', code: null, version: '2026.11.0' } },
};

test('a bundled adapter: who, its domains, its writes, what it may do and produce, its code', () => {
  const m = details.model(BUNDLED, activity);
  assert.equal(m.title, 'BMO 1.1.4');
  assert.deepEqual(m.who, [
    ['Name', 'BMO'],
    ['Id', 'ilconto.bmo'],
    ['Version', '1.1.4'],
    ['Maintainer', 'Il Conto contributors'],
    ['Licence', 'AGPL-3.0-or-later'],
    ['Countries', 'CA'],
    ['Institutions', 'BMO (bmo.com)'],
    ['Where it came from', 'Shipped with the extension (bundled): its code is part of this release of the extension.'],
  ]);
  assert.deepEqual(m.domains.hosts, [{ host: 'www1.bmo.com', reason: { kind: 'institution', text: "BMO's own site" }, scope: null }]);
  assert.deepEqual(m.domains.institutions, ['bmo.com is BMO\'s own domain: the hosts under it are marked "BMO\'s own site".']);
  assert.equal(m.writes.lines.length, 6);
  assert.equal(m.writes.lines[0], 'POST https://www1.bmo.com/api/cdb/customer-access-entitlement/accounts/entitlements');
  assert.equal(m.writes.blocked, 'Everything else that writes is blocked: any other method or address, a method override and a GraphQL mutation. A blocked write ends the run.');
  assert.deepEqual(m.capabilities.map((c) => [c.id, c.trust]), [['page_script', true], ['capture_header', true], ['download', false], ['pdf', false]]);
  assert.deepEqual(m.outputs, ['Accounts: their names, kinds and balances, as the site shows them', 'Transactions', 'Balances', 'Statements, as the files the site offers']);
  assert.equal(m.code.heading, 'Its code: adapter.js');
  assert.equal(m.code.lines.join(''), BUNDLED.code.text, 'the lines are the installed adapter.js');
  assert.equal(m.code.lines.length, BMO_LINES);
});

test('the capability sentences say what each lets the adapter do and why it matters, flagging those that need trust', () => {
  const caps = details.capabilities(BUNDLED.manifest);
  assert.deepEqual(caps[0], {
    id: 'page_script',
    name: 'Runs code in the page',
    text: "It runs code inside the bank's page, for keys and tokens the page holds in memory. Needs trust: the extension can't see what it does inside the page.",
    trust: true,
  });
  assert.equal(caps[1].text, 'It reads the headers authorization, x-bmo-mfa-device-token that the page itself sends to www1.bmo.com. Needs trust: such headers often hold your session, so it can make requests as you there, held to its domains and writes.');
  assert.equal(caps[2].text, 'It downloads files the site offers, such as statements, from its domains.');
  // A page cookie it reads, by name: needs trust (Il Conto's ADR-1246).
  assert.deepEqual(details.capabilities({ capabilities: { read_cookie: { names: ['csrftoken'] } } }), [{
    id: 'read_cookie', name: "Reads the site's cookies", text: "It reads these cookies of the site's page, as the page's own script reads them (never one the page can't read): csrftoken. They may be your session's sign-in, so their values are never logged, shown or sent anywhere but to the site.", trust: true,
  }]);
  assert.deepEqual(details.capabilities(CATALOGUE_MANIFEST), [{
    id: 'read_storage', name: "Reads the page's storage", text: "It reads these keys of the page's storage: session, token. They may hold your session's tokens.", trust: false,
  }]);
  assert.deepEqual(details.capabilities(LOCAL_MANIFEST).map((c) => c.text), ["It asks for no capability beyond reading the site's pages and their APIs."]);
  assert.deepEqual(details.capabilities({ ...LOCAL_MANIFEST, capabilities: { download: true, pdf: true } }).at(-1), {
    id: 'pdf',
    name: 'Reads PDF statements',
    text: "It reads the PDF statements this run saved; makes no request. Their text only, as lines or positioned cells: never a file it didn't save, and no images (no OCR).",
    trust: false,
  });  // Il Conto's ADR-1228: pages opened in the run's tab, not flagged.
  assert.deepEqual(details.capabilities({ ...LOCAL_MANIFEST, capabilities: { navigate: true } }), [{
    id: 'navigate',
    name: "Opens pages in the run's tab",
    text: "It opens pages of its own domains in the run's tab, one at a time, as you would, and reads each once it loaded. The run's tab is its own copy of yours, closed when the run ends: your tab stays where it was. Each page is checked as its other requests are, under the same guard.",
    trust: false,
  }]);
  // What Il Conto tells it it already has (its `known`, ADR-1329), of its institutions; not flagged.
  assert.deepEqual(details.capabilities({ ...LOCAL_MANIFEST, institutions: [{ name: 'Example Store', domain: 'store.example' }], known: ['receipts', 'item_details', 'other'] }), [{
    id: 'known',
    name: 'What Il Conto tells it',
    text: "Il Conto tells this site script which orders and receipts it already has from Example Store. Il Conto tells this site script which items' details it already has from Example Store. Their numbers only, never names or amounts, and only yours, for a run that sends to your Il Conto alone: it skips the pages it would only read again.",
    trust: false,
  }]);
});

test('what it does, first (design B): what it reads and from whom, how many domains, what it may send, what needs trust', () => {
  const bmo = details.summaryOf(BUNDLED.manifest);
  assert.deepEqual(bmo, {
    reads: 'Reads accounts, transactions, balances and statements from BMO, reaching only 1 domain.',
    sends: 'It may send 6 kinds of request, to www1.bmo.com.',
    trust: 'It needs your trust for: runs code in the page and reads headers the page sends.',
  });
  const broker = details.summaryOf(CATALOGUE_MANIFEST);
  assert.equal(broker.reads, 'Reads accounts, investments and something-new from Example Broker, reaching only 4 domains.');
  assert.equal(broker.sends, 'It may send 2 kinds of request, to www.broker.example and auth.idp.example.');
  assert.equal(broker.trust, 'It asks for nothing that needs your trust.');
  const local = details.summaryOf(LOCAL_MANIFEST);
  assert.deepEqual([local.reads, local.sends], ['Reads store receipts from Corner Shop, reaching only 1 domain.', 'It sends nothing: it only reads.']);
  // One write, to an address with a placeholder; one not an address at all.
  assert.equal(details.summaryOf({ ...LOCAL_MANIFEST, writes: [{ method: 'POST', url: 'https://shop.example/a/{id}' }] }).sends, 'It may send one kind of request, to shop.example.');
  assert.equal(details.summaryOf({ ...LOCAL_MANIFEST, writes: [{ method: 'POST', url: 'not an address' }] }).sends, 'It may send one kind of request, to not an address.');
  assert.equal(details.model(BUNDLED, activity).summary.reads, bmo.reads);
});

test('a catalogue adapter: where it came from, reviewed or not, each domain with its reason, and its writes with what holds them', () => {
  const m = details.model(CATALOGUE, activity);
  const who = Object.fromEntries(m.who);
  assert.equal(who['Where it came from'], 'From the catalogue repository Example adapters (https://catalogue.example/adapters/), reviewed by a-reviewer, b-reviewer. It runs in the page, held to its sites.');
  assert.equal(who.Countries, 'CA, US');
  assert.equal(who.Added, '2026-11-25T09:00:00.000Z');
  assert.equal(details.originText({ ...CATALOGUE, kept: { ...CATALOGUE.kept, review: 'unreviewed', reviewers: [] } }), 'From the catalogue repository Example adapters (https://catalogue.example/adapters/), unreviewed. It runs in the page, held to its sites.');
  // From someone's repository: "Not reviewed by Il Conto", its key (ADR-1182 decision 6).
  const someones = { ...CATALOGUE, kept: { ...CATALOGUE.kept, catalogue: { ...SIGNED, name: "Alice's adapters", url: 'https://alice.example/', keyId: 'A1B2C3D4E5F60718', official: false } } };
  assert.equal(details.originText(someones), "From the catalogue repository Alice's adapters (https://alice.example/), reviewed by a-reviewer, b-reviewer. It runs in the page, held to its sites. Not reviewed by Il Conto: from Alice's adapters (https://alice.example/), key A1B2C3D4E5F60718.");
  const before = { ...CATALOGUE, kept: { ...CATALOGUE.kept, catalogue: { ...SIGNED, official: undefined, keyId: undefined } } };
  assert.match(details.originText(before), /Not reviewed by Il Conto: from Example adapters \(https:\/\/catalogue\.example\/adapters\/\), key \.$/, 'one added before keys were kept');
  assert.deepEqual(m.domains.hosts, [
    { host: 'www.broker.example', reason: { kind: 'institution', text: "Example Broker's own site" }, scope: null },
    { host: '*.cdn.example', reason: { kind: 'none', text: 'The manifest gives no reason for it.' }, scope: 'Any host under cdn.example.' },
    { host: 'auth.idp.example', reason: { kind: 'purpose', text: 'Signs you in' }, scope: null },
    { host: 'api.other.example', reason: { kind: 'none', text: 'The manifest gives no reason for it.' }, scope: null },
  ]);
  assert.deepEqual(m.known, {
    text: say('details_known_note'),
    hosts: [{ host: 'analytics.example', note: 'Synthetic analytics, not needed, blocked' }, { host: '*.ads.example', note: '<b>Synthetic</b> ads' }],
  }, 'the known blocked hosts, each note as written (ADR-1011)');
  assert.match(say('details_known_note'), /They stay blocked: listing them allows nothing\.$/);
  assert.deepEqual(m.writes.lines, [
    'POST https://www.broker.example/graphql (GraphQL queries only, no mutation; operations Accounts, Holdings)',
    "POST https://auth.idp.example/token (the site's own token refresh)",
  ]);
  assert.deepEqual(m.outputs, ['Accounts: their names, kinds and balances, as the site shows them', 'Investments: holdings and their values', 'something-new']);
});

test("ADR-1009's manifest in words: each host's own purpose, placeholders, writes narrowed to calls, capture paths, files from bytes", () => {
  const manifest = {
    ...CATALOGUE_MANIFEST,
    hosts: [{ host: 'www.broker.example', purpose: 'Your plan and its activity' }, { host: '*.cdn.example', purpose: "The app's scripts" }, { host: 'auth.idp.example', purpose: 'The sign-in page' }, 'api.other.example'],
    capabilities: {
      capture_header: { headers: ['authorization'], hosts: ['www.broker.example'], paths: ['/graphql', '/rest/'] },
      download: true,
      download_bytes: { media_types: ['application/pdf'], max_bytes: 16 * 1024 * 1024 },
    },
    writes: [
      { method: 'POST', url: 'https://www.broker.example/clients/{client}/plans' },
      { method: 'POST', url: 'https://www.broker.example/a/{one}/b/{two}' },
      { method: 'POST', url: 'https://www.broker.example/aura', aura_actions: ['apex://Plans/ACTION$getPlans', 'apex://Plans/ACTION$getActivity'] },
      { method: 'POST', url: 'https://www.broker.example/statements', server_actions: ['00ab'] },
    ],
  };
  const m = details.model({ ...CATALOGUE, manifest }, activity);
  assert.deepEqual(m.domains.hosts.map((h) => [h.host, h.reason]), [
    ['www.broker.example', { kind: 'institution', text: "Example Broker's own site: Your plan and its activity" }],
    ['*.cdn.example', { kind: 'purpose', text: "The app's scripts" }],
    ['auth.idp.example', { kind: 'purpose', text: 'The sign-in page' }],
    ['api.other.example', { kind: 'none', text: 'The manifest gives no reason for it.' }],
  ]);
  assert.deepEqual(m.writes.lines, [
    'POST https://www.broker.example/clients/{client}/plans ({client} is one part of the address, of letters, digits and . _ ~ - only)',
    'POST https://www.broker.example/a/{one}/b/{two} ({one}, {two} are each one part of the address, of letters, digits and . _ ~ - only)',
    'POST https://www.broker.example/aura (only the Aura actions apex://Plans/ACTION$getPlans, apex://Plans/ACTION$getActivity)',
    'POST https://www.broker.example/statements (only the server actions 00ab)',
  ]);
  assert.match(m.writes.blocked, /Chrome can't see a request's body or headers/);
  const caps = Object.fromEntries(m.capabilities.map((c) => [c.id, c]));
  assert.equal(caps.capture_header.text, 'It reads the headers authorization that the page itself sends to www.broker.example, each kept apart for the addresses under /graphql, /rest/. Needs trust: such headers often hold your session, so it can make requests as you there, held to its domains and writes.');
  assert.deepEqual(caps.download_bytes, {
    id: 'download_bytes',
    name: 'Saves files from what the site answers',
    text: 'It saves files the site sends inside its answers, such as statements sent as JSON: application/pdf, up to 16 MiB each. Never a token it read.',
    trust: false,
  });
  const small = details.capabilities({ capabilities: { download: true, download_bytes: { media_types: ['application/pdf', 'image/png'], max_bytes: 1500 } } });
  assert.equal(small[1].text, 'It saves files the site sends inside its answers, such as statements sent as JSON: application/pdf, image/png, up to 2 KiB each. Never a token it read.');
  assert.equal(details.capabilities({ capabilities: { download_bytes: { media_types: ['application/pdf'], max_bytes: 1 } } })[0].id, 'none', 'without download, none');
});

test("each domain shows its own entry's purpose, a *. entry's not its bare domain's, nor a wider pattern's", () => {
  const manifest = {
    ...CATALOGUE_MANIFEST,
    institutions: [{ name: 'Example Bank', domain: 'bank.example' }],
    hosts: [{ host: 'bank.example', purpose: 'Home' }, { host: '*.bank.example', purpose: 'APIs' }, { host: '*.cdn.example', purpose: 'Scripts' }, { host: 'www.cdn.example', purpose: 'The app' }],
  };
  const m = details.model({ ...CATALOGUE, manifest }, activity);
  assert.deepEqual(m.domains.hosts.map((h) => [h.host, h.reason.text]), [
    ['bank.example', "Example Bank's own site: Home"],
    ['*.bank.example', "Example Bank's own site: APIs"],
    ['*.cdn.example', 'Scripts'],
    ['www.cdn.example', 'The app'],
  ]);
});

test('a local adapter and a recipe: where each came from, no writes, no capability, and a recipe shown as data', () => {
  const m = details.model(LOCAL, activity);
  const who = Object.fromEntries(m.who);
  assert.equal(who['Where it came from'], 'Local, unreviewed: you added it from its files. It runs in the page, held to its sites.');
  assert.equal(who.Licence, 'Not given');
  assert.equal(who.Countries, 'Not given');
  assert.deepEqual(m.writes.lines, ['It declares no write: it only reads (GET, HEAD and OPTIONS).']);
  assert.deepEqual(m.outputs, ['Store receipts, line by line']);
  assert.deepEqual(m.code.lines, ['defineAdapter(() => {})']);
  const r = details.model(RECIPE, activity);
  assert.equal(Object.fromEntries(r.who)['Where it came from'], "From the catalogue repository Example adapters (https://catalogue.example/adapters/): data only, no code, run on Il Conto's engine.");
  assert.equal(r.code.heading, 'Its data');
  assert.equal(r.code.label, 'its data');
  assert.match(r.code.note, /^This site script is data, not code/);
});

test("the digests are of what is installed, the catalogue's signed one compared", async () => {
  assert.equal(await details.sha256('abc', subtle), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const bundled = await details.checksums(BUNDLED, subtle);
  assert.deepEqual(bundled.map((s) => [s.id, s.label, s.sha256, s.match]), [
    ['code', 'adapter.js', hex(read('adapters/bmo/adapter.js')), null],
    ['json', 'adapter.json', hex(read('adapters/bmo/adapter.json')), null],
  ]);
  assert.match(bundled[0].note, /compare it with sha256sum of the site script's adapter\.js in the extension's source repository/);
  assert.match(bundled[1].note, /^The file shipped with the extension/);
  const catalogue = await details.checksums(CATALOGUE, subtle);
  assert.deepEqual(catalogue.map((s) => [s.id, s.sha256, s.match]), [
    ['code', hex(CODE), true],
    ['json', hex(CATALOGUE.json.text), true],
    ['pack', 'b'.repeat(64), null],
  ]);
  assert.equal(catalogue[0].note, "It matches the catalogue's signed entry.");
  // adapter.json is the pack's text as signed (Il Conto's ADR-1357): compared as the code is.
  assert.equal(catalogue[1].note, "It matches the catalogue's signed entry.");
  assert.equal(catalogue[2].label, 'Its pack, adapters/catalogue.broker.json');
  assert.equal(catalogue[2].note, "As the repository's signed index.json gives it for version 2.1.0, checked when it was added.");
  // Code that isn't what the catalogue signed says so.
  const changed = await details.checksums({ ...CATALOGUE, code: { kind: 'adapter', text: 'other' } }, subtle);
  assert.equal(changed[0].match, false);
  assert.equal(changed[0].note, `It doesn't match the catalogue's signed entry, ${hex(CODE)}.`);
  const rewritten = await details.checksums({ ...CATALOGUE, json: { text: JSON.stringify(CATALOGUE_MANIFEST) } }, subtle);
  assert.deepEqual([rewritten[1].match, rewritten[1].note], [false, `It doesn't match the catalogue's signed entry, ${hex(CATALOGUE_JSON)}.`]);
  const local = await details.checksums(LOCAL, subtle);
  assert.deepEqual(local.map((s) => [s.id, s.sha256, s.note]), [
    ['code', hex('defineAdapter(() => {})'), 'Compare it with sha256sum of the adapter.js you chose.'],
    ['json', hex(LOCAL_JSON), 'The adapter.json you chose.'],
  ]);
  const recipe = await details.checksums(RECIPE, subtle);
  assert.deepEqual(recipe.map((s) => [s.id, s.label, s.sha256]), [
    ['code', 'Its data, as shown', hex(RECIPE_TEXT)],
    ['pack', 'Its pack, site-recipes/bank.example.json', 'b'.repeat(64)],
  ]);
});

test("the code's lines join to the code again", () => {
  assert.deepEqual(details.codeLines(''), []);
  assert.deepEqual(details.codeLines('a'), ['a']);
  assert.deepEqual(details.codeLines('a\n'), ['a\n']);
  assert.deepEqual(details.codeLines('a\n\nb'), ['a\n', '\n', 'b']);
  assert.deepEqual(details.codeLines('\n'), ['\n']);
});

const NOTICE = {
  notice: { text: 'During this run, something on the page tried to reach tracker.example. It was blocked. BMO may reach only www1.bmo.com.', blocked: [{ host: 'tracker.example', method: 'GET', at: '2026-11-25T10:00:05.000Z', note: 'A synthetic tracker, not needed, blocked' }, { host: 'pixel.test', method: null, at: '2026-11-25T10:00:06.000Z' }] },
  adapter: { kind: 'bundled', id: 'ilconto.bmo', version: '1.0.0' },
  at: '2026-11-25T10:01:00.000Z',
  seen: false,
};

test("the last run's notice, when it is this adapter's, or why there is none", () => {
  const said = details.noticeView(NOTICE, 'ilconto.bmo', undefined);
  assert.equal(said.text, NOTICE.notice.text);
  assert.deepEqual(said.blocked.map((l) => l.replace(/\d\d:\d\d:\d\d/, 'T')), ['tracker.example (A synthetic tracker, not needed, blocked): GET at T', 'pixel.test: a request at T']);
  const beacon = { ...NOTICE, notice: { ...NOTICE.notice, blocked: [{ host: 'www1.bmo.com', method: 'POST', at: '2026-11-25T10:00:07.000Z', note: 'A synthetic beacon', known: { method: 'POST', url: 'https://www1.bmo.com/rb_{id}' } }] } };
  assert.deepEqual(details.noticeView(beacon, 'ilconto.bmo', undefined).blocked.map((l) => l.replace(/\d\d:\d\d:\d\d/, 'T')), ['www1.bmo.com (A synthetic beacon): POST https://www1.bmo.com/rb_{id} at T']);
  assert.deepEqual(details.noticeView(null, 'ilconto.bmo', undefined), { text: say('details_not_run'), blocked: [] });
  assert.deepEqual(details.noticeView(NOTICE, 'other', { blocked: [] }), { text: 'The extension blocked nothing during its last run, so it has no notice.', blocked: [] });
  assert.match(details.noticeView({ notice: NOTICE.notice }, 'other', { blocked: [{ host: 'x.example' }] }).text, /^Its last run's notice isn't kept any more/);
  assert.equal(details.clock('2026-11-25T10:00:00.000Z').length, 8);
});

const IDS = ['be-title', 'be-status', 'be-state', 'be-back', 'be-details', 'be-who', 'be-sums', 'be-hosts', 'be-institutions', 'be-parties-note', 'be-parties', 'be-s-parties', 'be-known-note', 'be-known', 'be-s-known', 'be-known-writes-note', 'be-known-writes', 'be-s-known-writes', 'be-writes', 'be-writes-blocked', 'be-caps', 'be-outputs',
  'be-code-title', 'be-code-note', 'be-code-copy', 'be-code-status', 'be-code-text', 'be-activity-host', 'be-notice-text', 'be-notice-hosts',
  'be-export', 'be-export-list', 'be-again', 'be-again-text', 'be-again-yes', 'be-again-no', 'be-export-status',
  'be-summary-reads', 'be-summary-sends', 'be-summary-trust', 'be-summary-run', 'be-code-show', 'be-toc-export',
  'be-toc-select', 'be-toc-parties', 'be-toc-known', 'be-toc-known-writes', 'be-s-hosts', 'be-s-code'];

/** The background's answer for `adapter-details` (and `others`' for other actions; none else), the storage, the clipboard. */
function fakeApi(answer, stored = {}, others = {}) {
  const sent = [];
  return {
    sent,
    stored,
    runtime: { getURL: (f) => `chrome-extension://ext/${f}`, sendMessage: async (m) => { sent.push(m); return m.action === 'adapter-details' ? answer : others[m.action] && others[m.action](m); } },
    tabs: { create: async () => {} },
    storage: { local: { get: async (keys) => Object.fromEntries([].concat(keys).map((k) => [k, stored[k]])) }, onChanged: event() },
  };
}

function record(id, blocked) {
  const r = activity.createRecorder({ name: 'BMO', institutions: [{ name: 'BMO', domain: 'bmo.com' }], hosts: ['www1.bmo.com'] }, { kind: 'bundled', id, version: '1.0.0' }, { now: () => 0 });
  r.contacted('www1.bmo.com', 'GET', 1);
  if (blocked) r.blocked('tracker.example', 'GET', 2, false);
  r.end();
  return r.snapshot();
}

const text = (node) => node.textContent;

test('the page shows the adapter as installed: each section, the code read-only with its lines, the digests, its last run and notice', async () => {
  const { doc, byId } = fakeDom(IDS);
  const copied = [];
  const kept = activity.keep(undefined, record('ilconto.bmo', true));
  const api = fakeApi({ ok: true, value: BUNDLED }, { [details.NOTICE]: NOTICE, [activity.KEY]: kept });
  const page = details.createPage(doc, api, { id: 'ilconto.bmo', activity, activityUi, subtle, clipboard: { writeText: async (t) => copied.push(t) } });
  assert.equal(page.shown, null);
  assert.equal(await page.copy(), false, 'nothing to copy yet');
  const shown = await page.load();
  assert.deepEqual(api.sent, [{ action: 'adapter-details', id: 'ilconto.bmo' }, { action: 'export-sources' }]);
  // Not a source (the background didn't answer): no exports section.
  assert.equal(byId('be-export').hidden, true);
  assert.equal(doc.title, 'Il Conto extension: BMO');
  assert.equal(text(byId('be-title')), 'BMO 1.1.4');
  // What it does, at the top, and its last run in short, with a link down to its domains.
  assert.equal(text(byId('be-summary-reads')), 'Reads accounts, transactions, balances and statements from BMO, reaching only 1 domain.');
  assert.match(text(byId('be-summary-trust')), /^It needs your trust for: runs code in the page/);
  assert.match(text(byId('be-summary-run')), /^\d\d:\d\d:\d\d to \d\d:\d\d:\d\d · .+ · 1 contacted · 0 not contacted · 1 blocked · Its sites during that run$/);
  assert.equal(byId('be-summary-run').children.at(-1).getAttribute('href'), '#be-s-run');
  // Its code folded: the fold says how many lines it holds.
  assert.equal(text(byId('be-code-show')), `Show its ${BMO_LINES} lines`);
  assert.equal(byId('be-toc-export').hidden, true, 'not a source: no link to its exports');
  // The sections' nav (the usability review of 2026-12-11): an empty section's link hidden with it; the narrow page's
  // select lists the sections shown, and takes the keyboard to the one picked.
  // BMO names two third parties (ThreatMetrix and Arkose Labs, its sign-in's checks): that section is shown.
  assert.deepEqual(['be-toc-parties', 'be-toc-known', 'be-toc-known-writes'].map((n) => byId(n).hidden), [false, true, true]);
  const pick = byId('be-toc-select');
  assert.deepEqual(pick.children.map((o) => [o.attrs.value, o.textContent]), [['', 'Choose…'], ['be-s-hosts', say('details_hosts_title')], ['be-s-parties', say('details_parties_title')], ['be-s-code', say('details_toc_code')]]);
  const code = byId('be-s-code');
  code.scrollIntoView = (o) => { code.scrolled = o; };
  pick.value = 'be-s-code';
  for (const fn of pick.listeners.change) fn();
  assert.deepEqual([code.scrolled, code.getAttribute('tabindex'), doc.activeElement === code], [{ block: 'start' }, '-1', true]);
  pick.value = '';
  for (const fn of pick.listeners.change) fn();
  assert.equal(doc.activeElement, code, 'nothing picked: the keyboard stays');
  assert.equal(byId('be-state').hidden, true);
  assert.equal(byId('be-back').hidden, true);
  assert.equal(byId('be-details').hidden, false);
  const who = byId('be-who').children;
  assert.deepEqual([who[0].tagName, text(who[0]), who[1].tagName, text(who[1])], ['DT', 'Name', 'DD', 'BMO']);
  assert.equal(text(byId('be-sum-code')), hex(BUNDLED.code.text));
  assert.equal(text(byId('be-sum-json')), hex(BUNDLED.json.text));
  assert.equal(shown.sums.length, 2);
  assert.equal(text(byId('be-hosts')), "www1.bmo.com BMO's own site");
  assert.match(text(byId('be-institutions')), /^bmo\.com is BMO's own domain/);
  // Its two third parties (ADR-1002 decision 31), ThreatMetrix and Arkose Labs, the checks its sign-in runs: shown with their purposes.
  assert.equal(text(byId('be-parties-note')), folded(say('details_parties_note')));
  assert.equal(byId('be-parties').children.length, 2);
  assert.match(text(byId('be-parties').children[0]), /^\*\.online-metrix\.net Allowed by the site script: ThreatMetrix \(LexisNexis Risk Solutions\), the anti-fraud check of your device that BMO's sign-in runs\./);
  assert.match(text(byId('be-parties').children[1]), /^bmo-api\.arkoselabs\.com Allowed by the site script: Arkose Labs, the bot check of BMO's sign-in: a puzzle you solve when it asks for one\./);
  assert.equal(byId('be-s-parties').hidden, false);
  // A bundled adapter starts with no known blocked host (ADR-1011): the section hidden.
  assert.equal(text(byId('be-known-note')), folded(say('details_known_note')));
  assert.equal(byId('be-known').children.length, 0);
  assert.equal(byId('be-s-known').hidden, true);
  assert.equal(text(byId('be-known-writes-note')), folded(say('details_known_writes_note')));
  assert.equal(byId('be-known-writes').children.length, 0);
  assert.equal(byId('be-s-known-writes').hidden, true);
  assert.equal(byId('be-writes').children.length, 6);
  assert.equal(text(byId('be-writes-blocked')), folded(say('details_writes_blocked')));
  const caps = byId('be-caps').children;
  assert.equal(caps.length, 4);
  assert.deepEqual(caps[0].children.map(text).slice(0, 2), ['Runs code in the page', 'Needs trust']);
  assert.equal(caps[2].children.length, 2, 'download needs no trust');
  assert.equal(byId('be-outputs').children.length, 4);
  assert.equal(text(byId('be-code-title')), 'Its code: adapter.js');
  assert.equal(text(byId('be-code-note')), folded(`Read-only, as installed: shown here as text, never run here. ${BMO_LINES} lines.`));
  assert.equal(byId('be-code-copy').getAttribute('aria-label'), 'Copy adapter.js');
  assert.equal(byId('be-code-text').children.length, BMO_LINES);
  assert.equal(text(byId('be-code-text')), BUNDLED.code.text, 'the code shown is the installed adapter.js');
  // Its last run, and its notice.
  assert.match(text(byId('be-activity-host')), /Sites in the last run.*Contacted \(1\).*Blocked \(1\)/);
  assert.equal(byId('be-activity-meta').children[0].tagName, 'SPAN', "no link to the page it's on");
  assert.equal(text(byId('be-notice-text')), NOTICE.notice.text);
  assert.equal(byId('be-notice-hosts').children.length, 2);
  assert.equal(byId('be-notice-hosts').hidden, false);
  // Copy.
  await byId('be-code-copy').click();
  assert.deepEqual(copied, [BUNDLED.code.text]);
  assert.equal(text(byId('be-code-status')), 'Copied adapter.js.');
  // Another run, and another adapter's notice: shown at once.
  api.storage.onChanged.fire({ [details.NOTICE]: { newValue: { ...NOTICE, adapter: { id: 'other' } } } }, 'local');
  assert.match(text(byId('be-notice-text')), /^Its last run's notice isn't kept any more/);
  assert.equal(byId('be-notice-hosts').hidden, true);
  api.storage.onChanged.fire({ [activity.KEY]: { newValue: activity.keep(kept, record('ilconto.bmo', false)) } }, 'local');
  assert.equal(text(byId('be-notice-text')), 'The extension blocked nothing during its last run, so it has no notice.');
  assert.match(text(byId('be-activity-host')), /0 blocked/);
  assert.doesNotMatch(text(byId('be-activity-host')), /Blocked \(0\)/, 'a group with no domain left out');
  api.storage.onChanged.fire({ [details.NOTICE]: { newValue: undefined } }, 'local');
  api.storage.onChanged.fire({ [activity.KEY]: { newValue: undefined } }, 'local');
  assert.equal(text(byId('be-notice-text')), say('details_not_run'));
  assert.equal(text(byId('be-activity-host')), say('details_not_run'));
  assert.equal(text(byId('be-summary-run')), say('details_not_run'), 'no run: said at the top too');
  // Changes elsewhere aren't its.
  api.storage.onChanged.fire({ [details.NOTICE]: { newValue: NOTICE } }, 'sync');
  api.storage.onChanged.fire({ unrelated: { newValue: 1 } }, 'local');
  assert.equal(text(byId('be-notice-text')), say('details_not_run'));
});

test('"Export everything again" for its export sources: confirmed first, one source at a time', async () => {
  assert.equal(details.lastText({ ilconto: null, files: null }), 'Not exported yet');
  assert.equal(details.lastText({ ilconto: '2026-11-24T10:00:00Z', files: '2026-11-20T10:00:00Z' }), 'Last sent to Il Conto 2026-11-24, saved as files 2026-11-20');
  assert.match(details.againText('BMO'), /whole history again, from as far back as the site goes\. Il Conto drops the rows it already has/);
  // A first day the person chose is no bound for it (ADR-1052, amended 2026-12-21): not said.
  assert.doesNotMatch(details.againText('BMO'), /the day you chose/);
  const sources = [
    { key: 'bundled:ilconto.bmo', name: 'BMO', url: 'https://www1.bmo.com/', from: null, last: { ilconto: '2026-11-24T10:00:00Z', files: null } },
    { key: 'bundled:ilconto.td', name: 'TD', url: 'https://td.example/', from: null, last: { ilconto: null, files: null } },
  ];
  let refuse = false;
  const others = {
    'export-sources': () => ({ ok: true, value: sources }),
    'export-source-again': (m) => {
      if (refuse) return { ok: false, error: { message: 'an export is going on: wait for it to end' } };
      const found = sources.find((s) => s.key === m.key);
      found.last = { ilconto: null, files: null };
      return { ok: true, value: found };
    },
  };
  const { doc, byId } = fakeDom(IDS);
  byId('be-again').hidden = true;
  const api = fakeApi({ ok: true, value: BUNDLED }, {}, others);
  const page = details.createPage(doc, api, { id: 'ilconto.bmo', activity, activityUi, subtle, clipboard: {} });
  await page.load();
  // Only this adapter's source.
  assert.equal(byId('be-export').hidden, false);
  assert.equal(byId('be-toc-export').hidden, false, 'its link in "On this page" too');
  const [item] = byId('be-export-list').children;
  assert.equal(byId('be-export-list').children.length, 1);
  assert.equal(text(item.children[0]), 'https://www1.bmo.com/ · Last sent to Il Conto 2026-11-24');
  const button = item.children[1];
  assert.equal(text(button), 'Export everything again from BMO');
  // Asked first: nothing forgotten until the person confirms; Cancel forgets nothing.
  assert.equal(byId('be-again').hidden, true);
  await button.click();
  assert.equal(byId('be-again').hidden, false);
  assert.equal(doc.activeElement, byId('be-again-yes'));
  assert.equal(text(byId('be-again-text')), details.againText('BMO'));
  await byId('be-again-no').click();
  assert.equal(byId('be-again').hidden, true);
  assert.equal(api.sent.some((m) => m.action === 'export-source-again'), false);
  await button.click();
  await byId('be-again-yes').click();
  assert.deepEqual(api.sent.filter((m) => m.action === 'export-source-again'), [{ action: 'export-source-again', key: 'bundled:ilconto.bmo' }]);
  assert.equal(byId('be-again').hidden, true);
  assert.equal(text(byId('be-export-status')), "BMO's next export sends its whole history.");
  assert.equal(text(byId('be-export-list').children[0].children[0]), 'https://www1.bmo.com/ · Not exported yet');
  // Refused (an export going on): said.
  refuse = true;
  page.askAgain(sources[0]);
  await page.confirmAgain();
  assert.equal(text(byId('be-export-status')), 'Not done: an export is going on: wait for it to end.');
  // A coded refusal is worded by the page, from its key (runner/i18n.js).
  others['export-source-again'] = () => ({ ok: false, error: { code: 'busy', message: 'x', word: 'error_busy', params: {} } });
  page.askAgain(sources[0]);
  await page.confirmAgain();
  assert.equal(text(byId('be-export-status')), `Not done: ${say('error_busy')}.`);
});

test('the page lists the known blocked hosts with their notes, as text', async () => {
  const { doc, byId } = fakeDom(IDS);
  const page = details.createPage(doc, fakeApi({ ok: true, value: CATALOGUE }), { id: 'catalogue.broker', activity, activityUi, subtle, clipboard: {} });
  await page.load();
  assert.equal(byId('be-known').hidden, false);
  assert.deepEqual(byId('be-known').children.map((li) => li.children.map(text)), [
    ['analytics.example', ' Synthetic analytics, not needed, blocked'],
    ['*.ads.example', ' <b>Synthetic</b> ads'],
  ]);
  assert.equal(byId('be-s-known').hidden, false);
  // Its known page writes (ADR-1011's amendment of 2026-11-27), as text too.
  assert.equal(byId('be-known-writes').hidden, false);
  assert.deepEqual(byId('be-known-writes').children.map((li) => li.children.map(text)), [
    ['POST https://broker.example/rb_{id}', ' The broker\'s <i>synthetic</i> beacon'],
  ]);
  assert.equal(byId('be-s-known-writes').hidden, false);
  // Its third party (ADR-1002 decision 31): "Allowed by the site script", what it may, as text.
  assert.equal(byId('be-parties').hidden, false);
  assert.deepEqual(byId('be-parties').children.map((li) => li.children.map(text)), [
    ['idp.example', ' Allowed by the site script: Signs you in.', ' Its scripts only.'],
  ]);
  assert.equal(byId('be-s-parties').hidden, false);
});

test('the third parties the site needs, in words (ADR-1002 decision 31): what each may, a wildcard its scope', () => {
  const m = details.parties({
    third_parties: [
      { domain: 'p11.techlab-cdn.com', purpose: "the site's bot check" },
      { domain: '*.reader.example', purpose: 'a reader', may: ['scripts', 'reads'] },
      { domain: 'api.reader.example', purpose: 'reads only', may: ['reads'] },
      { domain: 'fonts.example', purpose: 'its fonts', may: ['fonts', 'styles'] },
      { domain: 'pictures.example', purpose: 'its pictures', may: ['images'] },
    ],
  });
  assert.equal(m.text, say('details_parties_note'));
  assert.deepEqual(m.parties, [
    { host: 'p11.techlab-cdn.com', text: "Allowed by the site script: the site's bot check", may: 'Its scripts only.', scope: null },
    { host: '*.reader.example', text: 'Allowed by the site script: a reader', may: 'Its scripts and reads (fetch, XHR) only.', scope: 'Any host under reader.example.' },
    { host: 'api.reader.example', text: 'Allowed by the site script: reads only', may: 'Its reads (fetch, XHR) only.', scope: null },
    { host: 'fonts.example', text: 'Allowed by the site script: its fonts', may: 'Its style sheets and fonts only.', scope: null },
    { host: 'pictures.example', text: 'Allowed by the site script: its pictures', may: 'Its pictures only.', scope: null },
  ]);
});

test("the page says when it can't show an adapter, and links back to the adapters page", async () => {
  const states = [
    [null, { ok: true, value: null }, "This page's address names no site script: open Details from the Site scripts page.", false],
    ['gone.adapter', { ok: true, value: null }, 'No site script gone.adapter is in this browser: it may have been removed. The Site scripts page lists those you have.', false],
    ['ilconto.bmo', { ok: false, error: { message: 'aborted' } }, "The extension couldn't read this site script just now: reload the page to try again.", true],
    ['ilconto.bmo', undefined, "The extension couldn't read this site script just now: reload the page to try again.", true],
  ];
  for (const [id, answer, said, backHidden] of states) {
    const { doc, byId } = fakeDom(IDS);
    byId('be-details').hidden = true;
    const api = fakeApi(answer);
    const page = details.createPage(doc, api, { id, activity, activityUi, subtle, clipboard: null });
    assert.equal(await page.load(), null);
    assert.equal(text(byId('be-state')), said);
    assert.equal(byId('be-back').hidden, backHidden);
    assert.equal(byId('be-details').hidden, true);
    // A change before anything is shown changes nothing.
    api.storage.onChanged.fire({ [details.NOTICE]: { newValue: NOTICE } }, 'local');
    assert.equal(text(byId('be-notice-text')), '');
  }
});

test("a copy the browser refuses says how to copy instead; a local adapter's page has no notice before it ran", async () => {
  const { doc, byId } = fakeDom(IDS);
  const api = fakeApi({ ok: true, value: LOCAL });
  const page = details.createPage(doc, api, { id: 'local.shop', activity, activityUi, subtle, clipboard: { writeText: async () => { throw new Error('denied'); } } });
  await page.load();
  assert.equal(text(byId('be-code-note')), 'Read-only, as installed: shown here as text, never run here. 1 line.');
  assert.equal(text(byId('be-code-show')), 'Show its 1 line');
  assert.equal(await page.copy(), false);
  assert.equal(text(byId('be-code-status')), "Couldn't copy: select the code and copy it instead.");
  assert.equal(text(byId('be-notice-text')), say('details_not_run'));
  assert.equal(text(byId('be-activity-host')), say('details_not_run'));
  assert.equal(page.renderNotice().text, say('details_not_run'));
});

test("in its page: the adapter of the address's id, read and shown", async () => {
  const { doc, byId } = fakeDom([...IDS, 'be-waiting-host']);
  const api = fakeApi({ ok: true, value: CATALOGUE });
  const ctx = inBrowser(['vendor/ilconto/source-pages.js', 'runner/source-pages-ui.js', 'runner/activity.js', 'runner/activity-ui.js', 'runner/waiting-ui.js', 'runner/adapter-details.js'], {
    document: Object.assign(doc, { querySelectorAll: () => [] }), chrome: api, location: { search: '?id=catalogue.broker' }, crypto: crypto.webcrypto, navigator: { language: 'fr-FR', clipboard: { writeText: async () => {} } },
  });
  await ctx.IlContoAdapterDetails.ready;
  await tick();
  // Its own update waiting for approval, if one does (runner/waiting-ui.js, Design C), then the adapter.
  assert.deepEqual(plain(api.sent), [{ action: 'updates-waiting' }, { action: 'adapter-details', id: 'catalogue.broker' }, { action: 'export-sources' }]);
  assert.equal(ctx.IlContoDetailsWaiting.shown.length, 0);
  assert.equal(text(byId('be-title')), 'Example Broker 2.1.0');
  // In French where the browser speaks it.
  assert.equal(text(byId('be-summary-sends')), 'Il peut envoyer 2 types de requêtes, à www.broker.example et auth.idp.example.');
  assert.equal(text(byId('be-sum-code')), hex(CODE));
  assert.match(text(byId('be-sums')), /Il correspond à l’entrée signée du catalogue\./);
});

test('the page loads only its own scripts and styles, nothing from the network, with a heading per section', () => {
  const html = read('runner/adapter-details.html');
  const sources = [...html.matchAll(/(?:src|href)="([^"#][^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(sources, ['../sidepanel/theme.js', '../sidepanel/panel.css', 'adapters.css', 'settings.html#developers', 'adapters.html', 'catalogue.html', 'publish.html', 'adapters.html', 'locales.js', 'i18n.js', 'waiting-ui.js', 'activity.js', '../vendor/ilconto/source-pages.js', 'source-pages-ui.js', 'activity-ui.js', 'adapter-details.js', 'build-info.js']);
  assert.doesNotMatch(html, /https?:\/\//);
  for (const id of IDS) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.equal([...html.matchAll(/<section /g)].length, 12);
  assert.equal([...html.matchAll(/<h2 /g)].length, 12, 'a heading per section');
  assert.match(html, /id="be-again" role="alertdialog" aria-labelledby="be-again-title" aria-describedby="be-again-text" hidden/);
  // Design B (approved 2026-11-29): what it does and its last run first, the
  // sections as they were, then who made it and its digests beside its code,
  // which is folded, its Copy outside the fold; "On this page" links each.
  const order = [...html.matchAll(/<section [^>]*id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['be-s-summary', 'be-s-hosts', 'be-s-parties', 'be-s-known', 'be-s-known-writes', 'be-s-writes', 'be-s-caps', 'be-s-outputs', 'be-s-run', 'be-export', 'be-s-who', 'be-s-code']);
  const links = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(links, order.slice(1), 'a link to each section after the summary');
  assert.match(html, /<nav class="be-toc" id="be-toc" aria-labelledby="be-toc-title">/);
  assert.ok(html.indexOf('id="be-code-copy"') < html.indexOf('<details class="be-code-fold"'), 'Copy outside the fold');
  assert.match(html, /<details class="be-code-fold" id="be-code-fold">\s*<summary id="be-code-show"><\/summary>\s*<pre class="be-code"/);
  assert.match(html, /<main class="be-body">\n {4}<div id="be-waiting-host" hidden><\/div>\n/, 'the place for an update waiting for approval, first');
  // No words of its own: each element's are its key's (runner/i18n.js).
  const body = html.slice(html.indexOf('<body'));
  assert.deepEqual([...body.matchAll(/>([^<>]*[A-Za-z][^<>]*)</g)].map((m) => m[1]).filter((x) => !/^\s*$/.test(x)), [], 'no English left in the page itself');
  // The code block: labelled by its heading, reachable by the keyboard.
  assert.match(html, /<pre class="be-code" id="be-code" tabindex="0" role="group" aria-labelledby="be-code-title">/, "a named group, not a second landmark of the section's name");
});

test('"Works for me" (ADR-1184): offered after a run that ended well, for an adapter of a repository naming its feedback address; opened only on a press', async () => {
  const works = 'https://github.com/alice/adapters/issues/new?title=Works+for+me%3A+catalogue.broker+2.1.0&body=catalogue.broker+2.1.0';
  const run = (outcome) => {
    const r = activity.createRecorder({ name: 'Example Broker', institutions: [{ name: 'Example Broker', domain: 'broker.example' }], hosts: ['www.broker.example'] }, { kind: 'community', id: 'catalogue.broker', version: '2.1.0' }, { now: () => 0 });
    r.contacted('www.broker.example', 'GET', 1);
    r.end(outcome);
    return activity.keep(undefined, r.snapshot());
  };
  for (const [answer, kept, offered] of [
    [{ ...CATALOGUE, works }, run({ outcome: 'complete' }), true],
    [{ ...CATALOGUE, works }, run({ outcome: 'partial' }), true],
    [{ ...CATALOGUE, works }, run({ outcome: 'failed', reason: 'site_changed' }), false],
    [{ ...CATALOGUE, works }, run(null), false],
    [{ ...CATALOGUE, works: null }, run({ outcome: 'complete' }), false],
  ]) {
    const { doc, byId } = fakeDom(IDS);
    const api = fakeApi({ ok: true, value: answer }, { [activity.KEY]: kept });
    const opened = [];
    api.tabs.create = async (d) => opened.push(d);
    const page = details.createPage(doc, api, { id: 'catalogue.broker', activity, activityUi, subtle });
    await page.load();
    const button = byId('be-summary-run').children.find((c) => c.id === 'be-works');
    assert.equal(Boolean(button), offered, JSON.stringify(kept));
    // Nothing is opened, nor sent, until the person presses it.
    assert.deepEqual(opened, []);
    assert.ok(api.sent.every((m) => m.action !== 'works-for-me'));
    if (offered) {
      assert.equal(button.textContent, 'Works for me');
      assert.match(text(byId('be-summary-run')), /opens its repository's page for it, with its id and version only/);
      button.click();
      assert.deepEqual(opened, [{ url: works }]);
    }
  }
});
