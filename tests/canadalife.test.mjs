// Il Conto extension: the canadalife tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/canadalife.js'];
const HOST = { hostname: 'my.canadalife.com', pathname: '/s/savings/your-portfolio' };
const plain = (v) => JSON.parse(JSON.stringify(v));
const C = 'MclawGrsaActivityPlansController';

const PLANS = [
  { EnglishShortName: 'RRSP', LongNameEnglish: 'REGISTERED RETIREMENT SAVINGS PLAN', agreementId: 'agrRRSP', EnrollmentDate: '2024-08-17T00:00:00', StatusCode: 'A' },
  { EnglishShortName: 'DPSP', LongNameEnglish: 'DEFERRED PROFIT SHARING PLAN', agreementId: 'agrDPSP', EnrollmentDate: '2024-08-17T00:00:00', StatusCode: 'A' },
  { EnglishShortName: 'OLD', LongNameEnglish: 'CLOSED PLAN', agreementId: 'agrOLD', EnrollmentDate: '2020-01-01T00:00:00', StatusCode: 'T' },
];

// Activities: [date, activity, amount, units, price, vehicle-account]
const ACTS = {
  agrRRSP: [
    ['2024-09-15', 'New contribution', 100, 4.0, 25, 'LifePath 2055-Member'],
    ['2024-09-15', 'New contribution', 50, 2.0, 25, 'LifePath 2055-Member Voluntary'],
    ['2025-01-15', 'New contribution (reversed)', -50, -2.0, 25, 'LifePath 2055-Member Voluntary'],
    ['2025-09-15', 'New contribution', 100, 3.8, 26.3, 'LifePath 2055-Member'],
  ],
  agrDPSP: [['2025-03-01', 'New contribution', 200, 8, 25, 'LifePath 2055-Employer']],
};
const day = (s) => s.slice(0, 10);

function canadalife(over = {}) {
  const calls = [];
  const env = loadBank(FILES, HOST);
  const c = env.BE.banks.canadalife;
  c.pageCall = async (msg) => {
    calls.push(msg);
    if (over.noContext) return { error: 'no-context' };
    const { classname, method, params } = msg;
    if (classname !== C) return { status: 404, body: '' };
    if (method === 'getBasicUserData') return { returnValue: { targetAgreementMap: { adminSystemId: 'ADM' }, isSuccess: true } };
    if (method === 'getPlanSelectionScreenData') return { returnValue: { plansList: PLANS, isSuccess: true } };
    if (method === 'getActivityReportByPlanCode') {
      const { agreementId, startDate, endDate } = params;
      const all = (over.acts || ACTS)[agreementId] || [];
      const before = all.filter(a => a[0] < startDate).reduce((t, a) => t + a[2], 0);
      const inWin = all.filter(a => a[0] >= startDate && a[0] <= endDate);
      const contrib = inWin.reduce((t, a) => t + a[2], 0) + (over.summaryOff && agreementId === 'agrRRSP' ? 1 : 0);
      const opening = before + (over.chainOff && startDate > '2025-01-01' ? 5 : 0);
      return { returnValue: { activityReportMap: { success: true, data: {
        StartDate: startDate + 'T00:00:00', EndDate: endDate + 'T00:00:00',
        Summary: { Details: [
          { Description: `Value of this plan on ${startDate}`, Value: opening },
          { Description: agreementId === 'agrDPSP' ? 'Contributions made by the company' : 'Contributions you made', Value: contrib },
          { Description: 'Change in the market value of your investments', Value: 0 },
        ], Total: { Description: `Value of this plan on ${endDate}`, Value: opening + contrib } },
        Activities: inWin.map(([d, act, amt, units, price, veh]) => ({ Date: d + 'T00:00:00', Activity: act, Amount: amt, Units: units, InterestRateOrUnitPrice: price, InvestmentVehicleAndAccountLongName: veh, IsStockFund: false })),
        Breakdown: over.noBreakdown ? undefined : { AssetClasses: [{ Name: 'Target date', InvestmentVehicles: [{ InvestmentVehicleLongName: 'LifePath 2055', Units: over.heldUnits ?? Math.round(all.filter(x => x[0] <= endDate && x[5].startsWith('LifePath 2055')).reduce((t, x) => t + x[3], 0) * 10000) / 10000, CurrentPrice: 27.1, CurrentValue: 211.38, IsStockFund: false }] }], Total: 211.38 },
      } } } };
    }
    return { status: 404, body: '' };
  };
  return { c, BE: env.BE, calls };
}
const collect = () => { const lines = []; const fn = (m) => lines.push(m); fn.lines = lines; return fn; };
const windowsOf = (calls, agr) => calls.filter(m => m.method === 'getActivityReportByPlanCode' && m.params.agreementId === agr).map(m => [m.params.startDate, m.params.endDate]);

test('detectBank returns canadalife', () => {
  assert.equal(loadBank(FILES, HOST).BE.detectBank(), 'canadalife');
});

test('canadalife: plans become accounts', async () => {
  const { c } = canadalife();
  assert.equal(c.csvFormat, 'investment');
  const accts = plain(await c.fetchAccounts(() => {}));
  assert.deepEqual(accts.map(a => [a.id, a.exportKey, a.name, a.currency]), [
    ['agrRRSP', 'agrRRSP', 'RRSP — Registered Retirement Savings Plan', 'CAD'],
    ['agrDPSP', 'agrDPSP', 'DPSP — Deferred Profit Sharing Plan', 'CAD'],
  ]);
});

test('canadalife: windows are at most one year and contiguous', async () => {
  const { c, BE, calls } = canadalife();
  const accts = await c.fetchAccounts(() => {});
  await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  const w = windowsOf(calls, 'agrRRSP');
  assert.equal(w[0][0], '2024-08-17');
  assert.equal(w[w.length - 1][1], BE.localToday());
  for (let i = 0; i < w.length; i++) {
    const [s, e] = w[i];
    const limit = new Date(s + 'T00:00:00Z'); limit.setUTCFullYear(limit.getUTCFullYear() + 1); limit.setUTCDate(limit.getUTCDate() - 1);
    assert.ok(e <= limit.toISOString().slice(0, 10), `window ${s}..${e} too long`);
    if (i) { const prev = new Date(w[i - 1][1] + 'T00:00:00Z'); prev.setUTCDate(prev.getUTCDate() + 1); assert.equal(s, prev.toISOString().slice(0, 10)); }
  }
});

test('canadalife: contributions become buys with fund, units and price', async () => {
  const { c } = canadalife();
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.deepEqual(plain(status), { agrRRSP: 'complete', agrDPSP: 'complete' });
  const buy = records.find(r => r.activity_type === 'buy' && day(r.date) === '2024-09-15' && r.memo === 'Member');
  assert.deepEqual(plain({ name: buy.security_name, quantity: buy.quantity, price: buy.price, amount: buy.amount, currency: buy.currency, memo: buy.memo, inst: buy.institution_name, account_id: buy.account_id }),
    { name: 'LifePath 2055', quantity: '4.0000', price: '25.0000', amount: '-100.00', currency: 'CAD', memo: 'Member', inst: 'Canada Life', account_id: 'agrRRSP' });
});

test('canadalife: reversals become sells', async () => {
  const { c } = canadalife();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  const sell = records.find(r => r.activity_type === 'sell');
  assert.equal(day(sell.date), '2025-01-15');
  assert.equal(sell.quantity, '2.0000');
  assert.equal(sell.amount, '50.00'); // cash back into the plan: positive
  assert.equal(sell.memo, 'Member Voluntary');
});

test('canadalife: holdings only for ranges ending today', async () => {
  const { c, BE } = canadalife();
  const accts = await c.fetchAccounts(() => {});
  const full = await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  const h = full.records.filter(r => r.activity_type === 'holding');
  assert.equal(h.length, 1);
  assert.deepEqual(plain({ id: h[0].canonical_id, d: day(h[0].date), name: h[0].security_name, q: h[0].quantity, p: h[0].price, a: h[0].amount, acct: h[0].account_id }),
    { id: '', d: BE.localToday(), name: 'LifePath 2055', q: '7.8000', p: '27.1000', a: '211.38', acct: 'agrRRSP' });
  const past = await c.fetchTransactions([accts[0]], () => {}, () => {}, { agrRRSP: { from: '2024-09-01', to: '2025-02-01' } });
  assert.equal(past.records.filter(r => r.activity_type === 'holding').length, 0);
  assert.deepEqual(plain(past.records.filter(r => !r.activity_type.startsWith('cash_')).map(r => day(r.date)).sort()), ['2024-09-15', '2024-09-15', '2025-01-15']);
});

test('canadalife: activity/summary mismatch marks partial', async () => {
  const { c } = canadalife({ summaryOff: true });
  const accts = await c.fetchAccounts(() => {});
  const lg = collect();
  const { status } = await c.fetchTransactions(accts, lg, () => {}, {});
  assert.equal(status.agrRRSP, 'partial');
  assert.equal(status.agrDPSP, 'complete');
});

test('canadalife: window chain break marks partial', async () => {
  const { c } = canadalife({ chainOff: true });
  const accts = await c.fetchAccounts(() => {});
  const { status } = await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  assert.equal(status.agrRRSP, 'partial');
});

test('canadalife: unknown activity is kept and marks partial', async () => {
  const acts = { agrRRSP: [['2024-09-15', 'Fund transfer in', 100, 4, 25, 'LifePath 2055-Member']], agrDPSP: [] };
  const { c } = canadalife({ acts });
  const accts = await c.fetchAccounts(() => {});
  const lg = collect();
  const { records, status } = await c.fetchTransactions([accts[0]], lg, () => {}, {});
  assert.equal(status.agrRRSP, 'partial');
  assert.ok(records.some(r => r.activity_type === 'Fund transfer in'));
  assert.ok(lg.lines.some(l => /unknown activity/.test(l)));
});

test('canadalife: no session context is fatal', async () => {
  const { c } = canadalife({ noContext: true });
  await assert.rejects(c.fetchAccounts(() => {}), /Canada Life: open any page of the site/);
});

test('canadalife: external ids are stable and unique', async () => {
  const a = canadalife(), b = canadalife();
  const run = async (x) => { const accts = await x.c.fetchAccounts(() => {}); return (await x.c.fetchTransactions(accts, () => {}, () => {}, {})).records.filter(r => r.activity_type !== 'holding').map(r => r.canonical_id); };
  const ids1 = await run(a), ids2 = await run(b);
  assert.deepEqual(plain(ids1), plain(ids2));
  assert.equal(new Set(ids1).size, ids1.length);
  assert.ok(ids1.every(i => /^cl_(RRSP|DPSP)_/.test(i)));
});

test('canadalife: holdings list funds no longer held at zero', async () => {
  const acts = { agrRRSP: [...ACTS.agrRRSP, ['2025-10-01', 'New contribution', 10, 1, 10, 'Old Bond Fund-Member']], agrDPSP: [] };
  const { c, BE } = canadalife({ acts });
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  const h = records.filter(r => r.activity_type === 'holding').map(r => [r.security_name, r.quantity, day(r.date)]).sort();
  assert.deepEqual(plain(h), [['LifePath 2055', '7.8000', BE.localToday()], ['Old Bond Fund', '0.0000', BE.localToday()]]);
});

test('canadalife: a missing fund breakdown writes no holdings and marks partial', async () => {
  const { c } = canadalife({ noBreakdown: true });
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  assert.equal(records.filter(r => r.activity_type === 'holding').length, 0);
  assert.equal(status.agrRRSP, 'partial');
});

test('canadalife: holdings must match units bought minus sold on a full export', async () => {
  const { c } = canadalife({ heldUnits: 9.9 });
  const accts = await c.fetchAccounts(() => {});
  const lg = collect();
  const { status } = await c.fetchTransactions([accts[0]], lg, () => {}, {});
  assert.equal(status.agrRRSP, 'partial');
  assert.ok(lg.lines.some(l => /units/.test(l)));
});

test('canadalife: ids carry the agreement, fund and sub-account', async () => {
  const { c } = canadalife();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  const buy = records.find(r => r.activity_type === 'buy' && r.memo === 'Member Voluntary');
  assert.match(buy.canonical_id, /^cl_RRSP_[A-Za-z0-9]{1,6}_20240915_buy_LifePath-2055_Member-Voluntary_5000_20000$/);
});

test('canadalife: rows carry the plan tax type', async () => {
  const { c } = canadalife();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  const types = {};
  for (const r of records) (types[r.account_id] = types[r.account_id] || new Set()).add(r.registered_type);
  assert.deepEqual(Object.fromEntries(Object.entries(types).map(([k, v]) => [k, [...v]])), { agrRRSP: ['ca.rrsp'], agrDPSP: ['ca.dpsp'] });
});

test('canadalife: export is oldest first', async () => {
  const { c } = canadalife();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  const dates = records.map(r => day(r.date));
  assert.deepEqual(plain(dates), plain([...dates].sort()));
});

test('canadalife: each buy brings its contribution in, each reversal takes it out', async () => {
  const { c } = canadalife();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  const buy = records.find(r => r.activity_type === 'buy' && day(r.date) === '2024-09-15' && r.memo === 'Member');
  const inflow = records.find(r => r.canonical_id === buy.canonical_id + '_cash');
  assert.deepEqual(plain({ t: inflow.activity_type, d: day(inflow.date), a: inflow.amount, m: inflow.memo, name: inflow.security_name, q: inflow.quantity, acct: inflow.account_id, rt: inflow.registered_type }),
    { t: 'cash_contribution', d: '2024-09-15', a: '100.00', m: 'Member', name: '', q: '', acct: 'agrRRSP', rt: 'ca.rrsp' });
  const sell = records.find(r => r.activity_type === 'sell');
  const out = records.find(r => r.canonical_id === sell.canonical_id + '_cash');
  assert.equal(out.activity_type, 'cash_withdrawal');
  assert.equal(out.amount, '-50.00');
  // cash nets to zero: every activity's cash is matched by its cash_ row
  const net = records.filter(r => r.activity_type !== 'holding').reduce((t, r) => t + Math.round(Number(r.amount) * 100), 0);
  assert.equal(net, 0);
});
