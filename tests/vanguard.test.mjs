// Il Conto extension: the vanguard tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/vanguard.js'];
const HOST = { hostname: 'www.vanguard.com.au', pathname: '/personal/vanguardonline/client-dashboard' };
const plain = (v) => JSON.parse(JSON.stringify(v));
const day = (s) => String(s).slice(0, 10);

const ACCOUNTS = [
  { accountId: 111, accountNumber: 90001234, accountName: 'Personal', offering: 'IDPS', type: 'INDIVIDUAL', status: 'ACTIVE' },
  { accountId: 222, accountNumber: 80005678, accountName: 'Personal', offering: 'LEGACY', type: 'INDIVIDUAL', status: 'CLOSED' },
];
// cash ledger: [id, date, type, amount, balance]
const CASH = {
  111: [
    [1, '2020-11-24', 'DEPOSIT', 1000, 1000],
    [2, '2020-11-25', 'BUY', -600, 400],
    [3, '2020-12-31', 'INTEREST', 0.5, 400.5],
    [4, '2021-01-31', 'CHARGE', -0.25, 400.25],
  ],
  222: [[9, '2020-01-24', 'DEPOSIT', 100, 100], [10, '2020-01-25', 'BUY', -100, 0]],
};
// orders: [id, date, ptt, qty, value, apir, name]
const ORDERS = {
  111: [
    [21, '2020-11-25', 'MANAGED_FUND_TRANSACTION', 300, 600, 'VAN0002AU', 'Vanguard Balanced Index Fund'],
    [22, '2020-12-01', 'DIFFERENT_OWNER', 50, 100, 'VAN0002AU', 'Vanguard Balanced Index Fund'],
    [23, '2021-01-15', 'DRP', 5, 10.5, 'VAN0002AU', 'Vanguard Balanced Index Fund'],
  ],
  222: [
    [31, '2020-01-25', 'MANAGED_FUND_TRANSACTION', 50, 100, 'VAN0002AU', 'Vanguard Balanced Index Fund'],
    [32, '2020-12-01', 'DIFFERENT_OWNER', -50, 100, 'VAN0002AU', 'Vanguard Balanced Index Fund'],
  ],
};
const PORTFOLIO = {
  111: { holdings: {
    1337: { quantity: 400.25, productCode: 'AUDCash', marketValue: { currency: 'AUD', value: 400.25 } },
    5079: { quantity: 355, productCode: 'VAN0002AU.AU', productName: 'Vanguard Balanced Index Fund', productType: 'MANAGE_FUND', marketValue: { currency: 'AUD', value: 781 }, price: { valuationDate: '2026-11-20', value: { currency: 'AUD', value: 2.2 } } },
  } },
  222: { holdings: {} },
};

function vanguard(over = {}) {
  const calls = [];
  const env = loadBank(FILES, HOST);
  const c = env.BE.banks.vanguard;
  c.pageCall = async (msg) => {
    calls.push(msg);
    if (over.noToken) return { error: 'no-token' };
    const u = new URL(msg.path, 'https://www.vanguard.com.au');
    const json = (body, status = 200) => ({ status, body: JSON.stringify(body) });
    if (over.expired) return json({ message: 'Unauthorized' }, 401);
    if (u.pathname === '/personal/vanguardonline/api/accounts') return json({ accounts: ACCOUNTS });
    let m = u.pathname.match(/account-transactions\/(\d+)\/(cash|order)-transactions$/);
    if (m) {
      const from = u.searchParams.get('fromDate'), to = u.searchParams.get('toDate');
      const inRange = (d) => d >= from && d <= to;
      if (m[2] === 'cash') {
        let rows = (over.cash || CASH)[m[1]].filter(r => inRange(r[1]));
        // the real endpoint answers with a bare array
        return json(rows.map(([id, d, t, amt, bal]) => ({ transactionId: 0, referenceNumber: String(id), narrative: t, amount: amt, balance: bal, currency: 'AUD', transactionDate: d + 'T00:00:00', cashTransactionType: t })));
      }
      const rows = (over.orders || ORDERS)[m[1]].filter(r => inRange(r[1]));
      // transactionId is 0 on every real order; transactionNumber is unique
      return json({ results: rows.map(([id, d, ptt, q, v, apir, name]) => ({ transactionId: 0, transactionNumber: String(id), transactionDate: d + 'T00:00:00', productTransactionType: ptt, orderDirection: ptt === 'MANAGED_FUND_TRANSACTION' ? 'BUY' : 'NOT_SPECIFIED', quantity: q, value: { currency: 'AUD', value: v }, apir, productName: name, productType: 'MANAGE_FUND' })), totalResult: rows.length });
    }
    m = u.pathname.match(/accounts\/(\d+)\/portfolio$/);
    if (m) return json((over.portfolio || PORTFOLIO)[m[1]]);
    return json({}, 404);
  };
  return { c, BE: env.BE, calls };
}
const collect = () => { const lines = []; const fn = (m) => lines.push(m); fn.lines = lines; return fn; };
const rowsOf = (records, acct) => records.filter(r => r.account_id === acct);

test('detectBank returns vanguard', () => {
  assert.equal(loadBank(FILES, HOST).BE.detectBank(), 'vanguard');
});

test('vanguard: accounts include the closed legacy account', async () => {
  const { c } = vanguard();
  assert.equal(c.csvFormat, 'investment');
  const accts = plain(await c.fetchAccounts(() => {}));
  assert.deepEqual(accts.map(a => [a.id, a.exportKey, a.name]), [
    ['111', '111', 'Vanguard Personal Investor …1234'],
    ['222', '222', 'Vanguard Legacy (closed) …5678'],
  ]);
});

test('vanguard: cash ledger mirrored as cash_ rows with balance', async () => {
  const { c } = vanguard();
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.deepEqual(plain(status), { 111: 'complete', 222: 'complete' });
  const cash = rowsOf(records, '111').filter(r => r.activity_type.startsWith('cash_')).sort((a, b) => a.date.localeCompare(b.date));
  // fund settlements (cash_buy) are left out: Il Conto books an activity's cash itself
  assert.deepEqual(plain(cash.map(r => [day(r.date), r.activity_type, r.amount, r.balance, r.canonical_id, r.security_name])), [
    ['2020-11-24', 'cash_deposit', '1000.00', '1000.00', 'vg_111_cash_1', ''],
    ['2020-12-31', 'cash_interest', '0.50', '400.50', 'vg_111_cash_3', ''],
    ['2021-01-31', 'cash_fee', '-0.25', '400.25', 'vg_111_cash_4', ''],
  ]);
  assert.ok(records.every(r => r.registered_type === 'none' && r.institution_name === 'Vanguard' && r.currency === 'AUD'));
});

test('vanguard: fund buys, DRP and transfers become activities', async () => {
  const { c } = vanguard();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  const acts = (a) => rowsOf(records, a).filter(r => !r.activity_type.startsWith('cash_') && r.activity_type !== 'holding')
    .map(r => [day(r.date), r.activity_type, r.symbol, r.quantity, r.price, r.amount, r.canonical_id, r.balance]).sort();
  assert.deepEqual(plain(acts('111')), [
    ['2020-11-25', 'buy', 'VAN0002AU', '300.0000', '2.0000', '-600.00', 'vg_111_21', ''],
    ['2020-12-01', 'transfer_in', 'VAN0002AU', '50.0000', '2.0000', '100.00', 'vg_111_22', ''],
    ['2021-01-15', 'buy', 'VAN0002AU', '5.0000', '2.1000', '-10.50', 'vg_111_23_buy', ''],
    ['2021-01-15', 'distribution', 'VAN0002AU', '', '', '10.50', 'vg_111_23_dist', ''],
  ]);
  assert.deepEqual(plain(acts('222')), [
    ['2020-01-25', 'buy', 'VAN0002AU', '50.0000', '2.0000', '-100.00', 'vg_222_31', ''],
    ['2020-12-01', 'transfer_out', 'VAN0002AU', '50.0000', '2.0000', '100.00', 'vg_222_32', ''],
  ]);
  const name = rowsOf(records, '111').find(r => r.activity_type === 'buy').security_name;
  assert.equal(name, 'Vanguard Balanced Index Fund');
});

test('vanguard: holdings snapshot without cash, zero rows for a closed account', async () => {
  const { c, BE } = vanguard();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  const h = (a) => rowsOf(records, a).filter(r => r.activity_type === 'holding').map(r => [day(r.date), r.symbol, r.security_name, r.quantity, r.price, r.amount, r.canonical_id]);
  assert.deepEqual(plain(h('111')), [[BE.localToday(), 'VAN0002AU', 'Vanguard Balanced Index Fund', '355.0000', '2.2000', '781.00', '']]);
  assert.deepEqual(plain(h('222')), [[BE.localToday(), 'VAN0002AU', 'Vanguard Balanced Index Fund', '0.0000', '', '0.00', '']]);
});

test('vanguard: range trims rows and skips holdings for past ranges', async () => {
  const { c, calls } = vanguard();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions([accts[0]], () => {}, () => {}, { 111: { from: '2020-12-01', to: '2020-12-31' } });
  assert.deepEqual(plain(records.map(r => [day(r.date), r.activity_type]).sort()), [['2020-12-01', 'transfer_in'], ['2020-12-31', 'cash_interest']]);
  // the whole (small) history is always fetched, so the running balance is exact; rows are trimmed locally
  const q = calls.find(m => /cash-transactions/.test(m.path)).path;
  assert.match(q, /fromDate=2000-01-01/);
});

test('vanguard: a cash balance break marks partial', async () => {
  const cash = { ...CASH, 111: [[1, '2020-11-24', 'DEPOSIT', 1000, 1000], [2, '2020-11-25', 'BUY', -600, 500]] };
  const { c } = vanguard({ cash });
  const accts = await c.fetchAccounts(() => {});
  const { status } = await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  assert.equal(status[111], 'partial');
});

test('vanguard: units not matching holdings marks partial', async () => {
  const portfolio = { ...PORTFOLIO, 111: { holdings: { 5079: { ...PORTFOLIO[111].holdings[5079], quantity: 999 } } } };
  const { c } = vanguard({ portfolio });
  const accts = await c.fetchAccounts(() => {});
  const lg = collect();
  const { status } = await c.fetchTransactions([accts[0]], lg, () => {}, {});
  assert.equal(status[111], 'partial');
  assert.ok(lg.lines.some(l => /units/.test(l)));
});

test('vanguard: unknown order type is kept and marks partial', async () => {
  const orders = { ...ORDERS, 111: [[21, '2020-11-25', 'SPLIT', 10, 0, 'VAN0002AU', 'Vanguard Balanced Index Fund']] };
  const portfolio = { 111: { holdings: { 5079: { ...PORTFOLIO[111].holdings[5079], quantity: 10 } } }, 222: { holdings: {} } };
  const { c } = vanguard({ orders, portfolio, cash: { 111: [], 222: [] } });
  const accts = await c.fetchAccounts(() => {});
  const lg = collect();
  const { records, status } = await c.fetchTransactions([accts[0]], lg, () => {}, {});
  assert.equal(status[111], 'partial');
  assert.ok(records.some(r => r.activity_type === 'SPLIT'));
});

test('vanguard: missing token and expired session are fatal', async () => {
  await assert.rejects(vanguard({ noToken: true }).c.fetchAccounts(() => {}), /Vanguard: open any Vanguard Online page/);
  await assert.rejects(vanguard({ expired: true }).c.fetchAccounts(() => {}), /Vanguard: not logged in or session expired/);
});

test('vanguard: same-day rows out of order keep the day closing balance', async () => {
  // interest listed after a later deposit on the same day, as the API does
  const cash = { ...CASH, 111: [
    [1, '2020-11-24', 'DEPOSIT', 1000, 1000],
    [3, '2020-12-31', 'DEPOSIT', 50, 1050.5],
    [2, '2020-12-31', 'INTEREST', 0.5, 1000.5],
  ] };
  const { c } = vanguard({ cash, orders: { 111: [], 222: [] }, portfolio: { 111: { holdings: {} }, 222: { holdings: {} } } });
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  assert.equal(status[111], 'complete');
  const dec = records.filter(r => day(r.date) === '2020-12-31').map(r => r.balance).sort();
  assert.deepEqual(plain(dec), ['', '1050.50']); // closing balance on one row of the day only
});

test('vanguard: a failed debit filed as a deposit keeps its negative sign', async () => {
  const cash = { ...CASH, 111: [[1, '2020-11-24', 'DEPOSIT', 1000, 1000], [2, '2020-11-25', 'DEPOSIT', -1000, 0]] };
  const { c } = vanguard({ cash, orders: { 111: [], 222: [] }, portfolio: { 111: { holdings: {} }, 222: { holdings: {} } } });
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  assert.equal(status[111], 'complete');
  assert.deepEqual(plain(records.filter(r => r.activity_type === 'cash_deposit').map(r => r.amount).sort()), ['-1000.00', '1000.00']);
});

test('vanguard: export is oldest first', async () => {
  const { c } = vanguard();
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  const dates = records.map(r => day(r.date));
  assert.deepEqual(plain(dates), plain([...dates].sort()));
});

test('vanguard: no cash mirrors of activities, balance on the remaining cash row', async () => {
  const cash = { ...CASH, 111: [
    [1, '2020-11-24', 'DEPOSIT', 1000, 1000],
    [2, '2020-11-24', 'BUY', -600, 400],
    [3, '2020-11-30', 'BUY', -100, 300],
    [4, '2020-12-15', 'DISTRIBUTION', 5, 305],
    [5, '2020-12-20', 'SELL', 50, 355],
  ] };
  const { c } = vanguard({ cash, orders: { 111: [], 222: [] }, portfolio: { 111: { holdings: {} }, 222: { holdings: {} } } });
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions([accts[0]], () => {}, () => {}, {});
  assert.equal(status[111], 'complete');
  // only the deposit remains; it carries the day's closing cash (after that day's buy)
  assert.deepEqual(plain(records.map(r => [day(r.date), r.activity_type, r.amount, r.balance])), [['2020-11-24', 'cash_deposit', '1000.00', '400.00']]);
});

test('vanguard: a buy paid straight into the fund gets a funding cash_deposit', async () => {
  // LEGACY bought before it had a cash account: no cash settlement for that buy
  const cash = { ...CASH, 222: [[9, '2020-10-27', 'DEPOSIT', 100, 100], [10, '2020-10-29', 'BUY', -100, 0]] };
  const orders = { ...ORDERS, 222: [
    [30, '2020-01-24', 'MANAGED_FUND_TRANSACTION', 400, 800, 'VAN0002AU', 'Vanguard Balanced Index Fund'],
    [31, '2020-10-27', 'MANAGED_FUND_TRANSACTION', 50, 100, 'VAN0002AU', 'Vanguard Balanced Index Fund'], // settles 2 days later
    [32, '2020-12-01', 'DIFFERENT_OWNER', -450, 900, 'VAN0002AU', 'Vanguard Balanced Index Fund'],
  ] };
  const { c } = vanguard({ cash, orders });
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions([accts[1]], () => {}, () => {}, {});
  assert.equal(status[222], 'complete');
  const funding = records.filter(r => r.canonical_id.endsWith('_cash') && !r.canonical_id.includes('_cash_'));
  assert.deepEqual(plain(funding.map(r => [day(r.date), r.activity_type, r.amount, r.canonical_id, r.security_name])), [['2020-01-24', 'cash_deposit', '800.00', 'vg_222_30_cash', '']]);
  // cash nets to the ledger's closing (0): deposits + funding − buys' own cash
  const net = records.filter(r => r.activity_type !== 'holding' && !/^transfer_/.test(r.activity_type)).reduce((t, r) => t + Math.round(Number(r.amount) * 100), 0);
  assert.equal(net, 0);
});

test('vanguard: a settlement delayed by holidays does not shift later matches', async () => {
  // weekly $24 buys; the Christmas one settles 7 days later; later ones on the day
  const buys = [['2021-12-17', 30], ['2021-12-27', 31], ['2022-01-03', 32], ['2022-01-10', 33]];
  const cash = { ...CASH, 222: [
    [1, '2021-12-01', 'DEPOSIT', 96, 96],
    [2, '2021-12-24', 'BUY', -24, 72],
    [3, '2021-12-27', 'BUY', -24, 48],
    [4, '2022-01-03', 'BUY', -24, 24],
    [5, '2022-01-10', 'BUY', -24, 0],
  ] };
  const orders = { ...ORDERS, 222: buys.map(([d, id]) => [id, d, 'MANAGED_FUND_TRANSACTION', 10, 24, 'VAN0002AU', 'Vanguard Balanced Index Fund']) };
  const portfolio = { ...PORTFOLIO, 222: { holdings: { 1: { ...PORTFOLIO[111].holdings[5079], quantity: 40 } } } };
  const { c } = vanguard({ cash, orders, portfolio });
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions([accts[1]], () => {}, () => {}, {});
  assert.equal(records.filter(r => r.memo === 'Paid directly into the fund').length, 0);
});
