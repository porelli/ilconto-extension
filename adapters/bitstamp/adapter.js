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
// newest first), the fiat they paid in, net of their fee. One the export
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
// `sca-required`, as its export does for more than 90 days), or answers
// with a page instead of data, the run keeps what it read and says what
// to do: the person enters any code on Bitstamp themselves.
//
// The web history is read in the person's own Bitstamp tab, with the
// session they have open there (extension.json's `run_in: own_tab`), each
// call with the page's same-origin headers (X-CSRFToken, its csrftoken
// cookie, and X-Requested-With), one window after the other. A run's own
// tab was sent to the security page after its first window, with no code
// asked, where the same calls from the person's tab answered every window
// (the operator's runs of 2026-12-21 and 2026-12-23): Bitstamp's security
// check, which the run doesn't try to get past. The page's per-request
// risk token (Castle's) is never sent, nor its telemetry let through: the
// run doesn't imitate the site's risk checks. When a call still lands on
// the security page, what it answered says why: a form asking for a code
// is Bitstamp's step-up; without one, its security check stopped the read,
// said as such.
// The windows ask for 1000 rows: the page asks for 25, but its paging
// isn't known, and 25 a window could leave card purchases out.
// Today's balances: the crypto positions, and the cash in each fiat
// currency apart, as Il Conto keeps cash in other currencies in accounts
// of their own. A position's worth is its `counter.balance` (in the
// currency the call asks for, the account's), never its `value`.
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
// Bitstamp's own answer to a request it serves only after a fresh code: a
// 401 or 403 whose JSON says `"code": "sca-required"`. Its export answers
// a fromDate within the last 90 days on the session alone and asks for
// strong authentication for anything older (the operator's 1.2.3 run,
// 2026-12-23): a step-up, which the person does on Bitstamp themselves.
const SCA_REQUIRED = "sca-required";
const SCA_EXPORT = "Bitstamp asks for your security code to export more than 90 days. On Bitstamp's Transaction History, export a range starting more than 90 days back and enter the code it asks for, then run this again";
// Its security page without a code to enter: Bitstamp's security check stopped the read.
const STOPPED = "Bitstamp's security check stopped the card history read. Open your Bitstamp transaction history yourself, then run it again from that tab";
const ORIGIN = "https://www.bitstamp.net";
const CSRF_COOKIE = "csrftoken";
const SECURITY = /^https:\/\/www\.bitstamp\.net\/security\//;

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
  return code === SCA_REQUIRED ? Object.assign(new StepUp(stepUp), { asks: true }) : new SignedOut("Bitstamp refused the session");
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
  if (/^\s*</.test(text)) throw new Throttled("Bitstamp answered with a page instead of data");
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
 * The history, newest first, window by window (each asked once the one
 * before answered), from `from` (inclusive) to `to`. When Bitstamp stops
 * it, `stopped` says why ("throttled", "step_up" when its security page
 * asks for a code, else "security") and `readFrom` is the oldest day
 * read, null when no window was.
 */
async function history(ctx, from, to, csrf) {
  const rows = [];
  let readFrom = null;
  if (new Date(`${to}T00:00:00Z`) < new Date(`${from}T00:00:00Z`)) return { rows, readFrom, stopped: null };
  let end = new Date(`${to}T00:00:00Z`);
  const start = new Date(`${from}T00:00:00Z`);
  while (end >= start) {
    const begin = new Date(Math.max(start.getTime(), end.getTime() - (WINDOW_DAYS - 1) * DAY_MS));
    ctx.progress({ message: `Bitstamp's history to ${day(end)}` });
    let answer;
    try {
      answer = await api(ctx, `users/me/history-transactions/?limit=1000&type=all&from_date=${day(begin)}&to_date=${day(end)}&currency=all&tradeAccount=all&sort_by=datetime&sort=desc`, csrf);
    } catch (error) {
      if (error instanceof Throttled) return { rows, readFrom, stopped: "throttled" };
      if (error instanceof StepUp) return { rows, readFrom, stopped: error.asks ? "step_up" : "security" };
      throw error;
    }
    rows.push(...windowRows(answer));
    readFrom = day(begin);
    end = new Date(begin.getTime() - DAY_MS);
  }
  return { rows, readFrom, stopped: null };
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
 * close of `day` (units of `code` per euro), or null.
 */
function exportRecords(row, unknown, rateOf) {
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
        cash(`bitstamp_${row.ID}_${cur}`, buy ? given - curFee : -(given + curFee), cur, description),
        cash(`bitstamp_${row.ID}_${vcur}`, buy ? -(value + valueFee) : value - valueFee, vcur, description),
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
      return { investments: [{ ...common, activity_type: buy ? "buy" : "sell", amount: money(paid), currency: vcur, description: `${row.Subtype} ${row.Amount} ${cur}${noted}`, investment: { kind: buy ? "buy" : "sell", security: crypto(cur), quantity, price: row.Rate || null, fee: money(fiatFee) } }], transactions: [] };
    }
    // In EUR at the day's rate, and the money changed into or out of EUR for it.
    const eur = Math.round(paid / r);
    const at = `at Bitstamp's EUR/${vcur} close of ${rate(r)} that day`;
    const [changed, into] = buy ? [`${money(-paid)} ${vcur}`, `${money(-eur)} ${CURRENCY}`] : [`${money(eur)} ${CURRENCY}`, `${money(paid)} ${vcur}`];
    const exchange = `Currency exchange for the ${cur} trade: ${changed} to ${into}, ${at}`;
    return {
      investments: [{ ...common, activity_type: buy ? "buy" : "sell", amount: money(eur), currency: CURRENCY, description: `${row.Subtype} ${row.Amount} ${cur} for ${row.Value} ${vcur}, ${at}${noted}`, investment: { kind: buy ? "buy" : "sell", security: crypto(cur), quantity, price: row.Rate ? rate(Number(row.Rate) / r) : null, fee: money(Math.round(fiatFee / r)) } }],
      transactions: [cash(`bitstamp_${row.ID}_${vcur}`, paid, vcur, exchange), cash(`bitstamp_${row.ID}_${CURRENCY}`, -eur, CURRENCY, exchange)],
    };
  }
  // Money or units moving: in or out by the row's sign, or by its kind.
  if (!["Deposit", "Withdrawal", "Inter Account Transfer"].includes(row.Type)) unknown.add(kind);
  const into = row.Type === "Withdrawal" ? false : !String(row.Amount).trim().startsWith("-");
  const sameFee = feeCur === cur ? fee : 0;
  if (fiat(cur)) {
    const moved = cents(String(qty)) * (into ? 1 : -1) - cents(String(sameFee));
    return { investments: [], transactions: [{ ...common, activity_type: into ? "cash_deposit" : "cash_withdrawal", sub_type: null, amount: money(moved), currency: cur, description: kind }] };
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
function cardRecords(row) {
  const a = amount(row.amount);
  const f = amount(row.fee);
  const fee = f && cents(f.value) !== 0 ? f : null;
  const same = fee && fee.code === a.code;
  const common = cardCommon(row);
  const paid = { ...common, activity_type: "cash_deposit", sub_type: "card", amount: money(cents(a.value) - (same ? cents(fee.value) : 0)), currency: a.code, description: same ? `Card purchase (net of its ${fee.value} ${fee.code} fee)` : "Card purchase" };
  return fee && !same ? [paid, { ...common, canonical_id: `${common.canonical_id}_fee`, activity_type: "cash_withdrawal", sub_type: "card_fee", amount: money(-cents(fee.value)), currency: fee.code, description: "Card purchase fee" }] : [paid];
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

defineAdapter(async (ctx) => {
  const today = day(new Date());
  try {
    // The page's CSRF header is its csrftoken cookie's value, sent back as its own calls send it.
    const csrf = await ctx.cookies.get(CSRF_COOKIE);
    const balances = (await api(ctx, `users/me/balances/?counter=${CURRENCY}`, csrf)).data ?? {};
    await ctx.output.accounts([{ account_id: ACCOUNT, institution_name: INSTITUTION, source: SOURCE, name: "Bitstamp", currency: CURRENCY, kind: "investment" }]);
    const from = ctx.since ?? FIRST_DAY;
    const unknown = new Set();
    const investments = [];
    const transactions = [];
    const problems = [];
    const rows = (await exported(ctx, from, today)).filter((row) => String(row.Datetime ?? "").slice(0, 10) >= from);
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
      const out = exportRecords(row, unknown, rateOf);
      if (out === null) continue;
      investments.push(...out.investments);
      transactions.push(...out.transactions);
    }
    if (missing.size > 0) problems.push(`Bitstamp gave no EUR rate for ${[...missing].join(", ")}: those trades were sent in their own currency`);
    // Card purchases, from the web history (the export leaves them out),
    // unless the export has the purchase's money as a deposit of its own.
    const read = await history(ctx, from, today, csrf);
    const deposits = depositsOf(rows);
    let inExport = 0;
    for (const row of read.rows) {
      if (row.type !== "Crypto currency purchase") continue;
      if (takeDeposit(deposits, row)) inExport++;
      else transactions.push(...cardRecords(row));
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
    const balance = (code, extra = {}) => ({ institution_name: INSTITUTION, account_id: ACCOUNT, source: SOURCE, date: today, amount: money(cashIn(code) ? cents(cashIn(code).balance) : 0), currency: code, ...extra });
    // Each other fiat currency it holds, or that the run's cash moved (its balance may be 0).
    const moved = transactions.map((t) => t.currency);
    const others = [...new Set([...total.filter((b) => !b.isCrypto).map((b) => b.code), ...moved])].filter((code) => code !== CURRENCY).sort();
    await ctx.output.balances([balance(CURRENCY, { positions }), balance(CURRENCY), ...others.map((code) => balance(code))]);
    ctx.log(`Bitstamp: ${investments.length} activities, ${transactions.length} cash movements`);
    // What the web history gave before Bitstamp stopped it: nothing, or the card purchases back to a day.
    const readSoFar = read.readFrom === null ? "no card purchases were read" : `card purchases were read back to ${read.readFrom} only`;
    if (read.stopped === "step_up") problems.push(`${STEP_UP} (${readSoFar})`);
    else if (read.stopped === "security") problems.push(`${STOPPED} (${readSoFar})`);
    else if (read.stopped === "throttled") {
      problems.push(read.readFrom === null
        ? "Bitstamp stopped answering before any card purchases were read: run it again later for them"
        : `Bitstamp stopped answering after the card purchases back to ${read.readFrom}: run it again later for the older ones`);
    }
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
