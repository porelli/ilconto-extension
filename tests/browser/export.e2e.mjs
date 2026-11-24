// SPDX-License-Identifier: AGPL-3.0-or-later
// "Export all", "Export to Il Conto" and "Save files" in both browsers (ADR-1005,
// plan stream X-5), on Il Conto's three synthetic examples served at once
// (Example Bank, Example Broker, Example Store):
// - against a stand-in of Il Conto on this computer (tests/browser/ilconto.mjs),
//   which records exactly what the extension sent: the device grant, review
//   batches with each adapter's provenance, the grants import, the receipts
//   file, no cookie; the files "Save files" keeps; a site that signed the
//   person out is said, its sign-in page opened, and exported again; the
//   export page shows it all;
// - against Il Conto's own release binary when ILCONTO_BIN names one (it
//   needs an Il Conto with the import API's provenance, grants and receipts):
//   rows reach the account-mapping inbox and then review with their
//   provenance, the grants and the receipts are imported.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { BROWSERS, example, suite } from './harness.mjs';
import { fakeIlConto, realIlConto } from './ilconto.mjs';
import { Sites } from './sites.mjs';
import { load } from '../helpers/runner.mjs';

const formats = load('runner/formats.js');

const STRICT = "default-src 'self' https://*.example; script-src 'self'; object-src 'none'";
const NAMES = ['example-bank', 'example-broker', 'example-store'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** One of the background's actions, as the export page sends it. */
async function action(world, message) {
  const answer = await world.browser.send({ ilcontoTest: 'action', message });
  if (!answer.ok) throw new Error(answer.error);
  return answer.value;
}

/** The three examples' sites at once, the store's page sending the header its adapter captures. */
function serve(world) {
  const examples = NAMES.map(example);
  world.sites.state.site = new Sites(examples.map((e) => e.site));
  world.sites.state.csp = STRICT;
  const store = examples[2];
  const origin = new URL(store.setup.page.url).origin;
  const sent = store.setup.page.sent_headers;
  world.sites.state.pages.set(`${origin}/__test/app.js`, {
    status: 200,
    type: 'text/javascript',
    body: Buffer.from(sent.map((h) => `fetch(${JSON.stringify(`https://${h.host}/graphql`)}, { method: 'POST', headers: { ${JSON.stringify(h.name)}: ${JSON.stringify(h.value)}, 'content-type': 'application/json' }, body: JSON.stringify({ query: 'query Ping { ping }' }) }).catch(() => {});`).join('\n')),
  });
  world.sites.state.inject = (url) => (url.origin === origin ? '<script src="/__test/app.js"></script>' : '');
  return examples;
}

/** The person signed in to `ex`'s site: its storage as Il Conto's harness sets it (or emptied). */
async function signedIn(world, ex, yes = true) {
  const tab = await world.browser.open(ex.setup.page.url);
  const { local, session } = yes ? ex.site.storage(ex.setup.page) : { local: {}, session: {} };
  await world.browser.evaluate(tab, `(() => {
    localStorage.clear();
    sessionStorage.clear();
    for (const [k, v] of Object.entries(${JSON.stringify(local)})) localStorage.setItem(k, v);
    for (const [k, v] of Object.entries(${JSON.stringify(session)})) sessionStorage.setItem(k, v);
    return true;
  })()`);
  await world.browser.closeTab(tab);
}

/** Connects the extension to `instance`: the code, approved there, then the background's polls. */
async function connect(world, instance) {
  const started = await action(world, { action: 'ilconto-connect', url: instance.url });
  assert.match(started.user_code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal(new URL(started.verification_uri_complete).origin, instance.url);
  assert.equal((await action(world, { action: 'ilconto-poll' })).status, 'pending');
  await instance.approve(started.user_code);
  for (let i = 0; i < 30; i += 1) {
    await sleep(started.interval * 1000 + 100);
    if ((await action(world, { action: 'ilconto-poll' })).status === 'connected') return;
  }
  throw new Error('never connected');
}

/** Adds the examples as sources, each on its harness page, its first export from the harness's day. */
async function addSources(world, examples) {
  for (const ex of examples) {
    await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: ex.manifest.id }, url: ex.setup.page.url, from: ex.setup.since });
  }
}

/** Runs "Export all" (or those `keys` name) and waits for its end. */
async function exportAll(world, options) {
  await action(world, { action: 'export-all', ...options });
  for (let i = 0; i < 600; i += 1) {
    const state = await action(world, { action: 'export-state' });
    if (!state.running) return state;
    await sleep(500);
  }
  throw new Error('the export never ended');
}

const key = (ex) => `bundled:${ex.manifest.id}`;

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
      assert.deepEqual(device.form, { client_id: 'ilconto-extension', scope: 'import:write' });
    });

    test('Export all: every example read, and sent to Il Conto with its provenance', async () => {
      await addSources(world, examples);
      const state = await exportAll(world, { ilconto: true, files: true });
      assert.deepEqual(state.results.map((r) => [r.name, r.status, r.send_error]), [['Example Bank', 'complete', null], ['Example Broker', 'complete', null], ['Example Store', 'complete', null]], JSON.stringify(state.results.map((r) => r.message)));
      const [bank, broker, store] = examples.map((e) => e.expected.outputs);
      // Rows and balances: one review batch per source, each with its adapter's provenance.
      const batches = ilconto.sent('/api/v1/import/review-batches');
      assert.equal(batches.length, 2);
      assert.deepEqual(batches[0].provenance, { adapter_id: 'example.example-bank', adapter_name: 'Example Bank', adapter_version: '1.0.0', review: 'reviewed' });
      // Under the source Il Conto's own runners give an adapter's rows.
      assert.deepEqual(batches[0].records, formats.sourced(bank.transactions, 'plugin_example_example-bank'));
      assert.deepEqual(batches[0].balances, formats.sourced(bank.balances, 'plugin_example_example-bank'));
      assert.deepEqual(batches[1].provenance, { adapter_id: 'example.example-broker', adapter_name: 'Example Broker', adapter_version: '1.0.0', review: 'reviewed' });
      assert.deepEqual(batches[1].records, formats.sourced([...broker.transactions, ...broker.investments], 'plugin_example_example-broker'));
      assert.deepEqual(batches[1].balances, formats.sourced(broker.balances, 'plugin_example_example-broker'));
      // Grants and receipts.
      assert.deepEqual(ilconto.sent('/api/v1/import/grants'), [{ rows: broker.grants }]);
      const [file] = ilconto.sent('/api/v1/import/receipts');
      assert.deepEqual([file.format, file.version, file.source], ['ilconto.receipts', 1, 'store.example']);
      assert.deepEqual(file.receipts.map((r) => r.id).sort(), store.receipts.map((r) => r.id).sort());
      assert.match(state.results[2].sent_line, /receipts: 2 added/);
      // Never a cookie, always the token.
      for (const r of ilconto.requests) assert.equal(r.headers.cookie, undefined, r.path);
      for (const r of ilconto.requests.filter((q) => q.path.startsWith('/api/'))) assert.match(r.headers.authorization, /^Bearer ilca_fake/);
      // Each source now remembers its export.
      assert.ok((await action(world, { action: 'export-sources' })).every((s) => s.last_export !== null));
    });

    test('Save files: the CSVs, the receipts file and the statements, as the run read them', async () => {
      const at = new Date().toISOString();
      for (const ex of examples) {
        const files = await action(world, { action: 'export-files', key: key(ex) });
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

    test('a site that signed the person out: said, its page opened for them, then exported again', async () => {
      const bankEx = examples[0];
      await signedIn(world, bankEx, false);
      // The first export again from the harness's day, as a new source.
      await action(world, { action: 'export-source-add', adapter: { kind: 'bundled', id: bankEx.manifest.id }, url: bankEx.setup.page.url, from: bankEx.setup.since });
      const before = ilconto.sent('/api/v1/import/review-batches').length;
      const out = await exportAll(world, { ilconto: true, files: false, keys: [key(bankEx)] });
      assert.deepEqual(out.results.map((r) => [r.status, r.message]), [['signed_out', 'Signed out of the site (the page holds no session): sign in there, then export it again.']]);
      assert.equal(ilconto.sent('/api/v1/import/review-batches').length, before, 'nothing sent');
      const tabsBefore = (await world.browser.send({ ilcontoTest: 'tabs' })).value.length;
      await action(world, { action: 'export-sign-in', key: key(bankEx) });
      let tabs = [];
      for (let i = 0; i < 50 && !tabs.some((t) => t.url === bankEx.setup.page.url); i += 1) {
        await sleep(100);
        tabs = (await world.browser.send({ ilcontoTest: 'tabs' })).value;
      }
      assert.equal(tabs.length, tabsBefore + 1);
      assert.ok(tabs.some((t) => t.url === bankEx.setup.page.url), 'the bank\'s page, in a tab of the person\'s');
      // The person signs in there; the extension is told to export it again.
      await signedIn(world, bankEx);
      const again = await exportAll(world, { ilconto: true, files: false, keys: [key(bankEx)] });
      assert.equal(again.results[0].status, 'complete');
      assert.deepEqual(ilconto.sent('/api/v1/import/review-batches').at(-1).records, formats.sourced(bankEx.expected.outputs.transactions, 'plugin_example_example-bank'));
    });

    test('the export page shows the connection, the sources and the last export', async () => {
      const page = await world.browser.page('runner/export.html');
      try {
        let text = '';
        for (let i = 0; i < 50 && !text.includes('Example Bank: complete'); i += 1) {
          await sleep(100);
          text = await world.browser.evaluate(page, "document.getElementById('be-results').textContent");
        }
        assert.match(text, /Example Bank: complete/);
        assert.match(await world.browser.evaluate(page, "document.getElementById('be-ic-state').textContent"), new RegExp(`^Connected to ${ilconto.url.replaceAll('.', '\\.')}`));
        const sources = await world.browser.evaluate(page, "document.getElementById('be-src-list').textContent");
        for (const n of ['Example Bank', 'Example Broker', 'Example Store']) assert.match(sources, new RegExp(n));
      } finally {
        await world.browser.closeTab(page);
      }
    });

    test('disconnect: the refresh token revoked at Il Conto, the connection forgotten', async () => {
      await action(world, { action: 'ilconto-disconnect' });
      const revoke = ilconto.requests.filter((r) => r.path === '/oauth/revoke').at(-1);
      assert.match(revoke.form.token, /^ilcr_fake/);
      assert.equal((await action(world, { action: 'ilconto-state' })).connected, false);
      await assert.rejects(action(world, { action: 'export-all', ilconto: true }), /connect the extension to your Il Conto first/);
    });

    test('no rule of the guard is left once the exports end', async () => {
      assert.deepEqual((await world.browser.send({ ilcontoTest: 'rules' })).value, []);
    });
  });
}

// Il Conto's own release binary, where one is given.
const BIN = process.env.ILCONTO_BIN;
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
      assert.deepEqual(state.results.map((r) => [r.name, r.status, r.send_error]), [['Example Bank', 'complete', null], ['Example Broker', 'complete', null], ['Example Store', 'complete', null]], JSON.stringify(state.results.map((r) => r.message)));
      const [bank, broker, store] = state.results;
      // Nobody mapped the accounts yet: every row waits in the inbox.
      assert.equal(bank.sent.records.held, examples[0].expected.outputs.transactions.length, JSON.stringify(bank.sent));
      assert.equal(broker.sent.records.held, examples[1].expected.outputs.transactions.length + examples[1].expected.outputs.investments.length);
      assert.ok(broker.sent.grants, 'the grants import answered');
      assert.equal(store.sent.receipts.added, examples[2].expected.outputs.receipts.length);
      const inbox = await ilconto.api('GET', '/api/v1/import/external-accounts');
      assert.equal(inbox.status, 200);
      const chequing = inbox.body.find((a) => a.external_account_id === 'chq-1001');
      assert.ok(chequing && chequing.held_records > 0, 'Example Bank\'s chequing waits for its mapping');
      // Mapped: its held rows become a run that says which adapter sent them.
      const mapped = await ilconto.api('POST', `/api/v1/import/external-accounts/${chequing.id}/map`, { new_account: { name: 'Everyday Chequing', kind: 'asset', currency: 'CAD' } });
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
  });
}
