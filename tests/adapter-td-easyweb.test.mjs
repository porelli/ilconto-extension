// TD EasyWeb's adapter (adapters/td-easyweb, ADR-1003) beyond its harness
// run: the app's headers, the bank accounts' history windows (a write with
// an `{account}` placeholder, ADR-1009), the cards' billing cycles, the
// eStatements saved from bytes, how it opens a card's page or Statements &
// Documents in the person's tab when their calls are refused (ADR-1002
// decision 43), and how it ends when the site signs out, changes or has no
// card or statements session.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { adapterPackage, answering as answeringWith, expectedOf, readOnlyRefusal, runPackage } from './helpers/harness-x3a.mjs';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { Site } from './browser/sites.mjs';

const pkg = adapterPackage('td-easyweb');
const LIST = 'https://easyweb.td.com/ms/uainq/v1/accounts/list';
const CYCLE = (n, key = 'tdk-c4') => `https://easyweb.td.com/waw/api/account/creditcard/transactions?accountKey=${key}&cycleId=${n}`;

const HISTORY = (key) => `https://easyweb.td.com/ms/uainq/v1/accounts/${key}/transactions`;
const ESTMT = (path) => `https://easyweb.td.com/waw/api/edelivery/estmt/${path}`;

/**
 * The package's site, `answers` (by URL: {status, body}, or a function of
 * the request's JSON body answering one or undefined) first.
 */
function answering(answers = {}) {
  const site = new Site(pkg.pages);
  const respond = site.respond.bind(site);
  site.respond = (method, url, body, auth) => {
    const given = answers[url.href];
    const a = typeof given === 'function' ? given(body ? JSON.parse(body) : undefined) : given;
    if (a === undefined) return respond(method, url, body, auth);
    return { status: a.status, type: 'application/json', body: Buffer.from(typeof a.body === 'string' ? a.body : JSON.stringify(a.body ?? {})) };
  };
  return site;
}

const cards = (posted, authorized = []) => ({ status: 200, body: { transactions: { posted, authorized } } });

test('signed out, failed or site changed, from the account list', async () => {
  for (const [answer, outcome] of [[{ status: 401 }, 'signed_out'], [{ status: 403 }, 'signed_out'], [{ status: 500 }, 'failed'], [{ status: 200, body: {} }, 'site_changed']]) {
    const report = await runPackage(pkg, { site: answering({ [LIST]: answer }) });
    assert.equal(report.result.outcome, outcome);
    assert.deepEqual(report.outputs, {});
  }
});

test("asks with the EasyWeb app's headers", async () => {
  const report = await runPackage(pkg);
  const [list] = report.requests;
  const card = report.requests.find((r) => r.url === CYCLE(0));
  const history = report.requests.find((r) => r.url === HISTORY('tdk-a1'));
  assert.equal(list.url, LIST);
  assert.equal(history.method, 'POST');
  assert.equal(history.headers['content-type'], 'application/json');
  assert.equal(history.headers['originating-channel-name'], 'EWP');
  assert.deepEqual(JSON.parse(history.body), { startDt: '2026-09-21', endDt: '2026-11-20', description: '' });
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.match(list.headers.traceabilityid, uuid);
  assert.match(list.headers.messageid, uuid);
  assert.notEqual(list.headers.traceabilityid, list.headers.messageid);
  assert.equal(list.headers.timestamp, '2026-11-20T12:00:00.000Z');
  assert.equal(list.headers['originating-channel-name'], 'EWP');
  assert.deepEqual([card.url, card.headers.accept], [CYCLE(0), 'application/json, text/plain, */*']);
});

test('a card without its EasyWeb session is reported, with what to do', async () => {
  const report = await runPackage(pkg, { site: answering({ [CYCLE(0)]: { status: 403 } }) });
  assert.deepEqual(report.result.accounts.at(-1), { account_id: 'tdk-c4', reason: 'open the card last in EasyWeb (click it on Accounts Overview after any other page, Statements & Documents too), then run again' });
  // Its statement's rows are still read (the API gave none to win over them).
  assert.equal(report.outputs.transactions.filter((t) => t.account_id === 'tdk-c4' && t.source !== 'td_estatement').length, 0);
});

test('reads cycles back until one fails, is empty or has nothing', async () => {
  for (const stop of [{ status: 500 }, { status: 200, body: 'null' }, { status: 200, body: '' }, { status: 200, body: { other: 1 } }, cards([])]) {
    const report = await runPackage(pkg, { setup: { since: undefined }, site: answering({ [CYCLE(2)]: cards([{ transactionId: 'x', postedDt: '2026-07-01', debit: { amt: 1 } }]), [CYCLE(3)]: stop }) });
    const ids = report.outputs.transactions.filter((t) => t.source === 'td_creditcard').map((t) => t.canonical_id);
    assert.deepEqual(ids, ['tdcc-9021', 'tdcc-9014', 'tdcc-9008', 'tdcc-8977', 'tdcc-8950', 'x']);
  }
});

test('without a last import, every cycle up to twenty', async () => {
  const answers = {};
  for (let n = 0; n < 25; n += 1) answers[CYCLE(n)] = cards([{ transactionId: `t${n}`, postedDt: '2026-01-01', debit: { amt: 1 } }]);
  const report = await runPackage(pkg, { setup: { since: undefined }, site: answering(answers) });
  assert.equal(report.outputs.transactions.filter((t) => t.source === 'td_creditcard').length, 20);
});

test('a first cycle with nothing still reads the next', async () => {
  const report = await runPackage(pkg, { site: answering({ [CYCLE(0)]: cards([]) }) });
  assert.deepEqual(report.outputs.transactions.filter((t) => t.source === 'td_creditcard').map((t) => t.canonical_id), ['tdcc-9008', 'tdcc-8977']);
});

test('a row with neither debit nor credit, and an account the list says little of', async () => {
  const list = { accountList: [{ accountKey: 'k1', accountType: 'MCA' }, { accountKey: 'k2', accountType: 'SMA', accountBalance: { ccy: 'USD' } }] };
  const report = await runPackage(pkg, { site: answering({ [LIST]: { status: 200, body: list }, [CYCLE(0, 'k1')]: cards([{ transactionId: 'z', transactionDt: '2026-10-10' }]) }) });
  assert.deepEqual(report.outputs.accounts.map((a) => [a.name, a.currency, a.kind, a.source]), [['MCA', 'CAD', 'credit_card', 'td_creditcard'], ['SMA', 'USD', 'savings', 'td_banking']]);
  assert.equal(report.outputs.balances, undefined, 'no balance listed, none sent');
  const [row] = report.outputs.transactions;
  assert.deepEqual([row.activity_type, row.amount, row.date, row.description], ['UNKNOWN', '0.00', '2026-10-10', '']);
});

test('an account of no type at all is named for TD', async () => {
  const report = await runPackage(pkg, { site: answering({ [LIST]: { status: 200, body: { accountList: [{ accountKey: 'k9' }] } } }) });
  assert.equal(report.outputs.accounts[0].name, 'TD account');
  // No statement to read: the runner that reads no PDFs (pdf_unavailable) isn't mentioned.
  assert.deepEqual(report.logs, ["account 1 is of a type this adapter doesn't read (undefined)"]);
});

const windows = (rows) => ({ status: 200, body: { transactionList: { transactions: rows } } });

test("a bank account's history: TD's kinds of row, in windows of 60 days back to the last import, rows before it left out", async () => {
  const report = await runPackage(pkg);
  const a1 = report.outputs.transactions.filter((t) => t.account_id === 'tdk-a1');
  assert.deepEqual(a1.map((t) => [t.canonical_id, t.date, t.activity_type, t.sub_type, t.amount]), [
    ['tdb-a1-3107', '2026-11-14', 'POS', null, '-23.40'],
    ['tdb-a1-3101', '2026-10-31', 'DEPOSIT', null, '2104.55'],
    ['tdb-a1-3096', '2026-10-15', 'E_TRANSFER', 'SEND', '-80.00'],
    ['tdb-a1-3090', '2026-09-12', 'FEE', null, '-4.95'],
  ]);
  const b2 = report.outputs.transactions.filter((t) => t.account_id === 'tdk-b2' && t.source === 'td_banking');
  assert.deepEqual(b2.map((t) => t.activity_type), ['INTEREST', 'TRANSFER']);
  assert.deepEqual(report.logs.filter((l) => l.startsWith('account history')), [
    "account history: TD's online history ends before 2026-09-20",
    'account history: the rest is in its 1 eStatements, read: 4 rows',
  ]);
});

test('without a last import, every window TD serves (thirty at most); a row with no amount, and a window with no list', async () => {
  const report = await runPackage(pkg, { setup: { since: undefined }, site: answering({ [HISTORY('tdk-a1')]: windows([{ transactionId: 'w', date: '2026-01-01' }]), [HISTORY('tdk-b2')]: { status: 200, body: {} } }) });
  assert.equal(report.requests.filter((r) => r.url === HISTORY('tdk-a1')).length, 30);
  const [row] = report.outputs.transactions.filter((t) => t.account_id === 'tdk-a1');
  assert.deepEqual([row.activity_type, row.amount, row.description], ['UNKNOWN', '0.00', '']);
  assert.equal(report.outputs.transactions.filter((t) => t.account_id === 'tdk-b2').length, 0);
  // Every statement is saved without a last import, the older year's too.
  assert.ok(report.requests.some((r) => r.url === ESTMT('documentlist?accountKey=tdk-b2&period=2025&documentType=ESTMT')));
});

test("a bank row TD dates after today (a transfer's effective date, the next business day) is dated today, with today's balance that is already without it", async () => {
  const report = await runPackage(pkg, { site: answering({ [HISTORY('tdk-a1')]: windows([{ transactionId: 'tfr', date: '2099-01-02', description: 'TFR-TO C/C', withdrawalAmt: 790.75, transactionType: 'TRF' }]) }) });
  // The harness's clock: the day of the balance EasyWeb shows today.
  const today = report.outputs.balances.find((b) => b.account_id === 'tdk-a1' && b.source === 'td_banking').date;
  assert.equal(today, '2026-11-20');
  const [row] = report.outputs.transactions.filter((t) => t.account_id === 'tdk-a1');
  assert.deepEqual([row.date, row.amount, row.activity_type], [today, '-790.75', 'TRANSFER']);
});

test("a bank row is dated the day its money moved (eventDttm), as a Toronto day", async () => {
  const rows = [
    { transactionId: 'local', date: '2026-11-23', postedOnDate: '2026-11-23', eventDttm: '2026-11-20T14:03:00', withdrawalAmt: 1, transactionType: 'TRF' },
    { transactionId: 'offset', date: '2026-11-23', eventDttm: '2026-11-19T23:30:00-05:00', withdrawalAmt: 2 },
    // 02:30 UTC on Nov 19 is still Nov 18 in Toronto.
    { transactionId: 'utc', date: '2026-11-23', eventDttm: '2026-11-19T02:30:00.000Z', withdrawalAmt: 3 },
    { transactionId: 'utc0', date: '2026-11-23', eventDttm: '2026-11-17T12:00:00+00:00', withdrawalAmt: 4 },
    // Not a date, or not a time: its `date`.
    { transactionId: 'none', date: '2026-11-10', eventDttm: 'soon', withdrawalAmt: 5 },
    { transactionId: 'bad', date: '2026-11-11', eventDttm: '2026-13-45T99:99:99Z', withdrawalAmt: 6 },
  ];
  const report = await runPackage(pkg, { site: answering({ [HISTORY('tdk-a1')]: windows(rows) }) });
  assert.deepEqual(report.outputs.transactions.filter((t) => t.account_id === 'tdk-a1').map((t) => [t.canonical_id, t.date]), [
    ['local', '2026-11-20'], ['offset', '2026-11-19'], ['utc', '2026-11-18'], ['utc0', '2026-11-17'], ['none', '2026-11-10'], ['bad', '2026-11-11'],
  ]);
});

test("the window TD's horizon falls in is read from the earliest day TD accepts; reaching the last import or not", async () => {
  // TD serves windows starting 2026-09-05 or later; 2026-07-22..2026-09-20 is refused.
  const horizon = (body) => (body.startDt < '2026-09-05' ? { status: 400 } : windows([{ transactionId: `p-${body.startDt}`, date: '2026-09-10', depositAmt: 1 }]));
  const short = await runPackage(pkg, { site: answering({ [HISTORY('tdk-b2')]: horizon }) });
  const asked = short.requests.filter((r) => r.url === HISTORY('tdk-b2'));
  assert.ok(asked.length <= 2 + 7, `about six asks to find the horizon, not ${asked.length}`);
  assert.deepEqual(short.outputs.transactions.filter((t) => t.account_id === 'tdk-b2' && t.source === 'td_banking').map((t) => t.canonical_id), ['p-2026-09-21', 'p-2026-09-05']);
  assert.deepEqual(short.logs.filter((l) => l.startsWith('account history')), [
    "account history: TD's online history starts 2026-09-05",
    // Only its statement's row before the API's first (2026-09-05) is kept.
    'account history: the rest is in its 1 eStatements, read: 1 rows',
  ]);
  assert.equal(short.result.outcome, 'complete', 'its eStatements are the rest');
  const reached = await runPackage(pkg, { setup: { since: '2026-09-10' }, site: answering({ [HISTORY('tdk-b2')]: horizon }) });
  assert.deepEqual(reached.outputs.transactions.filter((t) => t.account_id === 'tdk-b2').map((t) => t.canonical_id), ['p-2026-09-21', 'p-2026-09-05']);
  assert.deepEqual(reached.logs.filter((l) => l.startsWith('account history')), ["account history: TD's online history starts 2026-09-05"], 'no statements needed');
  assert.equal(reached.result.outcome, 'complete');
});

test("a bank account's history that fails at once fails it; a refused session signs out", async () => {
  const failed = await runPackage(pkg, { site: answering({ [HISTORY('tdk-a1')]: { status: 500 } }) });
  assert.deepEqual(failed.result.accounts, [{ account_id: 'tdk-a1', reason: 'its history answered 500' }]);
  assert.equal(failed.result.outcome, 'partial');
  for (const status of [401, 403]) {
    const out = await runPackage(pkg, { site: answering({ [HISTORY('tdk-b2')]: { status } }) });
    assert.deepEqual([out.result.outcome, out.result.reason], ['signed_out', 'EasyWeb wants you to sign in']);
    assert.equal(out.files.length, 0);
  }
});

test('the eStatements are saved from their bytes, with their periods: those since the last import, each year listed before its documents', async () => {
  const report = await runPackage(pkg);
  assert.deepEqual(report.outputs.statements, [
    { account_id: 'tdk-b2', institution_name: 'TD', source: 'td_estatement', file: 'file-1', period_start: '2026-08-29', period_end: '2026-09-30' },
    { account_id: 'tdk-c4', institution_name: 'TD', source: 'td_estatement', file: 'file-2', period_start: '2026-08-29', period_end: '2026-10-08' },
  ]);
  assert.deepEqual(report.files.map((f) => [f.name, f.media_type]), [['td-statement-1-2026-09-30.pdf', 'application/pdf'], ['td-statement-2-2026-10-08.pdf', 'application/pdf']]);
  const asked = report.requests.filter((r) => r.url.includes('/edelivery/')).map((r) => r.url.split('/estmt/')[1]);
  assert.deepEqual(asked, [
    'accountlist',
    'documentfilter?accountKey=tdk-b2',
    'documentlist?accountKey=tdk-b2&period=2026&documentType=ESTMT',
    'documentdetail?documentKey=tdd-b2-0930',
    'documentfilter?accountKey=tdk-c4',
    'documentlist?accountKey=tdk-c4&period=2026&documentType=CCSTMT',
    'documentdetail?documentKey=tdd-c4-1008',
  ]);
});

test("a statement's period, read from its name or not, and one that fails or comes empty", async () => {
  const list = (name) => ({ status: 200, body: { documentList: [{ documentId: 'tdd-b2-0930', name }] } });
  const named = async (name) => (await runPackage(pkg, {
    setup: { since: '2025-12-01' },
    site: answering({ [ESTMT('documentlist?accountKey=tdk-b2&period=2026&documentType=ESTMT')]: list(name), [ESTMT('documentlist?accountKey=tdk-b2&period=2025&documentType=ESTMT')]: { status: 200, body: {} } }),
  })).outputs.statements.find((s) => s.account_id === 'tdk-b2');
  assert.deepEqual([(await named('Savings_Dec_29-Jan_31_2026')).period_start], ['2025-12-29']);
  for (const name of ['Statement', 'Savings_Foo_29-Bar_31_2026', 'Visa_Foo_08-2026', undefined]) {
    const s = await named(name);
    assert.equal('period_end' in s, false, String(name));
  }
  const failed = await runPackage(pkg, { site: answering({ [ESTMT('documentdetail?documentKey=tdd-b2-0930')]: { status: 500 } }) });
  assert.deepEqual(failed.result.accounts, [{ account_id: 'tdk-b2', reason: "a statement of 2026 didn't load (answered 500)" }]);
  const empty = await runPackage(pkg, { site: answering({ [ESTMT('documentdetail?documentKey=tdd-c4-1008')]: { status: 200, body: { document: {} } } }) });
  assert.deepEqual(empty.result.accounts, [{ account_id: 'tdk-c4', reason: 'a statement of 2026 came empty' }]);
  const twice = { status: 200, body: { documentList: [{ documentId: 'tdd-b2-0930', name: 'Savings_Aug_29-Sep_30_2026' }, { documentId: 'gone', name: 'Savings_Sep_30-Oct_31_2026' }] } };
  const after = await runPackage(pkg, { site: answering({ [ESTMT('documentlist?accountKey=tdk-b2&period=2026&documentType=ESTMT')]: twice }) });
  assert.deepEqual(after.result.accounts, [{ account_id: 'tdk-b2', reason: "a statement of 2026 didn't load (answered 404); statements saved before it: 1" }]);
});

test("statements EasyWeb didn't open: an account whose history needed them fails, saying what to do", async () => {
  const closed = await runPackage(pkg, { site: answering({ [ESTMT('accountlist')]: { status: 403 } }) });
  assert.deepEqual(closed.result.accounts, [{ account_id: 'tdk-b2', reason: "its history before TD's online horizon is in its eStatements, which EasyWeb didn't open: open Statements & Documents in EasyWeb once, then run again" }]);
  assert.match(closed.logs.at(-1), /^eStatements: not open \(answered 403\)/);
  const unlisted = await runPackage(pkg, { site: answering({ [ESTMT('accountlist')]: { status: 200, body: {} } }) });
  assert.deepEqual(unlisted.result.accounts.map((a) => a.account_id), ['tdk-b2']);
  const broken = await runPackage(pkg, { site: answering({ [ESTMT('documentfilter?accountKey=tdk-c4')]: { status: 500 } }) });
  assert.deepEqual(broken.result.accounts, [{ account_id: 'tdk-c4', reason: "its eStatements didn't load (answered 500)" }]);
  const none = await runPackage(pkg, { site: answering({ [ESTMT('documentfilter?accountKey=tdk-c4')]: { status: 200, body: {} } }) });
  assert.equal(none.outputs.statements.length, 1);
  const empty = await runPackage(pkg, { site: answering({ [ESTMT('documentlist?accountKey=tdk-c4&period=2026&documentType=CCSTMT')]: { status: 200, body: {} } }) });
  assert.equal(empty.outputs.statements.length, 1);
});

// -- The pages it opens when EasyWeb's older pages aren't open (ADR-1002 decision 43) --

const ENTRY = 'https://easyweb.td.com/waw/ezw/servlet/TransferInFromNorthStarServlet';
const CARD_PAGE = (id) => `${ENTRY}?ezwTargetRoute=servlet/ca.tdbank.banking.servlet.AccountDetailsServlet&accountIdentifier=${id}`;
const STATEMENTS_PAGE = `${ENTRY}?ezwTargetRoute=servlet/com.td.estatement.servlet.EStatementAccountRepositoryServlet`;
const LANDED = 'https://easyweb.td.com/waw/webui/acct/';
const SUMMARY = 'https://easyweb.td.com/ms/uainq/v1/accounts/summary';
const NO_CARD_SESSION = 'open the card last in EasyWeb (click it on Accounts Overview after any other page, Statements & Documents too), then run again';
const NO_CARD_PAGE = "EasyWeb refused the card's history: open the card in EasyWeb, then run again";
/** The pages a run starts on (`ctx.extension.startedOn`): NorthStar's Accounts Overview (the harness's page), and the WAW app. */
const NORTHSTAR = { host: 'easyweb.td.com', path: '/ui/ew/fs' };
const WAW = { host: 'easyweb.td.com', path: '/waw/webui/acct/' };

/** The extension's realm's ctx.extension, its waits kept, the run started on `startedOn` (NorthStar's, the harness's page). */
const realm = (startedOn = NORTHSTAR) => {
  const waits = [];
  return { waits, extension: { wait: async (ms) => waits.push(ms), ...(startedOn === null ? {} : { startedOn }) } };
};

/**
 * EasyWeb, whose card and eStatements calls are refused (`refusal`, 400 as
 * TD answers a card's) until the run's tab opened their page (`opens`: its
 * `{status, url}` where the page landed, by the page's URL), as a click
 * does, and the WAW app there started: its first `starting` calls after the
 * page are still refused, as while the app starts (the operator's trace of
 * 2026-12-31); `over(method, url, body, navigation)` answers first. The tab
 * starts on `from` (NorthStar's Accounts Overview): a `/waw/api/` call made
 * while it is on NorthStar finds no WAW session (403) and breaks the card's
 * (`broken`): its history is refused from then on (400), after its page
 * too, as the operator's retest of 1.3.2 saw (2026-12-31). `early` lists
 * those calls.
 */
function stateful({ opens = {}, over = () => undefined, open = { card: false, statements: false }, starting = 0, refusal = 400, from = NORTHSTAR.path } = {}) {
  const left = { card: 0, statements: 0 };
  const tab = { waw: from.startsWith('/waw/'), broken: false, early: [] };
  const site = answeringWith(pkg, (method, url, body, navigation) => {
    const mine = over(method, url, body, navigation);
    if (mine !== undefined) return mine;
    if (navigation && url.startsWith(ENTRY)) {
      const which = url.includes('AccountDetailsServlet') ? 'card' : 'statements';
      open[which] = true;
      left[which] = starting;
      const page = { status: 200, type: 'text/html', body: '<html></html>', url: LANDED, ...opens[url] };
      tab.waw = new URL(page.url).pathname.startsWith('/waw/');
      return page;
    }
    if (url.startsWith('https://easyweb.td.com/waw/api/') && !tab.waw) {
      tab.early.push(url);
      tab.broken = true;
      return { status: 403 };
    }
    if (tab.broken && url.startsWith('https://easyweb.td.com/waw/api/account/creditcard/transactions')) return { status: 400 };
    for (const [which, path] of [['card', 'account/creditcard/'], ['statements', 'edelivery/']]) {
      if (!url.startsWith(`https://easyweb.td.com/waw/api/${path}`)) continue;
      if (!open[which]) return { status: refusal };
      if (left[which] > 0) {
        left[which] -= 1;
        return { status: 400 };
      }
    }
    return undefined;
  });
  return { site, open, tab };
}

const pages = (report) => report.requests.filter((r) => r.navigation).map((r) => r.url);
const card = (report) => report.result.accounts.find((a) => a.account_id === 'tdk-c4');

test("its manifest: it may open EasyWeb's pages in the tab, and the SSO POST and card summary those pages send are declared, by the read-only rules", () => {
  assert.equal(pkg.manifest.version, '1.3.4');
  assert.equal(pkg.manifest.capabilities.navigate, true);
  assert.ok(pkg.manifest.writes.some((w) => w.method === 'POST' && w.url === 'https://easyweb.td.com/waw/api/ssologin'));
  assert.ok(pkg.manifest.writes.some((w) => w.method === 'POST' && w.url === 'https://easyweb.td.com/ms/clty/v1/summary/card'));
  assert.equal(readOnlyRefusal(pkg.manifest), null);
  assert.ok(!pkg.manifest.writes.some((w) => w.url.includes('sendnotification')));
});

test("the synthetic EasyWeb as the operator's retest of 1.3.2 saw it: a card asked from NorthStar before its page is refused after its page too, the WAW app's own call as well; asked from the WAW app first, it reads", async () => {
  // 1.3.2's way: the cycle first, then the card's page, then the cycle again.
  const early = `defineAdapter(async (ctx) => {
    const cycle = ${JSON.stringify(CYCLE(0))};
    ctx.log(String((await ctx.fetch(cycle)).status));
    await ctx.page.navigate(${JSON.stringify(CARD_PAGE('tdi-c4-SYNTHETIC'))});
    ctx.log(String((await ctx.fetch(cycle)).status));
  });`;
  const { extension } = realm();
  const northstar = stateful();
  assert.deepEqual((await runPackage(pkg, { site: northstar.site, source: early, extension })).logs, ['403', '400']);
  assert.deepEqual([northstar.tab.broken, northstar.tab.early], [true, [CYCLE(0)]]);
  const waw = stateful({ from: WAW.path });
  assert.deepEqual((await runPackage(pkg, { site: waw.site, source: early, extension })).logs, ['400', '200']);
  assert.equal(waw.tab.broken, false);
});

test("started on NorthStar's Accounts Overview: no /waw/api/ call before its page opened; the card's page first (its id from the summary), then the whole run as when it was", async () => {
  const { site, tab } = stateful();
  const { waits, extension } = realm();
  const report = await runPackage(pkg, { site, extension });
  assert.deepEqual(tab.early, [], 'nothing asked of /waw/api/ from NorthStar');
  assert.equal(tab.broken, false);
  assert.deepEqual(expectedOf(report).outputs, pkg.expected.outputs);
  assert.deepEqual([report.result.outcome, report.result.accounts], [pkg.expected.result.outcome, pkg.expected.result.accounts]);
  // The card's page before any /waw/api/ call (then Statements & Documents, refused from the WAW app), each said once in the log.
  const waw = report.requests.map((r, i) => [r, i]).filter(([r]) => r.url.startsWith('https://easyweb.td.com/waw/'));
  assert.equal(waw[0][0].url, CARD_PAGE('tdi-c4-SYNTHETIC'));
  assert.deepEqual(pages(report), [CARD_PAGE('tdi-c4-SYNTHETIC'), STATEMENTS_PAGE]);
  assert.ok(report.logs.includes("opened the card's page in EasyWeb to read it (account 3)"));
  assert.ok(report.logs.includes('opened Statements & Documents in EasyWeb to read the eStatements'));
  assert.deepEqual(waits, [4000], 'it landed and answered: only the wait for the app after the card\'s page');
  const order = report.requests.map((r) => r.url).filter((u) => [SUMMARY, CYCLE(0), CARD_PAGE('tdi-c4-SYNTHETIC')].includes(u));
  assert.deepEqual(order, [SUMMARY, CARD_PAGE('tdi-c4-SYNTHETIC'), CYCLE(0)]);
  assert.deepEqual(report.result.refusals, []);
  // A runner that doesn't say where the run started: the same, as on NorthStar.
  const unnamed = stateful();
  const quiet = await runPackage(pkg, { site: unnamed.site, extension: realm(null).extension });
  assert.deepEqual([unnamed.tab.early, pages(quiet)], [[], [CARD_PAGE('tdi-c4-SYNTHETIC'), STATEMENTS_PAGE]]);
  assert.deepEqual(expectedOf(quiet).outputs, pkg.expected.outputs);
  // Another site's page is no WAW app either.
  const elsewhere = stateful();
  await runPackage(pkg, { site: elsewhere.site, extension: realm({ host: 'webbroker.td.com', path: '/waw/x' }).extension });
  assert.deepEqual(elsewhere.tab.early, []);
});

test("started in EasyWeb's WAW app (/waw/): each call asked first, its page opened only when refused, then the whole run as when it was", async () => {
  const { site, tab } = stateful({ from: WAW.path });
  const { waits, extension } = realm(WAW);
  const report = await runPackage(pkg, { site, extension });
  assert.equal(tab.broken, false);
  assert.deepEqual(expectedOf(report).outputs, pkg.expected.outputs);
  assert.deepEqual([report.result.outcome, report.result.accounts], [pkg.expected.result.outcome, pkg.expected.result.accounts]);
  assert.deepEqual(pages(report), [CARD_PAGE('tdi-c4-SYNTHETIC'), STATEMENTS_PAGE]);
  const order = report.requests.map((r) => r.url).filter((u) => [SUMMARY, CYCLE(0), CARD_PAGE('tdi-c4-SYNTHETIC'), ESTMT('accountlist'), STATEMENTS_PAGE].includes(u));
  assert.deepEqual(order, [CYCLE(0), SUMMARY, CARD_PAGE('tdi-c4-SYNTHETIC'), CYCLE(0), ESTMT('accountlist'), STATEMENTS_PAGE, ESTMT('accountlist')]);
  assert.deepEqual(waits, [4000]);
  // Both open already (the person opened the card last): no page at all.
  const open = await runPackage(pkg, { site: stateful({ from: WAW.path, open: { card: true, statements: true } }).site, extension });
  assert.deepEqual(pages(open), []);
  assert.deepEqual(expectedOf(open).outputs, pkg.expected.outputs);
});

test("a card's id from the accounts' summary by its accountKey, never the account list's; a page that didn't reach EasyWeb's accounts gets a moment", async () => {
  // Accounts Overview never asks the list for an accountIdentifier: one there is not the card's page.
  const listed = {
    accountList: [
      { accountKey: 'tdk-a1', accountType: 'PDA', accountBalance: { amt: 1, ccy: 'CAD' } },
      { accountKey: 'tdk-c4', accountType: 'VSA', accountIdentifier: 'tdi-listed-SYNTHETIC', accountBalance: { amt: 1, ccy: 'CAD' } },
    ],
  };
  const { site } = stateful({ opens: { [CARD_PAGE('tdi-c4-SYNTHETIC')]: { url: 'https://easyweb.td.com/waw/ezw/blank.jsp' } }, over: (m, url) => (url === LIST ? { status: 200, body: listed } : undefined) });
  const { waits, extension } = realm();
  const report = await runPackage(pkg, { site, extension });
  assert.deepEqual(pages(report)[0], CARD_PAGE('tdi-c4-SYNTHETIC'));
  assert.ok(!pages(report).some((u) => u.includes('tdi-listed-SYNTHETIC')));
  assert.equal(report.requests.filter((r) => r.url === SUMMARY).length, 1);
  assert.deepEqual(waits, [2000, 4000]);
  assert.ok(report.logs.includes("EasyWeb's page stopped at /waw/ezw/blank.jsp, before its accounts"));
  assert.ok(report.outputs.transactions.some((t) => t.account_id === 'tdk-c4' && t.source === 'td_creditcard'));
  // Stopped off the older pages (a NorthStar page): the eStatements' page is still opened before their call.
  const off = stateful({ opens: { [CARD_PAGE('tdi-c4-SYNTHETIC')]: { url: 'https://easyweb.td.com/ui/ew/fs' } } });
  const back = await runPackage(pkg, { site: off.site, extension: realm().extension });
  assert.equal(pages(back).at(-1), STATEMENTS_PAGE);
  assert.ok(!off.tab.early.some((u) => u.includes('/edelivery/')), JSON.stringify(off.tab.early));
});

test("a card whose page can't be opened, or whose session its page didn't open, says what to do; the page's own calls are never sent by it", async () => {
  const { extension } = realm();
  // No id anywhere: the summary failing, not JSON, or naming no such card; from NorthStar nothing of the card is asked.
  for (const answer of [{ status: 500 }, { status: 200, type: 'text/html', body: '<html>' }, { status: 200, body: { financialSummaries: {} } }, { status: 200, body: { financialSummaries: { personalSummary: { profileGroups: [{}, { productGroups: [{}] }] } } } }]) {
    const { site, tab } = stateful({ over: (m, url) => (url === SUMMARY ? answer : undefined) });
    const report = await runPackage(pkg, { site, extension });
    assert.equal(card(report).reason, NO_CARD_SESSION);
    assert.ok(!pages(report).some((u) => u.includes('AccountDetailsServlet')));
    assert.ok(!report.requests.some((r) => r.url === CYCLE(0)));
    assert.deepEqual(tab.early, []);
    assert.ok(report.logs.includes("account 3: EasyWeb's accounts don't say how to open the card's page"));
  }
  // Opened, and still refused.
  const { site } = stateful({ over: (m, url) => (url.startsWith('https://easyweb.td.com/waw/api/account/creditcard/') ? { status: 403 } : undefined) });
  const still = await runPackage(pkg, { site, extension });
  assert.equal(card(still).reason, NO_CARD_PAGE);
  // Without the extension's runner (Il Conto's harness and apps open no pages): what to open, as before, nothing opened.
  const plain = await runPackage(pkg, { site: stateful().site });
  assert.equal(card(plain).reason, NO_CARD_SESSION);
  assert.deepEqual(pages(plain), []);
  assert.deepEqual(plain.result.refusals, []);
  assert.ok(!still.requests.some((r) => r.url.includes('/ssologin')));
});

test("the eStatements refused from the WAW app: Statements & Documents opened in the tab, then read; still refused, or failing otherwise, what to do", async () => {
  const { extension } = realm(WAW);
  const { site } = stateful({ from: WAW.path, open: { card: true, statements: false } });
  const report = await runPackage(pkg, { site, extension });
  assert.deepEqual(expectedOf(report).outputs, pkg.expected.outputs);
  assert.deepEqual(pages(report), [STATEMENTS_PAGE]);
  const asked = report.requests.filter((r) => r.url === ESTMT('accountlist') || r.navigation).map((r) => r.url);
  assert.deepEqual(asked, [ESTMT('accountlist'), STATEMENTS_PAGE, ESTMT('accountlist')]);
  // Still refused after it: the account whose history needed them fails, as before.
  const closed = await runPackage(pkg, { site: stateful({ from: WAW.path, open: { card: true, statements: false }, over: (m, url) => (url === ESTMT('accountlist') ? { status: 403 } : undefined) }).site, extension });
  assert.deepEqual(closed.result.accounts.map((a) => a.account_id), ['tdk-b2']);
  assert.match(closed.logs.at(-1), /^eStatements: not open \(answered 403\)/);
  // Another failure opens nothing.
  const broken = await runPackage(pkg, { site: answering({ [ESTMT('accountlist')]: { status: 500 } }), extension });
  assert.deepEqual(pages(broken), []);
  assert.match(broken.logs.at(-1), /^eStatements: not open \(answered 500\)/);
});

test("started on NorthStar without a card: Statements & Documents opened before the eStatements are asked, then read", async () => {
  const banks = { accountList: [{ accountKey: 'tdk-b2', accountType: 'SDA', accountBalance: { amt: 1, ccy: 'CAD' } }] };
  const { site, tab } = stateful({ over: (m, url) => (url === LIST ? { status: 200, body: banks } : undefined) });
  const report = await runPackage(pkg, { site, extension: realm().extension });
  assert.deepEqual(tab.early, []);
  assert.deepEqual(pages(report), [STATEMENTS_PAGE]);
  const asked = report.requests.filter((r) => r.url === ESTMT('accountlist') || r.navigation).map((r) => r.url);
  assert.deepEqual(asked, [STATEMENTS_PAGE, ESTMT('accountlist')]);
  assert.ok(report.outputs.statements.some((s) => s.account_id === 'tdk-b2'));
});

test('a page it opens that lands on the sign-in, or answers refused, ends the run signed out', async () => {
  const signIn = { url: 'https://authentication.td.com/uap-ui/?SYNTHETIC=1' };
  for (const [opens, from, start] of [[{ [CARD_PAGE('tdi-c4-SYNTHETIC')]: signIn }, 'card', NORTHSTAR], [{ [CARD_PAGE('tdi-c4-SYNTHETIC')]: { status: 403 } }, 'card', NORTHSTAR], [{ [STATEMENTS_PAGE]: signIn }, 'statements', WAW]]) {
    const { site } = stateful({ opens, from: start.path, open: { card: from === 'statements', statements: false } });
    const report = await runPackage(pkg, { site, extension: realm(start).extension });
    assert.deepEqual([report.result.outcome, report.result.reason], ['signed_out', 'EasyWeb wants you to sign in'], from);
  }
  // The summary refused is the same.
  const { site } = stateful({ over: (m, url) => (url === SUMMARY ? { status: 401 } : undefined) });
  assert.equal((await runPackage(pkg, { site, extension: realm().extension })).result.outcome, 'signed_out');
});

test("it never takes the tab back to Accounts Overview, whose NorthStar pages POST transferout and sendnotification: only the older pages' entry is opened", async () => {
  const { extension } = realm();
  const runs = [
    await runPackage(pkg, { site: stateful().site, extension }),
    await runPackage(pkg, { site: stateful({ from: WAW.path, open: { card: true, statements: false } }).site, extension: realm(WAW).extension }),
    await runPackage(pkg, { site: stateful({ opens: { [CARD_PAGE('tdi-c4-SYNTHETIC')]: { url: 'https://easyweb.td.com/waw/ezw/blank.jsp' } } }).site, extension }),
  ];
  for (const report of runs) {
    assert.ok(pages(report).length > 0);
    for (const url of pages(report)) {
      assert.ok(url.startsWith(`${ENTRY}?`), url);
      assert.doesNotMatch(url, /OCATransferInServlet|FinancialSummaryServlet|\/ui\/ew\/fs/);
    }
    assert.ok(!report.requests.some((r) => /transferout|sendnotification/.test(r.url)));
  }
  // Its one way to open a page is the entry's.
  assert.deepEqual(pkg.source.match(/ctx\.page\.navigate\([^)]*\)/g), ['ctx.page.navigate(`${ENTRY}?ezwTargetRoute=${route}${which}`)']);
  assert.doesNotMatch(pkg.source, /history\.(back|go)/);
});

test("a card's session opens once EasyWeb's app has started after its page: refused (400) meanwhile, its first cycle is asked again, with pauses, until it answers", async () => {
  const { waits, extension } = realm();
  const report = await runPackage(pkg, { site: stateful({ starting: 2 }).site, extension });
  assert.deepEqual(expectedOf(report).outputs, pkg.expected.outputs);
  assert.deepEqual([report.result.outcome, report.result.accounts], [pkg.expected.result.outcome, pkg.expected.result.accounts]);
  // Its page first (from NorthStar), then refused twice while the app started (and the eStatements' once each), then read.
  const order = report.requests.map((r) => r.url).filter((u) => [CYCLE(0), CARD_PAGE('tdi-c4-SYNTHETIC')].includes(u));
  assert.deepEqual(order, [CARD_PAGE('tdi-c4-SYNTHETIC'), CYCLE(0), CYCLE(0), CYCLE(0)]);
  assert.deepEqual(waits, [4000, 250, 500, 250, 500], 'the card\'s wait and pauses, then the eStatements\'');
  assert.equal(report.logs.filter((l) => l === "EasyWeb's accounts app is still starting: asking again while it does").length, 2);
  assert.deepEqual(pages(report), [CARD_PAGE('tdi-c4-SYNTHETIC'), STATEMENTS_PAGE]);
});

/** A card's page's wait (OPENED_MS) and `started()`'s pauses after it. */
const HOP = [4000, 250, 500, 1000, 2000, 2000];

test("a card EasyWeb refuses once its app has started: after each page a wait, then about 6 s of pauses; its page opened twice at most, then said", async () => {
  const { waits, extension } = realm();
  const report = await runPackage(pkg, { site: stateful({ starting: 1000, open: { card: false, statements: true } }).site, extension });
  assert.equal(card(report).reason, NO_CARD_PAGE);
  assert.deepEqual(waits, [...HOP, ...HOP]);
  assert.deepEqual(pages(report), [CARD_PAGE('tdi-c4-SYNTHETIC'), CARD_PAGE('tdi-c4-SYNTHETIC')], 'two pages, no third');
  assert.equal(report.requests.filter((r) => r.url === CYCLE(0)).length, 12);
  assert.ok(report.logs.includes("EasyWeb still refused the card's history, so the run opened the card's page again (account 3)"));
  // From the WAW app the same, after the ask before its page.
  const waw = realm(WAW);
  const after = await runPackage(pkg, { site: stateful({ from: WAW.path, starting: 1000, open: { card: false, statements: true } }).site, extension: waw.extension });
  assert.equal(card(after).reason, NO_CARD_PAGE);
  assert.deepEqual(waw.waits, [...HOP, ...HOP]);
  assert.equal(pages(after).length, 2);
  assert.equal(after.requests.filter((r) => r.url === CYCLE(0)).length, 13);
  // A card's cycle failing otherwise after its page isn't asked again, nor its page opened again.
  const broken = realm();
  const failing = stateful({ over: (m, url) => (url === CYCLE(0) ? { status: 500 } : undefined) });
  const once = await runPackage(pkg, { site: failing.site, extension: broken.extension });
  assert.deepEqual(broken.waits, [4000]);
  assert.equal(pages(once).filter((u) => u.includes('AccountDetailsServlet')).length, 1);
  assert.equal(card(once).reason, NO_CARD_PAGE);
});

/**
 * EasyWeb as the operator's trace of 1.3.3 saw it after a sign-in: the card's
 * history refused after its first page (`refusedPages` of them), the app's
 * own call too, and read after the next. `events` keeps the run's waits and
 * asks in their order.
 */
function hops(refusedPages, startedOn = NORTHSTAR) {
  const events = [];
  let opened = 0;
  const { site } = stateful({
    from: startedOn.path,
    over: (m, url, body, navigation) => {
      events.push(url);
      if (navigation && url === CARD_PAGE('tdi-c4-SYNTHETIC')) opened += 1;
      return url === CYCLE(0) && opened <= refusedPages ? { status: 400 } : undefined;
    },
  });
  const extension = { startedOn, wait: async (ms) => events.push(ms) };
  return { site, extension, events };
}

test("the card's history refused for good after its first page (the trace of 1.3.3, after a sign-in): its page opened again, said, and the card read", async () => {
  const { site, extension, events } = hops(1);
  const report = await runPackage(pkg, { site, extension });
  assert.deepEqual(expectedOf(report).outputs, pkg.expected.outputs);
  assert.deepEqual([report.result.outcome, report.result.accounts], [pkg.expected.result.outcome, pkg.expected.result.accounts]);
  assert.deepEqual(pages(report), [CARD_PAGE('tdi-c4-SYNTHETIC'), CARD_PAGE('tdi-c4-SYNTHETIC'), STATEMENTS_PAGE]);
  const said = report.logs.filter((l) => /the card's page/.test(l));
  assert.deepEqual(said, ["opened the card's page in EasyWeb to read it (account 3)", "EasyWeb still refused the card's history, so the run opened the card's page again (account 3)"]);
  // Each page, its wait, then its asks: six refused after the first, one read after the second.
  const card0 = events.filter((e) => typeof e === 'number' || e === CYCLE(0) || e === CARD_PAGE('tdi-c4-SYNTHETIC'));
  const first = [CARD_PAGE('tdi-c4-SYNTHETIC'), 4000, CYCLE(0), 250, CYCLE(0), 500, CYCLE(0), 1000, CYCLE(0), 2000, CYCLE(0), 2000, CYCLE(0)];
  assert.deepEqual(card0.slice(0, first.length + 3), [...first, CARD_PAGE('tdi-c4-SYNTHETIC'), 4000, CYCLE(0)]);
});

test("both of a card's pages refused: NO_CARD_PAGE after exactly two; from the WAW app the same", async () => {
  for (const start of [NORTHSTAR, WAW]) {
    const { site, extension } = hops(2, start);
    const report = await runPackage(pkg, { site, extension });
    assert.equal(card(report).reason, NO_CARD_PAGE, start.path);
    assert.equal(pages(report).filter((u) => u === CARD_PAGE('tdi-c4-SYNTHETIC')).length, 2, start.path);
    assert.equal(report.result.outcome, 'partial');
  }
});

test("after a card's page the run waits before its first ask of the card", async () => {
  const { site, extension, events } = hops(0);
  await runPackage(pkg, { site, extension });
  const page = events.indexOf(CARD_PAGE('tdi-c4-SYNTHETIC'));
  const ask = events.indexOf(CYCLE(0));
  assert.ok(page >= 0 && ask > page);
  assert.deepEqual(events.slice(page + 1, ask).filter((e) => typeof e === 'number'), [4000]);
  assert.equal(events[ask - 1], 4000, 'the wait comes right before the ask');
});

test("the eStatements refused with 400, as TD refuses a card: Statements & Documents opened, asked again while its app starts; without the extension's runner, what to do", async () => {
  const { waits, extension } = realm(WAW);
  const report = await runPackage(pkg, { site: stateful({ from: WAW.path, open: { card: true, statements: false }, starting: 1 }).site, extension });
  assert.deepEqual(expectedOf(report).outputs, pkg.expected.outputs);
  assert.deepEqual(pages(report), [STATEMENTS_PAGE]);
  assert.deepEqual(waits, [250]);
  const plain = await runPackage(pkg, { site: stateful({ open: { card: true, statements: false } }).site });
  assert.match(plain.logs.at(-1), /^eStatements: not open \(answered /);
  assert.deepEqual(pages(plain), []);
});
