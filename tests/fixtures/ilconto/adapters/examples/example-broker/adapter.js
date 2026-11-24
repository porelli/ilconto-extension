// SPDX-License-Identifier: MIT OR Apache-2.0
// Example Broker (synthetic, broker.example): accounts from its portfolio
// page, investment activity from its activity pages (paged by a "next"
// link), holdings and cash from its positions API, and an employer's
// equity plan's grants, one row per vesting tranche, from its equity API.
// It reads the page's "as of" date in the page's own context (page_script),
// as an adapter does for values a page holds in memory. A starting point
// for a broker's adapter (ADR-0987).

const SOURCE = "example.example-broker";
const BROKER = "Example Broker";
const ACCOUNT_KINDS = { "Margin Loan": "loan" };
const KINDS = {
  Dividend: "dividend",
  Bought: "buy",
  Sold: "sell",
  Interest: "interest",
  Fee: "fee",
  Split: "split",
  "Transfer in": "transfer_in",
};

const cells = (row) =>
  Object.fromEntries([...row.querySelectorAll("td")].map((td) => [td.className, td]));
const plain = (text) => text.trim().replaceAll(",", "") || null;
const parse = (html) => new DOMParser().parseFromString(html, "text/html");

/** One activity row as an import record: cash, or what it did to a holding. */
function entry(account, row) {
  const c = cells(row);
  const kind = c.activity.textContent.trim();
  const symbol = c.symbol.textContent.trim();
  const base = {
    canonical_id: row.getAttribute("data-ref"),
    date: c.date.textContent.trim(),
    account_id: account.account_id,
    activity_type: kind.toLowerCase(),
    amount: plain(c.amount.textContent) ?? "0",
    currency: account.currency,
    status: "posted",
    description: c.description.textContent.trim(),
    institution_name: BROKER,
    source: SOURCE,
  };
  if (kind === "Contribution") return { output: "transactions", record: base };
  const line = KINDS[kind];
  if (line === undefined) return null;
  const investment = {
    kind: line,
    security: symbol ? { symbol, name: c.symbol.getAttribute("title") } : null,
    quantity: plain(c.quantity.textContent),
    price: plain(c.price.textContent),
    fee: plain(c.commission.textContent),
    withholding: plain(c.withheld.textContent),
  };
  const split = /(\d+)-for-(\d+)/.exec(base.description);
  if (line === "split") investment.split = { new_units: split[1], old_units: split[2] };
  return { output: "investments", record: { ...base, investment } };
}

async function activity(ctx, account, href) {
  const out = { transactions: [], investments: [] };
  let skipped = 0;
  let next = new URL(href, "https://broker.example/").href;
  for (let page = 0; next && page < 20; page += 1) {
    const doc = parse((await ctx.fetch(next)).text());
    if (doc.querySelector("table.activity") === null) return "its activity table is gone";
    for (const row of doc.querySelectorAll("table.activity tbody tr.entry")) {
      const read = entry(account, row);
      if (read === null) skipped += 1;
      else out[read.output].push(read.record);
    }
    const link = doc.querySelector("a.next")?.getAttribute("href");
    next = link ? new URL(link, next).href : null;
  }
  if (skipped > 0)
    ctx.log(`skipped ${skipped} activity row${skipped === 1 ? "" : "s"} of a kind it can't read`);
  if (out.transactions.length > 0) await ctx.output.transactions(out.transactions);
  if (out.investments.length > 0) await ctx.output.investments(out.investments);
  return null;
}

async function holdings(ctx, account) {
  const response = await ctx.fetch(
    `https://broker.example/api/accounts/${account.account_id}/positions`,
  );
  if (!response.ok) return `its positions answered ${response.status}`;
  const body = response.json();
  await ctx.output.balances({
    institution_name: BROKER,
    account_id: account.account_id,
    source: SOURCE,
    date: body.asOf,
    amount: body.cash.amount.toFixed(2),
    currency: body.cash.currency,
    positions: body.positions.map((p) => ({
      security: { symbol: p.symbol, isin: p.isin, name: p.name },
      quantity: String(p.units),
      price: p.price.toFixed(4),
      value: p.marketValue.toFixed(2),
    })),
  });
  return null;
}

const PLAN_TYPES = { RSU: "rsu", PSU: "psu", OPTION: "option", SAR: "sar", ESPP: "espp" };

/** The equity plan's account, and its grants' tranches as grants rows. */
async function equity(ctx) {
  const response = await ctx.fetch("https://broker.example/api/equity/grants");
  if (!response.ok) return null;
  const { plan, grants } = response.json();
  const account = {
    account_id: plan.account,
    institution_name: BROKER,
    source: SOURCE,
    name: plan.name,
    currency: plan.currency,
    kind: "investment",
  };
  const rows = grants.flatMap((grant) =>
    grant.tranches.map((tranche) => ({
      grant_id: grant.number,
      tranche_id: tranche.id,
      account_id: plan.account,
      institution_name: BROKER,
      plan_type: PLAN_TYPES[grant.type] ?? "other",
      symbol: grant.security.symbol,
      isin: grant.security.isin,
      security_name: grant.security.name,
      grant_date: grant.granted,
      grant_fmv: grant.fmv,
      vest_date: tranche.vests,
      units: tranche.units,
      vested_units: tranche.vested,
      status: tranche.status.toLowerCase(),
      currency: plan.currency,
    })),
  );
  return { account, rows };
}

defineAdapter(async (ctx) => {
  const asOf = await ctx.page.run(
    () => document.querySelector("p.as-of time")?.getAttribute("datetime") ?? null,
  );
  if (asOf === null) {
    ctx.status("site_changed", { reason: "the portfolio page has no date" });
    return;
  }
  const doc = parse((await ctx.fetch("https://broker.example/portfolio")).text());
  const rows = [...doc.querySelectorAll("table.portfolio tbody tr.acct")];
  const accounts = rows.map((row) => ({
    account_id: row.getAttribute("data-acct"),
    institution_name: BROKER,
    source: SOURCE,
    name: row.querySelector("td.name").textContent.trim(),
    currency: row.querySelector("td.currency").textContent.trim(),
    kind: ACCOUNT_KINDS[row.getAttribute("data-type")] ?? "investment",
  }));
  const plan = await equity(ctx);
  await ctx.output.accounts(plan === null ? accounts : [...accounts, plan.account]);
  if (plan !== null) await ctx.output.grants(plan.rows);

  for (const [i, row] of rows.entries()) {
    const account = accounts[i];
    const link = row.querySelector("a.activity")?.getAttribute("href");
    if (link === undefined || link === null) {
      // A loan: its balance owed, from the portfolio page.
      await ctx.output.balances({
        institution_name: BROKER,
        account_id: account.account_id,
        source: SOURCE,
        date: asOf,
        amount: `-${plain(row.querySelector("td.value").textContent)}`,
        currency: account.currency,
      });
      continue;
    }
    const problem = (await activity(ctx, account, link)) ?? (await holdings(ctx, account));
    if (problem !== null) ctx.accountFailed(account.account_id, problem);
  }
});
