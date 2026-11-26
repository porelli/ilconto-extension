// Il Conto extension: the fidelity tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/fidelity.js'];
const HOST = { hostname: 'netbenefitsww.fidelity.com', pathname: '/mybenefitsww/spsnav/navigation/PlanSummary' };
const plain = (v) => JSON.parse(JSON.stringify(v));
const day = (s) => String(s).slice(0, 10);
const CLIENT = '123456789';
const ACCT = 'Z12345678';

// activity rows: [date, type, symbol, quantity, netAmount, price, fee]
const ACTIVITY = [
  ['2022-11-10', 'DIVIDEND RECEIVED', 'FDRXX', 0, 1.20],
  ['2022-11-10', 'NON-RESIDENT TAX DIVIDEND RECEIVED', 'FDRXX', 0, -0.36],
  ['2022-11-10', 'ADJ NON-RESIDENT TAX KKR WITH-HOLDING PR', 'FDRXX', 0, 0.06],
  ['2022-11-10', 'REINVESTMENT REINVEST @ $1.000', 'FDRXX', 0.9, -0.9, 1],
  ['2022-11-22', 'YOU BOUGHT RSU1234', 'AMZN', 20, 0],
  ['2022-11-22', 'YOU BOUGHT RSU5678', 'AMZN', 3, 0],
  ['2022-11-22', 'YOU SOLD VSP12345', 'AMZN', -10, 940, 95, 2.5],
  ['2022-11-22', 'JOURNALED RSU Local 1 Tax', null, 0, -700],
  ['2022-11-22', 'JOURNALED RSU CA Federal Tax', null, 0, -200],
  ['2023-02-01', 'WIRE TRANS FROM BANK WR123', null, 0, 500],
  ['2023-05-23', 'YOU BOUGHT RSU1234 AS OF 05-22-23', 'AMZN', 8, 0],
  ['2023-06-01', 'TRANSFERRED FROM FDRXX TO FYIXX', 'FDRXX', -0.9, 0],
  ['2023-06-01', 'TRANSFERRED TO FYIXX IS LIQUID', 'FYIXX', 0.9, 0],
  ['2023-06-01', 'EXCHANGED TO FYIXX', 'FYIXX', 0, 0],
  ['2024-03-01', 'YOU SOLD AGENCY CROSS EXEC ON MULT EXCHG', 'AMZN', -5, 899, 180, 1],
  ['2024-03-02', 'DIVIDEND RECEIVED', 'FYIXX', 0, 0.5],
  ['2024-03-02', 'ADJ NON-RESIDENT TAX KKR WITH-HOLDING PR', 'FDRXX', 0, 0.02],
];
// RSU history (vest economics): [date, grantId, distributionId, originalQuantity, netQuantity, fmv]
const RSU = [['2022-11-22', 'RS7000001', 'D-2022-11', 20, 10, 94]];
// cash: 0.90 + 940 − 700 − 200 + 500 + 899 + 0.5 + 0.02 = 1440.42, all in the FYIXX core fund
const CORE = 1440.42;
const POS = { AMZN: { q: 16, price: 200, value: 3200, cost: 2080 }, FYIXX: { q: CORE, price: 1, value: CORE } };

const GRANTS = [{
  grantId: 'RSU_AMZNU_RS7000001_04_01_2022_RSU_1', employerGrantId: 'RS7000001', originalGrantId: 'opaque', grantType: 'RSU', grantDate: '2022-04-01T00:00:00', grantPrice: 0,
  distributions: [
    { distributionId: 'D-2022-05', vestingDate: '2022-05-21T00:00:00', vestingQuantity: 5, status: 'DISTRIBUTED', marketValue: 900 }, // vested at MS before the move
    { distributionId: 'D-2022-11', vestingDate: '2022-11-21T00:00:00', vestingQuantity: 20, status: 'DISTRIBUTED', marketValue: 3600 },
    { distributionId: 'D-2022-11b', vestingDate: '2022-11-21T00:00:00', vestingQuantity: 3, status: 'DISTRIBUTED', marketValue: 540 },
    { distributionId: 'D-2023-05', vestingDate: '2023-05-21T00:00:00', vestingQuantity: 8, status: 'DISTRIBUTED', marketValue: 1500 },
    { distributionId: 'D-2027-02', vestingDate: '2027-02-15T00:00:00', vestingQuantity: 12, status: 'PENDING', marketValue: 2400 },
  ],
}];

function fidelity(over = {}) {
  const activity = over.activity || ACTIVITY;
  const responses = (url, opts) => {
    const u = new URL(url, 'https://netbenefitsww.fidelity.com');
    if (over.expired) return { status: 200, body: '<!DOCTYPE html><html>Log In to Fidelity NetBenefits</html>' };
    const p = u.pathname;
    if (p === `/mybenefitsww/spsplanservices/stockplans/relationships/clients/${CLIENT}/grant-summary`) return { body: { accounts: [{ accountNumber: ACCT }], fvaPlanIdTypes: [{ planIds: ['AMZNU'], planType: 'RSU' }], participantType: 'OUS', stockQuote: { symbol: 'AMZN', price: 200 } } };
    if (p === `/mybenefitsww/spsplanservices/stockplans/relationships/clients/${CLIENT}/plans`) {
      const b = JSON.parse(opts.body);
      if (b.userDetails.brokerageAccount.authorizedAccount !== false) return { body: { errors: [{ code: 'F-NBSPS' }] } };
      return { body: { plans: [{ grants: over.grants || GRANTS }] } };
    }
    if (p === '/mybenefitsww/spshistoryservices/activities/transactions') {
      const f = u.searchParams.get('fromDate'), t = u.searchParams.get('toDate');
      return { body: { transactionList: activity.filter(r => r[0] >= f && r[0] <= t).map(([d, type, sym, q, net, price, fee]) => ({ transactionDate: d + 'T05:00:00Z', transactionType: type, description: type, symbol: sym || null, quantity: String(q), netAmount: net, currency: 'USD', transactionDetail: { pricePerShare: price == null ? null : String(price), fees: fee == null ? null : String(fee) } })) } };
    }
    if (p === '/mybenefitsww/stockplans/api/txntoken') return { body: { txnTokenValue: 'TOK', success: true } };
    if (p === `/mybenefitsww/stockplans/api/account/${ACCT}/transactions/view`) {
      if ((opts.headers || {}).txntoken !== 'TOK') return { body: { data: { description: 'error' } } };
      const f = u.searchParams.get('fromDate'), t = u.searchParams.get('toDate');
      const rows = (over.rsu || RSU).filter(r => (!f || r[0] >= f) && (!t || r[0] <= t));
      return { body: { data: { transactions: rows.map(([d, g, dist, orig, net, fmv]) => ({ transactionDate: Date.parse(d + 'T05:00:00Z') / 1000, transactionType: 'AWDDST', grantId: g, distributionId: dist, originalQuantity: orig, netQuantity: net, fmvPrice: String(fmv) })) } } };
    }
    if (p === '/mybenefitsww/spsaccounts/api/position') return { body: { position: Object.entries(over.pos || POS).map(([sym, v]) => ({ symbolValue: sym, secDesc: sym === 'AMZN' ? 'AMAZON.COM INC' : 'FID TREASURY ONLY MMKT FUND', quantity: String(v.q), assetPositionBalance: { closingPrice: { value: v.price }, closingMktValue: { value: v.value }, totalCostBasis: { value: v.cost || 0 } } })) } };
    if (p === '/mybenefitsww/spsaccounts/api/account-balance') return { body: { accountNumber: ACCT, assetCurrencyBalance: { currency: 'USD', coreBalance: { value: over.core ?? CORE } } } };
    return { status: 404, body: {} };
  };
  const env = loadBank(FILES, { ...HOST, responses });
  env.context.document.documentElement = { outerHTML: `<a href="/x?client=${CLIENT}">` };
  return { c: env.BE.banks.fidelity, BE: env.BE, calls: env.calls };
}
const collect = () => { const lines = []; const fn = (m) => lines.push(m); fn.lines = lines; return fn; };
const inv = (records) => records.filter(r => r._file !== 'grants');
const grants = (records) => records.filter(r => r._file === 'grants');
const run = async (over, ranges = {}) => { const f = fidelity(over); const accts = await f.c.fetchAccounts(() => {}); const lg = collect(); const res = await f.c.fetchTransactions(accts, lg, () => {}, ranges); return { ...res, lg, f }; };

test('detectBank returns fidelity', () => {
  assert.equal(loadBank(FILES, HOST).BE.detectBank(), 'fidelity');
});

test('fidelity: account from grant-summary', async () => {
  const { c } = fidelity();
  assert.equal(c.csvFormat, 'investment');
  assert.deepEqual(plain((await c.fetchAccounts(() => {})).map(a => [a.id, a.exportKey, a.name, a.currency])), [[ACCT, ACCT, 'Fidelity Stock Plan …5678', 'USD']]);
});

test('fidelity: vests are transfer_in at FMV with their tranche; unmatched vests say so', async () => {
  const { records } = await run();
  const vests = inv(records).filter(r => r.activity_type === 'transfer_in');
  assert.deepEqual(plain(vests.map(r => [day(r.date), r.symbol, r.quantity, r.price, r.amount, r.tranche_id])), [
    ['2022-11-22', 'AMZN', '20.0000', '94.0000', '1880.00', 'RS7000001:D-2022-11'],
    ['2022-11-22', 'AMZN', '3.0000', '94.0000', '282.00', 'RS7000001:D-2022-11b'],
    ['2023-05-23', 'AMZN', '8.0000', '', '', 'RS7000001:D-2023-05'],
  ]);
  assert.match(vests[0].memo, /RSU vest, grant RS7000001/);
  assert.match(vests[1].memo, /FMV from the same day's vest/);
  assert.match(vests[2].memo, /FMV not available/);
});

// The findings of 2026-11-25 (Il Conto's note, sections 2 and 7): one
// distribution releasing shares of two grants, on synthetic grants.
test('fidelity: one distribution in two grants gives a tranche of each, and each vest names its grant', async () => {
  const shared = [
    GRANTS[0],
    { grantId: 'RSU_AMZNU_RS8000002_04_01_2022_RSU_1', employerGrantId: 'RS8000002', grantType: 'RSU', grantDate: '2022-04-01T00:00:00', grantPrice: 0,
      distributions: [{ distributionId: 'D-2022-11', vestingDate: '2022-11-21T00:00:00', vestingQuantity: 4, status: 'DISTRIBUTED' }] },
    // only in the RSU history's name: no plan grant holds its distribution
    { grantId: 'PSU_X', grantType: 'PSU', grantDate: '2022-04-01T00:00:00', distributions: [] },
  ];
  const activity = [...ACTIVITY, ['2022-11-22', 'YOU BOUGHT RSU8000002', 'AMZN', 4, 0], ['2022-11-23', 'YOU BOUGHT RSU9', 'AMZN', 6, 0], ['2022-11-23', 'YOU BOUGHT RSU9', 'AMZN', 7, 0]];
  const rsu = [...RSU, ['2022-11-22', 'RS8000002', 'D-2022-11', 4, 2, 94], ['2022-11-23', 'PSU nine', 'D-9', 6, 3, 94], ['2022-11-23', 'other', 'D-2022-11', 7, 3, 94]];
  const { records } = await run({ grants: shared, activity, rsu, pos: { ...POS, AMZN: { ...POS.AMZN, q: 33 } } });
  const vests = inv(records).filter(r => r.activity_type === 'transfer_in');
  assert.deepEqual(plain(vests.map(r => [r.quantity, r.tranche_id])), [
    ['20.0000', 'RS7000001:D-2022-11'], ['3.0000', 'RS7000001:D-2022-11b'], ['4.0000', 'RS8000002:D-2022-11'],
    // a grant the grants file doesn't have: the tranche alone
    ['6.0000', 'D-9'], ['7.0000', 'D-2022-11'], ['8.0000', 'RS7000001:D-2023-05'],
  ]);
  const g = grants(records).filter(r => r.tranche_id === 'D-2022-11');
  assert.deepEqual(plain(g.map(r => [r.grant_id, r.tranche_id, r.units])), [['RS7000001', 'D-2022-11', '20'], ['RS8000002', 'D-2022-11', '4']]);
});

test('fidelity: sell to cover, tax journals, sales and the wire', async () => {
  const { records } = await run();
  const rows = inv(records).filter(r => !['transfer_in', 'holding'].includes(r.activity_type) && !/X{2}$/.test(r.symbol));
  const pick = (t) => rows.filter(r => r.activity_type === t).map(r => [day(r.date), r.symbol, r.quantity, r.price, r.fee, r.amount, r.memo]);
  assert.deepEqual(plain(pick('sell').filter(r => r[1] === 'AMZN')), [
    ['2022-11-22', 'AMZN', '10.0000', '95.0000', '2.50', '940.00', 'sold at vest to cover tax'],
    ['2024-03-01', 'AMZN', '5.0000', '180.0000', '1.00', '899.00', ''],
  ]);
  assert.deepEqual(plain(pick('cash_withdrawal')), [
    ['2022-11-22', '', '', '', '', '-700.00', 'tax withheld at vest (local)'],
    ['2022-11-22', '', '', '', '', '-200.00', 'tax withheld at vest (CA federal)'],
  ]);
  assert.deepEqual(plain(pick('cash_deposit').map(r => [r[0], r[5]])), [['2023-02-01', '500.00']]);
});

test('fidelity: the core money-market fund is cash: dividends are interest, reinvestments and switches are not rows', async () => {
  const { records } = await run();
  assert.equal(inv(records).filter(r => /^(FDRXX|FYIXX)$/.test(r.symbol)).length, 0);
  const interest = inv(records).filter(r => r.activity_type === 'interest');
  assert.deepEqual(plain(interest.map(r => [day(r.date), r.amount, r.withholding, r.security_name, r.memo])), [
    ['2022-11-10', '0.90', '0.30', '', 'dividend of the core money market fund FDRXX'],
    ['2024-03-02', '0.50', '', '', 'dividend of the core money market fund FYIXX'],
  ]);
  const refund = inv(records).filter(r => r.activity_type === 'cash_tax_refund');
  assert.deepEqual(plain(refund.map(r => [day(r.date), r.amount, r.memo])), [['2024-03-02', '0.02', 'US withholding adjustment']]);
});

test('fidelity: holdings without the cash fund, cash reconciles to the core balance', async () => {
  const { records, status, lg, f } = await run();
  const h = inv(records).filter(r => r.activity_type === 'holding');
  assert.deepEqual(plain(h.map(r => [r.symbol, r.quantity, r.price, r.amount])), [['AMZN', '16.0000', '200.0000', '3200.00']]);
  assert.equal(f.BE.localToday(), day(h[0].date));
  const cashRows = inv(records).filter(r => r.activity_type.startsWith('cash_'));
  assert.equal(cashRows[cashRows.length - 1].balance, '1440.42');
  assert.ok(cashRows.slice(0, -1).every(r => r.balance === ''));
  assert.equal(status[ACCT], 'partial'); // only because one vest has no FMV
  assert.ok(!lg.lines.some(l => /doesn't explain all of the cash/.test(l)));
  assert.ok(lg.lines.some(l => /cost basis/.test(l)));
});

test('fidelity: cash that the activity does not explain marks partial', async () => {
  const { status, lg } = await run({ core: 2000, pos: { ...POS, FYIXX: { q: 2000, price: 1, value: 2000 } } });
  assert.equal(status[ACCT], 'partial');
  assert.ok(lg.lines.some(l => /doesn't explain all of the cash/.test(l)));
});

test('fidelity: units that do not match the position mark partial', async () => {
  const { status, lg } = await run({ pos: { ...POS, AMZN: { ...POS.AMZN, q: 99 } } });
  assert.equal(status[ACCT], 'partial');
  assert.ok(lg.lines.some(l => /units/.test(l)));
});

test('fidelity: grants file — released and future tranches, pre-move tranche left out', async () => {
  const { records } = await run({}, { [ACCT]: { from: '2024-01-01', to: null } });
  const g = grants(records);
  assert.deepEqual(plain(g.map(r => [r.grant_id, r.tranche_id, r.plan_type, r.grant_date, r.vest_date, r.units, r.status, r.vested_units, r.symbol, r.currency])), [
    ['RS7000001', 'D-2022-11', 'rsu', '2022-04-01', '2022-11-21', '20', 'released', '20', 'AMZN', 'USD'],
    ['RS7000001', 'D-2022-11b', 'rsu', '2022-04-01', '2022-11-21', '3', 'released', '3', 'AMZN', 'USD'],
    ['RS7000001', 'D-2023-05', 'rsu', '2022-04-01', '2023-05-21', '8', 'released', '8', 'AMZN', 'USD'],
    ['RS7000001', 'D-2027-02', 'rsu', '2022-04-01', '2027-02-15', '12', 'unvested', '', 'AMZN', 'USD'],
  ]);
  assert.match(g[3].memo, /current value 2400/);
  assert.match(g[0].memo, /Fidelity grant RSU_AMZNU_RS7000001/);
});

test('fidelity: ids are stable and unique', async () => {
  const a = (await run()).records.filter(r => r._file !== 'grants' && r.canonical_id).map(r => r.canonical_id);
  const b = (await run()).records.filter(r => r._file !== 'grants' && r.canonical_id).map(r => r.canonical_id);
  assert.deepEqual(plain(a), plain(b));
  assert.equal(new Set(a).size, a.length);
});

test('fidelity: an expired session is fatal', async () => {
  await assert.rejects(fidelity({ expired: true }).c.fetchAccounts(() => {}), /Fidelity: not logged in or session expired/);
});
