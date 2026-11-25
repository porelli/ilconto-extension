// The person's pause (runner/pause.js) and the content scripts it holds back
// (runner/injection.js), over fakes of both browsers' APIs.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { load, plain, ROOT } from './helpers/runner.mjs';

const pause = load('runner/pause.js');
const injection = load('runner/injection.js');

/** A storage area: get and set, as the browsers' are. */
function area() {
  const kept = {};
  return { kept, get: async (key) => (key in kept ? { [key]: structuredClone(kept[key]) } : {}), set: async (values) => Object.assign(kept, structuredClone(values)) };
}

function fakePause(at = Date.parse('2026-11-24T12:00:00Z')) {
  const clock = { at };
  const api = { storage: { local: area(), session: area() } };
  return { api, clock, p: pause.createPause({ api, now: () => clock.at }) };
}

const BANK = { label: 'Example Bank', domains: ['cdn.bank.example', 'bank.example'] };

test('a site is the institution of every group naming the host, its domains together', () => {
  const groups = [
    { label: 'Example Bank', domains: ['bank.example', '*.cdn.bank.example'], adapter: { id: 'ilconto.bank', name: 'Example Bank' } },
    { label: 'Bank (old)', domains: ['bank.example', 'api.bank.example'] },
    { label: 'Example Bank', domains: ['bank.example'], adapter: { id: 'ilconto.bank', name: 'Example Bank' } },
    { label: 'Mine', domains: ['api.bank.example'], adapter: { id: 'local.bank', name: 'My bank' } },
    { label: 'Store', domains: ['store.example'] },
  ];
  // Its adapters, once each (their Details links), and none for a content script's site.
  assert.deepEqual(pause.siteFor('bank.example', groups), { label: 'Example Bank', domains: ['*.cdn.bank.example', 'api.bank.example', 'bank.example'], adapters: [{ id: 'ilconto.bank', name: 'Example Bank' }] });
  assert.deepEqual(pause.siteFor('api.bank.example', groups).adapters, [{ id: 'local.bank', name: 'My bank' }]);
  assert.deepEqual(pause.siteFor('store.example', groups).adapters, []);
  assert.deepEqual(pause.siteFor('a.cdn.bank.example', groups).label, 'Example Bank');
  assert.equal(pause.siteFor('elsewhere.example', groups), null);
  assert.equal(pause.matches('bank.example', 'BANK.example.'), true);
  assert.equal(pause.matches('*.x.example', 'x.example'), false);
  assert.equal(pause.hostOf('https://bank.example/a'), 'bank.example');
  assert.equal(pause.hostOf(undefined), null);
  assert.equal(pause.idOf(['b', 'a']), 'a b');
  assert.equal(pause.holds(null, 0), false);
  assert.equal(pause.holds({ until: 'resume' }, 0), true);
  assert.equal(pause.holds({ until: 5 }, 6), false);
});

test('a site paused until resumed, kept in local storage only, and resumed', async () => {
  const { api, p } = fakePause();
  await p.ready;
  assert.equal(p.paused('bank.example'), null);
  const id = await p.pauseSite(BANK, 'resume');
  assert.equal(id, 'bank.example cdn.bank.example');
  assert.deepEqual(p.paused('cdn.bank.example'), { scope: 'site', id, label: 'Example Bank', until: 'resume' });
  assert.equal(p.paused('store.example'), null);
  assert.deepEqual(api.storage.local.kept[pause.KEY].sites[id], { label: 'Example Bank', domains: ['bank.example', 'cdn.bank.example'], until: 'resume' });
  assert.equal(api.storage.session.kept[pause.KEY].sites[id], undefined);
  assert.equal(p.pausedRequest({ url: 'https://api.elsewhere.example/', initiator: 'https://bank.example' }), true, 'a request a paused page sends');
  assert.equal(p.pausedRequest({ url: 'https://api.elsewhere.example/', originUrl: 'https://store.example/' }), false);
  // Paused again for another time: one pause, the new one.
  await p.pauseSite(BANK, 'restart');
  assert.equal(api.storage.local.kept[pause.KEY].sites[id], undefined);
  assert.equal(api.storage.session.kept[pause.KEY].sites[id].until, 'restart', 'until the browser restarts: session storage');
  assert.equal(p.view().sites.length, 1);
  await p.resume(id);
  assert.equal(p.paused('bank.example'), null);
  // A new background reads what was kept.
  await p.pauseSite(BANK, 'resume');
  const again = pause.createPause({ api, now: () => 0 });
  await again.ready;
  assert.equal(again.paused('bank.example').scope, 'site');
});

test('everywhere, for an hour: it ends by itself, and prune forgets it', async () => {
  const { clock, p } = fakePause();
  await p.pauseEverywhere('hour');
  assert.deepEqual(p.paused('anything.example'), { scope: 'everywhere', until: clock.at + pause.HOUR_MS });
  await p.pauseSite(BANK, 'hour');
  clock.at += 10;
  assert.equal(p.nextEnd(), clock.at - 10 + pause.HOUR_MS);
  assert.deepEqual(await p.prune(), [], 'nothing ended yet');
  clock.at += pause.HOUR_MS;
  assert.equal(p.paused('bank.example'), null, 'over');
  assert.equal(p.nextEnd(), null);
  assert.deepEqual(plain(await p.prune()), [{ id: 'everywhere', domains: null }, { id: 'bank.example cdn.bank.example', domains: ['bank.example', 'cdn.bank.example'] }]);
  assert.deepEqual(plain(p.view()), { everywhere: null, sites: [] });
  await p.pauseEverywhere('restart');
  assert.equal(p.nextEnd(), null, 'no timed end');
  await p.resume('everywhere');
  assert.equal(p.paused('x'), null);
  await assert.rejects(p.pauseEverywhere('forever'), /a pause lasts until resume, hour, restart/);
});

const SCRIPTS = [
  { site: 'Bank', matches: ['https://bank.example/*'], js: ['content/common.js', 'content/bank.js'], run_at: 'document_idle', also: ['api.bank.example'] },
  { site: 'Bank', matches: ['https://bank.example/*'], js: ['content/bank-boot.js'], run_at: 'document_start' },
  { site: 'Store', matches: ['https://store.example/*', 'https://shop.example/*'], js: ['content/common.js', 'content/store.js'], run_at: 'document_idle' },
];

test('the content scripts: their sites, and what to register while a pause holds', () => {
  assert.deepEqual(injection.hostsOf(SCRIPTS[0]), ['bank.example', 'api.bank.example']);
  assert.deepEqual(injection.groups(SCRIPTS), [
    { label: 'Bank', domains: ['api.bank.example', 'bank.example'] },
    { label: 'Store', domains: ['shop.example', 'store.example'] },
  ]);
  assert.deepEqual(injection.wanted(SCRIPTS, [], false)[0], { id: 'ilconto-content-0', matches: ['https://bank.example/*'], js: ['content/common.js', 'content/bank.js'], runAt: 'document_idle' });
  assert.deepEqual(injection.wanted(SCRIPTS, ['bank.example', '*.cdn.example', 'bank.example'], false)[2].excludeMatches, ['https://*.cdn.example/*', 'https://bank.example/*']);
  assert.deepEqual(injection.wanted(SCRIPTS, [], true), []);
});

test('the shipped list names files that exist, each site with common.js first', () => {
  const listed = JSON.parse(fs.readFileSync(path.join(ROOT, injection.FILE), 'utf8')).scripts;
  for (const entry of listed) for (const file of entry.js) assert.ok(fs.existsSync(path.join(ROOT, file)), file);
  assert.ok(injection.groups(listed).some((g) => g.label === 'PC Express' && g.domains.includes('api.pcexpress.ca')));
});

test("Chrome: registrations kept across sessions, changed only where the pause changed them", async () => {
  const calls = [];
  let registered = [];
  const api = {
    scripting: {
      getRegisteredContentScripts: async () => structuredClone(registered),
      registerContentScripts: async (list) => { calls.push(['register', list.map((s) => s.id)]); registered.push(...list); },
      unregisterContentScripts: async ({ ids }) => { calls.push(['unregister', ids]); registered = registered.filter((s) => !ids.includes(s.id)); },
    },
  };
  const inj = injection.createInjection({ api, mv3: true, scripts: async () => SCRIPTS });
  await inj.sync([], false);
  assert.deepEqual(calls, [['register', ['ilconto-content-0', 'ilconto-content-1', 'ilconto-content-2']]]);
  assert.ok(registered.every((s) => s.persistAcrossSessions === true));
  registered.push({ id: 'someone-else', matches: [] });
  calls.length = 0;
  await inj.sync([], false);
  assert.deepEqual(calls, [], 'nothing changed: nothing done');
  await inj.sync(['bank.example'], false);
  assert.deepEqual(calls, [['unregister', ['ilconto-content-0', 'ilconto-content-1', 'ilconto-content-2']], ['register', ['ilconto-content-0', 'ilconto-content-1', 'ilconto-content-2']]]);
  assert.ok(registered.filter((s) => s.id.startsWith('ilconto-')).every((s) => s.excludeMatches[0] === 'https://bank.example/*'));
  calls.length = 0;
  await inj.sync([], true);
  assert.deepEqual(calls, [['unregister', ['ilconto-content-0', 'ilconto-content-1', 'ilconto-content-2']]]);
  assert.deepEqual(registered.map((s) => s.id), ['someone-else']);
});

test('Firefox: registered each time, the paused domains excluded; one failed sync leaves the next to run', async () => {
  const live = new Set();
  let n = 0;
  let fail = false;
  const api = {
    contentScripts: {
      register: async (details) => {
        if (fail) throw new Error('no');
        n += 1;
        const id = n;
        live.add(id);
        return { details, id, unregister: async () => live.delete(id) };
      },
    },
  };
  const seen = [];
  const original = api.contentScripts.register;
  api.contentScripts.register = async (d) => { seen.push(d); return original(d); };
  const inj = injection.createInjection({ api, mv3: false, scripts: async () => SCRIPTS });
  await inj.sync([], false);
  assert.equal(live.size, 3);
  assert.deepEqual(seen[0], { matches: ['https://bank.example/*'], js: [{ file: 'content/common.js' }, { file: 'content/bank.js' }], runAt: 'document_idle' });
  await inj.sync(['store.example'], false);
  assert.equal(live.size, 3);
  assert.deepEqual(seen.at(-1).excludeMatches, ['https://store.example/*']);
  fail = true;
  await assert.rejects(inj.sync([], false));
  fail = false;
  await inj.sync([], true);
  assert.equal(live.size, 0);
});
