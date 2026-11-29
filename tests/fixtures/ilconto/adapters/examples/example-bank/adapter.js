// SPDX-License-Identifier: MIT OR Apache-2.0
// Example Bank (synthetic, bank.example): accounts and balances from its
// accounts page, transactions from its token API (the bearer the page keeps
// in localStorage), its card API (paged by cursor) and its GraphQL
// (a declared write that takes queries only), statements downloaded from
// its CDN, and the savings account's statement read whole from its page,
// line by line (ADR-1028). Its closed accounts page says which accounts
// are closed, and since when: Il Conto suggests closing them (ADR-1072).
// A starting point for a bank's adapter (ADR-0987).

const SOURCE = "example.example-bank";
const BANK = "Example Bank";
const KINDS = { chequing: "chequing", savings: "savings", "credit-card": "credit_card" };
const ACTIVITY = `query Activity($account: ID!, $from: Date!) {
  activity(account: $account, from: $from) { historyStart items { id date description amount } }
}`;

const text = (node, selector) => node.querySelector(selector)?.textContent.trim() ?? "";
const plain = (amount) => amount.replaceAll(",", "");
const record = (account, currency, id, date, description, amount, type) => ({
  canonical_id: id,
  date,
  account_id: account,
  activity_type: type,
  amount,
  currency,
  status: "posted",
  description,
  institution_name: BANK,
  source: SOURCE,
});

/** The first day of each month from `from` to `to` (`YYYY-MM-DD`). */
function months(from, to) {
  const out = [];
  let [year, month] = from.split("-").map(Number);
  const [lastYear, lastMonth] = to.split("-").map(Number);
  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    out.push(`${year}-${String(month).padStart(2, "0")}-01`);
    [year, month] = month === 12 ? [year + 1, 1] : [year, month + 1];
  }
  return out;
}

/** The last day of the month `YYYY-MM`. */
function monthEnd(month) {
  const [year, number] = month.split("-").map(Number);
  const day = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return `${month}-${String(day).padStart(2, "0")}`;
}

async function chequing(ctx, account, bearer) {
  const response = await ctx.fetch(
    `https://bank.example/api/v2/accounts/${account.account_id}/transactions`,
    {
      headers: { authorization: `Bearer ${bearer}` },
    },
  );
  if (response.status === 401) return "signed_out";
  if (!response.ok) return `its transactions answered ${response.status}`;
  const records = response
    .json()
    .transactions.map((t) =>
      record(
        account.account_id,
        account.currency,
        t.id,
        t.date,
        t.description,
        t.amount,
        t.type.toLowerCase(),
      ),
    );
  await ctx.output.transactions(records);
  return null;
}

async function card(ctx, account) {
  const records = [];
  let cursor = "";
  for (let page = 0; page < 20; page += 1) {
    const query = page === 0 ? "" : `?cursor=${encodeURIComponent(cursor)}`;
    const response = await ctx.fetch(
      `https://bank.example/api/cards/${account.account_id}/transactions${query}`,
    );
    if (!response.ok) return `its card API answered ${response.status}`;
    const body = response.json();
    for (const t of body.transactions) {
      const amount = t.type === "PURCHASE" ? `-${t.amount}` : t.amount;
      records.push(
        record(
          account.account_id,
          account.currency,
          t.id,
          t.postedDate,
          t.description,
          amount,
          t.type.toLowerCase(),
        ),
      );
    }
    if (body.nextCursor === null) break;
    cursor = body.nextCursor;
  }
  await ctx.output.transactions(records);
  return null;
}

async function savings(ctx, account, asOf) {
  const records = [];
  for (const from of months(ctx.since ?? asOf.slice(0, 8) + "01", asOf)) {
    const response = await ctx.fetch("https://bank.example/graphql", {
      method: "POST",
      body: { query: ACTIVITY, variables: { account: account.account_id, from } },
    });
    if (!response.ok) return `its activity answered ${response.status}`;
    for (const item of response.json().data.activity.items) {
      records.push(
        record(
          account.account_id,
          account.currency,
          item.id,
          item.date,
          item.description,
          item.amount,
          "activity",
        ),
      );
    }
  }
  await ctx.output.transactions(records);
  return null;
}

/** An account the bank shows activity for only as a page. */
async function activityPage(ctx, account) {
  const response = await ctx.fetch(`https://bank.example/accounts/${account.account_id}/activity`);
  const doc = new DOMParser().parseFromString(response.text(), "text/html");
  if (doc.querySelector("table.activity") === null) return "its activity table is gone";
  const records = [...doc.querySelectorAll("table.activity tbody tr.txn")].map((row) => {
    const [date, description, out, into] = [...row.querySelectorAll("td")].map((td) =>
      td.textContent.trim(),
    );
    const amount = out ? `-${plain(out)}` : plain(into);
    return record(
      account.account_id,
      account.currency,
      row.getAttribute("data-ref"),
      date,
      description,
      amount,
      "activity",
    );
  });
  if (records.length > 0) await ctx.output.transactions(records);
  return null;
}

async function statements(ctx, account) {
  const response = await ctx.fetch(
    `https://bank.example/accounts/${account.account_id}/statements`,
  );
  const doc = new DOMParser().parseFromString(response.text(), "text/html");
  const saved = [];
  for (const row of doc.querySelectorAll("tr.statement")) {
    const month = row.querySelector("time").getAttribute("datetime");
    const file = await ctx.download(row.querySelector("a.download").getAttribute("href"));
    saved.push({
      account_id: account.account_id,
      institution_name: BANK,
      source: SOURCE,
      file: file.id,
      period_start: `${month}-01`,
      period_end: monthEnd(month),
    });
  }
  await ctx.output.statements(saved);
}

/** The savings account's last statement, read whole from its page: its
 * lines and closing balance, reconciled line by line (ADR-1028). */
async function savingsStatement(ctx, account) {
  const response = await ctx.fetch(`https://bank.example/accounts/${account.account_id}/statement`);
  if (!response.ok) return;
  const doc = new DOMParser().parseFromString(response.text(), "text/html");
  const [start, end] = [...doc.querySelectorAll("p.period time")].map((t) =>
    t.getAttribute("datetime"),
  );
  const lines = [...doc.querySelectorAll("table.statement tbody tr.line")].map((row) => ({
    date: row.querySelector("time").getAttribute("datetime"),
    description: row.querySelectorAll("td")[1].textContent.trim(),
    amount: plain(text(row, "td.amount")),
    running_balance: plain(text(row, "td.balance")),
  }));
  if (lines.length === 0) return;
  await ctx.output.statements([
    {
      account_id: account.account_id,
      institution_name: BANK,
      source: SOURCE,
      period_start: start,
      period_end: end,
      closing_balance: plain(text(doc, "p.closing .amount")),
      currency: account.currency,
      lines,
    },
  ]);
}

defineAdapter(async (ctx) => {
  const session = await ctx.storage.get("eb_session");
  const bearer = session === null ? undefined : JSON.parse(session).access_token;
  if (bearer === undefined) {
    ctx.status("signed_out", { reason: "the page holds no session" });
    return;
  }

  const page = await ctx.fetch("https://bank.example/accounts");
  const doc = new DOMParser().parseFromString(page.text(), "text/html");
  const rows = [...doc.querySelectorAll("table.accounts tbody tr.account")];
  if (rows.length === 0) {
    ctx.status("site_changed", { reason: "the accounts table is gone" });
    return;
  }
  const asOf = doc.querySelector("p.as-of time").getAttribute("datetime");
  const accounts = rows.map((row) => ({
    account_id: row.getAttribute("data-id"),
    institution_name: BANK,
    source: SOURCE,
    name: text(row, "td.name"),
    currency: row.getAttribute("data-currency"),
    kind: KINDS[row.getAttribute("data-kind")] ?? "other",
  }));
  const closedPage = await ctx.fetch("https://bank.example/accounts/closed");
  const closedDoc = new DOMParser().parseFromString(closedPage.text(), "text/html");
  const closed = [...closedDoc.querySelectorAll("table.closed-accounts tbody tr.account")].map(
    (row) => ({
      account_id: row.getAttribute("data-id"),
      institution_name: BANK,
      source: SOURCE,
      name: text(row, "td.name"),
      currency: row.getAttribute("data-currency"),
      kind: KINDS[row.getAttribute("data-kind")] ?? "other",
      closed: true,
      closed_on: row.querySelector("td.closed time").getAttribute("datetime"),
    }),
  );
  await ctx.output.accounts([...accounts, ...closed]);
  await ctx.output.balances(
    rows.map((row, i) => {
      const balance = plain(text(row, "td.balance"));
      return {
        institution_name: BANK,
        account_id: accounts[i].account_id,
        source: SOURCE,
        date: asOf,
        amount: accounts[i].kind === "credit_card" ? `-${balance}` : balance,
        currency: accounts[i].currency,
      };
    }),
  );

  for (const [done, account] of accounts.entries()) {
    ctx.progress({ done, total: accounts.length });
    let problem;
    if (account.account_id === "chq-1001") problem = await chequing(ctx, account, bearer);
    else if (account.kind === "credit_card") problem = await card(ctx, account);
    else if (account.kind === "savings") problem = await savings(ctx, account, asOf);
    else problem = await activityPage(ctx, account);
    if (problem === "signed_out") {
      ctx.status("signed_out", { reason: "the bank refused the page's session" });
      return;
    }
    if (problem !== null) ctx.accountFailed(account.account_id, problem);
    else if (account.account_id === "chq-1001") await statements(ctx, account);
    else if (account.kind === "savings") await savingsStatement(ctx, account);
  }
  ctx.progress({ done: accounts.length, total: accounts.length });
});
