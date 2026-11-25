// SPDX-License-Identifier: AGPL-3.0-or-later
// CommBank NetBank (Australia): a Next.js app whose data comes as React
// Server Components (RSC) text. Accounts and balances from the /banking
// page's RSC payload; transactions from the site's own CSV export, a server
// action (a POST with a `next-action` id, a read, declared as a write
// narrowed to that action's id, `server_actions`, ADR-1009) in windows of at
// most five years. The action's id changes with every NetBank release: it is
// read from the statements page's scripts and must be the one the manifest
// names, else the run ends site_changed and the adapter needs an update
// with NetBank's new id (approved again). Ported from
// content/commbank.js (ADR-1003); the statement PDFs it also reads (history
// before June 2021) stay with it, since an adapter has no PDF reader.

const SOURCE = "commbank";
const BANK = "CommBank";
const SITE = "https://netbank.web.commbank.com.au";
const STATEMENTS = `${SITE}/banking/accounts/statements`;
const ACTION = "downloadTransactionReport";
const CSV_HEADER = "Transaction Date|Description|Amount|Balance";
const MAX_WINDOWS = 6;

class SignedOut extends Error {}
class SiteChanged extends Error {}

const toCents = (s) => Math.round(parseFloat(String(s).replace(/[,+$\s]/g, "")) * 100);
const money = (c) => (c / 100).toFixed(2);
const looksLikeHtml = (text) => /^\s*</.test(text);

function addDays(ymd, n) {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}

/** The earliest start NetBank takes for an export ending on `to`: five years. */
function fiveYearsBefore(to) {
  const d = new Date(`${to}T00:00:00Z`);
  return new Date(Date.UTC(d.getUTCFullYear() - 5, d.getUTCMonth(), d.getUTCDate() + 1)).toISOString().slice(0, 10);
}

/** The bytes of base64 text (an adapter has no `atob`). */
function base64Bytes(text) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = String(text).replace(/[^A-Za-z0-9+/]/g, "");
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    value = (value << 6) | alphabet.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

/**
 * RSC rows: "<id>:<json>\n", and text rows "<id>:T<hex length>,<raw>" with
 * no newline after; the length counts UTF-8 bytes, so it reads bytes.
 */
function parseRsc(text) {
  const bytes = new TextEncoder().encode(text);
  const decoder = new TextDecoder();
  const str = (a, b) => decoder.decode(bytes.subarray(a, b));
  const indexOf = (byte, from) => bytes.indexOf(byte, from);
  const rows = {};
  let i = 0;
  while (i < bytes.length) {
    const colon = indexOf(58, i);
    if (colon < 0) break;
    const id = str(i, colon).trim();
    if (bytes[colon + 1] === 84 && /^T[0-9a-f]+,/.test(str(colon + 1, colon + 12))) {
      const comma = indexOf(44, colon);
      const length = parseInt(str(colon + 2, comma), 16);
      rows[id] = str(comma + 1, comma + 1 + length);
      i = comma + 1 + length;
      continue;
    }
    const newline = indexOf(10, colon);
    const end = newline < 0 ? bytes.length : newline;
    const raw = str(colon + 1, end);
    try {
      rows[id] = JSON.parse(raw);
    } catch {
      rows[id] = raw;
    }
    i = end + 1;
  }
  return rows;
}

/** A server action's result (row 1), its "$<id>" references resolved. */
function rscResult(text) {
  const rows = parseRsc(text);
  const resolve = (v, depth) => {
    if (typeof v === "string") {
      if (v === "$undefined") return undefined;
      if (v.startsWith("$$")) return v.slice(1);
      const m = /^\$@?([0-9a-f]+)$/.exec(v);
      if (m && m[1] in rows && depth < 8) return resolve(rows[m[1]], depth + 1);
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => resolve(x, depth + 1));
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolve(x, depth + 1)]));
    }
    return v;
  };
  return resolve("1" in rows ? rows["1"] : rows["0"]?.a, 0);
}

/** Every object in parsed RSC rows (React trees, props, plain data). */
function objects(rows, wanted) {
  const out = [];
  const walk = (value, depth) => {
    if (depth > 60 || value === null || typeof value !== "object") return;
    if (!Array.isArray(value) && wanted(value)) out.push(value);
    for (const v of Array.isArray(value) ? value : Object.values(value)) walk(v, depth + 1);
  };
  walk(Object.values(rows), 0);
  return out;
}

/** CSV records of fields; newlines inside quotes stay in the field. */
function splitCsv(text) {
  const records = [];
  let rec = [];
  let cur = "";
  let quoted = false;
  const end = () => {
    rec.push(cur);
    cur = "";
    if (rec.some((f) => f.trim() !== "")) records.push(rec);
    rec = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      rec.push(cur);
      cur = "";
    } else if (ch === "\n") end();
    else if (ch !== "\r") cur += ch;
  }
  end();
  return records;
}

/** NetBank's CSV (newest first) as rows, oldest first. */
function parseCsv(text) {
  const records = splitCsv(text);
  if (records.length === 0) return [];
  if (records[0].map((s) => s.trim()).join("|") !== CSV_HEADER) {
    throw new SiteChanged("the transaction export has another header");
  }
  return records.slice(1).map(([date, description, amount, balance]) => {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(date));
    if (!m) throw new SiteChanged("the transaction export has another date format");
    const cents = toCents(amount);
    if (!Number.isFinite(cents)) throw new SiteChanged("the transaction export has another amount format");
    return {
      date: `${m[3]}-${m[2]}-${m[1]}`,
      description: String(description ?? "").replace(/\s*\r?\n\s*/g, " ").trim(),
      amount: cents,
      balance: balance === "" || balance === undefined ? null : toCents(balance),
    };
  }).reverse();
}

async function getText(ctx, url, headers = {}) {
  let response;
  try {
    response = await ctx.fetch(url, { headers });
  } catch (error) {
    if (error?.name === "Refused") throw error;
    // A request that doesn't complete (its redirect to the sign-in host,
    // blocked; the network down) is the session's, not one account's.
    throw new SignedOut("NetBank didn't answer; its session may have ended");
  }
  if (response.status === 401 || response.status === 403) throw new SignedOut("NetBank refused the session");
  if (!response.ok) throw new Error(`${new URL(url).pathname} answered ${response.status}`);
  return response.text();
}

/** The export action's id, from the statements page's scripts. */
async function actionId(ctx) {
  let html;
  try {
    html = await getText(ctx, STATEMENTS);
  } catch (error) {
    if (error instanceof SignedOut || error?.name === "Refused") throw error;
    throw new SiteChanged(`the statements page is gone (${error.message})`);
  }
  const scripts = [...new Set([...html.matchAll(/["'](\/banking\/_next\/static\/chunks\/[^"']+\.js)["']/g)].map((m) => m[1]))];
  if (scripts.length === 0) throw new SignedOut("the statements page has no scripts: NetBank wants a sign-in");
  // The ids the manifest allows: only those reach NetBank (ADR-1009).
  const declared = ctx.manifest.writes.find((w) => w.url === STATEMENTS).server_actions;
  for (const script of scripts) {
    const js = await getText(ctx, SITE + script);
    for (const m of js.matchAll(/createServerReference\)?\(\s*["']([0-9a-f]{40,})["'][^)]{0,200}?["']([A-Za-z0-9_]+)["']\s*\)/g)) {
      if (m[2] !== ACTION) continue;
      if (declared.includes(m[1])) return m[1];
      throw new SiteChanged(`NetBank's release changed its ${ACTION} action: the adapter needs an update with its new id`);
    }
  }
  throw new SiteChanged(`NetBank's scripts no longer name ${ACTION}`);
}

/** One window of the account's export: rows oldest first. */
async function exportWindow(ctx, id, account, from, to) {
  const body = JSON.stringify([{ arrangementId: account.account_id, fromDate: from, toDate: to, fileFormat: "CSV" }]);
  let response;
  try {
    response = await ctx.fetch(STATEMENTS, {
      method: "POST",
      headers: { "next-action": id, accept: "text/x-component", "content-type": "text/plain;charset=UTF-8" },
      body,
    });
  } catch (error) {
    if (error?.name === "Refused") throw error;
    throw new SignedOut("NetBank didn't answer; its session may have ended");
  }
  if (response.status === 401 || response.status === 403) throw new SignedOut("NetBank refused the session");
  const text = response.text();
  if (/Invalid Server Action/i.test(text)) throw new SiteChanged(`NetBank refused the action ${ACTION}`);
  if (looksLikeHtml(text)) throw new SignedOut("NetBank answered with its sign-in page");
  if (!response.ok) throw new Error(`its export answered ${response.status}`);
  const result = rscResult(text);
  if (!result?.success || typeof result.data?.content !== "string") return null;
  return parseCsv(new TextDecoder().decode(base64Bytes(result.data.content)));
}

/** The account's rows from `since` (or as far as NetBank goes), oldest first. */
async function history(ctx, id, account, today) {
  let to = today;
  let rows = [];
  for (let window = 0; window < MAX_WINDOWS; window += 1) {
    const earliest = fiveYearsBefore(to);
    const from = ctx.since !== undefined && ctx.since > earliest ? ctx.since : earliest;
    ctx.progress({ message: `${account.name}, ${from.slice(0, 4)} to ${to.slice(0, 4)}`, account_id: account.account_id });
    const chunk = await exportWindow(ctx, id, account, from, to);
    if (chunk === null) {
      if (window === 0) throw new Error("its export answered without data");
      return { rows, partial: `its export from ${from} to ${to} failed; older history not read` };
    }
    rows = chunk.concat(rows);
    if ((ctx.since !== undefined && from <= ctx.since) || chunk.length === 0) break;
    to = addDays(from, -1);
  }
  return { rows, partial: null };
}

/** Import records of `rows`, with the ids content/commbank.js gave them. */
function records(account, rows) {
  const seen = {};
  return rows.map((r) => {
    let id = `cba_${account.account_id.slice(0, 8)}_${r.date.replaceAll("-", "")}_${r.amount}_${r.balance === null ? "x" : r.balance}`;
    seen[id] = (seen[id] ?? 0) + 1;
    if (seen[id] > 1) id += `_${seen[id]}`;
    return {
      canonical_id: id,
      date: r.date,
      account_id: account.account_id,
      activity_type: r.amount < 0 ? "DEBIT" : "CREDIT",
      amount: money(r.amount),
      currency: account.currency,
      status: "posted",
      description: r.description,
      institution_name: BANK,
      source: SOURCE,
    };
  });
}

defineAdapter(async (ctx) => {
  const today = new Date().toISOString().slice(0, 10);
  try {
    const page = await getText(ctx, `${SITE}/banking`, { rsc: "1" });
    if (looksLikeHtml(page)) throw new SignedOut("NetBank answered with its sign-in page");
    const seen = new Set();
    const listed = objects(parseRsc(page), (o) => typeof o.id === "string" && "accountName" in o && "numberHash" in o)
      .filter((a) => !a.isClosed && !seen.has(a.id) && seen.add(a.id));
    const accounts = listed.map((a) => ({
      account_id: a.id,
      institution_name: BANK,
      source: SOURCE,
      name: `${a.accountName || a.productName || "Account"} ${String(a.number ?? "").replace(/\D/g, "").slice(-4)}`.trim(),
      currency: a.balances?.[0]?.currency ?? "AUD",
      kind: /card/i.test(a.productName ?? "") ? "credit_card" : /saver|savings|goal|term/i.test(a.productName ?? "") ? "savings" : /loan|home/i.test(a.productName ?? "") ? "loan" : "chequing",
    }));
    await ctx.output.accounts(accounts);
    const balances = listed.flatMap((a, i) => (typeof a.balances?.[0]?.amount === "number"
      ? [{
        institution_name: BANK,
        account_id: a.id,
        source: SOURCE,
        date: today,
        amount: money(Math.round(a.balances[0].amount * 100)),
        currency: accounts[i].currency,
      }]
      : []));
    if (balances.length > 0) await ctx.output.balances(balances);

    const id = accounts.length > 0 ? await actionId(ctx) : null;
    for (const [done, account] of accounts.entries()) {
      ctx.progress({ done, total: accounts.length });
      let read;
      try {
        read = await history(ctx, id, account, today);
      } catch (error) {
        if (error instanceof SignedOut || error instanceof SiteChanged) throw error;
        ctx.accountFailed(account.account_id, error.message);
        continue;
      }
      const kept = records(account, read.rows).filter((r) => ctx.since === undefined || r.date >= ctx.since);
      if (kept.length > 0) await ctx.output.transactions(kept);
      ctx.log(`${account.name}: ${kept.length} transactions`);
      if (read.partial !== null) ctx.accountFailed(account.account_id, read.partial);
    }
    ctx.progress({ done: accounts.length, total: accounts.length });
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else if (error instanceof SiteChanged) ctx.status("site_changed", { reason: error.message });
    else throw error;
  }
});
