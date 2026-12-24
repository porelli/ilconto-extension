// The routes the extension asks Il Conto about, against Il Conto's release
// binary (ILCONTO_BIN, tests/browser/ilconto.mjs) through the extension's own
// client (runner/ilconto.js), linked as the extension links (the device
// grant). The browser suite (tests/browser/export.e2e.mjs) holds the
// adapters used and stopped and what Il Conto already has to real runs; this
// holds the rest to the binary. Synthetic data only: Il Conto's Example Bank.
//
// - The institutions the person has accounts with (Il Conto's ADR-1352, the
//   extension's ADR-1350): none before an import; Example Bank's once its
//   rows wait in the inbox, asked as the extension asks (`bank.example=Example
//   Bank`, the adapter's countries), with no last day while an account isn't
//   mapped, then the day Il Conto has once each is; asked by its name in
//   another country, nothing.
// - Adapter builds (Il Conto's ADR-1135): a token without `adapters:build` is
//   refused `missing_scope`, a build with no engine set up `ai_unavailable`;
//   with a local engine (a synthetic OpenAI-compatible server in this
//   process, never a real model) a build starts, a step is answered with the
//   model's look, another while one is open is `busy`, and it ends.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

import { load, ROOT } from './helpers/runner.mjs';
import { pages as formats } from './helpers/source-pages.mjs';
import { realIlConto } from './browser/ilconto.mjs';

const server = load('runner/ilconto.js');

const BIN = process.env.ILCONTO_BIN;
const SKIP = BIN ? false : 'set ILCONTO_BIN to Il Conto\'s release binary';
const BANK = path.join(ROOT, 'tests/fixtures/ilconto/adapters/examples/example-bank');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(BANK, file), 'utf8'));

/** The extension's client over in-memory storage, linked to `ilconto` with `scope`'s build part when `build`. */
async function linked(ilconto, { build = false } = {}) {
  const area = (store) => ({
    get: async (k) => ({ [k]: store[k] }),
    set: async (values) => Object.assign(store, values),
    remove: async (k) => { delete store[k]; },
  });
  const client = server.createServer({
    fetch: (url, init) => fetch(url, init),
    local: area({}),
    session: area({}),
    permitted: async () => true,
    busy: () => false,
    now: () => Date.now(),
    randomUUID: () => crypto.randomUUID(),
    platform: async () => ({ os: process.platform }),
  });
  const started = await client.connect(ilconto.url, { build });
  await ilconto.approve(started.user_code);
  assert.deepEqual(await client.poll(), { status: 'connected' });
  return client;
}

/** A build's outcome: the client's error code. */
const outcome = (promise) => promise.then((answered) => assert.fail(`answered ${JSON.stringify(answered)}`), (e) => e.code);

describe('the institutions the person has accounts with, from Il Conto\'s release binary', { skip: SKIP, concurrency: false }, () => {
  let ilconto;
  let client;
  const manifest = readJson('adapter.json');
  const expected = readJson('expected.json');
  before(async () => {
    ilconto = await realIlConto(BIN);
    client = await linked(ilconto);
  });
  after(async () => {
    if (ilconto) await ilconto.close();
  });

  const asked = (countries = manifest.countries) => client.institutions([...manifest.institutions, { name: 'Example Broker', domain: 'broker.example' }], countries);

  test('none before an import', async () => {
    assert.deepEqual(await asked(), []);
  });

  test('Example Bank\'s once its rows wait in the inbox: no last day while an account isn\'t mapped', async () => {
    const provenance = { adapter_id: manifest.id, adapter_name: manifest.name, adapter_version: manifest.version, review: 'reviewed', countries: manifest.countries };
    // Its transactions only: an account only a balance names holds no record, so Il Conto knows no
    // country for it (its adapter's comes with held records), and a country unknown matches any.
    for (const batch of formats.reviewBatches({ outputs: { transactions: expected.outputs.transactions } }, provenance, 'plugin_example_example-bank')) {
      await client.reviewBatch(batch);
    }
    // Each account the rows name, by its id, with no day while it isn't mapped (ADR-1005 decision 15).
    const ids = [...new Set(expected.outputs.transactions.map((t) => t.account_id))].sort();
    assert.deepEqual(await asked(), [{ domain: 'bank.example', last_day: null, accounts: ids.map((account_id) => ({ account_id, last_day: null })) }]);
    // By its name, only in its adapter's countries (another country's Example Bank isn't this one).
    assert.deepEqual(await asked(['FR']), []);
  });

  test('each account mapped: the day Il Conto has, the day before the next export would start', async () => {
    const inbox = await ilconto.api('GET', '/api/v1/import/external-accounts');
    assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
    const theirs = inbox.body.filter((a) => a.institution_name === 'Example Bank');
    assert.ok(theirs.length > 0, JSON.stringify(inbox.body));
    for (const account of theirs) {
      const named = expected.outputs.accounts.find((a) => a.account_id === account.external_account_id);
      // As Il Conto's account-mapping page maps it: a new account in the country suggested.
      assert.equal(account.source_country, 'CA', JSON.stringify(account));
      const newAccount = { name: named ? named.name : account.external_account_id, kind: 'asset', currency: account.currencies[0], country: account.source_country, institution: account.institution_name };
      const mapped = await ilconto.api('POST', `/api/v1/import/external-accounts/${account.id}/map`, { new_account: newAccount });
      assert.equal(mapped.status, 200, JSON.stringify(mapped.body));
    }
    const [found, ...rest] = await asked();
    assert.deepEqual(rest, []);
    assert.equal(found.domain, 'bank.example');
    assert.match(String(found.last_day), /^\d{4}-\d{2}-\d{2}$/, JSON.stringify(found));
    // Within the rows sent: never after the newest, never before the oldest.
    const days = expected.outputs.transactions.map((t) => t.date).sort();
    assert.ok(found.last_day <= days.at(-1) && found.last_day >= days[0], `${found.last_day} outside ${days[0]}..${days.at(-1)}`);
    // Each account its own newest day; the institution's day is the earliest of them.
    for (const account of found.accounts) {
      const own = expected.outputs.transactions.filter((t) => t.account_id === account.account_id).map((t) => t.date).sort();
      assert.equal(account.last_day, own.at(-1), JSON.stringify(account));
    }
    assert.equal(found.last_day, found.accounts.map((a) => a.last_day).sort()[0], JSON.stringify(found));
  });
});

/** A synthetic OpenAI-compatible server on a free local port: each chat answered with the next of `answers`, as text. */
async function syntheticEngine(answers) {
  const asked = [];
  const engine = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
        res.writeHead(404).end();
        return;
      }
      const request = JSON.parse(body);
      asked.push(request);
      const content = JSON.stringify(answers.shift() || { kind: 'give_up', why: 'no more synthetic answers' });
      const usage = { prompt_tokens: 50, completion_tokens: 10 };
      if (request.stream === true) {
        const chunks = [
          { model: 'builder', choices: [{ index: 0, delta: { role: 'assistant', content } }] },
          { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
          { choices: [], usage },
        ];
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')}data: [DONE]\n\n`);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'builder', choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage }));
    });
  });
  engine.listen(0, '127.0.0.1');
  await once(engine, 'listening');
  return {
    url: `http://127.0.0.1:${engine.address().port}/v1`,
    asked,
    close: () => new Promise((resolve) => {
      engine.closeAllConnections();
      engine.close(resolve);
    }),
  };
}

describe('adapter builds at Il Conto\'s release binary', { skip: SKIP, concurrency: false }, () => {
  let ilconto;
  let engine;
  const answers = [];
  /** A build as the extension starts one (runner/build.js), of a synthetic bank. */
  const START = { kind: 'build', domain: 'bank.example', hosts: ['bank.example', 'api.bank.example'], description: 'my synthetic chequing account\'s transactions', target: 'recipe' };
  /** A step as the extension sends one: the page's outline and a request's pattern, values masked. */
  const STEP = { outline: 'body\n  main\n    table.txn\n      tr\n        td "9999-99-99"\n        td "Aaaaa Aaaa"\n', answers: [], requests: ['GET api.bank.example /accounts ?page'], notes: [], cloud_confirmed: false };
  before(async () => {
    ilconto = await realIlConto(BIN);
    engine = await syntheticEngine(answers);
  });
  after(async () => {
    if (ilconto) await ilconto.close();
    if (engine) await engine.close();
  });

  test('a token without adapters:build is refused missing_scope', async () => {
    const client = await linked(ilconto);
    assert.equal(await outcome(client.buildStart(START)), 'missing_scope');
  });

  test('with no engine set up: ai_unavailable, said with where it is fixed', async () => {
    const client = await linked(ilconto, { build: true });
    assert.deepEqual(await client.scopes(), ['import:write', 'adapters:build']);
    const error = await client.buildStart(START).then(() => null, (e) => e);
    assert.equal(error && error.code, 'ai_unavailable', String(error));
  });

  test('with a local engine: started, a step answered with the model\'s look, busy while open, ended', async () => {
    const made = await ilconto.api('POST', '/api/v1/admin/ai/engines', {
      label: 'Synthetic builder',
      provider: 'open_ai_compatible',
      base_url: engine.url,
      locality: 'local',
      models: [{ id: 'builder', capabilities: ['text'] }],
    });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const used = await ilconto.api('POST', `/api/v1/admin/ai/engines/${encodeURIComponent(made.body.id)}/use`, { capabilities: ['text'], features: [] });
    assert.equal(used.status, 200, JSON.stringify(used.body));

    const client = await linked(ilconto, { build: true });
    const build = await client.buildStart(START);
    assert.match(build.id, /^[0-9a-f-]{36}$/);
    // A local engine: nothing leaves the household's network, so nothing to confirm.
    assert.equal(build.needs_confirmation, false, JSON.stringify(build));
    assert.equal(build.engine.local, true, JSON.stringify(build));
    assert.equal(await outcome(client.buildStart(START)), 'busy');
    // Every field of the answer's schema, the unused ones null, as a model answering it gives them.
    answers.push({ kind: 'look', url: 'https://api.bank.example/accounts?page=2', why: 'the next page of the synthetic activity', target: null, code_reason: null, code_reason_detail: null, summary: null, reasons: null, files: null });
    const step = await client.buildStep(build.id, STEP);
    assert.deepEqual(step.answer, { kind: 'look', url: 'https://api.bank.example/accounts?page=2', why: 'the next page of the synthetic activity' }, JSON.stringify(step));
    assert.equal(step.step, 1);
    // The model saw the masked step, never more.
    assert.equal(engine.asked.length, 1);
    assert.match(JSON.stringify(engine.asked[0].messages), /table\.txn/);
    assert.equal(await client.buildEnd(build.id), null);
    assert.equal(await outcome(client.buildStep(build.id, STEP)), 'no_build');
  });
});

// What Il Conto does with each balance a review batch sends (its ADR-1051 as built 2026-12-22, one
// result per balance), for Morgan Stanley at Work's holdings snapshot: the operator's report of
// 2026-12-22, where 1.0.2 sent the holdings priced at 0 and worth 0.00 (their "999.99 USD" read as 0)
// and the committed run's summary had no balance. Il Conto keeps a 0-priced snapshot (its positions
// parse: no `bad_position`) when the account is mapped to a USD one; mapped to an account in another
// currency, it refuses it `currency_mismatch`, which a committed run counted nowhere before Il Conto's
// `balances_refused` (its migration 1414). Synthetic data only: the adapter's own pages' outputs.
describe('a holdings snapshot\'s outcome at Il Conto\'s release binary', { skip: SKIP, concurrency: false }, () => {
  const MS = path.join(ROOT, 'adapters/morgan-stanley');
  const msJson = (file) => JSON.parse(fs.readFileSync(path.join(MS, file), 'utf8'));
  const ms = msJson('expected.json').outputs;
  const manifest = msJson('adapter.json');
  const provenance = (version, review = 'reviewed') => ({ adapter_id: manifest.id, adapter_name: manifest.name, adapter_version: version, review, countries: manifest.countries });
  const SOURCE = 'plugin_ilconto_morgan-stanley';
  let ilconto;
  let client;
  before(async () => {
    ilconto = await realIlConto(BIN);
    client = await linked(ilconto);
  });
  after(async () => {
    if (ilconto) await ilconto.close();
  });

  /** The run's outputs as account `id`'s, its snapshot dated `date` with its position's `price` and `value`. */
  const outputs = (id, date, price, value) => {
    const of = (r) => ({ ...r, account_id: id, ...(r.canonical_id ? { canonical_id: `${r.canonical_id}_${id}` } : {}) });
    return {
      investments: ms.investments.map(of),
      transactions: ms.transactions.map(of),
      balances: ms.balances.map((b) => ({ ...of(b), date, positions: b.positions.map((p) => ({ ...p, price, value })) })),
    };
  };
  /** A run's batches as the extension sends them: each balance's outcome ("status code"), and the run. */
  const send = async (version, out, review) => {
    const [batch, ...more] = formats.reviewBatches({ outputs: out }, provenance(version, review), SOURCE);
    assert.deepEqual(more, []);
    const answer = await client.reviewBatch(batch);
    return { outcomes: answer.balances.results.map(({ status, code }) => (code ? `${status} ${code}` : status)), kept: answer.balances.kept, run: answer.run_id || answer.review_run_id };
  };
  /** Account `id` mapped to a new investment account in `currency`. */
  const map = async (id, currency) => {
    const inbox = await ilconto.api('GET', '/api/v1/import/external-accounts');
    const account = inbox.body.find((a) => a.external_account_id === id);
    assert.ok(account, JSON.stringify(inbox.body));
    const mapped = await ilconto.api('POST', `/api/v1/import/external-accounts/${account.id}/map`, {
      new_account: { name: `Synthetic stock plan ${currency}`, kind: 'investment', currency, country: 'US', institution: account.institution_name },
    });
    assert.equal(mapped.status, 200, JSON.stringify(mapped.body));
  };
  const summary = async (run) => (await ilconto.api('GET', `/api/v1/imports/${run}`)).body.run.summary;

  test('mapped to a USD account: the 0-priced snapshot of 1.0.2 is kept, as the priced one of 1.0.4; unreviewed, it waits with its run', async () => {
    assert.deepEqual((await send('1.0.2', outputs('70004417', '2026-12-20', '0.0000', '0.00'))).outcomes, ['kept'], 'unmapped: kept at once');
    await map('70004417', 'USD');
    const zero = await send('1.0.2', outputs('70004417', '2026-12-21', '0.0000', '0.00'));
    assert.deepEqual([zero.outcomes, zero.kept], [['kept'], 1]);
    assert.deepEqual([(await summary(zero.run)).balances, (await summary(zero.run)).balances_refused], [1, 0]);
    const priced = await send('1.0.4', outputs('70004417', '2026-12-22', '210.4000', '11887.60'));
    assert.deepEqual([priced.outcomes, priced.kept], [['kept'], 1]);
    const waits = await send('1.0.4', outputs('70004417', '2026-12-23', '210.4000', '11887.60'), 'unreviewed');
    assert.deepEqual([waits.outcomes, waits.kept], [['review'], 0]);
  });

  test('mapped to a CAD account: refused currency_mismatch, the run committed with no balance but one refused', async () => {
    assert.deepEqual((await send('1.0.2', outputs('70009999', '2026-12-20', '0.0000', '0.00'))).outcomes, ['kept']);
    await map('70009999', 'CAD');
    const zero = await send('1.0.2', outputs('70009999', '2026-12-21', '0.0000', '0.00'));
    assert.deepEqual([zero.outcomes, zero.kept], [['invalid currency_mismatch'], 0]);
    const { balances, balances_refused: refused } = await summary(zero.run);
    assert.deepEqual([balances, refused], [0, 1]);
  });
});
