// SPDX-License-Identifier: AGPL-3.0-or-later
// ING Australia: accounts and balances from ING's signed JSON API, each
// request signed by the RSA key the web app keeps in the page's memory
// (<ing-key-store>), so the signature is made in the page (page_script);
// transactions from the site's own CSV export (a form POST with the session
// token), which serves a rolling seven years. Both POSTs are reads, declared
// as writes. Ported from content/ing.js and content/ing-page.js (ADR-1003).
//
// It runs in the person's own signed-in ING tab (extension.json, ADR-1002
// decisions 32 and 37): the token and the key store live in the page's
// memory only, so a copy of the tab, a new document, starts at ING's sign-in
// (the operator's report of 2026-12-19, 1.0.1: "the ING page holds no
// session" while the person's tab held both). Nothing is loaded again there.

/* global document, setTimeout -- page code only: ingSession runs in the page (ctx.page.run) */

const SOURCE = "ing";
const BANK = "ING";
const DASHBOARD =
  "https://www.ing.com.au/api/Dashboard/Service/DashboardService.svc/json/Dashboard/loaddashboard";
const EXPORT =
  "https://www.ing.com.au/api/ExportTransactions/Service/ExportTransactionsService.svc/json/ExportTransactions/ExportTransactions";
const CSV_HEADER = "Date,Description,Credit,Debit,Balance";

class SignedOut extends Error {}
class SiteChanged extends Error {}

const toCents = (s) => Math.round(parseFloat(String(s).replace(/[,$\s]/g, "")) * 100);
const last4 = (n) => String(n ?? "").replace(/\D/g, "").slice(-4);
const money = (c) => (c / 100).toFixed(2);

/**
 * The account's id in outputs: never its full number (the accounts
 * schema), but its last four digits and a checksum of the rest, the same on
 * every run.
 */
function accountId(number) {
  let hash = 0x811c9dc5;
  for (const ch of String(number)) hash = Math.imul(hash ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return `${last4(number)}-${hash.toString(16).padStart(8, "0")}`;
}

/** How long the page has to hold its session (the app may still be starting). */
const SESSION_WAIT_MS = 15000;

/**
 * In the page: the session token the app keeps (on <ing-globals>, else its
 * form field) and, for `body`, the app's signature of it. It waits up to
 * `waitMs` for the app to hold them (a page still starting); null after that.
 */
function ingSession(body, waitMs) {
  const read = () => {
    const globals = document.querySelector("ing-globals");
    const field = document.querySelector('input[name="X-AuthToken"]');
    const token = globals?.client?.token || field?.value || null;
    if (!token) return null;
    if (body === null) return { token };
    const store = document.querySelector("ing-key-store");
    if (!store || typeof store.signMessage !== "function") return null;
    return { token, signature: store.signMessage(`X-AuthToken:${token}${body}`) };
  };
  const started = Date.now();
  return new Promise((resolve) => {
    const check = () => {
      const session = read();
      if (session !== null) resolve(session);
      else if (Date.now() - started >= waitMs) resolve(null);
      else setTimeout(check, 100);
    };
    check();
  });
}

/** The kind of an ING product. */
function kindOf(product) {
  if (/everyday|orange one/i.test(product)) return "chequing";
  if (/saver|savings|maximiser|term deposit/i.test(product)) return "savings";
  if (/mortgage|loan/i.test(product)) return "loan";
  if (/card/i.test(product)) return "credit_card";
  return "other";
}

/** A quote-aware split of CSV text into records of fields. */
function splitCsv(text) {
  const records = [];
  let rec = [];
  let cur = "";
  let quoted = false;
  const end = () => {
    rec.push(cur);
    cur = "";
    if (rec.some((f) => f !== "")) records.push(rec);
    rec = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      rec.push(cur);
      cur = "";
    } else if (ch === "\n") end();
    else if (ch !== "\r") cur += ch;
  }
  end();
  return records;
}

/** ING's CSV (newest first) as rows, oldest first. */
function parseCsv(text) {
  const records = splitCsv(text);
  if (records.length === 0) return [];
  if (records[0].map((s) => s.trim()).join(",") !== CSV_HEADER) {
    throw new SiteChanged("the transaction export has another header");
  }
  const rows = records.slice(1).map(([date, description, credit, debit, balance]) => {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(date).trim());
    if (!m) throw new SiteChanged("the transaction export has another date format");
    const cr = String(credit ?? "").trim();
    const db = String(debit ?? "").trim();
    const amount = (cr ? Math.abs(toCents(cr)) : 0) - (db ? Math.abs(toCents(db)) : 0);
    const left = String(balance ?? "").trim() === "" ? null : toCents(balance);
    if (Number.isNaN(amount) || Number.isNaN(left) || (!cr && !db)) {
      throw new SiteChanged("the transaction export has another amount format");
    }
    return {
      date: `${m[3]}-${m[2]}-${m[1]}`,
      description: String(description ?? "").replace(/\s+/g, " ").trim(),
      amount,
      balance: left,
    };
  });
  return rows.reverse();
}

/** A signed call to ING's JSON API: answers its JSON. */
async function signed(ctx, url, value) {
  const body = JSON.stringify(value);
  const auth = await ctx.page.run(ingSession, body, SESSION_WAIT_MS);
  if (auth === null) throw new SignedOut("the ING page holds no session");
  const response = await ctx.fetch(url, {
    method: "POST",
    headers: {
      "x-authtoken": auth.token,
      "x-messagesignature": auth.signature,
      "content-type": "application/json",
      accept: "application/json",
    },
    body,
  });
  if (response.status === 401 || response.status === 403) throw new SignedOut("ING refused the session");
  let json = null;
  try {
    json = response.json();
  } catch {
    // an XML or HTML error page
  }
  if (json === null) throw new SignedOut("ING answered with a page, not its data");
  if (json.Result !== true) throw new SiteChanged("ING's dashboard didn't answer");
  return json;
}

/** The account's export, rows oldest first; null for ING's error page. */
async function exported(ctx, account) {
  const auth = await ctx.page.run(ingSession, null, SESSION_WAIT_MS);
  if (auth === null) throw new SignedOut("the ING page holds no session");
  // Always the whole export: ING fails (HTTP 400) on a date filter matching
  // no transaction, so the run's start is applied here.
  const form = new URLSearchParams({
    "X-AuthToken": auth.token,
    AccountNumber: account.number,
    Format: "csv",
    FilterStartDate: "",
    FilterEndDate: "",
    FilterMinValue: "",
    FilterMaxValue: "",
    FilterProductTransactionTypeId: "",
    SearchQuery: "",
    ReturnPersonalTransactions: "true",
    ReturnBusinessTransactions: "true",
    IsSpecific: "false",
  });
  const response = await ctx.fetch(EXPORT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  if (response.status === 401 || response.status === 403) throw new SignedOut("ING refused the session");
  const text = response.text();
  if (/The server encountered an error processing the request/.test(text)) return null;
  if (/^\s*</.test(text)) throw new SignedOut("ING answered with its sign-in page");
  if (!response.ok) throw new Error(`its export answered ${response.status}`);
  return parseCsv(text);
}

/** Import records of `rows`, with the ids content/ing.js gave them. */
function records(account, rows) {
  const seen = {};
  return rows.map((r) => {
    // Frozen: Il Conto finds a row already imported by its id.
    let id = `ing_${account.last4}_${r.date.replaceAll("-", "")}_${r.amount}_${r.balance === null ? "x" : r.balance}`;
    seen[id] = (seen[id] ?? 0) + 1;
    if (seen[id] > 1) id += `_${seen[id]}`;
    return {
      canonical_id: id,
      date: r.date,
      account_id: account.account_id,
      activity_type: r.amount < 0 ? "DEBIT" : "CREDIT",
      amount: money(r.amount),
      currency: account.currency,
      status: "posted",
      description: r.description,
      institution_name: BANK,
      source: SOURCE,
    };
  });
}

defineAdapter(async (ctx) => {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const data = await signed(ctx, DASHBOARD, {});
    const listed = (data.Response?.Categories ?? [])
      .flatMap((c) => c.Accounts ?? [])
      .filter((a) => !/closed/i.test(a.AccountStatus?.Label ?? ""));
    const accounts = listed.map((a) => ({
      account_id: accountId(a.AccountNumber),
      institution_name: BANK,
      source: SOURCE,
      name: `${a.AccountName || a.ProductName || "Account"} ${last4(a.AccountNumber)}`,
      currency: "AUD",
      kind: kindOf(a.ProductName ?? ""),
    }));
    await ctx.output.accounts(accounts);
    const balances = listed.flatMap((a, i) => (typeof a.CurrentBalance === "number"
      ? [{
        institution_name: BANK,
        account_id: accounts[i].account_id,
        source: SOURCE,
        date: today,
        amount: money(Math.round(a.CurrentBalance * 100)),
        currency: "AUD",
      }]
      : []));
    if (balances.length > 0) await ctx.output.balances(balances);

    for (const [done, shown] of accounts.entries()) {
      const account = { ...shown, number: String(listed[done].AccountNumber), last4: last4(listed[done].AccountNumber) };
      ctx.progress({ message: account.name, account_id: account.account_id, done, total: accounts.length });
      let rows;
      try {
        rows = await exported(ctx, account);
      } catch (error) {
        if (error instanceof SignedOut || error instanceof SiteChanged) throw error;
        ctx.accountFailed(account.account_id, error.message);
        continue;
      }
      if (rows === null) {
        // What ING sends for an export without transactions, and for its
        // own faults: never taken as "nothing new".
        ctx.accountFailed(account.account_id, "ING answered with its error page; try again later");
        continue;
      }
      let breaks = 0;
      for (let i = 1; i < rows.length; i += 1) {
        const [before, row] = [rows[i - 1], rows[i]];
        if (before.balance !== null && row.balance !== null && before.balance + row.amount !== row.balance) breaks += 1;
      }
      const kept = records(account, rows).filter((r) => ctx.since === undefined || r.date >= ctx.since);
      if (kept.length > 0) await ctx.output.transactions(kept);
      ctx.log(`${account.name}: ${kept.length} transactions`);
      if (breaks > 0) {
        ctx.accountFailed(account.account_id, `${breaks} rows don't follow the running balance; some history may be missing`);
      }
    }
    ctx.progress({ done: accounts.length, total: accounts.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else if (error instanceof SiteChanged) ctx.status("site_changed", { reason: error.message });
    else throw error;
  }
});
