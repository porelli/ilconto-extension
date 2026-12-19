// SPDX-License-Identifier: AGPL-3.0-or-later
// The Bitstamp adapter (adapters/bitstamp) beyond its synthetic run: its
// transactions export, card purchases from the web history, Bitstamp's
// security check and throttling, and the session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { ADAPTERS, json, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'bitstamp');
const EXPORT = '/account/transactions/csv/export/';
const HISTORY = '/api-internal/users/me/history-transactions/';
const BALANCES = '/api-internal/users/me/balances/';
const HEADER = 'ID,Account,Type,Subtype,Datetime,Amount,Amount currency,Value,Value currency,Rate,Rate currency,Fee,Fee currency,Order ID';
const on = (pathname, answer) => (method, url) => (url.pathname === pathname ? answer(url) : undefined);
const csv = (...rows) => text([HEADER, ...rows].join('\r\n'), 200, 'text/csv');
const check = { ...text('<!doctype html><title>Security</title>', 200, 'text/html'), url: 'https://www.bitstamp.net/security/request-token/' };
const net = (report) => {
  const n = {};
  const add = (c, v) => { n[c] = Number(((n[c] || 0) + v).toFixed(8)); };
  for (const i of report.outputs.investments ?? []) {
    const l = i.investment;
    if (['buy', 'transfer_in'].includes(l.kind)) add(l.security.symbol, Number(l.quantity));
    if (['sell', 'transfer_out'].includes(l.kind)) add(l.security.symbol, -Number(l.quantity));
    if (l.kind === 'conversion') { add(l.security.symbol, -Number(l.quantity)); add(l.target.symbol, Number(l.target_quantity)); }
    add(i.currency, Number(i.amount));
  }
  for (const t of report.outputs.transactions ?? []) add(t.currency, Number(t.amount));
  return n;
};

test('the synthetic run adds up to its balances: fees in their own currency, conversions, card purchases net of their fee', async () => {
  const report = await runAdapter(DIR);
  assert.equal(report.result.outcome, 'complete');
  const n = net(report);
  const held = Object.fromEntries(report.outputs.balances[0].positions.map((p) => [p.security.symbol, Number(p.quantity)]));
  for (const code of ['BTC', 'XRP', 'FLR']) assert.equal(n[code], held[code], code);
  assert.equal(n.EUR, Number(report.outputs.balances[0].amount));
  // Then the cash of each currency on its own: the account's, and the USD a trade priced in USD changed.
  assert.deepEqual(report.outputs.balances.slice(1).map((b) => [b.currency, b.amount, b.positions]), [['EUR', '308.50', undefined], ['USD', '10.00', undefined]]);
  assert.equal(n.USD, 10);
  // The web history's other rows are the export's: only its card purchases are read.
  assert.equal(report.outputs.investments.filter((i) => i.date === '2026-01-20').length, 0);
});

test('every request is a GET with the page cookies: the export once, the web history in windows of at most 90 days', async () => {
  const seen = [];
  await runAdapter(DIR, { answer: (method, url, body, headers) => { seen.push({ method, url, headers }); } });
  assert.ok(seen.every((s) => s.method === 'GET' && s.headers.authorization === undefined));
  const exp = seen.filter((s) => s.url.pathname === EXPORT);
  assert.equal(exp.length, 1);
  assert.equal(exp[0].url.searchParams.get('fromDate'), '2026-01-01');
  assert.equal(exp[0].url.searchParams.get('withdrawal'), 'true');
  const windows = seen.filter((s) => s.url.pathname === HISTORY).map((s) => [s.url.searchParams.get('from_date'), s.url.searchParams.get('to_date')]);
  assert.equal(windows.length, 4);
  for (const [from, to] of windows) assert.ok((Date.parse(to) - Date.parse(from)) / 864e5 < 90);
});

test("without a last import it reads from Bitstamp's start", async () => {
  const froms = [];
  await runAdapter(DIR, { since: undefined, answer: (m, url) => { if (url.pathname === EXPORT) { froms.push(url.searchParams.get('fromDate')); return csv(); } if (url.pathname === HISTORY) return json({ data: [] }); return undefined; } });
  assert.deepEqual(froms, ['2011-08-01']);
});

test("Bitstamp's security check: on the export the run asks to confirm; on the card purchases it keeps the export", async () => {
  const start = await runAdapter(DIR, { answer: on(EXPORT, () => check) });
  assert.equal(start.result.outcome, 'signed_out');
  assert.match(start.result.reason, /confirm it's you/);
  const cards = await runAdapter(DIR, { answer: (m, url) => (url.pathname === HISTORY && url.searchParams.get('from_date') === '2026-01-01' ? check : undefined) });
  assert.equal(cards.result.outcome, 'partial');
  assert.match(cards.result.accounts[0].reason, /confirm it's you.*card purchases were read to 2026-02-23 only/);
  assert.equal(cards.outputs.transactions.filter((t) => t.sub_type === 'card').length, 0);
  assert.ok(cards.outputs.investments.length > 0);
  const balances = await runAdapter(DIR, { answer: on(BALANCES, () => check) });
  assert.equal(balances.result.outcome, 'signed_out');
});

test('throttled: a page instead of the export ends the run, instead of the history it keeps the rest', async () => {
  const page = text('<!doctype html><title>Just a moment</title>', 200, 'text/html');
  const exp = await runAdapter(DIR, { answer: on(EXPORT, () => page) });
  assert.equal(exp.result.outcome, 'signed_out');
  assert.match(exp.result.reason, /instead of its export: sign in again/);
  const hist = await runAdapter(DIR, { answer: (m, url) => (url.pathname === HISTORY ? page : undefined) });
  assert.equal(hist.result.outcome, 'partial');
  assert.match(hist.result.accounts[0].reason, /stopped answering at 2026-11-20: run it again later for the older card purchases/);
  const bal = await runAdapter(DIR, { answer: on(BALANCES, () => page) });
  assert.equal(bal.result.outcome, 'signed_out');
});

test('a refused session ends the run signed out; another failure fails it', async () => {
  for (const status of [401, 403]) {
    assert.equal((await runAdapter(DIR, { answer: on(BALANCES, () => json({}, status)) })).result.outcome, 'signed_out');
    assert.equal((await runAdapter(DIR, { answer: on(EXPORT, () => json({}, status)) })).result.outcome, 'signed_out');
  }
  assert.equal((await runAdapter(DIR, { answer: on(BALANCES, () => text('oops', 500)) })).result.outcome, 'failed');
  assert.equal((await runAdapter(DIR, { answer: on(EXPORT, () => text('oops', 500)) })).result.outcome, 'failed');
  assert.equal((await runAdapter(DIR, { answer: on(BALANCES, () => text('{nope')) })).result.outcome, 'failed');
});

test('export rows: a sale for another crypto asset, quoted cells, fees in the asset on a sale and a transfer, kinds read by amount', async () => {
  const rows = csv(
    '2001,Main Account,Market,Sell,2026-06-01T10:00:00Z,50,XRP,0.005,BTC,0.0001,BTC,0.00001,BTC,1',
    '2002,"Main, Account",Market,Sell,2026-06-02T10:00:00Z,0.001,BTC,60,EUR,60000,EUR,0.000002,BTC,2',
    '2003,Main Account,Withdrawal,,2026-06-03T10:00:00Z,0.01,BTC,,,,,0.0005,BTC,',
    '2004,Main Account,Deposit,,2026-06-04T10:00:00Z,1,ETH,,,,,0.01,ETH,',
    '2005,Main Account,Earn,"Reward ""weekly""",2026-06-05T10:00:00Z,0.2,ETH,,,,,,,',
    '2006,Main Account,Market,Buy,2026-06-06T10:00:00Z,10,XRP,0.001,BTC,0.0001,BTC,0.00001,XRP,3',
    '2007,Main Account,Deposit,,2025-12-31T10:00:00Z,5,EUR,,,,,,,',
  );
  const report = await runAdapter(DIR, { answer: (m, url) => (url.pathname === EXPORT ? rows : url.pathname === HISTORY ? json({ data: [] }) : undefined) });
  const lines = Object.fromEntries(report.outputs.investments.map((i) => [i.canonical_id, [i.activity_type, i.investment.quantity, i.investment.security?.symbol, i.investment.target_quantity ?? null, i.investment.target?.symbol ?? null, i.amount]]));
  assert.deepEqual(lines, {
    bitstamp_2001: ['conversion', '50', 'XRP', '0.00499', 'BTC', '0.00'],
    bitstamp_2002: ['sell', '0.001002', 'BTC', null, null, '60.00'],
    bitstamp_2003: ['transfer_out', '0.0105', 'BTC', null, null, '0.00'],
    bitstamp_2004: ['transfer_in', '0.99', 'ETH', null, null, '0.00'],
    bitstamp_2005: ['transfer_in', '0.2', 'ETH', null, null, '0.00'],
    bitstamp_2006: ['conversion', '0.001', 'BTC', '9.99999', 'XRP', '0.00'],
  });
  assert.equal(report.outputs.transactions, undefined, 'a row before the last import is left out');
  assert.ok(report.logs.some((l) => /read by their amount only: Earn\/Reward "weekly"/.test(typeof l === 'string' ? l : l.message)));
});

test('card purchases: with a fee in another currency or none, and a zero balance', async () => {
  const card = (amount, fee, at) => ({ type: 'Crypto currency purchase', timestamp: String(Math.floor(Date.parse(at) / 1000)), amount, fee, tradeAccount: 'Main Account' });
  const report = await runAdapter(DIR, {
    answer: (m, url) => {
      if (url.pathname === EXPORT) return csv();
      if (url.pathname === HISTORY) return json({ data: url.searchParams.get('from_date') === '2026-08-23' ? [card('20.00 USD', '1.00 EUR', '2026-09-01T00:00:00Z'), card('30.00 EUR', null, '2026-09-02T00:00:00Z')] : [] });
      if (url.pathname === BALANCES) return json({ data: { total: [{ code: 'BTC', balance: '0', isCrypto: true, value: '0' }] } });
      return undefined;
    },
  });
  assert.deepEqual(report.outputs.transactions.map((t) => [t.amount, t.currency, t.description]), [['20.00', 'USD', 'Card purchase'], ['-1.00', 'EUR', 'Card purchase fee'], ['30.00', 'EUR', 'Card purchase']]);
  assert.deepEqual(report.outputs.balances[0].positions, []);
  assert.equal(report.outputs.balances[0].amount, '0.00');
  const none = await runAdapter(DIR, { answer: (m, url) => (url.pathname === BALANCES ? json({}) : url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? json({}) : undefined) });
  assert.equal(none.result.outcome, 'complete');
});

test('a full run sends where the account starts, at 0 the day before its first row; a later, cut or empty one, none', async () => {
  const rows = () => csv('3001,Main Account,Deposit,,2017-03-02T08:00:00Z,100.00,EUR,,,,,,,', '3002,Main Account,Market,Buy,2017-03-01T09:00:00Z,0.01,BTC,10.00,EUR,1000.00,EUR,,,1');
  const answer = (cards) => (m, url) => (url.pathname === EXPORT ? rows() : url.pathname === HISTORY ? cards(url) : undefined);
  const full = await runAdapter(DIR, { since: undefined, answer: answer(() => json({ data: [] })) });
  assert.equal(full.result.outcome, 'complete');
  assert.deepEqual(full.outputs.balances.filter((b) => b.opening).map((b) => [b.date, b.amount, b.currency]), [['2017-02-28', '0.00', 'EUR']]);
  const later = await runAdapter(DIR, { since: '2017-01-01', answer: answer(() => json({ data: [] })) });
  assert.ok(!later.outputs.balances.some((b) => b.opening));
  const cut = await runAdapter(DIR, { since: undefined, answer: answer((url) => (url.searchParams.get('to_date') < '2026-01-01' ? check : json({ data: [] }))) });
  assert.equal(cut.result.outcome, 'partial');
  assert.ok(!cut.outputs.balances.some((b) => b.opening));
  const empty = await runAdapter(DIR, { since: undefined, answer: (m, url) => (url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? json({ data: [] }) : undefined) });
  assert.ok(!empty.outputs.balances.some((b) => b.opening));
});

const OHLC = '/api/v2/ohlc/eurusd/';
const closes = (...pairs) => json({ data: { pair: 'EUR/USD', ohlc: pairs.map(([on, close]) => ({ timestamp: String(Date.parse(`${on}T00:00:00Z`) / 1000), close })) } });
const priced = (rates, since) => async (rows) => {
  const asked = [];
  const report = await runAdapter(DIR, {
    ...(since ? { since } : {}),
    answer: (m, url) => {
      if (url.pathname === EXPORT) return csv(...rows);
      if (url.pathname === HISTORY) return json({ data: [] });
      if (url.pathname === OHLC) { asked.push([url.searchParams.get('start'), url.searchParams.get('end')]); return rates(url); }
      return undefined;
    },
  });
  return { report, asked };
};
const records = (report) => [...(report.outputs.investments ?? []), ...(report.outputs.transactions ?? [])].map((r) => [r.canonical_id, r.activity_type, r.amount, r.currency, r.investment?.price ?? null, r.investment?.fee ?? null]);

test("trades priced in USD: in EUR at Bitstamp's close of their day (or the latest of the week before), with the exchange as two cash rows", async () => {
  const { report, asked } = await priced(() => closes(['2026-06-01', '1.25'], ['2026-06-05', '1.1']))([
    '4001,Main Account,Market,Buy,2026-06-01T10:00:00Z,0.01,BTC,500.00,USD,50000.00,USD,1.25,USD,1',
    '4002,Main Account,Market,Sell,2026-06-08T10:00:00Z,0.005,BTC,275.00,USD,55000.00,USD,0.00001,BTC,2',
    '4003,Main Account,Market,Sell,2026-06-09T10:00:00Z,100.00,EUR,110.00,USD,1.1,USD,0.50,USD,3',
    '4004,Main Account,Market,Buy,2026-06-09T11:00:00Z,20.00,USD,18.00,EUR,0.9,EUR,0.10,USD,4',
  ]);
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(records(report), [
    ['bitstamp_4001', 'buy', '-401.00', 'EUR', '40000', '1.00'],
    ['bitstamp_4002', 'sell', '250.00', 'EUR', '50000', '0.00'],
    ['bitstamp_4001_USD', 'currency_exchange', '-501.25', 'USD', null, null],
    ['bitstamp_4001_EUR', 'currency_exchange', '401.00', 'EUR', null, null],
    ['bitstamp_4002_USD', 'currency_exchange', '275.00', 'USD', null, null],
    ['bitstamp_4002_EUR', 'currency_exchange', '-250.00', 'EUR', null, null],
    ['bitstamp_4003_EUR', 'currency_exchange', '-100.00', 'EUR', null, null],
    ['bitstamp_4003_USD', 'currency_exchange', '109.50', 'USD', null, null],
    ['bitstamp_4004_USD', 'currency_exchange', '19.90', 'USD', null, null],
    ['bitstamp_4004_EUR', 'currency_exchange', '-18.00', 'EUR', null, null],
  ]);
  const said = Object.fromEntries((report.outputs.transactions ?? []).map((t) => [t.canonical_id, t.description]));
  assert.equal(said.bitstamp_4002_EUR, "Currency exchange for the BTC trade: 250.00 EUR to 275.00 USD, at Bitstamp's EUR/USD close of 1.1 that day");
  assert.equal(said.bitstamp_4003_USD, 'Currency exchange: sold 100.00 EUR for 110.00 USD (fee 0.50 USD)');
  // Once, from a week before the first such trade to the last.
  assert.deepEqual(asked, [[String(Date.parse('2026-05-26T00:00:00Z') / 1000), String(Date.parse('2026-06-08T00:00:00Z') / 1000)]]);
});

test('without a rate for their day the trades priced in USD are sent in USD, and the run says why', async () => {
  const row = '4101,Main Account,Market,Buy,2026-06-20T10:00:00Z,0.01,BTC,500.00,USD,50000.00,USD,,,1';
  const far = await priced(() => closes(['2026-06-01', '1.25']))([row]);
  assert.equal(far.report.result.outcome, 'partial');
  assert.match(far.report.result.accounts[0].reason, /no EUR rate for USD on 2026-06-20: those trades were sent in their own currency/);
  assert.deepEqual(records(far.report), [['bitstamp_4101', 'buy', '-500.00', 'USD', '50000.00', '0.00']]);
  // Refused, a page, not JSON, or no closes at all.
  for (const answer of [() => text('oops', 500), () => text('<!doctype html><title>Just a moment</title>', 200, 'text/html'), () => text('{nope'), () => json({})]) {
    const none = await priced(answer)([row]);
    assert.equal(none.report.result.outcome, 'partial');
    assert.match(none.report.result.accounts[0].reason, /didn't give its EUR\/USD rates: its trades priced in USD were sent in USD/);
    assert.deepEqual(records(none.report), [['bitstamp_4101', 'buy', '-500.00', 'USD', '50000.00', '0.00']]);
  }
});

test('rates over more than 1000 days are read 1000 days at a time', async () => {
  const { asked } = await priced(() => closes(['2023-01-01', '1.05'], ['2026-06-01', '1.25']), '2023-01-01')([
    '4201,Main Account,Market,Buy,2023-01-01T10:00:00Z,0.01,BTC,200.00,USD,20000.00,USD,,,1',
    '4202,Main Account,Market,Buy,2026-06-01T10:00:00Z,0.01,BTC,500.00,USD,50000.00,USD,,,2',
  ]);
  assert.equal(asked.length, 2);
  assert.equal(Number(asked[1][0]) - Number(asked[0][0]), 1000 * 86400);
  assert.equal(Number(asked[0][1]) + 86400, Number(asked[1][0]));
});
