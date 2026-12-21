// SPDX-License-Identifier: AGPL-3.0-or-later
// Vanguard Australia (Vanguard Online, Personal Investor): accounts, the cash
// ledger, fund transactions and holdings from the app's JSON endpoints, sent
// with the sign-in the app's own requests carry (its Okta access token lives
// in the page's memory only): their Authorization and x-xsrf-token headers,
// captured (capture_header). Cash that isn't an activity's (deposits,
// withdrawals) as transactions; interest, fees, buys, sells, distributions
// and unit transfers as investment activity; the cash and the funds held as
// balances. Ported from content/vanguard.js and its page script (ADR-1003).
//
// It runs in the person's own signed-in Vanguard tab (extension.json,
// ADR-1002 decisions 32 and 37), its headers captured from the app's next
// call there: a copy of the tab loads the single-page app again, whose Okta
// client renews its tokens through identity.vanguard.com.au, which the guard
// blocks (the operator's report of 2026-12-19, 1.0.1: signed out, sent to
// identity.vanguard.com.au). Nothing here reaches the identity host.

const SOURCE = "vanguard";
const INSTITUTION = "Vanguard";
const SITE = "https://www.vanguard.com.au";
// The whole ledger every run: its running cash balance starts from zero.
const HISTORY_START = "2000-01-01";

class SignedOut extends Error {}

const day = (s) => String(s ?? "").slice(0, 10);
const last4 = (n) => String(n ?? "").replace(/\D/g, "").slice(-4);
const cents = (n) => Math.round(Number(n) * 100);
const money = (c) => (c / 100).toFixed(2);
const apir = (code) => String(code ?? "").replace(/\.AU$/i, "");
const dayNumber = (ymd) => Date.parse(`${ymd}T00:00:00Z`) / 864e5;

/** A correlation id in the form the app sends (a version 4 UUID). */
function correlationId() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r % 4) + 8).toString(16);
  });
}

/** GET `path` with the app's sign-in: answers its JSON. */
async function get(ctx, auth, path) {
  const headers = { authorization: auth.bearer, accept: "application/json" };
  if (path.startsWith("/personal/")) headers["x-xsrf-token"] = auth.xsrf;
  else headers["x-correlation-id"] = correlationId();
  const response = await ctx.fetch(SITE + path, { headers });
  if (response.status === 401 || response.status === 403) throw new SignedOut("Vanguard refused the session");
  if (!response.ok) throw new Error(`${path.split("?")[0]} answered ${response.status}`);
  try {
    return response.json();
  } catch {
    throw new SignedOut("Vanguard answered with a page, not its data");
  }
}

/** Groups `list` by `key`, in order. */
function grouped(list, key) {
  const groups = new Map();
  for (const x of list) {
    const k = key(x);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  return groups;
}

const list = (data) => (Array.isArray(data) ? data : data?.results ?? []);

async function readAccount(ctx, auth, account, today) {
  const query = `fromDate=${HISTORY_START}&toDate=${today}&orderBy=transactionDate&orderDirection=asc`;
  const base = `/invest/product/api/account-transactions/${account.account_id}`;
  ctx.progress({ message: `${account.name}: cash`, account_id: account.account_id });
  const cashData = await get(ctx, auth, `${base}/cash-transactions?${query}`);
  ctx.progress({ message: `${account.name}: funds`, account_id: account.account_id });
  const orderData = await get(ctx, auth, `${base}/order-transactions?${query}`);
  // Vanguard's order within a day isn't reliable: by date, then reference.
  const ref = (t) => String(t.referenceNumber || t.transactionId || "").padStart(20, "0");
  const cash = list(cashData).slice()
    .sort((a, b) => day(a.transactionDate).localeCompare(day(b.transactionDate)) || ref(a).localeCompare(ref(b)));
  const orders = list(orderData).slice()
    .sort((a, b) => day(a.transactionDate).localeCompare(day(b.transactionDate)) || String(a.transactionNumber).localeCompare(String(b.transactionNumber)));
  const problems = [];
  const transactions = [];
  const investments = [];
  const entry = (id, date, type, amount, description) => ({
    canonical_id: id,
    date,
    account_id: account.account_id,
    activity_type: type,
    amount: money(amount),
    currency: "AUD",
    status: "posted",
    description,
    institution_name: INSTITUTION,
    source: SOURCE,
    registered_type: "none",
  });

  // Each day's closing cash, rebuilt from zero, must be a balance Vanguard
  // printed that day.
  let running = 0;
  let badDays = 0;
  for (const rows of grouped(cash, (t) => day(t.transactionDate)).values()) {
    for (const t of rows) running += cents(t.amount);
    if (!rows.map((t) => cents(t.balance)).includes(running)) badDays += 1;
  }
  if (badDays > 0) problems.push(`its cash balance differs from Vanguard's on ${badDays} days; some history may be missing`);

  // Cash that isn't an activity's: fund settlements and distributions paid
  // to cash are left out, as Il Conto books an activity's cash itself.
  for (const t of cash.filter((x) => !/^(BUY|SELL|DISTRIBUTION)$/i.test(String(x.cashTransactionType)))) {
    const type = String(t.cashTransactionType ?? "other").toUpperCase();
    const id = `vg_${account.account_id}_cash_${t.referenceNumber || t.transactionId}`;
    const description = t.description || t.narrative || type.charAt(0) + type.slice(1).toLowerCase();
    const row = entry(id, day(t.transactionDate), type.toLowerCase(), cents(t.amount), description);
    if (type === "INTEREST") investments.push({ ...row, investment: { kind: "interest", security: null } });
    else if (type === "CHARGE" || type === "FEE") investments.push({ ...row, activity_type: "fee", investment: { kind: "fee", security: null } });
    else {
      if (type !== "DEPOSIT" && type !== "WITHDRAWAL") problems.push(`a cash row of a kind it doesn't know (${type}), kept as cash`);
      transactions.push(row);
    }
  }

  // A buy paid straight into a fund (before the account had cash) has no
  // settlement in the ledger; Il Conto books every buy's cash, so it gets a
  // deposit of its amount. Buys and settlements of one amount pair in date
  // order, first with first.
  const isBuy = (o) => String(o.productTransactionType).toUpperCase() === "MANAGED_FUND_TRANSACTION" && (Number(o.quantity) || 0) >= 0;
  const settled = new Set();
  const settlements = grouped(cash.filter((t) => /^BUY$/i.test(String(t.cashTransactionType))), (t) => Math.abs(cents(t.amount)));
  for (const [value, buys] of grouped(orders.filter(isBuy), (o) => Math.abs(cents(o.value?.value)))) {
    const paid = settlements.get(value) ?? [];
    let i = 0;
    let j = 0;
    while (i < buys.length && j < paid.length) {
      const gap = dayNumber(day(paid[j].transactionDate)) - dayNumber(day(buys[i].transactionDate));
      if (Math.abs(gap) <= 15) {
        settled.add(buys[i]);
        i += 1;
        j += 1;
      } else if (gap < -15) j += 1;
      else i += 1;
    }
  }

  const net = new Map();
  const names = new Map();
  let funded = 0;
  for (const o of orders) {
    const symbol = apir(o.apir || o.ticker);
    const name = o.productName || symbol;
    names.set(symbol, name);
    const units = Number(o.quantity) || 0;
    const quantity = Math.abs(units);
    const value = Math.abs(cents(o.value?.value));
    const price = quantity ? (value / 100 / quantity).toFixed(4) : null;
    const date = day(o.transactionDate);
    // transactionId is 0 on every order: transactionNumber is the unique one.
    const id = `vg_${account.account_id}_${o.transactionNumber || o.transactionId}`;
    const line = (kind, extra = {}) => ({ kind, security: { symbol, name }, quantity: quantity.toFixed(4), price, ...extra });
    const kind = String(o.productTransactionType ?? "").toUpperCase();
    if (kind === "MANAGED_FUND_TRANSACTION") {
      const buy = units >= 0;
      investments.push({ ...entry(id, date, buy ? "buy" : "sell", buy ? -value : value, `${buy ? "Buy" : "Sell"} ${name}`), investment: line(buy ? "buy" : "sell") });
      if (buy && value > 0 && !settled.has(o)) {
        funded += 1;
        transactions.push(entry(`${id}_cash`, date, "deposit", value, `Paid directly into ${name}`));
      }
    } else if (kind === "DRP") {
      // A reinvested distribution: its income, and the units it bought.
      investments.push({ ...entry(`${id}_dist`, date, "distribution", value, `Distribution of ${name}, reinvested`), investment: { kind: "dividend", security: { symbol, name } } });
      investments.push({ ...entry(`${id}_buy`, date, "buy", -value, `Reinvestment in ${name}`), investment: line("buy") });
    } else if (kind === "DIFFERENT_OWNER") {
      const into = units >= 0;
      investments.push({ ...entry(id, date, into ? "transfer_in" : "transfer_out", 0, `Units of ${name} transferred ${into ? "in" : "out"}`), investment: line(into ? "transfer_in" : "transfer_out") });
    } else {
      problems.push(`a fund transaction of a kind it doesn't know (${kind || "none"}), left out`);
      continue;
    }
    net.set(symbol, (net.get(symbol) ?? 0) + units);
  }
  if (funded > 0) ctx.log(`${account.name}: ${funded} buys paid directly into a fund, added as deposits`);

  // What it holds today: its funds (the cash account is the ledger above).
  const portfolio = await get(ctx, auth, `/personal/vanguardonline/api/accounts/${account.account_id}/portfolio`);
  const held = new Map();
  for (const h of Object.values(portfolio?.holdings ?? {})) {
    if (!h.productType || /cash/i.test(h.productCode ?? "")) continue;
    held.set(apir(h.productCode), h);
  }
  const positions = [...held].map(([symbol, h]) => ({
    security: { symbol, name: names.get(symbol) || h.productName || symbol },
    quantity: Math.abs(Number(h.quantity) || 0).toFixed(4),
    price: h.price?.value?.value == null ? null : Number(h.price.value.value).toFixed(4),
    value: money(Math.abs(cents(h.marketValue?.value ?? 0))),
  }));
  // A fund traded but no longer held: an explicit zero position.
  for (const symbol of net.keys()) {
    if (!held.has(symbol)) positions.push({ security: { symbol, name: names.get(symbol) }, quantity: "0.0000", price: null, value: "0.00" });
  }
  for (const [symbol, units] of net) {
    if (Math.abs(units - Number(held.get(symbol)?.quantity ?? 0)) > 0.0005) {
      problems.push("the units held in a fund don't match its transactions; some history may be missing");
      break;
    }
  }
  const balance = {
    institution_name: INSTITUTION,
    account_id: account.account_id,
    source: SOURCE,
    date: today,
    amount: money(running),
    currency: "AUD",
    positions,
  };
  return { transactions, investments, balance, problems, read: `${cash.length} cash rows and ${orders.length} fund transactions read` };
}

defineAdapter(async (ctx) => {
  const bearer = await ctx.headers.captured("authorization");
  if (bearer === null || !/^Bearer\s/i.test(bearer)) {
    ctx.status("signed_out", { reason: "Vanguard Online sent no sign-in while the run went on: sign in, then run it again" });
    return;
  }
  const auth = { bearer, xsrf: (await ctx.headers.captured("x-xsrf-token")) ?? "" };
  const today = new Date().toISOString().slice(0, 10);
  const since = (r) => ctx.since === undefined || r.date >= ctx.since;
  try {
    const data = await get(ctx, auth, "/personal/vanguardonline/api/accounts");
    const accounts = (data?.accounts ?? []).map((a) => {
      const closed = String(a.status).toUpperCase() !== "ACTIVE";
      const offering = a.offering === "IDPS" ? "Personal Investor" : a.offering === "LEGACY" ? "Legacy" : a.accountName || "Account";
      return {
        account_id: String(a.accountId),
        institution_name: INSTITUTION,
        source: SOURCE,
        name: `Vanguard ${offering}${closed ? " (closed)" : ""} ${last4(a.accountNumber)}`.trim(),
        currency: "AUD",
        kind: "investment",
      };
    });
    await ctx.output.accounts(accounts);
    for (const [done, account] of accounts.entries()) {
      ctx.progress({ done, total: accounts.length });
      let read;
      try {
        read = await readAccount(ctx, auth, account, today);
      } catch (error) {
        if (error instanceof SignedOut) throw error;
        ctx.accountFailed(account.account_id, error.message);
        continue;
      }
      const transactions = read.transactions.filter(since);
      const investments = read.investments.filter(since);
      // What it sends, not only what it read: a first day after the site's newest row sends none.
      const rows = transactions.length + investments.length;
      ctx.log(`${account.name}: ${read.read}, ${rows} rows ${ctx.since === undefined ? "from its first one" : `since ${ctx.since}`}`);
      if (transactions.length > 0) await ctx.output.transactions(transactions);
      if (investments.length > 0) await ctx.output.investments(investments);
      await ctx.output.balances(read.balance);
      if (read.problems.length > 0) ctx.accountFailed(account.account_id, read.problems.join("; "));
    }
    ctx.progress({ done: accounts.length, total: accounts.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else throw error;
  }
});
