// SPDX-License-Identifier: AGPL-3.0-or-later
// TD EasyWeb (easyweb.td.com): the accounts and their balances from the
// EasyWeb app's JSON API; the bank accounts' history, a POST naming the
// account (a write with an `{account}` placeholder, ADR-1009), in the app's
// windows of 60 days back to `since` or TD's online horizon; the credit
// cards' transactions by billing cycle (the card session EasyWeb opens when
// the person opens a card); and the eStatements, which TD sends base64
// inside JSON, saved as files from those bytes (`ctx.saveFile`) for the
// person's Il Conto or their folder. Ported from the extension's
// content/td.js (ADR-1003); the same records, ids and sources. The content
// script turns the statements into rows with pdf.js; an adapter has no PDF
// reader, so they go to Il Conto as files, as BMO's do.

const ORIGIN = "https://easyweb.td.com";
const BANK = "TD";
const CARDS = ["VSA", "MCA", "ACA"];
const BANKING = ["PDA", "SDA", "SMA"];
const STATEMENTS = "td_estatement";
/** The most billing cycles read back. */
const MAX_CYCLES = 20;
/** The app's history window, in days, and the most windows read back (about five years). */
const WINDOW_DAYS = 60;
const MAX_WINDOWS = 30;
const NO_CARD_SESSION = "open the card in EasyWeb first (click it on Accounts Overview), then run again";
const NO_STATEMENTS =
  "its history before TD's online horizon is in its eStatements, which EasyWeb didn't open: open Statements & Documents in EasyWeb once, then run again";
const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

class SignedOut extends Error {}

const uuid = () =>
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r % 4) + 8).toString(16);
  });

const day = (d) => d.toISOString().slice(0, 10);
function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return day(d);
}

// The headers the EasyWeb app sends to its account services.
const bankingHeaders = () => ({
  traceabilityid: uuid(),
  messageid: uuid(),
  timestamp: new Date().toISOString(),
  "originating-channel-name": "EWP",
  "originating-app-name": "RWUI-uf-da",
  "originating-app-version-num": "25.8.2",
  "accept-language": "en_CA",
  "accept-secondary-language": "fr_CA",
  accept: "application/json",
});

// The headers the app sends to its eDelivery (statements) services.
const EDELIVERY = { accept: "application/json, text/plain, */*" };

function kindOf(type) {
  if (CARDS.includes(type)) return "credit_card";
  if (type === "PDA") return "chequing";
  if (type === "SDA" || type === "SMA") return "savings";
  return "other";
}

function cardRecord(txn, account, pending) {
  const debit = (txn.debit && txn.debit.amt) || 0;
  const credit = (txn.credit && txn.credit.amt) || 0;
  let amount = 0;
  let type = "UNKNOWN";
  if (debit > 0) [amount, type] = [-debit, "PURCHASE"];
  else if (credit > 0) [amount, type] = [credit, "PAYMENT"];
  return {
    canonical_id: txn.transactionId,
    date: String(txn.postedDt || txn.transactionDt || "").slice(0, 10),
    account_id: account.account_id,
    activity_type: type,
    amount: amount.toFixed(2),
    currency: account.currency,
    status: pending ? "pending" : "posted",
    description: (txn.merchant && txn.merchant.name) || txn.transactionDesc || "",
    institution_name: BANK,
    source: account.source,
  };
}

/** TD's kind of a bank row, as the content script names it. */
function bankingType(type, deposit) {
  if (!type) return deposit ? "DEPOSIT" : "WITHDRAWAL";
  const named = { INCOME: "INTEREST", TRF: "TRANSFER", PPYMT: "PAYMENT", IEMT: "E_TRANSFER", FEES: "FEE" };
  return named[type] || type;
}

function bankRecord(txn, account) {
  const deposit = txn.depositAmt || 0;
  const withdrawal = txn.withdrawalAmt || 0;
  let amount = 0;
  let type = "UNKNOWN";
  if (deposit > 0) [amount, type] = [deposit, bankingType(txn.transactionType, true)];
  else if (withdrawal > 0) [amount, type] = [-withdrawal, bankingType(txn.transactionType, false)];
  return {
    canonical_id: txn.transactionId,
    date: String(txn.date || "").slice(0, 10),
    account_id: account.account_id,
    activity_type: type,
    sub_type: txn.transactionSubType || null,
    amount: amount.toFixed(2),
    currency: account.currency,
    status: "posted",
    description: txn.description || "",
    institution_name: BANK,
    source: account.source,
  };
}

/** A card's transactions back to `since` (all cycles without one), or why not. */
async function card(ctx, account, since) {
  const authorized = [];
  const posted = [];
  for (let cycle = 0; cycle < MAX_CYCLES; cycle += 1) {
    const response = await ctx.fetch(
      `${ORIGIN}/waw/api/account/creditcard/transactions?accountKey=${encodeURIComponent(account.account_id)}&cycleId=${cycle}`,
      { headers: { accept: "application/json, text/plain, */*" } },
    );
    if (!response.ok) {
      if (cycle === 0) return { problem: NO_CARD_SESSION };
      break;
    }
    const text = response.text();
    const txns = text && text !== "null" ? JSON.parse(text).transactions : undefined;
    if (!txns) break;
    const found = [txns.authorized || [], txns.posted || []];
    if (found[0].length === 0 && found[1].length === 0 && cycle > 0) break;
    authorized.push(...found[0]);
    posted.push(...found[1]);
    const oldest = found[1].map((t) => String(t.postedDt || t.transactionDt || "").slice(0, 10)).filter(Boolean).sort()[0];
    if (since !== undefined && oldest !== undefined && oldest < since) break;
  }
  // The same transaction can come in two cycles, or pending then posted.
  const seen = new Set();
  const once = (t) => t.transactionId && !seen.has(t.transactionId) && seen.add(t.transactionId);
  const records = [
    ...authorized.filter(once).map((t) => cardRecord(t, account, true)),
    ...posted.filter(once).map((t) => cardRecord(t, account, false)),
  ];
  return { records: records.filter((r) => since === undefined || r.date >= since) };
}

/**
 * A bank account's history, in the app's windows from `today` back to
 * `since` (every window TD still serves without one): `{records, reached}`
 * (`reached`: the windows got back to `since`), or why not. TD refuses (400)
 * a window starting before its online horizon, about 18 months back: the
 * window the horizon falls in is read from the earliest day TD still accepts
 * (found by halving), as the content script read it.
 */
async function bank(ctx, account, since, today) {
  const url = `${ORIGIN}/ms/uainq/v1/accounts/${encodeURIComponent(account.account_id)}/transactions`;
  const ask = async (startDt, endDt) => {
    const response = await ctx.fetch(url, {
      method: "POST",
      headers: { ...bankingHeaders(), "content-type": "application/json" },
      body: { startDt, endDt, description: "" },
    });
    if (response.status === 401 || response.status === 403) throw new SignedOut("EasyWeb wants you to sign in");
    if (!response.ok) return { status: response.status };
    const list = response.json().transactionList;
    return { txns: (list && list.transactions) || [] };
  };
  const txns = [];
  let end = today;
  let reached = false;
  for (let window = 0; window < MAX_WINDOWS; window += 1) {
    const start = addDays(end, -WINDOW_DAYS);
    const answer = await ask(start, end);
    if (answer.txns === undefined) {
      if (window === 0) return { problem: `its history answered ${answer.status}` };
      const part = await horizon(ask, start, end);
      if (part === null) ctx.log(`account history: TD's online history ends before ${end}`);
      else {
        ctx.log(`account history: TD's online history starts ${part.start}`);
        txns.push(...part.txns);
        if (since !== undefined && part.start <= since) reached = true;
      }
      break;
    }
    // No early stop on an empty window: quiet months are common.
    txns.push(...answer.txns);
    if (since !== undefined && start <= since) {
      reached = true;
      break;
    }
    end = addDays(start, -1);
  }
  const seen = new Set();
  const once = (t) => t.transactionId && !seen.has(t.transactionId) && seen.add(t.transactionId);
  const records = txns.filter(once).map((t) => bankRecord(t, account));
  return { records: records.filter((r) => since === undefined || r.date >= since), reached };
}

/**
 * The part of a refused window (`from` to `end`) TD still serves: `{start,
 * txns}` from the earliest start it accepts, or null when it accepts none.
 * About six asks for a 60-day window.
 */
async function horizon(ask, from, end) {
  let [lo, hi] = [addDays(from, 1), end];
  let best = null;
  while (lo <= hi) {
    const span = Math.round((Date.parse(`${hi}T00:00:00Z`) - Date.parse(`${lo}T00:00:00Z`)) / 864e5);
    const mid = addDays(lo, Math.floor(span / 2));
    const answer = await ask(mid, end);
    if (answer.txns === undefined) lo = addDays(mid, 1);
    else {
      best = { start: mid, txns: answer.txns };
      hi = addDays(mid, -1);
    }
  }
  return best;
}

/**
 * A statement's period from its document's name, or null (such a statement
 * is always saved): a bank's `..._Nov_29-Dec_31_2024`, a card's
 * `..._Dec_08-2025` (its end only: the 40 days before it).
 */
function period(name) {
  const ymd = (y, m, d) => `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  let m = /_([A-Z][a-z]{2})_(\d{1,2})-([A-Z][a-z]{2})_(\d{1,2})_(\d{4})$/.exec(String(name));
  if (m && MONTHS[m[1]] !== undefined && MONTHS[m[3]] !== undefined) {
    const year = Number(m[5]);
    const [from, to] = [MONTHS[m[1]], MONTHS[m[3]]];
    return { start: ymd(from > to ? year - 1 : year, from, Number(m[2])), end: ymd(year, to, Number(m[4])) };
  }
  m = /_([A-Z][a-z]{2})_(\d{1,2})-(\d{4})$/.exec(String(name));
  if (m && MONTHS[m[1]] !== undefined) {
    const end = ymd(Number(m[3]), MONTHS[m[1]], Number(m[2]));
    return { start: addDays(end, -40), end };
  }
  return null;
}

async function edelivery(ctx, path) {
  const response = await ctx.fetch(`${ORIGIN}/waw/api/edelivery/estmt/${path}`, { headers: EDELIVERY });
  if (!response.ok) throw new Error(`answered ${response.status}`);
  return response.json();
}

/**
 * The statements of `account` (an eStatement account of `key`) since
 * `since`, saved as files: their outputs, and the first failure, if any.
 * TD's eDelivery API is stateful: a document's detail answers only for the
 * last document list asked for, so each year's are saved before the next
 * year's list.
 */
async function statements(ctx, account, since, kept) {
  const saved = [];
  const key = encodeURIComponent(account.account_id);
  const filters = (await edelivery(ctx, `documentfilter?accountKey=${key}`)).estatementFilters || {};
  const types = filters.documentType || [];
  const type = types.includes("ESTMT") ? "ESTMT" : types[0];
  if (type === undefined) return { saved };
  // Filed by the year they were issued: one issued in January can cover December.
  const years = (filters.period || []).filter((p) => /^\d{4}$/.test(p) && (since === undefined || p >= since.slice(0, 4))).sort();
  for (const year of years) {
    const list = await edelivery(ctx, `documentlist?accountKey=${key}&period=${year}&documentType=${encodeURIComponent(type)}`);
    for (const doc of list.documentList || []) {
      const covers = period(doc.name);
      if (since !== undefined && covers !== null && covers.end < since) continue;
      let detail;
      try {
        detail = await edelivery(ctx, `documentdetail?documentKey=${encodeURIComponent(doc.documentId)}`);
      } catch (error) {
        return { saved, failed: `a statement of ${year} didn't load (${error.message})` };
      }
      const content = detail.document && detail.document.content;
      if (typeof content !== "string" || content === "") return { saved, failed: `a statement of ${year} came empty` };
      kept.count += 1;
      const file = await ctx.saveFile({
        name: `td-statement-${kept.count}${covers === null ? "" : `-${covers.end}`}.pdf`,
        media_type: "application/pdf",
        base64: content,
      });
      saved.push({
        account_id: account.account_id,
        institution_name: BANK,
        source: STATEMENTS,
        file: file.id,
        ...(covers === null ? {} : { period_start: covers.start, period_end: covers.end }),
      });
    }
  }
  return { saved };
}

defineAdapter(async (ctx) => {
  const response = await ctx.fetch(`${ORIGIN}/ms/uainq/v1/accounts/list`, { headers: bankingHeaders() });
  if (response.status === 401 || response.status === 403) {
    ctx.status("signed_out", { reason: "EasyWeb wants you to sign in" });
    return;
  }
  if (!response.ok) {
    ctx.status("failed", { reason: `EasyWeb's account list answered ${response.status}` });
    return;
  }
  const list = response.json().accountList;
  if (!Array.isArray(list)) {
    ctx.status("site_changed", { reason: "EasyWeb's account list has no accounts" });
    return;
  }
  const listed = list.map((a) => ({
    account: {
      account_id: String(a.accountKey),
      institution_name: BANK,
      source: CARDS.includes(a.accountType) ? "td_creditcard" : "td_banking",
      name: a.accountDisplayName || a.accountNickName || a.accountName || a.accountType || "TD account",
      currency: (a.accountBalance && a.accountBalance.ccy) || "CAD",
      kind: kindOf(a.accountType),
    },
    type: a.accountType,
    balance: a.accountBalance && typeof a.accountBalance.amt === "number" ? a.accountBalance.amt : null,
  }));
  const accounts = listed.map((l) => l.account);
  await ctx.output.accounts(accounts);
  // A bank account's balance as EasyWeb shows it today. A card's leaves out
  // its pending charges, so it isn't sent.
  const today = day(new Date());
  const balances = listed
    .filter((l) => BANKING.includes(l.type) && l.balance !== null)
    .map(({ account, balance }) => ({
      institution_name: BANK,
      account_id: account.account_id,
      source: account.source,
      date: today,
      amount: balance.toFixed(2),
      currency: account.currency,
    }));
  if (balances.length > 0) await ctx.output.balances(balances);

  // The accounts whose online history doesn't reach `since`: their
  // statements are the rest of it.
  const short = new Set();
  try {
    for (const [done, { account, type }] of listed.entries()) {
      ctx.progress({ message: `Account ${done + 1} of ${listed.length}`, done, total: listed.length });
      let read;
      if (BANKING.includes(type)) read = await bank(ctx, account, ctx.since, today);
      else if (CARDS.includes(type)) read = await card(ctx, account, ctx.since);
      else {
        ctx.log(`account ${done + 1} is of a type this adapter doesn't read (${type})`);
        continue;
      }
      if (read.records === undefined) ctx.accountFailed(account.account_id, read.problem);
      else {
        if (read.records.length > 0) await ctx.output.transactions(read.records);
        if (read.reached === false) short.add(account.account_id);
      }
    }
  } catch (error) {
    if (!(error instanceof SignedOut)) throw error;
    ctx.status("signed_out", { reason: error.message });
    return;
  }

  // The eStatements, as files (the WAW session EasyWeb opens with the
  // Statements & Documents page or a card).
  ctx.progress({ message: "eStatements", done: listed.length, total: listed.length });
  let offered;
  try {
    offered = (await edelivery(ctx, "accountlist")).estatementAccounts || [];
  } catch (error) {
    ctx.log(`eStatements: not open (${error.message}); open Statements & Documents in EasyWeb once to include them`);
    for (const id of short) ctx.accountFailed(id, NO_STATEMENTS);
    return;
  }
  const kept = { count: 0 };
  for (const { account } of listed) {
    if (!offered.some((o) => String(o.accountKey) === account.account_id)) {
      if (short.has(account.account_id)) ctx.accountFailed(account.account_id, NO_STATEMENTS);
      continue;
    }
    let read;
    try {
      read = await statements(ctx, account, ctx.since, kept);
    } catch (error) {
      read = { saved: [], failed: `its eStatements didn't load (${error.message})` };
    }
    if (read.saved.length > 0) await ctx.output.statements(read.saved);
    if (read.failed !== undefined) {
      ctx.accountFailed(account.account_id, read.saved.length > 0 ? `${read.failed}; statements saved before it: ${read.saved.length}` : read.failed);
    } else if (short.has(account.account_id)) {
      ctx.log(`account history: the rest is in its ${read.saved.length} eStatements, saved as files`);
    }
  }
  ctx.progress({ done: listed.length, total: listed.length });
});
