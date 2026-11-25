// Who registered a domain (runner/rdap.js, ADR-1002 decision 17): the
// domains asked for, IANA's bootstrap and the server it names, the lookup's
// own allowlist, RDAP answers read (a registrant published, redacted or
// absent), the limits, the consent asked once, and the answers kept a day.
// Synthetic registries and domains only.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { inBrowser, load } from './helpers/runner.mjs';

const rdap = load('runner/rdap.js');

const BOOT = { version: '1.0', services: [[['example', 'test'], ['https://rdap.registry.example/rdap/']], [['co.example'], ['http://plain.example/', 'https://rdap.co.example/v1']], [['other'], ['ftp://x/']], 'junk', [[7], []]] };
const LIST = rdap.services(BOOT);

/** An RDAP domain answer: a registrant (as given), a registrar, a registration day. */
function answer({ ldhName = 'BANK.EXAMPLE', registrant, redacted, registrar = 'Example Registrar Inc.', registered = '2001-02-03T04:05:06Z' } = {}) {
  const card = (props) => ['vcard', [['version', {}, 'text', '4.0'], ...props]];
  const entities = [{ objectClassName: 'entity', roles: ['registrar'], vcardArray: card([['fn', {}, 'text', registrar]]),
    entities: [{ objectClassName: 'entity', roles: ['abuse'], vcardArray: card([['fn', {}, 'text', '']]) }] }];
  if (registrant !== undefined) entities.push({ objectClassName: 'entity', roles: ['registrant'], vcardArray: card(registrant) });
  const out = { objectClassName: 'domain', ldhName, entities, events: [{ eventAction: 'registration', eventDate: registered }, { eventAction: 'expiration', eventDate: '2030-01-01T00:00:00Z' }] };
  if (redacted) out.redacted = redacted;
  return out;
}

test('the domains asked for: the manifest\'s registrable domain, else two labels, then three, then four', () => {
  assert.deepEqual(rdap.candidates('WWW.Bank.Example.'), ['bank.example', 'www.bank.example']);
  assert.deepEqual(rdap.candidates('a.b.c.bank.co.example'), ['co.example', 'bank.co.example', 'c.bank.co.example']);
  assert.deepEqual(rdap.candidates('cdn.bank.example', 'bank.example'), ['bank.example']);
  assert.deepEqual(rdap.candidates('cdn.bank.example', 'other.example'), ['bank.example', 'cdn.bank.example'], 'a hint the host is not under is none');
  assert.deepEqual(rdap.candidates('cdn.bank.example', 'not a domain'), ['bank.example', 'cdn.bank.example']);
  for (const no of ['localhost', '127.0.0.1', 'bank..example', '-x.example', 'a_b.example', '']) assert.deepEqual(rdap.candidates(no), [], no);
});

test("IANA's bootstrap: its services checked, the longest entry's https server for a domain", () => {
  assert.deepEqual(LIST, [
    [['example', 'test'], ['https://rdap.registry.example/rdap/']],
    [['co.example'], ['https://rdap.co.example/v1/']],
  ]);
  assert.throws(() => rdap.services({}), (e) => e.code === 'bootstrap_invalid');
  assert.throws(() => rdap.services(null), (e) => e.code === 'bootstrap_invalid');
  assert.equal(rdap.serverFor(LIST, 'bank.example'), 'https://rdap.registry.example/rdap/');
  assert.equal(rdap.serverFor(LIST, 'bank.co.example'), 'https://rdap.co.example/v1/', 'the longest entry');
  assert.equal(rdap.serverFor(LIST, 'co.example'), 'https://rdap.registry.example/rdap/', 'an entry is no domain of its own');
  assert.equal(rdap.serverFor(LIST, 'bank.invalid'), null);
});

test("the lookup's own allowlist: the bootstrap's address and the servers it names, https only, no credentials", () => {
  assert.equal(rdap.allowed(rdap.BOOTSTRAP, []), true);
  assert.equal(rdap.allowed('https://rdap.registry.example/rdap/domain/bank.example', LIST), true);
  assert.equal(rdap.allowed('https://rdap.registry.example/other', LIST), false, 'outside the server\'s base');
  assert.equal(rdap.allowed('https://data.iana.org/rdap/other.json', LIST), false);
  assert.equal(rdap.allowed('http://rdap.registry.example/rdap/domain/x', LIST), false);
  assert.equal(rdap.allowed('https://u:p@rdap.registry.example/rdap/domain/x', LIST), false);
  assert.equal(rdap.allowed('https://u@rdap.registry.example/rdap/domain/x', LIST), false);
  assert.equal(rdap.allowed('https://evil.example/rdap/domain/x', LIST), false);
  assert.equal(rdap.allowed('not a url', LIST), false);
  assert.equal(rdap.allowed('https://boot.example/dns.json', [], 'https://boot.example/dns.json'), true);
});

test('an RDAP answer read: a registrant organisation published, redacted (by its words or RFC 9537), or absent', () => {
  const published = rdap.parse(answer({ registrant: [['fn', {}, 'text', 'Domain Admin'], ['org', {}, 'text', 'Example Bank plc']] }), 'bank.example');
  assert.deepEqual(published, { domain: 'bank.example', registrant: 'Example Bank plc', withheld: 'published', registrar: 'Example Registrar Inc.', registered: '2001-02-03' });
  // An organisation as its units; an entity of kind org named by its fn.
  assert.equal(rdap.parse(answer({ registrant: [['org', {}, 'text', ['Example Bank', 'Retail']]] })).registrant, 'Example Bank, Retail');
  assert.equal(rdap.parse(answer({ registrant: [['kind', {}, 'text', 'org'], ['fn', {}, 'text', 'Example Holdings']] })).registrant, 'Example Holdings');
  // Redacted, as most registries do.
  const said = rdap.parse(answer({ registrant: [['fn', {}, 'text', 'REDACTED FOR PRIVACY'], ['org', {}, 'text', 'REDACTED FOR PRIVACY']] }));
  assert.deepEqual([said.registrant, said.withheld], [null, 'redacted']);
  assert.equal(rdap.parse(answer({ registrant: [['fn', {}, 'text', 'A Person']] })).withheld, 'redacted', 'no organisation: a person\'s name is not shown');
  const rfc = rdap.parse(answer({ redacted: [{ name: { description: 'Registrant Organization' }, method: 'removal' }] }));
  assert.deepEqual([rfc.registrant, rfc.withheld], [null, 'redacted']);
  // Absent (a thin registry's answer), and the rest missing.
  const thin = rdap.parse({ objectClassName: 'domain', redacted: [{ name: { type: 'Tech Email' } }, null], entities: [null, { roles: ['registrar'] }], events: [{ eventAction: 'registration', eventDate: 'never' }, null] }, 'asked.example');
  assert.deepEqual(thin, { domain: 'asked.example', registrant: null, withheld: 'absent', registrar: null, registered: null });
  assert.deepEqual(rdap.parse({ objectClassName: 'domain' }, 'a.example'), { domain: 'a.example', registrant: null, withheld: 'absent', registrar: null, registered: null });
  for (const bad of [null, 'x', { objectClassName: 'entity' }]) assert.throws(() => rdap.parse(bad, 'a.example'), (e) => e.code === 'not_rdap');
  assert.equal(rdap.vcard({ vcardArray: ['vcard', [['org', {}, 'text', [7]]]] }, 'org'), null);
  assert.equal(rdap.entities({}).length, 0);
});

test('at most so much of an answer is read', async () => {
  const big = new Response('x'.repeat(10), { headers: { 'content-length': String(rdap.LIMIT + 1) } });
  await assert.rejects(rdap.readLimited(big, rdap.LIMIT), (e) => e.code === 'too_large');
  await assert.rejects(rdap.readLimited(new Response('y'.repeat(100)), 50), (e) => e.code === 'too_large', 'past the limit as it streams');
  await assert.rejects(rdap.readLimited(new Response('<html>'), 50), (e) => e.code === 'not_rdap');
  const parts = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"a":')); c.enqueue(new TextEncoder().encode('1}')); c.close(); } });
  assert.deepEqual(await rdap.readLimited(new Response(parts), 50), { a: 1 });
});

/** The lookup over a fake network and storage: what was fetched, how. */
function world({ boot = BOOT, answers = {}, now = Date.parse('2026-11-25T10:00:00Z'), busy = false, bootstrap, timeout = false } = {}) {
  const store = {};
  const fetched = [];
  const clock = { now };
  const env = {
    store,
    fetched,
    clock,
    busy,
    fetch: async (url, init) => {
      fetched.push({ url, ...init, signal: undefined });
      if (init.signal.aborted) throw new DOMException('aborted', 'AbortError');
      if (url === (bootstrap || rdap.BOOTSTRAP)) {
        if (boot instanceof Error) throw boot;
        return typeof boot === 'number' ? new Response('', { status: boot }) : new Response(JSON.stringify(boot));
      }
      const domain = url.split('/domain/')[1];
      const got = answers[domain];
      if (got === undefined) return new Response('{}', { status: 404 });
      if (typeof got === 'number') return new Response('', { status: got });
      if (got instanceof Error) throw got;
      return new Response(JSON.stringify(got));
    },
  };
  const lookup = rdap.createLookup({
    fetch: env.fetch,
    local: { get: async (key) => ({ [key]: store[key] }), set: async (v) => Object.assign(store, structuredClone(v)) },
    now: () => clock.now,
    busy: () => env.busy,
    setTimeout: (fn) => {
      if (timeout) fn();
      return 1;
    },
    clearTimeout: () => {},
    bootstrap,
  });
  return { env, lookup };
}

test('the first lookup says whom it asks, and asks once the person said yes; the domain alone goes out, with no cookie', async () => {
  const { env, lookup } = world({ answers: { 'bank.example': answer({ registrant: [['org', {}, 'text', 'Example Bank plc']] }) } });
  const asked = await lookup.lookup('www.bank.example', { hint: 'bank.example' });
  assert.deepEqual(asked, { status: 'ask', server: 'rdap.registry.example', domain: 'bank.example' });
  assert.deepEqual(env.fetched.map((f) => f.url), [rdap.BOOTSTRAP], 'only IANA\'s list before the person said yes');
  const done = await lookup.lookup('www.bank.example', { hint: 'bank.example', consent: true });
  assert.equal(done.status, 'done');
  assert.deepEqual(done.result, {
    domain: 'bank.example', registrant: 'Example Bank plc', withheld: 'published', registrar: 'Example Registrar Inc.', registered: '2001-02-03',
    server: 'rdap.registry.example', url: 'https://rdap.registry.example/rdap/domain/bank.example', at: '2026-11-25T10:00:00.000Z',
  });
  const [, sent] = env.fetched;
  assert.deepEqual({ ...sent, headers: undefined }, { url: 'https://rdap.registry.example/rdap/domain/bank.example', method: 'GET', mode: 'cors', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal: undefined, headers: undefined });
  assert.deepEqual(sent.headers, { accept: 'application/rdap+json, application/json' });
  assert.equal(env.store[rdap.KEYS.consent], true);
  // Kept a day: asked again, nothing goes out, even while a run goes on.
  env.busy = true;
  const again = await lookup.lookup('cdn.bank.example', { hint: 'bank.example' });
  assert.deepEqual([again.result.kept, again.result.registrant], [true, 'Example Bank plc']);
  assert.equal(env.fetched.length, 2);
  // Another domain: no second consent, but never while a run goes on.
  await assert.rejects(lookup.lookup('tracker.example'), (e) => e.code === 'busy');
  env.busy = false;
  await assert.rejects(lookup.lookup('tracker.example'), (e) => e.code === 'not_found');
  assert.deepEqual(env.fetched.slice(2).map((f) => f.url), ['https://rdap.registry.example/rdap/domain/tracker.example'], 'the bootstrap kept, no consent asked again');
  // A day later the answer is asked for again.
  env.clock.now += rdap.ANSWER_MS;
  await lookup.lookup('bank.example');
  assert.equal(env.fetched.at(-1).url, 'https://rdap.registry.example/rdap/domain/bank.example');
});

test("a public suffix's 404 asks the next domain; the registry's errors, a name it can't hold, a top-level domain no registry serves", async () => {
  const { lookup, env } = world({ answers: { 'bank.co.example': answer({ ldhName: 'bank.co.example', registrant: [['org', {}, 'text', 'REDACTED']] }), 'down.example': 503 } });
  const got = await lookup.lookup('www.bank.co.example', { consent: true });
  assert.deepEqual([got.result.domain, got.result.withheld, got.result.server], ['bank.co.example', 'redacted', 'rdap.co.example']);
  assert.deepEqual(env.fetched.slice(1).map((f) => f.url), ['https://rdap.registry.example/rdap/domain/co.example', 'https://rdap.co.example/v1/domain/bank.co.example'], 'each domain asked of its own registry');
  await assert.rejects(lookup.lookup('down.example'), (e) => e.code === 'failed' && e.status === 503);
  await assert.rejects(lookup.lookup('bank.invalid'), (e) => e.code === 'no_registry' && e.tld === 'invalid');
  await assert.rejects(lookup.lookup('localhost'), (e) => e.code === 'no_domain');
});

test('the limits: 10 s, an answer too large, a server unreachable; the fetch refuses what its allowlist lacks', async () => {
  const slow = world({ timeout: true });
  await assert.rejects(slow.lookup.lookup('bank.example'), (e) => e.code === 'timeout');
  const far = world({ answers: { 'bank.example': new TypeError('network') } });
  await assert.rejects(far.lookup.lookup('bank.example', { consent: true }), (e) => e.code === 'unreachable');
  const huge = world({ answers: { 'bank.example': { objectClassName: 'domain', pad: 'x'.repeat(rdap.LIMIT) } } });
  await assert.rejects(huge.lookup.lookup('bank.example', { consent: true }), (e) => e.code === 'too_large');
  const plain = world({ bootstrap: 'http://boot.example/dns.json' });
  await assert.rejects(plain.lookup.lookup('bank.example'), (e) => e.code === 'not_allowed');
  assert.equal(plain.env.fetched.length, 0, 'nothing fetched');
});

test("IANA's list: kept a week, read again after; the old one kept when that fails; none at all is said", async () => {
  const { lookup, env } = world();
  await lookup.lookup('bank.example');
  env.clock.now += rdap.BOOTSTRAP_MS - 1;
  await lookup.lookup('bank.example');
  assert.equal(env.fetched.filter((f) => f.url === rdap.BOOTSTRAP).length, 1);
  env.clock.now += 1;
  await lookup.lookup('bank.example');
  assert.equal(env.fetched.filter((f) => f.url === rdap.BOOTSTRAP).length, 2, 'a week later, read again');
  assert.equal(env.store[rdap.KEYS.bootstrap].at, env.clock.now);
  // Read again and failing: the old list serves.
  env.clock.now += rdap.BOOTSTRAP_MS;
  const failing = world({ boot: 500 });
  failing.env.store[rdap.KEYS.bootstrap] = { at: 0, services: LIST };
  assert.equal((await failing.lookup.lookup('bank.example')).status, 'ask');
  await assert.rejects(world({ boot: 500 }).lookup.lookup('bank.example'), (e) => e.code === 'bootstrap_unreachable');
  await assert.rejects(world({ boot: { services: 'no' } }).lookup.lookup('bank.example'), (e) => e.code === 'bootstrap_invalid');
});

test('so many answers are kept, the newest', async () => {
  const answers = {};
  for (let i = 0; i <= rdap.ANSWERS; i += 1) answers[`d${i}.example`] = answer({ ldhName: `d${i}.example` });
  const { lookup, env } = world({ answers });
  for (let i = 0; i <= rdap.ANSWERS; i += 1) {
    env.clock.now += 1;
    await lookup.lookup(`d${i}.example`, { consent: true });
  }
  const kept = Object.keys(env.store[rdap.KEYS.answers]);
  assert.equal(kept.length, rdap.ANSWERS);
  assert.equal(kept.includes('d0.example'), false, 'the oldest let go');
});

test('in the background the file names its lookup on the global', () => {
  const ctx = inBrowser(['runner/rdap.js']);
  assert.equal(ctx.IlContoRdap.BOOTSTRAP, 'https://data.iana.org/rdap/dns.json');
});
