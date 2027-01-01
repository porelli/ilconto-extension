// SPDX-License-Identifier: AGPL-3.0-or-later
// TD EasyWeb (easyweb.td.com): the accounts and their balances from the
// EasyWeb app's JSON API; the bank accounts' history, a POST naming the
// account (a write with an `{account}` placeholder, ADR-1009), in the app's
// windows of 60 days back to `since` or TD's online horizon; the credit
// cards' transactions by billing cycle (the card session EasyWeb opens when
// the person opens a card); and the eStatements, which TD sends base64
// inside JSON, saved as files from those bytes (`ctx.saveFile`) for the
// person's Il Conto or their folder. Ported from the extension's
// content/td.js (ADR-1003); the same records, ids and sources.
//
// The cards' and the eStatements' calls (`/waw/api/...`) answer only once
// EasyWeb's older pages opened their session, as a person's click on a card
// or on Statements & Documents does. So when a card's first cycle or the
// eStatements' account list is refused, the adapter opens that page itself
// (the `navigate` capability, Il Conto's ADR-1228; ADR-1002 decision 43), in
// the person's tab, one page at a time, each said in the run's log: the
// NorthStar app's own way in, `TransferInFromNorthStarServlet` with the
// page's route (and the card's `accountIdentifier`, another id than its
// `accountKey`, read from the accounts' summary by `accountKey`: Accounts
// Overview doesn't call the account list, which the adapter reads its
// accounts from with the app's headers). EasyWeb takes it on by itself (the
// operator's trace of 2026-12-31, names, paths and statuses only): the entry
// (200), `/waw/ezw/blank.jsp` (200), the route's page, `AccountDetailsServlet`
// or `EStatementAccountRepositoryServlet` (200), the first three pages that
// move on by themselves; then that page's form POST to `/waw/api/ssologin`
// (301 to `/waw/webui/acct/`) and the WAW app there (200). Only the entry is
// the adapter's; the site does the rest. The SSO POST is the page's own and
// a session's handoff, and the card's WAW app also POSTs
// `/ms/clty/v1/summary/card` (an XHR) as it loads: neither changes anything,
// so both are declared as writes (decision 34), which the adapter never
// sends. The tab is left on `/waw/webui/acct/`, where it ends: the `/ms/` API
// still answers there, and going back to Accounts Overview would load
// NorthStar again, which POSTs `/waw/api/common/transferout` and
// `sendnotification` (below), so the adapter never opens NorthStar's pages
// (`OCATransferInServlet`, `FinancialSummaryServlet`, `/ui/ew/fs`). A page
// that lands off EasyWeb (its sign-in) ends the run signed out. Where the
// runner opens no pages (Il Conto's harness and apps: no `ctx.extension`),
// the run says what to open instead, as before. The session the page opens
// answers only once the WAW app there has started, a second or three after
// it loads, and refuses (400) before: after a card's page the adapter first
// waits for the app's own call for the card's history (OPENED_MS), then the
// call is asked again while refused (`started()`, START_MS; the operator's
// retest of 1.0.36). Still refused, the card's page is opened once more and
// asked the same way (the operator's trace of 1.3.3: the first page after a
// sign-in can end refused for good, a second one reads); past that EasyWeb
// refused it, and the run says so.
//
// A run started on a NorthStar page (`/ui/ew/...`, Accounts Overview) asks
// nothing of `/waw/api/` before it opened the older pages: there such a call
// finds no WAW session at all (403), and the session EasyWeb then opens for
// the card refuses its history, the WAW app's own call too (400), as the
// operator's retest of 1.3.2 saw (2026-12-31; a strong hypothesis, not
// proven: a run from `/waw/webui/acct/`, whose early call answered 400, read
// the card, as a click from Accounts Overview did). So from NorthStar, or a
// page the runner doesn't name, a card's page or Statements & Documents is
// opened first, then read; from a `/waw/` page (`ctx.extension.startedOn`),
// each is asked first and opened only when refused, as before.
//
// The eStatements are also read, as the content script read them with
// pdf.js, by code (no AI): `ctx.pdf.read` (the `pdf` capability) gives a
// bank statement's text cells by position and a card statement's lines,
// and the parsers below ("The eStatements' rows") turn them into rows and
// the statement's opening and closing balances. Each statement is checked:
// a bank statement's every printed balance against its rows since the one
// before (its starting balance first), a card's previous balance plus its
// rows against its new balance. One that doesn't add up, or doesn't read,
// gives none of its rows and fails its account, saying by how much; the
// run goes on. Where the API and a statement both cover a period, **the
// API's rows win**: a statement gives only rows dated before the first
// transaction the API gave for that account (all of them when it gave
// none), as BMO's adapter fills its windows; its ids
// (`td_estmt_<date>_<payee>_<cents>`, the content script's, with `_2`,
// `_3` for repeats) are never the API's. A run without a PDF reader (no
// `ctx.pdf`, or a runner answering `pdf_unavailable`, as Il Conto's apps and
// harness do) saves the statements as files only, as before, and says so in
// its log.
//
// It runs in the person's own EasyWeb tab (extension.json, ADR-1002
// decision 32), never a copy: a copy loads EasyWeb's app again, and the app
// then POSTs `/ms/uainq/v1/accounts/sendnotification`, which asks TD to send
// a notification. That is no read, so it isn't declared as a write and the
// guard refuses it; TD's app then shows "We're sorry. Due to technical
// issues ..." and the run's requests fail (the operator's report of
// 2026-12-19, TD 1.2.1). In the person's tab the app already sent it before
// the run, and nothing is loaded again. It stays a known page write: if the
// page sends it during a run, it is blocked and stops nothing.
const ORIGIN = "https://easyweb.td.com";
const BANK = "TD";
const CARDS = ["VSA", "MCA", "ACA"];
const BANKING = ["PDA", "SDA", "SMA"];
const STATEMENTS = "td_estatement";
/** The most billing cycles read back. */
const MAX_CYCLES = 20;
/** The app's history window, in days, and the most windows read back (about five years). */
const WINDOW_DAYS = 60;
const MAX_WINDOWS = 30;
const NO_READER = "eStatements: this runner reads no PDFs, so they are saved as files only, unread";
const NO_CARD_SESSION = "open the card last in EasyWeb (click it on Accounts Overview after any other page, Statements & Documents too), then run again";
/** Said of a card whose page the run opened, and whose cycles EasyWeb still refused once its app had started. */
const NO_CARD_PAGE = "EasyWeb refused the card's history: open the card in EasyWeb, then run again";
/**
 * The way NorthStar (EasyWeb's accounts app) opens the older pages, as a
 * click does, and the routes of the two it opens: a card's details and
 * Statements & Documents. Both end in the WAW app, at LANDED.
 */
const ENTRY = `${ORIGIN}/waw/ezw/servlet/TransferInFromNorthStarServlet`;
const CARD_ROUTE = "servlet/ca.tdbank.banking.servlet.AccountDetailsServlet";
const STATEMENTS_ROUTE = "servlet/com.td.estatement.servlet.EStatementAccountRepositoryServlet";
const LANDED = "/waw/webui/acct/";
/** EasyWeb's older pages and their WAW app, where a `/waw/api/` call is made from. */
const WAW = "/waw/";
/** How long a page that didn't reach LANDED gets to go on by itself. */
const LANDING_MS = 2000;
/**
 * How long after a card's page the adapter waits before its first ask. The
 * WAW app's own call for the card's history came at most 3.4 s after the
 * page loaded in the operator's traces of 2026-12-31 (START_MS). In the
 * trace of 1.3.3 (2027-01-01, first run after a sign-in) the adapter's first
 * ask came right after the app's `features/user`, `init/global`,
 * `initialize` and `appcontent`, before its `accountlist` and the card's
 * `details`, and was refused (400); the app's own call for the history was
 * then refused too, and every ask after it. So the first ask waits past the
 * longest start the traces show, 4 s; `started()`'s asks follow. The adapter
 * can't see the app's calls (it never reads them): the pause is what it can
 * count.
 */
const OPENED_MS = 4000;
/**
 * The most times a run opens one card's page. In the trace of 1.3.3, a run
 * whose asks stayed refused after the card's page read the card when the
 * next run opened the page again; a third page was never needed.
 */
const CARD_PAGES = 2;
/**
 * The WAW app opens the session only once it has started, after LANDED
 * loaded: its own `init/global`, `initialize`, `accountlist` and the card's
 * `details`, then its own call for the card's history, at most 3.4 s later
 * in the operator's traces of 2026-12-31, while the adapter's first ask
 * after the page answered 400. So a call the page opens is asked again while
 * refused (REFUSED), after pauses doubling from START_FIRST_MS to
 * START_MOST_MS, as long as they add up to START_MS at most: 250, 500, 1000,
 * 2000 and 2000 ms, so after a card's page (OPENED_MS first) its last ask
 * comes about 10 s after the page loaded, nearly three times the longest
 * start the traces show. Still refused then, the app has started and EasyWeb
 * refuses the call (the traces: its own call refused too, and the adapter's
 * 11 more asks over 40 s all 400): asking on doesn't help, so the card's
 * page is opened again (CARD_PAGES), else the run says so. The adapter can't
 * see the app's own calls; its pauses are what it can count, and its asks
 * only add to the time.
 */
const START_MS = 6000;
const START_FIRST_MS = 250;
const START_MOST_MS = 2000;
/** What EasyWeb answers a call whose session isn't open: 400 (a card's cycle, 2026-12-31), 401 or 403. */
const REFUSED = [400, 401, 403];
const STARTING = "EasyWeb's accounts app is still starting: asking again while it does";
/** The accounts' summary, which names each card's page (`accountIdentifier`, by its `accountKey`). */
const SUMMARY = `${ORIGIN}/ms/uainq/v1/accounts/summary`;
const NO_STATEMENTS =
  "its history before TD's online horizon is in its eStatements, which EasyWeb didn't open: open Statements & Documents in EasyWeb once, then run again";
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
/** The months as the statements print them (`SEP`). */
const UPPER = Object.fromEntries(Object.entries(MONTHS).map(([name, n]) => [name.toUpperCase(), n]));

class SignedOut extends Error {}

const uuid = () =>
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r % 4) + 8).toString(16);
  });

const day = (d) => d.toISOString().slice(0, 10);
function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return day(d);
}
const ymd = (y, m, d) => `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

// The headers the EasyWeb app sends to its account services.
const bankingHeaders = () => ({
  traceabilityid: uuid(),
  messageid: uuid(),
  timestamp: new Date().toISOString(),
  "originating-channel-name": "EWP",
  "originating-app-name": "RWUI-uf-da",
  "originating-app-version-num": "25.8.2",
  "accept-language": "en_CA",
  "accept-secondary-language": "fr_CA",
  accept: "application/json",
});

// The headers the app sends to its eDelivery (statements) services.
const EDELIVERY = { accept: "application/json, text/plain, */*" };

function kindOf(type) {
  if (CARDS.includes(type)) return "credit_card";
  if (type === "PDA") return "chequing";
  if (type === "SDA" || type === "SMA") return "savings";
  return "other";
}

function cardRecord(txn, account, pending) {
  const debit = (txn.debit && txn.debit.amt) || 0;
  const credit = (txn.credit && txn.credit.amt) || 0;
  let amount = 0;
  let type = "UNKNOWN";
  if (debit > 0) [amount, type] = [-debit, "PURCHASE"];
  else if (credit > 0) [amount, type] = [credit, "PAYMENT"];
  return {
    canonical_id: txn.transactionId,
    date: String(txn.postedDt || txn.transactionDt || "").slice(0, 10),
    account_id: account.account_id,
    activity_type: type,
    amount: amount.toFixed(2),
    currency: account.currency,
    status: pending ? "pending" : "posted",
    description: (txn.merchant && txn.merchant.name) || txn.transactionDesc || "",
    institution_name: BANK,
    source: account.source,
  };
}

/** TD's kind of a bank row, as the content script names it. */
function bankingType(type, deposit) {
  if (!type) return deposit ? "DEPOSIT" : "WITHDRAWAL";
  const named = { INCOME: "INTEREST", TRF: "TRANSFER", PPYMT: "PAYMENT", IEMT: "E_TRANSFER", FEES: "FEE" };
  return named[type] || type;
}

/**
 * The day in `text`, an `eventDttm` (a date with a time), as a Toronto
 * account holder's day: written in local time or with an offset, the date
 * as written; in UTC, Toronto's day of that instant. Null when it isn't one.
 */
function movedOn(text) {
  const s = String(text || "");
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  if (!/(Z|[+-]00:?00)$/.test(s)) return s.slice(0, 10);
  const at = new Date(s);
  if (Number.isNaN(at.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/**
 * A bank row, dated the day the money moved (`eventDttm`), else its `date`,
 * and `today` at the latest. TD gives a transfer its effective date (`date`,
 * `postedOnDate`), the next business day: a transfer to a card on Boxing Day
 * was dated three days on, its `eventDttm` that day (2026-12-26), while
 * today's balance was already without it.
 */
function bankRecord(txn, account, today) {
  const deposit = txn.depositAmt || 0;
  const withdrawal = txn.withdrawalAmt || 0;
  let amount = 0;
  let type = "UNKNOWN";
  if (deposit > 0) [amount, type] = [deposit, bankingType(txn.transactionType, true)];
  else if (withdrawal > 0) [amount, type] = [-withdrawal, bankingType(txn.transactionType, false)];
  return {
    canonical_id: txn.transactionId,
    date: [movedOn(txn.eventDttm) ?? String(txn.date || "").slice(0, 10), today].sort()[0],
    account_id: account.account_id,
    activity_type: type,
    sub_type: txn.transactionSubType || null,
    amount: amount.toFixed(2),
    currency: account.currency,
    status: "posted",
    description: txn.description || "",
    institution_name: BANK,
    source: account.source,
  };
}

/** Whether the run's runner opens pages in its tab: the extension's (ADR-1002 decision 43), which adds `ctx.extension`. */
const opens = (ctx) => ctx.extension !== undefined;

/**
 * Whether the run's tab is on EasyWeb's older pages or their WAW app
 * (`/waw/`), where a `/waw/api/` call may be asked first: the page the run
 * started on (`ctx.extension.startedOn`), then where each page it opened
 * landed. Not on NorthStar, nor on a page the runner doesn't name.
 */
const startedInWaw = (ctx) => {
  const at = ctx.extension && ctx.extension.startedOn;
  return at !== undefined && at.host === new URL(ORIGIN).host && at.path.startsWith(WAW);
};

/**
 * Opens EasyWeb's page at `route` (with a card's `identifier`) in the run's
 * tab, as a click on Accounts Overview does, and says so in the log with
 * `said`; EasyWeb takes it on to the WAW app by itself. A page that didn't
 * get there gets LANDING_MS more. `tab.waw` says where it landed. Throws
 * SignedOut when EasyWeb sent the tab to sign in.
 */
async function open(ctx, tab, route, identifier, said) {
  const which = identifier === undefined ? "" : `&accountIdentifier=${encodeURIComponent(identifier)}`;
  const page = await ctx.page.navigate(`${ENTRY}?ezwTargetRoute=${route}${which}`);
  ctx.log(said);
  const at = new URL(page.url);
  if (at.origin !== ORIGIN || page.status === 401 || page.status === 403) throw new SignedOut("EasyWeb wants you to sign in");
  tab.waw = at.pathname.startsWith(WAW);
  if (!at.pathname.startsWith(LANDED)) {
    ctx.log(`EasyWeb's page stopped at ${at.pathname}, before its accounts`);
    await ctx.extension.wait(LANDING_MS);
  }
}

/**
 * `ask()`'s answer once it isn't refused (`refused(answer)`), asked again
 * while EasyWeb's app starts (pauses of START_MS at most), said once in the
 * log; the last answer when it never was.
 */
async function started(ctx, ask, refused) {
  let answer = await ask();
  for (let waited = 0, pause = START_FIRST_MS; refused(answer) && waited + pause <= START_MS; pause = Math.min(2 * pause, START_MOST_MS)) {
    if (waited === 0) ctx.log(STARTING);
    await ctx.extension.wait(pause);
    waited += pause;
    answer = await ask();
  }
  return answer;
}

/**
 * The cards' `accountIdentifier`s by `accountKey`, from the accounts'
 * summary (`financialSummaries.personalSummary.profileGroups[].productGroups[].accounts[]`):
 * those that name both. Empty when it doesn't answer.
 */
async function summaryIdentifiers(ctx) {
  const found = new Map();
  const response = await ctx.fetch(SUMMARY, { headers: bankingHeaders() });
  if (response.status === 401 || response.status === 403) throw new SignedOut("EasyWeb wants you to sign in");
  if (!response.ok) return found;
  let groups;
  try {
    groups = response.json().financialSummaries.personalSummary.profileGroups;
  } catch {
    return found;
  }
  for (const group of Array.isArray(groups) ? groups : []) {
    for (const product of group.productGroups || []) {
      for (const a of product.accounts || []) {
        if (a.accountKey !== undefined && typeof a.accountIdentifier === "string" && a.accountIdentifier !== "") found.set(String(a.accountKey), a.accountIdentifier);
      }
    }
  }
  return found;
}

/**
 * A card's transactions back to `since` (all cycles without one), or why
 * not. When its first cycle is refused, or before it is asked when the tab
 * isn't in the WAW app (`first`), `reopen(again)` opens the card's page
 * (answering null) or says why it didn't (a reason), and after OPENED_MS
 * the cycle is asked (again) while the app there starts. Still refused,
 * the page is opened again (`again` true), CARD_PAGES times in all.
 */
async function card(ctx, account, since, first, reopen) {
  const authorized = [];
  const posted = [];
  const cycleOf = (cycle) =>
    ctx.fetch(`${ORIGIN}/waw/api/account/creditcard/transactions?accountKey=${encodeURIComponent(account.account_id)}&cycleId=${cycle}`, {
      headers: { accept: "application/json, text/plain, */*" },
    });
  for (let cycle = 0; cycle < MAX_CYCLES; cycle += 1) {
    let response = cycle === 0 && first ? null : await cycleOf(cycle);
    if (cycle === 0 && (response === null || !response.ok)) {
      for (let page = 0; page === 0 || (page < CARD_PAGES && REFUSED.includes(response.status)); page += 1) {
        const why = await reopen(page > 0);
        if (why !== null) return { problem: why };
        await ctx.extension.wait(OPENED_MS);
        response = await started(ctx, () => cycleOf(cycle), (r) => REFUSED.includes(r.status));
      }
      if (!response.ok) return { problem: NO_CARD_PAGE };
    }
    if (!response.ok) break;
    const text = response.text();
    const txns = text && text !== "null" ? JSON.parse(text).transactions : undefined;
    if (!txns) break;
    const found = [txns.authorized || [], txns.posted || []];
    if (found[0].length === 0 && found[1].length === 0 && cycle > 0) break;
    authorized.push(...found[0]);
    posted.push(...found[1]);
    const oldest = found[1].map((t) => String(t.postedDt || t.transactionDt || "").slice(0, 10)).filter(Boolean).sort()[0];
    if (since !== undefined && oldest !== undefined && oldest < since) break;
  }
  // The same transaction can come in two cycles, or pending then posted.
  const seen = new Set();
  const once = (t) => t.transactionId && !seen.has(t.transactionId) && seen.add(t.transactionId);
  const records = [
    ...authorized.filter(once).map((t) => cardRecord(t, account, true)),
    ...posted.filter(once).map((t) => cardRecord(t, account, false)),
  ];
  return { records: records.filter((r) => since === undefined || r.date >= since) };
}

/**
 * A bank account's history, in the app's windows from `today` back to
 * `since` (every window TD still serves without one): `{records, reached}`
 * (`reached`: the windows got back to `since`), or why not. TD refuses (400)
 * a window starting before its online horizon, about 18 months back: the
 * window the horizon falls in is read from the earliest day TD still accepts
 * (found by halving), as the content script read it.
 */
async function bank(ctx, account, since, today) {
  const url = `${ORIGIN}/ms/uainq/v1/accounts/${encodeURIComponent(account.account_id)}/transactions`;
  const ask = async (startDt, endDt) => {
    const response = await ctx.fetch(url, {
      method: "POST",
      headers: { ...bankingHeaders(), "content-type": "application/json" },
      body: { startDt, endDt, description: "" },
    });
    if (response.status === 401 || response.status === 403) throw new SignedOut("EasyWeb wants you to sign in");
    if (!response.ok) return { status: response.status };
    const list = response.json().transactionList;
    return { txns: (list && list.transactions) || [] };
  };
  const txns = [];
  let end = today;
  let reached = false;
  for (let window = 0; window < MAX_WINDOWS; window += 1) {
    const start = addDays(end, -WINDOW_DAYS);
    const answer = await ask(start, end);
    if (answer.txns === undefined) {
      if (window === 0) return { problem: `its history answered ${answer.status}` };
      const part = await horizon(ask, start, end);
      if (part === null) ctx.log(`account history: TD's online history ends before ${end}`);
      else {
        ctx.log(`account history: TD's online history starts ${part.start}`);
        txns.push(...part.txns);
        if (since !== undefined && part.start <= since) reached = true;
      }
      break;
    }
    // No early stop on an empty window: quiet months are common.
    txns.push(...answer.txns);
    if (since !== undefined && start <= since) {
      reached = true;
      break;
    }
    end = addDays(start, -1);
  }
  const seen = new Set();
  const once = (t) => t.transactionId && !seen.has(t.transactionId) && seen.add(t.transactionId);
  const records = txns.filter(once).map((t) => bankRecord(t, account, today));
  return { records: records.filter((r) => since === undefined || r.date >= since), reached };
}

/**
 * The part of a refused window (`from` to `end`) TD still serves: `{start,
 * txns}` from the earliest start it accepts, or null when it accepts none.
 * About six asks for a 60-day window.
 */
async function horizon(ask, from, end) {
  let [lo, hi] = [addDays(from, 1), end];
  let best = null;
  while (lo <= hi) {
    const span = Math.round((Date.parse(`${hi}T00:00:00Z`) - Date.parse(`${lo}T00:00:00Z`)) / 864e5);
    const mid = addDays(lo, Math.floor(span / 2));
    const answer = await ask(mid, end);
    if (answer.txns === undefined) lo = addDays(mid, 1);
    else {
      best = { start: mid, txns: answer.txns };
      hi = addDays(mid, -1);
    }
  }
  return best;
}

/**
 * A statement's period from its document's name, or null (such a statement
 * is always saved): a bank's `..._Nov_29-Dec_31_2024`, a card's
 * `..._Dec_08-2025` (its end only: the 40 days before it).
 */
function period(name) {
  let m = /_([A-Z][a-z]{2})_(\d{1,2})-([A-Z][a-z]{2})_(\d{1,2})_(\d{4})$/.exec(String(name));
  if (m && MONTHS[m[1]] !== undefined && MONTHS[m[3]] !== undefined) {
    const year = Number(m[5]);
    const [from, to] = [MONTHS[m[1]], MONTHS[m[3]]];
    return { start: ymd(from > to ? year - 1 : year, from, Number(m[2])), end: ymd(year, to, Number(m[4])) };
  }
  m = /_([A-Z][a-z]{2})_(\d{1,2})-(\d{4})$/.exec(String(name));
  if (m && MONTHS[m[1]] !== undefined) {
    const end = ymd(Number(m[3]), MONTHS[m[1]], Number(m[2]));
    return { start: addDays(end, -40), end };
  }
  return null;
}

// -- The eStatements' rows --
// Ported from content/td.js's eStatement parsers. Pure: each takes what
// `ctx.pdf.read` answers and the period the statement's name gives (or
// null), and answers {covers, opening, closing, rows} (amounts in cents, as
// the account holder sees them: what they spend or owe negative; rows
// {date, description, cents}), or {problem}.

/** `$1,234.56`, `-$2,428.00` or `1,234.56`, in cents. */
const cents = (text) => Math.round(Number(text.replace(/[$,\s]/g, "")) * 100);
const money = (c) => (c / 100).toFixed(2);

/**
 * The date of `month` `dayOfMonth` (a statement prints neither year) in the
 * year that puts it within five days of the period `covers`, or null.
 */
function dated(month, dayOfMonth, covers) {
  for (const year of [Number(covers.end.slice(0, 4)), Number(covers.start.slice(0, 4))]) {
    const date = ymd(year, month, dayOfMonth);
    if (day(new Date(Date.UTC(year, month, dayOfMonth))) !== date) continue; // FEB30
    if (date >= addDays(covers.start, -5) && date <= addDays(covers.end, 5)) return date;
  }
  return null;
}

/**
 * The checked statement: its balances dated. The closing is the balance at
 * the end of its period's last day, or of its last row's day when its rows
 * run past that (`dated` takes them up to five days out). TD's periods share
 * their boundary day: the previous statement holds that day's rows, so a
 * starting balance is the balance at the end of its period's first day, when
 * none of its rows is on that day or before; else the end of the day before
 * its first row.
 */
function checked(covers, opening, closing, rows) {
  const dates = rows.map((r) => r.date).sort();
  const early = dates.length > 0 && dates[0] <= covers.start;
  const end = dates.length > 0 && dates[dates.length - 1] > covers.end ? dates[dates.length - 1] : covers.end;
  return { covers, opening: { date: early ? addDays(dates[0], -1) : covers.start, cents: opening }, closing: { date: end, cents: closing }, rows };
}

// A card statement's lines: "STATEMENT PERIOD: September 09, 2026 to October
// 08, 2026"; rows of a transaction date and a posting date, then either the
// amount and the payee ("SEP 12 SEP 14 $61.45 LUMEN PHARMACY", the layout
// content/td.js read) or the payee and the amount ("SEP 12 SEP 14 LUMEN
// PHARMACY $61.45", an Aeroplan Visa Infinite's, 2026-12-26), the latter at
// times with more after it (a foreign amount and its rate, a second figure);
// a payment or credit `-$`; a long payee going on in the lines after;
// "PREVIOUS STATEMENT BALANCE $17.30" and "NEW BALANCE $90.75" in its summary.
// The dates may be printed unspaced ("APR 12APR 14").
const CARD_DATES = /^([A-Z]{3})\s*(\d{1,2})\s*([A-Z]{3})\s*(\d{1,2})\s+(.+)$/;
/** TD's page code (`TDSTM12345_1234567_123`), which a reader can glue to the front of the row printed at its height. */
const CARD_CODE = /^TDSTM\d+(?:_\d+)*/;
const CARD_AMOUNT = /^-?\$[\d,]+\.\d{2}$/;
/** What ends a payee's lines: a section's end, a page's header or footer. */
const CARD_STOP =
  /^TOTAL|^NEW\s*BALANCE|^SUB-?TOTAL|^TD\s+MESSAGE|^SPECIAL\s*OFFERS|^PAYMENT\s+INFORMATION|^CALCULATING|^Continued|^\d+\s+OF\s+\d+|^TRANSACTION\s+POSTING|^DATE\s+DATE|^PREVIOUS\s+STATEMENT|^TDSTM|^ESTIMATED\s+TIME|^THE\s+ESTIMATED\s+TIME/i;
const CARD_FIGURE = /\$[\d,]+\.\d{2}/;
const CARD_PERIOD = /STATEMENT\s+PERIOD:\s*([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})\s+to\s+([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/i;
// A credit prints "- $12.34" (a space after the minus) as well as "-$12.34".
const CARD_OPENING = /PREVIOUS\s+STATEMENT\s+BALANCE:?\s*(-?\s*\$[\d,]+\.\d{2})/i;
// One word may stand between the label and its figure ("NEW BALANCE <word> $90.75").
const CARD_CLOSING = /NEW\s+BALANCE:?\s*(?:[A-Za-z]+\s+)?(-?\s*\$[\d,]+\.\d{2})/i;
/**
 * The words that start the summary box beside the rows, which a reader
 * sorting the page's lines by height can join to a row's line after its
 * figure ("... PHARMACY $61.45 PREVIOUS BALANCE $17.30").
 */
const CARD_SUMMARY = new Set(["PREVIOUS", "NEW", "CASH", "FEES", "PAYMENTS", "PURCHASES", "INTEREST", "MINIMUM", "TOTAL"]);
/** The most rows with two figures or more a statement is worked out for. */
const MAX_AMBIGUOUS = 10;

/**
 * A card row's posting date and the amounts it may have, each with its
 * payee (`{month, day, text, options: [{cents, description}]}`), or null.
 * The amount first: that one. Else each figure after some payee words, the
 * first one first; the statement's balances decide among them.
 */
function cardRow(line) {
  const m = CARD_DATES.exec(line);
  if (m === null || UPPER[m[1]] === undefined || UPPER[m[3]] === undefined) return null;
  // A credit's "- $12.34" is one figure.
  const words = m[5].trim().replace(/(^|\s)-\s+(?=\$[\d,]+\.\d{2}(\s|$))/g, "$1-").split(/\s+/);
  const signed = (text) => -cents(text); // The statement prints charges positive, payments and credits negative.
  let options;
  if (CARD_AMOUNT.test(words[0])) options = words.length > 1 ? [{ cents: signed(words[0]), description: words.slice(1).join(" ") }] : [];
  else {
    // A row's line ends where a summary box joined to it starts, after its figure.
    const figure = words.findIndex((w, at) => at > 0 && CARD_AMOUNT.test(w));
    const box = words.findIndex((w, at) => figure > 0 && at > figure && CARD_SUMMARY.has(w.toUpperCase()));
    if (box > 0) words.length = box;
    options = words
      .map((word, at) => ({ word, at }))
      .filter(({ word, at }) => at > 0 && CARD_AMOUNT.test(word))
      .map(({ word, at }) => ({ cents: signed(word), description: words.slice(0, at).filter((w) => !CARD_AMOUNT.test(w)).join(" ") }));
  }
  return options.length === 0 ? null : { month: UPPER[m[3]], day: Number(m[4]), text: `${m[3]} ${m[4]}`, options };
}

/**
 * The amounts of `rows` that make `total` (the statement's own change),
 * as each row's option index: the first options when they do, else the one
 * other choice that does; null when none or several do, or too many rows
 * have a choice.
 */
function chosen(rows, total) {
  const sum = (picks) => rows.reduce((t, r, i) => t + r.options[picks[i]].cents, 0);
  const first = rows.map(() => 0);
  if (sum(first) === total) return first;
  const open = rows.map((r, i) => i).filter((i) => rows[i].options.length > 1);
  if (open.length === 0 || open.length > MAX_AMBIGUOUS) return null;
  const found = [];
  const walk = (k, picks) => {
    if (found.length > 1) return;
    if (k === open.length) {
      if (sum(picks) === total) found.push([...picks]);
      return;
    }
    for (let o = 0; o < rows[open[k]].options.length; o += 1) {
      picks[open[k]] = o;
      walk(k + 1, picks);
    }
    picks[open[k]] = 0;
  };
  walk(0, [...first]);
  return found.length === 1 ? found[0] : null;
}

function cardStatement(pages, named) {
  const lines = pages.map((p) => (p.lines || []).map((l) => String(l).trim().replace(CARD_CODE, "").trim()));
  const find = (re) => lines.flat().map((l) => re.exec(l)).find((m) => m !== null) || null;
  const printed = find(CARD_PERIOD);
  const month = (name) => UPPER[name.slice(0, 3).toUpperCase()];
  let covers = named;
  if (printed !== null && month(printed[1]) !== undefined && month(printed[4]) !== undefined) {
    covers = { start: ymd(Number(printed[3]), month(printed[1]), Number(printed[2])), end: ymd(Number(printed[6]), month(printed[4]), Number(printed[5])) };
  }
  if (covers === null) return { problem: "shows no period" };
  const [opening, closing] = [find(CARD_OPENING), find(CARD_CLOSING)];
  if (opening === null || closing === null) return { problem: "shows no previous or new balance" };
  const found = [];
  for (const page of lines) {
    for (let i = 0; i < page.length; i += 1) {
      const row = cardRow(page[i]);
      if (row === null) continue;
      const more = [];
      // A long payee goes on in the next lines (never past the page). A line
      // with a figure is no payee's: the summary beside the rows, which a
      // reader sorting the page's lines by height puts among them.
      while (i + 1 < page.length && page[i + 1] !== "" && cardRow(page[i + 1]) === null && !CARD_STOP.test(page[i + 1])) {
        if (!CARD_FIGURE.test(page[i + 1])) more.push(page[i + 1]);
        i += 1;
      }
      const date = dated(row.month, row.day, covers);
      if (date === null) return { problem: `has a row of ${row.text}, outside its period` };
      found.push({ date, more, options: row.options });
    }
  }
  // Owed is negative to the holder: previous + rows = new.
  const [open, close] = [-cents(opening[1]), -cents(closing[1])];
  const picks = chosen(found, close - open);
  if (picks === null) {
    const off = close - open - found.reduce((t, r) => t + r.options[0].cents, 0);
    return { problem: `doesn't add up: its rows and its balances differ by ${money(Math.abs(off))}` };
  }
  const rows = found.map((r, i) => {
    const { cents: amount, description } = r.options[picks[i]];
    // A column of dashes and day numbers from the page's margin, read into the row: left out.
    const text = [description, ...r.more].join(" ").replace(/(?:\s+-+(?:\s+\d{1,2})?){2,}(?=\s|$)/g, "");
    return { date: r.date, description: text, cents: amount };
  });
  return checked(covers, open, close, rows);
}

// A bank statement's cells (chequing and savings): a header "Description |
// Withdrawals | Deposits | Date | Balance", amounts right-aligned under
// theirs (a cell is in the column its right edge falls under), dates `SEP14`,
// a "STARTING BALANCE" row, the balance printed on each day's last row,
// then rows without a date (totals, the fee table) the parser leaves out;
// the period "AUG 29/26 - SEP 30/26" in its heading.
const BANK_MONEY = /^-?[\d,]*\d\.\d{2}$/;
const BANK_DATE = /^([A-Z]{3})(\d{1,2})$/;
const BANK_PERIOD = /([A-Z]{3})\s*(\d{1,2})\/(\d{2})\s*-\s*([A-Z]{3})\s*(\d{1,2})\/(\d{2})/;

function bankStatement(pages, named) {
  const lines = pages.flatMap((p) => (p.rows || []).map((r) => r.cells || []));
  let covers = named;
  for (const cells of lines) {
    const m = BANK_PERIOD.exec(cells.map((c) => c.text).join(" "));
    if (m !== null && UPPER[m[1]] !== undefined && UPPER[m[4]] !== undefined) {
      covers = { start: ymd(2000 + Number(m[3]), UPPER[m[1]], Number(m[2])), end: ymd(2000 + Number(m[6]), UPPER[m[4]], Number(m[5])) };
      break;
    }
  }
  if (covers === null) return { problem: "shows no period" };
  const rows = [];
  let cols = null;
  let opening = null;
  let balance = null;
  let unbalanced = 0;
  for (const cells of lines) {
    const joined = cells.map((c) => c.text).join(" ");
    if (/^Description\b/i.test(joined) && /Withdrawals/i.test(joined) && /Balance/i.test(joined)) {
      const at = (re) => (cells.find((c) => re.test(c.text)) || { x: null }).x;
      cols = { wd: at(/^Withdrawals/i), dep: at(/^Deposits/i), date: at(/^Date/i), bal: at(/^Balance/i) };
      if (Object.values(cols).includes(null)) cols = null;
      else {
        // Past the balances: a cell starting further right of "Balance" than
        // the heading is wide is beside the table (a box in the margin).
        const heading = cells.find((c) => /^Balance/i.test(c.text));
        cols.beside = heading.end + (heading.end - heading.x);
      }
      continue;
    }
    if (cols === null) continue;
    const description = [];
    const amounts = { wd: null, dep: null, bal: null };
    let date = null;
    for (const c of cells) {
      if (c.x > cols.beside) continue;
      const t = c.text.replace(/\s+/g, "");
      const d = BANK_DATE.exec(t);
      if (d !== null && UPPER[d[1]] !== undefined && c.end > cols.date - 5 && c.x < cols.bal) date = { month: UPPER[d[1]], day: Number(d[2]), text: t };
      else if (BANK_MONEY.test(t) && c.end > cols.wd) {
        if (c.end >= cols.bal) amounts.bal = cents(t);
        else if (c.end >= cols.dep) amounts.dep = cents(t);
        else amounts.wd = cents(t);
      } else if (c.x < cols.wd) description.push(c.text);
    }
    const text = description.join(" ").replace(/\s+/g, " ").trim();
    if (/^STARTING BALANCE/i.test(text)) {
      if (amounts.bal !== null) [opening, balance, unbalanced] = [amounts.bal, amounts.bal, 0];
      continue;
    }
    // Every row of the account's activity has a date and an amount.
    if (date === null || text === "" || (amounts.wd === null && amounts.dep === null)) continue;
    if (opening === null) return { problem: "shows no starting balance" };
    const at = dated(date.month, date.day, covers);
    if (at === null) return { problem: `has a row of ${date.text}, outside its period` };
    const amount = (amounts.dep || 0) - (amounts.wd || 0);
    unbalanced += amount;
    if (amounts.bal !== null) {
      // The balance printed on a day's last row: the rows since the one before.
      if (amounts.bal - balance !== unbalanced) return { problem: `doesn't add up: its balance of ${at} differs from its rows by ${money(Math.abs(amounts.bal - balance - unbalanced))}` };
      [balance, unbalanced] = [amounts.bal, 0];
    }
    if (amount !== 0) rows.push({ date: at, description: text, cents: amount }); // not "OPEN ACCOUNT 0.00"
  }
  if (cols === null) return { problem: "has no column header" };
  if (opening === null) return { problem: "shows no starting balance" };
  if (unbalanced !== 0) return { problem: `doesn't add up: its last rows, ${money(Math.abs(unbalanced))}, come after its last balance` };
  return checked(covers, opening, balance, rows);
}

async function edelivery(ctx, path) {
  const response = await ctx.fetch(`${ORIGIN}/waw/api/edelivery/estmt/${path}`, { headers: EDELIVERY });
  if (!response.ok) throw Object.assign(new Error(`answered ${response.status}`), { status: response.status });
  return response.json();
}

/**
 * The accounts EasyWeb has eStatements of. Refused (EasyWeb's older pages
 * not open), or before they are asked when the tab isn't in the WAW app
 * (`tab.waw`), Statements & Documents is opened in the run's tab, as a click
 * opens it, and they are asked (again) while its app starts.
 */
async function offeredStatements(ctx, tab) {
  const ask = async () => {
    try {
      return { list: (await edelivery(ctx, "accountlist")).estatementAccounts || [] };
    } catch (error) {
      return { error };
    }
  };
  const refused = (asked) => asked.error !== undefined && REFUSED.includes(asked.error.status);
  const first = opens(ctx) && !tab.waw;
  let asked = first ? null : await ask();
  if (first || (refused(asked) && opens(ctx))) {
    await open(ctx, tab, STATEMENTS_ROUTE, undefined, "opened Statements & Documents in EasyWeb to read the eStatements");
    asked = await started(ctx, ask, refused);
  }
  if (asked.error !== undefined) throw asked.error;
  return asked.list;
}

/**
 * The statements of `account` (an eStatement account of `key`) since
 * `since`, saved as files: their outputs (`saved`), the files with their
 * periods (`files`, for the PDF reader), and the first failure, if any.
 * TD's eDelivery API is stateful: a document's detail answers only for the
 * last document list asked for, so each year's are saved before the next
 * year's list.
 */
async function statements(ctx, account, since, kept) {
  const saved = [];
  const files = [];
  const key = encodeURIComponent(account.account_id);
  const filters = (await edelivery(ctx, `documentfilter?accountKey=${key}`)).estatementFilters || {};
  const types = filters.documentType || [];
  const type = types.includes("ESTMT") ? "ESTMT" : types[0];
  if (type === undefined) return { saved, files };
  // Filed by the year they were issued: one issued in January can cover December.
  const years = (filters.period || []).filter((p) => /^\d{4}$/.test(p) && (since === undefined || p >= since.slice(0, 4))).sort();
  for (const year of years) {
    const list = await edelivery(ctx, `documentlist?accountKey=${key}&period=${year}&documentType=${encodeURIComponent(type)}`);
    for (const doc of list.documentList || []) {
      const covers = period(doc.name);
      if (since !== undefined && covers !== null && covers.end < since) continue;
      let detail;
      try {
        detail = await edelivery(ctx, `documentdetail?documentKey=${encodeURIComponent(doc.documentId)}`);
      } catch (error) {
        return { saved, files, failed: `a statement of ${year} didn't load (${error.message})` };
      }
      const content = detail.document && detail.document.content;
      if (typeof content !== "string" || content === "") return { saved, files, failed: `a statement of ${year} came empty` };
      kept.count += 1;
      const file = await ctx.saveFile({
        name: `td-statement-${kept.count}${covers === null ? "" : `-${covers.end}`}.pdf`,
        media_type: "application/pdf",
        base64: content,
      });
      saved.push({
        account_id: account.account_id,
        institution_name: BANK,
        source: STATEMENTS,
        file: file.id,
        ...(covers === null ? {} : { period_start: covers.start, period_end: covers.end }),
      });
      files.push({ file, covers });
    }
  }
  return { saved, files };
}

/**
 * The run's PDF reader, `read(file, layout)`: `ctx.pdf.read`'s answer, or
 * null when the run has none (a runtime without `ctx.pdf`, or a runner
 * answering `pdf_unavailable`, as Il Conto's apps and harness do), the
 * statements then saved as files only; `note` (if any) is logged once then.
 */
function pdfReader(ctx, note) {
  const tell = () => {
    if (note !== null) ctx.log(note);
  };
  const reader = {
    on: ctx.pdf !== undefined,
    async read(file, layout) {
      if (!reader.on) return null;
      try {
        return await ctx.pdf.read(file, { layout });
      } catch (error) {
        if (error?.code !== "pdf_unavailable") throw error;
        reader.on = false;
        tell();
        return null;
      }
    },
  };
  if (!reader.on) tell();
  return reader;
}

/**
 * The rows and balances of `account`'s saved statements (`files`), read
 * with `ctx.pdf` and checked: those since `since`, a statement's rows only
 * before `before` (the first day the API gave a row for, the API's rows
 * winning), its balances once a day; and why a statement gave nothing.
 * `used` holds the run's statement ids, for repeats.
 */
async function statementRows(ctx, reader, account, card, files, before, used) {
  const records = [];
  const balances = new Map();
  const problems = [];
  const since = ctx.since;
  // On a full run, the earliest statement starts the account's history when
  // it reaches before the API's first row: its opening balance is marked so
  // (ADR-1052).
  const earliest = since === undefined ? files.filter((f) => f.covers !== null).map((f) => f.covers.end).sort()[0] : undefined;
  for (const { file, covers } of files) {
    const label = covers === null ? file.name : `of ${covers.end}`;
    let answer;
    try {
      answer = await reader.read(file, card ? "lines" : "cells");
    } catch (error) {
      problems.push(`its statement ${label} didn't read (${error.message})`);
      continue;
    }
    if (answer === null) continue;
    const pages = (answer && Array.isArray(answer.pages) && answer.pages) || [];
    const read = card ? cardStatement(pages, covers) : bankStatement(pages, covers);
    if (read.problem !== undefined) {
      problems.push(`its statement ${label} ${read.problem}`);
      continue;
    }
    for (const row of read.rows) {
      if ((before !== undefined && row.date >= before) || (since !== undefined && row.date < since)) continue;
      const payee = row.description.replace(/[^A-Za-z0-9]/g, "").slice(0, 20).toUpperCase();
      const base = `td_estmt_${row.date.replace(/-/g, "")}_${payee}_${Math.abs(row.cents)}`;
      let id = base;
      for (let n = 2; used.has(id); n += 1) id = `${base}_${n}`;
      used.add(id);
      records.push({
        canonical_id: id,
        date: row.date,
        account_id: account.account_id,
        activity_type: card ? (row.cents < 0 ? "PURCHASE" : "PAYMENT") : row.cents < 0 ? "WITHDRAWAL" : "DEPOSIT",
        amount: money(row.cents),
        currency: account.currency,
        status: "posted",
        description: row.description,
        institution_name: BANK,
        source: STATEMENTS,
      });
    }
    const first = covers !== null && covers.end === earliest && (before === undefined || read.opening.date < before);
    for (const balance of [read.opening, read.closing]) {
      const { date, cents: amount } = balance;
      if ((since !== undefined && date < since) || balances.has(date)) continue;
      balances.set(date, { institution_name: BANK, account_id: account.account_id, source: STATEMENTS, date, amount: money(amount), currency: account.currency, ...(first && balance === read.opening ? { opening: true } : {}) });
    }
  }
  return { records, balances: [...balances.values()], problems };
}

defineAdapter(async (ctx) => {
  const response = await ctx.fetch(`${ORIGIN}/ms/uainq/v1/accounts/list`, { headers: bankingHeaders() });
  if (response.status === 401 || response.status === 403) {
    ctx.status("signed_out", { reason: "EasyWeb wants you to sign in" });
    return;
  }
  if (!response.ok) {
    ctx.status("failed", { reason: `EasyWeb's account list answered ${response.status}` });
    return;
  }
  const list = response.json().accountList;
  if (!Array.isArray(list)) {
    ctx.status("site_changed", { reason: "EasyWeb's account list has no accounts" });
    return;
  }
  const listed = list.map((a) => ({
    account: {
      account_id: String(a.accountKey),
      institution_name: BANK,
      source: CARDS.includes(a.accountType) ? "td_creditcard" : "td_banking",
      name: a.accountDisplayName || a.accountNickName || a.accountName || a.accountType || "TD account",
      currency: (a.accountBalance && a.accountBalance.ccy) || "CAD",
      kind: kindOf(a.accountType),
    },
    type: a.accountType,
    balance: a.accountBalance && typeof a.accountBalance.amt === "number" ? a.accountBalance.amt : null,
  }));
  const accounts = listed.map((l) => l.account);
  await ctx.output.accounts(accounts);
  // A bank account's balance as EasyWeb shows it today. A card's leaves out
  // its pending charges, so it isn't sent.
  const today = day(new Date());
  const balances = listed
    .filter((l) => BANKING.includes(l.type) && l.balance !== null)
    .map(({ account, balance }) => ({
      institution_name: BANK,
      account_id: account.account_id,
      source: account.source,
      date: today,
      amount: balance.toFixed(2),
      currency: account.currency,
    }));
  if (balances.length > 0) await ctx.output.balances(balances);

  // The accounts whose online history doesn't reach `since`: their
  // statements are the rest of it.
  const short = new Set();
  // The first day each account's API rows start on: a statement fills only before it.
  const online = new Map();
  // The summary's ids of the cards' pages, read once, when a card first needs its page.
  let summary;
  // Where the run's tab is: in the WAW app (`/waw/`), or not (NorthStar, or not known).
  const tab = { waw: startedInWaw(ctx) };
  /** Opens the page of card `n` of the list (the summary's id for its `key`), `again` after it was refused: null, or why it didn't. */
  const reopen = async (n, key, again) => {
    if (!opens(ctx)) return NO_CARD_SESSION;
    if (summary === undefined) summary = await summaryIdentifiers(ctx);
    const id = summary.get(key);
    if (id === undefined) {
      ctx.log(`account ${n}: EasyWeb's accounts don't say how to open the card's page`);
      return NO_CARD_SESSION;
    }
    const said = again
      ? `EasyWeb still refused the card's history, so the run opened the card's page again (account ${n})`
      : `opened the card's page in EasyWeb to read it (account ${n})`;
    await open(ctx, tab, CARD_ROUTE, id, said);
    return null;
  };
  try {
    for (const [done, { account, type }] of listed.entries()) {
      ctx.progress({ message: `Account ${done + 1} of ${listed.length}`, done, total: listed.length });
      let read;
      if (BANKING.includes(type)) read = await bank(ctx, account, ctx.since, today);
      else if (CARDS.includes(type)) read = await card(ctx, account, ctx.since, opens(ctx) && !tab.waw, (again) => reopen(done + 1, account.account_id, again));
      else {
        ctx.log(`account ${done + 1} is of a type this adapter doesn't read (${type})`);
        continue;
      }
      if (read.records === undefined) ctx.accountFailed(account.account_id, read.problem);
      else {
        if (read.records.length > 0) {
          await ctx.output.transactions(read.records);
          online.set(account.account_id, read.records.map((r) => r.date).sort()[0]);
        }
        if (read.reached === false) short.add(account.account_id);
      }
    }
  } catch (error) {
    if (!(error instanceof SignedOut)) throw error;
    ctx.status("signed_out", { reason: error.message });
    return;
  }

  // The eStatements, as files (the WAW session EasyWeb opens with the
  // Statements & Documents page or a card).
  ctx.progress({ message: "eStatements", done: listed.length, total: listed.length });
  let offered;
  try {
    offered = await offeredStatements(ctx, tab);
  } catch (error) {
    if (error instanceof SignedOut) {
      ctx.status("signed_out", { reason: error.message });
      return;
    }
    ctx.log(`eStatements: not open (${error.message}); open Statements & Documents in EasyWeb once to include them`);
    for (const id of short) ctx.accountFailed(id, NO_STATEMENTS);
    return;
  }
  const reader = pdfReader(ctx, NO_READER);
  const kept = { count: 0 };
  const used = new Set();
  for (const { account, type } of listed) {
    if (!offered.some((o) => String(o.accountKey) === account.account_id)) {
      if (short.has(account.account_id)) ctx.accountFailed(account.account_id, NO_STATEMENTS);
      continue;
    }
    let read;
    try {
      read = await statements(ctx, account, ctx.since, kept);
    } catch (error) {
      read = { saved: [], files: [], failed: `its eStatements didn't load (${error.message})` };
    }
    if (read.saved.length > 0) await ctx.output.statements(read.saved);
    const reasons = [];
    if (read.failed !== undefined) reasons.push(read.saved.length > 0 ? `${read.failed}; statements saved before it: ${read.saved.length}` : read.failed);
    let rows = null;
    if (reader.on && read.files.length > 0) rows = await statementRows(ctx, reader, account, CARDS.includes(type), read.files, online.get(account.account_id), used);
    // A runner that reads no PDFs says so at the first read: those statements stay files.
    if (!reader.on) rows = null;
    if (rows !== null) {
      if (rows.records.length > 0) await ctx.output.transactions(rows.records);
      if (rows.balances.length > 0) await ctx.output.balances(rows.balances);
      reasons.push(...rows.problems);
    }
    if (reasons.length > 0) ctx.accountFailed(account.account_id, reasons.join("; "));
    else if (short.has(account.account_id)) {
      ctx.log(`account history: the rest is in its ${read.saved.length} eStatements, ${rows === null ? "saved as files" : `read: ${rows.records.length} rows`}`);
    }
  }
  ctx.progress({ done: listed.length, total: listed.length });
});
