// SPDX-License-Identifier: AGPL-3.0-or-later
// Where a bank's export to Il Conto starts in both browsers (ADR-1005, amended
// 2026-12-21, the operator's ubank run: its run of the day before undone in Il
// Conto, today's read from a week before that run only, so the days in
// between would never be read again), on Il Conto's synthetic Example Bank
// against the stand-in Il Conto on this computer:
// - its first export starts on the person's first day, as before, or with
//   none on the day after the last Il Conto has, asked as it runs (a day
//   kept when the source was added goes stale);
// - "Export everything again" reads everything, the first day aside;
// - a later one asks Il Conto the last day it has of the bank's accounts
//   (`GET /api/v1/import/institutions`) and starts a week before it when
//   that is earlier than a week before its last export and than the newest
//   row its exports delivered (amended 2026-12-23, decision 15: a dormant
//   account's export starts from its last export); account by account when
//   Il Conto lists each account's own day (amended 2026-12-24: accounts
//   whose days differ don't send it back, one behind does).

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, suite } from './harness.mjs';
import { fakeIlConto } from './ilconto.mjs';
import { action, connect, exportAll, key, serve, signedIn } from './exporting.mjs';

const INSTITUTIONS = '/api/v1/import/institutions';

for (const name of BROWSERS) {
  describe(`where a bank's export to Il Conto starts in ${name}`, { concurrency: false }, () => {
    let world;
    let ilconto;
    let bank;
    before(async () => {
      world = await suite(name);
      ilconto = await fakeIlConto();
      world.sites.state.loopback.add(ilconto.port);
      [bank] = serve(world);
      await signedIn(world, bank);
      await connect(world, ilconto);
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    test('after a run undone in Il Conto, from a week before the last day Il Conto has of its accounts, not a week before its last export', async () => {
      await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: bank.manifest.id }, url: bank.setup.page.url, from: bank.setup.since });
      // Its first export: from the person's first day (an Il Conto without the route says nothing), its rows taken
      // into mapped accounts (the newest of Nov 15, synthetic).
      ilconto.institutions = null;
      ilconto.mapped = true;
      const first = await exportAll(world, { keys: [key(bank)], ilconto: true });
      assert.deepEqual([first.results[0].status, first.results[0].reading.since], ['complete', bank.setup.since]);
      const [exported] = (await action(world, { action: 'export-sources' })).filter((s) => s.key === key(bank));
      assert.ok(exported.last.ilconto, 'it reached Il Conto');
      // Il Conto has its newest row (a dormant account's): from its last export less a week, not from Il Conto's day.
      ilconto.institutions = [{ domain: bank.manifest.institutions[0].domain, last_day: '2026-11-15' }];
      const dormant = await exportAll(world, { keys: [key(bank)], ilconto: true });
      assert.equal(dormant.results[0].status, 'complete');
      assert.ok(dormant.results[0].reading.since > '2026-11-08', dormant.results[0].reading.since);
      // Il Conto lists each account with its own last day (amendment of 2026-12-24): the example's accounts' newest rows
      // fall on different days, the institution's day the earliest of them. Each holding what was delivered to it: from
      // its last export, where the institution's day alone sent it back.
      const domain = bank.manifest.institutions[0].domain;
      const newest = {};
      for (const r of [...(bank.expected.outputs.transactions || []), ...(bank.expected.outputs.investments || [])]) {
        if (!newest[r.account_id] || r.date > newest[r.account_id]) newest[r.account_id] = r.date.slice(0, 10);
      }
      const days = Object.entries(newest);
      assert.ok(new Set(days.map(([, d]) => d)).size > 1, "the accounts' last days differ");
      const earliest = days.map(([, d]) => d).sort()[0];
      ilconto.institutions = [{ domain, last_day: earliest, accounts: days.map(([account_id, last_day]) => ({ account_id, last_day })) }];
      const each = await exportAll(world, { keys: [key(bank)], ilconto: true });
      assert.equal(each.results[0].status, 'complete');
      assert.ok(each.results[0].reading.since > '2026-11-08', each.results[0].reading.since);
      // One account genuinely behind what was delivered to it (its rows undone there): from a week before its own day.
      const [latest] = days.slice().sort(([, a], [, b]) => b.localeCompare(a))[0];
      ilconto.institutions = [{ domain, last_day: earliest, accounts: days.map(([account_id, last_day]) => ({ account_id, last_day: account_id === latest ? '2026-10-08' : last_day })) }];
      const behind = await exportAll(world, { keys: [key(bank)], ilconto: true });
      assert.deepEqual([behind.results[0].status, behind.results[0].reading.since], ['complete', '2026-10-01']);
      // That run undone in Il Conto: the bank's accounts there end on Oct 8 (synthetic), long before its last export.
      ilconto.institutions = [{ domain: bank.manifest.institutions[0].domain, last_day: '2026-10-08' }];
      const asked = ilconto.to(INSTITUTIONS).length;
      const second = await exportAll(world, { keys: [key(bank)], ilconto: true });
      assert.deepEqual([second.results[0].status, second.results[0].reading.since], ['complete', '2026-10-01']);
      const questions = ilconto.to(INSTITUTIONS).slice(asked);
      assert.equal(questions.length, 1, 'asked once, before its run');
      assert.equal(questions[0].query.countries, [...bank.manifest.countries].sort().join(','));
      // "Export everything again": everything the site gives, the first day the person chose aside (an operator's
      // Vanguard source couldn't get back rows before its first day); then the usual rule, that day its bound again.
      await action(world, { action: 'export-source-again', key: key(bank) });
      const everything = await exportAll(world, { keys: [key(bank)], ilconto: true });
      assert.deepEqual([everything.results[0].status, everything.results[0].reading.since], ['complete', null]);
      ilconto.institutions = [];
      const usual = await exportAll(world, { keys: [key(bank)], ilconto: true });
      assert.deepEqual([usual.results[0].status, usual.results[0].reading.since], ['complete', bank.setup.since]);
      ilconto.institutions = null;
      ilconto.mapped = false;
    });

    test("a bank added with no first day: its first export starts the day after the last Il Conto has, asked as it runs, never kept", async () => {
      await action(world, { action: 'export-source-remove', key: key(bank) });
      ilconto.institutions = [{ domain: bank.manifest.institutions[0].domain, last_day: '2026-10-08' }];
      await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: bank.manifest.id }, url: bank.setup.page.url, from: '' });
      const [added] = (await action(world, { action: 'export-sources' })).filter((s) => s.key === key(bank));
      assert.equal(added.from, null, "Il Conto's day isn't kept as the source's first day");
      // Il Conto lost rows since (an undo there): the export asks again, and starts from what it has now.
      ilconto.institutions = [{ domain: bank.manifest.institutions[0].domain, last_day: '2026-09-30' }];
      const first = await exportAll(world, { keys: [key(bank)], ilconto: true });
      assert.deepEqual([first.results[0].status, first.results[0].reading.since], ['complete', '2026-10-01']);
      ilconto.institutions = null;
    });
  });
}
