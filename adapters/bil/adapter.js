// SPDX-License-Identifier: AGPL-3.0-or-later
// BIL (Banque Internationale à Luxembourg): the accounts, balances and
// transactions BILnet's own web app reads from its API
// (api.bilnet.lu.bil.com/ms/...), 50 transactions a page, newest first.
// The API takes the access token of the page's OpenID session, which BILnet
// keeps in sessionStorage (oidc-client's `oidc.user:<authority>:<client>`)
// and renews every few minutes through BIL's token endpoint (the declared
// refresh): it is read again before each request, and a request refused
// once is tried again with the token read anew. A token already expired
// when the run starts ends it at once: the page renews it only once loaded
// again. The token is never kept, logged or output.

const SOURCE = "bil";
const BANK = "BIL";
const API = "https://api.bilnet.lu.bil.com/ms";
const SESSION_KEY = "oidc.user:https://external-sso-prd.bil.com/realms/customer:bilnet";
const ACCOUNT_TYPES = ["CASH", "SAVING", "INVEST", "VOSTRO", "NOTICE"];
const KINDS = { CASH: "chequing", SAVING: "savings", NOTICE: "savings", INVEST: "investment" };
const MAX_PAGES = 400; // x 50 rows: far beyond any real account
// The counterparty and the message, among a transaction's structured details.
const PARTY_KEYS = ["Beneficiary", "Remitter"];
const MESSAGE_KEYS = ["Communication"];

class SignedOut extends Error {}

const day = (date) => date.toISOString().slice(0, 10);

/** Cents of a number, or null when it isn't one. */
function cents(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(value * 100);
}

const money = (c) => (c / 100).toFixed(2);

const RENEW = "open or reload BILnet so it renews your sign-in, then run it again";

/** The page's OpenID session: its access token and when it expires (ms, or null). */
async function session(ctx) {
  try {
    const user = JSON.parse((await ctx.storage.get(SESSION_KEY)) ?? "null");
    if (typeof user?.access_token !== "string" || !user.access_token) return null;
    const expires = typeof user.expires_at === "number" ? user.expires_at * 1000 : null;
    return { token: user.access_token, expires };
  } catch {
    return null;
  }
}

/** GET `path` of BILnet's API with the page's token; answers its JSON. */
async function api(ctx, path) {
  for (let attempt = 0; ; attempt++) {
    const current = await session(ctx);
    if (current === null) throw new SignedOut("the BILnet page holds no session");
    const response = await ctx.fetch(API + path, {
      headers: { accept: "application/json", authorization: `Bearer ${current.token}` },
    });
    const refused = response.status === 401 || response.status === 403;
    // Once more with the token the page may have renewed meanwhile.
    if (refused && attempt === 0) continue;
    if (refused) throw new SignedOut(`BILnet refused the session: ${RENEW}`);
    if (!response.ok) throw new Error(`${path.split("?")[0]} answered ${response.status}`);
    const text = response.text();
    if (/^\s*</.test(text)) throw new SignedOut(`BILnet answered with its sign-in page: ${RENEW}`);
    return JSON.parse(text);
  }
}

/** The last four characters of an IBAN, to tell accounts apart in a name. */
const lastFour = (iban) => String(iban ?? "").replace(/\s+/g, "").slice(-4);

function account(a) {
  const label = a.customLabel || a.label || a.accountTitle || "Account";
  return {
    account_id: a.resourceId,
    institution_name: BANK,
    source: SOURCE,
    name: `${label} ${lastFour(a.iban)}`.trim(),
    currency: a.currency,
    kind: KINDS[a.category] ?? "other",
  };
}

/** The first non-empty value among `keys` of a transaction's structured details. */
function detail(row, keys) {
  const info = row.structuredInformation ?? {};
  for (const key of keys) {
    const value = info[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function record(acc, row, amount) {
  const parts = [row.label, detail(row, PARTY_KEYS), detail(row, MESSAGE_KEYS)]
    .filter((p) => typeof p === "string" && p.trim())
    .map((p) => p.trim());
  return {
    canonical_id: `bil_${row.id}`,
    date: String(row.date ?? "").slice(0, 10),
    account_id: acc.account_id,
    activity_type: row.type ?? "",
    sub_type: null,
    amount: money(amount),
    currency: row.currency ?? acc.currency,
    status: "posted",
    description: [...new Set(parts)].join(" · "),
    institution_name: BANK,
    source: SOURCE,
  };
}

/** The account's transactions from `from` (every one when null), page by page. */
async function history(ctx, acc, from) {
  const rows = [];
  const ids = new Set();
  const problems = [];
  const filter = from ? `&fromDate=${from}` : "";
  let page = 0;
  let pages = 1;
  while (page < pages && page < MAX_PAGES) {
    ctx.progress({ message: `${acc.name}, page ${page + 1}`, account_id: acc.account_id });
    const data = await api(ctx, `/t24-account-ms/accounts/${encodeURIComponent(acc.account_id)}/transactions?page=${page}${filter}`);
    const list = Array.isArray(data.data) ? data.data : [];
    let fresh = 0;
    for (const row of list) {
      if (ids.has(row.id)) continue;
      ids.add(row.id);
      rows.push(row);
      fresh += 1;
    }
    pages = Number(data.page?.totalPages ?? 0);
    page += 1;
    if (list.length > 0 && fresh === 0) {
      problems.push("BILnet repeated a page of its history, so the rest of it wasn't read");
      break;
    }
  }
  if (page >= MAX_PAGES && page < pages) problems.push(`its history is longer than ${MAX_PAGES} pages; the rest wasn't read`);
  return { rows, problems };
}

defineAdapter(async (ctx) => {
  const start = await session(ctx);
  if (start === null) {
    ctx.status("signed_out", { reason: "the BILnet page holds no session" });
    return;
  }
  // A token past its life (the page keeps the last one until it renews it)
  // would be refused, and read again unchanged.
  if (start.expires !== null && start.expires <= Date.now()) {
    ctx.status("signed_out", { reason: `your BILnet sign-in has expired: ${RENEW}` });
    return;
  }
  const today = day(new Date());
  const from = ctx.since ?? null;
  try {
    const query = ACCOUNT_TYPES.map((t) => `type=${t}`).join("&");
    const listed = ((await api(ctx, `/t24-account-ms/accounts?${query}`)).data ?? []).filter((a) => a && a.resourceId);
    const accounts = listed.map(account);
    await ctx.output.accounts(accounts);
    const balances = listed.flatMap((a, i) => {
      const amount = cents(a.balance);
      if (amount === null) return [];
      const date = /^\d{4}-\d{2}-\d{2}/.test(String(a.balanceUpdate ?? "")) ? String(a.balanceUpdate).slice(0, 10) : today;
      return [{ institution_name: BANK, account_id: accounts[i].account_id, source: SOURCE, date, amount: money(amount), currency: accounts[i].currency }];
    });
    if (balances.length > 0) await ctx.output.balances(balances);

    for (const [done, acc] of accounts.entries()) {
      ctx.progress({ done, total: accounts.length });
      let read;
      try {
        read = await history(ctx, acc, from);
      } catch (error) {
        if (error instanceof SignedOut) throw error;
        ctx.accountFailed(acc.account_id, error.message);
        continue;
      }
      const { problems } = read;
      const records = [];
      let unpriced = 0;
      for (const row of read.rows) {
        const amount = cents(row.amount);
        if (amount === null) {
          unpriced += 1;
          continue;
        }
        const kept = record(acc, row, amount);
        if (!from || kept.date >= from) records.push(kept);
      }
      if (unpriced > 0) problems.push(`${unpriced === 1 ? "a transaction" : `${unpriced} transactions`} without an amount, left out`);
      if (records.length > 0) await ctx.output.transactions(records);
      ctx.log(`${acc.name}: ${records.length} transactions${from ? ` from ${from}` : ""}`);
      // History that doesn't add up fails the account (ADR-1003 decision 5).
      if (problems.length > 0) ctx.accountFailed(acc.account_id, problems.join("; "));
    }
    ctx.progress({ done: accounts.length, total: accounts.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else throw error;
  }
});
