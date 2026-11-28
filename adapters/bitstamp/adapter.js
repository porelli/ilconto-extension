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
// are read from the web history (api-internal, at most 90 days a request,
// newest first), the fiat they paid in, net of their fee.
//
// One account for the login: its sub-accounts' balances are added
// together, and moves between them ("Sub Account Transfer") are internal,
// so left out. When Bitstamp asks for a security code again before it
// shows the history (it redirects to its security page), or answers with
// a page instead of data, the run keeps what it read and says what to do.
//
// A full run (no `since`) reads the export from Bitstamp's start, so the
// account held nothing before its first row: when it read everything, it
// sends that, a balance of 0 the day before the first row, marked
// `opening` (ADR-1052).

const SOURCE = "bitstamp";
const INSTITUTION = "Bitstamp";
const ACCOUNT = "bitstamp";
const CURRENCY = "EUR";
const FIAT = new Set(["EUR", "USD", "GBP", "CHF", "PLN"]);
const WINDOW_DAYS = 90;
const FIRST_DAY = "2011-08-01";
const DAY_MS = 864e5;

class SignedOut extends Error {}
class Throttled extends Error {}
// Bitstamp asks for a security code again before it shows the history
// (it redirects to /security/request-token/).
class StepUp extends Error {}
const STEP_UP = "Bitstamp asks you to confirm it's you: open your transaction history on bitstamp.net, enter the code it asks for, then run it again";

const day = (date) => date.toISOString().slice(0, 10);

/** "12.34 EUR" as [12.34 as text, "EUR"], or null. */
function amount(text) {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s+([A-Z0-9]{2,10})\s*$/.exec(String(text ?? ""));
  return m ? { value: m[1], code: m[2] } : null;
}

const cents = (text) => Math.round(Number(text) * 100);
const money = (c) => (c / 100).toFixed(2);
const fiat = (code) => FIAT.has(code);

/** GET `path` of Bitstamp's internal API; answers its JSON. */
async function api(ctx, path) {
  const response = await ctx.fetch(`https://www.bitstamp.net/api-internal/${path}`, { headers: { accept: "application/json" } });
  if (response.status === 401 || response.status === 403) throw new SignedOut("Bitstamp refused the session");
  if (/^https:\/\/www\.bitstamp\.net\/security\//.test(String(response.url ?? ""))) throw new StepUp(STEP_UP);
  const text = response.text();
  if (/^\s*</.test(text)) throw new Throttled("Bitstamp answered with a page instead of data");
  if (!response.ok) throw new Error(`${path.split("?")[0]} answered ${response.status}`);
  return JSON.parse(text);
}

/** The history, newest first, window by window, from `from` (inclusive) to `to`. */
async function history(ctx, from, to) {
  const rows = [];
  let end = new Date(`${to}T00:00:00Z`);
  const start = new Date(`${from}T00:00:00Z`);
  while (end >= start) {
    const begin = new Date(Math.max(start.getTime(), end.getTime() - (WINDOW_DAYS - 1) * DAY_MS));
    ctx.progress({ message: `Bitstamp's history to ${day(end)}` });
    let data;
    try {
      data = await api(ctx, `users/me/history-transactions/?limit=1000&type=all&from_date=${day(begin)}&to_date=${day(end)}&currency=all&tradeAccount=all&sort_by=datetime&sort=desc`);
    } catch (error) {
      if (error instanceof Throttled) return { rows, stoppedAt: day(end) };
      if (error instanceof StepUp) return { rows, stoppedAt: day(end), stepUp: true };
      throw error;
    }
    rows.push(...(data.data ?? []));
    end = new Date(begin.getTime() - DAY_MS);
  }
  return { rows, stoppedAt: null };
}

/** Every kind of row the export can hold, as its Transaction History page asks for them. */
const EXPORT_KINDS = ["buy", "sell", "convert", "deposit", "crypto_deposit_revert", "withdrawal", "ach_deposit", "earn", "rewards", "subaccount_transfer", "inter_account_transfer", "transfer", "rdeposit", "rpayment", "xrpsale", "intercash", "gold_withdrawal", "rfq", "conversion", "offexchange_custody", "onexchange_credit", "otc", "settlement", "perp_position_settlement", "collateral_liquidation", "insurance_fund_claim"];

/** The export's rows, from `from` to `to`, as objects by column name. */
async function exported(ctx, from, to) {
  const query = [`fromDate=${from}`, `toDate=${to}`, "useRfc4180=true", ...EXPORT_KINDS.map((k) => `${k}=true`)].join("&");
  const response = await ctx.fetch(`https://www.bitstamp.net/account/transactions/csv/export/?${query}`, { headers: { accept: "text/csv" } });
  if (response.status === 401 || response.status === 403) throw new SignedOut("Bitstamp refused the session");
  if (/^https:\/\/www\.bitstamp\.net\/security\//.test(String(response.url ?? ""))) throw new StepUp(STEP_UP);
  const text = response.text();
  if (!/^ID,/.test(text)) {
    if (/^\s*</.test(text)) throw new Throttled("Bitstamp answered with a page instead of its export");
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

/**
 * The record of one export row, or null for a move between sub-accounts;
 * `unknown` gathers kinds it reads only by their amount.
 */
function exportRecord(row, unknown) {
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
  if (row.Type === "Sub Account Transfer") return null;
  if (row.Type === "Market" && (row.Subtype === "Buy" || row.Subtype === "Sell") && !fiat(row["Value currency"])) {
    // Priced in another crypto asset (XRP/BTC): one asset converted into the other.
    const buy = row.Subtype === "Buy";
    const vcur = row["Value currency"];
    const value = Number(row.Value);
    const quoteFee = feeCur === vcur ? fee : 0;
    const baseFee = feeCur === cur ? fee : 0;
    const given = buy ? { code: vcur, units: units(value + quoteFee) } : { code: cur, units: units(qty + baseFee) };
    const got = buy ? { code: cur, units: units(qty - baseFee) } : { code: vcur, units: units(value - quoteFee) };
    return { investment: { ...common, activity_type: "conversion", amount: "0.00", currency: CURRENCY, description: `${row.Subtype} ${row.Amount} ${cur} for ${row.Value} ${vcur}${fee ? ` (fee ${row.Fee} ${feeCur})` : ""}`, investment: { kind: "conversion", security: crypto(given.code), quantity: given.units, target: crypto(got.code), target_quantity: got.units, price: null } } };
  }
  if (row.Type === "Market" && (row.Subtype === "Buy" || row.Subtype === "Sell")) {
    const buy = row.Subtype === "Buy";
    const value = cents(row.Value);
    const vcur = row["Value currency"];
    const fiatFee = feeCur === vcur ? cents(row.Fee) : 0;
    // A fee in the asset itself comes off what was bought, or out with what was sold.
    const cryptoFee = feeCur === cur ? fee : 0;
    const quantity = units(buy ? qty - cryptoFee : qty + cryptoFee);
    return { investment: { ...common, activity_type: buy ? "buy" : "sell", amount: money(buy ? -(value + fiatFee) : value - fiatFee), currency: vcur, description: `${row.Subtype} ${row.Amount} ${cur}${cryptoFee ? ` (fee ${row.Fee} ${cur})` : ""}`, investment: { kind: buy ? "buy" : "sell", security: crypto(cur), quantity, price: row.Rate || null, fee: money(fiatFee) } } };
  }
  // Money or units moving: in or out by the row's sign, or by its kind.
  if (!["Deposit", "Withdrawal", "Inter Account Transfer"].includes(row.Type)) unknown.add(kind);
  const into = row.Type === "Withdrawal" ? false : !String(row.Amount).trim().startsWith("-");
  const sameFee = feeCur === cur ? fee : 0;
  if (fiat(cur)) {
    const moved = cents(String(qty)) * (into ? 1 : -1) - cents(String(sameFee));
    return { transaction: { ...common, activity_type: into ? "cash_deposit" : "cash_withdrawal", sub_type: null, amount: money(moved), currency: cur, description: kind } };
  }
  const quantity = units(into ? qty - sameFee : qty + sameFee);
  return { investment: { ...common, activity_type: into ? "transfer_in" : "transfer_out", amount: "0.00", currency: CURRENCY, description: `${kind}: ${quantity} ${cur}`, investment: { kind: into ? "transfer_in" : "transfer_out", security: crypto(cur), quantity, price: null } } };
}

/**
 * A card purchase from the web history: the fiat it paid in, net of its
 * fee when the fee is in that currency, else with the fee apart, in its own.
 */
function cardRecords(row) {
  const a = amount(row.amount);
  const f = amount(row.fee);
  const fee = f && cents(f.value) !== 0 ? f : null;
  const same = fee && fee.code === a.code;
  const common = cardCommon(row);
  const paid = { ...common, activity_type: "cash_deposit", sub_type: "card", amount: money(cents(a.value) - (same ? cents(fee.value) : 0)), currency: a.code, description: same ? `Card purchase (net of its ${fee.value} ${fee.code} fee)` : "Card purchase" };
  return fee && !same ? [paid, { ...common, canonical_id: `${common.canonical_id}_fee`, activity_type: "cash_withdrawal", sub_type: "card_fee", amount: money(-cents(fee.value)), currency: fee.code, description: "Card purchase fee" }] : [paid];
}

const cardCommon = (row) => ({
  canonical_id: `bitstamp_card_${row.timestamp}_${String(row.amount ?? "").replace(/[^0-9A-Za-z.-]/g, "")}`,
  date: day(new Date(Number(row.timestamp) * 1000)),
  account_id: ACCOUNT,
  status: "posted",
  institution_name: INSTITUTION,
  source: SOURCE,
});

defineAdapter(async (ctx) => {
  const today = day(new Date());
  try {
    const balances = (await api(ctx, `users/me/balances/?counter=${CURRENCY}`)).data ?? {};
    await ctx.output.accounts([{ account_id: ACCOUNT, institution_name: INSTITUTION, source: SOURCE, name: "Bitstamp", currency: CURRENCY, kind: "investment" }]);
    const from = ctx.since ?? FIRST_DAY;
    const unknown = new Set();
    const investments = [];
    const transactions = [];
    for (const row of await exported(ctx, from, today)) {
      const out = exportRecord(row, unknown);
      if (out === null || out[Object.keys(out)[0]].date < from) continue;
      if (out.investment) investments.push(out.investment);
      else transactions.push(out.transaction);
    }
    // Card purchases, from the web history (the export leaves them out).
    const read = await history(ctx, from, today);
    for (const row of read.rows) if (row.type === "Crypto currency purchase") transactions.push(...cardRecords(row));
    if (investments.length > 0) await ctx.output.investments(investments);
    if (transactions.length > 0) await ctx.output.transactions(transactions);
    // Today's holdings: every crypto asset of every sub-account, and the
    // account currency's cash.
    const total = (balances.total ?? []).filter((b) => Number(b.balance) !== 0);
    const positions = total.filter((b) => b.isCrypto).map((b) => ({ security: { symbol: b.code, name: b.code, asset_kind: "crypto" }, quantity: String(b.balance), price: Number(b.balance) ? String(Number(b.value) / Number(b.balance)) : null, value: money(cents(b.value)) }));
    const cash = total.find((b) => b.code === CURRENCY);
    await ctx.output.balances({ institution_name: INSTITUTION, account_id: ACCOUNT, source: SOURCE, date: today, amount: money(cash ? cents(cash.balance) : 0), currency: CURRENCY, positions });
    const other = total.filter((b) => !b.isCrypto && b.code !== CURRENCY).map((b) => b.code);
    if (other.length > 0) ctx.log(`Bitstamp holds cash in ${other.join(", ")} too, not in today's balance`);
    ctx.log(`Bitstamp: ${investments.length} activities, ${transactions.length} cash movements`);
    const problems = [];
    if (read.stepUp) problems.push(`${STEP_UP} (card purchases were read to ${read.stoppedAt} only)`);
    else if (read.stoppedAt) problems.push(`Bitstamp stopped answering at ${read.stoppedAt}: run it again later for the older card purchases`);
    if (unknown.size > 0) ctx.log(`rows of kinds read by their amount only: ${[...unknown].join(", ")}`);
    if (problems.length > 0) ctx.accountFailed(ACCOUNT, problems.join("; "));
    const first = [...investments, ...transactions].reduce((a, r) => (a === null || r.date < a ? r.date : a), null);
    if (ctx.since === undefined && problems.length === 0 && first !== null) {
      const before = new Date(`${first}T00:00:00Z`);
      before.setUTCDate(before.getUTCDate() - 1);
      await ctx.output.balances({ institution_name: INSTITUTION, account_id: ACCOUNT, source: SOURCE, date: day(before), amount: "0.00", currency: CURRENCY, opening: true });
    }
  } catch (error) {
    if (error instanceof SignedOut || error instanceof StepUp) ctx.status("signed_out", { reason: error.message });
    else if (error instanceof Throttled) ctx.status("signed_out", { reason: `${error.message}: sign in again, then run it again` });
    else throw error;
  }
});
