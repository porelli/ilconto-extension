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
  const TFSA = 'tfsa-SYNTH03';
  // What its fixtures' TFSA gives that it can't map: its failure.
  const UNMAPPED = adapter(NAME).expected.result.accounts.find((f) => f.account_id === TFSA);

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
      'FetchAllAccounts', 'FetchAllAccounts', 'FetchAccountCurrentFinancialPositions', 'FetchActivityFeedItems', 'FetchActivityFeedItems',
      'SpendTransactions', 'SpendTransactions', 'FetchMonthlyStatementWithTransactions', 'FetchCorporateActionChildActivities',
      'FetchCashBalance', 'FetchCashBalance',
    ]);
    const feed = JSON.parse(report.requests[3].body).variables.condition;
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
    // Only the statement's lines it can't map fail the TFSA now.
    assert.equal(report.result.outcome, 'partial');
    assert.deepEqual(report.result.accounts, [{ account_id: TFSA, reason: "1 of kinds it doesn't map (TRFIN in a statement ×1); 1 without their security, units or amount (BUY in a statement ×1): kept as cash, their units not counted, so its holdings may not match Wealthsimple's" }]);
    // The TFSA's statements from the month it opened (one with lines, each currency's), then the card's cashback.
    assert.deepEqual(report.outputs.transactions.map((t) => t.canonical_id), [
      'wsst_tfsa-SYNTH03_2026-10-02_CONT_500.00_500.00_0', 'wsst_tfsa-SYNTH03_2026-10-31_BUY_-5.00_445.75_0',
      'wsst_tfsa-SYNTH03_2026-10-31_TRFIN_0.00_445.75_0', 'wsst_tfsa-SYNTH03_2026-10-31_ADJ_0.10_445.85_0',
      'wsst_tfsa-SYNTH03_USD_2026-10-21_NRT_-0.06_70.34_0', 'cashback_spend-SYNTH-1', 'cashback_spend-SYNTH-4',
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

  // 1.2.0 stopped a person's run (secret_in_output, 2026-12-19): an output held
  // what the page's x-ws-identity-id sent. Wealthsimple's own text and ids can
  // say it, in any case; the runtime refuses it as it matches, in any case too.
  test("the sign-in's identity id in what Wealthsimple gives never goes out: cut out of each field, the fields named in the log", async () => {
    const ID = 'identity-SYNTHETIC0001';
    // A statement's transfer out that says the identity, one that is only the identity, in other cases.
    const statement = changed(NAME, 'statement-tfsa-2026-10.json', (d) => {
      const cad = d.data.monthlyStatement.data.activitiesPerCurrency[0].currentTransactions;
      cad.push({ transactionDate: '2026-10-29', transactionType: 'TRFOUT', description: `Transfer out to ${ID.toUpperCase()} (TFSA)`, cashMovement: '-2.00', balance: '443.75', unit: null });
      cad.push({ transactionDate: '2026-10-29', transactionType: 'TRFIN', description: `(${ID.toLowerCase()})`, cashMovement: '2.00', balance: '445.75', unit: null });
      return d;
    });
    const site = changed(NAME, 'feed-2.json', (d) => {
      // The feed's ids, and a transfer whose other side is the identity, not one of the accounts.
      d.data.activityFeedItems.edges = [{ node: {
        accountId: MSB, canonicalId: `referral-${ID}-1`, occurredAt: '2026-10-15T10:00:00.000000+00:00', amount: '1', type: 'INTERNAL_TRANSFER',
        subType: 'SOURCE', opposingAccountId: ID, unifiedStatus: 'COMPLETED', currency: 'CAD',
      } }];
      return d;
    });
    site.serve = ((serve, other) => (status, served) => (served === 'statement-tfsa-2026-10.json' ? other.serve(status, served) : serve(status, served)))(site.serve.bind(site), statement);
    // And an account named the identity alone: it is named by its kind.
    const accounts = (d) => { d.data.identity.accounts.edges[0].node.nickname = ID; return d; };
    const named = changed(NAME, 'accounts-1.json', accounts);
    site.serve = ((serve) => (status, served) => (served === 'accounts-1.json' ? named.serve(status, served) : serve(status, served)))(site.serve);
    // Run as the realm page runs it: a refusal would name its field.
    const report = await run(NAME, { site, realm: true });
    assert.deepEqual(report.result.refusals, []);
    assert.equal(report.result.outcome, 'partial');
    assert.equal(JSON.stringify([report.outputs, report.logs, report.progress, report.result]).toLowerCase().includes(ID.toLowerCase()), false);
    assert.deepEqual(leaks(adapter(NAME), report), []);
    const stated = report.outputs.transactions.filter((t) => t.date === '2026-10-29');
    assert.deepEqual(stated.map((t) => [t.activity_type, t.description]), [['TRFOUT', 'Transfer out to (TFSA)'], ['TRFIN', 'TRFIN']]);
    const transfer = report.outputs.transactions.find((t) => t.canonical_id.startsWith('referral-'));
    assert.deepEqual([transfer.canonical_id, transfer.description], ['referral-self-1', 'Transfer to']);
    assert.equal(report.outputs.accounts[0].name, 'Cash');
    assert.ok(report.logs.includes("Wealthsimple's sign-in (its identity id or token) cut out of what it gave: accounts.name ×1, transactions.description ×3, transactions.canonical_id ×1"), report.logs.join('\n'));
  });

  test("an error that says the sign-in says the rest: a failed account's reason without it", async () => {
    const report = await run(NAME, {
      respond: (method, url, body) => (op(body) === 'SpendTransactions' ? json({ errors: [{ message: 'no access for Identity-SYNTHETIC0001' }] }) : null),
    });
    assert.equal(report.result.outcome, 'partial');
    assert.deepEqual(report.result.accounts[0], { account_id: MSB, reason: "its card transactions couldn't be read (SpendTransactions: no access for)" });
  });

  test('a card that can\'t be read fails its account only: partial', async () => {
    const report = await run(NAME, {
      respond: (method, url, body) => (op(body) === 'SpendTransactions' ? json({ errors: [{ message: 'FORBIDDEN' }] }) : null),
    });
    assert.equal(report.result.outcome, 'partial');
    assert.deepEqual(report.result.accounts, [{ account_id: MSB, reason: 'its card transactions couldn\'t be read (SpendTransactions: FORBIDDEN)' }, UNMAPPED]);
    assert.equal(report.outputs.transactions.length, adapter(NAME).expected.outputs.transactions.length - 1);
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
      UNMAPPED,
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
    assert.deepEqual(report.result.accounts, [UNMAPPED, { account_id: MSB, reason: 'Wealthsimple gave no balance for it' }]);
    assert.deepEqual(report.outputs.balances.map((b) => b.account_id), ['ca-cash-owz-SYNTH02', 'tfsa-SYNTH03']);
  });

  test("an investment account's monthly statement: its trades, dividends and fees as investments, the rest as cash, each currency's in its own", async () => {
    const report = await run(NAME);
    const tfsa = (list) => (list || []).filter((x) => x.account_id === TFSA);
    const statement = (list) => tfsa(list).filter((x) => x.source === 'wealthsimple_statement');
    assert.deepEqual(statement(report.outputs.investments).map((l) => [l.date, l.investment.kind, l.amount, l.currency, l.investment.quantity ?? null, l.investment.price ?? null, l.investment.security?.symbol ?? null]), [
      ['2026-10-05', 'buy', '-70.00', 'CAD', '3.5', '20.000000', 'SYLVU'],
      ['2026-10-15', 'dividend', '1.25', 'CAD', null, null, 'SYLVU'],
      // The dividend reinvested: a buy of the units its statement line gives.
      ['2026-10-15', 'buy', '-1.25', 'CAD', '0.0595', '21.008403', 'SYLVU'],
      ['2026-10-20', 'sell', '21.00', 'CAD', '1', '21.000000', 'SYLVU'],
      ['2026-10-30', 'fee', '-1.50', 'CAD', null, null, null],
      ['2026-10-30', 'fee', '-1.50', 'CAD', null, null, null],
      ['2026-10-07', 'buy', '-30.00', 'USD', '2', '15.000000', 'SYLVX'],
      ['2026-10-21', 'dividend', '0.40', 'USD', null, null, 'SYLVX'],
    ]);
    // Two identical lines of a day stay two; the executed-at note leaves the description; another currency's ids say it.
    const ids = statement(report.outputs.investments).map((l) => l.canonical_id);
    assert.deepEqual(ids.filter((id) => id.includes('_FEE_')), ['wsst_tfsa-SYNTH03_2026-10-30_FEE_-1.50_450.75_0', 'wsst_tfsa-SYNTH03_2026-10-30_FEE_-1.50_450.75_1']);
    assert.equal(ids.at(-1), 'wsst_tfsa-SYNTH03_USD_2026-10-21_DIV_0.40_70.40_0');
    assert.equal(tfsa(report.outputs.investments)[0].description, 'SYLVU - Synthetic Sylvan Fund: Bought 3.5000 shares');
    // A contribution, tax withheld, an adjustment, a buy that says no share count, a transfer in of a code it doesn't know: cash, never dropped.
    assert.deepEqual(statement(report.outputs.transactions).map((t) => [t.activity_type, t.amount, t.currency]), [
      ['CONT', '500.00', 'CAD'], ['BUY', '-5.00', 'CAD'], ['TRFIN', '0.00', 'CAD'], ['ADJ', '0.10', 'CAD'], ['NRT', '-0.06', 'USD'],
    ]);
    // Those that moved units fail the account, counted; the others only the log's.
    assert.match(UNMAPPED.reason, /TRFIN in a statement ×1/);
    assert.match(UNMAPPED.reason, /BUY in a statement ×1/);
    assert.ok(report.logs.includes("activities of kinds it doesn't map, kept as cash: ADJ in a statement ×1, INCENTIVE ×1"));
    // Today's holdings: its cash (a currency position) as the balance, its funds with their prices; a position without a symbol left out.
    assert.deepEqual(tfsa(report.outputs.balances), [{
      institution_name: 'Wealthsimple', account_id: TFSA, source: 'wealthsimple', date: '2026-11-24', amount: '445.75', currency: 'CAD',
      positions: [
        { security: { symbol: 'SYLVU', name: 'Synthetic Sylvan Fund' }, quantity: '2.5', price: '21.000000', value: '52.50' },
        { security: { symbol: 'SYLVX', name: 'Synthetic Sylvan US Fund' }, quantity: '6', price: '20.000000', value: '120.00' },
      ],
    }]);
  });

  test('a statement in one currency, its own list; a multi-currency one without lines per currency, its own list too', async () => {
    for (const change of [(data) => { data.isMultiCurrency = false; }, (data) => { data.activitiesPerCurrency = [{ currency: 'USD', currentTransactions: [] }, { currency: null, currentTransactions: [{}] }]; }]) {
      const site = changed(NAME, 'statement-tfsa-2026-10.json', (d) => { change(d.data.monthlyStatement.data); return d; });
      const report = await run(NAME, { site });
      const stated = [...report.outputs.investments, ...report.outputs.transactions].filter((x) => x.source === 'wealthsimple_statement');
      assert.equal(stated.length, 7);
      assert.ok(stated.every((x) => x.currency === 'CAD' && !x.canonical_id.includes('_USD_')));
    }
    const none = changed(NAME, 'statement-tfsa-2026-10.json', (d) => { d.data.monthlyStatement.data = { __typename: 'BrokerageMonthlyStatementObject' }; return d; });
    const report = await run(NAME, { site: none });
    assert.equal([...report.outputs.investments, ...report.outputs.transactions].filter((x) => x.source === 'wealthsimple_statement').length, 0);
  });

  test("a statement's line that says it bought or sold shares is a trade, whatever its code; a dividend without its security, or a refunded fee, isn't", async () => {
    const line = (transactionType, description, cashMovement, unit = null) => ({ transactionDate: '2026-10-09', transactionType, description, cashMovement, balance: '1.00', unit });
    const site = changed(NAME, 'statement-tfsa-2026-10.json', (d) => {
      d.data.monthlyStatement.data = { isMultiCurrency: false, currentTransactions: [
        line('REINV', 'SYLVU - Synthetic Sylvan Fund: Bought 1,000.5 shares', '-2001.00'),
        line('XSELL', 'SYLV-B - Synthetic Sylvan B: Sold 2 shares', '40.00'),
        line('BUY', 'SYLVU - Synthetic Sylvan Fund: Bought 0 shares', '-1.00', '0'),
        line('BUY', 'SYLVU - Synthetic Sylvan Fund: Dividend reinvested', '0.00', '1'),
        line('DIV', 'Cash dividend distribution', '1.00'),
        line('FEE', 'Fee refund', '2.00'),
        line(null, null, '0.00', '0'),
      ] };
      return d;
    });
    const report = await run(NAME, { site });
    const stated = (list) => list.filter((x) => x.source === 'wealthsimple_statement');
    assert.deepEqual(stated(report.outputs.investments).map((l) => [l.investment.kind, l.investment.security.symbol, l.investment.quantity, l.investment.price]), [
      ['buy', 'SYLVU', '1000.5', '2.000000'], ['sell', 'SYLV-B', '2', '20.000000'],
    ]);
    assert.deepEqual(stated(report.outputs.transactions).map((t) => t.activity_type), ['BUY', 'BUY', 'DIV', 'FEE', '']);
    const tfsa = report.result.accounts.find((f) => f.account_id === TFSA);
    assert.match(tfsa.reason, /^1 of kinds it doesn't map \(STOCK_DIVIDEND ×1\); 4 without their security, units or amount \(BUY in a statement ×2, DIV in a statement ×1, DIY_BUY\/MARKET_ORDER ×1\)/);
    assert.ok(report.logs.includes("activities of kinds it doesn't map, kept as cash: no code in a statement ×1, INCENTIVE ×1"));
  });

  test("in a stated month, the feed's units the statement doesn't list are added (a managed buy, named by its holding); those it lists aren't", async () => {
    const report = await run(NAME);
    const feed = (list) => list.filter((x) => x.account_id === TFSA && x.source === 'feed' && x.date < '2026-11-01');
    // The feed's buy of 2026-10-04 is the statement's of 2026-10-05; its managed buy of 2026-10-23 is in no statement.
    assert.deepEqual(feed(report.outputs.investments).map((l) => [l.canonical_id, l.investment.kind, l.investment.quantity, l.investment.price, l.investment.security]), [
      ['ws-SYNTH-0120', 'buy', '0.25', '21.000000', { symbol: 'SYLVU', name: 'Synthetic Sylvan Fund' }],
    ]);
    assert.deepEqual(feed(report.outputs.transactions), []);
    assert.ok(report.logs.includes("1 trades and transfers of units the activity feed lists and the monthly statements don't, added from the feed"));
    // A holding without a name names it by its symbol.
    const nameless = changed(NAME, 'positions-tfsa.json', (d) => {
      for (const e of d.data.account.financials.current.positions.edges) if (e.node.security.stock) e.node.security.stock.name = null;
      return d;
    });
    assert.deepEqual(feed((await run(NAME, { site: nameless })).outputs.investments)[0].investment.security, { symbol: 'SYLVU', name: 'SYLVU' });
    // Without its holdings, a buy named only by its security's id is no line; the feed's other units, the same.
    const unnamed = await run(NAME, { respond: (method, url, body) => (op(body) === 'FetchAccountCurrentFinancialPositions' ? json({}, 500) : null) });
    assert.deepEqual(feed(unnamed.outputs.investments), []);
    assert.equal(unnamed.logs.some((l) => /added from the feed/.test(l)), false);
  });

  test("after the last stated month, the feed's own trades, dividends and fees are investments; its other lines cash", async () => {
    const node = (i, type, extra = {}) => ({ node: { accountId: TFSA, canonicalId: `nov-${i}`, occurredAt: '2026-11-10T10:00:00.000000+00:00', amount: '10', type, unifiedStatus: 'COMPLETED', currency: 'CAD', ...extra } });
    const site = changed(NAME, 'feed-2.json', (d) => {
      d.data.activityFeedItems.edges = [
        node(1, 'DIY_BUY', { assetSymbol: 'SYLVU', assetQuantity: '0.5', amountSign: 'negative' }),
        node(2, 'DIY_SELL', { assetSymbol: 'SYLVU', assetQuantity: '0', amountSign: 'positive' }),
        node(3, 'DIVIDEND', { assetSymbol: 'SYLVU', amountSign: 'positive' }),
        node(4, 'FEE', { amountSign: 'negative' }),
        node(5, 'DEPOSIT'),
        node(6, 'MANAGED_SELL', { securityId: 'sec-sylvx', assetQuantity: '1', amountSign: 'positive' }),
        node(7, 'DIVIDEND', { amountSign: 'positive' }),
        node(8, 'CORPORATE_ACTION', { subType: 'MERGER', assetSymbol: 'SYLVU' }),
        node(9, 'CORPORATE_ACTION', { subType: 'SUBDIVISION' }),
        node(10, 'NEW_KIND'),
        node(11, 'DIY_BUY', { assetSymbol: 'SYLVU', assetQuantity: '1', amount: '0' }),
        node(12, 'INTERNAL_TRANSFER', { subType: 'SOURCE', assetSymbol: 'SYLVU', assetQuantity: '1' }),
      ];
      return d;
    });
    const report = await run(NAME, { site });
    const nov = (list) => (list || []).filter((x) => x.canonical_id.startsWith('nov-')).map((x) => [x.canonical_id, x.investment?.kind ?? null, x.investment?.price ?? null, x.source]);
    assert.deepEqual(nov(report.outputs.investments), [
      ['nov-1', 'buy', '20.000000', 'feed'], ['nov-3', 'dividend', null, 'feed'], ['nov-4', 'fee', null, 'feed'], ['nov-6', 'sell', '10.000000', 'feed'],
    ]);
    // A sale of no units, a buy of nothing, a dividend of no security, a subdivision of none, corporate actions and kinds it doesn't know: cash, counted.
    assert.deepEqual(nov(report.outputs.transactions).map(([id]) => id), ['nov-2', 'nov-5', 'nov-7', 'nov-8', 'nov-9', 'nov-10', 'nov-11', 'nov-12']);
    const tfsa = report.result.accounts.find((f) => f.account_id === TFSA);
    assert.match(tfsa.reason, /CORPORATE_ACTION\/MERGER ×1/);
    assert.match(tfsa.reason, /DIY_SELL ×1, DIVIDEND ×1, CORPORATE_ACTION\/SUBDIVISION ×1, DIY_BUY ×1/);
    assert.ok(report.logs.includes("activities of kinds it doesn't map, kept as cash: ADJ in a statement ×1, INCENTIVE ×1, NEW_KIND ×1"));
  });

  // A statement and the feed list the same cash, and the same month's fee:
  // the feed's goes out once (the id and wording earlier runs sent), the
  // statement's line left out and counted.
  test("what a statement and the feed both list goes out once, as the feed's; the statement's lines left out are logged", async () => {
    const many = (files) => {
      const [[first, replace], ...rest] = Object.entries(files);
      const site = changed(NAME, first, replace);
      for (const [file, change] of rest) {
        const serve = site.serve;
        site.serve = (status, served) => {
          const answer = serve(status, served);
          if (served !== file) return answer;
          return { ...answer, body: Buffer.from(JSON.stringify(change(JSON.parse(answer.body.toString('utf8'))))) };
        };
      }
      return site;
    };
    const line = (transactionDate, transactionType, description, cashMovement) => ({ transactionDate, transactionType, description, cashMovement, balance: '1.00', unit: null });
    const node = (id, date, type, amount, extra = {}) => ({ node: { accountId: TFSA, canonicalId: id, occurredAt: `${date}T15:00:00.000000+00:00`, amount, type, unifiedStatus: 'COMPLETED', currency: 'CAD', ...extra } });
    const site = many({
      'statement-tfsa-2026-10.json': (d) => {
        d.data.monthlyStatement.data = { isMultiCurrency: false, currentTransactions: [
          line('2026-10-02', 'CONT', 'Contribution', '500.00'),
          line('2026-10-09', 'REIMB', 'Reimbursement', '5.00'),
          line('2026-10-12', 'REIMB', 'Reimbursement', '5.00'),
          line('2026-10-12', 'TRFIN', 'Money transfer into', '490.00'),
          line('2026-10-20', 'TRFOUT', 'Money transfer out of the account', '-490.00'),
          line('2026-10-31', 'FEE', 'Management Fee', '-1.22'),
        ] };
        return d;
      },
      // November's feed: the month's fee, charged the Monday after.
      'feed-1.json': (d) => {
        d.data.activityFeedItems.edges.unshift(node('ws-fee-11', '2026-11-02', 'FEE', '1.22', { subType: 'MANAGEMENT_FEE', amountSign: 'negative' }));
        return d;
      },
      // October's: the transfers (the one in a day after the statement's), a
      // deposit four days from the statement's contribution, and the
      // reimbursement after another account's of the same amount a day off.
      'feed-2.json': (d) => {
        d.data.activityFeedItems.edges.unshift(
          node('ws-out-10', '2026-10-20', 'INTERNAL_TRANSFER', '490.00', { subType: 'SOURCE', opposingAccountId: MSB }),
          node('ws-in-10', '2026-10-13', 'INTERNAL_TRANSFER', '490.00', { subType: 'DESTINATION', opposingAccountId: MSB }),
          node('ws-dep-10', '2026-10-06', 'DEPOSIT', '500.00'),
        );
        d.data.activityFeedItems.edges.push(node('ws-reimb-10', '2026-10-10', 'REIMBURSEMENT', '5.00', { subType: 'ATM' }));
        return d;
      },
    });
    const report = await run(NAME, { site });
    const tfsa = (list) => list.filter((x) => x.account_id === TFSA && x.date < '2026-11-01').map((x) => [x.canonical_id, x.date, x.amount, x.description]);
    assert.deepEqual(tfsa(report.outputs.transactions), [
      ['wsst_tfsa-SYNTH03_2026-10-02_CONT_500.00_1.00_0', '2026-10-02', '500.00', 'Contribution'],
      // Another reimbursement, two days from the feed's: the nearer is the feed's.
      ['wsst_tfsa-SYNTH03_2026-10-12_REIMB_5.00_1.00_0', '2026-10-12', '5.00', 'Reimbursement'],
      ['ws-out-10', '2026-10-20', '-490.00', 'Transfer to Cash'],
      ['ws-in-10', '2026-10-13', '490.00', 'Transfer from Cash'],
      ['ws-reimb-10', '2026-10-10', '5.00', 'REIMBURSEMENT - ATM'],
    ]);
    // The other account's reimbursement is its own.
    assert.ok(report.outputs.transactions.some((t) => t.canonical_id === 'ws-SYNTH-0111' && t.account_id === MSB));
    // One fee for October: the feed's.
    const fees = report.outputs.investments.filter((l) => l.account_id === TFSA && l.investment.kind === 'fee');
    assert.deepEqual(fees.map((l) => [l.canonical_id, l.date, l.amount, l.description]), [['ws-fee-11', '2026-11-02', '-1.22', 'FEE - MANAGEMENT_FEE']]);
    assert.ok(report.logs.includes("4 monthly statement lines the activity feed gives too, left out (the feed's sent instead): FEE ×1, TRFOUT ×1, TRFIN ×1, REIMB ×1"), report.logs.join('\n'));
    // Those left out are no longer counted as kept.
    assert.ok(report.logs.includes("activities of kinds it doesn't map, kept as cash: REIMB in a statement ×1, INCENTIVE ×1"), report.logs.join('\n'));

    // A line the feed lists too that moved units it couldn't count: no
    // longer the account's failure; another such line still is.
    const units = many({
      'statement-tfsa-2026-10.json': (d) => {
        d.data.monthlyStatement.data = { isMultiCurrency: false, currentTransactions: [
          { ...line('2026-10-12', 'TRFIN', 'Money transfer into', '490.00'), unit: '2' },
          { ...line('2026-10-12', 'TRFIN', 'Money transfer into', '40.00'), unit: '1' },
        ] };
        return d;
      },
      'feed-2.json': (d) => {
        d.data.activityFeedItems.edges.unshift(node('ws-in-10', '2026-10-13', 'INTERNAL_TRANSFER', '490.00', { subType: 'DESTINATION' }));
        return d;
      },
    });
    const partial = await run(NAME, { site: units });
    assert.match(partial.result.accounts.find((f) => f.account_id === TFSA).reason, /\(TRFIN in a statement ×1, STOCK_DIVIDEND ×1\)/);
    assert.ok(partial.logs.includes("1 monthly statement lines the activity feed gives too, left out (the feed's sent instead): TRFIN ×1"));
  });

  test('a subdivision is a split, its ratio from its parts; without them it is counted', async () => {
    const report = await run(NAME);
    const split = report.outputs.investments.find((l) => l.canonical_id === 'ws-SYNTH-0121');
    assert.deepEqual([split.activity_type, split.amount, split.investment], ['split', '0.00', { kind: 'split', security: { symbol: 'SYLVU', name: 'SYLVU' }, split: { new_units: '5', old_units: '2.5' } }]);
    const children = (answer) => (method, url, body) => (op(body) === 'FetchCorporateActionChildActivities' ? answer : null);
    for (const [answer, logged] of [
      [json({ errors: [{ message: 'NOT_FOUND' }] }), "a subdivision's parts couldn't be read (FetchCorporateActionChildActivities: NOT_FOUND)"],
      [json({ data: { corporateActionChildActivities: null } }), undefined],
      [json({ data: { corporateActionChildActivities: { nodes: [{ entitlementType: 'HOLD', quantity: '2.5' }] } } }), undefined],
    ]) {
      const missing = await run(NAME, { respond: children(answer) });
      assert.equal(missing.outputs.investments.some((l) => l.investment.kind === 'split'), false);
      assert.ok(missing.outputs.transactions.some((t) => t.canonical_id === 'ws-SYNTH-0121'));
      assert.match(missing.result.accounts.find((f) => f.account_id === TFSA).reason, /CORPORATE_ACTION\/SUBDIVISION ×1/);
      if (logged) assert.ok(missing.logs.includes(logged));
    }
    const out = await run(NAME, { respond: children(json({}, 401)) });
    assert.equal(out.result.outcome, 'signed_out');
  });

  test('units moved in kind: in at what Wealthsimple says they are worth, out without cash; a move without units is cash; one without a side is counted', async () => {
    const report = await run(NAME);
    const moved = report.outputs.investments.filter((l) => /^transfer_/.test(l.investment.kind)).map((l) => [l.canonical_id, l.amount, l.investment]);
    assert.deepEqual(moved, [
      ['ws-SYNTH-0123', '0.00', { kind: 'transfer_out', security: { symbol: 'SYLVU', name: 'SYLVU' }, quantity: '1', price: null }],
      ['ws-SYNTH-0122', '60.00', { kind: 'transfer_in', security: { symbol: 'SYLVX', name: 'SYLVX' }, quantity: '4', price: '15.000000' }],
    ]);
    const node = (i, extra) => ({ node: { accountId: TFSA, canonicalId: `mv-${i}`, occurredAt: '2026-11-11T10:00:00.000000+00:00', amount: '30', unifiedStatus: 'COMPLETED', currency: 'CAD', assetSymbol: 'SYLVU', assetQuantity: '2', ...extra } });
    const site = changed(NAME, 'feed-1.json', (d) => {
      d.data.activityFeedItems.edges = [
        node(1, { type: 'ASSET_MOVEMENT', amountSign: 'negative' }),
        node(2, { type: 'LEGACY_TRANSFER', amountSign: 'positive', amount: null }),
        node(3, { type: 'LEGACY_INTERNAL_TRANSFER', subType: 'DESTINATION' }),
        node(4, { type: 'ASSET_MOVEMENT', subType: 'DESTINATION', assetQuantity: null }),
        node(5, { type: 'INSTITUTIONAL_TRANSFER_INTENT' }),
        node(6, { type: 'INSTITUTIONAL_TRANSFER_INTENT', subType: 'TRANSFER_IN', assetSymbol: null }),
      ];
      return d;
    });
    const other = await run(NAME, { site });
    const mv = (list) => list.filter((x) => x.canonical_id.startsWith('mv-'));
    assert.deepEqual(mv(other.outputs.investments).map((l) => [l.canonical_id, l.investment.kind, l.amount, l.investment.price]), [
      ['mv-1', 'transfer_out', '0.00', null], ['mv-2', 'transfer_in', '0.00', null], ['mv-3', 'transfer_in', '30.00', '15.000000'],
    ]);
    assert.deepEqual(mv(other.outputs.transactions).map((t) => t.canonical_id), ['mv-4', 'mv-5', 'mv-6']);
    assert.match(other.result.accounts.find((f) => f.account_id === TFSA).reason, /INSTITUTIONAL_TRANSFER_INTENT ×1, INSTITUTIONAL_TRANSFER_INTENT\/TRANSFER_IN ×1/);
  });

  test('a kind it doesn\'t know that moved units fails its account, counted; one in a cash account, or without units, is logged; both stay cash', async () => {
    const report = await run(NAME);
    assert.equal(report.result.outcome, 'partial');
    assert.match(UNMAPPED.reason, /STOCK_DIVIDEND ×1/);
    assert.ok(report.outputs.transactions.some((t) => t.canonical_id === 'ws-SYNTH-0124'));
    assert.ok(report.outputs.transactions.some((t) => t.canonical_id === 'ws-SYNTH-0126' && t.account_id === MSB));
    assert.ok(report.logs.includes(`an investment account's activities it couldn't make investment activities of: ${UNMAPPED.reason.replace(/: kept as cash.*$/, '')}`));
    // What it left out, by status.
    assert.ok(report.logs.some((l) => l.endsWith('(2 not completed or without an id left out: PENDING ×1, no id ×1)')));
    const site = changed(NAME, 'feed-2.json', (d) => {
      d.data.activityFeedItems.edges = [{ node: { accountId: MSB, canonicalId: 'x-1', unifiedStatus: null } }, { node: { accountId: TFSA, canonicalId: 'x-2', status: 'FILLED' } }];
      return d;
    });
    assert.ok((await run(NAME, { site })).logs.some((l) => l.endsWith('(3 not completed or without an id left out: PENDING ×1, no status ×1, FILLED ×1)')));
  });

  test("a statement or the holdings it can't read fail the account, saying why: partial; refused, signed out", async () => {
    const statement = await run(NAME, { respond: (method, url, body) => (op(body) === 'FetchMonthlyStatementWithTransactions' ? json({ errors: [{ message: 'NOT_READY' }] }) : null) });
    assert.equal(statement.result.outcome, 'partial');
    assert.deepEqual(statement.result.accounts.at(0), { account_id: 'tfsa-SYNTH03', reason: 'its statement of 2026-10 couldn\'t be read (FetchMonthlyStatementWithTransactions: NOT_READY)' });
    const holdings = await run(NAME, { respond: (method, url, body) => (op(body) === 'FetchAccountCurrentFinancialPositions' ? json({}, 500) : null) });
    assert.deepEqual(holdings.result.accounts.at(0), { account_id: 'tfsa-SYNTH03', reason: 'its holdings couldn\'t be read (FetchAccountCurrentFinancialPositions answered HTTP 500)' });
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
    assert.deepEqual(report.outputs.balances[0].positions[0].value, '56.50', 'no value from the site: its units at the price');
  });

  // The operator's report of 2026-12-22 (1.0.3): the portfolio summary writes its amounts "999.99 USD", which read
  // as 0, so the holdings went priced at 0 and worth 0.00. Synthetic numbers in the summary's shape.
  const summary = (data) => on('GET', '/rest/participant/v2/portfolio/summary', () => json({ data }));
  const plan = (p) => ({ typeName: 'Synthetic RSU plan', modellingCategory: 'SAVINGS_PLAN', fundId: 9001, futureData: [], cashAward: false, cashFund: false, ...p });

  test('amounts with their currency code, before or after: the price, the value as the site gives it, the releases and sales', async () => {
    const report = await run(NAME);
    assert.equal(report.result.outcome, 'complete');
    assert.deepEqual(report.outputs.balances[0].positions, [{ security: { symbol: 'SYNW', name: 'Synthetic Widgets Ltd' }, quantity: '56.5000', price: '210.4000', value: '11887.60' }]);
    // bsot-2's fair market value, sale, fee and tax, and its grant's price, are all "N USD" (the fee "USD N").
    const sale = report.outputs.investments.find((r) => r.activity_type === 'sell');
    assert.deepEqual([sale.amount, sale.investment.price, sale.investment.fee], ['3626.88', '201.5000', '0.12']);
    // The value is the site's (available and in progress), not units × price; valuedAtPrice when there is no companyStockPrice.
    const valued = await run(NAME, { respond: summary({ valuedAtPrice: '200 USD', portfolioData: [plan({ availableQuantity: 44, availableValue: '9,000.5 USD', inProgressQuantity: 12.5, inProgressValue: 'USD 2,500' })] }) });
    assert.deepEqual(valued.outputs.balances[0].positions[0], { security: { symbol: 'SYNW', name: 'Synthetic Widgets Ltd' }, quantity: '56.5000', price: '200.0000', value: '11500.50' });
  });

  test('units held with no price fail the account and send no balance; an amount in another currency fails it too', async () => {
    for (const data of [
      { companyStockPrice: '0 USD', portfolioData: [plan({ availableQuantity: 44, availableValue: '0 USD', inProgressQuantity: 12.5, inProgressValue: '0 USD' })] },
      { companyStockPrice: 'n/a', portfolioData: [plan({ availableQuantity: 56.5 })] },
      { portfolioData: [plan({ availableQuantity: 56.5, availableValue: '11,887.60 USD' })] },
    ]) {
      const report = await run(NAME, { respond: summary(data) });
      assert.equal(report.result.outcome, 'partial', JSON.stringify(data));
      assert.deepEqual(report.result.accounts, [{ account_id: '70004417', reason: 'Morgan Stanley at Work gave no price for the units you hold, so no balance was sent' }]);
      assert.equal(report.outputs.balances, undefined, 'no zero balance');
      assert.equal(report.outputs.investments.length, 3, 'its rows still go');
    }
    // Holding nothing at no price is a balance of nothing.
    const none = await run(NAME, { respond: (m, url, body) => summary({ companyStockPrice: '0 USD', portfolioData: [] })(m, url, body) || on('POST', '/graphql', () => json({ data: { transactions: { completed: [] } } }))(m, url, body) });
    assert.deepEqual([none.result.outcome, none.outputs.balances[0].positions[0].quantity, none.outputs.balances[0].positions[0].value], ['complete', '0.0000', '0.00']);
    const euros = await run(NAME, { respond: summary({ companyStockPrice: '210.40 EUR', portfolioData: [plan({ availableQuantity: 56.5 })] }) });
    assert.deepEqual(euros.result.accounts, [{ account_id: '70004417', reason: "Morgan Stanley at Work gave an amount in EUR, not in the account's USD: its amounts are left out" }]);
    assert.equal(euros.outputs.balances, undefined);
    const fmv = await run(NAME, { respond: on('GET', '/sw-ptpapi/v1/bsots/bsot-SYN-2', () => json({ fmv: 'CAD 201.50' })) });
    assert.match(fmv.result.accounts[0].reason, /an amount in CAD, not in the account's USD/);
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

  test('the client id comes from the page, once its app drew it, or the run asks for the summary page', async () => {
    const none = await run(NAME, { html: '<html><a href="/x">no plan</a></html>' });
    assert.deepEqual([none.result.outcome, none.result.reason], ['failed', 'open the NetBenefits stock plan summary page, so your plan can be found, then run again']);
    assert.deepEqual(none.requests, []);
    const employer = await run(NAME, { html: '<a href="/y?employer=81000425">' });
    assert.equal(employer.result.outcome, 'complete');
    // Links the page's app draws after the page loaded (the run's tab is a fresh load): the run waits for them.
    const drawn = await run(NAME, { html: ['<html><div id="app"></div></html>', '<html><div id="app"></div></html>', '<a href="/mybenefitsww/stockplans/grants?client=81000425">'] });
    assert.equal(drawn.result.outcome, 'complete');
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
