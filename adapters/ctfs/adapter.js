// SPDX-License-Identifier: AGPL-3.0-or-later
// CTFS (www.ctfs.com, Canadian Tire's Triangle cards): the cards from the
// person's profile, each card's posted, pending and statemented
// transactions, and its statements, which CTFS sends base64 inside JSON,
// saved as files from those bytes (`ctx.saveFile`, ADR-1009). Every call is
// a POST naming the card by the `transientReference` the profile gives
// (per session), with the app's `csrftoken` header, captured from its own
// requests (unverified live: the content script read it from a cookie). Ported from the extension's content/ctfs.js (ADR-1003): the same
// records, ids (`ctfs_<referenceNumber>`) and source. The content script
// turns the statements into rows with pdf.js; an adapter has no PDF reader,
// so they go to Il Conto as files, as BMO's and TD's do.
//
// `POST /bank/v1/profile/retrieveProfile` is a read, but Il Conto's
// read-only rules refuse it for its word `profile` (ADR-1003, X-3a): until
// Il Conto decides it, this adapter runs in the extension only.

const ORIGIN = "https://www.ctfs.com";
const BANK = "CTFS";
const SOURCE = "ctfs";
/** A billing (statement) date D covers about the 35 days before it. */
const CYCLE_DAYS = 35;

class SignedOut extends Error {}

function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The card's last four digits, never more. */
const last4 = (masked) => String(masked || "").replace(/\D/g, "").slice(-4);

function api(csrf) {
  return async (ctx, path, body) => {
    const response = await ctx.fetch(`${ORIGIN}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json;charset=UTF-8",
        accept: "application/json, text/plain, */*",
        csrftoken: csrf,
        "csrf-token": "undefined",
      },
      body: body === undefined ? "" : body,
    });
    if (response.status === 401 || response.status === 403) throw new SignedOut("CTFS wants you to sign in");
    if (!response.ok) throw new Error(`${path.split("/").pop()} answered ${response.status}`);
    const text = response.text();
    if (/^\s*</.test(text)) throw new SignedOut("CTFS answered with its sign-in page");
    return JSON.parse(text);
  };
}

function record(txn, account, pending) {
  const types = { PURCHASE: "PURCHASE", PAYMENT: "PAYMENT", RETURN: "REFUND", CREDIT_ADJUSTMENT: "REFUND" };
  const type = String(txn.type || "");
  const merchant = String(txn.merchant || "").trim();
  const city = txn.merchantCity || "";
  const state = txn.merchantStateProv || "";
  let description = merchant;
  if (type === "PAYMENT" && city) description = `${merchant} ${city}`;
  else if (type !== "PAYMENT" && city && state) description = `${merchant} (${city}, ${state})`;
  return {
    canonical_id: `ctfs_${txn.referenceNumber}`,
    date: String(txn.postedDate || txn.tranDate || "").slice(0, 10),
    account_id: account.account_id,
    activity_type: types[type] || type,
    sub_type: type || null,
    amount: (Number(txn.amount) || 0).toFixed(2),
    currency: "CAD",
    status: pending ? "pending" : "posted",
    description,
    institution_name: BANK,
    source: SOURCE,
  };
}

/**
 * One card's transactions and statements since `since`: `{records,
 * statements, problems}`. A category or a billing period that fails is a
 * problem; the rest still comes.
 */
async function readCard(ctx, post, card, account, since, saved) {
  const reference = card.transientReference;
  const problems = [];
  const rows = [];
  const category = async (name, statementDate) => {
    const body = { category: name, transientReference: reference, ...(statementDate === undefined ? {} : { statementDate }) };
    const answer = await post(ctx, "/dash/v1/account/retrieveTransactions", body);
    return answer.transactions || [];
  };
  for (const [name, pending] of [["POSTED", false], ["AUTHORIZED", true]]) {
    try {
      rows.push(...(await category(name)).map((t) => ({ t, pending })));
    } catch (error) {
      if (error instanceof SignedOut) throw error;
      problems.push(`its ${name.toLowerCase()} transactions didn't load (${error.message})`);
    }
  }
  // The billing dates whose period reaches `since`: each one's statemented
  // transactions, and its statement.
  let dates = [];
  try {
    const answer = await post(ctx, "/dash/v1/account/retrieveBillingDates", { transientReference: reference });
    // A period ends on its date: one ending before `since` has nothing new.
    dates = (answer.dates || []).map((d) => String(d).slice(0, 10)).filter((d) => since === undefined || d >= since);
  } catch (error) {
    if (error instanceof SignedOut) throw error;
    problems.push(`its billing dates didn't load (${error.message})`);
  }
  const statements = [];
  for (const [i, date] of dates.entries()) {
    ctx.progress({ message: `Statement ${i + 1} of ${dates.length}`, account_id: account.account_id, done: i, total: dates.length });
    try {
      rows.push(...(await category("STATEMENTED", date)).map((t) => ({ t, pending: false })));
    } catch (error) {
      if (error instanceof SignedOut) throw error;
      problems.push(`its statemented transactions of ${date} didn't load (${error.message})`);
    }
    let pdf;
    try {
      pdf = await post(ctx, "/dash/v1/account/retrieveStatement", { transientReference: reference, statementDate: date });
    } catch (error) {
      if (error instanceof SignedOut) throw error;
      problems.push(`its statement of ${date} didn't load (${error.message})`);
      continue;
    }
    if (typeof pdf.data !== "string" || pdf.data === "") {
      ctx.log(`no statement for the billing date ${i + 1} of ${dates.length}`);
      continue;
    }
    saved.count += 1;
    const file = await ctx.saveFile({ name: `ctfs-statement-${saved.count}-${date}.pdf`, media_type: "application/pdf", base64: pdf.data });
    statements.push({
      account_id: account.account_id,
      institution_name: BANK,
      source: SOURCE,
      file: file.id,
      period_start: addDays(date, -CYCLE_DAYS + 1),
      period_end: date,
    });
  }
  // A row can come in two categories (pending, then posted or statemented).
  const seen = new Set();
  const records = rows
    .filter(({ t }) => t.referenceNumber && !seen.has(t.referenceNumber) && seen.add(t.referenceNumber))
    .map(({ t, pending }) => record(t, account, pending))
    .filter((r) => since === undefined || r.date >= since);
  return { records, statements, problems };
}

defineAdapter(async (ctx) => {
  // The app's own CSRF header, as it sends it. The content script read the
  // `csrftoken` cookie, which an adapter can't; that the app sends it as a
  // header is unverified on the live site (ADR-1003). Without it, the
  // content script's fallback, the literal `undefined`, and the miss is said:
  // in the log, and in the reason of anything that then fails.
  const captured = await ctx.headers.captured("csrftoken");
  const missed = captured ? "" : " (CTFS's app sent no csrftoken header while the run waited, so the run sent `undefined`)";
  if (missed) ctx.log("CTFS's app sent no csrftoken header while the run waited: sending `undefined`, as the content script did without its cookie");
  const post = api(captured || "undefined");
  try {
    const profile = await post(ctx, "/bank/v1/profile/retrieveProfile");
    const cards = Array.isArray(profile.registeredCards) ? profile.registeredCards : null;
    if (cards === null) {
      ctx.status("site_changed", { reason: "CTFS's profile lists no cards" });
      return;
    }
    const listed = cards.map((card, i) => {
      const digits = last4(card.maskedCardNbr);
      return {
        card,
        account: {
          account_id: digits || `card-${i + 1}`,
          institution_name: BANK,
          source: SOURCE,
          name: digits ? `Mastercard (****${digits})` : `Mastercard ${i + 1}`,
          currency: "CAD",
          kind: "credit_card",
        },
      };
    });
    await ctx.output.accounts(listed.map((l) => l.account));
    const saved = { count: 0 };
    for (const [done, { card, account }] of listed.entries()) {
      ctx.progress({ message: `Card ${done + 1} of ${listed.length}`, done, total: listed.length });
      const read = await readCard(ctx, post, card, account, ctx.since, saved);
      if (read.records.length > 0) await ctx.output.transactions(read.records);
      if (read.statements.length > 0) await ctx.output.statements(read.statements);
      if (read.problems.length > 0) ctx.accountFailed(account.account_id, `${read.problems.join("; ")}${missed}`);
    }
    ctx.progress({ done: listed.length, total: listed.length });
  } catch (error) {
    if (!(error instanceof SignedOut)) throw missed ? new Error(`${error.message}${missed}`) : error;
    ctx.status("signed_out", { reason: `${error.message}${missed}` });
  }
});
