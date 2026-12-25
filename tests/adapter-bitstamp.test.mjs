// SPDX-License-Identifier: AGPL-3.0-or-later
// The Bitstamp adapter (adapters/bitstamp) beyond its synthetic run: its
// transactions export, card purchases from the web history, Bitstamp's
// security check and throttling, and the session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { ADAPTERS, json, runAdapter, text } from './helpers/harness-x3b.mjs';

const DIR = path.join(ADAPTERS, 'bitstamp');
const STOPPED = "Bitstamp's security check holds back the card history until its Transaction History has loaded in this tab: press Open Transaction History, or open it in this tab, and the export then carries on";
const EXPORT = '/account/transactions/csv/export/';
const HISTORY = '/api-internal/users/me/history-transactions/';
const BALANCES = '/api-internal/users/me/balances/';
const HEADER = 'ID,Account,Type,Subtype,Datetime,Amount,Amount currency,Value,Value currency,Rate,Rate currency,Fee,Fee currency,Order ID';
const on = (pathname, answer) => (method, url) => (url.pathname === pathname ? answer(url) : undefined);
const csv = (...rows) => text([HEADER, ...rows].join('\r\n'), 200, 'text/csv');
const check = { ...text('<!doctype html><title>Security</title>', 200, 'text/html'), url: 'https://www.bitstamp.net/security/request-token/' };
// The web history's request with no range (the whole history, oldest first).
const whole = (url) => url.pathname === HISTORY && !url.searchParams.has('from_date');
/** 1000 synthetic trades of the web history, an hour apart, the last on `last`: as many as one request gives. */
const thousand = (last) => Array.from({ length: 1000 }, (_, i) => ({ type: 'Buy', timestamp: String(Date.parse(`${last}T06:00:00Z`) / 1000 - (999 - i) * 3600), amount: '0.00100000 BTC', value: '50.00 EUR', fee: '0.25 EUR', tradeAccount: 'Main Account' }));
const card = (amount, fee, at) => ({ type: 'Crypto currency purchase', timestamp: String(Math.floor(Date.parse(at) / 1000)), amount, fee, tradeAccount: 'Main Account' });
/**
 * Bitstamp's web history over `rows` (oldest first) as the operator's single requests found it
 * (2026-12-24): with no range, the first 1000 rows, oldest first, no paging; a window, its rows
 * newest first, refused 400 beyond 99 days. `asked` gets each request's [from, to] (null, null
 * for the whole one) and `refused` each window it refused.
 */
function cardsSite(rows, { asked = [], refused = [] } = {}) {
  return (url) => {
    if (whole(url)) {
      asked.push([null, null]);
      assert.equal(url.searchParams.get('sort'), 'asc');
      return json({ data: rows.slice(0, 1000) });
    }
    const [from, to] = [url.searchParams.get('from_date'), url.searchParams.get('to_date')];
    asked.push([from, to]);
    if ((Date.parse(to) - Date.parse(from)) / 864e5 > 99) {
      refused.push([from, to]);
      return json({ code: 'validation-error', message: 'SYNTHETIC', errors: { __all__: ['Time range must be at most 99 days.'] } }, 400);
    }
    const on = (r) => new Date(Number(r.timestamp) * 1000).toISOString().slice(0, 10);
    return json({ data: rows.filter((r) => on(r) >= from && on(r) <= to).reverse() });
  };
}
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

test('every request is a GET with the page cookies: the export once, the card history further back than a window in one request with no range', async () => {
  const seen = [];
  await runAdapter(DIR, { answer: (method, url, body, headers) => { seen.push({ method, url, headers }); } });
  assert.ok(seen.every((s) => s.method === 'GET' && s.headers.authorization === undefined));
  const exp = seen.filter((s) => s.url.pathname === EXPORT);
  assert.equal(exp.length, 1);
  assert.equal(exp[0].url.searchParams.get('fromDate'), '2026-01-01');
  assert.equal(exp[0].url.searchParams.get('withdrawal'), 'true');
  // Under 1000 rows: that one request is the whole history (the operator's 42 rows, 2026-12-24).
  const history = seen.filter((s) => s.url.pathname === HISTORY);
  assert.deepEqual(history.map((s) => s.url.search), ['?limit=1000&type=all&currency=all&tradeAccount=all&sort_by=datetime&sort=asc']);
});

test("the card history: under 1000 rows one request; at 1000, the windows from the last row's day to today, paced, each row once; a since one window covers, that window", async () => {
  // Under 1000 rows, the purchases before the run's since left out (the whole history answers them too).
  const asked = [];
  const few = await runAdapter(DIR, { answer: (m, url) => (url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? cardsSite([card('9.00 EUR', null, '2025-12-31T10:00:00Z'), card('10.00 EUR', null, '2026-03-01T10:00:00Z')], { asked })(url) : undefined) });
  assert.equal(few.result.outcome, 'complete');
  assert.deepEqual(asked, [[null, null]]);
  assert.deepEqual(few.outputs.transactions.map((t) => [t.date, t.amount]), [['2026-03-01', '10.00']]);
  // Exactly 1000: 999 trades a day apart and a purchase on the last row's day (2026-06-15), then that day's
  // second purchase and two more only the windows give.
  const rows = [];
  for (let i = 998; i >= 0; i -= 1) rows.push({ type: 'Buy', timestamp: String(Date.parse('2026-06-15T06:00:00Z') / 1000 - i * 86400), amount: '0.00100000 BTC', value: '50.00 EUR', fee: '0.25 EUR', tradeAccount: 'Main Account' });
  rows.splice(998, 0, card('40.00 EUR', '1.00 EUR', '2026-06-15T05:00:00Z'));
  rows.push(card('41.00 EUR', null, '2026-06-15T10:00:00Z'), card('42.00 EUR', null, '2026-07-01T10:00:00Z'), card('43.00 EUR', null, '2026-11-01T10:00:00Z'));
  assert.equal(rows.findIndex((r) => r.amount === '41.00 EUR'), 1000);
  const events = [];
  const refused = [];
  const many = await runAdapter(DIR, {
    extension: { wait: async (ms) => { events.push(['wait', ms]); } },
    answer: (m, url) => {
      if (url.pathname === EXPORT) return csv();
      if (url.pathname !== HISTORY) return undefined;
      events.push(['read', whole(url) ? null : url.searchParams.get('from_date'), whole(url) ? null : url.searchParams.get('to_date')]);
      return cardsSite(rows, { refused })(url);
    },
  });
  assert.equal(many.result.outcome, 'complete', JSON.stringify(many.result));
  assert.deepEqual(events, [['read', null, null], ['wait', 2000], ['read', '2026-08-23', '2026-11-20'], ['wait', 2000], ['read', '2026-06-15', '2026-08-22']]);
  assert.deepEqual(refused, []);
  const cards = many.outputs.transactions.filter((t) => t.sub_type === 'card').map((t) => [t.date, t.amount]).sort();
  assert.deepEqual(cards, [['2026-06-15', '39.00'], ['2026-06-15', '41.00'], ['2026-07-01', '42.00'], ['2026-11-01', '43.00']], 'the last day\'s purchase once');
  // An incremental run whose since one window covers: that window, nothing more.
  const recent = [];
  const one = await runAdapter(DIR, { since: '2026-09-01', answer: (m, url) => (url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? cardsSite(rows, { asked: recent })(url) : undefined) });
  assert.equal(one.result.outcome, 'complete');
  assert.deepEqual(recent, [['2026-09-01', '2026-11-20']]);
  assert.deepEqual(one.outputs.transactions.map((t) => [t.date, t.amount]), [['2026-11-01', '43.00']]);
});

test("no window the adapter asks for is over 99 days, Bitstamp's limit (its 400 validation-error is never provoked)", async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => card('1.00 EUR', null, new Date(Date.parse('2012-01-01T10:00:00Z') + i * 864e5).toISOString()));
  for (const since of [undefined, '2026-01-01', '2026-08-23', '2026-08-22', '2026-11-20', '2026-11-21']) {
    const asked = [];
    const refused = [];
    const report = await runAdapter(DIR, { since, answer: (m, url) => (url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? cardsSite(rows, { asked, refused })(url) : undefined) });
    assert.equal(report.result.outcome, 'complete', `${since}: ${JSON.stringify(report.result)}`);
    assert.deepEqual(refused, [], `since ${since}`);
    for (const [from, to] of asked.filter(([f]) => f !== null)) assert.ok((Date.parse(to) - Date.parse(from)) / 864e5 < 90, `${from} to ${to}`);
  }
  // Bitstamp's 400 itself fails the run: never taken for a stop.
  const said = await runAdapter(DIR, { since: '2026-10-01', answer: (m, url) => (url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? json({ code: 'validation-error' }, 400) : undefined) });
  assert.equal(said.result.outcome, 'failed');
});

test("without a last import it reads from Bitstamp's start", async () => {
  const froms = [];
  await runAdapter(DIR, { since: undefined, answer: (m, url) => { if (url.pathname === EXPORT) { froms.push(url.searchParams.get('fromDate')); return csv(); } if (url.pathname === HISTORY) return json({ data: [] }); return undefined; } });
  assert.deepEqual(froms, ['2011-08-01']);
});

test("Bitstamp's security check: on the export the run asks to confirm; on the card purchases it keeps the export and says the check stopped them", async () => {
  const start = await runAdapter(DIR, { answer: on(EXPORT, () => check) });
  assert.equal(start.result.outcome, 'signed_out');
  assert.match(start.result.reason, /confirm it's you/);
  const cards = await runAdapter(DIR, { answer: (m, url) => (url.pathname === HISTORY ? check : undefined) });
  assert.equal(cards.result.outcome, 'partial');
  assert.match(cards.result.accounts[0].reason, /^Bitstamp's security check holds back the card history until .*\(no card purchases were read\)$/);
  // Its last progress names the page whose load in the tab lifts the check, for the extension's "Open Transaction History".
  assert.deepEqual(cards.progress.at(-1), { message: STOPPED, needs_you: 'page', page: { url: 'https://www.bitstamp.net/account/transactions/', title: 'Transaction History' } });
  assert.equal(cards.outputs.transactions.filter((t) => t.sub_type === 'card').length, 0);
  assert.ok(cards.outputs.investments.length > 0);
  const balances = await runAdapter(DIR, { answer: on(BALANCES, () => check) });
  assert.equal(balances.result.outcome, 'signed_out');
});

test("Bitstamp's security check on an incremental run's one window: no card purchases were read, and the run says so", async () => {
  const first = await runAdapter(DIR, { since: '2026-10-01', answer: (m, url) => (url.pathname === EXPORT ? csv('1,Main Account,Market,Buy,2026-10-02T10:00:00Z,0.001,BTC,50.00,EUR,50000,EUR,0.25,EUR,1') : url.pathname === HISTORY && url.searchParams.get('to_date') === '2026-11-20' ? check : undefined) });
  assert.equal(first.result.outcome, 'partial');
  const { reason } = first.result.accounts[0];
  assert.match(reason, new RegExp(`^${STOPPED.replace(/[.()]/g, '\\$&')} \\(no card purchases were read\\)$`));
  assert.doesNotMatch(reason, /read (back )?to/, 'it names no day as read');
  assert.equal(first.outputs.transactions, undefined, 'no card purchase');
  assert.ok(first.outputs.investments.length > 0, 'the export is kept');
  assert.deepEqual(first.requests.filter((r) => new URL(r.url).pathname === HISTORY).map((r) => new URL(r.url).searchParams.get('from_date')), ['2026-10-01'], 'its one window, once');
});

test('months or years without a transaction: windows answering no rows, in any empty form, are empty and the walk goes on', async () => {
  // 1000 rows through 2019-03-04, then windows back to that day: no `data`, an empty list, null, an empty object.
  const old = Array.from({ length: 1000 }, (_, i) => ({ type: 'Buy', timestamp: String(Date.parse('2019-03-04T00:00:00Z') / 1000 - (999 - i) * 3600), amount: '0.00100000 BTC', value: '50.00 EUR', fee: '0.25 EUR' }));
  const later = card('40.00 EUR', '1.00 EUR', '2020-05-06T00:00:00Z');
  const empties = [{}, { data: [] }, { data: null }, { data: {} }];
  const windows = [];
  const report = await runAdapter(DIR, {
    since: undefined,
    answer: (m, url) => {
      if (url.pathname === EXPORT) return csv();
      if (url.pathname !== HISTORY) return undefined;
      if (whole(url)) return json({ data: old });
      const [from, to] = [url.searchParams.get('from_date'), url.searchParams.get('to_date')];
      windows.push(from);
      if (from <= '2020-05-06' && to >= '2020-05-06') return json({ data: [later] });
      return json(empties[(windows.length - 1) % empties.length]);
    },
  });
  assert.equal(report.result.outcome, 'complete', JSON.stringify(report.result));
  assert.equal(windows.at(-1), '2019-03-04', "the walk reached the last row's day");
  assert.deepEqual(report.outputs.transactions.map((t) => [t.date, t.amount, t.currency, t.sub_type]), [['2020-05-06', '39.00', 'EUR', 'card']]);
  // Rows in a form it doesn't know are no empty answer: the run fails rather than drop them, from a window or the whole history.
  for (const since of ['2026-10-01', '2026-01-01']) {
    const failed = await runAdapter(DIR, { since, answer: (m, url) => (url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? json({ data: 'SYNTHETIC rows' }) : undefined) });
    assert.equal(failed.result.outcome, 'failed', since);
  }
});

const CSRF = 'csrf.SYNTHETIC-7f3a9c2e51d0';
const security = (pathname, file) => ({ ...text(fs.readFileSync(path.join(DIR, 'pages', file), 'utf8'), 200, 'text/html'), url: `https://www.bitstamp.net${pathname}` });

test("the history is read in the person's own tab, one window after the other, each call with the page's CSRF header, and the tab never navigated", async () => {
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DIR, 'extension.json'), 'utf8')), { run_in: 'own_tab' });
  assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, 'adapter.json'), 'utf8')).capabilities.navigate, undefined, 'it may not navigate the person\'s tab');
  const seen = [];
  const report = await runAdapter(DIR, {
    answer: (method, url, body, headers, navigation) => {
      seen.push({ path: url.pathname, navigation, headers, to: url.searchParams.get('to_date') });
      return undefined;
    },
  });
  assert.equal(report.result.outcome, 'complete', JSON.stringify(report.result));
  assert.deepEqual(seen.filter((s) => s.path === HISTORY).map((s) => s.to), [null], 'the whole history once');
  assert.ok(!seen.some((s) => s.navigation), 'no page opened');
  const calls = seen.filter((s) => s.path === HISTORY || s.path === BALANCES);
  assert.ok(calls.length > 0 && calls.every((s) => s.headers['x-csrftoken'] === CSRF && s.headers['x-requested-with'] === 'XMLHttpRequest'), 'the CSRF header from its cookie');
  // Never a risk token of the page's: only its ordinary same-origin headers.
  assert.ok(seen.every((s) => !Object.keys(s.headers).some((h) => /castle|sentry|baggage/i.test(h))));
  assert.ok(report.requests.filter((r) => new URL(r.url).pathname === HISTORY).every((r) => new URL(r.url).searchParams.get('limit') === '1000'));
  assert.ok(!JSON.stringify(report).includes(CSRF), 'the cookie is never reported');
  // Without the cookie, no CSRF header (the session's cookies still go).
  const bare = [];
  await runAdapter(DIR, { setup: { cookies: {} }, answer: (m, url, b, headers) => { if (url.pathname === HISTORY) bare.push(headers); } });
  assert.ok(bare.length > 0 && bare.every((h) => h['x-csrftoken'] === undefined && h['x-requested-with'] === 'XMLHttpRequest'));
  // A last import of today or later: no window asked.
  const none = await runAdapter(DIR, { since: '2026-11-21', answer: (m, url) => (url.pathname === EXPORT ? csv() : undefined) });
  assert.equal(none.result.outcome, 'complete');
  assert.ok(!none.requests.some((r) => new URL(r.url).pathname === HISTORY));
});

test("a call that lands on Bitstamp's security page: its code form is the step-up; without one, Bitstamp's security check stopped the read, said as such", async () => {
  // `when(url)` lands there; the whole history answers 1000 rows through 2026-05-01, so windows follow.
  const landing = (file, pathname, when) => (method, url) => (url.pathname !== HISTORY ? undefined : when(url) ? security(pathname, file) : cardsSite(thousand('2026-05-01'))(url));
  const second = (url) => url.searchParams.get('to_date') === '2026-08-22';
  // The code form: on the whole history nothing was read; on a window, the days not read are named.
  for (const [at, read] of [[whole, 'no card purchases were read'], [second, "card purchases from 2026-05-01 to 2026-08-22 weren't read"]]) {
    const code = await runAdapter(DIR, { answer: landing('security-code.html', '/security/request-token/', at) });
    assert.equal(code.result.outcome, 'partial');
    assert.ok(code.result.accounts[0].reason.startsWith("Bitstamp asks you to confirm it's you: "), code.result.accounts[0].reason);
    assert.ok(code.result.accounts[0].reason.endsWith(` (${read})`), code.result.accounts[0].reason);
    assert.ok(!code.requests.some((r) => r.navigation), 'the tab is never sent to the security page');
    assert.ok(!code.progress.some((p) => p.needs_you === 'page'), 'a code to enter names no page to open');
  }
  // No code form (the operator's run of 2026-12-23: sent to /security/request-token/, no code asked; and window 38 of 2026-12-24).
  const first = (url) => url.searchParams.get('to_date') === '2026-11-20';
  const when = [[whole, 'no card purchases were read'], [first, "card purchases from 2026-05-01 to 2026-11-20 weren't read"], [second, "card purchases from 2026-05-01 to 2026-08-22 weren't read"]];
  for (const [at, read] of when) {
    const none = await runAdapter(DIR, { answer: landing('security-no-code.html', '/security/request-token/', at) });
    assert.equal(none.result.outcome, 'partial');
    assert.equal(none.result.accounts[0].reason, `${STOPPED} (${read})`);
    assert.equal(none.progress.at(-1).needs_you, 'page');
    assert.doesNotMatch(none.result.accounts[0].reason, /confirm it's you|didn't let/);
    assert.ok(none.outputs.investments.length > 0, 'the export is kept');
    assert.ok(!none.requests.some((r) => r.navigation));
  }
});

// Bitstamp's site check (Imperva) as the export answered it on a tab open for hours (the operator's
// 1.2.4 run, 2026-12-24): a page of some 212 bytes, synthetic here.
const SITE_PAGE = '<html><head><META NAME="robots" CONTENT="noindex,nofollow"><script src="/_Incapsula_Resource?SYNTHETIC=1"></script></head><body></body></html>';
const SITE_CHECK = "Bitstamp's site check stopped the read until its Transaction History has loaded in this tab: press Open Transaction History, or open it in this tab, and the export then carries on";

test("Bitstamp's site check: a page where the export's CSV or data was expected stops the run, never saying sign in; in the history it keeps the rest", async () => {
  const page = text(SITE_PAGE, 200, 'text/html');
  const exp = await runAdapter(DIR, { answer: on(EXPORT, () => page) });
  assert.equal(exp.result.outcome, 'signed_out');
  assert.equal(exp.result.reason, SITE_CHECK);
  assert.doesNotMatch(exp.result.reason, /sign in/i);
  // Nothing of the check is fetched or answered: only Bitstamp's own pages and APIs, every request a GET.
  assert.ok(!exp.requests.some((r) => /_Incapsula_Resource/.test(r.url) || r.method !== 'GET'));
  const hist = await runAdapter(DIR, { answer: (m, url) => (url.pathname === HISTORY ? page : undefined) });
  assert.equal(hist.result.outcome, 'partial');
  assert.equal(hist.result.accounts[0].reason, `${SITE_CHECK} (no card purchases were read)`);
  const later = await runAdapter(DIR, { answer: (m, url) => (url.pathname !== HISTORY ? undefined : url.searchParams.get('to_date') === '2026-08-22' ? page : cardsSite(thousand('2026-05-01'))(url)) });
  assert.equal(later.result.outcome, 'partial');
  assert.equal(later.result.accounts[0].reason, `${SITE_CHECK} (card purchases from 2026-05-01 to 2026-08-22 weren't read)`);
  const bal = await runAdapter(DIR, { answer: on(BALANCES, () => page) });
  assert.equal(bal.result.outcome, 'signed_out');
  assert.equal(bal.result.reason, SITE_CHECK);
});

test("Bitstamp's site check on the Transaction History page itself (the operator's 1.0.20 retest, 2026-12-25): the run stops there, before any read, and waits for that page to load in the tab, never for a sign-in", async () => {
  const HISTORY_PAGE = { url: 'https://www.bitstamp.net/account/transactions/', title: 'Transaction History' };
  const seen = [];
  const report = await runAdapter(DIR, { answer: (m, url) => { seen.push(url.pathname); return url.pathname === '/account/transactions/' ? text(SITE_PAGE, 200, 'text/html') : undefined; } });
  assert.equal(report.result.outcome, 'signed_out');
  assert.equal(report.result.reason, SITE_CHECK);
  assert.deepEqual(seen, ['/account/transactions/'], 'nothing read after the page: no balances, no export, no history');
  assert.deepEqual(report.progress.at(-1), { message: SITE_CHECK, needs_you: 'page', page: HISTORY_PAGE });
  assert.ok(!report.requests.some((r) => r.navigation || /_Incapsula_Resource/.test(r.url) || r.method !== 'GET'), 'the check is neither loaded, fetched nor answered');
  assert.deepEqual(report.outputs.accounts ?? [], []);
  // Later, at the export or the balances: the same wait, its words saying the same.
  for (const at of [EXPORT, BALANCES]) {
    const later = await runAdapter(DIR, { answer: on(at, () => text(SITE_PAGE, 200, 'text/html')) });
    assert.equal(later.result.outcome, 'signed_out');
    assert.deepEqual(later.progress.at(-1), { message: SITE_CHECK, needs_you: 'page', page: HISTORY_PAGE }, at);
  }
  // In the card history, the rest kept: partial, its last progress naming the page with the site check's words.
  const cut = await runAdapter(DIR, { answer: (m, url) => (url.pathname === HISTORY ? text(SITE_PAGE, 200, 'text/html') : undefined) });
  assert.equal(cut.result.outcome, 'partial');
  assert.deepEqual(cut.progress.at(-1), { message: SITE_CHECK, needs_you: 'page', page: HISTORY_PAGE });
  // Transaction History's own page, whatever its size, is never taken for the check's.
  const small = await runAdapter(DIR, { answer: on('/account/transactions/', () => text('<!doctype html><title>Transaction History</title><body><main>Transaction History</main><script src="/app.js"></script></body>', 200, 'text/html')) });
  assert.equal(small.result.outcome, 'complete');
  assert.ok(!small.progress.some((p) => p.needs_you === 'page'));
});

test('the Transaction History page is loaded first, the export after it, and nothing retried', async () => {
  const seen = [];
  const report = await runAdapter(DIR, { answer: (m, url, body, headers, navigation) => { seen.push({ path: url.pathname, accept: headers.accept, navigation }); } });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(seen[0], { path: '/account/transactions/', accept: 'text/html,application/xhtml+xml', navigation: false }, 'the page first, as a GET of it: the tab is never navigated');
  assert.ok(seen.findIndex((s) => s.path === EXPORT) > 0);
  assert.equal(seen.filter((s) => s.path === '/account/transactions/').length, 1);
  // The export answering the site check's page: no second try of anything.
  const once = [];
  await runAdapter(DIR, { answer: (m, url) => { once.push(url.pathname); return url.pathname === EXPORT ? text(SITE_PAGE, 200, 'text/html') : undefined; } });
  assert.deepEqual(once.filter((p) => p === EXPORT || p === '/account/transactions/'), ['/account/transactions/', EXPORT]);
  // The page sent to the security page is the step-up; another answer is logged, and the export goes on.
  const sent = await runAdapter(DIR, { answer: on('/account/transactions/', () => ({ ...text('<html></html>', 200, 'text/html'), url: 'https://www.bitstamp.net/security/request-token/' })) });
  assert.equal(sent.result.outcome, 'signed_out');
  assert.match(sent.result.reason, /confirm it's you/);
  const gone = await runAdapter(DIR, { answer: on('/account/transactions/', () => text('gone', 404, 'text/html')) });
  assert.equal(gone.result.outcome, 'complete');
  assert.ok(gone.logs.includes("Bitstamp's Transaction History page answered 404"));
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

const SCA_EXPORT = "Bitstamp asks you to confirm it's you to read more than 90 days back: on its Transaction History, open the export options, pick a start date more than 90 days ago and press Export selection, then enter your password and authenticator code. It lasts an hour";
const SCA = '/api-internal/users/me/sca/';
const scaStatus = (data) => on(SCA, () => json({ data }));

test("Bitstamp's sca-required (a 401 or 403 asking for a fresh code): a step-up that says what to do, never a refused session", async () => {
  const sca = (status) => json({ message: 'Strong authentication is required.', code: 'sca-required' }, status);
  for (const status of [401, 403]) {
    // The export, past its 90 days on the session alone (the operator's 1.2.3 run, 2026-12-23).
    const exp = await runAdapter(DIR, { answer: on(EXPORT, () => sca(status)) });
    assert.equal(exp.result.outcome, 'signed_out');
    assert.equal(exp.result.reason, SCA_EXPORT);
    assert.doesNotMatch(exp.result.reason, /refused the session/);
    // Its internal API: the balances end the run, a history window keeps the export.
    const bal = await runAdapter(DIR, { answer: on(BALANCES, () => sca(status)) });
    assert.equal(bal.result.outcome, 'signed_out');
    assert.match(bal.result.reason, /confirm it's you/);
    const hist = await runAdapter(DIR, { answer: on(HISTORY, () => sca(status)) });
    assert.equal(hist.result.outcome, 'partial');
    assert.equal(hist.result.accounts[0].reason, `${SCA_EXPORT} (no card purchases were read)`);
    assert.ok(hist.outputs.investments.length > 0);
  }
  // Another code, or a body that is no JSON, is still the session refused.
  for (const body of [json({ code: 'other' }, 401), json(null, 401), text('nope', 403)]) {
    const run = await runAdapter(DIR, { answer: on(EXPORT, () => body) });
    assert.equal(run.result.reason, 'Bitstamp refused the session');
  }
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
  const report = await runAdapter(DIR, {
    answer: (m, url) => {
      if (url.pathname === EXPORT) return csv();
      if (url.pathname === HISTORY) return json({ data: [card('20.00 USD', '1.00 EUR', '2026-09-01T00:00:00Z'), card('30.00 EUR', null, '2026-09-02T00:00:00Z')] });
      if (url.pathname === BALANCES) return json({ data: { total: [entry('BTC', '0.00000000', '0.00')], accounts: [] } });
      return undefined;
    },
  });
  assert.deepEqual(report.outputs.transactions.map((t) => [t.amount, t.currency, t.description]), [['20.00', 'USD', 'Card purchase'], ['-1.00', 'EUR', 'Card purchase fee'], ['30.00', 'EUR', 'Card purchase']]);
  assert.deepEqual(report.outputs.balances[0].positions, []);
  assert.equal(report.outputs.balances[0].amount, '0.00');
  const none = await runAdapter(DIR, { answer: (m, url) => (url.pathname === BALANCES ? json({}) : url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? json({}) : undefined) });
  assert.equal(none.result.outcome, 'complete');
});

// A balances entry as Bitstamp writes it (synthetic numbers): `value` 8 decimals, no EUR amount.
const entry = (code, balance, worth, counterCode = 'EUR', isCrypto = true) => ({ code, balance, counter: { code: counterCode, balance: worth }, isCrypto, value: '0.00031337', migrationStatus: null });
const positionsRun = (total) => runAdapter(DIR, { answer: (m, url) => (url.pathname === BALANCES ? json({ data: { total, accounts: [] } }) : url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? json({ data: [] }) : undefined) });
const logged = (report) => report.logs.map((l) => (typeof l === 'string' ? l : l.message)).filter((l) => /^positions sent /.test(l));
const sec = (symbol) => ({ symbol, name: symbol, asset_kind: 'crypto' });

test("today's positions: worth counter.balance and priced by it in EUR, never by value, and the run says once what it sent", async () => {
  const asked = [];
  const report = await runAdapter(DIR, {
    answer: (m, url) => {
      if (url.pathname === BALANCES) {
        asked.push(url.searchParams.get('counter'));
        return json({ data: { total: [entry('BTC', '0.50000000', '40000.00'), entry('SHIB', '2000000.00000000', '25.00'), entry('EUR', '12.34', '12.34', 'EUR', false)], accounts: [] } });
      }
      return url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? json({ data: [] }) : undefined;
    },
  });
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(asked, ['EUR'], "it asks for the account's currency as the counter");
  const [snapshot, ...cash] = report.outputs.balances;
  assert.deepEqual(snapshot.positions, [
    { security: sec('BTC'), quantity: '0.50000000', price: '80000', value: '40000.00' },
    { security: sec('SHIB'), quantity: '2000000.00000000', price: '0.0000125', value: '25.00' },
  ]);
  // The cash is Bitstamp's balance of the currency.
  assert.equal(snapshot.amount, '12.34');
  assert.deepEqual(cash.map((b) => [b.currency, b.amount]), [['EUR', '12.34']]);
  assert.deepEqual(logged(report), ["positions sent with Bitstamp's EUR value and its price: BTC, SHIB"]);
});

test('a position valued in another counter currency, with no counter, or worth under 1.00 EUR is sent with its quantity only, and the run says why', async () => {
  const report = await positionsRun([
    entry('BTC', '0.50000000', '43000.00', 'USD'),
    entry('ETH', '2.00000000', '6000.00', 'GBP'),
    { code: 'XRP', balance: '3.00000000', isCrypto: true, value: '0.00031337' },
    { ...entry('ADA', '1.00000000', '0.40'), counter: { code: 'EUR', balance: null } },
    entry('FLR', '10.00000000', '0.99'),
    entry('DOT', '1.00000000', '5.00'),
  ]);
  assert.equal(report.result.outcome, 'complete');
  assert.deepEqual(report.outputs.balances[0].positions, [
    { security: sec('BTC'), quantity: '0.50000000' },
    { security: sec('ETH'), quantity: '2.00000000' },
    { security: sec('XRP'), quantity: '3.00000000' },
    { security: sec('ADA'), quantity: '1.00000000' },
    { security: sec('FLR'), quantity: '10.00000000' },
    { security: sec('DOT'), quantity: '1.00000000', price: '5', value: '5.00' },
  ]);
  assert.deepEqual(logged(report), [
    "positions sent with Bitstamp's EUR value and its price: DOT; with quantity only (no reliable price: Bitstamp valued them in USD, GBP, not EUR): BTC, ETH; with quantity only (no reliable price: Bitstamp gave no value in EUR): XRP, ADA; with quantity only (no reliable price: worth under 1.00 EUR, too little to price): FLR",
  ]);
  // Only unpriced ones: no priced part. Without positions it says nothing of them.
  assert.deepEqual(logged(await positionsRun([entry('BTC', '1.00000000', '1.00', 'USD')])), ['positions sent with quantity only (no reliable price: Bitstamp valued them in USD, not EUR): BTC']);
  assert.deepEqual(logged(await positionsRun([entry('EUR', '5.00', '5.00', 'EUR', false)])), []);
});

test('a full run sends where the account starts, at 0 the day before its first row; a later, cut or empty one, none', async () => {
  const rows = () => csv('3001,Main Account,Deposit,,2017-03-02T08:00:00Z,100.00,EUR,,,,,,,', '3002,Main Account,Market,Buy,2017-03-01T09:00:00Z,0.01,BTC,10.00,EUR,1000.00,EUR,,,1');
  const answer = (cards) => (m, url) => (url.pathname === EXPORT ? rows() : url.pathname === HISTORY ? cards(url) : undefined);
  const full = await runAdapter(DIR, { since: undefined, answer: answer(() => json({ data: [] })) });
  assert.equal(full.result.outcome, 'complete');
  assert.deepEqual(full.outputs.balances.filter((b) => b.opening).map((b) => [b.date, b.amount, b.currency]), [['2017-02-28', '0.00', 'EUR']]);
  const later = await runAdapter(DIR, { since: '2017-01-01', answer: answer(() => json({ data: [] })) });
  assert.ok(!later.outputs.balances.some((b) => b.opening));
  const cut = await runAdapter(DIR, { since: undefined, answer: answer(() => check) });
  assert.equal(cut.result.outcome, 'partial');
  assert.ok(!cut.outputs.balances.some((b) => b.opening));
  const empty = await runAdapter(DIR, { since: undefined, answer: (m, url) => (url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? json({ data: [] }) : undefined) });
  assert.ok(!empty.outputs.balances.some((b) => b.opening));
});

test("the EUR cash it sends is Bitstamp's EUR balance: a card deposit and a buy, a SEPA deposit and a buy, a card purchase, an EUR/USD exchange", async () => {
  const at = (on) => String(Date.parse(`${on}T09:30:00Z`) / 1000);
  const rows = csv(
    // A card's deposit (its fee charged in EUR) and the BTC it bought.
    '5001,Main Account,Deposit,,2026-03-02T09:30:00Z,200.00,EUR,,,,,4.00,EUR,',
    '5002,Main Account,Market,Buy,2026-03-02T09:31:00Z,0.00392000,BTC,196.00,EUR,50000.00,EUR,0.00,EUR,1',
    // A SEPA transfer in and a buy with its fee.
    '5003,Main Account,Deposit,,2026-03-10T08:00:00Z,500.00,EUR,,,,,,,',
    '5004,Main Account,Market,Buy,2026-03-11T08:00:00Z,0.00990000,BTC,495.00,EUR,50000.00,EUR,5.00,EUR,2',
    '5005,Main Account,Deposit,,2026-04-01T08:00:00Z,150.00,EUR,,,,,,,',
    // EUR sold for USD.
    '5006,Main Account,Market,Sell,2026-04-02T08:00:00Z,100.00,EUR,108.00,USD,1.08,USD,0.20,USD,3',
  );
  // The web history's card purchase: the same money as the card's deposit, which the export already has.
  const card = { type: 'Crypto currency purchase', timestamp: at('2026-03-02'), amount: '200.00 EUR', fee: '4.00 EUR', tradeAccount: 'Main Account' };
  // And one the export has no deposit for (a deposit of another day and amount doesn't stand for it).
  const alone = { type: 'Crypto currency purchase', timestamp: at('2026-03-10'), amount: '30.00 EUR', fee: '1.00 EUR', tradeAccount: 'Main Account' };
  const stated = { data: { total: [
    entry('BTC', '0.01382000', '829.20'),
    entry('EUR', '79.00', '79.00', 'EUR', false),
    entry('USD', '107.80', '99.81', 'EUR', false),
  ], accounts: [] } };
  const report = await runAdapter(DIR, {
    answer: (m, url) => {
      if (url.pathname === EXPORT) return rows;
      if (url.pathname === BALANCES) return json(stated);
      if (url.pathname === HISTORY) return json({ data: [card, alone] });
      return undefined;
    },
  });
  assert.equal(report.result.outcome, 'complete', JSON.stringify(report.result));
  const n = net(report);
  assert.equal(n.EUR, 79, 'the EUR cash adds up to the EUR balance Bitstamp states');
  assert.equal(n.USD, 107.8);
  assert.equal(n.BTC, 0.01382);
  // The card's money once: its export deposit, net of its fee; the other purchase from the web history.
  const cards = report.outputs.transactions.filter((t) => t.date === '2026-03-02');
  assert.deepEqual(cards.map((t) => [t.canonical_id, t.amount]), [['bitstamp_5001', '196.00']]);
  assert.deepEqual(report.outputs.transactions.filter((t) => t.sub_type === 'card').map((t) => [t.date, t.amount]), [['2026-03-10', '29.00']]);
  assert.ok(report.logs.some((l) => /card purchases already in the export as deposits, left out of the web history's: 1/.test(typeof l === 'string' ? l : l.message)));
  // A purchase in a crypto asset's units is no deposit of money: it isn't matched (it is sent as the web history states it).
  const units = await runAdapter(DIR, { answer: (m, url) => (url.pathname === EXPORT ? rows : url.pathname === HISTORY ? json({ data: [{ ...card, amount: '0.00400000 BTC', fee: null }] }) : undefined) });
  assert.equal(units.outputs.transactions.filter((t) => t.sub_type === 'card').length, 1);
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

test('EUR amounts are rounded on their own digits: half a cent rounds up, as 1.005 is no float', async () => {
  const rows = csv(
    '3001,Main Account,Market,Buy,2026-06-01T10:00:00Z,0.0001,BTC,1.005,EUR,10050,EUR,0.00500,EUR,9',
    '3002,Main Account,Market,Sell,2026-06-02T10:00:00Z,0.0001,BTC,2.675,EUR,26750,EUR,1.00500,EUR,10',
  );
  const report = await runAdapter(DIR, { answer: (m, url) => (url.pathname === EXPORT ? rows : url.pathname === HISTORY ? json({ data: [] }) : undefined) });
  const lines = Object.fromEntries(report.outputs.investments.map((i) => [i.canonical_id, [i.amount, i.investment.fee]]));
  assert.deepEqual(lines, { bitstamp_3001: ['-1.02', '0.01'], bitstamp_3002: ['1.67', '1.01'] });
});

test("more than 90 days back: Bitstamp's own status first; not strongly authenticated, the run stops before any read and says how to confirm", async () => {
  // Bitstamp's answer without strong authentication, as the operator's run read it (2026-12-24).
  const weak = { isStronglyAuthenticated: false, requiredChallengeTypes: ['password'], expiresAt: null };
  const stopped = await runAdapter(DIR, { answer: scaStatus(weak) });
  assert.equal(stopped.result.outcome, 'signed_out');
  assert.equal(stopped.result.reason, SCA_EXPORT);
  const paths = stopped.requests.map((r) => new URL(r.url).pathname);
  assert.deepEqual(paths, ['/account/transactions/', SCA], 'the page, then the status: no read after it');
  assert.deepEqual(stopped.outputs, {});
  // Confirmed: until its expiresAt (Unix seconds), then expired as if never.
  const at = (iso) => ({ isStronglyAuthenticated: true, requiredChallengeTypes: [], expiresAt: Date.parse(iso) / 1000 });
  const strong = await runAdapter(DIR, { answer: scaStatus(at('2026-11-20T12:40:00Z')) });
  assert.equal(strong.result.outcome, 'complete');
  assert.ok(strong.requests.findIndex((r) => new URL(r.url).pathname === SCA) < strong.requests.findIndex((r) => new URL(r.url).pathname === EXPORT));
  const expired = await runAdapter(DIR, { answer: scaStatus(at('2026-11-20T11:59:00Z')) });
  assert.equal(expired.result.reason, SCA_EXPORT);
  // A status in a form it doesn't know, or one that fails, leaves it to the export (its 401 still says).
  for (const answer of [scaStatus({}), on(SCA, () => json({}))]) assert.equal((await runAdapter(DIR, { answer })).result.outcome, 'complete');
  const failing = await runAdapter(DIR, { answer: on(SCA, () => text('oops', 500)) });
  assert.equal(failing.result.outcome, 'complete');
  assert.ok(failing.logs.some((l) => /strong authentication status didn't read/.test(l)));
  // Its 401 or its page end the run as any other call's.
  assert.equal((await runAdapter(DIR, { answer: on(SCA, () => json({}, 401)) })).result.reason, 'Bitstamp refused the session');
  assert.equal((await runAdapter(DIR, { answer: on(SCA, () => text(SITE_PAGE, 200, 'text/html')) })).result.reason, SITE_CHECK);
  // Within 90 days: never asked.
  const recent = await runAdapter(DIR, { since: '2026-09-01', answer: (m, url) => (url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? json({ data: [] }) : undefined) });
  assert.equal(recent.result.outcome, 'complete');
  assert.ok(!recent.requests.some((r) => new URL(r.url).pathname === SCA));
});

test('the card history is read at a polite pace: one request at a time, each window at least 2 s after the request before (the extension\'s pause)', async () => {
  // 1000 rows through 2017-11-12, as many as the whole history gives: then windows to today.
  const rows = thousand('2017-11-12');
  const events = [];
  const report = await runAdapter(DIR, {
    since: undefined,
    extension: { wait: async (ms) => { events.push(['wait', ms]); } },
    answer: (m, url) => {
      if (url.pathname === EXPORT) return csv();
      if (url.pathname !== HISTORY) return undefined;
      events.push(['read', url.searchParams.get('to_date')]);
      return cardsSite(rows)(url);
    },
  });
  assert.equal(report.result.outcome, 'complete');
  const reads = events.filter((e) => e[0] === 'read');
  assert.ok(reads.length > 37, `${reads.length} requests back to 2017-11-12`);
  // read, wait, read, wait, ... read: never two requests without a pause between, none before the first.
  assert.equal(events[0][0], 'read');
  for (let i = 1; i < events.length; i += 1) {
    assert.notEqual(events[i][0], events[i - 1][0], `event ${i}`);
    if (events[i][0] === 'wait') assert.ok(events[i][1] >= 2000);
  }
  // A window still sent to the security page stops the walk there: no window after it.
  const after = [];
  const stopped = await runAdapter(DIR, {
    extension: { wait: async () => {} },
    answer: (m, url) => {
      if (url.pathname !== HISTORY) return undefined;
      after.push(url.searchParams.get('to_date'));
      return after.length === 3 ? security('/security/request-token/', 'security-no-code.html') : cardsSite(thousand('2026-01-10'))(url);
    },
  });
  assert.equal(stopped.result.outcome, 'partial');
  assert.deepEqual(after, [null, '2026-11-20', '2026-08-22']);
  assert.match(stopped.result.accounts[0].reason, /and the export then carries on \(card purchases from 2026-01-10 to 2026-08-22 weren't read\)$/);
  // The security page's own POST is never declared: the manifest has no writes.
  assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, 'adapter.json'), 'utf8')).writes, undefined);
});

test("each cash balance's tolerance: 0.01 for Bitstamp's truncation, 0.005 for each rounding from digits below the cent, counted over every row delivered", async () => {
  // Synthetic rows with 5-decimal fees: a buy (fee below the cent), a deposit net of such a fee, a USD
  // deposit of whole cents, an EUR/USD exchange whose USD fee has digits below the cent, an old row.
  const rows = csv(
    '3001,Main Account,Market,Buy,2026-11-10T10:00:00Z,0.001,BTC,50.00,EUR,50000,EUR,0.12345,EUR,1',
    '3002,Main Account,Deposit,,2026-11-11T10:00:00Z,100.00,EUR,,,,,0.00500,EUR,',
    '3003,Main Account,Deposit,,2026-11-12T10:00:00Z,20.00,USD,,,,,,,',
    '3004,Main Account,Market,Sell,2026-11-13T10:00:00Z,10.00,EUR,10.80,USD,1.08,USD,0.02163,USD,2',
    '3005,Main Account,Deposit,,2026-11-01T10:00:00Z,1.001,EUR,,,,,,,',
    '3006,Main Account,Deposit,,2026-11-20T09:00:00Z,5.12345,EUR,,,,,,,',
  );
  const answer = (m, url) => (url.pathname === EXPORT ? rows : url.pathname === HISTORY ? json({ data: [] }) : undefined);
  const tolerance = (report) => Object.fromEntries(report.outputs.balances.filter((b) => !b.positions).map((b) => [b.currency, b.tolerance]));
  // Without what the extension keeps: the rows this run read (EUR: 3001's fee, 3002's fee, 3005, 3006; USD: 3004's fee).
  const alone = await runAdapter(DIR, { since: '2026-10-01', answer });
  assert.deepEqual(tolerance(alone), { EUR: '0.03', USD: '0.015' });
  assert.equal(alone.outputs.balances[0].tolerance, '0.03', 'the balance with the positions says it too');
  // What a run keeps: counted through yesterday (today's rows may still come), written back once complete.
  const kept = [];
  const first = await runAdapter(DIR, { since: '2026-10-01', answer, extension: { keep: async (value) => { kept.push(JSON.parse(JSON.stringify(value))); } } });
  assert.deepEqual(tolerance(first), { EUR: '0.03', USD: '0.015' });
  assert.deepEqual(kept, [{ through: '2026-11-19', subcent: { 'bitstamp EUR': 3, 'bitstamp USD': 1 }, from: '2026-10-01' }]);
  assert.ok(first.logs.includes("the balances' tolerance counts the rows since 2026-10-01 only: Export everything again counts them all"));
  // The next run reads its week again: the rows through the kept day aren't counted twice, today's row is.
  const next = await runAdapter(DIR, { since: '2026-11-13', answer, extension: { kept: kept[0], keep: async (value) => { kept.push(JSON.parse(JSON.stringify(value))); } } });
  assert.deepEqual(tolerance(next), { EUR: '0.03', USD: '0.015' });
  assert.deepEqual(kept[1], { through: '2026-11-19', subcent: { 'bitstamp EUR': 3, 'bitstamp USD': 1 }, from: '2026-10-01' });
  // Kept counts of earlier rows add to it; nothing at all is 0.01, never less.
  const older = await runAdapter(DIR, { since: '2026-11-13', answer, extension: { kept: { through: '2026-11-19', subcent: { 'bitstamp EUR': 40, 'bitstamp GBP': 'x' } } } });
  assert.deepEqual(tolerance(older), { EUR: '0.215', USD: '0.01' });
  assert.ok(older.logs.includes("the balances' tolerance counts the rows since an earlier export only: Export everything again counts them all"), 'a count kept before 1.2.6 says no start');
  const none = await runAdapter(DIR, { answer: (m, url) => (url.pathname === EXPORT ? csv() : undefined), extension: { kept: 'nonsense' } });
  assert.ok(none.outputs.balances.every((b) => b.tolerance === '0.01'));
  // A run with another problem than the card history's stop keeps nothing: its rows weren't all read as they should.
  const partial = [];
  const usd = csv('3101,Main Account,Market,Buy,2026-06-20T10:00:00Z,0.01,BTC,500.00,USD,50000.00,USD,,,1');
  const unpriced = await runAdapter(DIR, { answer: (m, url) => (url.pathname === EXPORT ? usd : url.pathname === '/api/v2/ohlc/eurusd/' ? text('oops', 500) : undefined), extension: { keep: async (v) => { partial.push(v); } } });
  assert.equal(unpriced.result.outcome, 'partial');
  assert.deepEqual(partial, []);
  // Card purchases: a fee with digits below the cent, in the purchase's currency or apart.
  const card = (amount, fee) => ({ type: 'Crypto currency purchase', timestamp: String(Date.parse('2026-11-15T00:00:00Z') / 1000), amount, fee, tradeAccount: 'Main Account' });
  const cards = await runAdapter(DIR, { since: '2026-11-01', answer: (m, url) => (url.pathname === EXPORT ? csv() : url.pathname === HISTORY ? json({ data: [card('40.00 EUR', '0.12345 EUR'), card('20.00 USD', '0.00100 EUR')] }) : undefined) });
  assert.deepEqual(tolerance(cards), { EUR: '0.02', USD: '0.01' });
  // The opening balance (exact, 0) says none.
  const full = await runAdapter(DIR, { since: undefined, answer: (m, url) => (url.pathname === EXPORT ? rows : url.pathname === HISTORY ? json({ data: [] }) : undefined) });
  assert.equal(full.outputs.balances.find((b) => b.opening).tolerance, undefined);
});

test("a run cut only by the card history's stop keeps what it counted and the part it reads again; the next reads that part only, then says where the account starts", async () => {
  const exportOf = (url) => (url.searchParams.get('fromDate') === '2011-08-01' && url.searchParams.get('toDate') === '2026-11-20'
    ? csv('1,Main Account,Deposit,,2017-03-01T08:00:00Z,100.00,EUR,,,,,,,', '2,Main Account,Market,Buy,2017-03-02T09:00:00Z,0.001,BTC,50.00,EUR,50000,EUR,0.12345,EUR,1', '3,Main Account,Deposit,,2026-11-14T08:00:00Z,30.00,EUR,,,,,,,')
    : url.searchParams.get('fromDate') === '2026-11-13' ? csv('3,Main Account,Deposit,,2026-11-14T08:00:00Z,30.00,EUR,,,,,,,')
      : url.searchParams.get('fromDate') === '2011-08-01' && url.searchParams.get('toDate') === '2026-11-12' ? csv('1,Main Account,Deposit,,2017-03-01T08:00:00Z,100.00,EUR,,,,,,,', '2,Main Account,Market,Buy,2017-03-02T09:00:00Z,0.001,BTC,50.00,EUR,50000,EUR,0.12345,EUR,1')
        : assert.fail(`export ${url.search}`));
  const cards = [card('100.00 EUR', null, '2017-03-01T08:00:00Z'), card('20.00 EUR', '0.12345 EUR', '2019-05-05T10:00:00Z'), card('10.00 EUR', null, '2026-11-15T10:00:00Z')];
  const tolerance = (report) => report.outputs.balances.find((b) => b.currency === 'EUR' && !b.positions).tolerance;
  // The whole history, its card history stopped by Bitstamp's security page.
  const kept = [];
  const cut = await runAdapter(DIR, {
    since: undefined,
    extension: { keep: async (v) => { kept.push(JSON.parse(JSON.stringify(v))); } },
    answer: (m, url) => (url.pathname === EXPORT ? exportOf(url) : url.pathname === HISTORY ? security('/security/request-token/', 'security-no-code.html') : undefined),
  });
  assert.equal(cut.result.outcome, 'partial');
  assert.match(cut.result.accounts[0].reason, /\(no card purchases were read\)$/);
  assert.ok(!cut.outputs.balances.some((b) => b.opening), 'no start while card purchases may come before it');
  assert.deepEqual(kept, [{ through: '2026-11-19', subcent: { 'bitstamp EUR': 1 }, from: '2011-08-01', resumes: { cards: ['2011-08-01', '2026-11-20'], first: '2017-03-01' } }]);
  // The next run, from its last export: the export from its since, the part's export for its deposits, the card history from the part's start.
  const asked = [];
  const next = await runAdapter(DIR, {
    since: '2026-11-13',
    extension: { kept: kept[0], keep: async (v) => { kept.push(JSON.parse(JSON.stringify(v))); } },
    answer: (m, url) => {
      if (url.pathname === EXPORT) { asked.push(['export', url.searchParams.get('fromDate'), url.searchParams.get('toDate')]); return exportOf(url); }
      if (url.pathname === HISTORY) { asked.push(['history', url.searchParams.get('from_date')]); return cardsSite(cards)(url); }
      return undefined;
    },
  });
  assert.equal(next.result.outcome, 'complete', JSON.stringify(next.result));
  assert.deepEqual(asked, [['export', '2026-11-13', '2026-11-20'], ['export', '2011-08-01', '2026-11-12'], ['history', null]]);
  // The 2017 purchase is the export's deposit (delivered by the cut run); the 2019 one is new, its fee's rounding counted once.
  assert.deepEqual(next.outputs.transactions.map((t) => [t.canonical_id.startsWith('bitstamp_card_') ? 'card' : t.canonical_id, t.date, t.amount]), [['bitstamp_3', '2026-11-14', '30.00'], ['card', '2019-05-05', '19.88'], ['card', '2026-11-15', '10.00']]);
  assert.equal(next.outputs.investments, undefined, 'the export is read from its since only');
  assert.equal(tolerance(next), '0.02');
  assert.deepEqual(next.outputs.balances.filter((b) => b.opening).map((b) => [b.date, b.amount]), [['2017-02-28', '0.00']]);
  assert.deepEqual(kept[1], { through: '2026-11-19', subcent: { 'bitstamp EUR': 2 }, from: '2011-08-01' });
  // Not strongly authenticated: the part before 90 days back waits (and the account's start with it); the rest is read.
  const waits = [];
  const weak = await runAdapter(DIR, {
    since: '2026-11-13',
    extension: { kept: kept[0], keep: async (v) => { waits.push(JSON.parse(JSON.stringify(v))); } },
    answer: (m, url) => (url.pathname === SCA ? json({ data: { isStronglyAuthenticated: false } }) : url.pathname === EXPORT ? exportOf(url) : url.pathname === HISTORY ? cardsSite(cards)(url) : undefined),
  });
  assert.equal(weak.result.outcome, 'partial');
  assert.equal(weak.result.accounts[0].reason, `${SCA_EXPORT} (card purchases from 2011-08-01 to 2026-11-12 weren't read)`);
  assert.deepEqual(weak.outputs.transactions.map((t) => t.date), ['2026-11-14', '2026-11-15']);
  assert.ok(!weak.requests.some((r) => new URL(r.url).searchParams.get('toDate') === '2026-11-12'), "the part's export waits too");
  assert.deepEqual(waits[0].resumes, { cards: ['2011-08-01', '2026-11-12'], first: '2017-03-01' });
  assert.ok(!weak.outputs.balances.some((b) => b.opening));
  // The part's export stopped by the security page: the same.
  const stopped = await runAdapter(DIR, {
    since: '2026-11-13',
    extension: { kept: kept[0], keep: async (v) => { waits.push(JSON.parse(JSON.stringify(v))); } },
    answer: (m, url) => (url.pathname === EXPORT && url.searchParams.get('toDate') === '2026-11-12' ? check : url.pathname === EXPORT ? exportOf(url) : url.pathname === HISTORY ? cardsSite(cards)(url) : undefined),
  });
  assert.equal(stopped.result.outcome, 'partial');
  assert.match(stopped.result.accounts[0].reason, /^Bitstamp's security check holds back the card history until .*\(card purchases from 2011-08-01 to 2026-11-12 weren't read\)$/);
  // A part within the run's own days (an incremental run's window stopped): read again with them, counted once.
  const recent = await runAdapter(DIR, {
    since: '2026-11-13',
    extension: { kept: { through: '2026-11-19', subcent: { 'bitstamp EUR': 5 }, from: '2011-08-01', resumes: { cards: ['2026-11-14', '2026-11-19'] } } },
    answer: (m, url) => (url.pathname === EXPORT ? exportOf(url) : url.pathname === HISTORY ? json({ data: [card('5.00 EUR', '0.00500 EUR', '2026-11-15T10:00:00Z')] }) : undefined),
  });
  assert.equal(recent.result.outcome, 'complete');
  assert.ok(!recent.requests.some((r) => new URL(r.url).searchParams.get('toDate') === '2026-11-12'), 'no export of earlier days');
  assert.equal(tolerance(recent), '0.04', "the kept 5 and the purchase's one rounding, its day before the kept one");
  // What it keeps is checked: a part in another form is none.
  for (const resumes of [{ cards: ['2026-11-19', '2026-11-14'] }, { cards: 'x' }, null]) {
    const odd = await runAdapter(DIR, { since: '2026-11-13', extension: { kept: { through: '2026-11-19', subcent: {}, resumes } }, answer: (m, url) => (url.pathname === EXPORT ? exportOf(url) : url.pathname === HISTORY ? json({ data: [] }) : undefined) });
    assert.equal(odd.result.outcome, 'complete');
    assert.equal(odd.requests.filter((r) => new URL(r.url).pathname === EXPORT).length, 1);
  }
});

test("the tolerance's n counts every rounding of a row's EUR movement on the whole history: 21 EUR trades with 5-decimal fees, a fee booked as its own row", async () => {
  // 13 buys and 8 sells priced in EUR, each fee with digits below the cent; one fee of whole cents written with 5 decimals.
  const trades = Array.from({ length: 21 }, (_, i) => {
    const on = new Date(Date.parse('2018-01-01T10:00:00Z') + i * 40 * 864e5).toISOString();
    return `${100 + i},Main Account,Market,${i < 13 ? 'Buy' : 'Sell'},${on},0.001,BTC,50.00,EUR,50000,EUR,0.${String(10000 + i * 137).slice(1)}7,EUR,${i}`;
  });
  const rows = [
    '90,Main Account,Deposit,,2017-12-01T10:00:00Z,2000.00,EUR,,,,,,,',
    ...trades,
    '200,Main Account,Market,Buy,2020-06-01T10:00:00Z,0.001,BTC,50.00,EUR,50000,EUR,0.50000,EUR,99',
    // A fee as a row of its own, its amount below the cent.
    '201,Main Account,Withdrawal,,2020-07-01T10:00:00Z,0.12345,EUR,,,,,,,',
  ];
  assert.ok(trades.every((t) => /,0\.\d{5},EUR,/.test(t)));
  const answer = (m, url) => (url.pathname === EXPORT ? csv(...rows) : url.pathname === HISTORY ? json({ data: [] }) : undefined);
  const tolerance = (report) => report.outputs.balances.find((b) => b.currency === 'EUR' && !b.positions).tolerance;
  const kept = [];
  const report = await runAdapter(DIR, { since: undefined, answer, extension: { keep: async (v) => { kept.push(JSON.parse(JSON.stringify(v))); } } });
  assert.equal(report.result.outcome, 'complete');
  // 21 fees and the fee row: 0.01 + 0.005 x 22.
  assert.equal(tolerance(report), '0.12');
  assert.deepEqual(kept[0], { through: '2026-11-19', subcent: { 'bitstamp EUR': 22 }, from: '2011-08-01' });
  assert.ok(!report.logs.some((l) => /tolerance counts the rows since/.test(l)));
  // The whole history read again, with a count kept from an incremental run (3 of its rows): counted afresh, not added.
  const again = await runAdapter(DIR, { since: undefined, answer, extension: { kept: { through: '2026-11-19', subcent: { 'bitstamp EUR': 3 }, from: '2026-10-01' } } });
  assert.equal(tolerance(again), '0.12');
});

test("a step-up's words leave the retry to the extension, which adds \"Then press Run again.\" (the operator's nit of 2026-12-25)", async () => {
  const weak = await runAdapter(DIR, { answer: scaStatus({ isStronglyAuthenticated: false }) });
  assert.match(weak.result.reason, /then enter your password and authenticator code\. It lasts an hour$/);
  const page = await runAdapter(DIR, { answer: on('/account/transactions/', () => ({ ...text('<html></html>', 200, 'text/html'), url: 'https://www.bitstamp.net/security/request-token/' })) });
  for (const said of [weak.result.reason, page.result.reason]) assert.doesNotMatch(said, /run (it|this) again|Run again/i, said);
});

test("a step-up ends the run signed out with its last progress saying so (needs_you step_up, its words), so the extension asks for no sign-in; a refused session or the site check don't", async () => {
  const last = (report) => report.progress.at(-1);
  const weak = await runAdapter(DIR, { answer: scaStatus({ isStronglyAuthenticated: false }) });
  assert.equal(weak.result.outcome, 'signed_out');
  assert.deepEqual(last(weak), { message: SCA_EXPORT, needs_you: 'step_up' });
  const sca = await runAdapter(DIR, { answer: on(EXPORT, () => json({ code: 'sca-required' }, 401)) });
  assert.deepEqual(last(sca), { message: SCA_EXPORT, needs_you: 'step_up' });
  const page = await runAdapter(DIR, { answer: on('/account/transactions/', () => ({ ...text('<html></html>', 200, 'text/html'), url: 'https://www.bitstamp.net/security/request-token/' })) });
  assert.equal(last(page).needs_you, 'step_up');
  assert.match(last(page).message, /^Bitstamp asks you to confirm it's you/);
  for (const answer of [on(EXPORT, () => json({}, 401)), on(EXPORT, () => text(SITE_PAGE, 200, 'text/html'))]) {
    const other = await runAdapter(DIR, { answer });
    assert.equal(other.result.outcome, 'signed_out');
    assert.ok(!other.progress.some((p) => p.needs_you === 'step_up'));
  }
});
