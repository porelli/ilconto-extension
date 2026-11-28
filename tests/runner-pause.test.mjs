// The person's pause (runner/pause.js), over fakes of both browsers' storage.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { load, plain } from './helpers/runner.mjs';

const pause = load('runner/pause.js');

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
