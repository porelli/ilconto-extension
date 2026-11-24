// SPDX-License-Identifier: AGPL-3.0-or-later
// TD EasyWeb (easyweb.td.com): the accounts and their balances from the
// EasyWeb app's JSON API, and the credit cards' transactions by billing
// cycle (the card session EasyWeb opens when the person opens a card), with
// the page's session. Ported from the extension's content/td.js (ADR-1003);
// the same records, ids and sources.
//
// Not here, as ADR-1003 says: the bank accounts' history, which TD answers
// only to a POST whose path names the account (one write per account,
// which a manifest can't declare: its writes are exact URLs), and the
// eStatements, which TD sends as JSON, not as files a download saves. Each
// bank account is reported as failed with why, so the run ends partial.

const ORIGIN = "https://easyweb.td.com";
const BANK = "TD";
const CARDS = ["VSA", "MCA", "ACA"];
const BANKING = ["PDA", "SDA", "SMA"];
/** The most billing cycles read back. */
const MAX_CYCLES = 20;
const NO_HISTORY =
  "TD answers its history only to a POST naming the account, which an adapter's manifest can't declare yet";
const NO_CARD_SESSION = "open the card in EasyWeb first (click it on Accounts Overview), then run again";

const uuid = () =>
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === "x" ? r : (r % 4) + 8).toString(16);
  });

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
  const today = new Date().toISOString().slice(0, 10);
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

  for (const [done, { account, type }] of listed.entries()) {
    ctx.progress({ message: `Account ${done + 1} of ${listed.length}`, done, total: listed.length });
    if (BANKING.includes(type)) {
      ctx.accountFailed(account.account_id, NO_HISTORY);
    } else if (CARDS.includes(type)) {
      const read = await card(ctx, account, ctx.since);
      if (read.records === undefined) ctx.accountFailed(account.account_id, read.problem);
      else if (read.records.length > 0) await ctx.output.transactions(read.records);
    } else {
      ctx.log(`account ${done + 1} is of a type this adapter doesn't read (${type})`);
    }
  }
  ctx.progress({ done: listed.length, total: listed.length });
});
