// SPDX-License-Identifier: AGPL-3.0-or-later
// Tangerine (tangerine.ca): accounts and transactions from the web app's own
// JSON API on secure.tangerine.ca, with the page's session. The web app is
// on www.tangerine.ca. Ported from the extension's content/tangerine.js
// (ADR-1003); the same records, canonical ids and source.

const API = "https://secure.tangerine.ca/web/rest/pfm/v1";
const BANK = "Tangerine";
const SOURCE = "tangerine";
/** Tangerine's history starts here for the web app. */
const FIRST_DAY = "2018-01-01";
const PAGE = 200;
/** The most pages one account is read in (200 rows each). */
const MAX_PAGES = 100;

// The headers the Tangerine web app sends.
const HEADERS = {
  accept: "application/json, text/plain, */*",
  "accept-language": "en_CA",
  "x-web-flavour": "fbe",
  "if-modified-since": "Mon, 26 Jul 1997 05:00:00 GMT",
  "cache-control": "no-cache",
  pragma: "no-cache",
};

/** What kind of account Tangerine's type says it is. */
function kindOf(type) {
  const t = String(type || "").toUpperCase();
  if (t.includes("CREDIT")) return "credit_card";
  if (/RSP|TFSA|RIF|GIC|INVESTMENT|FUND/.test(t)) return "investment";
  if (/LOAN|MORTGAGE|LINE/.test(t)) return "loan";
  if (t.includes("SAVINGS")) return "savings";
  if (t.includes("CHEQUING")) return "chequing";
  return "other";
}

/** Tangerine's own abbreviations, kept in capitals in a type's words. */
const ABBREVIATIONS = new Set(["TFSA", "FHSA", "RSP", "RRSP", "RIF", "RRIF", "LIRA", "GIC", "USD", "CAD"]);

/** Tangerine's type in words: "TFSA_SAVINGS" is "TFSA Savings". */
function typeWords(type) {
  return String(type || "")
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((word) => {
      const w = word.toUpperCase();
      if (ABBREVIATIONS.has(w)) return w;
      if (w === "OF") return "of";
      return w[0] + w.slice(1).toLowerCase();
    })
    .join(" ");
}

/** The tax wrapper Tangerine's type names (ADR-0863's pack types), if any. */
const WRAPPERS = { TFSA: "ca.tfsa", FHSA: "ca.fhsa", RSP: "ca.rrsp", RRSP: "ca.rrsp", RIF: "ca.rrif", RRIF: "ca.rrif", LIRA: "ca.lira" };
function registeredOf(type) {
  const words = String(type || "").toUpperCase().split(/[_\s]+/);
  const found = words.find((w) => WRAPPERS[w] !== undefined);
  return found === undefined ? null : WRAPPERS[found];
}

/**
 * The account's number as the list shows it (`display_name`), cut to its
 * last four digits ("…7104"): never the whole number, whether the site
 * masks it or not. None when it holds no number.
 */
function maskedNumber(shown) {
  const digits = String(shown || "").replace(/\D/g, "");
  return digits.length >= 4 ? `…${digits.slice(-4)}` : "";
}

/**
 * The account's name as the person knows it: their nickname, else the
 * site's description (its product's name), with its type and its masked
 * number after it ("Juniper Chequing (…7104)", "Thistle RSP (RSP Savings
 * …0937)"). A `display_name` holding a number is never part of the name.
 */
function accountName(a) {
  const shown = String(a.display_name || "");
  const masked = maskedNumber(shown);
  const type = typeWords(a.type);
  const base = (a.nickname || a.description || (masked ? "" : shown) || type || "Tangerine account").slice(0, 150);
  const extra = [base.toLowerCase().includes(type.toLowerCase()) ? "" : type, masked].filter(Boolean).join(" ");
  return extra ? `${base} (${extra})` : base;
}

/** The other party of an e-Transfer, from its description. */
function eTransferName(description) {
  if (!description.includes("e-Transfer")) return "";
  const from = description.indexOf("From:");
  if (from !== -1) return description.slice(from + 5).trim();
  const to = description.indexOf("To:");
  if (to !== -1) return description.slice(to + 3).trim();
  return "";
}

function record(txn, account) {
  const description = txn.description || "";
  const out = {
    canonical_id: `tangerine_${txn.id}`,
    // The day as Tangerine prints it, never converted between time zones.
    date: String(txn.posted_date || txn.transaction_date || "").slice(0, 10),
    account_id: account.account_id,
    activity_type: txn.type || "",
    sub_type: txn.type || "",
    amount: Number(txn.amount || 0).toFixed(2),
    currency: account.currency,
    status: String(txn.status || "").toLowerCase() === "pending" ? "pending" : "posted",
    description,
    institution_name: BANK,
    source: SOURCE,
  };
  const name = eTransferName(description);
  if (name) out.e_transfer_name = name;
  if (account.registered) out.registered_type = account.registered;
  return out;
}

async function get(ctx, url) {
  const response = await ctx.fetch(url, { headers: HEADERS });
  if (response.status === 401 || response.status === 403) return { signedOut: true };
  if (!response.ok) return { problem: `Tangerine answered ${response.status}` };
  return { body: response.json() };
}

/** One account's transactions from `from` to `to`, or why not. */
async function transactions(ctx, account, from, to, which) {
  const window = `periodFrom=${from}T00:00:00.000&periodTo=${to}T23:59:59.999`;
  const page = (skip, take) =>
    get(ctx, `${API}/transactions?accountIdentifiers=${account.account_id}&${window}&skip=${skip}&take=${take}`);
  const first = await page(0, 1);
  if (first.body === undefined) return first;
  const total = (first.body.meta && first.body.meta.totalCount) || 0;
  const rows = [];
  for (let n = 0; rows.length < total && n < MAX_PAGES; n += 1) {
    ctx.progress({ message: `${which}: ${rows.length} of ${total} transactions` });
    const next = await page(n * PAGE, PAGE);
    if (next.body === undefined) return next;
    const found = next.body.transactions || [];
    rows.push(...found);
    if (found.length < PAGE) break;
  }
  const records = rows
    .map((txn) => record(txn, account))
    .filter((r) => r.date >= from && r.date <= to);
  return { records };
}

defineAdapter(async (ctx) => {
  const listed = await get(ctx, `${API}/accounts`);
  if (listed.signedOut) {
    ctx.status("signed_out", { reason: "Tangerine wants you to sign in" });
    return;
  }
  if (listed.body === undefined) {
    ctx.status("failed", { reason: listed.problem });
    return;
  }
  const status = listed.body.response_status;
  if (status && status.status_code !== "SUCCESS") {
    ctx.status("failed", { reason: `Tangerine's accounts answered ${status.status_code}` });
    return;
  }
  if (!Array.isArray(listed.body.accounts)) {
    ctx.status("site_changed", { reason: "Tangerine's account list has no accounts" });
    return;
  }
  const accounts = listed.body.accounts.map((a) => ({
    account_id: String(a.number),
    institution_name: BANK,
    source: SOURCE,
    name: accountName(a),
    currency: a.currency_type || "CAD",
    kind: kindOf(a.type),
  }));
  await ctx.output.accounts(accounts);
  // The records of a registered account name its wrapper (TFSA, RSP...).
  const wrappers = listed.body.accounts.map((a) => registeredOf(a.type));

  // Tangerine's end of history is today's date in UTC, as the web app asks.
  const to = new Date().toISOString().slice(0, 10);
  const from = ctx.since === undefined || ctx.since < FIRST_DAY ? FIRST_DAY : ctx.since;
  for (const [done, account] of accounts.entries()) {
    ctx.progress({ done, total: accounts.length });
    const read = await transactions(ctx, { ...account, registered: wrappers[done] }, from, to, `Account ${done + 1} of ${accounts.length}`);
    if (read.signedOut) {
      ctx.status("signed_out", { reason: "Tangerine wants you to sign in" });
      return;
    }
    if (read.records === undefined) ctx.accountFailed(account.account_id, read.problem);
    else if (read.records.length > 0) await ctx.output.transactions(read.records);
  }
  ctx.progress({ done: accounts.length, total: accounts.length });
});
