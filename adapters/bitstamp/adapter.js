// SPDX-License-Identifier: AGPL-3.0-or-later
// Bitstamp: the balances and transaction history its own web app reads,
// with the signed-in page's cookies. Every read is a GET.
//
// The history is Bitstamp's own transactions export
// (/account/transactions/csv/export/, the "Export selection" button of its
// Transaction History page): every kind of row in one request, each with
// Bitstamp's id and its fee in the currency it was charged in. A fee
// charged in the crypto asset comes off the units, so the holdings add up;
// a trade priced in another crypto asset (XRP/BTC) is a conversion of one
// into the other.
// Card purchases ("Crypto currency purchase") aren't in the export: they
// are read from the web history (api-internal), the fiat they paid in, net
// of their fee. A run whose days one window covers (90 days; Bitstamp
// refuses a range over 99 with a 400 `validation-error`) reads that window;
// one going further back makes one request with no range, which answers the
// whole history oldest first, at most 1000 rows and with no paging (the
// operator's single requests of 2026-12-24: all 42 rows, 2017 to 2025, the
// same as 37 windows gave). Under 1000 rows that is all of it; at 1000, the
// windows from the last row's day to today give the rest, each row once.
// Bitstamp's security page is a rolling budget of some 40 history requests,
// whatever the pace: "Export everything again" read 37 windows and the 38th
// landed on /security/request-token/ (the operator's 1.2.5 run). One the export
// does hold as a deposit of its money (its day, currency and amount, gross
// or net of its fee) is that deposit's, sent once: two records of it would
// leave the EUR cash above Bitstamp's (the operator's 1.1.0 run,
// 2026-12-21, unverified against its rows).
//
// Il Conto keeps a security in one currency, the account's (EUR): a trade
// of a crypto asset priced in another fiat currency (BTC/USD) is that
// trade in EUR, at Bitstamp's EUR/USD close of its day (its public market
// data, /api/v2/ohlc/), with the money changed between the two currencies
// as a currency exchange of its own. A trade of one fiat currency for
// another (EUR/USD) moves only money: two cash rows, worded as an
// exchange, that Il Conto links as a conversion with its rate (ADR-0982).
// Crypto that arrives without a trade (a deposit, a reward, staking) comes
// at the cost Bitstamp states for it: none, 0, until the person sets it.
//
// One account for the login: its sub-accounts' balances are added
// together, and moves between them ("Sub Account Transfer") are internal,
// so left out. When Bitstamp asks for a security code again before it
// shows the history (it redirects to its security page, or answers 401
// `sca-required`), or answers with a page instead of data, the run keeps
// what it read and says what to do: the person enters any code on
// Bitstamp themselves. A run stopped by it whole ends signed out with its
// last progress `needs_you: "step_up"`, so the extension waits with its
// words and "Run again" rather than asking to sign in.
//
// A run first loads the Transaction History page (/account/transactions/,
// a GET of the page the export belongs to, as the browser asks for it),
// then reads. On a tab open for hours the export answered a 212-byte page
// of Bitstamp's site check (Imperva's) instead of its CSV, and answered
// CSV again once that page had been loaded (the operator's 1.2.4 run,
// 2026-12-24). On a tab open 1.2 hours on Transaction History, the run's
// own GET of that page already answered the check's script page (200, 212
// bytes), the export too, while the balances answered; one ordinary load
// of the page in the tab cleared it (the operator's 1.0.20 retest,
// 2026-12-25). Nothing of the check is run, fetched or answered by the
// adapter: when the page answers the check's, the run stops there, before
// any read; when a read answers a page, it stops at that read. Either way
// it never says to sign in: its last progress names Transaction History
// (`needs_you: "page"`), so the extension waits with "Open Transaction
// History" and runs it again once the page loaded in the tab, at the
// person's press or by their own load (ADR-1005 decision 17).
//
// Bitstamp serves more than 90 days of history (the export, and the web
// history's windows) only to a session strongly authenticated within the
// hour: else both answer 401 `sca-required`. A run reading further back
// first asks Bitstamp's own status of that (GET
// /api-internal/users/me/sca/, `isStronglyAuthenticated`, `expiresAt` in
// Unix seconds) and, without it, stops before any read and says how the
// person confirms it on Bitstamp (its export of a range older than 90
// days asks for their password and authenticator code). The 401 stays
// understood the same way, should the status change during a run. Each
// ordinary load of a Bitstamp page renews that hour (`expiresAt` moved from
// sign-in plus 60 minutes to the last page load plus 60, the operator's
// check of 2026-12-24), so "it lasts an hour" holds from the last page.
//
// The web history is read in the person's own Bitstamp tab, with the
// session they have open there (extension.json's `run_in: own_tab`), each
// call with the page's same-origin headers (X-CSRFToken, its csrftoken
// cookie, and X-Requested-With), one request at a time and each window at
// least two seconds after the request before (the extension's
// `ctx.extension.wait`, ADR-1002 decision 41): 37 windows read back to back
// in a few seconds were each sent to /security/request-token/, where 37
// paced two seconds apart all answered (the operator's 1.2.4 run,
// 2026-12-24). A runner without the pause (Il
// Conto's harness) reads them back to back. The page's per-request risk
// token (Castle's) is never sent, nor its telemetry or its security page's
// own POSTs let through: the run doesn't imitate or answer the site's risk
// checks. When a call still lands on the security page, what it answered
// says why: a form asking for a code is Bitstamp's step-up; without one,
// its security check stopped the read. After a fresh sign-in that check
// holds the card history (/security/request-token/ for every call) until
// the person's tab has loaded Transaction History once with its own
// scripts; the run's own fetch of that page doesn't count, and after an
// ordinary load of it in the tab the same call answers data (the
// operator's check of 2026-12-25). So that stop's last progress names the
// page (`needs_you: "page"`, `page`: its URL and name), and the extension
// offers "Open Transaction History", loads it in the tab at the person's
// press, and runs the source again once it loaded (ADR-1005 decision 16,
// amended 2026-12-25). The adapter never loads it itself.
// Every request asks for 1000 rows: the page asks for 25, and the route
// ignores `offset` and `page`.
//
// A stop of the card history leaves the run partial, saying the days it
// didn't read; the rest is sent. Such a run still keeps what it counted
// (below), with the part to read again (`resumes.cards`, [first, last]),
// and the extension then records it as delivered (ADR-1005 decision 16):
// the next run reads from its since, and that part again, with the
// export of the part's days for its deposits alone (a card purchase it
// holds is that deposit's). A part older than 90 days waits, said so,
// until Bitstamp says the session is strongly authenticated; the rest of
// the run is read. Any other problem keeps nothing.
// Today's balances: the crypto positions, and the cash in each fiat
// currency apart, as Il Conto keeps cash in other currencies in accounts
// of their own. A position's worth is its `counter.balance` (in the
// currency the call asks for, the account's), never its `value`.
//
// Each cash balance says its tolerance (Il Conto's BalanceRecord
// `tolerance`): Bitstamp books fees to 5 decimals and shows its balances
// truncated to the cent, while each amount sent is rounded half up to the
// cent on its own digits. So a balance may be up to 0.01 under the exact
// sum (the truncation), and each rounding of an amount with digits below
// the cent (a row's value and its fee are rounded apart) puts at most
// 0.005 more between them: tolerance = 0.01 + 0.005 x n, n those roundings
// of every row the source ever delivered in that currency. The extension
// keeps n with the source (`ctx.extension.kept`, written back with
// `keep` and kept once Il Conto took the run, ADR-1002 decision 41), with
// the day it counts through, so the week each run reads again isn't
// counted twice, and the first day it counts from (`from`). A run reading
// the whole history counts it afresh, whatever was kept: given a count kept
// by an incremental run, it added only that run's rows (n = 3 where the
// export held 21 trades with 5-decimal fees, the operator's 1.2.5 run of
// 2026-12-24, as a whole read given such a count gives; unverified against
// its rows). Without it (a first export, a runner that keeps nothing) n
// counts the rows this run read; a count not from Bitstamp's start is
// logged as such.
//
// A full run (no `since`) reads the export from Bitstamp's start, so the
// account held nothing before its first row: when it read everything, it
// sends that, a balance of 0 the day before the first row, marked
// `opening` (ADR-1052); cut by the card history's stop, the run that reads
// its part sends it (`resumes.first`).

const SOURCE = "bitstamp";
const INSTITUTION = "Bitstamp";
const ACCOUNT = "bitstamp";
const CURRENCY = "EUR";
const FIAT = new Set(["EUR", "USD", "GBP", "CHF", "PLN"]);
const WINDOW_DAYS = 90;
// The most rows the web history answers a request (it has no paging).
const LIMIT = 1000;
const FIRST_DAY = "2011-08-01";
const DAY_MS = 864e5;

class SignedOut extends Error {}
// A page where data or the export's CSV was expected: Bitstamp's site
// check (an HTML body, as Imperva's 212-byte page), never a sign-in.
class SiteCheck extends Error {}
const SITE_CHECK = "Bitstamp's site check stopped the read until its Transaction History has loaded in this tab: press Open Transaction History, or open it in this tab";
// Bitstamp asks for a security code again before it shows the history
// (it redirects to /security/request-token/).
class StepUp extends Error {}
// Said without "run it again": the extension's wait adds its own "Then press Run again".
const STEP_UP = "Bitstamp asks you to confirm it's you: open your transaction history on bitstamp.net and enter the code it asks for";
// Bitstamp's own answer to a request it serves only after a fresh code: a
// 401 or 403 whose JSON says `"code": "sca-required"`. Its export and its
// web history answer a fromDate within the last 90 days on the session
// alone and ask for strong authentication for anything older (the
// operator's 1.2.3 and 1.2.4 runs, 2026-12-23 and 2026-12-24).
const SCA_REQUIRED = "sca-required";
const SCA_EXPORT = "Bitstamp asks you to confirm it's you to read more than 90 days back: on its Transaction History, open the export options, pick a start date more than 90 days ago and press Export selection, then enter your password and authenticator code. It lasts an hour";
// Its security page without a code to enter: Bitstamp's security check
// stopped the read, until Transaction History loads in the person's tab.
// Seen after a fresh sign-in, past about 40 history requests, and hours
// after the page last loaded in that tab (a 7-day read on a tab whose
// Transaction History loaded 6 h before, 2026-12-25), so any run may meet it.
// Said without "carries on": the extension's wait adds its own sentence.
const STOPPED = "Bitstamp's security check holds back the card history until its Transaction History has loaded in this tab: press Open Transaction History, or open it in this tab";
const ORIGIN = "https://www.bitstamp.net";
// The page the export belongs to, loaded before any read.
const HISTORY_PAGE = `${ORIGIN}/account/transactions/`;
// Its name on Bitstamp, for the extension's "Open Transaction History".
const HISTORY_TITLE = "Transaction History";
const CSRF_COOKIE = "csrftoken";
const SECURITY = /^https:\/\/www\.bitstamp\.net\/security\//;
// Days Bitstamp serves on the session alone; older needs strong authentication.
const SCA_DAYS = 90;
// The least time between two windows of the web history.
const PACE_MS = 2000;

const day = (date) => date.toISOString().slice(0, 10);

/** "12.34 EUR" as [12.34 as text, "EUR"], or null. */
function amount(text) {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s+([A-Z0-9]{2,10})\s*$/.exec(String(text ?? ""));
  return m ? { value: m[1], code: m[2] } : null;
}

// Whole cents of a decimal string, rounded half away from zero on its own digits:
// Math.round(Number("1.005") * 100) is 100, as 1.005 is 1.00499... in binary.
const cents = (text) => {
  const m = /^\s*([-+]?)(\d*)(?:\.(\d*))?\s*$/.exec(String(text));
  if (!m || (m[2] === "" && !m[3])) return Math.round(Number(text) * 100);
  const frac = (m[3] ?? "").padEnd(3, "0");
  const whole = Number(m[2] || "0") * 100 + Number(frac.slice(0, 2)) + (Number(frac[2]) >= 5 ? 1 : 0);
  return m[1] === "-" ? -whole : whole;
};
const money = (c) => (c / 100).toFixed(2);
const fiat = (code) => FIAT.has(code);

/** Whether decimal `text` has a digit other than 0 below the cent (cents rounds it): "5.00001" does, "5.00000" doesn't. */
const subcent = (text) => {
  const m = /^\s*[-+]?\d*(?:\.(\d*))?\s*$/.exec(String(text ?? ""));
  return m === null ? Number(text) * 100 !== Math.round(Number(text) * 100) : /[1-9]/.test((m[1] ?? "").slice(2));
};
/** How many of `texts` (the decimals one amount was rounded from) have digits below the cent. */
const roundings = (...texts) => texts.filter((t) => t !== null && t !== undefined && t !== "" && subcent(t)).length;
/** `record`, kept in `marks` with the roundings of `texts` its amount was made of, when it has any. */
function mark(marks, record, ...texts) {
  const n = roundings(...texts);
  if (n > 0) marks.set(record, n);
  return record;
}

/**
 * A balance's tolerance (Il Conto's BalanceRecord `tolerance`): 0.01 for
 * Bitstamp's truncation to the cent, and 0.005 for each of `n` roundings
 * of an amount with digits below the cent, as a decimal string ("0.01",
 * "0.015", "0.02").
 */
function toleranceOf(n) {
  const thousandths = 10 + 5 * n;
  const frac = String(thousandths % 1000).padStart(3, "0").replace(/0$/, "");
  return `${Math.floor(thousandths / 1000)}.${frac}`;
}

/**
 * Whether `html`, Bitstamp's security page, asks for a code: a form with a
 * field to type in (Bitstamp's own form isn't captured yet, so any form
 * with a visible field counts).
 */
const asksCode = (html) => /<form\b[^>]*>(?:(?!<\/form>)[\s\S])*<input\b(?![^>]*\btype\s*=\s*["']?(?:hidden|submit|button)\b)[^>]*>/i.test(String(html ?? ""));

/**
 * What a 401 or 403 of Bitstamp's means: its step-up (StepUp, `stepUp`
 * said) when its JSON body's `code` is `sca-required`, else the session
 * refused (SignedOut).
 */
function refusal(response, stepUp) {
  let code = null;
  try {
    code = JSON.parse(response.text())?.code ?? null;
  } catch {
    code = null;
  }
  return code === SCA_REQUIRED ? Object.assign(new StepUp(stepUp), { asks: true, sca: true }) : new SignedOut("Bitstamp refused the session");
}

/**
 * GET `path` of Bitstamp's internal API, with its page's same-origin
 * headers (`csrf`, the csrftoken cookie, when the page has one); answers
 * its JSON. Landing on the security page throws StepUp, `asks` saying
 * whether the page it answered asks for a code.
 */
async function api(ctx, path, csrf) {
  const headers = { accept: "application/json", "x-requested-with": "XMLHttpRequest", ...(csrf ? { "x-csrftoken": csrf } : {}) };
  const response = await ctx.fetch(`${ORIGIN}/api-internal/${path}`, { headers });
  if (response.status === 401 || response.status === 403) throw refusal(response, STEP_UP);
  const text = response.text();
  if (SECURITY.test(String(response.url ?? ""))) throw Object.assign(new StepUp(STEP_UP), { asks: asksCode(text) });
  if (/^\s*</.test(text)) throw new SiteCheck(SITE_CHECK);
  if (!response.ok) throw new Error(`${path.split("?")[0]} answered ${response.status}`);
  return JSON.parse(text);
}

/**
 * A window's rows. A window without any (months with no transactions)
 * answers no `data`, or an empty one: it is simply empty.
 */
function windowRows(answer) {
  const data = answer?.data;
  if (data === undefined || data === null || (typeof data === "object" && Object.keys(data).length === 0)) return [];
  if (!Array.isArray(data)) throw new Error("the web history answered its rows in a form the adapter doesn't know");
  return data;
}

/**
 * Why Bitstamp stopped a read of its history, as `api` or `exported` threw
 * it: "site_check" for a page instead of data, "step_up" when its security
 * page asks for a code, "sca" for its 401 `sca-required`, else "security".
 * Any other error is thrown again.
 */
function stopOf(error) {
  if (error instanceof SiteCheck) return "site_check";
  if (error instanceof StepUp) return error.sca ? "sca" : error.asks ? "step_up" : "security";
  throw error;
}

/**
 * The history, newest first, window by window (each asked once the one
 * before answered, and `pause` after it: at least PACE_MS), from `from`
 * (inclusive) to `to`. When Bitstamp stops it, `stopped` says why
 * (stopOf's) and `readFrom` is the oldest day read, null when no window
 * was.
 */
async function history(ctx, from, to, csrf, pause) {
  const rows = [];
  let readFrom = null;
  let end = new Date(`${to}T00:00:00Z`);
  const start = new Date(`${from}T00:00:00Z`);
  for (let first = true; end >= start; first = false) {
    if (!first) await pause(PACE_MS);
    const begin = new Date(Math.max(start.getTime(), end.getTime() - (WINDOW_DAYS - 1) * DAY_MS));
    ctx.progress({ message: `Bitstamp's history to ${day(end)}` });
    let answer;
    try {
      answer = await api(ctx, `users/me/history-transactions/?limit=${LIMIT}&type=all&from_date=${day(begin)}&to_date=${day(end)}&currency=all&tradeAccount=all&sort_by=datetime&sort=desc`, csrf);
    } catch (error) {
      return { rows, readFrom, stopped: stopOf(error) };
    }
    rows.push(...windowRows(answer));
    readFrom = day(begin);
    end = new Date(begin.getTime() - DAY_MS);
  }
  return { rows, readFrom, stopped: null };
}

/** The day of a web history row (its `timestamp`, Unix seconds), or null without one. */
const rowDay = (row) => (Number.isFinite(Number(row?.timestamp)) && String(row?.timestamp ?? "").trim() !== "" ? day(new Date(Number(row.timestamp) * 1000)) : null);
/** What tells two answers' copies of one row apart from another row: all it states. */
const rowKey = (row) => JSON.stringify([row.type, row.timestamp, row.amount, row.fee, row.value, row.txid ?? null]);
const dayBefore = (d) => day(new Date(Date.parse(`${d}T00:00:00Z`) - DAY_MS));

/**
 * The card history from `from` to `to` (inclusive), in as few requests as
 * Bitstamp allows: a span one window covers is that window; a longer one is
 * one request with no range, which answers the history oldest first, up to
 * LIMIT rows and with no paging (the operator's run of 2026-12-24: 42 rows,
 * 2017 to 2025, as 37 windows gave them). Under LIMIT rows that is all of it;
 * at LIMIT, the windows from the last row's day to `to` give the rest, newest
 * first and paced, each row once. Bitstamp's security page budgets some 40
 * history requests, whatever the pace, so 37 windows were nearly all of it.
 * When Bitstamp stops it, `stopped` says why (stopOf's) and `missing` is
 * the days not read, [first, last]; `rows` is what was.
 */
async function cardHistory(ctx, from, to, csrf, pause) {
  if (to < from) return { rows: [], stopped: null, missing: null };
  if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) < WINDOW_DAYS * DAY_MS) {
    const one = await history(ctx, from, to, csrf, pause);
    return { rows: one.rows, stopped: one.stopped, missing: one.stopped === null ? null : [from, to] };
  }
  ctx.progress({ message: "Bitstamp's card history" });
  let answer;
  try {
    answer = await api(ctx, `users/me/history-transactions/?limit=${LIMIT}&type=all&currency=all&tradeAccount=all&sort_by=datetime&sort=asc`, csrf);
  } catch (error) {
    return { rows: [], stopped: stopOf(error), missing: [from, to] };
  }
  const rows = windowRows(answer);
  if (rows.length < LIMIT) return { rows, stopped: null, missing: null };
  // As many rows as it gives: the rest, from the day of the newest of them.
  const last = rows.map(rowDay).filter((d) => d !== null).reduce((a, d) => (d > a ? d : a), from);
  const seen = new Map();
  for (const row of rows) {
    if ((rowDay(row) ?? last) >= last) seen.set(rowKey(row), (seen.get(rowKey(row)) ?? 0) + 1);
  }
  await pause(PACE_MS);
  const more = await history(ctx, last, to, csrf, pause);
  for (const row of more.rows) {
    const twice = seen.get(rowKey(row)) ?? 0;
    if (twice > 0) seen.set(rowKey(row), twice - 1);
    else rows.push(row);
  }
  return { rows, stopped: more.stopped, missing: more.stopped === null ? null : [last, more.readFrom === null ? to : dayBefore(more.readFrom)] };
}

/** Every kind of row the export can hold, as its Transaction History page asks for them. */
const EXPORT_KINDS = ["buy", "sell", "convert", "deposit", "crypto_deposit_revert", "withdrawal", "ach_deposit", "earn", "rewards", "subaccount_transfer", "inter_account_transfer", "transfer", "rdeposit", "rpayment", "xrpsale", "intercash", "gold_withdrawal", "rfq", "conversion", "offexchange_custody", "onexchange_credit", "otc", "settlement", "perp_position_settlement", "collateral_liquidation", "insurance_fund_claim"];

/** The export's rows, from `from` to `to`, as objects by column name. */
async function exported(ctx, from, to) {
  const query = [`fromDate=${from}`, `toDate=${to}`, "useRfc4180=true", ...EXPORT_KINDS.map((k) => `${k}=true`)].join("&");
  const response = await ctx.fetch(`https://www.bitstamp.net/account/transactions/csv/export/?${query}`, { headers: { accept: "text/csv" } });
  if (response.status === 401 || response.status === 403) throw refusal(response, SCA_EXPORT);
  if (SECURITY.test(String(response.url ?? ""))) throw new StepUp(STEP_UP);
  const text = response.text();
  if (!/^ID,/.test(text)) {
    // A page where its CSV was expected: the site check's (the operator's 1.2.4 run).
    if (/^\s*</.test(text)) throw new SiteCheck(SITE_CHECK);
    throw new Error(`the transactions export answered ${response.status}`);
  }
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const header = csvLine(lines[0]);
  return lines.slice(1).map((l) => Object.fromEntries(csvLine(l).map((v, i) => [header[i], v])));
}

/** One CSV line (RFC 4180: double quotes, doubled inside). */
function csvLine(line) {
  const out = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted && ch === '"' && line[i + 1] === '"') {
      cell += '"';
      i++;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === "," && !quoted) {
      out.push(cell);
      cell = "";
    } else {
      cell += ch;
    }
  }
  out.push(cell);
  return out;
}

/** Text decimal arithmetic for units, to 8 places. */
const units = (n) => Number(n.toFixed(8)).toString();
const crypto = (code) => ({ symbol: code, name: code, asset_kind: "crypto" });

/** A trade of the market (`Market`, `Buy` or `Sell`). */
const trade = (row) => row.Type === "Market" && (row.Subtype === "Buy" || row.Subtype === "Sell");

/** Whether `row` is a trade of a crypto asset priced in a fiat currency other than the account's. */
const priced = (row) => trade(row) && !fiat(row["Amount currency"]) && fiat(row["Value currency"]) && row["Value currency"] !== CURRENCY;

/** A rate as text: at most 8 places, no trailing zeros. */
const rate = (n) => units(n);

/**
 * The records of one export row (`investments` and `transactions`), or
 * null for a move between sub-accounts; `unknown` gathers kinds it reads
 * only by their amount. `rateOf(code, day)` is Bitstamp's EUR/`code`
 * close of `day` (units of `code` per euro), or null. `marks` takes each
 * record whose amount was rounded from digits below the cent, with how
 * many such roundings it holds (its tolerance's n).
 */
function exportRecords(row, unknown, rateOf, marks) {
  const common = {
    canonical_id: `bitstamp_${row.ID}`,
    date: String(row.Datetime ?? "").slice(0, 10),
    account_id: ACCOUNT,
    status: "posted",
    institution_name: INSTITUTION,
    source: SOURCE,
  };
  const qty = Math.abs(Number(row.Amount));
  const cur = row["Amount currency"];
  const fee = Number(row.Fee || 0);
  const feeCur = row["Fee currency"] || null;
  const kind = `${row.Type}${row.Subtype ? `/${row.Subtype}` : ""}`;
  const cash = (id, cents, currency, description) => ({ ...common, canonical_id: id, activity_type: "currency_exchange", sub_type: null, amount: money(cents), currency, description });
  const marked = (record, ...texts) => mark(marks, record, ...texts);
  const feeIn = (code) => (feeCur === code ? row.Fee : null);
  if (row.Type === "Sub Account Transfer") return null;
  const vcur = row["Value currency"];
  const buy = row.Subtype === "Buy";
  if (trade(row) && fiat(cur) && fiat(vcur)) {
    // One fiat currency for another: money out in one, in in the other,
    // each net of a fee charged in it.
    const given = cents(String(qty));
    const value = cents(row.Value);
    const curFee = feeCur === cur ? cents(row.Fee) : 0;
    const valueFee = feeCur === vcur ? cents(row.Fee) : 0;
    const description = `Currency exchange: ${buy ? "bought" : "sold"} ${row.Amount} ${cur} for ${row.Value} ${vcur}${fee ? ` (fee ${row.Fee} ${feeCur})` : ""}`;
    return {
      investments: [],
      transactions: [
        marked(cash(`bitstamp_${row.ID}_${cur}`, buy ? given - curFee : -(given + curFee), cur, description), row.Amount, feeIn(cur)),
        marked(cash(`bitstamp_${row.ID}_${vcur}`, buy ? -(value + valueFee) : value - valueFee, vcur, description), row.Value, feeIn(vcur)),
      ],
    };
  }
  if (trade(row) && !fiat(vcur)) {
    // Priced in another crypto asset (XRP/BTC): one asset converted into the other.
    const value = Number(row.Value);
    const quoteFee = feeCur === vcur ? fee : 0;
    const baseFee = feeCur === cur ? fee : 0;
    const given = buy ? { code: vcur, units: units(value + quoteFee) } : { code: cur, units: units(qty + baseFee) };
    const got = buy ? { code: cur, units: units(qty - baseFee) } : { code: vcur, units: units(value - quoteFee) };
    return { investments: [{ ...common, activity_type: "conversion", amount: "0.00", currency: CURRENCY, description: `${row.Subtype} ${row.Amount} ${cur} for ${row.Value} ${vcur}${fee ? ` (fee ${row.Fee} ${feeCur})` : ""}`, investment: { kind: "conversion", security: crypto(given.code), quantity: given.units, target: crypto(got.code), target_quantity: got.units, price: null } }], transactions: [] };
  }
  if (trade(row)) {
    const value = cents(row.Value);
    const fiatFee = feeCur === vcur ? cents(row.Fee) : 0;
    // A fee in the asset itself comes off what was bought, or out with what was sold.
    const cryptoFee = feeCur === cur ? fee : 0;
    const quantity = units(buy ? qty - cryptoFee : qty + cryptoFee);
    const paid = buy ? -(value + fiatFee) : value - fiatFee;
    const noted = cryptoFee ? ` (fee ${row.Fee} ${cur})` : "";
    const r = vcur === CURRENCY ? 1 : rateOf(vcur, common.date);
    // In EUR, or with no rate for its day as Bitstamp states it, in its own currency.
    if (r === 1 || r === null) {
      return { investments: [marked({ ...common, activity_type: buy ? "buy" : "sell", amount: money(paid), currency: vcur, description: `${row.Subtype} ${row.Amount} ${cur}${noted}`, investment: { kind: buy ? "buy" : "sell", security: crypto(cur), quantity, price: row.Rate || null, fee: money(fiatFee) } }, row.Value, feeIn(vcur))], transactions: [] };
    }
    // In EUR at the day's rate, and the money changed into or out of EUR for it.
    const eur = Math.round(paid / r);
    const at = `at Bitstamp's EUR/${vcur} close of ${rate(r)} that day`;
    const [changed, into] = buy ? [`${money(-paid)} ${vcur}`, `${money(-eur)} ${CURRENCY}`] : [`${money(eur)} ${CURRENCY}`, `${money(paid)} ${vcur}`];
    const exchange = `Currency exchange for the ${cur} trade: ${changed} to ${into}, ${at}`;
    return {
      investments: [{ ...common, activity_type: buy ? "buy" : "sell", amount: money(eur), currency: CURRENCY, description: `${row.Subtype} ${row.Amount} ${cur} for ${row.Value} ${vcur}, ${at}${noted}`, investment: { kind: buy ? "buy" : "sell", security: crypto(cur), quantity, price: row.Rate ? rate(Number(row.Rate) / r) : null, fee: money(Math.round(fiatFee / r)) } }],
      // Bitstamp's money is the other currency's; the euros are the run's own, in and out, to the cent.
      transactions: [marked(cash(`bitstamp_${row.ID}_${vcur}`, paid, vcur, exchange), row.Value, feeIn(vcur)), cash(`bitstamp_${row.ID}_${CURRENCY}`, -eur, CURRENCY, exchange)],
    };
  }
  // Money or units moving: in or out by the row's sign, or by its kind.
  if (!["Deposit", "Withdrawal", "Inter Account Transfer"].includes(row.Type)) unknown.add(kind);
  const into = row.Type === "Withdrawal" ? false : !String(row.Amount).trim().startsWith("-");
  const sameFee = feeCur === cur ? fee : 0;
  if (fiat(cur)) {
    const moved = cents(String(qty)) * (into ? 1 : -1) - cents(String(sameFee));
    return { investments: [], transactions: [marked({ ...common, activity_type: into ? "cash_deposit" : "cash_withdrawal", sub_type: null, amount: money(moved), currency: cur, description: kind }, row.Amount, feeIn(cur))] };
  }
  const quantity = units(into ? qty - sameFee : qty + sameFee);
  // Units arriving with no trade come at the cost Bitstamp states: none.
  const cost = into ? { price: "0" } : { price: null };
  const described = into ? `${kind}: ${quantity} ${cur}, no cost stated` : `${kind}: ${quantity} ${cur}`;
  return { investments: [{ ...common, activity_type: into ? "transfer_in" : "transfer_out", amount: "0.00", currency: CURRENCY, description: described, investment: { kind: into ? "transfer_in" : "transfer_out", security: crypto(cur), quantity, ...cost } }], transactions: [] };
}

/** GET `path` of Bitstamp's public market data (/api/v2/); answers its JSON, or null when it answers none. */
async function market(ctx, path) {
  const response = await ctx.fetch(`https://www.bitstamp.net/api/v2/${path}`, { headers: { accept: "application/json" } });
  const text = response.text();
  if (!response.ok || /^\s*</.test(text)) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Bitstamp's daily closes of EUR in `code` (units of `code` per euro), by
 * day, from `from` to `to`: at most 1000 days a request. Null when it
 * answers none, or no close.
 */
async function eurCloses(ctx, code, from, to) {
  const closes = new Map();
  const end = Date.parse(`${to}T00:00:00Z`) / 1000;
  for (let start = Date.parse(`${from}T00:00:00Z`) / 1000; start <= end; start += 1000 * 86400) {
    ctx.progress({ message: `Bitstamp's EUR/${code} rates from ${day(new Date(start * 1000))}` });
    const stop = Math.min(end, start + 999 * 86400);
    const data = await market(ctx, `ohlc/eur${code.toLowerCase()}/?step=86400&limit=1000&start=${start}&end=${stop}`);
    if (data === null) return null;
    for (const candle of data.data?.ohlc ?? []) {
      const close = Number(candle.close);
      if (close > 0) closes.set(day(new Date(Number(candle.timestamp) * 1000)), close);
    }
  }
  return closes.size > 0 ? closes : null;
}

/**
 * A card purchase from the web history: the fiat it paid in, net of its
 * fee when the fee is in that currency, else with the fee apart, in its own.
 */
function cardRecords(row, marks) {
  const a = amount(row.amount);
  const f = amount(row.fee);
  const fee = f && cents(f.value) !== 0 ? f : null;
  const same = fee && fee.code === a.code;
  const common = cardCommon(row);
  const paid = { ...common, activity_type: "cash_deposit", sub_type: "card", amount: money(cents(a.value) - (same ? cents(fee.value) : 0)), currency: a.code, description: same ? `Card purchase (net of its ${fee.value} ${fee.code} fee)` : "Card purchase" };
  mark(marks, paid, a.value, same ? fee.value : null);
  // A fee under half a cent in another currency is sent as none: rounded to 0, it counts too.
  if (f && fee === null && f.code !== a.code) mark(marks, { date: common.date, account_id: common.account_id, currency: f.code }, f.value);
  return fee && !same ? [paid, mark(marks, { ...common, canonical_id: `${common.canonical_id}_fee`, activity_type: "cash_withdrawal", sub_type: "card_fee", amount: money(-cents(fee.value)), currency: fee.code, description: "Card purchase fee" }, fee.value)] : [paid];
}

/**
 * The export's deposits of fiat money, by day, currency and amount in
 * cents (gross, and net of a fee in the same currency): each a count, so
 * that a card purchase takes one.
 */
function depositsOf(rows) {
  const keys = new Map();
  for (const row of rows) {
    const cur = row["Amount currency"];
    if (row.Type !== "Deposit" || !fiat(cur)) continue;
    const gross = cents(String(Math.abs(Number(row.Amount))));
    const fee = row["Fee currency"] === cur ? cents(row.Fee || 0) : 0;
    const key = { day: String(row.Datetime ?? "").slice(0, 10), cur, amounts: [gross, gross - fee] };
    for (const c of new Set(key.amounts)) {
      const k = `${key.day} ${cur} ${c}`;
      keys.set(k, [...(keys.get(k) ?? []), key]);
    }
  }
  return keys;
}

/**
 * Whether the export holds `row`'s card purchase as a deposit (its day, its
 * fiat currency, its amount gross or net of its fee): takes that deposit,
 * so it stands for one purchase only.
 */
function takeDeposit(deposits, row) {
  const a = amount(row.amount);
  if (a === null || !fiat(a.code)) return false;
  const f = amount(row.fee);
  const fee = f && f.code === a.code ? cents(f.value) : 0;
  const on = day(new Date(Number(row.timestamp) * 1000));
  for (const c of new Set([cents(a.value), cents(a.value) - fee])) {
    const found = (deposits.get(`${on} ${a.code} ${c}`) ?? []).find((d) => !d.taken);
    if (found) {
      found.taken = true;
      return true;
    }
  }
  return false;
}

/** `n` as a decimal string: ten significant digits, no exponent, no trailing zeros. */
function decimal(n) {
  const places = Math.min(20, Math.max(0, 9 - Math.floor(Math.log10(Math.abs(n)))));
  return n.toFixed(places).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

// The least worth a price is taken from: `counter.balance` is to the cent,
// so below 1.00 its rounding alone would put the price over 0.5% off.
const PRICED_FROM = 100;

/**
 * A crypto entry of the balances' `total[]` as a position: its units
 * (`balance`, which matched the history's on the user's account,
 * 2026-11-28), with its worth and price from `counter` when the counter is
 * the account's currency. `value` is never read: it has 8 decimals and
 * matches no EUR amount (value / balance gave prices hundreds to thousands
 * of times off the market's, on the user's account, 2026-12-22).
 * Answers `{ record, why }`, `why` being "priced", "other_counter" (with
 * `counter`, its code), "no_counter" or "small".
 */
function position(b) {
  const record = { security: crypto(b.code), quantity: String(b.balance) };
  const counter = b.counter;
  const worth = counter && /^-?\d+(?:\.\d+)?$/.test(String(counter.balance ?? "")) ? cents(counter.balance) : null;
  if (worth === null) return { record, why: "no_counter" };
  if (counter.code !== CURRENCY) return { record, why: "other_counter", counter: String(counter.code) };
  if (Math.abs(worth) < PRICED_FROM) return { record, why: "small" };
  return { record: { ...record, price: decimal(worth / 100 / Number(b.balance)), value: money(worth) }, why: "priced" };
}

/** What a run says, once, of the positions it sent (`position`'s answers). */
function positionsSent(sent) {
  const of = (why) => sent.filter((p) => p.why === why).map((p) => p.record.security.symbol);
  const other = [...new Set(sent.filter((p) => p.why === "other_counter").map((p) => p.counter))];
  const parts = [
    ["priced", `with Bitstamp's ${CURRENCY} value and its price`],
    ["other_counter", `with quantity only (no reliable price: Bitstamp valued them in ${other.join(", ")}, not ${CURRENCY})`],
    ["no_counter", `with quantity only (no reliable price: Bitstamp gave no value in ${CURRENCY})`],
    ["small", `with quantity only (no reliable price: worth under 1.00 ${CURRENCY}, too little to price)`],
  ].filter(([why]) => of(why).length > 0).map(([why, how]) => `${how}: ${of(why).join(", ")}`);
  return `positions sent ${parts.join("; ")}`;
}

const cardCommon = (row) => ({
  canonical_id: `bitstamp_card_${row.timestamp}_${String(row.amount ?? "").replace(/[^0-9A-Za-z.-]/g, "")}`,
  date: day(new Date(Number(row.timestamp) * 1000)),
  account_id: ACCOUNT,
  status: "posted",
  institution_name: INSTITUTION,
  source: SOURCE,
});

/**
 * Whether `html` is Bitstamp's site check's page (Imperva's, some 212
 * bytes): its script and an empty body, never Transaction History's.
 */
const checkPage = (html) => /_Incapsula_Resource/.test(String(html ?? "")) || (/<script\b/i.test(String(html ?? "")) && /<body\b[^>]*>\s*<\/body>/i.test(String(html ?? "")));

/**
 * Loads the Transaction History page, the export's own (HISTORY_PAGE), as
 * the browser asks for a page: its markup is only told apart from the
 * site check's. Landing on the security page is the step-up; the site
 * check's page (SiteCheck) stops the run before any read; another answer
 * than the page is logged, and the export says what it gives.
 */
async function historyPage(ctx) {
  ctx.progress({ message: "Bitstamp's Transaction History page" });
  const page = await ctx.fetch(HISTORY_PAGE, { headers: { accept: "text/html,application/xhtml+xml" } });
  if (SECURITY.test(String(page.url ?? ""))) throw new StepUp(STEP_UP);
  if (checkPage(page.text())) throw new SiteCheck(SITE_CHECK);
  if (!page.ok) ctx.log(`Bitstamp's Transaction History page answered ${page.status}`);
}

/** The progress naming Transaction History, whose load in the person's tab lifts the stop `said` (ADR-1005 decision 17). */
const pageWait = (ctx, said) => ctx.progress({ message: said, needs_you: "page", page: { url: HISTORY_PAGE, title: HISTORY_TITLE } });

/**
 * Whether Bitstamp says the session is strongly authenticated now (its
 * /sca/ status: `isStronglyAuthenticated`, until `expiresAt`, Unix
 * seconds): false only when it says it isn't, or that it expired; true
 * when it answers in a form the adapter doesn't know (its 401 then says).
 */
async function strong(ctx, csrf) {
  let status;
  try {
    status = (await api(ctx, "users/me/sca/", csrf))?.data;
  } catch (error) {
    if (error instanceof SignedOut || error instanceof SiteCheck || error instanceof StepUp) throw error;
    ctx.log(`Bitstamp's strong authentication status didn't read (${error.message}): its export says`);
    return true;
  }
  if (status?.isStronglyAuthenticated === false) return false;
  const until = Number(status?.expiresAt);
  return !(status?.isStronglyAuthenticated === true && Number.isFinite(until) && until > 0 && until * 1000 <= Date.now());
}

const isDay = (d) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d);

/**
 * The tolerance of each currency's cash (by `${account} ${currency}`), and
 * what the source keeps for the next run. A run that read the whole history
 * (`whole`) counts every row it read, afresh: what was kept counted only
 * the rows of the runs that kept it, from the first of them (`kept.from`),
 * and an incremental first run's count never held the rows before it.
 * Another run counts n of every row delivered before (`kept.subcent`,
 * counted through `kept.through`) and of this run's roundings after that
 * day (`marks`: each record sent, or a fee rounded to none, with its
 * roundings), and of every rounding in `fresh` whatever its day (card
 * purchases of a part an earlier run couldn't read, never counted). The
 * next run's count goes through yesterday (`until`): today's rows may still
 * come. `from` is the first day the count holds, when known.
 */
function tolerances(kept, marks, fresh, until, whole, read) {
  const known = kept !== null && typeof kept === "object" && !whole;
  const through = known && typeof kept.through === "string" ? kept.through : null;
  const before = known && typeof kept.subcent === "object" && kept.subcent !== null ? kept.subcent : {};
  const n = {};
  const next = {};
  for (const [key, count] of Object.entries(before)) {
    if (Number.isInteger(count) && count >= 0) n[key] = next[key] = count;
  }
  const add = (record, roundingsOf) => {
    const key = `${record.account_id} ${record.currency}`;
    n[key] = (n[key] ?? 0) + roundingsOf;
    if (record.date <= until) next[key] = (next[key] ?? 0) + roundingsOf;
  };
  for (const [record, roundingsOf] of marks) if (through === null || record.date > through) add(record, roundingsOf);
  for (const [record, roundingsOf] of fresh) add(record, roundingsOf);
  const from = whole ? FIRST_DAY : known ? (isDay(kept.from) ? kept.from : null) : read;
  return { n, from, kept: { through: through !== null && through > until ? through : until, subcent: next, ...(from === null ? {} : { from }) } };
}

/** The card history's part a run couldn't read (`kept.resumes.cards`, [first, last]), or null. */
function gapOf(kept) {
  const cards = kept?.resumes?.cards;
  return Array.isArray(cards) && cards.length === 2 && cards.every(isDay) && cards[0] <= cards[1] ? [cards[0], cards[1]] : null;
}

/**
 * The run ends on Bitstamp's step-up, saying `reason`: signed in, asked to
 * confirm it's them. Il Conto's outcomes have none for it, so it ends
 * signed out, its last progress saying it waits for a step-up
 * (`needs_you: "step_up"`): the extension then waits with these words and
 * "Run again", never asking to sign in (ADR-1351, amended 2026-12-24), as
 * Bitstamp's confirmation is a dialog on its page, which loads none.
 */
function stepUp(ctx, reason) {
  ctx.progress({ message: reason, needs_you: "step_up" });
  ctx.status("signed_out", { reason });
}

/** What the card history's stop said (stopOf's reason). */
const STOP_SAID = { step_up: STEP_UP, security: STOPPED, sca: SCA_EXPORT, site_check: SITE_CHECK };

defineAdapter(async (ctx) => {
  const today = day(new Date());
  // What the extension adds to ctx (ADR-1002 decision 41): its pause, and what it keeps for the source.
  const extension = ctx.extension ?? {};
  const pause = typeof extension.wait === "function" ? (ms) => extension.wait(ms) : async () => {};
  try {
    // The page the export belongs to, first, as a person opens it before exporting.
    await historyPage(ctx);
    // The page's CSRF header is its csrftoken cookie's value, sent back as its own calls send it.
    const csrf = await ctx.cookies.get(CSRF_COOKIE);
    const from = ctx.since ?? FIRST_DAY;
    const whole = ctx.since === undefined;
    const back = (d) => Date.parse(`${today}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`) > SCA_DAYS * DAY_MS;
    // More than 90 days back: only once Bitstamp says the person confirmed it's them, within the hour.
    if (back(from) && !(await strong(ctx, csrf))) {
      stepUp(ctx, SCA_EXPORT);
      return;
    }
    // The card purchases an earlier run couldn't read (ADR-1005 decision 16): read again, from where it stopped.
    const gap = gapOf(extension.kept);
    const older = gap !== null && gap[0] < from ? [gap[0], gap[1] < from ? gap[1] : dayBefore(from)] : null;
    // Past 90 days only when strongly authenticated: else that part waits, and the rest is read.
    let skipped = older !== null && !back(from) && back(older[0]) && !(await strong(ctx, csrf)) ? "sca" : null;
    const balances = (await api(ctx, `users/me/balances/?counter=${CURRENCY}`, csrf)).data ?? {};
    await ctx.output.accounts([{ account_id: ACCOUNT, institution_name: INSTITUTION, source: SOURCE, name: "Bitstamp", currency: CURRENCY, kind: "investment" }]);
    const unknown = new Set();
    const marks = new Map();
    const fresh = new Map();
    const investments = [];
    const transactions = [];
    const problems = [];
    const rows = (await exported(ctx, from, today)).filter((row) => String(row.Datetime ?? "").slice(0, 10) >= from);
    // The export of the part's days, for its deposits alone (its rows were delivered): a card purchase it holds is that deposit's.
    let olderRows = [];
    if (older !== null && skipped === null) {
      try {
        olderRows = await exported(ctx, older[0], older[1]);
      } catch (error) {
        skipped = stopOf(error);
      }
    }
    // The EUR rates of the days with trades priced in another fiat currency.
    const closes = new Map();
    for (const code of new Set(rows.filter(priced).map((row) => row["Value currency"]))) {
      const days = rows.filter((row) => priced(row) && row["Value currency"] === code).map((row) => String(row.Datetime).slice(0, 10)).sort();
      // From a week before the first, which a day without a close looks back to.
      const read = await eurCloses(ctx, code, day(new Date(Date.parse(`${days[0]}T00:00:00Z`) - 6 * DAY_MS)), days[days.length - 1]);
      if (read === null) problems.push(`Bitstamp didn't give its EUR/${code} rates: its trades priced in ${code} were sent in ${code}, which Il Conto can't record for a security it holds in EUR`);
      closes.set(code, read);
    }
    const missing = new Set();
    // The day's close, else the latest of the week before it.
    const rateOf = (code, on) => {
      const known = closes.get(code);
      for (let back = 0; back < 7 && known !== null; back++) {
        const found = known.get(day(new Date(Date.parse(`${on}T00:00:00Z`) - back * DAY_MS)));
        if (found !== undefined) return found;
      }
      if (known !== null) missing.add(`${code} on ${on}`);
      return null;
    };
    for (const row of rows) {
      const out = exportRecords(row, unknown, rateOf, marks);
      if (out === null) continue;
      investments.push(...out.investments);
      transactions.push(...out.transactions);
    }
    if (missing.size > 0) problems.push(`Bitstamp gave no EUR rate for ${[...missing].join(", ")}: those trades were sent in their own currency`);
    // Card purchases, from the web history (the export leaves them out),
    // unless the export has the purchase's money as a deposit of its own.
    const again = older !== null && skipped === null ? gap : null;
    const within = (on, range) => range !== null && on !== null && on >= range[0] && on <= range[1];
    const read = await cardHistory(ctx, again === null ? from : again[0], today, csrf, pause);
    const deposits = depositsOf([...rows, ...olderRows]);
    let inExport = 0;
    for (const row of read.rows) {
      if (row.type !== "Crypto currency purchase") continue;
      const on = rowDay(row);
      // The no-range read answers the whole history: only the days this run reads.
      if (on !== null && on < from && !within(on, again)) continue;
      if (takeDeposit(deposits, row)) inExport++;
      else transactions.push(...cardRecords(row, within(on, gap) ? fresh : marks));
    }
    if (inExport > 0) ctx.log(`card purchases already in the export as deposits, left out of the web history's: ${inExport}`);
    if (investments.length > 0) await ctx.output.investments(investments);
    if (transactions.length > 0) await ctx.output.transactions(transactions);
    // Today's holdings: every crypto asset of every sub-account, with the
    // account currency's cash; then the cash of each fiat currency on its
    // own, which Il Conto checks against that currency's cash.
    const total = (balances.total ?? []).filter((b) => Number(b.balance) !== 0);
    const sent = total.filter((b) => b.isCrypto).map(position);
    const positions = sent.map((p) => p.record);
    if (sent.length > 0) ctx.log(positionsSent(sent));
    const cashIn = (code) => total.find((b) => b.code === code);
    // Each cash balance with what Bitstamp's truncation and the rows' rounding may put between it and the rows' sum.
    const counted = tolerances(extension.kept, marks, fresh, dayBefore(today), whole, from);
    if (counted.from !== FIRST_DAY) ctx.log(`the balances' tolerance counts the rows since ${counted.from ?? "an earlier export"} only: Export everything again counts them all`);
    const balance = (code, extra = {}) => ({ institution_name: INSTITUTION, account_id: ACCOUNT, source: SOURCE, date: today, amount: money(cashIn(code) ? cents(cashIn(code).balance) : 0), currency: code, tolerance: toleranceOf(counted.n[`${ACCOUNT} ${code}`] ?? 0), ...extra });
    // Each other fiat currency it holds, or that the run's cash moved (its balance may be 0).
    const moved = transactions.map((t) => t.currency);
    const others = [...new Set([...total.filter((b) => !b.isCrypto).map((b) => b.code), ...moved])].filter((code) => code !== CURRENCY).sort();
    await ctx.output.balances([balance(CURRENCY, { positions }), balance(CURRENCY), ...others.map((code) => balance(code))]);
    ctx.log(`Bitstamp: ${investments.length} activities, ${transactions.length} cash movements`);
    // The card history's parts Bitstamp stopped (ADR-1005 decision 16): said with the days not read, and read again next run.
    const stops = [];
    const unread = [];
    if (skipped !== null) {
      stops.push(`${STOP_SAID[skipped]} (card purchases from ${older[0]} to ${older[1]} weren't read)`);
      unread.push(older);
    }
    if (read.stopped !== null) {
      const none = read.missing[0] === (again === null ? from : again[0]) && read.missing[1] === today;
      stops.push(`${STOP_SAID[read.stopped]} (${none ? "no card purchases were read" : `card purchases from ${read.missing[0]} to ${read.missing[1]} weren't read`})`);
      unread.push(read.missing);
    }
    if (unknown.size > 0) ctx.log(`rows of kinds read by their amount only: ${[...unknown].join(", ")}`);
    // Stopped by the security check or the site check: its last progress names the page whose load in the tab lifts it, for the extension's button.
    const lifted = [read.stopped, skipped].find((stop) => stop === "security" || stop === "site_check");
    if (problems.length === 0 && lifted !== undefined) pageWait(ctx, STOP_SAID[lifted]);
    if (problems.length > 0 || stops.length > 0) ctx.accountFailed(ACCOUNT, [...stops, ...problems].join("; "));
    // The account's start (ADR-1052): read whole, the day before its first row; with the card history cut, once its part is read.
    const owed = isDay(extension.kept?.resumes?.first) ? extension.kept.resumes.first : null;
    const first = [...investments, ...transactions].reduce((a, r) => (a === null || r.date < a ? r.date : a), owed);
    const opens = (whole || owed !== null) && first !== null;
    // Kept by the extension once Il Conto took the run: the next run's n starts from it. A run cut only
    // by the card history's stop keeps it too, with the part it reads again (`resumes`, ADR-1005 decision 16).
    if (problems.length === 0 && typeof extension.keep === "function") {
      if (stops.length === 0) await extension.keep(counted.kept);
      else await extension.keep({ ...counted.kept, resumes: { cards: [unread.map((m) => m[0]).sort()[0], unread.map((m) => m[1]).sort().at(-1)], ...(opens ? { first } : {}) } });
    }
    if (opens && problems.length === 0 && stops.length === 0) {
      await ctx.output.balances({ institution_name: INSTITUTION, account_id: ACCOUNT, source: SOURCE, date: dayBefore(first), amount: "0.00", currency: CURRENCY, opening: true });
    }
  } catch (error) {
    if (error instanceof StepUp) stepUp(ctx, error.message);
    else if (error instanceof SiteCheck) {
      // Stopped before the export was read, signed in: it waits for Transaction History to load in the tab, never for a sign-in.
      pageWait(ctx, error.message);
      ctx.status("signed_out", { reason: error.message });
    } else if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else throw error;
  }
});
