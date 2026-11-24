// Il Conto extension: the bundled adapters (adapters/<id>, ADR-1003), each run
// on its synthetic pages by Il Conto's pinned runtime, as Il Conto's harness
// runs one: what it outputs, what it sends, and that nothing it read leaves.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { adapter, bundled, changed, run, runtime } from './helpers/adapter-harness.mjs';

const json = (value, status = 200) => ({ status, type: 'application/json', body: Buffer.from(JSON.stringify(value)) });
const op = (body) => (body ? JSON.parse(body).operationName : undefined);

/**
 * What a run gave that it must not have (as Il Conto's harness checks,
 * adapters/harness/src/canaries.ts): any credential the adapter read (the
 * canaries' tokens and every header value the page sent, with and without
 * its scheme) anywhere in what the run gave, and any holder name, account id
 * or payee in its logs, its progress or the reasons it gave (an account's id
 * goes only in the account it names).
 */
function leaks(a, report, sentHeaders = a.setup.page.sent_headers || []) {
  const secrets = [...new Set([...a.canaries.tokens, ...sentHeaders.flatMap((h) => [h.value, h.value.replace(/^\S+ /, '')])])];
  const names = [...new Set([...a.canaries.holder, ...a.canaries.account_ids, ...a.canaries.payees])];
  const reasons = [report.result.reason, ...report.result.accounts.map((f) => f.reason)];
  const all = JSON.stringify([report.outputs, report.logs, report.progress, report.result]);
  const told = JSON.stringify([report.logs, report.progress, reasons]);
  return [...secrets.filter((s) => all.includes(s)), ...names.filter((n) => told.includes(n))];
}

/** Every file under `dir`, relative to it. */
const filesOf = (dir) => fs.readdirSync(dir, { withFileTypes: true, recursive: true })
  .filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name))).sort();

test('the bundled adapters are the ported ones', () => {
  assert.deepEqual(bundled(), ['wealthsimple']);
});

for (const name of bundled()) {
  describe(`the ${name} adapter`, () => {
    const a = adapter(name);

    test('its manifest is valid, its id its folder\'s, its licence the extension\'s', () => {
      const manifest = runtime.readManifest(a.manifest);
      assert.equal(manifest.id, `ilconto.${name}`);
      assert.equal(manifest.license, 'AGPL-3.0-or-later');
      assert.match(fs.readFileSync(a.file, 'utf8'), /^\/\/ SPDX-License-Identifier: AGPL-3\.0-or-later\n/);
    });

    test('gives what its fixtures expect', async () => {
      const report = await run(name);
      assert.deepEqual({ result: report.result, outputs: report.outputs }, a.expected);
    });

    test('sends only what its manifest declares, and nothing it read leaves', async () => {
      const report = await run(name);
      const { hosts, writes = [] } = a.manifest;
      assert.ok(report.requests.length > 0);
      for (const r of report.requests) {
        const url = new URL(r.url);
        assert.ok(hosts.includes(url.hostname), `${url.hostname} is declared`);
        if (r.method !== 'GET') assert.ok(writes.some((w) => w.url === `${url.origin}${url.pathname}`), `${r.method} ${r.url} is declared`);
      }
      assert.deepEqual(leaks(a, report), []);
    });

    test('the leak check sees every captured value and every name', () => {
      const report = { outputs: {}, logs: [], progress: [], result: { outcome: 'complete', accounts: [] } };
      for (const h of a.setup.page.sent_headers || []) {
        const value = h.value.replace(/^\S+ /, '');
        assert.deepEqual(leaks(a, { ...report, outputs: { echoed: [value] } }), [value], `${h.name} is checked`);
      }
      for (const name of [...a.canaries.holder, ...a.canaries.account_ids, ...a.canaries.payees]) {
        assert.deepEqual(leaks(a, { ...report, logs: [name] }), [name]);
        assert.deepEqual(leaks(a, { ...report, result: { ...report.result, accounts: [{ account_id: 'x', reason: name }] } }), [name]);
      }
    });

    test('its fixtures are synthetic: every page served, every token marked', () => {
      const files = filesOf(a.fixtures);
      const pages = path.relative(a.fixtures, path.join(a.fixtures, a.setup.pages));
      const site = JSON.parse(fs.readFileSync(path.join(a.fixtures, pages, 'site.json'), 'utf8'));
      const served = new Set([site.not_found, ...site.routes.map((r) => r.file), 'site.json'].map((f) => path.join(pages, f)));
      for (const f of files) {
        assert.ok(['harness.json', 'expected.json', 'canaries.json'].includes(f) || served.has(f), `${f} is a page the site serves`);
      }
      for (const token of a.canaries.tokens) assert.match(token, /SYNTHETIC/);
      for (const h of a.setup.page.sent_headers || []) assert.match(h.value, /SYNTHETIC/);
    });
  });
}

describe('wealthsimple', () => {
  const NAME = 'wealthsimple';
  const MSB = 'ca-cash-msb-SYNTH01';

  test('signed out when the page sent no token, and sends nothing', async () => {
    const report = await run(NAME, { sentHeaders: [] });
    assert.deepEqual(report.result.outcome, 'signed_out');
    assert.match(report.result.reason, /sign in/);
    assert.deepEqual(report.requests, []);
  });

  test('site changed when the page sent no identity', async () => {
    const a = adapter(NAME);
    const report = await run(NAME, { sentHeaders: a.setup.page.sent_headers.filter((h) => h.name === 'authorization') });
    assert.equal(report.result.outcome, 'site_changed');
    assert.deepEqual(report.requests, []);
  });

  test('sends the token and identity the page sent, and only GraphQL queries', async () => {
    const report = await run(NAME);
    for (const r of report.requests) {
      assert.equal(r.headers.authorization, 'Bearer ws.SYNTHETIC-token-5d2c9e0b7a4f4e11');
      assert.equal(r.headers['x-ws-identity-id'], 'identity-SYNTHETIC0001');
      assert.equal(r.headers['x-ws-operation-name'], op(r.body));
      assert.match(JSON.parse(r.body).query, /^query /);
    }
    assert.deepEqual(report.requests.map((r) => op(r.body)), [
      'FetchAllAccounts', 'FetchAllAccounts', 'FetchActivityFeedItems', 'FetchActivityFeedItems',
      'SpendTransactions', 'SpendTransactions', 'FetchCashBalance', 'FetchCashBalance',
    ]);
    const feed = JSON.parse(report.requests[2].body).variables.condition;
    assert.deepEqual(feed, {
      accountIds: [MSB, 'ca-cash-owz-SYNTH02', 'tfsa-SYNTH03'],
      endDate: '2026-11-25T23:59:59.999Z',
      startDate: '2026-10-01T00:00:00.000Z',
    });
  });

  test('without a date to start from, the whole feed and every cashback', async () => {
    const report = await run(NAME, {
      since: null,
      respond: (method, url, body) => {
        const sent = JSON.parse(body);
        if (sent.operationName !== 'FetchActivityFeedItems') return null;
        assert.equal(sent.variables.condition.startDate, undefined);
        return json({ data: { activityFeedItems: { edges: [], pageInfo: { hasNextPage: false } } } });
      },
    });
    assert.equal(report.result.outcome, 'complete');
    assert.deepEqual(report.outputs.transactions.map((t) => t.canonical_id), ['cashback_spend-SYNTH-1', 'cashback_spend-SYNTH-4']);
  });

  test('no open account: the accounts, nothing more', async () => {
    const site = changed(NAME, 'accounts-1.json', (d) => {
      d.data.identity.accounts.edges = [];
      d.data.identity.accounts.pageInfo = { hasNextPage: false, endCursor: null };
      return d;
    });
    const report = await run(NAME, { site });
    assert.equal(report.result.outcome, 'complete');
    assert.deepEqual(report.outputs, { accounts: [] });
  });

  test('an account kind it doesn\'t know is other, named by its id', async () => {
    const site = changed(NAME, 'accounts-2.json', (d) => {
      d.data.identity.accounts.edges[0].node = { id: 'crypto-SYNTH05', unifiedAccountType: null, nickname: null, currency: 'CAD', status: 'open' };
      return d;
    });
    const report = await run(NAME, { site });
    assert.deepEqual(report.outputs.accounts[2], {
      account_id: 'crypto-SYNTH05', institution_name: 'Wealthsimple', source: 'ilconto.wealthsimple', name: 'crypto-SYNTH05', currency: 'CAD', kind: 'other',
    });
  });

  test('transfers name the other account by its kind', async () => {
    const others = ['fhsa-SYNTH06', 'rrsp-SYNTH07', 'non-registered-SYNTH08', 'crypto-SYNTH09'];
    const site = changed(NAME, 'feed-2.json', (d) => {
      d.data.activityFeedItems.edges = others.map((other, i) => ({ node: {
        accountId: MSB, canonicalId: `t-${i}`, occurredAt: '2026-10-15T10:00:00.000000+00:00', amount: '1', type: 'INTERNAL_TRANSFER',
        subType: 'SOURCE', opposingAccountId: other, unifiedStatus: 'COMPLETED', currency: 'CAD',
      } }));
      return d;
    });
    const report = await run(NAME, { site });
    const named = report.outputs.transactions.filter((t) => t.canonical_id.startsWith('t-')).map((t) => t.description);
    assert.deepEqual(named, ['Transfer to FHSA', 'Transfer to RRSP', 'Transfer to Non-Registered', 'Transfer to crypto-SYNTH09']);
  });

  test('a card that can\'t be read fails its account only: partial', async () => {
    const report = await run(NAME, {
      respond: (method, url, body) => (op(body) === 'SpendTransactions' ? json({ errors: [{ message: 'FORBIDDEN' }] }) : null),
    });
    assert.equal(report.result.outcome, 'partial');
    assert.deepEqual(report.result.accounts, [{ account_id: MSB, reason: 'its card transactions couldn\'t be read (SpendTransactions: FORBIDDEN)' }]);
    assert.equal(report.outputs.transactions.length, 14);
    assert.equal(report.outputs.balances.length, 2);
  });

  test('a balance it can\'t read fails its account, saying why: partial', async () => {
    const report = await run(NAME, {
      respond: (method, url, body) => {
        const sent = JSON.parse(body);
        if (sent.operationName !== 'FetchCashBalance') return null;
        return sent.variables.id === MSB ? json({}, 500) : json({ data: { account: null } });
      },
    });
    assert.equal(report.result.outcome, 'partial');
    assert.deepEqual(report.result.accounts, [
      { account_id: MSB, reason: 'its balance couldn\'t be read (FetchCashBalance answered HTTP 500)' },
      { account_id: 'ca-cash-owz-SYNTH02', reason: 'Wealthsimple gave no balance for it' },
    ]);
    assert.equal(report.outputs.balances, undefined);
    assert.equal(report.outputs.transactions.length, adapter(NAME).expected.outputs.transactions.length);
    assert.deepEqual(leaks(adapter(NAME), report), []);
  });

  test('a balance without an amount fails its account too', async () => {
    const report = await run(NAME, {
      respond: (method, url, body) => {
        const sent = JSON.parse(body);
        if (sent.operationName !== 'FetchCashBalance' || sent.variables.id !== MSB) return null;
        return json({ data: { account: { id: MSB, financials: { currentCombined: { netLiquidationValue: { amount: null } } } } } });
      },
    });
    assert.equal(report.result.outcome, 'partial');
    assert.deepEqual(report.result.accounts, [{ account_id: MSB, reason: 'Wealthsimple gave no balance for it' }]);
    assert.deepEqual(report.outputs.balances.map((b) => b.account_id), ['ca-cash-owz-SYNTH02']);
  });

  test('an account without a nickname is named by its kind', async () => {
    const report = await run(NAME);
    assert.deepEqual(report.outputs.accounts.map((x) => x.name), ['Everyday', 'Savings', 'TFSA']);
  });

  for (const [what, at] of [['the accounts', 'FetchAllAccounts'], ['the card', 'SpendTransactions'], ['a balance', 'FetchCashBalance']]) {
    test(`signed out when Wealthsimple refuses ${what}`, async () => {
      const report = await run(NAME, { respond: (method, url, body) => (op(body) === at ? json({}, 401) : null) });
      assert.equal(report.result.outcome, 'signed_out');
      assert.match(report.result.reason, /ended the session/);
    });
  }

  test('fails on an error it can\'t carry on from', async () => {
    const report = await run(NAME, { respond: (method, url, body) => (op(body) === 'FetchActivityFeedItems' ? json({}, 502) : null) });
    assert.equal(report.result.outcome, 'failed');
    assert.equal(report.result.reason, 'the adapter stopped: FetchActivityFeedItems answered HTTP 502');
  });

  test('fails on an answer without data', async () => {
    const report = await run(NAME, { respond: (method, url, body) => (op(body) === 'FetchAllAccounts' ? json({}) : null) });
    assert.equal(report.result.reason, 'the adapter stopped: FetchAllAccounts answered no data');
  });

  test('stops a list that never ends', async () => {
    let n = 0;
    const report = await run(NAME, {
      respond: (method, url, body) => {
        if (op(body) !== 'FetchActivityFeedItems') return null;
        n += 1;
        return json({ data: { activityFeedItems: { edges: [], pageInfo: { hasNextPage: true, endCursor: `c${n}` } } } });
      },
    });
    assert.equal(report.result.reason, 'the adapter stopped: FetchActivityFeedItems has more than 100 pages');
    assert.equal(n, 100);
  });
});
