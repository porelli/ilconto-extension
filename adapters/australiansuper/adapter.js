// SPDX-License-Identifier: AGPL-3.0-or-later
// AustralianSuper (the member portal): the portal reads apis-v5 with a Bearer
// token and an API key that live in the app's memory, so the headers of the
// app's own requests are captured (capture_header) and sent again. A super
// account is a dollar ledger (returns credited as transactions, no units
// per transaction): every transaction is a cash movement, its kind named as
// the extension's investment files named it (cash_contribution and so on,
// which Il Conto counts toward the contribution caps), and its balance the
// ledger's running total. Ported from content/australiansuper.js (ADR-1003).

const SOURCE = "australiansuper";
const FUND = "AustralianSuper";
const API = "https://apis-v5.australiansuper.com";
// The whole ledger every run (one page): its balance is the running total.
const HISTORY_START = "2000-01-01";

class SignedOut extends Error {}

const day = (s) => String(s ?? "").slice(0, 10);
const cents = (n) => Math.round(Number(n) * 100);
const money = (c) => (c / 100).toFixed(2);
const last4 = (n) => String(n ?? "").replace(/\D/g, "").slice(-4);
const slug = (t) => String(t ?? "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A correlation id in the form the app sends (a version 4 UUID). */
function correlationId() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r % 4) + 8).toString(16);
  });
}

/**
 * The account's id in outputs: never the member number (the accounts
 * schema), but its last four digits and a checksum of the rest.
 */
function accountId(number) {
  let hash = 0x811c9dc5;
  for (const ch of String(number)) hash = Math.imul(hash ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return `${last4(number)}-${hash.toString(16).padStart(8, "0")}`;
}

/** A transaction's kind, from its category and title; null when unknown. */
function kindOf(t) {
  const category = String(t.transaction_category ?? "").toUpperCase();
  const title = String(t.transaction_title ?? "");
  switch (category) {
    case "CONTRIBUTIONS":
      // Concessional (employer, salary sacrifice) or after tax.
      if (/employer|salary sacrifice|concessional/i.test(title) && !/non-concessional/i.test(title)) return "cash_contribution";
      if (/personal|after-tax|non-concessional|spouse/i.test(title)) return "cash_contribution_personal";
      return null;
    case "GOVERNMENT_TAXES":
      return "cash_tax";
    case "FEES":
      return /^tax benefit/i.test(title) ? "cash_fee_rebate" : "cash_fee";
    case "INSURANCE":
      return "cash_insurance";
    case "INVESTMENTS":
      return /return/i.test(title) ? "cash_return" : /switch/i.test(title) ? "cash_switch" : null;
    case "TRANSFERS":
      return /\bin\b/i.test(title) ? "cash_rollover_in" : /\bout\b/i.test(title) ? "cash_rollover_out" : null;
    case "ADJUSTMENTS":
      return "cash_adjustment";
    default:
      return null;
  }
}

/** How a transaction split over the investment options: "Balanced 800.00; Indexed 200.00". */
function split(t) {
  const parts = [];
  for (const group of t.investments_additional ?? []) {
    const leaves = group.investments?.length ? group.investments : [group];
    for (const x of leaves) {
      if (x.investment_description && cents(x.investment_amount)) parts.push(`${x.investment_description} ${money(cents(x.investment_amount))}`);
    }
  }
  return parts.join("; ");
}

/** GET `path` of apis-v5 with the app's headers: answers its JSON. */
async function api(ctx, auth, path) {
  const response = await ctx.fetch(API + path, {
    headers: { ...auth, accept: "application/json", "x-correlation-id": correlationId() },
  });
  if (response.status === 401 || response.status === 403) throw new SignedOut("AustralianSuper refused the session");
  if (!response.ok) throw new Error(`${path.split("?")[0]} answered ${response.status}`);
  try {
    return response.json();
  } catch {
    throw new SignedOut("AustralianSuper answered with a page, not its data");
  }
}

async function readAccount(ctx, auth, account, number, product, today) {
  ctx.progress({ message: account.name, account_id: account.account_id });
  const data = await api(ctx, auth, `/exp-transaction/v1/view-transactions/${encodeURIComponent(product)}/${encodeURIComponent(number)}?from_date=${HISTORY_START}&to_date=${today}`);
  if (data?.meta?.total_pages > 1) throw new Error("its transactions come in more than one page, which this adapter doesn't read yet");
  // Oldest first; the API lists newest first, so its order is reversed within a day.
  const listed = (data?.data?.transactions ?? []).map((t, i) => ({ t, i }))
    .sort((a, b) => day(a.t.transaction_date).localeCompare(day(b.t.transaction_date)) || b.i - a.i)
    .map(({ t }) => t);
  // Il Conto refuses amounts of zero.
  const rows = listed.filter((t) => cents(t.transaction_total_amount) !== 0);
  const unknown = new Set();
  const seen = {};
  let running = 0;
  const records = rows.map((t) => {
    let kind = kindOf(t);
    if (kind === null) {
      unknown.add(`${t.transaction_category} / ${t.transaction_title}`);
      kind = `cash_${String(t.transaction_category || "other").toLowerCase()}`;
    }
    const amount = cents(t.transaction_total_amount);
    running += amount;
    const date = day(t.transaction_date);
    // The ids content/australiansuper.js gave them.
    let id = `as_${last4(number)}_${date.replaceAll("-", "")}_${slug(t.transaction_title || t.transaction_category)}_${amount}`;
    seen[id] = (seen[id] ?? 0) + 1;
    if (seen[id] > 1) id += `_${seen[id]}`;
    const options = split(t);
    return {
      canonical_id: id,
      date,
      account_id: account.account_id,
      activity_type: kind,
      amount: money(amount),
      currency: "AUD",
      status: "posted",
      description: `${t.transaction_title || t.transaction_category || "Transaction"}${options ? ` (${options})` : ""}`,
      institution_name: FUND,
      source: SOURCE,
      registered_type: "au.super",
    };
  });
  const balance = rows.length === 0 ? null : {
    institution_name: FUND,
    account_id: account.account_id,
    source: SOURCE,
    date: records[records.length - 1].date,
    amount: money(running),
    currency: "AUD",
  };
  return { records, balance, unknown: [...unknown], read: `${records.length} transactions read (${listed.length - rows.length} of zero left out)` };
}

defineAdapter(async (ctx) => {
  const authorization = await ctx.headers.captured("authorization");
  if (authorization === null || !/^Bearer\s/i.test(authorization)) {
    ctx.status("signed_out", { reason: "the member portal sent no sign-in while the run went on: sign in, then run it again" });
    return;
  }
  const auth = { authorization };
  for (const name of ["x-api-key", "x-correlation-app"]) {
    const value = await ctx.headers.captured(name);
    if (value !== null) auth[name] = value;
  }
  const today = new Date().toISOString().slice(0, 10);
  try {
    const data = await api(ctx, auth, "/account/v1/accounts?product_name=Accumulation");
    const listed = data?.data?.accounts ?? [];
    const accounts = listed.map((a) => ({
      account_id: accountId(a.account_number),
      institution_name: FUND,
      source: SOURCE,
      name: `AustralianSuper ${a.product_name || "Account"} ${last4(a.account_number)}`,
      currency: "AUD",
      kind: "other",
    }));
    await ctx.output.accounts(accounts);
    for (const [done, account] of accounts.entries()) {
      ctx.progress({ done, total: accounts.length });
      let read;
      try {
        read = await readAccount(ctx, auth, account, String(listed[done].account_number), listed[done].product_name || "Accumulation", today);
      } catch (error) {
        if (error instanceof SignedOut) throw error;
        ctx.accountFailed(account.account_id, error.message);
        continue;
      }
      const kept = read.records.filter((r) => ctx.since === undefined || r.date >= ctx.since);
      // What it sends, not only what it read: rows before the run's first day are left out.
      ctx.log(`${account.name}: ${read.read}, ${kept.length} sent ${ctx.since === undefined ? "from its first one" : `since ${ctx.since}`}`);
      if (kept.length > 0) await ctx.output.transactions(kept);
      if (read.balance !== null) await ctx.output.balances(read.balance);
      if (read.unknown.length > 0) {
        ctx.accountFailed(account.account_id, `transactions of a kind it doesn't know, kept as cash: ${read.unknown.join(", ")}`);
      }
    }
    ctx.progress({ done: accounts.length, total: accounts.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else throw error;
  }
});
