// SPDX-License-Identifier: AGPL-3.0-or-later
// ubank (Australia): ubank's own accounts and balances from the web app's
// /app/v1 API, transactions from its /api one, 500 a page. Both take the one
// session key the app keeps in sessionStorage (`ib-session-store`): sent as
// x-xsrf-token on /app/v1 and as a Bearer token on /api, with the device ids
// the app keeps in localStorage. Ported from content/ubank.js (ADR-1003).

const SOURCE = "ubank";
const BANK = "ubank";
const API_VERSION = "37";
// History start when the runner knows no last import. Not the account's
// openDate: ubank reports its 2022 platform migration there, while the API
// serves older history.
const HISTORY_START = "2008-01-01";
const MAX_PAGES = 200; // x 500 rows: far beyond any real account
const KINDS = { TRANSACTION: "chequing", SAVINGS: "savings", TERM_DEPOSIT: "savings", HOME_LOAN: "loan" };

class SignedOut extends Error {}
class SiteChanged extends Error {}

const day = (date) => date.toISOString().slice(0, 10);

/** The day after `ymd`: ubank works in Australian time, ahead of UTC. */
function dayAfter(ymd) {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return day(date);
}

/** A request id in the form the app sends (a version 4 UUID). */
function requestId() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r % 4) + 8).toString(16);
  });
}

/** Cents of a decimal amount, or null when it isn't one. */
function cents(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) : null;
}

const money = (c) => (c / 100).toFixed(2);

async function session(ctx) {
  let key = null;
  try {
    const store = JSON.parse((await ctx.storage.get("ib-session-store")) ?? "null");
    key = store?.key ?? null;
  } catch {
    // not JSON: no session
  }
  if (!key) return null;
  return {
    key,
    device: (await ctx.storage.get("device-id")) ?? "",
    hardware: (await ctx.storage.get("tmp-hardware-id")) ?? "",
  };
}

/** GET `path` of www.ubank.com.au as the app sends it; answers its JSON. */
async function api(ctx, auth, path, kind) {
  const headers = {
    accept: "application/json",
    "x-request-id": requestId(),
    "x-device-id": auth.device,
    "x-hardware-id": auth.hardware,
    "x-api-version": API_VERSION,
    "x-request-context": "/",
  };
  if (kind === "api") headers.authorization = `Bearer ${auth.key}`;
  else headers["x-xsrf-token"] = auth.key;
  const response = await ctx.fetch(`https://www.ubank.com.au${path}`, { headers });
  if (response.status === 401 || response.status === 403) throw new SignedOut("ubank refused the session");
  const text = response.text();
  if (!response.ok) {
    if ([400, 406, 426].includes(response.status) && /version/i.test(text)) {
      throw new SiteChanged(`ubank no longer takes API version ${API_VERSION}`);
    }
    throw new Error(`${path.split("?")[0]} answered ${response.status}`);
  }
  if (/^\s*</.test(text)) throw new SignedOut("ubank answered with its sign-in page");
  return JSON.parse(text);
}

/**
 * The account's transactions from `from`, through ubank's page tokens, and
 * why its history may be incomplete (a repeated page, the page cap).
 */
async function history(ctx, auth, account, from, to) {
  const base = `/api/transactions/accounts/${encodeURIComponent(account.account_id)}/transactions?fromDate=${from}&toDate=${to}&limit=500`;
  const rows = [];
  const ids = new Set();
  const tokens = new Set();
  const problems = [];
  let token = "";
  let running = "";
  let page = 0;
  do {
    page += 1;
    ctx.progress({ message: `${account.name}, page ${page}`, account_id: account.account_id });
    const next = token
      ? `&paginationToken=${encodeURIComponent(token)}&nextPageRunningBalance=${encodeURIComponent(running)}`
      : "";
    const data = await api(ctx, auth, base + next, "api");
    for (const row of data.transactions ?? []) {
      if (ids.has(row.id)) continue;
      ids.add(row.id);
      rows.push(row);
    }
    if (token) tokens.add(token);
    token = data.nextPageId ?? "";
    running = data.nextPageRunningBalance == null ? "" : String(data.nextPageRunningBalance);
    if (tokens.has(token)) {
      problems.push("ubank repeated a page of its history, so the rest of it wasn't read");
      break;
    }
  } while (token && page < MAX_PAGES);
  if (token && page >= MAX_PAGES && problems.length === 0) problems.push(`its history is longer than ${MAX_PAGES} pages; the rest wasn't read`);
  return { rows, problems };
}

/**
 * What the person would call a transaction: ubank's short description (the
 * merchant or payer, as its app shows it) before its long one, which carries
 * the raw card or transfer details: line breaks, sometimes written as a
 * literal `\\n`, `|`-separated fields and padding spaces.
 */
function describe(row) {
  const text = row.shortDescription || row.description || row.longDescription || "";
  return String(text)
    .replace(/\\n|\r?\n/g, " ")
    .split("|")
    .filter((part) => part.trim() !== "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function record(account, row, amount) {
  return {
    canonical_id: `ubank_${row.id}`,
    date: String(row.posted ?? "").slice(0, 10),
    account_id: account.account_id,
    activity_type: row.type ?? "",
    sub_type: row.debitOrCredit ?? null,
    amount: money(amount),
    currency: row.value?.currency ?? account.currency,
    status: row.completed ? "posted" : "pending",
    description: describe(row),
    institution_name: BANK,
    source: SOURCE,
  };
}

defineAdapter(async (ctx) => {
  const auth = await session(ctx);
  if (auth === null) {
    ctx.status("signed_out", { reason: "the ubank page holds no session" });
    return;
  }
  const today = day(new Date());
  const from = ctx.since ?? HISTORY_START;
  const to = dayAfter(today);
  try {
    const data = await api(ctx, auth, "/app/v1/accounts?externalRefresh=false&refresh=false&type=all", "app");
    // ubank's own accounts only: connected accounts are other banks', whose
    // own adapters are the source of truth.
    const listed = (data.linkedBanks ?? []).filter((b) => b.type === "internal").flatMap((b) => b.accounts ?? []);
    const accounts = listed.map((a) => ({
      account_id: a.id,
      institution_name: BANK,
      source: SOURCE,
      name: `${a.nickname || a.type || "Account"} ${String(a.number ?? "").slice(-4)}`.trim(),
      currency: a.balance?.currency ?? "AUD",
      kind: KINDS[a.type] ?? "other",
    }));
    await ctx.output.accounts(accounts);
    const balances = listed.flatMap((a, i) => (typeof a.balance?.current === "number"
      ? [{
        institution_name: BANK,
        account_id: accounts[i].account_id,
        source: SOURCE,
        date: today,
        amount: money(Math.round(a.balance.current * 100)),
        currency: accounts[i].currency,
      }]
      : []));
    if (balances.length > 0) await ctx.output.balances(balances);

    for (const [done, account] of accounts.entries()) {
      ctx.progress({ done, total: accounts.length });
      let read;
      try {
        read = await history(ctx, auth, account, from, to);
      } catch (error) {
        if (error instanceof SignedOut || error instanceof SiteChanged) throw error;
        ctx.accountFailed(account.account_id, error.message);
        continue;
      }
      const { problems } = read;
      const records = [];
      let unpriced = 0;
      for (const row of read.rows) {
        const amount = cents(row.value?.amount);
        if (amount === null) {
          unpriced += 1;
          continue;
        }
        const kept = record(account, row, amount);
        if (kept.date >= from) records.push(kept);
      }
      if (unpriced > 0) problems.push(`${unpriced === 1 ? "a transaction" : `${unpriced} transactions`} without an amount, left out`);
      if (records.length > 0) await ctx.output.transactions(records);
      ctx.log(`${account.name}: ${records.length} transactions from ${from}`);
      // History that doesn't add up fails the account (ADR-1003 decision 5).
      if (problems.length > 0) ctx.accountFailed(account.account_id, problems.join("; "));
    }
    ctx.progress({ done: accounts.length, total: accounts.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else if (error instanceof SiteChanged) ctx.status("site_changed", { reason: error.message });
    else throw error;
  }
});
