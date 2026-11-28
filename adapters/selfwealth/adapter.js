// SPDX-License-Identifier: AGPL-3.0-or-later
// Selfwealth (Australia): each portfolio's cash account, trades and
// balance, from the JSON API its own web app uses
// (secure.selfwealth.com.au/api), with the signed-in page's cookies. The
// API names the person by the user id the app keeps in localStorage
// (`luid`), never output.
//
// The cash account's rows (searchtradingtransactions, every market the
// portfolio trades in) are the history: a trade's row ("Order 12: Buy 50
// ABC @ $1.234") is that trade, its brokerage what the row's amount holds
// beyond units times price; dividends, interest and fees by their
// wording; any other row money in or out, its comment as its
// description. Securities are named from the portfolio's orders. The
// balance is the portfolio's cash today, with an empty holdings snapshot
// when Selfwealth holds no shares for it (its holdings aren't read yet
// otherwise). A full run (no `since`) that read the whole cash account
// also sends where its history starts (ADR-1052): the balance before its
// first row (that row's running balance less its amount), dated the day
// before, marked `opening`.

const SOURCE = "selfwealth";
const INSTITUTION = "Selfwealth";
const ROWS = 100;
const MAX_PAGES = 200; // x 100 rows: far beyond any real account
const FIRST_DAY = "2000-01-01";
const TRADE = /^Order\s+(\d+):\s+(Buy|Sell)\s+([\d,]+(?:\.\d+)?)\s+([A-Z0-9.]{1,12})\s+@\s+\$\s*([\d,]+(?:\.\d+)?)/i;
const DIVIDEND = /\b(dividend|distribution)\b/i;
const INTEREST = /\binterest\b/i;
const FEE = /\b(fee|fees|brokerage|charge)\b/i;

class SignedOut extends Error {}

const cents = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) : 0);
const money = (c) => (c / 100).toFixed(2);
const number = (text) => Number(String(text).replace(/,/g, ""));
const day = (date) => date.toISOString().slice(0, 10);

/** GET `path` of Selfwealth's API with the page's cookies; answers its JSON. */
async function api(ctx, path) {
  const response = await ctx.fetch(`https://secure.selfwealth.com.au/api/${path}`, {
    headers: { accept: "application/json", "x-requested-with": "XMLHttpRequest" },
  });
  if (response.status === 401 || response.status === 403) throw new SignedOut("Selfwealth refused the session");
  if (!response.ok) throw new Error(`${path.split("?")[0]} answered ${response.status}`);
  const text = response.text();
  if (/^\s*</.test(text)) throw new SignedOut("Selfwealth answered with its sign-in page");
  return text.trim() === "" ? null : JSON.parse(text);
}

/** The signed-in person's user id, from the app's localStorage, or null. */
async function user(ctx) {
  const raw = await ctx.storage.get("luid");
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return typeof value === "string" && value ? value : null;
  } catch {
    return /^[0-9a-f-]{36}$/i.test(raw) ? raw : null;
  }
}

/** Every page of a paged search (`Data`, `MoreRequired`). */
async function pages(ctx, path) {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const data = await api(ctx, `${path}&pageNumber=${page}&rowsPerPage=${ROWS}`);
    rows.push(...(data?.Data ?? []));
    if (!data?.MoreRequired) return { rows, complete: true };
  }
  return { rows, complete: false };
}

/** A cash account row's record: a trade, a dividend, interest, a fee, or money in or out. */
function record(row, account, names, problems) {
  const date = String(row.TransactionDate ?? "").slice(0, 10);
  const amount = cents(row.CreditAmount) - cents(row.DebitAmount);
  const comment = String(row.Comment ?? "").trim();
  const common = {
    canonical_id: `sw_${account.account_id}_${String(row.TransactionDate ?? "").replace(/\D/g, "")}_${amount}_${cents(row.RunningBalanceAmount)}`,
    date,
    account_id: account.account_id,
    amount: money(amount),
    currency: account.currency,
    status: "posted",
    description: comment,
    institution_name: INSTITUTION,
    source: SOURCE,
  };
  const trade = TRADE.exec(comment);
  if (trade) {
    const kind = trade[2].toLowerCase();
    const quantity = number(trade[3]);
    const price = number(trade[5]);
    const value = Math.round(quantity * price * 100);
    const fee = kind === "buy" ? -amount - value : value - amount;
    if (fee < 0) problems.push(`a trade's amount is less than its units at their price (order ${trade[1]})`);
    const symbol = trade[4].toUpperCase();
    return { investment: { ...common, activity_type: kind, investment: { kind, security: { symbol, name: names.get(symbol) ?? symbol }, quantity: String(quantity), price: String(price), fee: money(Math.max(fee, 0)) } } };
  }
  if (DIVIDEND.test(comment) && amount > 0) return { investment: { ...common, activity_type: "dividend", investment: { kind: "dividend", security: null } } };
  if (INTEREST.test(comment)) return { investment: { ...common, activity_type: "interest", investment: { kind: "interest", security: null } } };
  if (FEE.test(comment) && amount < 0) return { investment: { ...common, activity_type: "fee", investment: { kind: "fee", security: null } } };
  return { transaction: { ...common, activity_type: amount >= 0 ? "cash_deposit" : "cash_withdrawal", sub_type: null } };
}

defineAdapter(async (ctx) => {
  const id = await user(ctx);
  if (id === null) {
    ctx.status("signed_out", { reason: "the Selfwealth page holds no session" });
    return;
  }
  const today = day(new Date());
  try {
    const portfolios = (await api(ctx, `portfolio/getalluserportfolios?UserId=${encodeURIComponent(id)}`)) ?? [];
    const accounts = portfolios.filter((p) => p && p.PortfolioId).map((p) => ({
      account_id: p.PortfolioId,
      institution_name: INSTITUTION,
      source: SOURCE,
      name: `Selfwealth ${p.Nickname || p.Name || p.SubId || ""}`.trim(),
      currency: (p.PortfolioMarketBalances ?? []).map((m) => m.CurrencyDisplayText).find((c) => /^[A-Z]{3}$/.test(String(c))) ?? "AUD",
      kind: "investment",
    }));
    await ctx.output.accounts(accounts);
    for (const [done, p] of portfolios.filter((x) => x && x.PortfolioId).entries()) {
      const account = accounts[done];
      ctx.progress({ done, total: accounts.length, message: account.name });
      try {
        const problems = [];
        const markets = (p.PortfolioMarketBalances ?? []).map((m) => m.ProductMarketGroupId).filter((g) => g != null);
        const ledger = [];
        for (const group of markets.length > 0 ? markets : [1]) {
          const read = await pages(ctx, `cash/searchtradingtransactions?portfolioId=${encodeURIComponent(p.PortfolioId)}&productMarketGroupId=${group}`);
          ledger.push(...read.rows);
          if (!read.complete) problems.push(`its cash account is longer than ${MAX_PAGES} pages; the rest wasn't read`);
        }
        // Securities' names, from the orders (only when there are trades).
        const names = new Map();
        if (ledger.some((r) => TRADE.test(String(r.Comment ?? "")))) {
          const orders = await pages(ctx, `orders/search?portfolioId=${encodeURIComponent(p.PortfolioId)}&startDate=${FIRST_DAY}&endDate=${today}&side=&productMarketGroup=&type=&searchText=`);
          for (const o of orders.rows) if (o.ProductCode && o.ProductName) names.set(String(o.ProductCode).toUpperCase(), String(o.ProductName));
        }
        const investments = [];
        const transactions = [];
        for (const row of ledger) {
          const out = record(row, account, names, problems);
          if (ctx.since && out[Object.keys(out)[0]].date < ctx.since) continue;
          if (out.investment) investments.push(out.investment);
          else transactions.push(out.transaction);
        }
        if (investments.length > 0) await ctx.output.investments(investments);
        if (transactions.length > 0) await ctx.output.transactions(transactions);
        const first = ledger.reduce((a, r) => (a === null || String(r.TransactionDate ?? "") < String(a.TransactionDate ?? "") ? r : a), null);
        if (ctx.since === undefined && problems.length === 0 && first !== null) {
          const before = new Date(`${String(first.TransactionDate).slice(0, 10)}T00:00:00Z`);
          before.setUTCDate(before.getUTCDate() - 1);
          const opening = cents(first.RunningBalanceAmount) - (cents(first.CreditAmount) - cents(first.DebitAmount));
          await ctx.output.balances({ institution_name: INSTITUTION, account_id: account.account_id, source: SOURCE, date: day(before), amount: money(opening), currency: account.currency, opening: true });
        }
        const balances = p.PortfolioMarketBalances ?? [];
        const cash = balances.reduce((s, m) => s + cents(m.TotalCashBalance), 0);
        const held = balances.some((m) => cents(m.HoldingsValue) !== 0);
        await ctx.output.balances({ institution_name: INSTITUTION, account_id: account.account_id, source: SOURCE, date: today, amount: money(cash), currency: account.currency, ...(held ? {} : { positions: [] }) });
        if (held) ctx.log(`${account.name}: its holdings aren't read yet, only its cash`);
        ctx.log(`${account.name}: ${investments.length} activities, ${transactions.length} cash movements`);
        if (problems.length > 0) ctx.accountFailed(account.account_id, [...new Set(problems)].join("; "));
      } catch (error) {
        if (error instanceof SignedOut) throw error;
        ctx.accountFailed(account.account_id, error.message);
      }
    }
    ctx.progress({ done: accounts.length, total: accounts.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else throw error;
  }
});
