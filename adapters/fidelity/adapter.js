// SPDX-License-Identifier: AGPL-3.0-or-later
// Fidelity NetBenefits (worldwide stock plan services): the stock plan
// account, its complete brokerage activity (the source of truth; the RSU
// history only gives each vest its fair market value and tranche), its
// holdings and cash, and its grants' tranches. The plan and grants come from
// two POSTs whose path holds the person's client id, declared with a
// `{client}` placeholder (ADR-1009); the id is read from the page (page code:
// the stock plan pages link it). Ported from the extension's
// content/fidelity.js (ADR-1003), the rows as the equity design maps them
// (ADR-1003 X-3c, decision 6), but the core money-market fund: it is the
// account's cash (amended 2026-11-29). Fidelity's core balance is the core
// fund's value, and the activity's cash (sales, tax, wires) settles in it
// with no buy of its units, so its dividends are interest on the cash, its
// reinvestments and a switch between sweep funds move no money, and it is
// no position: the core balance is the balance's amount, with the other
// holdings as its positions. Cash the activity doesn't explain isn't
// invented.

/* global document, setTimeout -- page code only: fidelityClient runs in the page (ctx.page.run) */

const ORIGIN = "https://netbenefitsww.fidelity.com";
const INSTITUTION = "Fidelity";
const SOURCE = "fidelity";
const CURRENCY = "USD";
/** No history is read from before this year, nor from before the first grant's. */
const FIRST_YEAR = 2015;
/** Fidelity's money-market sweep funds: the account's core position, its cash. */
const MMF = /^(FYIXX|FDRXX|SPAXX|FZFXX|FDLXX)$/;
const NO_CLIENT = "open the NetBenefits stock plan summary page, so your plan can be found, then run again";
/** The page's links, looked for every tenth of a second for as long as a page load may take (30 s). */
const CLIENT_STEP_MS = 100;
const CLIENT_TRIES = 300;

class SignedOut extends Error {}

/**
 * In the page: the client id the stock plan pages link (`?client=`, or
 * `employer=`), or null. The page's app may draw those links after the page
 * loaded (the run's tab is a fresh load of the person's page): looked for
 * every `step` ms, `tries` times at most.
 */
function fidelityClient(tries, step) {
  const read = () => {
    const html = (document.documentElement && document.documentElement.outerHTML) || "";
    const found = html.match(/[?&;]client=(\d{6,})/) || html.match(/employer=(\d{6,})/);
    return found ? found[1] : null;
  };
  return new Promise((resolve) => {
    let looks = 0;
    const look = () => {
      const client = read();
      if (client !== null || looks >= tries) resolve(client);
      else {
        looks += 1;
        setTimeout(look, step);
      }
    };
    look();
  });
}

const day = (s) => String(s ?? "").slice(0, 10);
const num = (v) => Number(String(v ?? "").replace(/[$,\s]/g, "")) || 0;
const cents = (n) => Math.round(n * 100);
const money = (n) => (cents(n) / 100).toFixed(2);
const units = (n) => Math.abs(Number(n)).toFixed(4);
const last4 = (s) => String(s ?? "").replace(/[^A-Za-z0-9]/g, "").slice(-4);
const slug = (t) => String(t ?? "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
const ymd = (d) => d.toISOString().slice(0, 10);
function addDays(s, n) {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
}
const gap = (a, b) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 864e5;
/** The RSU history's dates are epoch seconds (or milliseconds), or days. */
const epochDay = (n) => (/^\d{9,13}$/.test(String(n)) ? ymd(new Date(Number(n) * (String(n).length <= 10 ? 1000 : 1))) : day(n));
const symOf = (x) => (x.symbol && typeof x.symbol === "object" ? x.symbol.symbol || x.symbol.value || "" : x.symbol || "");

/**
 * The account's id in outputs: never its full number, but its last four
 * characters and a checksum of it, the same on every run. Not a secret: the
 * checksum is unkeyed and 32 bits, so the number can be found again by
 * trying those of its shape (ADR-1003).
 */
function accountId(number) {
  let hash = 0x811c9dc5;
  for (const ch of String(number)) hash = Math.imul(hash ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return `${last4(number)}-${hash.toString(16).padStart(8, "0")}`;
}

async function json(ctx, path, { body, headers = {} } = {}) {
  const response = await ctx.fetch(`${ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body }),
  });
  if (response.status === 401 || response.status === 403) throw new SignedOut("NetBenefits refused the session: sign in again");
  const text = response.text();
  if (/^\s*</.test(text)) throw new SignedOut("NetBenefits answered with its sign-in page");
  if (!response.ok) throw new Error(`${path.split("?")[0]} answered ${response.status}`);
  return JSON.parse(text);
}

/** The brokerage activity of the years from `first`, oldest first (a year a request: the API's limit). */
async function activity(ctx, client, first, today) {
  const rows = [];
  for (let y = first; y <= Number(today.slice(0, 4)); y += 1) {
    ctx.progress({ message: `Activity of ${y}` });
    const to = y === Number(today.slice(0, 4)) ? today : `${y}-12-31`;
    const j = await json(ctx, `/mybenefitsww/spshistoryservices/activities/transactions?clientId=${client}&fromDate=${y}-01-01&toDate=${to}`);
    rows.push(...(j.transactionList ?? []));
  }
  return rows.map((x, i) => ({ x, i, date: day(x.transactionDate) })).sort((a, b) => a.date.localeCompare(b.date) || a.i - b.i).map((r) => r.x);
}

/** The RSU history's vests (their fair market value and tranche), in half years from `first`. */
async function rsuHistory(ctx, account, planId, first, today) {
  const token = await json(ctx, "/mybenefitsww/stockplans/api/txntoken");
  const headers = { txntoken: token.txnTokenValue, "x-requested-with": "XMLHttpRequest" };
  // Each vest once: by its distribution and its grant (one distribution can
  // release shares of two grants), as the history's windows overlap.
  const out = new Map();
  const add = (j) => {
    for (const t of j?.data?.transactions ?? []) out.set(`${t.distributionId}|${t.grantId}|${t.transactionDate}`, t);
  };
  const base = `/mybenefitsww/stockplans/api/account/${encodeURIComponent(account)}/transactions/view`;
  // The latest vests come with empty dates; a window ending today is refused.
  add(await json(ctx, `${base}?fromDate=&toDate=&planId=${encodeURIComponent(planId)}`, { headers }));
  const yesterday = addDays(today, -1);
  for (let y = first; y <= Number(yesterday.slice(0, 4)); y += 1) {
    for (const [from, to] of [[`${y}-01-01`, `${y}-06-30`], [`${y}-07-01`, `${y}-12-31`]]) {
      if (from > yesterday) continue;
      add(await json(ctx, `${base}?fromDate=${from}&toDate=${to < yesterday ? to : yesterday}&planId=${encodeURIComponent(planId)}`, { headers }));
    }
  }
  return [...out.values()].map((t) => ({ date: epochDay(t.transactionDate), grant: String(t.grantId ?? ""), tranche: String(t.distributionId ?? ""), qty: num(t.originalQuantity), fmv: num(t.fmvPrice), used: false }));
}

/** A grant's id in the grants file: the employer's grant number, else Fidelity's id. */
const grantKey = (g) => String(g.employerGrantId || g.grantId || "");

/**
 * The grant of RSU history vest `m`, as the grants file names it: the plan's
 * grant holding its distribution (of those, the one whose number the history
 * names when two hold it), else the grant number in the history's own name.
 */
function grantOfVest(m, grantList) {
  const own = (/(R[A-Z]\d+)/.exec(m.grant) ?? [null, m.grant])[1];
  const holding = grantList.filter((g) => (g.distributions ?? []).some((t) => String(t.distributionId) === m.tranche));
  if (holding.length === 1) return grantKey(holding[0]);
  const hit = holding.find((g) => m.grant.includes(grantKey(g)));
  return hit ? grantKey(hit) : own;
}

/**
 * A vest's tranche for the investment file: `grant_id:tranche_id` when its
 * grant is one of the grants file's (`known`), else the tranche alone, for
 * Il Conto to match by its units.
 */
const trancheOf = (grant, tranche, known) => (tranche ? (known.has(grant) ? `${grant}:${tranche}` : tranche) : null);

/** What a tranche's status is, in the grants import's words. */
function statusOf(status) {
  const known = { DISTRIBUTED: "released", PENDING: "unvested", VESTED: "vested", FORFEITED: "forfeited", CANCELLED: "cancelled", CANCELED: "cancelled", EXPIRED: "expired" };
  return known[String(status).toUpperCase()] ?? String(status).toLowerCase();
}

async function readAccount(ctx, s, account, since, today) {
  const problems = [];
  const investments = [];
  const transactions = [];
  const plans = await json(ctx, `/mybenefitsww/spsplanservices/stockplans/relationships/clients/${s.client}/plans`, {
    body: {
      planTypeIds: s.planTypes,
      exercisablePlanTypeIds: [],
      userDetails: { brokerageAccount: { accountNumber: s.account, authorizedAccount: false }, filActivated: false, participantType: s.participantType },
    },
  });
  if (!Array.isArray(plans.plans)) problems.push("its grants weren't given");
  const grantList = (plans.plans ?? []).flatMap((p) => p.grants ?? []);
  const tranches = grantList.flatMap((g) => (g.distributions ?? []).map((t) => ({ g, t, date: day(t.vestingDate), qty: num(t.vestingQuantity), used: false })));
  const known = new Set(grantList.map(grantKey));
  // A vest is never older than its grant: no year before the first grant's is read.
  const granted = grantList.map((g) => Number(day(g.grantDate).slice(0, 4))).filter((y) => y >= FIRST_YEAR);
  const first = granted.length > 0 ? Math.min(...granted) : FIRST_YEAR;

  const positions = (await json(ctx, "/mybenefitsww/spsaccounts/api/position")).position ?? [];
  const names = new Map(positions.map((p) => [p.symbolValue, p.secDesc || p.symbolValue]));
  const nameOf = (sym) => names.get(sym) || sym;
  const security = (sym) => ({ symbol: sym, name: nameOf(sym) });
  const act = await activity(ctx, s.client, first, today);
  ctx.progress({ message: "RSU vests" });
  const planId = s.planTypes[0]?.planIds?.[0] ?? "";
  const rsu = await rsuHistory(ctx, s.account, planId, first, today);
  const balance = await json(ctx, "/mybenefitsww/spsaccounts/api/account-balance");
  const core = num(balance.assetCurrencyBalance?.coreBalance?.value);

  // Each vest's FMV from the RSU history; one it misses takes the FMV of a
  // vest on the same day (the same stock, the same price).
  const vestFmv = new Map();
  for (const x of act) {
    if (!/^YOU BOUGHT RSU/i.test(String(x.transactionType ?? ""))) continue;
    const [d, q] = [day(x.transactionDate), num(x.quantity)];
    const m = rsu.filter((r) => !r.used && Math.abs(r.qty - q) < 1e-6 && gap(r.date, d) <= 5).sort((a, b) => gap(a.date, d) - gap(b.date, d))[0];
    if (m) m.used = true;
    vestFmv.set(x, m ?? null);
  }
  const sameDay = (d) => [...vestFmv].find(([x, m]) => m && gap(day(x.transactionDate), d) <= 1)?.[1].fmv ?? 0;
  const seen = {};
  // The content script's ids, so what its files imported is found again.
  const digits = String(s.account).replace(/\D/g, "").slice(-4);
  const id = (d, type, sym, q, amt) => {
    const k = `fi_${digits}_${d.replace(/-/g, "")}_${slug(type)}_${sym}_${Math.round(Math.abs(q) * 1e4)}_${cents(amt)}`;
    seen[k] = (seen[k] || 0) + 1;
    return seen[k] > 1 ? `${k}_${seen[k]}` : k;
  };
  // The US non-resident tax on dividends, per date and fund.
  const nrTax = new Map();
  for (const x of act) {
    if (/NON-RESIDENT TAX/i.test(String(x.transactionType || x.description || ""))) {
      const k = `${day(x.transactionDate)}|${symOf(x)}`;
      nrTax.set(k, [...(nrTax.get(k) ?? []), x]);
    }
  }
  const dividends = new Set(act.filter((x) => /^DIVIDEND RECEIVED/i.test(String(x.transactionType ?? ""))).map((x) => `${day(x.transactionDate)}|${symOf(x)}`));
  const held = new Map();
  const hold = (sym, q) => held.set(sym, (held.get(sym) ?? 0) + q);

  for (const x of act) {
    const type = String(x.transactionType || x.description || "").trim();
    const d = day(x.transactionDate);
    const sym = symOf(x);
    const q = num(x.quantity);
    const net = num(x.netAmount);
    const detail = x.transactionDetail ?? {};
    const price = num(detail.pricePerShare);
    const fee = num(detail.fees || detail.fee || detail.dealingFee);
    // `key` is the content script's id: its word for the row, its symbol (none
    // for cash), its units and its amount.
    const row = (kind, amount, description, key) => ({
      canonical_id: id(d, ...key),
      date: d,
      account_id: account.account_id,
      activity_type: kind,
      amount,
      currency: CURRENCY,
      status: "posted",
      description,
      institution_name: INSTITUTION,
      source: SOURCE,
      registered_type: "none",
    });
    const line = (kind, rest) => ({ kind, security: security(sym), ...rest });
    // A cash row of no money is no movement (Il Conto refuses it: zero_amount).
    const cash = (kind, amount, description, key) => {
      if (cents(net)) transactions.push(row(kind, amount, description, key));
    };

    if (/^YOU BOUGHT RSU/i.test(type)) {
      // A vest: the gross units at the fair market value, with its tranche.
      const m = vestFmv.get(x);
      const fmv = m ? m.fmv : sameDay(d);
      hold(sym, q);
      // Without a cost Il Conto refuses a transfer in: left out, and said.
      if (!fmv) {
        problems.push(`its vest of ${d} has no fair market value in the RSU history, left out`);
        continue;
      }
      // Its tranche in the plan: the same units within five days, nearest
      // first, of the grant the RSU history names when two grants share a
      // distribution (one distribution can release shares of two grants).
      const named = m ? grantOfVest(m, grantList) : "";
      const tr = tranches.filter((t) => !t.used && Math.abs(t.qty - q) < 1e-6 && gap(t.date, d) <= 5)
        .sort((a, b) => Number(grantKey(b.g) === named) - Number(grantKey(a.g) === named) || gap(a.date, d) - gap(b.date, d))[0];
      if (tr) tr.used = true;
      const grant = tr ? grantKey(tr.g) : named;
      const tranche = tr ? String(tr.t.distributionId) : m ? m.tranche : "";
      investments.push({
        // What the units cost: their value at the vest (a transfer in moves no cash).
        ...row("transfer_in", money(q * fmv), `RSU vest${grant ? `, grant ${grant}` : ""}${m ? "" : "; FMV from the same day's vest"}`, ["vest", sym, q, 0]),
        // The tranche as `grant_id:tranche_id` (Il Conto's tranche role takes
        // it): Fidelity's distribution id is per grant, not per account.
        investment: line("transfer_in", { quantity: units(q), price: fmv.toFixed(4), tranche: trancheOf(grant, tranche, known) }),
      });
    } else if (/^YOU SOLD/i.test(type)) {
      const qty = Math.abs(q);
      // A sale of no units is no trade Il Conto takes: left out, and said.
      if (!qty) {
        problems.push(`its sale of ${d} has no units, left out`);
        continue;
      }
      investments.push({
        ...row("sell", money(Math.abs(net)), /VSP/i.test(type) ? "sold at vest to cover tax" : `Sell ${nameOf(sym)}`, ["sell", sym, qty, net]),
        investment: line("sell", { quantity: units(qty), price: (price || Math.abs(net) / qty).toFixed(4), fee: fee ? money(fee) : null }),
      });
      hold(sym, -qty);
    } else if (/^JOURNALED .*TAX/i.test(type)) {
      cash("cash_withdrawal", money(-Math.abs(net)), /federal/i.test(type) ? "tax withheld at vest (CA federal)" : "tax withheld at vest (local)", ["tax", "", 0, net]);
    } else if (/^WIRE TRANS FROM|^DEPOSIT|^EFT FROM/i.test(type)) {
      cash("cash_deposit", money(Math.abs(net)), "Deposit", ["deposit", "", 0, net]);
    } else if (/^WIRE TRANS TO|^DISBURSEMENT|^EFT TO|^WITHDRAWAL/i.test(type)) {
      cash("cash_withdrawal", money(-Math.abs(net)), "Withdrawal", ["withdrawal", "", 0, net]);
    } else if (MMF.test(sym) && /^(REINVESTMENT|TRANSFERRED|EXCHANGED)/i.test(type)) {
      // The core fund is the cash: its reinvested dividends and the switch
      // between sweep funds move no money (as a buy, Il Conto's cash fell
      // by the reinvested total; as a sell, the switch sold more units than
      // the reinvestments had bought and was refused).
    } else if (/^DIVIDEND RECEIVED/i.test(type)) {
      // Its US non-resident tax (net of the adjustments that match it)
      // folded into its withholding. The core fund's is interest on the
      // cash, with no security (the content script's id: "interest").
      const wh = -(nrTax.get(`${d}|${sym}`) ?? []).reduce((t, r) => t + num(r.netAmount), 0);
      const core = MMF.test(sym);
      investments.push({
        ...row(core ? "interest" : "dividend", money(net - wh), core ? `Interest from the core money market fund ${sym}` : `Dividend of ${nameOf(sym)}`, [core ? "interest" : "dividend", sym, 0, net]),
        investment: core ? { kind: "interest", withholding: cents(wh) ? money(wh) : null } : line("dividend", { withholding: cents(wh) ? money(wh) : null }),
      });
    } else if (/NON-RESIDENT TAX/i.test(type)) {
      // Folded into its dividend's withholding; one with no dividend to
      // match is a refund (or a charge) of that tax, the core fund's on
      // the cash (no security); one of no money is nothing.
      if (!dividends.has(`${d}|${sym}`) && cents(net)) {
        const key = ["taxadj", sym, 0, net];
        if (net > 0) {
          const refund = { kind: "tax_refund", ...(MMF.test(sym) ? {} : { security: security(sym) }) };
          investments.push({ ...row("cash_tax_refund", money(net), "US withholding adjustment", key), investment: refund });
        } else transactions.push(row("cash_withdrawal", money(net), "US withholding adjustment", key));
      }
    } else if (/^REINVESTMENT/i.test(type)) {
      // A reinvested dividend of a security: a buy of its units, at the
      // price, else at what it cost per unit (one of no units is left out).
      const qty = Math.abs(q);
      if (!qty) {
        problems.push(`its reinvestment of ${d} has no units, left out`);
        continue;
      }
      const at = price || Math.abs(net) / qty;
      investments.push({
        ...row("buy", money(-Math.abs(net || qty * at)), `Reinvestment in ${nameOf(sym)}`, ["reinvest", sym, q, net]),
        investment: line("buy", { quantity: units(q), price: at.toFixed(4) }),
      });
      hold(sym, q);
    } else {
      problems.push(`a kind of activity it doesn't know (${type.replace(/\d+/g, "#")}), left out`);
    }
  }

  // What it holds today: a units check, and the balance (the core balance
  // as its amount, the holdings but the core fund as its positions).
  const listed = new Map(positions.map((p) => [p.symbolValue, p]));
  for (const sym of new Set([...held.keys(), ...listed.keys()])) {
    if (MMF.test(sym)) continue;
    if (Math.abs((held.get(sym) ?? 0) - num(listed.get(sym)?.quantity)) > 0.0005) {
      problems.push(`the units of ${sym} it holds don't match its activity: some history may be missing`);
    }
  }
  const balanceRecord = {
    institution_name: INSTITUTION,
    account_id: account.account_id,
    source: SOURCE,
    date: today,
    amount: money(core),
    currency: CURRENCY,
    registered_type: "none",
    positions: positions.filter((p) => !MMF.test(p.symbolValue)).map((p) => {
      const b = p.assetPositionBalance ?? {};
      return {
        security: security(p.symbolValue),
        quantity: units(num(p.quantity)),
        price: b.closingPrice ? num(b.closingPrice.value).toFixed(4) : null,
        value: b.closingMktValue ? money(num(b.closingMktValue.value)) : null,
      };
    }),
  };

  // Its grants' tranches, but those released before this account's history
  // (vested elsewhere before the plan moved here).
  const opened = act.length > 0 ? day(act[0].transactionDate) : today;
  const symbol = s.quote.symbol || "AMZN";
  const grantRows = [];
  for (const g of grantList) {
    for (const t of g.distributions ?? []) {
      const status = statusOf(t.status);
      if (status === "released" && day(t.vestingDate) < addDays(opened, -15)) continue;
      const vested = status === "released" || status === "vested";
      grantRows.push({
        grant_id: grantKey(g),
        tranche_id: String(t.distributionId),
        account_id: account.account_id,
        institution_name: INSTITUTION,
        plan_type: /option/i.test(g.grantType) ? "option" : /psu/i.test(g.grantType) ? "psu" : "rsu",
        grant_date: day(g.grantDate),
        security_name: nameOf(symbol),
        symbol,
        isin: null,
        vest_date: day(t.vestingDate),
        units: String(num(t.vestingQuantity)),
        status,
        vested_units: vested ? String(num(t.vestingQuantity)) : null,
        strike: null,
        currency: CURRENCY,
        grant_fmv: num(g.grantPrice) ? String(num(g.grantPrice)) : null,
        memo: `Fidelity grant ${g.grantId}`,
      });
    }
  }
  const after = (r) => since === undefined || r.date >= since;
  ctx.log(`${act.length} activity rows, ${grantRows.length} tranches (${grantRows.filter((r) => r.status === "unvested").length} to come)`);
  return { investments: investments.filter(after), transactions: transactions.filter(after), balance: balanceRecord, grantRows, problems };
}

defineAdapter(async (ctx) => {
  try {
    const client = await ctx.page.run(fidelityClient, CLIENT_TRIES, CLIENT_STEP_MS);
    if (typeof client !== "string") {
      ctx.status("failed", { reason: NO_CLIENT });
      return;
    }
    const g = await json(ctx, `/mybenefitsww/spsplanservices/stockplans/relationships/clients/${client}/grant-summary`, {
      body: { includeBalances: true, requestAwardDetails: true },
    });
    const number = g.accounts?.[0]?.accountNumber;
    if (!number) throw new SignedOut("NetBenefits gave no stock plan account: sign in again");
    const s = { client, account: number, planTypes: g.fvaPlanIdTypes ?? [], participantType: g.participantType ?? "", quote: g.stockQuote ?? {} };
    const account = {
      account_id: accountId(number),
      institution_name: INSTITUTION,
      source: SOURCE,
      name: `Fidelity Stock Plan …${last4(number)}`,
      currency: CURRENCY,
      kind: "investment",
    };
    await ctx.output.accounts([account]);
    const today = new Date().toISOString().slice(0, 10);
    let read;
    try {
      read = await readAccount(ctx, s, account, ctx.since, today);
    } catch (error) {
      if (error instanceof SignedOut || error?.name === "Refused") throw error;
      ctx.accountFailed(account.account_id, error.message);
      return;
    }
    if (read.investments.length > 0) await ctx.output.investments(read.investments);
    if (read.transactions.length > 0) await ctx.output.transactions(read.transactions);
    await ctx.output.balances([read.balance]);
    if (read.grantRows.length > 0) await ctx.output.grants(read.grantRows);
    if (read.problems.length > 0) ctx.accountFailed(account.account_id, read.problems.join("; "));
  } catch (error) {
    if (!(error instanceof SignedOut)) throw error;
    ctx.status("signed_out", { reason: error.message });
  }
});
