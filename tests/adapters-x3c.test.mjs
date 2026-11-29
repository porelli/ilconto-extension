// Il Conto extension: the bundled adapters (adapters/<id>, ADR-1003), each run
// on its synthetic pages by Il Conto's pinned runtime, as Il Conto's harness
// runs one: what it outputs, what it sends, and that nothing it read leaves.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { createRequire } from 'node:module';

import { adapter, bundled, changed, run, runtime } from './helpers/harness-x3c.mjs';
import { pages as formats } from './helpers/source-pages.mjs';

const guard = createRequire(import.meta.url)('../runner/guard.js');

/**
 * Whether the guard's rules let `method` to `url` through for `manifest`, as
 * the browsers match its declarativeNetRequest conditions: a read to a
 * declared host, or a POST to one of its writes' (each write's regex, or its
 * URL filter, `|https://host/path|` or `|https://host/path?`).
 */
function guardAllows(manifest, method, url) {
  if (guard.READS.includes(method.toLowerCase())) return manifest.hosts.some((h) => new RegExp(guard.readFilter(guard.hostName(h))).test(url));
  if (method !== 'POST') return false;
  const matches = (c) => (c.regexFilter !== undefined
    ? new RegExp(c.regexFilter).test(url)
    : (c.urlFilter.endsWith('|') ? url === c.urlFilter.slice(1, -1) : url.startsWith(c.urlFilter.slice(1))));
  return (manifest.writes || []).some((w) => guard.writeConditions(w.url).some(matches));
}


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
  assert.deepEqual(bundled(), ['fidelity', 'morgan-stanley', 'wealthsimple']);
});

/** A manifest's host patterns, without their purposes (a host may be `{host, purpose}`, ADR-1009). */
const hostNames = (manifest) => manifest.hosts.map((h) => (typeof h === 'string' ? h : h.host));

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
      const hosts = hostNames(a.manifest);
      const rules = runtime.writeRules(a.manifest);
      assert.ok(report.requests.length > 0);
      for (const r of report.requests) {
        const url = new URL(r.url);
        assert.ok(hosts.includes(url.hostname), `${url.hostname} is declared`);
        if (r.method !== 'GET') assert.ok(runtime.findWrite(rules, url) !== undefined, `${r.method} ${r.url} is declared`);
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
      const files = filesOf(a.dir);
      const pages = a.setup.pages;
      const site = JSON.parse(fs.readFileSync(path.join(a.dir, pages, 'site.json'), 'utf8'));
      const served = new Set([site.not_found, ...site.routes.map((r) => r.file), 'site.json', 'canaries.json'].map((f) => path.join(pages, f)));
      for (const f of files) {
        assert.ok(['adapter.js', 'adapter.json', 'harness.json', 'expected.json'].includes(f) || served.has(f), `${f} is a page the site serves`);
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
      'SpendTransactions', 'SpendTransactions', 'FetchMonthlyStatementWithTransactions', 'FetchCashBalance', 'FetchCashBalance',
      'FetchAccountCurrentFinancialPositions',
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
    // The TFSA's statements from the month it opened (one with lines), then the card's cashback.
    assert.deepEqual(report.outputs.transactions.map((t) => t.canonical_id), [
      'wsst_tfsa-SYNTH03_2026-10-02_CONT_500.00_500.00_0', 'wsst_tfsa-SYNTH03_2026-10-31_BUY_-5.00_445.75_0', 'cashback_spend-SYNTH-1', 'cashback_spend-SYNTH-4',
    ]);
    const periods = report.requests.filter((r) => op(r.body) === 'FetchMonthlyStatementWithTransactions').map((r) => JSON.parse(r.body).variables.period);
    assert.deepEqual([periods.length, periods[0], periods.at(-1)], [34, '2024-01-01', '2026-10-01']);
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
      account_id: 'crypto-SYNTH05', institution_name: 'Wealthsimple', source: 'wealthsimple', name: 'crypto-SYNTH05', currency: 'CAD', kind: 'other',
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
    assert.equal(report.outputs.balances.length, 3);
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
    // Only the TFSA's, from its holdings.
    assert.deepEqual(report.outputs.balances.map((b) => b.account_id), ['tfsa-SYNTH03']);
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
    assert.deepEqual(report.outputs.balances.map((b) => b.account_id), ['ca-cash-owz-SYNTH02', 'tfsa-SYNTH03']);
  });

  test("an investment account's monthly statement: its trades, dividends and fees as investments, the rest as cash; the feed only after it", async () => {
    const report = await run(NAME);
    const tfsa = (list) => (list || []).filter((x) => x.account_id === 'tfsa-SYNTH03');
    assert.deepEqual(tfsa(report.outputs.investments).map((l) => [l.date, l.investment.kind, l.amount, l.investment.quantity ?? null, l.investment.price ?? null, l.investment.security?.symbol ?? null, l.source]), [
      ['2026-10-05', 'buy', '-70.00', '3.5', '20.000000', 'SYLVU', 'wealthsimple_statement'],
      ['2026-10-15', 'dividend', '1.25', null, null, 'SYLVU', 'wealthsimple_statement'],
      ['2026-10-20', 'sell', '21.00', '1', '21.000000', 'SYLVU', 'wealthsimple_statement'],
      ['2026-10-30', 'fee', '-1.50', null, null, null, 'wealthsimple_statement'],
      ['2026-10-30', 'fee', '-1.50', null, null, null, 'wealthsimple_statement'],
    ]);
    // Two identical lines of a day stay two; the executed-at note leaves the description.
    const fees = tfsa(report.outputs.investments).filter((l) => l.investment.kind === 'fee').map((l) => l.canonical_id);
    assert.deepEqual(fees, ['wsst_tfsa-SYNTH03_2026-10-30_FEE_-1.50_450.75_0', 'wsst_tfsa-SYNTH03_2026-10-30_FEE_-1.50_450.75_1']);
    assert.equal(tfsa(report.outputs.investments)[0].description, 'SYLVU - Synthetic Sylvan Fund: Bought 3.5000 shares');
    // A contribution, and a buy that says no share count, stay cash.
    assert.deepEqual(tfsa(report.outputs.transactions).map((t) => [t.activity_type, t.amount]), [['CONT', '500.00'], ['BUY', '-5.00']]);
    // The feed's own TFSA lines fall in the stated month: left to the statement.
    assert.equal(tfsa(report.outputs.transactions).some((t) => !t.canonical_id.startsWith('wsst_')), false);
    // Today's holdings: its cash (a currency position) as the balance, its fund with its price; a position without a symbol left out.
    assert.deepEqual(tfsa(report.outputs.balances), [{
      institution_name: 'Wealthsimple', account_id: 'tfsa-SYNTH03', source: 'wealthsimple', date: '2026-11-24', amount: '445.75', currency: 'CAD',
      positions: [{ security: { symbol: 'SYLVU', name: 'Synthetic Sylvan Fund' }, quantity: '2.5', price: '21.000000', value: '52.50' }],
    }]);
  });

  test("after the last stated month, the feed's own trades, dividends and fees are investments; its other lines cash", async () => {
    const TFSA = 'tfsa-SYNTH03';
    const node = (i, type, extra = {}) => ({ node: { accountId: TFSA, canonicalId: `nov-${i}`, occurredAt: '2026-11-10T10:00:00.000000+00:00', amount: '10', type, unifiedStatus: 'COMPLETED', currency: 'CAD', ...extra } });
    const site = changed(NAME, 'feed-2.json', (d) => {
      d.data.activityFeedItems.edges = [
        node(1, 'DIY_BUY', { assetSymbol: 'SYLVU', assetQuantity: '0.5', amountSign: 'negative' }),
        node(2, 'DIY_SELL', { assetSymbol: 'SYLVU', assetQuantity: '0', amountSign: 'positive' }),
        node(3, 'DIVIDEND', { assetSymbol: 'SYLVU', amountSign: 'positive' }),
        node(4, 'FEE', { amountSign: 'negative' }),
        node(5, 'DEPOSIT'),
      ];
      return d;
    });
    const report = await run(NAME, { site });
    const nov = (list) => (list || []).filter((x) => x.canonical_id.startsWith('nov-')).map((x) => [x.canonical_id, x.investment?.kind ?? null, x.investment?.price ?? null, x.source]);
    assert.deepEqual(nov(report.outputs.investments), [['nov-1', 'buy', '20.000000', 'feed'], ['nov-3', 'dividend', null, 'feed'], ['nov-4', 'fee', null, 'feed']]);
    // A sale of no units, and a deposit, stay cash lines.
    assert.deepEqual(nov(report.outputs.transactions), [['nov-2', null, null, 'feed'], ['nov-5', null, null, 'feed']]);
  });

  test("a statement or the holdings it can't read fail the account, saying why: partial; refused, signed out", async () => {
    const statement = await run(NAME, { respond: (method, url, body) => (op(body) === 'FetchMonthlyStatementWithTransactions' ? json({ errors: [{ message: 'NOT_READY' }] }) : null) });
    assert.equal(statement.result.outcome, 'partial');
    assert.deepEqual(statement.result.accounts, [{ account_id: 'tfsa-SYNTH03', reason: 'its statement of 2026-10 couldn\'t be read (FetchMonthlyStatementWithTransactions: NOT_READY)' }]);
    const holdings = await run(NAME, { respond: (method, url, body) => (op(body) === 'FetchAccountCurrentFinancialPositions' ? json({}, 500) : null) });
    assert.deepEqual(holdings.result.accounts, [{ account_id: 'tfsa-SYNTH03', reason: 'its holdings couldn\'t be read (FetchAccountCurrentFinancialPositions answered HTTP 500)' }]);
    assert.deepEqual(holdings.outputs.balances.map((b) => b.account_id), [MSB, 'ca-cash-owz-SYNTH02']);
    for (const at of ['FetchMonthlyStatementWithTransactions', 'FetchAccountCurrentFinancialPositions']) {
      const report = await run(NAME, { respond: (method, url, body) => (op(body) === at ? json({}, 401) : null) });
      assert.equal(report.result.outcome, 'signed_out', at);
    }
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

describe('morgan-stanley', () => {
  const NAME = 'morgan-stanley';
  const a = adapter(NAME);
  const on = (method, path, answer) => (m, url, body) => (m === method && url.pathname === path ? answer(body) : null);

  test("each API gets its own token, captured under its path (ADR-1009), with the app's other headers", async () => {
    const report = await run(NAME);
    const of = (prefix) => report.requests.filter((r) => new URL(r.url).pathname.startsWith(prefix));
    for (const r of of('/graphql')) assert.deepEqual([r.headers.authorization, r.headers.employeeid], ['Bearer ms.SYNTHETIC-graphql-token-3fa1', 'emp-SYNTHETIC-0042']);
    for (const r of of('/sw-ptpapi/')) assert.deepEqual([r.headers.authorization, r.headers.employeeid], ['Bearer ms.SYNTHETIC-sw-token-77c0', 'emp-SYNTHETIC-0042']);
    for (const r of of('/rest/participant/')) assert.deepEqual([r.headers.authorization, r.headers.rsafootprint], ['Bearer ms.SYNTHETIC-rest-token-91de', 'rsa-SYNTHETIC-footprint-5b']);
    assert.equal(of('/graphql').length, 2);
    assert.deepEqual(of('/graphql').map((r) => JSON.parse(r.body).variables), [{ pageIndex: 0 }, { pageIndex: 1 }]);
    assert.match(JSON.parse(of('/graphql')[0].body).query, /^query /);
  });

  test("an API's other headers are sent only when the app sent them", async () => {
    const report = await run(NAME, { sentHeaders: adapter(NAME).setup.page.sent_headers.filter((h) => h.name === 'authorization') });
    assert.equal(report.result.outcome, 'complete');
    for (const r of report.requests) assert.deepEqual([r.headers.employeeid, r.headers.rsafootprint], [undefined, undefined]);
  });

  test('without a token of one API it signs out, sending nothing', async () => {
    const report = await run(NAME, { sentHeaders: a.setup.page.sent_headers.filter((h) => !h.path.startsWith('/rest/')) });
    assert.equal(report.result.outcome, 'signed_out');
    assert.deepEqual(report.requests, []);
    // One sent under no declared path is kept nowhere.
    const none = await run(NAME, { sentHeaders: a.setup.page.sent_headers.map((h) => ({ ...h, path: '/other' })) });
    assert.equal(none.result.outcome, 'signed_out');
  });

  test('the rows as the equity design maps them: the vest at its value (what its units cost, no cash), the sale to cover, the tax; the trim by the last import', async () => {
    const report = await run(NAME);
    const kinds = report.outputs.investments.map((r) => [r.date, r.activity_type, r.amount, r.investment.kind, r.investment.quantity, r.investment.price, r.investment.fee, r.investment.tranche]);
    assert.deepEqual(kinds, [
      ['2026-09-15', 'transfer_in', '8060.00', 'transfer_in', '40.0000', '201.5000', undefined, 'G-SYN-1001_2026-09-15'],
      ['2026-09-15', 'sell', '3626.88', 'sell', '18.0000', '201.5000', '0.12', undefined],
      ['2026-10-15', 'transfer_in', '2562.50', 'transfer_in', '12.5000', '205.0000', undefined, 'G-SYN-1002_2026-10-15'],
    ]);
    assert.deepEqual(report.outputs.transactions.map((r) => [r.canonical_id, r.activity_type, r.amount, r.description]), [['ms_70004417_REL-SYN-0915_tax', 'cash_withdrawal', '-3626.88', 'tax withheld at vest']]);
    assert.deepEqual(report.outputs.grants.map((g) => [g.tranche_id, g.grant_date, g.grant_fmv, g.memo]), [
      ['G-SYN-1001_2026-03-15', '2024-03-15', '150.1', null],
      ['G-SYN-1001_2026-09-15', '2024-03-15', '150.1', null],
      ['G-SYN-1002_2026-10-15', '2025-10-15', null, 'expires 2035-10-15'],
    ]);
    const all = await run(NAME, { since: null });
    assert.equal(all.outputs.investments.length, 5, 'the March release and its sale too');
  });

  test("a part that doesn't add up fails the account, saying so; one that answers an error too", async () => {
    const report = await run(NAME, {
      respond: (m, url, body) => on('POST', '/graphql', (b) => (JSON.parse(b).variables.pageIndex === 1 ? json({ data: { transactions: { completed: [{ txApiType: 'DIVIDEND', referenceNumber: 'D1' }] } } }) : null))(m, url, body)
        || on('GET', '/sw-ptpapi/v1/bsots/bsot-SYN-2', () => json({ grants: [], summary: { summarySold: {}, fillAmounts: [] } }))(m, url, body),
    });
    assert.deepEqual(report.result.accounts, [{ account_id: '70004417', reason: "1 transactions of a kind it doesn't know, left out; its release of 2026-09-15 has no fair market value; the units it holds don't match its releases and sales: some history may be missing" }]);
    assert.equal(report.result.outcome, 'partial');
    const failed = await run(NAME, { respond: on('GET', '/rest/participant/v2/grants', () => json({}, 500)) });
    assert.deepEqual(failed.result.accounts, [{ account_id: '70004417', reason: '/rest/participant/v2/grants answered 500' }]);
    assert.equal(failed.outputs.investments, undefined, 'nothing of an account that failed');
  });

  test('signed out, changed, a second account, an option grant and a summary without its price', async () => {
    for (const [respond, outcome] of [
      [on('GET', '/sw-ptpapi/v1/linkedAccount/portfolio', () => json({}, 401)), 'signed_out'],
      [on('GET', '/sw-ptpapi/v1/linkedAccount/portfolio', () => ({ status: 200, type: 'text/html', body: Buffer.from('<html>sign in</html>') })), 'signed_out'],
      [on('GET', '/sw-ptpapi/v1/linkedAccount/portfolio', () => json({})), 'site_changed'],
      [on('POST', '/graphql', () => json({ data: {} })), 'site_changed'],
      [on('GET', '/rest/participant/v2/portfolio/summary', () => json({}, 403)), 'signed_out'],
    ]) {
      assert.equal((await run(NAME, { respond })).result.outcome, outcome);
    }
    const report = await run(NAME, {
      respond: (m, url, body) => on('GET', '/sw-ptpapi/v1/linkedAccount/portfolio', () => json({ accounts: [{ accountPK: 1 }, { accountPK: 2, companyName: 'Other' }] }))(m, url, body)
        || on('GET', '/rest/participant/v2/grants', () => json({ data: [{ grantNumber: 'G-SYN-1002', awardName: 'Stock Option' }] }))(m, url, body)
        || on('GET', '/rest/participant/v2/portfolio/summary', () => json({ data: { valuedAtPrice: '1', portfolioData: [{ availableQuantity: '56.5' }] } }))(m, url, body)
        || on('GET', '/sw-ptpapi/v1/bsots/bsot-SYN-3', () => json({ fmv: '1' }))(m, url, body)
        || on('POST', '/graphql', () => json({ data: { transactions: { completed: [{ txApiType: 'RELEASE', referenceNumber: 'R', transactionDate: '2026-10-15', quantity: 56.5, bsotPK: 'bsot-SYN-3' }] } } }))(m, url, body),
    });
    assert.deepEqual(report.outputs.accounts.map((x) => [x.account_id, x.name]), [['1', 'Morgan Stanley at Work …'], ['2', 'Morgan Stanley at Work Other …']]);
    assert.deepEqual(report.result.accounts, [{ account_id: '2', reason: "Morgan Stanley's activity doesn't say which of your accounts it is in: it is read for your first account only" }]);
    const [grant] = report.outputs.grants;
    assert.deepEqual([grant.grant_id, grant.plan_type, grant.grant_date, grant.symbol, grant.security_name], ['', 'rsu', '', 'AMZN', 'AMZN']);
    assert.deepEqual(report.outputs.balances[0].positions[0].price, '1.0000');
  });
});

describe('fidelity', () => {
  const NAME = 'fidelity';
  const O = 'https://netbenefitsww.fidelity.com';
  const CLIENTS = '/mybenefitsww/spsplanservices/stockplans/relationships/clients/81000425';
  const ACTIVITY = '/mybenefitsww/spshistoryservices/activities/transactions';
  const on = (method, path, answer) => (m, url, body) => (m === method && url.pathname === path ? answer(body, url) : null);
  const any = (...fns) => (m, url, body) => fns.reduce((got, fn) => got || fn(m, url, body), null);
  /** The activity: `rows` in 2026, none in 2025. */
  const activity = (rows) => on('GET', ACTIVITY, (b, url) => json({ transactionList: url.searchParams.get('fromDate') === '2026-01-01' ? rows : [] }));
  const tx = (date, type, symbol, quantity, net, detail) => ({ transactionDate: date, transactionType: type, symbol, quantity: String(quantity), netAmount: String(net), ...(detail ? { transactionDetail: detail } : {}) });

  test("every request it sends is one the guard lets through and the runtime takes: no write of its own is ever blocked (the live write_blocked of 2026-11-29)", async () => {
    const { manifest } = adapter(NAME);
    const report = await run(NAME);
    assert.ok(report.requests.length > 10);
    const checks = { hosts: manifest.hosts, writes: runtime.writeRules(manifest) };
    for (const r of report.requests) {
      assert.ok(guardAllows(manifest, r.method, r.url), `the guard lets ${r.method} ${r.url} through`);
      assert.doesNotThrow(() => runtime.checkRequest(checks, r.method, r.url, r.headers, r.body === null ? undefined : r.body), `${r.method} ${r.url}`);
    }
    // The guard's rule and the runtime agree on its two writes whatever the client id, with a query or not;
    // and both refuse what neither declares (a trailing slash, another segment, the bare host).
    for (const client of ['81000425', '000000001234', 'A1b2-C3_d4.e5~']) {
      for (const tail of ['grant-summary', 'plans', 'plans?view=all']) {
        const url = `${O}/mybenefitsww/spsplanservices/stockplans/relationships/clients/${client}/${tail}`;
        assert.ok(guardAllows(manifest, 'POST', url), url);
        assert.notEqual(runtime.findWrite(checks.writes, new URL(url)), undefined, url);
      }
    }
    for (const url of [`${O}${CLIENTS}/plans/`, `${O}${CLIENTS}/x/plans`, `${O}/`, `${O}${CLIENTS.replace('81000425', '..')}/plans`]) {
      assert.equal(guardAllows(manifest, 'POST', url), false, url);
      assert.equal(runtime.findWrite(checks.writes, new URL(url)), undefined, url);
    }
  });

  test("its plan and grants are POSTs to the person's client id, by the {client} placeholder (ADR-1009)", async () => {
    const report = await run(NAME);
    const posts = report.requests.filter((r) => r.method === 'POST').map((r) => new URL(r.url).pathname);
    assert.deepEqual(posts, [`${CLIENTS}/grant-summary`, `${CLIENTS}/plans`]);
    const rules = runtime.writeRules(adapter(NAME).manifest);
    assert.equal(runtime.findWrite(rules, new URL(`${O}/mybenefitsww/spsplanservices/stockplans/relationships/clients/81000425/x/plans`)), undefined);
    const rsu = report.requests.filter((r) => r.url.includes('/transactions/view'));
    assert.equal(rsu.length, 5);
    for (const r of rsu) assert.equal(r.headers.txntoken, 'fid.SYNTHETIC-txn-token-6e2a');
    assert.deepEqual(report.outputs.accounts.map((x) => [x.account_id, x.name]), [['5432-bcd3d57d', 'Fidelity Stock Plan …5432']]);
  });

  test('the client id comes from the page, or the run asks for the summary page', async () => {
    const none = await run(NAME, { html: '<html><a href="/x">no plan</a></html>' });
    assert.deepEqual([none.result.outcome, none.result.reason], ['failed', 'open the NetBenefits stock plan summary page, so your plan can be found, then run again']);
    assert.deepEqual(none.requests, []);
    const employer = await run(NAME, { html: '<a href="/y?employer=81000425">' });
    assert.equal(employer.result.outcome, 'complete');
  });

  test('signed out, from the session or its pages; a failure of the plan summary fails the run', async () => {
    for (const [respond, outcome] of [
      [on('POST', `${CLIENTS}/grant-summary`, () => json({}, 401)), 'signed_out'],
      [on('POST', `${CLIENTS}/grant-summary`, () => ({ status: 200, type: 'text/html', body: Buffer.from('<!doctype html><p>Log in</p>') })), 'signed_out'],
      [on('POST', `${CLIENTS}/grant-summary`, () => json({ accounts: [] })), 'signed_out'],
      [on('GET', '/mybenefitsww/spsaccounts/api/position', () => json({}, 403)), 'signed_out'],
      [on('POST', `${CLIENTS}/grant-summary`, () => json({}, 500)), 'failed'],
    ]) {
      assert.equal((await run(NAME, { respond })).result.outcome, outcome);
    }
    const failed = await run(NAME, { respond: on('GET', '/mybenefitsww/spsaccounts/api/account-balance', () => json({}, 500)) });
    assert.deepEqual(failed.result.accounts, [{ account_id: '5432-bcd3d57d', reason: '/mybenefitsww/spsaccounts/api/account-balance answered 500' }]);
  });

  test("the activity's other kinds, and what doesn't add up", async () => {
    const rows = [
      tx('2026-09-02', 'YOU BOUGHT RSU', { symbol: 'SYNW' }, 3, 0),
      tx('2026-09-02', 'YOU BOUGHT RSU', { value: 'SYNW' }, 4, 0),
      tx('2026-09-20', 'YOU BOUGHT RSU', 'SYNW', 7, 0),
      tx('2026-09-21', 'YOU BOUGHT RSU', 'SYNW', 8, 0),
      tx('2026-09-22', 'YOU BOUGHT RSU', 'SYNW', 2, 0),
      tx('2026-09-23', 'YOU SOLD', 'SYNW', -2, 400),
      tx('2026-09-24', 'YOU SOLD', 'SYNW', 0, 0),
      tx('2026-09-25', 'DISBURSEMENT', '', 0, -10),
      { transactionDate: '2026-09-26', description: 'EFT FROM BANK', netAmount: '20' },
      tx('2026-09-27', 'NON-RESIDENT TAX', 'FYIXX', 0, -0.07),
      // Shapes Il Conto refuses, never sent: a tax adjustment or a cash row of no money, a
      // reinvestment of no units.
      tx('2026-09-27', 'NON-RESIDENT TAX', 'FYIXX', 0, 0),
      tx('2026-09-27', 'JOURNALED LOCAL TAX WITHHELD', '', 0, 0),
      tx('2026-09-27', 'REINVESTMENT', 'SYNF', 0, 0),
      // A refund of a security's tax is that security's; the core fund's is on the cash.
      tx('2026-09-27', 'NON-RESIDENT TAX', 'SYNW', 0, 0.4),
      tx('2026-09-27', 'NON-RESIDENT TAX', 'SPAXX', 0, 0.2),
      tx('2026-09-28', 'REINVESTMENT', 'SYNF', 2, 0, { pricePerShare: '12.5' }),
      tx('2026-09-28', 'REINVESTMENT', 'SYNG', 3, -9),
      tx('2026-09-29', 'TRANSFERRED FROM', 'SYNW', -1, 0),
      // The core fund's moves are the cash's: no line, whatever their units.
      tx('2026-09-30', 'EXCHANGED TO FYIXX', 'FYIXX', 1, 0),
      tx('2026-09-30', 'REINVESTMENT', 'SPAXX', 4, -4),
      tx('2026-09-30', 'SPIN OFF 123', 'SYNW', 0, 0),
    ];
    const report = await run(NAME, {
      respond: any(
        activity(rows),
        on('GET', '/mybenefitsww/stockplans/api/account/Z98765432/transactions/view', (b, url) => json({ data: { transactions: url.searchParams.get('fromDate') === '' ? [
          { distributionId: 'X1', transactionDate: '2026-09-02', grantId: 'RS9009 RSU', originalQuantity: 3, fmvPrice: '199' },
          { distributionId: 'X2', transactionDate: '2026-09-20', grantId: 'grant seven', originalQuantity: 7, fmvPrice: '201' },
        ] : [] } })),
        on('POST', `${CLIENTS}/plans`, () => json({ plans: [{ grants: [{ grantId: 'G8', grantType: 'Stock Option', grantDate: '2014-01-01', distributions: [{ distributionId: 'D8', vestingDate: '2026-09-21', vestingQuantity: '8', status: 'Exercised' }] }] }] })),
        on('GET', '/mybenefitsww/spsaccounts/api/position', () => json({ position: [{ symbolValue: 'SYNW', quantity: '20' }] })),
      ),
    });
    const inv = report.outputs.investments.map((r) => [r.date, r.activity_type, r.amount, r.description, r.investment.security?.symbol, r.investment.price ?? null, r.investment.tranche ?? null]);
    assert.deepEqual(inv, [
      ['2026-09-02', 'transfer_in', '597.00', 'RSU vest, grant RS9009', 'SYNW', '199.0000', 'X1'],
      ['2026-09-02', 'transfer_in', '796.00', "RSU vest; FMV from the same day's vest", 'SYNW', '199.0000', null],
      ['2026-09-20', 'transfer_in', '1407.00', 'RSU vest, grant grant seven', 'SYNW', '201.0000', 'X2'],
      ['2026-09-21', 'transfer_in', '1608.00', "RSU vest, grant G8; FMV from the same day's vest", 'SYNW', '201.0000', 'G8:D8'],
      ['2026-09-23', 'sell', '400.00', 'Sell SYNW', 'SYNW', '200.0000', null],
      ['2026-09-27', 'cash_tax_refund', '0.40', 'US withholding adjustment', 'SYNW', null, null],
      ['2026-09-27', 'cash_tax_refund', '0.20', 'US withholding adjustment', undefined, null, null],
      ['2026-09-28', 'buy', '-25.00', 'Reinvestment in SYNF', 'SYNF', '12.5000', null],
      // Without its price, at what it cost per unit.
      ['2026-09-28', 'buy', '-9.00', 'Reinvestment in SYNG', 'SYNG', '3.0000', null],
    ]);
    assert.deepEqual(report.outputs.transactions.map((r) => [r.activity_type, r.amount, r.description]), [
      ['cash_withdrawal', '-10.00', 'Withdrawal'], ['cash_deposit', '20.00', 'Deposit'], ['cash_withdrawal', '-0.07', 'US withholding adjustment'],
    ]);
    assert.deepEqual(report.result.accounts.map((x) => x.reason.split('; ')), [[
      'its vest of 2026-09-22 has no fair market value in the RSU history, left out',
      'its sale of 2026-09-24 has no units, left out',
      'its reinvestment of 2026-09-27 has no units, left out',
      "a kind of activity it doesn't know (TRANSFERRED FROM), left out",
      "a kind of activity it doesn't know (SPIN OFF #), left out",
      "the units of SYNW it holds don't match its activity: some history may be missing",
      "the units of SYNF it holds don't match its activity: some history may be missing",
      "the units of SYNG it holds don't match its activity: some history may be missing",
    ]]);
    const [grant] = report.outputs.grants;
    assert.deepEqual([grant.grant_id, grant.plan_type, grant.status, grant.vested_units, grant.grant_fmv], ['G8', 'option', 'exercised', null, null]);
    assert.deepEqual(report.outputs.balances[0].positions, [{ security: { symbol: 'SYNW', name: 'SYNW' }, quantity: '20.0000', price: null, value: null }]);
  });

  test("the core money-market fund is the cash: the cash the lines move is Fidelity's core balance (the live run of 2026-11-29)", async () => {
    // The synthetic history has the core fund's dividends with their reinvestments (FDRXX in 2025,
    // FYIXX in October 2026) and two switches between sweep funds (FDRXX to FYIXX, FYIXX to SPAXX),
    // and its core balance is the core fund's value, as Fidelity's pages give them.
    const all = await run(NAME, { since: null });
    const [balance] = all.outputs.balances;
    const core = JSON.parse(fs.readFileSync(path.join(adapter(NAME).dir, 'pages', 'position.json'), 'utf8')).position.find((p) => p.symbolValue === 'SPAXX');
    assert.equal(balance.amount, core.assetPositionBalance.closingMktValue.value);
    // What each line moves in the account's cash: its signed amount, a transfer in's none.
    const moved = (r) => (r.investment?.kind === 'transfer_in' ? 0 : Math.round(Number(r.amount) * 100));
    const cash = [...all.outputs.investments, ...all.outputs.transactions].reduce((t, r) => t + moved(r), 0);
    assert.equal((cash / 100).toFixed(2), balance.amount);
    // The core fund is never a security: not a position, not a line's.
    const MMF = /^(FYIXX|FDRXX|SPAXX)$/;
    assert.deepEqual(balance.positions.map((p) => p.security.symbol), ['SYNW']);
    assert.deepEqual(all.outputs.investments.filter((r) => MMF.test(r.investment.security?.symbol ?? '')), []);
    // Its dividends are interest on the cash, net of the US tax withheld, with the content
    // script's ids; its reinvestments and the switches give no line.
    assert.deepEqual(all.outputs.investments.filter((r) => r.investment.kind === 'interest').map((r) => [r.canonical_id, r.amount, r.investment.withholding, r.investment.security]), [
      ['fi_5432_20250930_interest_FDRXX_0_120', '1.02', '0.18', undefined],
      ['fi_5432_20261031_interest_FYIXX_0_210', '1.78', '0.32', undefined],
    ]);
    assert.equal(all.outputs.investments.some((r) => /Reinvestment|Switch/.test(r.description)), false);
    assert.deepEqual(all.result.accounts, []);
  });

  test('one distribution releasing two grants: a tranche of each, each vest naming its grant (findings of 2026-11-25)', async () => {
    const all = await run(NAME, { since: null });
    // The grants file keeps Fidelity's distribution id as the tranche, each row with its grant.
    assert.deepEqual(all.outputs.grants.filter((g) => g.tranche_id === 'D-SYN-103').map((g) => [g.grant_id, g.tranche_id, g.units]), [['RS1001', 'D-SYN-103', '20'], ['RS3003', 'D-SYN-103', '4']]);
    // The investment file's vests name the grant with the tranche.
    assert.deepEqual(all.outputs.investments.filter((r) => r.date === '2026-08-15' && r.activity_type === 'transfer_in').map((r) => [r.investment.quantity, r.investment.tranche, r.description]), [
      ['20.0000', 'RS1001:D-SYN-103', 'RSU vest, grant RS1001'], ['4.0000', 'RS3003:D-SYN-103', 'RSU vest, grant RS3003'],
    ]);
  });

  test("equal units of one distribution in two grants: each vest takes the grant the RSU history names; a vest the plan misses, the grant holding its distribution", async () => {
    const rows = [tx('2026-09-02', 'YOU BOUGHT RSU', 'SYNW', 5, 0), tx('2026-09-02', 'YOU BOUGHT RSU', 'SYNW', 5, 0), tx('2026-09-03', 'YOU BOUGHT RSU', 'SYNW', 6, 0),
      tx('2026-09-04', 'YOU BOUGHT RSU', 'SYNW', 7, 0), tx('2026-09-05', 'YOU BOUGHT RSU', 'SYNW', 8, 0)];
    const dist = (distributionId, vestingQuantity, vestingDate = '2026-09-02') => ({ distributionId, vestingDate, vestingQuantity, status: 'DISTRIBUTED' });
    const report = await run(NAME, {
      respond: any(
        activity(rows),
        on('GET', '/mybenefitsww/stockplans/api/account/Z98765432/transactions/view', (b, url) => json({ data: { transactions: url.searchParams.get('fromDate') === '' ? [
          { distributionId: 'E1', transactionDate: '2026-09-02', grantId: 'RS0002 RSU', originalQuantity: 5, fmvPrice: '100' },
          { distributionId: 'E1', transactionDate: '2026-09-02', grantId: 'RS0001 RSU', originalQuantity: 5, fmvPrice: '100' },
          // Not in the plan: one grant holds its distribution, two do and the history names neither, none does.
          { distributionId: 'E6', transactionDate: '2026-09-03', grantId: 'PSU six', originalQuantity: 6, fmvPrice: '100' },
          { distributionId: 'E1', transactionDate: '2026-09-04', grantId: 'other RSU', originalQuantity: 7, fmvPrice: '100' },
          { distributionId: 'E8', transactionDate: '2026-09-05', grantId: 'RS0008 RSU', originalQuantity: 8, fmvPrice: '100' },
        ] : [] } })),
        on('POST', `${CLIENTS}/plans`, () => json({ plans: [{ grants: [
          { grantId: 'F1', employerGrantId: 'RS0001', grantType: 'RSU', grantDate: '2025-01-01', distributions: [dist('E1', '5'), dist('E6', '1', '2027-01-01')] },
          { grantId: 'F2', employerGrantId: 'RS0002', grantType: 'RSU', grantDate: '2025-01-01', distributions: [dist('E1', '5')] },
          { grantId: 'F3', grantType: 'PSU', grantDate: '2025-01-01', distributions: [dist('E6', '1', '2027-02-01')] },
        ] }] })),
        on('GET', '/mybenefitsww/spsaccounts/api/position', () => json({ position: [{ symbolValue: 'SYNW', quantity: '31' }] })),
      ),
    });
    assert.deepEqual(report.outputs.investments.map((r) => [r.investment.quantity, r.investment.tranche]), [
      // A grant the grants file doesn't have: the tranche alone, for Il Conto to match by its units.
      ['5.0000', 'RS0002:E1'], ['5.0000', 'RS0001:E1'], ['6.0000', 'E6'], ['7.0000', 'E1'], ['8.0000', 'E8'],
    ]);
  });

  test('without a last import, everything; with no grants and no activity, from 2015, and its plans missing said', async () => {
    const all = await run(NAME, { since: null });
    assert.equal(all.outputs.investments.length, 12);
    const asked = [];
    const report = await run(NAME, {
      respond: any(
        (m, url) => { if (url.pathname === ACTIVITY) asked.push(url.searchParams.get('fromDate')); return null; },
        on('GET', ACTIVITY, () => json({})),
        on('GET', '/mybenefitsww/stockplans/api/account/Z98765432/transactions/view', () => json({})),
        on('POST', `${CLIENTS}/plans`, () => json({})),
        on('POST', `${CLIENTS}/grant-summary`, () => json({ accounts: [{ accountNumber: 'Z98765432' }] })),
        on('GET', '/mybenefitsww/spsaccounts/api/position', () => json({})),
        on('GET', '/mybenefitsww/spsaccounts/api/account-balance', () => json({})),
      ),
    });
    assert.equal(asked[0], '2015-01-01');
    assert.equal(asked.length, 12);
    assert.deepEqual(report.result.accounts, [{ account_id: '5432-bcd3d57d', reason: "its grants weren't given" }]);
    assert.deepEqual(report.outputs.balances[0].amount, '0.00');
    assert.equal(report.outputs.grants, undefined);
  });
});

describe("call 7: Fidelity's and Morgan Stanley's rows as Save files writes them (X-3c decision 5)", () => {
  // Q-3's importer fixture's header (crates/importers/tests/fixtures/csv/ilconto-extension-equity.csv)
  // and Q-4's grants file's (docs/imports/grants-csv.md), as Il Conto's mapping reads them.
  const INVESTMENTS = 'canonical_id,date,account_id,institution_name,registered_type,activity_type,security_name,symbol,isin,quantity,price,amount,fee,withholding,balance,currency,memo,tranche_id';
  const GRANTS = 'grant_id,tranche_id,account_id,institution_name,plan_type,grant_date,security_name,symbol,isin,vest_date,units,status,vested_units,strike,currency,grant_fmv,memo';
  /** A CSV line's fields, quotes read. */
  const fields = (line) => {
    const out = [''];
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i];
      if (quoted && c === '"' && line[i + 1] === '"') {
        out[out.length - 1] += '"';
        i += 1;
      } else if (c === '"') quoted = !quoted;
      else if (c === ',' && !quoted) out.push('');
      else out[out.length - 1] += c;
    }
    return out;
  };
  const csvRows = (text) => {
    const [head, ...lines] = text.split('\n');
    const names = fields(head);
    return lines.map((l) => Object.fromEntries(fields(l).map((v, i) => [names[i], v])));
  };
  for (const name of ['fidelity', 'morgan-stanley']) {
    test(`${name}: the investment and grants files have Q-3's and Q-4's headers, each vest its tranche`, async () => {
      const report = await run(name, { since: null });
      const files = formats.files(report, adapter(name).manifest, '2026-11-20T12:00:00Z', `plugin_ilconto_${name}`);
      const inv = files.find((f) => f.name.endsWith('-investments.csv'));
      const grants = files.find((f) => f.name.endsWith('-grants.csv'));
      assert.equal(inv.text.split('\n')[0], INVESTMENTS);
      assert.equal(grants.text.split('\n')[0], GRANTS);
      const rows = csvRows(inv.text);
      const vests = rows.filter((r) => r.activity_type === 'transfer_in');
      assert.ok(vests.length > 0);
      for (const v of vests) {
        assert.notEqual(v.tranche_id, '', `${v.canonical_id} names its tranche`);
        assert.equal(Number(v.amount).toFixed(2), (Number(v.quantity) * Number(v.price)).toFixed(2), 'at its fair market value');
      }
      // Fidelity's vest names its tranche as `grant_id:tranche_id` (its
      // distribution ids are per grant); Morgan Stanley's ids are its own.
      const tranches = new Set(csvRows(grants.text).flatMap((g) => [g.tranche_id, `${g.grant_id}:${g.tranche_id}`]));
      for (const v of vests) assert.ok(tranches.has(v.tranche_id), `${v.tranche_id} is a tranche of the grants file`);
      if (name === 'fidelity') for (const v of vests) assert.match(v.tranche_id, /^[^:]+:[^:]+$/);
      for (const r of rows) assert.ok(['transfer_in', 'sell', 'buy', 'dividend', 'interest', 'tax_refund'].includes(r.activity_type), r.activity_type);
    });
  }
});
