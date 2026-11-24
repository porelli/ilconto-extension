// SPDX-License-Identifier: AGPL-3.0-or-later
// TD WebBroker (webbroker.td.com): the investment accounts (TFSA, FHSA,
// RRSP, ...) TD's EasyWeb doesn't list, and their activity, from the
// WebBroker app's JSON API with the page's session. Activity is a search
// (a POST that reads, the manifest's one write), paged by a restart token.
// WebBroker serves the last 24 months only. Ported from the extension's
// content/td-webbroker.js (ADR-1003); the same records, ids and source.

const API = "https://webbroker.td.com/waw/brk/wb/services/rest/v2";
const BANK = "TD";
const SOURCE = "td_webbroker";
/** A wider or older window fails (500 T24.ERROR.TRANSACTION_EOD_SEARCH). */
const HISTORY_MONTHS = 24;
/** The most pages of one account's activity. */
const MAX_PAGES = 200;

const pad = (n) => String(n).padStart(2, "0");

/** The format the WebBroker app sends, in local time: 2026-11-21T12:48:08-0500. */
function wbDate(d) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(off) / 60))}${pad(Math.abs(off) % 60)}`
  );
}

/** A problem that ends the run, not just one account. */
class Ended extends Error {
  constructor(outcome, reason) {
    super(reason);
    this.outcome = outcome;
  }
}

async function wbJson(ctx, path, init = {}) {
  const response = await ctx.fetch(API + path, {
    ...init,
    headers: { accept: "application/json", "content-type": "application/json" },
  });
  let json = null;
  try {
    json = response.json();
  } catch {
    json = null;
  }
  const where = path.split("?")[0];
  // An expired session answers 200 with an XML "Ajax-Response" page.
  if (response.status === 401 || response.status === 403 || (json === null && /Ajax-Response|<html/i.test(response.text()))) {
    throw new Ended("signed_out", "WebBroker's session has expired: open WebBroker again from EasyWeb");
  }
  if (!response.ok) {
    const code = json && json.errors && json.errors[0] && json.errors[0].code;
    throw new Error(`WebBroker ${where} answered ${response.status}${code ? `, ${code}` : ""}`);
  }
  if (json === null) throw new Ended("site_changed", `WebBroker ${where} isn't JSON`);
  return json;
}

function accountsOf(data) {
  const grouped = data.ACCOUNT_DATA_GROUPED_BY_NUMBER_TYPE;
  if (!grouped || !grouped.result) return null;
  const accounts = [];
  for (const group of Object.values(grouped.result)) {
    for (const byType of Object.values(group)) {
      for (const a of byType.accounts || []) {
        const type = a.description || (a.type && a.type.name) || "Investment";
        accounts.push({
          account_id: String(a.id),
          institution_name: BANK,
          source: SOURCE,
          name: `${a.nickName || type} ${a.currency || ""} (…${String(a.number || "").slice(-3)})`.replace(/\s+/g, " ").trim(),
          currency: a.currency || "CAD",
          kind: "investment",
        });
      }
    }
  }
  return accounts;
}

/** The account's activity from `start` to `end`, all pages. */
async function activity(ctx, account, start, end) {
  let token = "";
  let records = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data = await wbJson(ctx, "/accountsV2/activity/search-requests?AJAXREQUEST=1", {
      method: "POST",
      // dateType is required: without it the dates are silently ignored.
      body: { accountId: account.account_id, restartToken: token, startDate: wbDate(start), endDate: wbDate(end), dateType: "TRADE_DATE" },
    });
    records = records.concat(data.records || []);
    token = (data.pagination && data.pagination.restartToken) || "";
    if (!token) break;
  }
  return records;
}

function toRecords(rows, account, since) {
  const seen = {};
  const out = [];
  for (const r of rows) {
    const cents = Math.round((r.netAmount || 0) * 100);
    const day = String(r.tradeDate || "").slice(0, 10).replace(/-/g, "");
    // No transaction id in the API: a stable one, repeats told apart.
    let id = `td_wb_${account.account_id.slice(-8)}_${day}_${r.action || ""}_${cents}`;
    seen[id] = (seen[id] || 0) + 1;
    if (seen[id] > 1) id += `_${seen[id]}`;
    const date = String(r.tradeDate || r.settlementDate || r.effectiveDate || "").slice(0, 10);
    if (date < since) continue;
    out.push({
      canonical_id: id,
      date,
      account_id: account.account_id,
      activity_type: r.action === "CONT" ? "CONTRIBUTION" : r.action || "UNKNOWN",
      sub_type: r.action || "",
      amount: (cents / 100).toFixed(2),
      currency: account.currency,
      status: "posted",
      description: r.description || "",
      institution_name: BANK,
      source: SOURCE,
    });
  }
  return out;
}

defineAdapter(async (ctx) => {
  try {
    const data = await wbJson(ctx, "/portfolio/aggregated-balances?aggregationType=ACCOUNT_DATA_GROUPED_BY_NUMBER_TYPE&AJAXREQUEST=1");
    const accounts = accountsOf(data);
    if (accounts === null) {
      ctx.status("site_changed", { reason: "WebBroker's account list isn't as expected" });
      return;
    }
    await ctx.output.accounts(accounts);

    const end = new Date();
    const limit = new Date(end);
    limit.setMonth(limit.getMonth() - HISTORY_MONTHS);
    limit.setDate(limit.getDate() + 1); // safely inside the 24 months
    limit.setHours(0, 0, 0, 0);
    const wanted = ctx.since === undefined ? limit : new Date(`${ctx.since}T00:00:00`);
    const start = wanted > limit ? wanted : limit;
    if (wanted < limit) ctx.log(`WebBroker serves activity from ${wbDate(limit).slice(0, 10)} only (24 months)`);
    const since = wbDate(start).slice(0, 10);

    for (const [done, account] of accounts.entries()) {
      ctx.progress({ message: `Account ${done + 1} of ${accounts.length}`, done, total: accounts.length });
      let rows;
      try {
        rows = await activity(ctx, account, start, end);
      } catch (error) {
        if (error instanceof Ended) throw error;
        ctx.accountFailed(account.account_id, error.message);
        continue;
      }
      const records = toRecords(rows, account, since);
      if (records.length > 0) await ctx.output.transactions(records);
    }
    ctx.progress({ done: accounts.length, total: accounts.length });
  } catch (error) {
    if (!(error instanceof Ended)) throw error;
    ctx.status(error.outcome, { reason: error.message });
  }
});
