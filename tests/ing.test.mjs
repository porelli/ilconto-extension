// Il Conto extension: the ing tests.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBank } from './helpers/load-bank.mjs';

const FILES = ['content/common.js', 'content/ing.js'];
const HOST = { hostname: 'www.ing.com.au', pathname: '/securebanking/' };
const plain = (v) => JSON.parse(JSON.stringify(v));
const DASH = '/api/Dashboard/Service/DashboardService.svc/json/Dashboard/loaddashboard';
const EXPORT = '/api/ExportTransactions/Service/ExportTransactionsService.svc/json/ExportTransactions/ExportTransactions';

const EVERYDAY = '100001234';
const SAVER = '100005678';

// newest first, like ING: [date, desc, credit, debit, balance]
const ROWS = {
  [EVERYDAY]: [
    ['18/11/2026', 'Salary', '985.25', '', '1075.25'],
    ['02/06/2021', 'Coffee', '', '-10.00', '90.00'],
    ['23/11/2019', 'Deposit', '50.00', '', '100.00'],
  ],
  [SAVER]: [
    ['01/11/2022', 'Interest', '0.12', '', '0.12'],
  ],
};

function ing(over = {}) {
  const calls = [];
  const env = loadBank(FILES, HOST);
  const c = env.BE.banks.ing;
  c.pageCall = async (msg) => {
    calls.push(msg);
    if (over.noSession) return { error: 'no-session' };
    if (msg.kind === 'signed' && msg.path === DASH) {
      return { status: 200, body: JSON.stringify({ Result: true, Response: { Categories: [
        { Name: 'Everyday banking', Accounts: [{ AccountName: 'Orange Everyday', AccountNumber: EVERYDAY, ProductName: 'Orange Everyday', CurrentBalance: over.balance ?? 1075.25, AccountStatus: { Code: 'ACT', Label: 'Active' } }] },
        { Name: 'Savings', Accounts: [
          { AccountName: 'Savings Maximiser', AccountNumber: SAVER, ProductName: 'Savings Maximiser', CurrentBalance: 0.12, AccountStatus: { Code: 'ACT', Label: 'Active' } },
          { AccountName: 'Old saver', AccountNumber: '100009999', ProductName: 'Savings Maximiser', CurrentBalance: 0, AccountStatus: { Code: 'CLS', Label: 'Closed' } },
        ] },
      ] } }) };
    }
    if (msg.kind === 'form' && msg.path === EXPORT) {
      if (over.htmlExport) return { status: 200, body: '<!DOCTYPE html><html>Log on to ING</html>' };
      if (over.requestError) return { status: 400, body: '<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html><head><title>Request Error</title></head><body><div id="content"><p class="heading1">Request Error</p><p>The server encountered an error processing the request. See server logs for more details.</p></div></body></html>' };
      const f = msg.fields;
      const toIso = (d) => d.split('/').reverse().join('-');
      const rows = (over.rows || ROWS)[f.AccountNumber].filter(r => (!f.FilterStartDate || toIso(r[0]) >= f.FilterStartDate) && (!f.FilterEndDate || toIso(r[0]) <= f.FilterEndDate));
      const csv = 'Date,Description,Credit,Debit,Balance\r\n' + rows.map(r => `${r[0]},"${r[1]}",${r[2]},${r[3]},${r[4]}`).join('\r\n');
      return { status: 200, body: csv };
    }
    return { status: 404, body: '' };
  };
  return { c, BE: env.BE, calls };
}
const collect = () => { const lines = []; const fn = (m) => lines.push(m); fn.lines = lines; return fn; };

test('detectBank returns ing', () => {
  assert.equal(loadBank(FILES, HOST).BE.detectBank(), 'ing');
});

test('ing: accounts from the dashboard', async () => {
  const { c } = ing();
  const accts = plain(await c.fetchAccounts(() => {}));
  assert.deepEqual(accts, [
    { id: EVERYDAY, exportKey: EVERYDAY, type: 'Orange Everyday', name: 'Orange Everyday …1234', currency: 'AUD', balance: 1075.25 },
    { id: SAVER, exportKey: SAVER, type: 'Savings Maximiser', name: 'Savings Maximiser …5678', currency: 'AUD', balance: 0.12 },
  ]);
});

test('ing: parseCsv converts dates, amounts and order', () => {
  const { c } = ing();
  const rows = plain(c.parseCsv('Date,Description,Credit,Debit,Balance\r\n02/06/2021,"Coffee, large",,-10.00,90.00\r\n23/11/2019,"Deposit",50.00,,100.00\r\n'));
  assert.deepEqual(rows, [
    { date: '2019-11-23', description: 'Deposit', amountCents: 5000, balanceCents: 10000 },
    { date: '2021-06-02', description: 'Coffee, large', amountCents: -1000, balanceCents: 9000 },
  ]);
  assert.throws(() => c.parseCsv('Date,Amount\n01/01/2020,1'), /unexpected CSV header/);
});

test('ing: amount sign comes from the column', () => {
  const { c } = ing();
  const rows = c.parseCsv('Date,Description,Credit,Debit,Balance\n02/06/2021,"Fee",,10.00,90.00\n01/06/2021,"Open",100.00,,100.00\n');
  assert.equal(rows[1].amountCents, -1000);
});

test('ing: full export reconciles with a labelled adjustment', async () => {
  const { c } = ing();
  const accts = await c.fetchAccounts(() => {});
  const { records, status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.deepEqual(plain(status), { [EVERYDAY]: 'complete', [SAVER]: 'complete' });
  const adj = records.filter(r => r.activity_type === 'BALANCE_ADJUSTMENT');
  assert.equal(adj.length, 1);
  assert.equal(adj[0].account_id, EVERYDAY);
  assert.equal(adj[0].amount, '50.00');
  assert.equal(adj[0].date.slice(0, 10), '2019-11-23');
  assert.equal(adj[0].description, 'Balance before the earliest transaction ING publishes online (7-year limit)');
  const tx = records.filter(r => r.activity_type !== 'BALANCE_ADJUSTMENT');
  assert.equal(tx.length, 4);
  assert.ok(tx.every(r => r.source === 'ing' && r.currency === 'AUD' && /^ing_\d{4}_\d{8}_-?\d+_-?\d+$/.test(r.canonical_id)));
});

test('ing: adjustment that is not the opening balance marks partial', async () => {
  const { c } = ing({ balance: 1175.25 });
  const accts = await c.fetchAccounts(() => {});
  const { status } = await c.fetchTransactions(accts, () => {}, () => {}, {});
  assert.equal(status[EVERYDAY], 'partial');
});

test('ing: balance chain break marks partial', async () => {
  const rows = { ...ROWS, [EVERYDAY]: [['18/11/2026', 'Salary', '985.25', '', '1175.25'], ['02/06/2021', 'Coffee', '', '-10.00', '90.00']] };
  const { c } = ing({ rows, balance: 1175.25 });
  const accts = await c.fetchAccounts(() => {});
  const { status } = await c.fetchTransactions(accts, () => {}, () => {}, { [EVERYDAY]: { from: '2021-01-01', to: null } });
  assert.equal(status[EVERYDAY], 'partial');
});

test('ing: range is trimmed locally, not sent to ING', async () => {
  const { c, calls } = ing({ rows: { ...ROWS, [EVERYDAY]: [
    ['03/06/2021', 'After', '1.00', '', '91.00'], ['02/06/2021', 'In', '', '-10.00', '90.00'], ['01/06/2021', 'Before', '1.00', '', '100.00'],
  ] } });
  const accts = await c.fetchAccounts(() => {});
  const lg = collect();
  const { records, status } = await c.fetchTransactions([accts[0]], lg, () => {}, { [EVERYDAY]: { from: '2021-06-02', to: '2021-06-02' } });
  const exp = calls.find(m => m.kind === 'form');
  // ING's export fails on ranges without transactions: always ask for all of it
  assert.equal(exp.fields.FilterStartDate, '');
  assert.equal(exp.fields.FilterEndDate, '');
  assert.equal(exp.fields.Format, 'csv');
  assert.deepEqual(plain(records.map(r => r.date.slice(0, 10))), ['2021-06-02']);
  assert.equal(status[EVERYDAY], 'complete');
  assert.ok(lg.lines.some(l => /balance check skipped \(partial export\)/.test(l)));
});

test('ing: no session is fatal', async () => {
  const { c } = ing({ noSession: true });
  await assert.rejects(c.fetchAccounts(() => {}), /ING: not logged in or session expired/);
  await assert.rejects(c.fetchTransactions([{ id: EVERYDAY, name: 'x', balance: 1 }], () => {}, () => {}, {}), /not logged in or session expired/);
});

test('ing: html export response is fatal', async () => {
  const { c } = ing({ htmlExport: true });
  const accts = await c.fetchAccounts(() => {});
  await assert.rejects(c.fetchTransactions(accts, () => {}, () => {}, {}), /not logged in or session expired/);
});

test('ing: repeated rows get distinct ids', async () => {
  const rows = { ...ROWS, [EVERYDAY]: [['18/11/2026', 'Reversal', '0.00', '', '90.00'], ['18/11/2026', 'Reversal', '0.00', '', '90.00'], ['02/06/2021', 'Coffee', '', '-10.00', '90.00']] };
  const { c } = ing({ rows, balance: 90 });
  const accts = await c.fetchAccounts(() => {});
  const { records } = await c.fetchTransactions([accts[0]], () => {}, () => {}, { [EVERYDAY]: { from: '2026-11-01', to: null } });
  const ids = records.map(r => r.canonical_id);
  assert.equal(new Set(ids).size, 2);
  assert.ok(ids.some(i => i.endsWith('_2')));
});

test('ing-page prefers the live token from ing-globals', async () => {
  const sent = [];
  const listeners = [];
  const win = {
    __beIngPage: false,
    addEventListener: (t, fn) => { if (t === 'message') listeners.push(fn); },
    postMessage: (data) => sent.push(data),
  };
  const fetched = [];
  const doc = {
    querySelector: (sel) => ({
      'input[name="X-AuthToken"]': { value: 'STALE' },
      'ing-globals': { client: { token: 'LIVE' } },
      'ing-key-store': { signMessage: (m) => 'sig(' + m.slice(0, 16) + ')' },
    })[sel] || null,
  };
  const fs = await import('node:fs');
  const vm = await import('node:vm');
  const context = { window: win, document: doc, URL, URLSearchParams, location: { origin: 'https://www.ing.com.au' }, fetch: async (path, opts) => { fetched.push(opts); return { status: 200, text: async () => '{}' }; } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(new URL('../content/ing-page.js', import.meta.url), 'utf8'), context);
  await listeners[0]({ source: win, data: { type: 'be-ing-request', callId: 'c1', kind: 'signed', path: '/api/x', body: '{}' } });
  assert.equal(fetched[0].headers['X-AuthToken'], 'LIVE');
  assert.equal(fetched[0].headers['X-MessageSignature'], 'sig(X-AuthToken:LIVE)');
  assert.ok(!JSON.stringify(sent).includes('LIVE'));
});

test('ing: export error page is never trusted as an empty account', async () => {
  const { c } = ing({ requestError: true });
  const accts = await c.fetchAccounts(() => {});
  const lg = collect();
  const zero = { ...accts[1], balance: 0 };
  for (const acct of [accts[1], zero]) {
    const { records, status } = await c.fetchTransactions([acct], lg, () => {}, {});
    assert.equal(records.length, 0);
    assert.equal(status[SAVER], 'partial');
  }
  assert.ok(lg.lines.some(l => /error page/.test(l)));
});

// ing-page.js in a bare page-like context; run() executes the script (again).
async function ingPage() {
  const fs = await import('node:fs');
  const vm = await import('node:vm');
  const sent = [];
  const listeners = [];
  const fetched = [];
  const win = {
    addEventListener: (t, fn) => { if (t === 'message') listeners.push(fn); },
    postMessage: (data) => sent.push(data),
  };
  const doc = {
    querySelector: (sel) => ({
      'ing-globals': { client: { token: 'LIVE' } },
      'ing-key-store': { signMessage: () => 'sig' },
    })[sel] || null,
  };
  const context = {
    window: win, document: doc, URL, URLSearchParams, location: { origin: 'https://www.ing.com.au' },
    fetch: async (url) => { fetched.push(String(url)); return { status: 200, text: async () => '{}' }; },
  };
  vm.createContext(context);
  const src = fs.readFileSync(new URL('../content/ing-page.js', import.meta.url), 'utf8');
  const run = () => vm.runInContext(src, context);
  run();
  const request = async (path, kind = 'signed') => {
    const callId = 'c' + sent.length;
    await listeners[0]({ source: win, data: { type: 'be-ing-request', callId, kind, path, body: '{}' } });
    return sent.find(m => m.callId === callId);
  };
  return { request, fetched, sent, listeners, run };
}

test('ing-page rejects paths that leave /api/ or the ING origin', async () => {
  const { request, fetched } = await ingPage();
  const bad = ['/api/../securebanking/x', '/api/%2e%2e/securebanking/x', '/api/..\\securebanking', '//evil.example/api/x',
    'https://evil.example/api/x', '/securebanking/api/x', '/apix', 42];
  for (const p of bad) assert.equal((await request(p)).error, 'bad-path', String(p));
  assert.deepEqual(fetched, []);
});

test('ing-page sends the request to the normalized same-origin URL', async () => {
  const { request, fetched } = await ingPage();
  assert.equal((await request('/api/a/./b/../c?x=1', 'form')).status, 200);
  assert.equal((await request('/api/d', 'signed')).status, 200);
  assert.deepEqual(fetched, ['https://www.ing.com.au/api/a/c?x=1', 'https://www.ing.com.au/api/d']);
});

test('ing-page re-announces readiness when injected again', async () => {
  const { sent, listeners, run } = await ingPage();
  run();
  assert.equal(sent.filter(m => m.type === 'be-ing-page-ready').length, 2);
  assert.equal(listeners.length, 1);
});

test('ing: page script that never signals ready fails fast and is fatal', async () => {
  const env = loadBank(FILES, HOST);
  const c = env.BE.banks.ing;
  env.context.addEventListener = () => {};
  env.context.removeEventListener = () => {};
  env.context.postMessage = () => {};
  c._readyTimeoutMs = 5;
  const t0 = Date.now();
  await assert.rejects(c.fetchAccounts(() => {}), (e) => e.message === "ING: couldn't reach the ING page. Reload the ING tab, then try again.");
  await assert.rejects(c.fetchTransactions([{ id: EVERYDAY, name: 'x', balance: 1 }], () => {}, () => {}, {}), /couldn't reach the ING page/);
  assert.ok(Date.now() - t0 < 2000);
});

test('ing: requests go out once the page script signals ready', async () => {
  const env = loadBank(FILES, HOST);
  const c = env.BE.banks.ing;
  const ctx = env.context;
  const ls = [];
  const posted = [];
  ctx.addEventListener = (t, fn) => { if (t === 'message') ls.push(fn); };
  ctx.removeEventListener = (t, fn) => { const i = ls.indexOf(fn); if (i >= 0) ls.splice(i, 1); };
  const win = (await import('node:vm')).runInContext('window', ctx); // the vm global proxy, as the script sees it
  const dispatch = (data) => { for (const fn of [...ls]) fn({ source: win, data }); };
  ctx.postMessage = (data) => {
    posted.push(data);
    if (data.type === 'be-ing-request') {
      setTimeout(() => dispatch({ type: 'be-ing-response', callId: data.callId, status: 200, body: JSON.stringify({ Result: true, Response: { Categories: [] } }) }), 0);
    }
  };
  ctx.document.head.appendChild = () => setTimeout(() => dispatch({ type: 'be-ing-page-ready' }), 0);
  assert.deepEqual(plain(await c.fetchAccounts(() => {})), []);
  assert.equal(posted.filter(m => m.type === 'be-ing-request').length, 1);
});
