// Il Conto extension: the morganstanley tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/morganstanley.js'];
const HOST = { hostname: 'atwork.morganstanley.com', pathname: '/solium/servlet/ui/dashboard' };
const plain = (v) => JSON.parse(JSON.stringify(v));
const day = (s) => String(s).slice(0, 10);

// releases: [pk, ref, date, qty, fmv, grantNumber, grantDate, grantFmv, sold]
const RELEASES = [
  [11, 'RX1', '2019-04-15', 100, 180.5, 'RS100', '2017-04-01', 90.25, null],
  [12, 'RX2', '2020-10-15', 50, 3200, 'RS200', '2018-04-01', 1500, null],
  [13, 'RX3', '2021-04-15', 40, 3300, 'RS200', '2018-04-01', 1500, { qty: 10, gross: 33000, fees: 5, taxes: 30000 }],
];

function ms(over = {}) {
  const releases = over.releases || RELEASES;
  const held = over.held ?? (releases.reduce((t, r) => t + r[3] - (r[8] ? r[8].qty : 0), 0));
  const responses = (url, opts) => {
    const u = new URL(url, 'https://atwork.morganstanley.com');
    const auth = (opts.headers || {}).Authorization;
    if (over.expired) return { status: 401, body: {} };
    if (u.pathname === '/graphql') {
      if (auth !== 'Bearer G') return { status: 401, body: {} };
      const { variables } = JSON.parse(opts.body);
      const page = variables.pageIndex === 0 ? releases.slice(0, 2) : releases.slice(2);
      return { body: { data: { transactions: { completed: page.map(([pk, ref, d, q]) => ({ txApiType: 'BSOT', referenceNumber: ref, transactionDate: d, quantity: String(q), symbol: 'AMZN', bsotPK: String(pk), releaseType: 'EXTERNAL', bsotMethod: 'SELL_FOR_TXS', status: 'COMPLETE', awardTypeOrPlanNames: 'Share Units (RSU)' })), page: { nextIndex: variables.pageIndex === 0 ? 1 : null } } } } };
    }
    let m = u.pathname.match(/^\/sw-ptpapi\/v1\/bsots\/(\d+)$/);
    if (m) {
      if (auth !== 'Bearer S') return { status: 404, body: 'Not found' };
      const r = releases.find(x => String(x[0]) === m[1]);
      const sold = r[8];
      return { body: { fmv: { amount: String(r[4]), currency: 'USD' }, grants: [{ grantNumber: r[5], grantDate: r[6], marketPriceAtTimeOfGrant: { amount: String(r[7]), currency: 'USD' }, quantity: String(r[3]) }], settlementDate: r[2], summary: { fillAmounts: sold ? [{ fillType: 'SOLD', quantity: String(sold.qty) }, { fillType: 'HELD', quantity: String(r[3] - sold.qty) }] : [{ fillType: 'HELD', quantity: String(r[3]) }], summarySold: { grossProceeds: { amount: String(sold ? sold.gross : 0) }, fees: { amount: String(sold ? sold.fees : 0) }, taxes: { amount: String(sold ? sold.taxes : 0) }, netProceeds: { amount: String(sold ? sold.gross - sold.fees - sold.taxes : 0) } } }, symbolDescription: 'Amazon.com Inc.' } };
    }
    if (u.pathname === '/sw-ptpapi/v1/linkedAccount/portfolio') {
      if (auth !== 'Bearer S') return { status: 404, body: 'Not found' };
      return { body: { accounts: [{ accountPK: '555', companyName: 'Amazon.com Inc.', formattedAccountNumber: 'XXX-XX1234' }] } };
    }
    if (u.pathname === '/rest/participant/v2/portfolio/summary') {
      if (auth !== 'Bearer R') return { status: 200, body: '<!doctype html>' };
      return { body: { data: { companyStockPrice: '$200.00', portfolioData: [{ typeName: 'Amazon.com Inc. Long Share Savings Plan', availableQuantity: held, inProgressQuantity: 0, cashFund: false }] } } };
    }
    if (u.pathname === '/rest/participant/v2/grants') {
      if (auth !== 'Bearer R') return { status: 200, body: '<!doctype html>' };
      return { body: { data: [
        { grantNumber: 'RS100', grantDate: '2017-04-01', quantityGranted: 100, expiredDate: '2027-04-01', awardName: 'Share Units (RSU)' },
        { grantNumber: 'RS200', grantDate: '2018-04-01', quantityGranted: 90, expiredDate: '2028-04-01', awardName: 'Share Units (RSU)' },
      ] } };
    }
    return { status: 404, body: {} };
  };
  const env = loadBank(FILES, { ...HOST, responses });
  env.context.chrome.runtime.sendMessage = (msg, cb) => {
    if (msg.action === 'get-ms-auth') return cb(over.noAuth ? null : { graphql: { Authorization: 'Bearer G', employeeid: 'E' }, sw: { Authorization: 'Bearer S' }, rest: { Authorization: 'Bearer R' } });
    cb(null);
  };
  return { c: env.BE.banks.morganstanley, BE: env.BE };
}
const collect = () => { const lines = []; const fn = (m) => lines.push(m); fn.lines = lines; return fn; };
const inv = (records) => records.filter(r => r._file !== 'grants');
const grants = (records) => records.filter(r => r._file === 'grants');

test('detectBank returns morganstanley', () => {
  assert.equal(loadBank(FILES, HOST).BE.detectBank(), 'morganstanley');
});

test('morganstanley: account from the linked portfolio', async () => {
  const { c } = ms();
  assert.equal(c.csvFormat, 'investment');
  assert.deepEqual(plain((await c.fetchAccounts(() => {})).map(a => [a.id, a.exportKey, a.name, a.currency])), [['555', '555', 'Morgan Stanley at Work Amazon.com Inc. …1234', 'USD']]);
});

test('morganstanley: each release is a transfer_in at FMV with its tranche', async () => {
  const { c } = ms();
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.equal(status['555'], 'complete');
  const vests = inv(records).filter(r => r.activity_type === 'transfer_in');
  assert.deepEqual(plain(vests.map(r => [day(r.date), r.symbol, r.quantity, r.price, r.amount, r.tranche_id, r.canonical_id, r.currency, r.registered_type])), [
    ['2019-04-15', 'AMZN', '100.0000', '180.5000', '18050.00', 'RS100_2019-04-15', 'ms_555_RX1', 'USD', 'none'],
    ['2020-10-15', 'AMZN', '50.0000', '3200.0000', '160000.00', 'RS200_2020-10-15', 'ms_555_RX2', 'USD', 'none'],
    ['2021-04-15', 'AMZN', '40.0000', '3300.0000', '132000.00', 'RS200_2021-04-15', 'ms_555_RX3', 'USD', 'none'],
  ]);
  assert.match(vests[0].memo, /RSU vest, grant RS100/);
});

test('morganstanley: shares sold to cover become a sell and the tax a cash_withdrawal', async () => {
  const { c } = ms();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  const sell = inv(records).find(r => r.activity_type === 'sell');
  assert.deepEqual(plain([day(sell.date), sell.quantity, sell.price, sell.fee, sell.amount, sell.canonical_id]), ['2021-04-15', '10.0000', '3300.0000', '5.00', '32995.00', 'ms_555_RX3_sell']);
  const tax = inv(records).find(r => r.activity_type === 'cash_withdrawal');
  assert.deepEqual(plain([day(tax.date), tax.amount, tax.memo, tax.canonical_id]), ['2021-04-15', '-30000.00', 'tax withheld at vest', 'ms_555_RX3_tax']);
});

test('morganstanley: holding row and units check', async () => {
  const { c, BE } = ms();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  const h = inv(records).filter(r => r.activity_type === 'holding');
  assert.deepEqual(plain(h.map(r => [day(r.date), r.symbol, r.quantity, r.price, r.amount, r.canonical_id])), [[BE.localToday(), 'AMZN', '180.0000', '200.0000', '36000.00', '']]);
  const bad = ms({ held: 999 });
  const a2 = await bad.c.fetchAccounts(() => {});
  const lg = collect();
  const r2 = await bad.c.fetchTransactions(a2, lg, () => {}, {});
  assert.equal(r2.status['555'], 'partial');
  assert.ok(lg.lines.some(l => /units/.test(l)));
});

test('morganstanley: grants file has one released tranche per release', async () => {
  const { c } = ms();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions(accts, () => {}, () => {}, { 555: { from: '2021-01-01', to: null } });
  const g = grants(records);
  assert.deepEqual(plain(g.map(r => [r.grant_id, r.tranche_id, r.plan_type, r.grant_date, r.vest_date, r.units, r.status, r.vested_units, r.grant_fmv, r.currency, r.account_id])), [
    ['RS100', 'RS100_2019-04-15', 'rsu', '2017-04-01', '2019-04-15', '100', 'released', '100', '90.25', 'USD', '555'],
    ['RS200', 'RS200_2020-10-15', 'rsu', '2018-04-01', '2020-10-15', '50', 'released', '50', '1500', 'USD', '555'],
    ['RS200', 'RS200_2021-04-15', 'rsu', '2018-04-01', '2021-04-15', '40', 'released', '40', '1500', 'USD', '555'],
  ]);
  assert.match(g[0].memo, /expires 2027-04-01/);
  // a ranged export trims activity, never the grants file
  assert.deepEqual(plain(inv(records).filter(r => r.activity_type === 'transfer_in').map(r => day(r.date))), ['2021-04-15']);
});

test('morganstanley: missing session headers and an expired session are fatal', async () => {
  await assert.rejects(ms({ noAuth: true }).c.fetchAccounts(() => {}), /Morgan Stanley: open the Morgan Stanley at Work dashboard/);
  await assert.rejects(ms({ expired: true }).c.fetchAccounts(() => {}), /Morgan Stanley: not logged in or session expired/);
});
