// SPDX-License-Identifier: AGPL-3.0-or-later
// Morgan Stanley at Work (Shareworks / StockPlan Connect): the stock plan
// account, its RSU releases with the shares sold to cover tax, its holdings
// and its grants' released tranches. The app calls three APIs on one host,
// each with a token of its own: its GraphQL, `/sw-ptpapi/` and
// `/rest/participant/`. The tokens are captured from the app's own requests,
// kept apart per path (`capture_header.paths`, ADR-1009), and each API is
// called with its own. Ported from the extension's content/morganstanley.js
// (ADR-1003), the rows as the equity design maps them (ADR-1003 X-3c,
// decision 6): a release is a `transfer_in` of the gross units at the fair
// market value with its tranche, the shares sold at vest a `sell`, the tax
// withheld a cash withdrawal; the holdings a balance with its positions.
//
// The app gets its tokens as it loads, from a POST of its own,
// `/rest/participant/v2/auth/tokens`: a token exchange, a read in Il Conto's
// rules (it changes nothing of the person's), declared as a write. Refused
// by the guard, the app never made its API calls, so no header came and the
// run ended signed out (the operator's report of 2026-12-19, 1.0.1). The
// adapter never sends it itself.

const ORIGIN = "https://atwork.morganstanley.com";
const INSTITUTION = "Morgan Stanley at Work";
const SOURCE = "morganstanley";
const CURRENCY = "USD";
/**
 * The headers of each API's requests, as the app sends them (`authorization`
 * first). Only `authorization` goes to every API: the app sends `employeeid`
 * and `rsafootprint` to some of them only, so the manifest names those two
 * `optional` (Il Conto's ADR-1411) and the run's log notes, rather than warns,
 * when one never came under a path (the operator's run of 2026-12-22, 1.0.2).
 */
const HEADERS = ["authorization", "employeeid", "rsafootprint"];
const APIS = { graphql: "/graphql", sw: "/sw-ptpapi/", rest: "/rest/participant/" };
const MAX_PAGES = 50;
const RELEASES =
  "query ($pageIndex: Int!) { transactions(options: {index: $pageIndex}) { completed { txApiType referenceNumber transactionDate ... on ReleaseTransaction { quantity symbol bsotPK releaseType bsotMethod status awardTypeOrPlanNames } } page { nextIndex } } }";

class SignedOut extends Error {}
class SiteChanged extends Error {}

const day = (s) => String(s ?? "").slice(0, 10);
/**
 * A number as the site writes it: `12.5`, `"3,244.50"`, `"$12"`, `{amount}`,
 * or with its currency code before or after it (`"999.99 USD"`, `"USD 12"`:
 * the portfolio summary's, whose code made the number NaN, read as 0, so up
 * to 1.0.3 the holdings went priced at 0, the operator's report of
 * 2026-12-22). A code other than the account's fails the account: its
 * amounts would be another currency's. What isn't a number is 0.
 */
function num(v) {
  const raw = v === null || v === undefined ? "" : v.amount !== undefined && v.amount !== null ? v.amount : v;
  const text = String(raw).trim();
  const lead = /^([A-Z]{3})\s*(.*)$/.exec(text);
  const trail = /^(.*?)\s*([A-Z]{3})$/.exec(text);
  const [code, number] = lead ? [lead[1], lead[2]] : trail ? [trail[2], trail[1]] : [CURRENCY, text];
  if (code !== CURRENCY) throw new Error(`Morgan Stanley at Work gave an amount in ${code}, not in the account's ${CURRENCY}: its amounts are left out`);
  return Number(number.replace(/[$,\s]/g, "")) || 0;
}
const cents = (n) => Math.round(n * 100);
const money = (n) => (cents(n) / 100).toFixed(2);
const units = (n) => Number(n).toFixed(4);
const last4 = (s) => String(s ?? "").replace(/\D/g, "").slice(-4);

/** Each API's headers, from the app's own requests under its path. */
async function session(ctx) {
  const out = {};
  for (const [kind, path] of Object.entries(APIS)) {
    const headers = {};
    for (const name of HEADERS) {
      const value = await ctx.headers.captured(name, undefined, path);
      if (value !== null) headers[name] = value;
    }
    if (headers.authorization === undefined) {
      throw new SignedOut("open the Morgan Stanley at Work dashboard (or load it again) so its session can be joined, then run again");
    }
    out[kind] = headers;
  }
  return out;
}

async function api(ctx, auth, kind, path, body) {
  const response = await ctx.fetch(`${ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...auth[kind], accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body }),
  });
  if (response.status === 401 || response.status === 403) throw new SignedOut("Morgan Stanley at Work refused the session: sign in again");
  if (!response.ok) throw new Error(`${path.split("?")[0]} answered ${response.status}`);
  const text = response.text();
  if (/^\s*</.test(text)) throw new SignedOut("Morgan Stanley at Work answered with its sign-in page");
  return JSON.parse(text);
}

/** Every completed transaction, page by page. */
async function releases(ctx, auth) {
  const out = [];
  let index = 0;
  for (let page = 0; page < MAX_PAGES && index !== null && index !== undefined; page += 1) {
    ctx.progress({ message: `Releases, page ${page + 1}` });
    const data = await api(ctx, auth, "graphql", "/graphql", { query: RELEASES, variables: { pageIndex: index } });
    const t = data?.data?.transactions;
    if (!t) throw new SiteChanged("Morgan Stanley's activity has another shape");
    out.push(...(t.completed ?? []));
    index = t.page ? t.page.nextIndex : null;
  }
  return out;
}

/** One account's rows, balance and tranches (the whole history, `since` trims the rows only). */
async function readAccount(ctx, auth, account, since, today) {
  const problems = [];
  const investments = [];
  const transactions = [];
  const grantRows = [];
  const all = await releases(ctx, auth);
  const found = all.filter((x) => x.bsotPK);
  if (found.length < all.length) problems.push(`${all.length - found.length} transactions of a kind it doesn't know, left out`);
  const tranches = new Map();
  let net = 0;
  let symbol = "AMZN";
  let name = "";
  for (const [i, x] of found.entries()) {
    ctx.progress({ message: `Release ${i + 1} of ${found.length}`, done: i, total: found.length });
    const d = await api(ctx, auth, "sw", `/sw-ptpapi/v1/bsots/${encodeURIComponent(x.bsotPK)}`);
    const date = day(x.transactionDate);
    const qty = num(x.quantity);
    const fmv = num(d.fmv);
    const g = (d.grants ?? [])[0] ?? {};
    const grant = String(g.grantNumber ?? "");
    const tranche = `${grant}_${date}`;
    symbol = x.symbol || symbol;
    name = d.symbolDescription || name || symbol;
    const security = { symbol, name };
    if (!fmv) problems.push(`its release of ${date} has no fair market value`);
    const id = `ms_${account.account_id}_${x.referenceNumber}`;
    const row = (suffix, type, amount, description) => ({
      canonical_id: `${id}${suffix}`,
      date,
      account_id: account.account_id,
      activity_type: type,
      amount,
      currency: CURRENCY,
      status: "posted",
      description,
      institution_name: INSTITUTION,
      source: SOURCE,
      registered_type: "none",
    });
    investments.push({
      // What the units cost: their value at the vest (a transfer in moves no cash).
      ...row("", "transfer_in", money(qty * fmv), `RSU vest, grant ${grant}`),
      investment: { kind: "transfer_in", security, quantity: units(qty), price: fmv.toFixed(4), tranche },
    });
    net += qty;
    // The shares sold at vest to cover the tax.
    const sold = d.summary?.summarySold ?? {};
    const soldQty = (d.summary?.fillAmounts ?? []).filter((f) => /SOLD/i.test(f.fillType)).reduce((t, f) => t + num(f.quantity), 0);
    const [gross, fees, taxes] = [num(sold.grossProceeds), num(sold.fees), num(sold.taxes)];
    if (gross > 0 && soldQty > 0) {
      investments.push({
        ...row("_sell", "sell", money(gross - fees), "sold at vest to cover tax"),
        investment: { kind: "sell", security, quantity: units(soldQty), price: (gross / soldQty).toFixed(4), fee: money(fees) },
      });
      net -= soldQty;
    }
    if (taxes > 0) transactions.push(row("_tax", "cash_withdrawal", money(-taxes), "tax withheld at vest"));
    tranches.set(tranche, { grant, date, qty, name, symbol, grantDate: day(g.grantDate), grantFmv: g.marketPriceAtTimeOfGrant ? num(g.marketPriceAtTimeOfGrant) : null });
  }

  // What it holds today, and the units check against the releases and sales.
  const summary = (await api(ctx, auth, "rest", "/rest/participant/v2/portfolio/summary"))?.data ?? {};
  const plans = (summary.portfolioData ?? []).filter((p) => !p.cashFund);
  const held = plans.reduce((t, p) => t + num(p.availableQuantity) + num(p.inProgressQuantity), 0);
  const price = num(summary.companyStockPrice ?? summary.valuedAtPrice);
  if (Math.abs(held - net) > 0.0001) problems.push("the units it holds don't match its releases and sales: some history may be missing");
  // What the units are worth, as the site values them (each plan's available
  // and in-progress values), else their units at the price.
  const valued = plans.some((p) => p.availableValue !== undefined || p.inProgressValue !== undefined);
  const value = valued ? plans.reduce((t, p) => t + num(p.availableValue) + num(p.inProgressValue), 0) : held * price;
  // A stock plan account's cash isn't read (as the content script didn't):
  // its shares are the positions, and Il Conto's reconciliation shows any gap.
  // Units held with no price aren't worth 0: no balance then, and the account
  // fails saying why.
  let balance = null;
  if (held > 0 && !(price > 0)) {
    problems.push("Morgan Stanley at Work gave no price for the units you hold, so no balance was sent");
  } else {
    balance = {
      institution_name: INSTITUTION,
      account_id: account.account_id,
      source: SOURCE,
      date: today,
      amount: "0.00",
      currency: CURRENCY,
      registered_type: "none",
      positions: [{ security: { symbol, name: name || symbol }, quantity: units(held), price: price.toFixed(4), value: money(value) }],
    };
  }

  // Its grants' released tranches, one per release.
  const grants = await api(ctx, auth, "rest", "/rest/participant/v2/grants");
  const meta = new Map((grants?.data ?? []).map((g) => [String(g.grantNumber), g]));
  for (const [tranche, t] of tranches) {
    const g = meta.get(t.grant) ?? {};
    grantRows.push({
      grant_id: t.grant,
      tranche_id: tranche,
      account_id: account.account_id,
      institution_name: INSTITUTION,
      plan_type: /option/i.test(g.awardName ?? "") ? "option" : "rsu",
      grant_date: t.grantDate || day(g.grantDate),
      security_name: t.name,
      symbol: t.symbol,
      isin: null,
      vest_date: t.date,
      units: String(t.qty),
      status: "released",
      vested_units: String(t.qty),
      strike: null,
      currency: CURRENCY,
      grant_fmv: t.grantFmv === null ? null : String(t.grantFmv),
      memo: g.expiredDate ? `expires ${day(g.expiredDate)}` : null,
    });
  }
  const after = (r) => since === undefined || r.date >= since;
  ctx.log(`${found.length} releases, ${grantRows.length} tranches`);
  return { investments: investments.filter(after), transactions: transactions.filter(after), balance, grantRows, problems };
}

defineAdapter(async (ctx) => {
  try {
    const auth = await session(ctx);
    const portfolio = await api(ctx, auth, "sw", "/sw-ptpapi/v1/linkedAccount/portfolio");
    if (!Array.isArray(portfolio?.accounts)) throw new SiteChanged("Morgan Stanley's accounts have another shape");
    const accounts = portfolio.accounts.map((a) => ({
      account_id: String(a.accountPK),
      institution_name: INSTITUTION,
      source: SOURCE,
      name: `${INSTITUTION} ${a.companyName ?? ""} …${last4(a.formattedAccountNumber)}`.replace(/\s+/g, " "),
      currency: CURRENCY,
      kind: "investment",
    }));
    await ctx.output.accounts(accounts);
    const today = new Date().toISOString().slice(0, 10);
    // Its activity names no account: it is the first account's, and any
    // other is reported, never given the same rows twice.
    for (const [i, account] of accounts.entries()) {
      if (i > 0) {
        ctx.accountFailed(account.account_id, "Morgan Stanley's activity doesn't say which of your accounts it is in: it is read for your first account only");
        continue;
      }
      let read;
      try {
        read = await readAccount(ctx, auth, account, ctx.since, today);
      } catch (error) {
        if (error instanceof SignedOut || error instanceof SiteChanged || error?.name === "Refused") throw error;
        ctx.accountFailed(account.account_id, error.message);
        continue;
      }
      if (read.investments.length > 0) await ctx.output.investments(read.investments);
      if (read.transactions.length > 0) await ctx.output.transactions(read.transactions);
      if (read.balance !== null) await ctx.output.balances([read.balance]);
      if (read.grantRows.length > 0) await ctx.output.grants(read.grantRows);
      if (read.problems.length > 0) ctx.accountFailed(account.account_id, read.problems.join("; "));
    }
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else if (error instanceof SiteChanged) ctx.status("site_changed", { reason: error.message });
    else throw error;
  }
});
