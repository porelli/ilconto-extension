// SPDX-License-Identifier: AGPL-3.0-or-later
// "Export all", "Export to Il Conto" and "Save files" in both browsers (ADR-1005,
// plan stream X-5), on Il Conto's three synthetic examples served at once
// (Example Bank, Example Broker, Example Store):
// - against a stand-in of Il Conto on this computer (tests/browser/ilconto.mjs),
//   which records exactly what the extension sent: the device grant, review
//   batches with each adapter's provenance, the grants import, the receipts
//   file, no cookie; the files "Save files" keeps; a site that signed the
//   person out is said, its sign-in page opened, and exported again; the
//   Settings page shows it all; a run told what the stand-in already has
//   (ADR-1329) leaves out the store's complete receipt;
// - connecting from Settings with no permission for the instance
//   yet: the browser asked for it from the person's click (granted in
//   Firefox, where a pref answers the prompt; left waiting for the person in
//   Chromium, whose prompt nothing answers), the background refusing until
//   it is granted, then the device grant, also at [::1] in Firefox;
// - two installations of the extension (two profiles of the browser, each
//   its own storage) linked to one Il Conto (2026-11-28): each named for its
//   browser and system and its own grant there; both keep exporting and
//   refreshing their tokens after the other linked, the same installation
//   linked again replaces only its own grant, one disconnected leaves the
//   other linked; against the stand-in and, with ILCONTO_BIN, Il Conto;
// - against Il Conto's own release binary when ILCONTO_BIN names one (it
//   needs an Il Conto with the import API's provenance, grants and receipts):
//   rows reach the account-mapping inbox and then review with their
//   provenance, the grants and the receipts are imported, and each run's
//   network report is kept with its source run (ADR-1037); the adapters that
//   brought the data are kept once each, with the package hash Il Conto's
//   example catalogue has (Il Conto's ADR-1353, ADR-1357), "Add sources"
//   opens on them as the person's, "Stop suggesting this" and "Suggest
//   again" are kept there; and a run told what Il Conto has (its ADR-1283)
//   leaves out the receipts it imported, the runner passing on each one's
//   `document` as Il Conto says it (`import.known.documents`, 1.0.32: 1.0.31
//   dropped it, so the Amazon stores' backfill never ran).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, eventually, runOn, settled, suite } from './harness.mjs';
import { fakeIlConto, realIlConto } from './ilconto.mjs';
import { action, addSources, connect, exportAll, key, savedFiles, serve, signedIn, sleep, until } from './exporting.mjs';
import { pages as formats } from '../helpers/source-pages.mjs';
import { load } from '../helpers/runner.mjs';



/** The name an installation in browser `name` gives itself on this computer: "<browser> on <OS>". */
const SYSTEM = { linux: 'Linux', darwin: 'macOS', win32: 'Windows', openbsd: 'OpenBSD', android: 'Android' }[process.platform];
const NAMED = (name) => new RegExp(`^${name === 'firefox' ? 'Firefox' : '(Chromium|Chrome|Edge|Brave|Opera)'}${SYSTEM ? ` on ${SYSTEM}` : ''}$`);
/** The review batches Il Conto's shared reviewBatches makes of each example's run (pinned from its adapters/source-pages). */
const REVIEW_BATCHES = Object.fromEntries(JSON.parse(fs.readFileSync(new URL('../fixtures/ilconto/adapters/source-pages/fixtures/review-batches.json', import.meta.url), 'utf8')).examples.map((e) => [e.example, e.batches]));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** A result's detail, in English (the background's lines are coded, runner/i18n.js). */
const en = (detail) => (typeof detail === 'string' ? detail : globalThis.IlContoI18n.word('en', detail));

/**
 * Export all of `options` for a source signed out: it waits for the person
 * (ADR-1351), on its sign-in tab; then that tab closed, which skips it, or
 * Stop (`stop`). Its end.
 */
async function waitedThenSkipped(world, options, { stop = false } = {}) {
  await action(world, { action: 'export-all', ...options });
  const waiting = await until(async () => {
    const state = await action(world, { action: 'export-state' });
    return state.results[0].waiting === true && state;
  });
  // Its sign-in page's load tries it again from that tab: before a Stop, let that try end, as a Stop
  // meeting a try lets it end as it read (ADR-1351 decision 5). Its tab may have loaded before it
  // waited: no try. (A tab closed during the try skips it all the same.)
  let tried = false;
  // timing: a short window, not a wait for a condition: when the tab loaded before it waited, no try comes.
  for (let i = 0; stop && i < 150; i += 1) {
    const { status } = (await action(world, { action: 'export-state' })).results[0];
    if (status === 'running') tried = true;
    else if (tried && status === 'waiting') break;
    await sleep(20);
  }
  assert.equal(en(waiting.results[0].detail), `Waiting for you to sign in to ${waiting.results[0].name} (1 of 1). Export all carries on by itself once you're in.`);
  const tabId = waiting.results[0].tab_id;
  // Stopped: it ends, then its tab is closed (left open, as the person may still sign in there).
  if (stop) await action(world, { action: 'export-stop' });
  else await world.browser.send({ ilcontoTest: 'close-tab', tabId });
  const state = await eventually(async () => {
    const now = await action(world, { action: 'export-state' });
    return !now.running && now;
  }, 'the export never ended');
  if (stop) await world.browser.send({ ilcontoTest: 'close-tab', tabId });
  return state;
}

for (const name of BROWSERS) {
  describe(`Export all in ${name}`, { concurrency: false }, () => {
    let world;
    let ilconto;
    let examples;
    before(async () => {
      world = await suite(name);
      ilconto = await fakeIlConto();
      world.sites.state.loopback.add(ilconto.port);
      examples = serve(world);
      for (const ex of examples) await signedIn(world, ex);
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    test('connect to Il Conto with the device grant, import:write only, no cookie', async () => {
      assert.equal((await action(world, { action: 'ilconto-state' })).connected, false);
      await connect(world, ilconto);
      const state = await action(world, { action: 'ilconto-state' });
      assert.deepEqual([state.connected, state.url, state.pending], [true, ilconto.url, null]);
      const device = ilconto.requests.find((r) => r.path === '/oauth/device_authorization');
      // Besides the client and its scope, only this installation's id and its name: the browser's and the system's.
      assert.deepEqual(Object.keys(device.form).sort(), ['client_id', 'installation_id', 'installation_name', 'scope']);
      assert.deepEqual([device.form.client_id, device.form.scope], ['ilconto-extension', 'import:write']);
      assert.match(device.form.installation_name, NAMED(name));
      assert.match(device.form.installation_id, UUID);
      assert.equal(device.form.installation_id, (await world.browser.send({ ilcontoTest: 'installation' })).value);
    });

    test('Export all: every example read, and sent to Il Conto with its provenance', async () => {
      await addSources(world, examples);
      const state = await exportAll(world, { ilconto: true, files: true });
      assert.deepEqual(state.results.map((r) => [r.name, r.status, r.send_error]), [['Example Bank', 'complete', null], ['Example Broker', 'complete', null], ['Example Store', 'complete', null]], JSON.stringify(state.results.map((r) => [r.reason, r.detail])));
      const [bank, broker, store] = examples.map((e) => e.expected.outputs);
      // Rows and balances: one review batch per source, each with its adapter's provenance.
      const batches = ilconto.sent('/api/v1/import/review-batches');
      assert.equal(batches.length, 2);
      // With the countries its manifest names, for Il Conto's suggestion of an account's country (its ADR-1056).
      assert.deepEqual(batches[0].provenance, { adapter_id: 'example.example-bank', adapter_name: 'Example Bank', adapter_version: '1.0.0', review: 'reviewed', countries: ['CA'] });
      // Under the source Il Conto's own runners give an adapter's rows.
      assert.deepEqual(batches[0].records, formats.sourced(bank.transactions, 'plugin_example_example-bank'));
      // Its balances and, read whole, its savings statement's closing balance with its lines: the five
      // Il Conto's own runners send (its adapters/source-pages/fixtures/review-batches.json, pinned).
      assert.equal(batches[0].balances.length, 5);
      assert.deepEqual(batches[0].balances, REVIEW_BATCHES['example-bank'][0].balances);
      assert.deepEqual(batches[1].provenance, { adapter_id: 'example.example-broker', adapter_name: 'Example Broker', adapter_version: '1.0.0', review: 'reviewed', countries: ['CA'] });
      assert.deepEqual(batches[1].records, formats.sourced([...broker.transactions, ...broker.investments], 'plugin_example_example-broker'));
      assert.deepEqual(batches[1].balances, formats.sourced(broker.balances, 'plugin_example_example-broker'));
      assert.deepEqual(batches[1].balances, REVIEW_BATCHES['example-broker'][0].balances);
      // Grants and receipts, each with the adapter's provenance under its run source.
      const [grants] = ilconto.sent('/api/v1/import/grants');
      assert.deepEqual(grants.rows, broker.grants);
      assert.deepEqual([grants.provenance.adapter_id, grants.run_source], ['example.example-broker', 'plugin_example_example-broker']);
      assert.deepEqual(ilconto.to('/api/v1/import/receipts')[0].query, { run_source: 'plugin_example_example-store', adapter_id: 'example.example-store', adapter_name: 'Example Store', adapter_version: '1.0.0', adapter_review: 'reviewed' });
      // Each run's network report (ADR-1037), once: with its batch (the
      // broker's grants then go without it), after its receipts file.
      assert.equal(grants.network_report, undefined);
      // Each source's export its own, so its batches are one source run (ADR-0996).
      assert.match(batches[0].export, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.notEqual(batches[0].export, batches[1].export);
      const reports = [batches[0].network_report, batches[1].network_report];
      const [put] = ilconto.to(/^\/api\/v1\/source-runs\//);
      assert.equal(put.method, 'PUT');
      assert.match(put.path, /^\/api\/v1\/source-runs\/00000000-0000-4000-8000-\d{12}\/network$/);
      reports.push(put.json);
      for (const [i, report] of reports.entries()) {
        const ex = examples[i];
        const hosts = ex.manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));
        assert.deepEqual(report.allowed, hosts, ex.manifest.id);
        assert.ok(report.requests.length > 0, `${ex.manifest.id}: its own requests`);
        for (const r of report.requests) {
          assert.ok(hosts.includes(r.host), r.host);
          assert.match(r.path, /^\/[^?#]*$/, 'a path, no query');
          assert.deepEqual(Object.keys(r).sort(), ['at', 'host', 'kind', 'method', 'path', 'size', 'status']);
        }
        assert.ok(report.contacted.some((c) => hosts.includes(c.host)), `${ex.manifest.id}: its site contacted`);
      }
      assert.deepEqual(state.results.map((r) => r.sent.network), ['kept', 'kept', 'kept']);
      const [file] = ilconto.sent('/api/v1/import/receipts');
      assert.deepEqual([file.format, file.version, file.source], ['ilconto.receipts', 1, 'store.example']);
      assert.deepEqual(file.receipts.map((r) => r.id).sort(), store.receipts.map((r) => r.id).sort());
      // What Il Conto did is coded (runner/i18n.js): in English, its receipts.
      assert.match(globalThis.IlContoI18n.word('en', state.results[2].sent_line), /receipts: 2 added, 0 updated, 0 unchanged\.$/);
      assert.deepEqual([state.results[2].sent.receipts.held, state.results[2].sent.receipts.refused], [0, 0]);
      // Never a cookie, always the token.
      for (const r of ilconto.requests) assert.equal(r.headers.cookie, undefined, r.path);
      for (const r of ilconto.requests.filter((q) => q.path.startsWith('/api/') && q.path !== '/api/v1/version')) assert.match(r.headers.authorization, /^Bearer ilca_fake/);
      // What it takes asked of its open version route, before each source's data: no token there.
      const asked = ilconto.to('/api/v1/version');
      assert.ok(asked.length >= 3, 'asked before each source');
      assert.ok(asked.every((r) => r.headers.authorization === undefined));
      // Each source now remembers its export to Il Conto; to files once the page saved them.
      assert.ok((await action(world, { action: 'export-sources' })).every((s) => s.last.ilconto !== null && s.last.files === null));
      await action(world, { action: 'export-files-saved', key: key(examples[0]), started_at: state.started_at });
      assert.notEqual((await action(world, { action: 'export-sources' }))[0].last.files, null);
      assert.equal((await action(world, { action: 'export-state' })).results[0].saved, true);
    });

    test('Save files: the CSVs, the receipts file and the statements, as the run read them', async () => {
      const at = new Date().toISOString();
      for (const ex of examples) {
        const files = await savedFiles(world, key(ex));
        const want = formats.files({ outputs: ex.expected.outputs, files: ex.expected.files.map((f) => ({ ...f, bytes: '' })) }, ex.manifest, at, formats.runSource(ex.manifest.id, ''));
        assert.deepEqual(files.map((f) => f.name), want.map((f) => f.name));
        for (const [got, w] of files.map((f, i) => [f, want[i]])) {
          if (w.text !== undefined && !w.name.endsWith('receipts.json')) assert.equal(got.text, w.text, got.name);
          if (w.base64 !== undefined) {
            const sha = ex.expected.files.find((f) => w.name.endsWith(f.name)).sha256;
            const digest = await crypto.subtle.digest('SHA-256', Buffer.from(got.base64, 'base64'));
            assert.equal(Buffer.from(digest).toString('hex'), sha, got.name);
          }
        }
      }
    });

    test('a site that signed the person out: it waits for them (ADR-1351), skipped once its sign-in tab is closed, said, its page opened for them, then exported again', async () => {
      const bankEx = examples[0];
      await signedIn(world, bankEx, false);
      // The first export again from the harness's day, as a new source.
      await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: bankEx.manifest.id }, url: bankEx.setup.page.url, from: bankEx.setup.since });
      const before = ilconto.sent('/api/v1/import/review-batches').length;
      // It waits for the person to sign in (ADR-1351); its sign-in tab closed, it is skipped,
      // saying so and the adapter's words, not a shared code, once under it.
      const out = await waitedThenSkipped(world, { ilconto: true, files: false, keys: [key(bankEx)] });
      assert.deepEqual(out.results.map((r) => [r.status, r.reason, en(r.detail)]), [['skipped', null, 'Its sign-in tab was closed, so it was skipped. The page holds no session.']]);
      assert.equal(ilconto.sent('/api/v1/import/review-batches').length, before, 'nothing sent');
      // Its row offers "Sign in" now, after a run that ended signed out (before it, none: sources.e2e.mjs).
      const { row } = (await action(world, { action: 'export-sources' })).find((s) => s.key === key(bankEx));
      assert.deepEqual([row.sign_in_when, row.last_run.outcome], ['signed_out', 'signed_out']);
      assert.equal(formats.sourceRow('en', row, 'UTC').signIn.label, 'Sign in');
      const tabsBefore = (await world.browser.send({ ilcontoTest: 'tabs' })).value.length;
      await action(world, { action: 'export-sign-in', key: key(bankEx) });
      let tabs = [];
      await settled(async () => (tabs = (await world.browser.send({ ilcontoTest: 'tabs' })).value).some((t) => t.url === bankEx.setup.page.url));
      assert.equal(tabs.length, tabsBefore + 1);
      assert.ok(tabs.some((t) => t.url === bankEx.setup.page.url), 'the bank\'s page, in a tab of the person\'s');
      // The person signs in there; the extension is told to export it again.
      await signedIn(world, bankEx);
      const again = await exportAll(world, { ilconto: true, files: false, keys: [key(bankEx)] });
      assert.equal(again.results[0].status, 'complete');
      assert.deepEqual(ilconto.sent('/api/v1/import/review-batches').at(-1).records, formats.sourced(bankEx.expected.outputs.transactions, 'plugin_example_example-bank'));
    });

    test("Export all copies a tab of the person's open on the site: a sign-in kept in its sessionStorage comes with it", async () => {
      // As BIL's: the session only in the tab's sessionStorage (ADR-1002, amendment of 2026-11-27).
      const bankEx = examples[0];
      const { local, session } = bankEx.site.storage(bankEx.setup.page);
      const kept = { ...session, ...local };
      // Only this tab of the person's on the site (the sign-in one before is closed).
      for (const t of (await world.browser.send({ ilcontoTest: 'tabs' })).value.filter((t) => String(t.url).startsWith('https://bank.example/'))) {
        await world.browser.send({ ilcontoTest: 'close-tab', tabId: t.id });
      }
      const tab = await world.browser.open(bankEx.setup.page.url);
      try {
        await world.browser.evaluate(tab, `(() => {
          localStorage.clear();
          sessionStorage.clear();
          for (const [k, v] of Object.entries(${JSON.stringify(kept)})) sessionStorage.setItem(k, v);
          // Gone if the page loads again: the person's tab is never navigated nor reloaded.
          window.__ilcontoTestKept = 'still here';
          return true;
        })()`);
        const copied = await exportAll(world, { ilconto: false, files: true, keys: [key(bankEx)] });
        assert.equal(copied.results[0].status, 'complete', JSON.stringify(copied.results[0]));
        // The person's own tab is still signed in, on its page, as it was (BIL's session lives in sessionStorage).
        const after = await world.browser.evaluate(tab, `JSON.stringify({ href: location.href, kept: window.__ilcontoTestKept || null, session: Object.fromEntries(Object.keys(${JSON.stringify(kept)}).map((k) => [k, sessionStorage.getItem(k)])) })`);
        assert.deepEqual(JSON.parse(after), { href: bankEx.setup.page.url, kept: 'still here', session: kept });
      } finally {
        await world.browser.closeTab(tab);
      }
      // Only another site's tab open: it is left alone, and the source's page opens in a new tab, with no session.
      const other = await world.browser.open(examples[1].setup.page.url);
      try {
        await world.browser.evaluate(other, "(() => { window.__ilcontoTestKept = 'still here'; return true; })()");
        const fresh = await waitedThenSkipped(world, { ilconto: false, files: true, keys: [key(bankEx)] }, { stop: true });
        // Stopped while waiting: skipped. A Stop that meets its sign-in tab's try (the tab's load can come
        // late on a slow host) lets the try end as it read, signed out (ADR-1351 decision 5): either way it ends.
        const end = [fresh.results[0].status, en(fresh.results[0].detail)];
        if (end[0] === 'signed_out') assert.deepEqual(end, ['signed_out', 'The page holds no session.']);
        else assert.deepEqual(end, ['skipped', 'Export all was stopped before it was done. The page holds no session.']);
        const left = await world.browser.evaluate(other, 'JSON.stringify({ href: location.href, kept: window.__ilcontoTestKept || null })');
        assert.deepEqual(JSON.parse(left), { href: examples[1].setup.page.url, kept: 'still here' });
      } finally {
        await world.browser.closeTab(other);
      }
      await signedIn(world, bankEx);
      const back = await exportAll(world, { ilconto: true, files: false, keys: [key(bankEx)] });
      assert.equal(back.results[0].status, 'complete');
    });

    test("the site sends the run's tab to a sign-in page on a host the adapter doesn't declare: the source waits, and skipped says where and what to do, never the browser's error", async () => {
      // The live Fidelity run of 2026-11-29: "Cannot access contents of url https://nb.fidelity.com/public/...".
      const bankEx = examples[0];
      const origin = new URL(bankEx.setup.page.url).origin;
      const AWAY = 'https://signin.elsewhere.example/public/home';
      const inject = world.sites.state.inject;
      // Signed out: the site's page sends the tab to its sign-in page elsewhere as it loads.
      await signedIn(world, bankEx, false);
      world.sites.state.pages.set(`${origin}/__test/away.js`, { status: 200, type: 'text/javascript', body: Buffer.from(`location.replace(${JSON.stringify(`${AWAY}#/summary`)});`) });
      world.sites.state.pages.set(AWAY, { status: 200, type: 'text/html', body: Buffer.from('<!doctype html><html><head><title>Sign in</title></head><body>Sign in</body></html>') });
      world.sites.state.inject = (url) => (url.origin === origin ? '<script src="/__test/away.js"></script>' : inject(url));
      for (const t of (await world.browser.send({ ilcontoTest: 'tabs' })).value.filter((t) => String(t.url).startsWith(origin))) {
        await world.browser.send({ ilcontoTest: 'close-tab', tabId: t.id });
      }
      try {
        // It waited for the person (ADR-1351); its sign-in tab closed, it is skipped, saying what its run said.
        const out = await waitedThenSkipped(world, { ilconto: false, files: true, keys: [key(bankEx)] });
        assert.deepEqual(out.results.map((r) => [r.status, r.reason]), [['skipped', null]], JSON.stringify(out.results));
        const closed = 'Its sign-in tab was closed, so it was skipped. ';
        const said = en(out.results[0].detail);
        assert.ok(said.startsWith(closed), said);
        const SENT = "The site sent you to signin.elsewhere.example, which Example Bank doesn't reach: sign in to Example Bank in this browser, then run it again.";
        // Chromium lets the tab go there (the guard's block an error page at that address); Firefox's guard keeps the page, whose adapter finds no session.
        if (name === 'firefox') assert.ok([SENT, 'The page holds no session.'].includes(said.slice(closed.length)), said);
        else assert.equal(said.slice(closed.length), SENT);
      } finally {
        world.sites.state.inject = inject;
        world.sites.state.pages.delete(`${origin}/__test/away.js`);
        world.sites.state.pages.delete(AWAY);
        await signedIn(world, bankEx);
      }
      // Signed in again, the source's last export is a complete one, as the tests after it expect.
      assert.equal((await exportAll(world, { ilconto: false, files: true, keys: [key(bankEx)] })).results[0].status, 'complete');
    });

    test('Settings shows the connection, the sources and their last export', async () => {
      const page = await world.browser.page('runner/settings.html');
      try {
        const bank = `document.querySelector('#be-src-list li[data-key="${key(examples[0])}"]')`;
        let text = '';
        await settled(async () => /Last (sent to Il Conto|saved as files) \d{4}-\d\d-\d\d/.test(text = await world.browser.evaluate(page, `(${bank} || { textContent: '' }).textContent`)));
        assert.match(text, /Last (sent to Il Conto|saved as files) \d{4}-\d\d-\d\d/);
        assert.match(text, /Starts at https:\/\/bank\.example\//);
        // The connection's line, once drawn (it waits on its own answer, not the sources').
        const state = await until(async () => (await world.browser.evaluate(page, "document.getElementById('be-ic-state').textContent")) || null);
        assert.match(state, new RegExp(`^Connected to ${ilconto.url.replaceAll('.', '\\.')}`));
        const sources = await world.browser.evaluate(page, "document.getElementById('be-src-list').textContent");
        for (const n of ['Example Bank', 'Example Broker', 'Example Store']) assert.match(sources, new RegExp(n));
      } finally {
        await world.browser.closeTab(page);
      }
    });

    test('"Export everything again" from Settings › Sources: confirmed, the source\'s last exports forgotten, its next export sends it all', async () => {
      const bankEx = examples[0];
      assert.notEqual((await action(world, { action: 'export-sources' })).find((s) => s.key === key(bankEx)).last.ilconto, null);
      const page = await world.browser.page('runner/settings.html#sources');
      try {
        const mark = (label, id) => world.browser.evaluate(page, `(() => {
          const b = [...document.querySelectorAll('#be-src-list button')].find((x) => x.textContent === ${JSON.stringify(label)});
          if (b) b.id = ${JSON.stringify(id)};
          return Boolean(b);
        })()`);
        const found = await settled(() => mark('Export everything again from Example Bank', 'test-again'));
        assert.ok(found, 'the button, on its source');
        // A person's click, the button scrolled into view first (Firefox's pointer stays in the viewport).
        const click = async (selector) => {
          await world.browser.evaluate(page, `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center' })`);
          await world.browser.click(page, selector);
        };
        const hidden = () => world.browser.evaluate(page, "document.getElementById('be-again').hidden");
        // Its button pressed until it asks, as a person presses again: the list may be drawn again (an export ending
        // elsewhere) between the press and the release, which then lands on its new button and clicks nothing.
        // (Marked again before each press, for the same reason.)
        const ask = () => settled(async () => {
          if (!(await hidden())) return true;
          await mark('Export everything again from Example Bank', 'test-again');
          await click('#test-again');
          return !(await hidden());
        });
        // Asked first: Cancel forgets nothing.
        assert.equal(await ask(), true);
        assert.match(await world.browser.evaluate(page, "document.getElementById('be-again-text').textContent"), /^The next export of Example Bank reads and sends its whole history again/);
        assert.equal(await world.browser.evaluate(page, "document.activeElement.id"), 'be-again-yes');
        await click('#be-again-no');
        assert.equal(await hidden(), true);
        assert.notEqual((await action(world, { action: 'export-sources' })).find((s) => s.key === key(bankEx)).last.ilconto, null);
        // Confirmed: this source's last exports go, the others' stay.
        assert.equal(await ask(), true);
        await click('#be-again-yes');
        let sources = [];
        await settled(async () => (sources = await action(world, { action: 'export-sources' })).find((s) => s.key === key(bankEx)).last.ilconto === null);
        assert.deepEqual(sources.find((s) => s.key === key(bankEx)).last, { ilconto: null, files: null });
        assert.ok(sources.filter((s) => s.key !== key(bankEx)).every((s) => s.last.ilconto !== null));
        let said = '';
        await settled(async () => /whole history/.test(said = await world.browser.evaluate(page, "document.getElementById('be-status').textContent")));
        assert.equal(said, "Example Bank's next export sends its whole history.");
        // Its row says its whole history goes on its next export, not "Not exported yet" under its completed last run.
        let row = '';
        await settled(async () => /Sends its whole history again on its next export/.test(row = await world.browser.evaluate(page, "document.getElementById('be-src-list').textContent")));
        assert.doesNotMatch(row, /Not exported yet/);
      } finally {
        await world.browser.closeTab(page);
      }
      // The next export sends it all again, and says what Il Conto did with each row: everything the site gives, the
      // source's first day aside (ADR-1052, amended 2026-12-21), so the run has no day to read from. Il Conto's
      // synthetic bank then reads its savings account's current month only (its adapter's own default; the
      // site scripts here read their whole history).
      const out = await exportAll(world, { ilconto: true, files: false, keys: [key(bankEx)] });
      assert.deepEqual([out.results[0].status, out.results[0].reading.since], ['complete', null]);
      const whole = bankEx.expected.outputs.transactions.filter((t) => t.account_id !== 'sav-3003' || t.date >= '2026-11-01');
      assert.deepEqual(ilconto.sent('/api/v1/import/review-batches').at(-1).records, formats.sourced(whole, 'plugin_example_example-bank'));
      const rows = whole.length;
      assert.match(globalThis.IlContoI18n.word('en', out.results[0].sent_line), new RegExp(`^Sent to Il Conto: 0 new, 0 already imported, 0 waiting for review, ${rows} need an account in Il Conto`));
    });

    test("an Il Conto from before the capabilities list: no field it doesn't know is sent, and the export goes through", async () => {
      // The live failure of 2026-11-29: an older server refused `countries` (unknown field), and the whole send with it.
      ilconto.capabilities = null;
      try {
        const bankEx = examples[0];
        const before = ilconto.sent('/api/v1/import/review-batches').length;
        await action(world, { action: 'export-source-again', key: key(bankEx) });
        const state = await exportAll(world, { ilconto: true, files: false, keys: [key(bankEx)] });
        assert.deepEqual(state.results.map((r) => [r.status, r.send_error]), [['complete', null]], JSON.stringify(state.results));
        const sent = ilconto.sent('/api/v1/import/review-batches').slice(before);
        assert.ok(sent.length > 0);
        for (const batch of sent) assert.deepEqual(batch.provenance, { adapter_id: 'example.example-bank', adapter_name: 'Example Bank', adapter_version: '1.0.0', review: 'reviewed' });
      } finally {
        ilconto.capabilities = ['import.provenance.countries', 'network.blocked_writes', 'network.own_files'];
      }
    });

    test("the bank's page loads an image of its own domain's: the review batch's report says `own_files` to an Il Conto that lists it, the institution's own site to one that doesn't, and both import it", async () => {
      // The live failure of 2026-11-29: an Il Conto without the kind refused the whole review batch over it.
      const bankEx = examples[0];
      const origin = new URL(bankEx.setup.page.url).origin;
      const OWN = 'https://files.bank.example/__test/own.png';
      const inject = world.sites.state.inject;
      world.sites.state.pages.set(OWN, { status: 200, type: 'image/png', body: Buffer.from('not a picture') });
      world.sites.state.inject = (url) => (url.origin === origin ? `<img src="${OWN}" alt="">` : inject(url));
      try {
        for (const [capabilities, what] of [
          [['import.provenance.countries', 'network.blocked_writes'], { kind: 'institution', name: 'Example Bank' }],
          [null, { kind: 'institution', name: 'Example Bank' }],
          [['import.provenance.countries', 'network.blocked_writes', 'network.own_files'], { kind: 'own_files', domain: 'bank.example' }],
        ]) {
          ilconto.capabilities = capabilities;
          const before = ilconto.sent('/api/v1/import/review-batches').length;
          await action(world, { action: 'export-source-again', key: key(bankEx) });
          const state = await exportAll(world, { ilconto: true, files: false, keys: [key(bankEx)] });
          assert.deepEqual(state.results.map((r) => [r.status, r.send_error, r.sent && r.sent.network]), [['complete', null, 'kept']], JSON.stringify(state.results));
          const batch = ilconto.sent('/api/v1/import/review-batches').slice(before).find((b) => b.network_report);
          const own = batch.network_report.contacted.find((c) => c.host === 'files.bank.example');
          assert.ok(own, JSON.stringify(batch.network_report.contacted));
          assert.deepEqual(own.what, what, String(capabilities));
        }
      } finally {
        world.sites.state.inject = inject;
        world.sites.state.pages.delete(OWN);
        ilconto.capabilities = ['import.provenance.countries', 'network.blocked_writes', 'network.own_files'];
      }
    });

    test("a run told what Il Conto has (ADR-1329): asked once with the import token, the store's complete receipt left out", async () => {
      const store = examples[2];
      const [first, second] = store.expected.outputs.receipts;
      ilconto.known = { receipts: [{ store: 'store.example', id: first.id, complete: true, imported_at: '2026-11-01T00:00:00Z' }, { store: 'elsewhere.example', id: second.id, complete: true, imported_at: '2026-11-01T00:00:00Z' }] };
      const before = ilconto.requests.length;
      try {
        const report = await runOn(world, { site: store.site, url: store.setup.page.url, setup: store.setup.page, adapter: { kind: 'bundled', id: store.manifest.id }, since: store.setup.since, known: true });
        assert.equal(report.result.outcome, 'complete');
        // The run's own asks (its adapter, its kinds): a view an earlier test left open, such as
        // Add sources, may refresh its stores' starts meanwhile, which asks with `kinds: receipts`.
        const asked = ilconto.requests.slice(before).filter((r) => r.path === '/api/v1/import/known' && r.query.kinds !== 'receipts');
        assert.equal(asked.length, 1);
        assert.deepEqual([asked[0].method, asked[0].query], ['GET', { adapter: 'example.example-store', kinds: 'receipts,item_details', stores: 'store.example' }]);
        assert.match(asked[0].headers.authorization, /^Bearer /);
        // Only the store's own: the other store's receipt isn't known to this run.
        assert.deepEqual(report.outputs.receipts.map((r) => r.id), [second.id]);
      } finally {
        ilconto.known = {};
      }
    });

    test('disconnect: the refresh token revoked at Il Conto, the connection forgotten', async () => {
      await action(world, { action: 'ilconto-disconnect' });
      const revoke = ilconto.requests.filter((r) => r.path === '/oauth/revoke').at(-1);
      assert.match(revoke.form.token, /^ilcr_fake/);
      assert.equal((await action(world, { action: 'ilconto-state' })).connected, false);
      await assert.rejects(action(world, { action: 'export-all', ilconto: true }), /connect the extension to your Il Conto first/);
      // Its id stays: linked again, this browser is the same installation.
      assert.equal((await world.browser.send({ ilcontoTest: 'installation' })).value, ilconto.requests.find((r) => r.path === '/oauth/device_authorization').form.installation_id);
    });

    test('no rule of the guard is left once the exports end', async () => {
      assert.deepEqual((await world.browser.send({ ilcontoTest: 'rules' })).value, []);
    });
  });
}

// Il Conto's own release binary, where one is given.
const BIN = process.env.ILCONTO_BIN;
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
/** An example's package hash (Il Conto's ADR-1357): of its pinned adapter.js and adapter.json, as the extension records it. */
const packageOf = (ex) => sha256(globalThis.IlContoPacks.packageList(sha256(fs.readFileSync(path.join(ex.dir, 'adapter.js'))), sha256(fs.readFileSync(path.join(ex.dir, 'adapter.json')))));
/**
 * The examples' `package_sha256` in Il Conto's example catalogue
 * (crates/datapacks/tests/fixtures/example-catalogue, built by this
 * repository's builder; checked 2026-12-13). A pin move that changes an
 * example changes these: rebuild that catalogue in Il Conto, then copy them.
 */
const EXAMPLE_CATALOGUE = {
  'example.example-bank': 'fae59eaf43455dca4230dfe77a255c69b033bb62854e5071db29635be4873531',
  'example.example-broker': '27f5def53716d9224427379864161b2ce66096b5a0f3327ae3a3b3344b706eed',
  'example.example-store': 'cfaecbb0dffb3dd675f3ef79f54d11836a3e4ff8e502afc46459ad70cb2a3a43',
};
for (const name of BROWSERS) {
  describe(`Export to Il Conto's release binary in ${name}`, { concurrency: false, skip: BIN ? false : 'set ILCONTO_BIN to an Il Conto release binary' }, () => {
    let world;
    let ilconto;
    let examples;
    before(async () => {
      world = await suite(name);
      ilconto = await realIlConto(BIN);
      world.sites.state.loopback.add(ilconto.port);
      examples = serve(world);
      for (const ex of examples) await signedIn(world, ex);
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    test('rows reach the inbox, then review with their provenance; grants and receipts imported', async () => {
      await connect(world, ilconto);
      await addSources(world, examples);
      const state = await exportAll(world, { ilconto: true, files: false });
      assert.deepEqual(state.results.map((r) => [r.name, r.status, r.send_error]), [['Example Bank', 'complete', null], ['Example Broker', 'complete', null], ['Example Store', 'complete', null]], JSON.stringify(state.results.map((r) => [r.reason, r.detail])));
      const [bank, broker, store] = state.results;
      // Nobody mapped the accounts yet: every row waits in the inbox, counted
      // as unmapped (Il Conto's ADR-1051).
      assert.equal(bank.sent.records.unmapped, examples[0].expected.outputs.transactions.length, JSON.stringify(bank.sent));
      assert.equal(broker.sent.records.unmapped, examples[1].expected.outputs.transactions.length + examples[1].expected.outputs.investments.length);
      // Every balance kept, the bank's statement read whole among them: five, as Il Conto's own runners send.
      assert.deepEqual([bank.sent.balances, broker.sent.balances], [5, 3], JSON.stringify([bank.sent, broker.sent]));
      assert.ok(broker.sent.grants, 'the grants import answered');
      assert.equal(store.sent.receipts.added, examples[2].expected.outputs.receipts.length);
      assert.deepEqual(state.results.map((r) => r.sent.network), ['kept', 'kept', 'kept'], 'each run\'s network report kept with it');
      // Kept with each source run (ADR-1031): the history says so, and answers it, the adapter's requests by path.
      const history = await ilconto.api('GET', '/api/v1/source-runs');
      assert.equal(history.status, 200, JSON.stringify(history.body));
      const withReports = history.body.filter((r) => r.network_report !== null);
      assert.deepEqual(withReports.map((r) => r.source.key).sort(), ['example.example-bank', 'example.example-broker', 'example.example-store'], JSON.stringify(history.body.map((r) => [r.source, r.network_report])));
      for (const run of withReports) {
        const kept = await ilconto.api('GET', `/api/v1/source-runs/${run.id}/network`);
        assert.equal(kept.status, 200, JSON.stringify(kept.body));
        const { report } = kept.body;
        assert.ok(report.requests.length > 0, run.source.key);
        assert.ok(report.requests.every((r) => /^\/[^?#]*$/.test(r.path)), 'paths, no query');
      }
      const inbox = await ilconto.api('GET', '/api/v1/import/external-accounts');
      assert.equal(inbox.status, 200);
      const chequing = inbox.body.find((a) => a.external_account_id === 'chq-1001');
      assert.ok(chequing && chequing.held_records > 0, 'Example Bank\'s chequing waits for its mapping');
      // Its country suggested from the one its adapter's manifest names, which the provenance carries (Il Conto's ADR-1056).
      assert.equal(chequing.source_country, 'CA', JSON.stringify(chequing));
      // Mapped, as Il Conto's account-mapping page maps it (a new account in the country suggested,
      // which Il Conto requires since 2026-11-28, and the institution the rows came from): its held
      // rows become a run that says which adapter sent them.
      const newAccount = { name: 'Everyday Chequing', kind: 'asset', currency: 'CAD', country: chequing.source_country, institution: chequing.institution_name };
      const mapped = await ilconto.api('POST', `/api/v1/import/external-accounts/${chequing.id}/map`, { new_account: newAccount });
      assert.equal(mapped.status, 200, JSON.stringify(mapped.body));
      const runId = mapped.body.import.review_run_id || mapped.body.import.run_id;
      const run = await ilconto.api('GET', `/api/v1/imports/${runId}`);
      assert.deepEqual(run.body.run.provenance, { adapter_id: 'example.example-bank', adapter_name: 'Example Bank', adapter_version: '1.0.0', review: 'reviewed' });
      // Exported again: the mapped account's rows wait for review in a run of their own, with the provenance.
      await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: examples[0].manifest.id }, url: examples[0].setup.page.url, from: examples[0].setup.since });
      const again = await exportAll(world, { ilconto: true, files: false, keys: [key(examples[0])] });
      assert.equal(again.results[0].send_error, null);
      const [review] = again.results[0].sent.review_run_ids;
      assert.ok(review, JSON.stringify(again.results[0].sent));
      const waiting = await ilconto.api('GET', `/api/v1/imports/${review}`);
      assert.equal(waiting.body.run.status, 'previewed');
      assert.deepEqual(waiting.body.run.provenance, { adapter_id: 'example.example-bank', adapter_name: 'Example Bank', adapter_version: '1.0.0', review: 'reviewed' });
    });

    test("the adapters that brought the data (Il Conto's ADR-1353): kept once each after another Export all, with the package hash of Il Conto's example catalogue", async () => {
      const [bank, broker] = examples;
      const again = await exportAll(world, { ilconto: true, files: false, keys: [key(bank), key(broker)] });
      assert.deepEqual(again.results.map((r) => [r.status, r.send_error]), [['complete', null], ['complete', null]], JSON.stringify(again.results));
      const mine = await ilconto.api('GET', '/api/v1/import/adapters');
      assert.equal(mine.status, 200, JSON.stringify(mine.body));
      const today = new Date().toISOString().slice(0, 10);
      const rows = mine.body.used.map((u) => [u.adapter_id, u.adapter_version, u.package_sha256, u.last_used]).sort();
      assert.deepEqual(rows, examples.map((ex) => [ex.manifest.id, ex.manifest.version, packageOf(ex), today]).sort(), JSON.stringify(mine.body));
      // The same hashes as the packs Il Conto's tests hold its installed copies to.
      assert.deepEqual(Object.fromEntries(examples.map((ex) => [ex.manifest.id, packageOf(ex)])), EXAMPLE_CATALOGUE);
      assert.deepEqual(mine.body.stopped, []);
    });

    test('"Add sources" opens on them as the person\'s; "Stop suggesting this" and "Suggest again" are kept by Il Conto', async () => {
      // Only an adapter without a source is offered.
      for (const ex of examples) await action(world, { action: 'export-source-remove', key: key(ex) });
      try {
        const choices = async () => {
          const all = await action(world, { action: 'export-choices', suggest: true });
          return (ex) => all.find((c) => c.kind === 'bundled' && c.id === ex.manifest.id);
        };
        const kept = async () => {
          const got = await ilconto.api('GET', '/api/v1/import/adapters');
          assert.equal(got.status, 200, JSON.stringify(got.body));
          return got.body;
        };
        const used = new Map((await kept()).used.map((u) => [u.adapter_id, u.last_used]));
        let of = await choices();
        for (const ex of examples) assert.deepEqual([of(ex).why, of(ex).last_used], ['yours', used.get(ex.manifest.id)], ex.manifest.id);
        const broker = examples[1];
        // Stopped, twice: one entry, and the broker ticked for nothing.
        await action(world, { action: 'export-adapter-stop', id: broker.manifest.id });
        await action(world, { action: 'export-adapter-stop', id: broker.manifest.id });
        assert.deepEqual((await kept()).stopped.map((x) => x.adapter_id), [broker.manifest.id]);
        of = await choices();
        assert.deepEqual([of(broker).why, of(broker).stopped], [null, true]);
        assert.equal(of(examples[0]).why, 'yours');
        // Suggested again: no longer stopped, then again (Il Conto's 404, taken as done).
        await action(world, { action: 'export-adapter-again', id: broker.manifest.id });
        assert.deepEqual((await kept()).stopped, []);
        await action(world, { action: 'export-adapter-again', id: broker.manifest.id });
        of = await choices();
        assert.deepEqual([of(broker).why, of(broker).stopped], ['yours', undefined]);
      } finally {
        await addSources(world, examples);
      }
    });

    test("a run told what Il Conto has (its ADR-1283): the store's receipts it imported are left out", async () => {
      const store = examples[2];
      const query = new URLSearchParams({ adapter: store.manifest.id, kinds: 'receipts,item_details', stores: 'store.example' });
      const known = await ilconto.api('GET', `/api/v1/import/known?${query}`);
      assert.equal(known.status, 200, JSON.stringify(known.body));
      const ids = store.expected.outputs.receipts.map((r) => r.id);
      assert.deepEqual(known.body.receipts.map((r) => r.id).sort(), [...ids].sort(), JSON.stringify(known.body));
      const complete = new Set(known.body.receipts.filter((r) => r.complete).map((r) => r.id));
      assert.ok(complete.size > 0, JSON.stringify(known.body));
      // Whether Il Conto keeps each one's document, from one that says (`import.known.documents`):
      // the runner's answer to the adapter (runner/runs.js) holds it as Il Conto sent it.
      const version = await ilconto.api('GET', '/api/v1/version');
      if ((version.body.capabilities || []).includes('import.known.documents')) {
        assert.ok(known.body.receipts.every((r) => typeof r.document === 'boolean'), JSON.stringify(known.body));
        const mapped = load('runner/runs.js').knownAnswer(known.body, ['receipts']).receipts;
        assert.deepEqual(mapped.map((r) => [r.id, r.document]), known.body.receipts.map((r) => [r.id, r.document]));
      }
      const sites = world.sites.state.site;
      try {
        const report = await runOn(world, { site: store.site, url: store.setup.page.url, setup: store.setup.page, adapter: { kind: 'bundled', id: store.manifest.id }, since: store.setup.since, known: true });
        assert.equal(report.result.outcome, 'complete', JSON.stringify(report.result));
        // Each it has complete left out; none left, the run emits none.
        assert.deepEqual((report.outputs.receipts || []).map((r) => r.id), ids.filter((id) => !complete.has(id)), JSON.stringify(report.outputs));
      } finally {
        world.sites.state.site = sites;
      }
    });
  });
}

// Two installations (two profiles of the browser, each its own storage) linked to one Il Conto.
const INSTANCES = [['the stand-in', fakeIlConto, false], ["Il Conto's release binary", () => realIlConto(BIN), BIN ? false : 'set ILCONTO_BIN to an Il Conto release binary']];
for (const name of BROWSERS) {
  for (const [label, start, skip] of INSTANCES) {
    describe(`Two installations in ${name} linked to ${label}: each its own grant`, { concurrency: false, skip }, () => {
      const fake = start === fakeIlConto;
      let ilconto;
      let worlds;
      let bank;
      before(async () => {
        ilconto = await start();
        worlds = [];
        for (let i = 0; i < 2; i += 1) {
          const world = await suite(name);
          worlds.push(world);
          world.sites.state.loopback.add(ilconto.port);
          [bank] = serve(world);
          await signedIn(world, bank);
          await addSources(world, [bank]);
        }
      });
      after(async () => {
        for (const world of worlds) await world.close();
        await ilconto.close();
      });

      /** Each world's export of the bank to Il Conto, its token refreshed first when `aged`. */
      async function exportsBoth(aged) {
        for (const world of worlds) {
          if (aged) await world.browser.send({ ilcontoTest: 'ilconto-age' });
          const out = await exportAll(world, { ilconto: true, files: false, keys: [key(bank)] });
          assert.deepEqual([out.results[0].status, out.results[0].send_error], ['complete', null], JSON.stringify(out.results[0]));
          assert.equal((await action(world, { action: 'ilconto-state' })).connected, true);
        }
      }
      const ids = async () => Promise.all(worlds.map(async (w) => (await w.browser.send({ ilcontoTest: 'installation' })).value));
      /** Il Conto's grants to the extension, as its Settings › Extension lists them (the release binary's). */
      const listed = async () => (await ilconto.api('GET', '/api/v1/oauth/extension')).body.grants;

      test('both link, each named for its browser and system, each its own grant', async () => {
        for (const world of worlds) await connect(world, ilconto);
        const [a, b] = await ids();
        assert.match(a, UUID);
        assert.match(b, UUID);
        assert.notEqual(a, b, 'each profile, its own installation');
        if (fake) {
          const sent = ilconto.requests.filter((r) => r.path === '/oauth/device_authorization').map((r) => r.form);
          assert.deepEqual(sent.map((f) => f.installation_id), [a, b]);
          for (const f of sent) assert.match(f.installation_name, NAMED(name));
          assert.deepEqual(ilconto.grants().map((g) => [g.installation_id, g.live]), [[a, true], [b, true]]);
        } else {
          const grants = await listed();
          assert.equal(grants.length, 2, JSON.stringify(grants));
          for (const g of grants) assert.match(g.name, NAMED(name));
        }
      });

      test('both export after the other linked, and refresh their own tokens', async () => {
        await exportsBoth(false);
        await exportsBoth(true);
        if (fake) {
          // The second link signed the first out of nothing: each call came on its own grant.
          ilconto.expire();
          for (const [i, world] of worlds.entries()) {
            await exportAll(world, { ilconto: true, files: false, keys: [key(bank)] });
            assert.equal(ilconto.grantOf('/api/v1/import/review-batches'), ilconto.grants()[i].id);
          }
        }
      });

      test('the same installation linked again replaces only its own grant', async () => {
        const [a, b] = await ids();
        await connect(worlds[0], ilconto);
        assert.equal((await ids())[0], a, 'the same id');
        if (fake) {
          assert.deepEqual(ilconto.grants().map((g) => [g.installation_id, g.live]), [[a, false], [b, true], [a, true]]);
        } else {
          assert.equal((await listed()).length, 2);
        }
        await exportsBoth(true);
      });

      test('one disconnected, the other stays linked and keeps exporting', async () => {
        await action(worlds[0], { action: 'ilconto-disconnect' });
        assert.equal((await action(worlds[0], { action: 'ilconto-state' })).connected, false);
        if (fake) assert.deepEqual(ilconto.grants().map((g) => g.live), [false, true, false]);
        else assert.equal((await listed()).length, 1);
        await worlds[1].browser.send({ ilcontoTest: 'ilconto-age' });
        const out = await exportAll(worlds[1], { ilconto: true, files: false, keys: [key(bank)] });
        assert.deepEqual([out.results[0].status, out.results[0].send_error], ['complete', null]);
        assert.equal((await action(worlds[1], { action: 'ilconto-state' })).connected, true);
      });
    });
  }
}

// Connecting as a person does: no permission for the instance up front.
for (const name of BROWSERS) {
  describe(`Connect from Settings in ${name}: the browser asked for the instance`, { concurrency: false }, () => {
    let world;
    let ilconto;
    before(async () => {
      world = await suite(name, { loopback: false, prefs: { 'extensions.webextOptionalPermissionPrompts': false } });
      ilconto = await fakeIlConto();
      world.sites.state.loopback.add(ilconto.port);
    });
    after(async () => {
      await world.close();
      await ilconto.close();
    });

    /** Settings › Your Il Conto, its permission requests recorded (and whether the browser answered them). */
    async function exportPage() {
      const page = await world.browser.page('runner/settings.html#ilconto');
      await until(() => world.browser.evaluate(page, "document.getElementById('be-ic-state').textContent.length > 0"));
      await world.browser.evaluate(page, `(() => {
        const api = globalThis.browser || globalThis.chrome;
        const real = api.permissions.request.bind(api.permissions);
        window.__asked = [];
        api.permissions.request = (d) => {
          const asked = { origins: d.origins, answer: null };
          window.__asked.push(asked);
          return real(d).then((v) => { asked.answer = String(v); return v; }, (e) => { asked.answer = 'error: ' + e.message; throw e; });
        };
        return true;
      })()`);
      return page;
    }

    const text = (page, id) => world.browser.evaluate(page, `document.getElementById(${JSON.stringify(id)}).textContent`);

    test('without the permission, the background reaches nothing of the instance', async () => {
      await assert.rejects(action(world, { action: 'ilconto-connect', url: ilconto.url }), new RegExp(`the extension may not reach ${ilconto.url.replaceAll('.', '\\.')}`));
      assert.deepEqual(ilconto.requests, []);
    });

    test('Connect: the browser asked for the instance from the click, then the device grant', async () => {
      const page = await exportPage();
      try {
        await world.browser.evaluate(page, `(() => { document.getElementById('be-ic-url').value = ${JSON.stringify(`${ilconto.url}/`)}; return true; })()`);
        await world.browser.click(page, '#be-ic-go');
        const asked = await until(() => world.browser.evaluate(page, 'window.__asked.length > 0 && window.__asked'));
        // The manifest's optional pattern for the instance's host, without its port.
        assert.deepEqual(asked.map((a) => a.origins), [['http://127.0.0.1/*']]);
        if (name === 'chromium') {
          // Chromium's prompt waits for the person (an invalid request is refused at once).
          await sleep(1500);
          assert.deepEqual(await world.browser.evaluate(page, 'window.__asked.map((a) => a.answer)'), [null]);
          assert.equal(await text(page, 'be-status'), '');
          await assert.rejects(action(world, { action: 'ilconto-connect', url: ilconto.url }), /may not reach/);
          return;
        }
        assert.deepEqual(await until(() => world.browser.evaluate(page, 'window.__asked[0].answer')), 'true');
        const code = await until(() => text(page, 'be-ic-code'));
        assert.match(code, /^BCDF-GH\d+$/, await text(page, 'be-status'));
        // The instance's approval page, opened for the person.
        const approval = `${ilconto.url}/oauth/device?user_code=${code}`;
        const tabs = await until(async () => {
          const all = (await world.browser.send({ ilcontoTest: 'tabs' })).value;
          return all.some((t) => t.url === approval) && all;
        });
        assert.ok(tabs, 'the approval page opened');
        await ilconto.approve(code);
        const state = await until(async () => /^Connected to /.test(await text(page, 'be-ic-state')) && text(page, 'be-ic-state'));
        assert.match(state, new RegExp(`^Connected to ${ilconto.url.replaceAll('.', '\\.')}\\.`));
        assert.equal((await action(world, { action: 'ilconto-state' })).connected, true);
      } finally {
        await action(world, { action: 'ilconto-disconnect' });
        await world.browser.closeTab(page);
      }
    });

    test('Connect at [::1]: its own pattern, granted, and the device grant there', { skip: name === 'chromium' ? "Chromium's prompt waits for a person" : false }, async () => {
      const at = `http://[::1]:${ilconto.port}`;
      const page = await exportPage();
      try {
        await world.browser.evaluate(page, `(() => { document.getElementById('be-ic-url').value = ${JSON.stringify(at)}; return true; })()`);
        await world.browser.click(page, '#be-ic-go');
        await until(() => world.browser.evaluate(page, 'window.__asked.length > 0 && window.__asked[0].answer !== null'));
        assert.deepEqual(await world.browser.evaluate(page, 'window.__asked'), [{ origins: ['http://[::1]/*'], answer: 'true' }]);
        const code = await until(() => text(page, 'be-ic-code'));
        assert.match(code, /^BCDF-GH\d+$/, await text(page, 'be-status'));
        await ilconto.approve(code);
        await until(async () => /^Connected to /.test(await text(page, 'be-ic-state')));
        assert.equal((await action(world, { action: 'ilconto-state' })).url, at);
      } finally {
        await action(world, { action: 'ilconto-disconnect' });
        await world.browser.closeTab(page);
      }
    });
  });
}
