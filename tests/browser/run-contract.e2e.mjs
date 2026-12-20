// SPDX-License-Identifier: AGPL-3.0-or-later
// The extension's runs as they ran (Il Conto's ADR-1391) in both browsers, on
// Il Conto's synthetic Example Bank and Example Store against the stand-in
// Il Conto on this computer (tests/browser/ilconto.mjs), listing the
// contract's capabilities:
// - a run's review batches carry its start and end and its accounts' names
//   on the site, its receipts upload its times; each source's line links to
//   where Il Conto shows its run ("Review in Il Conto", its `review_path`),
//   on the side panel's screen of the source, which opens it in a tab;
// - a run that ended without reading (signed out, then skipped) is reported
//   alone once it stops waiting, as it ended, never with words;
// - to an Il Conto that doesn't list them: none of it is sent;
// - against Il Conto's own release binary when ILCONTO_BIN names one: the
//   accounts' site names reach its external accounts, the run's times its
//   history, a signed-out run's report its history as needing a new
//   sign-in, and each line links to where Il Conto shows it.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, eventually, settled, suite } from './harness.mjs';
import { fakeIlConto, realIlConto } from './ilconto.mjs';
import { action, addSources, connect, exportAll, key, screen, serve, signedIn, until } from './exporting.mjs';

const TODAY = ['import.provenance.countries', 'network.blocked_writes', 'network.own_files'];
const CONTRACT = [...TODAY, 'import.run_times', 'import.source_runs', 'import.account_names', 'import.known.dates'];
const BATCHES = '/api/v1/import/review-batches';
const RECEIPTS = '/api/v1/import/receipts';
const REPORTS = '/api/v1/import/source-runs';

/** Source `ex` exported alone while its site signed the person out: it waits, then its sign-in tab is closed. Its end. */
async function signedOutThenClosed(world, ex) {
  await signedIn(world, ex, false);
  await action(world, { action: 'export-all', ilconto: true, files: false, keys: [key(ex)] });
  const waiting = await until(async () => {
    const state = await action(world, { action: 'export-state' });
    return state.results[0].waiting === true && state;
  });
  assert.equal(waiting.results[0].waiting, true, 'it waits for the person');
  await world.browser.send({ ilcontoTest: 'close-tab', tabId: waiting.results[0].tab_id });
  const state = await eventually(async () => {
    const now = await action(world, { action: 'export-state' });
    return !now.running && now;
  }, 'the export never ended');
  await signedIn(world, ex);
  return state;
}

for (const name of BROWSERS) {
  describe(`the runs as they ran (Il Conto's ADR-1391) in ${name}`, { concurrency: false }, () => {
    let world;
    let ilconto;
    let bank;
    let store;
    before(async () => {
      world = await suite(name);
      ilconto = await fakeIlConto();
      ilconto.capabilities = CONTRACT;
      world.sites.state.loopback.add(ilconto.port);
      [bank, , store] = serve(world);
      for (const ex of [bank, store]) await signedIn(world, ex);
      await connect(world, ilconto);
      await addSources(world, [bank, store]);
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    test("each batch has its run's times and accounts' names, the receipts their times; each line links to where Il Conto shows its run", async () => {
      const state = await exportAll(world, { ilconto: true, files: false });
      assert.deepEqual(state.results.map((r) => r.status), ['complete', 'complete'], JSON.stringify(state.results));
      const [bankRun, storeRun] = state.results;
      const batches = ilconto.sent(BATCHES);
      assert.ok(batches.length > 0);
      for (const batch of batches) {
        assert.deepEqual([batch.started_at, batch.ended_at], [bankRun.started_at, bankRun.ended_at]);
        assert.deepEqual(batch.accounts, bank.expected.outputs.accounts.map((a) => ({ account_id: a.account_id, institution_name: a.institution_name, name: a.name })));
      }
      const [upload] = ilconto.to(RECEIPTS);
      assert.deepEqual([upload.query.started_at, upload.query.ended_at], [storeRun.started_at, storeRun.ended_at]);
      // Complete runs whose data went: no report of their own.
      assert.equal(ilconto.to(REPORTS).length, 0);
      // The bank's rows wait for their accounts' mapping; the store's receipts are in the history on their run.
      assert.equal(bankRun.review_url, `${ilconto.url}/imports/accounts`);
      assert.match(storeRun.review_url, new RegExp(`^${ilconto.url.replaceAll('.', '\\.')}/imports\\?run=[0-9a-f-]{36}$`));
      // The side panel's screen of the bank: "Review in Il Conto" on its line opens it in a tab.
      const page = await world.browser.page('sidepanel/panel.html');
      try {
        await screen(world, page, key(bank));
        const press = `(() => {
          const b = [...document.querySelectorAll('#be-source button')].find((x) => x.getAttribute('aria-label') === "Review in Il Conto: Example Bank's run");
          if (!b) return false;
          b.click();
          return b.textContent;
        })()`;
        assert.equal(await until(() => world.browser.evaluate(page, press)), 'Review in Il Conto');
        const opened = await settled(async () => (await world.browser.send({ ilcontoTest: 'tabs' })).value.some((t) => t.url === bankRun.review_url));
        assert.equal(opened, true, 'its review, in a tab');
      } finally {
        await world.browser.closeTab(page);
      }
    });

    test('a run that ended signed out is reported alone once it stops waiting, as it ended, and its line links to it', async () => {
      const before = ilconto.sent(BATCHES).length;
      const state = await signedOutThenClosed(world, bank);
      assert.deepEqual(state.results.map((r) => r.status), ['skipped']);
      assert.equal(ilconto.sent(BATCHES).length, before, 'nothing sent of it');
      const [report] = ilconto.sent(REPORTS);
      assert.deepEqual([report.outcome, report.trigger, report.provenance.adapter_id, report.provenance.adapter_version], ['signed_out', 'manual', 'example.example-bank', '1.0.0']);
      assert.ok(report.reason === undefined || /^[a-z0-9_]{1,64}$/.test(report.reason), `a code, never words: ${report.reason}`);
      assert.ok(Date.parse(report.started_at) <= Date.parse(report.ended_at));
      assert.equal(ilconto.sent(REPORTS).length, 1, 'once, not once a try');
      assert.match(state.results[0].review_url, new RegExp(`^${ilconto.url.replaceAll('.', '\\.')}/imports\\?run=`));
    });

    test("to an Il Conto that doesn't list them, none of it is sent, and the export goes through", async () => {
      ilconto.capabilities = TODAY;
      try {
        const reports = ilconto.to(REPORTS).length;
        const before = ilconto.sent(BATCHES).length;
        await action(world, { action: 'export-source-again', key: key(bank) });
        const state = await exportAll(world, { ilconto: true, files: false, keys: [key(bank)] });
        assert.deepEqual(state.results.map((r) => [r.status, r.send_error]), [['complete', null]], JSON.stringify(state.results));
        for (const batch of ilconto.sent(BATCHES).slice(before)) assert.deepEqual(['started_at' in batch, 'ended_at' in batch, 'accounts' in batch], [false, false, false]);
        await signedOutThenClosed(world, bank);
        assert.equal(ilconto.to(REPORTS).length, reports, 'no report');
      } finally {
        ilconto.capabilities = CONTRACT;
      }
    });
  });
}

const BIN = process.env.ILCONTO_BIN;

for (const name of BROWSERS) {
  describe(`the runs as they ran, to Il Conto's release binary, in ${name}`, { concurrency: false, skip: BIN ? false : 'set ILCONTO_BIN to an Il Conto release binary' }, () => {
    let world;
    let ilconto;
    let bank;
    before(async () => {
      world = await suite(name);
      ilconto = await realIlConto(BIN);
      world.sites.state.loopback.add(ilconto.port);
      [bank] = serve(world);
      await signedIn(world, bank);
      await connect(world, ilconto);
      await addSources(world, [bank]);
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    test('Il Conto lists the contract; the accounts reach it by their site names, the run its history with its times, the line its review', async () => {
      const version = await fetch(`${ilconto.url}/api/v1/version`).then((r) => r.json());
      for (const c of CONTRACT) assert.ok(version.capabilities.includes(c), c);
      const state = await exportAll(world, { ilconto: true, files: false });
      const [run] = state.results;
      assert.deepEqual([run.status, run.send_error], ['complete', null], JSON.stringify(run));
      // Held for their accounts' mapping: Account mapping.
      assert.equal(run.review_url, `${ilconto.url}/imports/accounts`);
      const accounts = await ilconto.api('GET', '/api/v1/import/external-accounts');
      assert.equal(accounts.status, 200);
      const names = Object.fromEntries(accounts.body.map((a) => [a.external_account_id, a.site_name]));
      for (const a of bank.expected.outputs.accounts.filter((x) => Object.prototype.hasOwnProperty.call(names, x.account_id))) assert.equal(names[a.account_id], a.name, a.account_id);
      assert.ok(Object.values(names).some((n) => n !== null), JSON.stringify(accounts.body));
      const runs = await ilconto.api('GET', '/api/v1/source-runs');
      const [source] = runs.body;
      assert.deepEqual([Date.parse(source.started_at), Date.parse(source.ended_at)], [Date.parse(run.started_at), Date.parse(run.ended_at)]);
    });

    test('a run that ended signed out reaches its history as needing a new sign-in, and its line links to it there', async () => {
      const state = await signedOutThenClosed(world, bank);
      const [run] = state.results;
      assert.equal(run.status, 'skipped');
      const found = new RegExp(`^${ilconto.url.replaceAll('.', '\\.')}/imports\\?run=([0-9a-f-]{36})$`).exec(run.review_url);
      assert.ok(found, run.review_url);
      const kept = await ilconto.api('GET', `/api/v1/source-runs/${found[1]}`);
      assert.equal(kept.status, 200);
      assert.equal(kept.body.outcome, 'needs_reauth');
    });
  });
}
