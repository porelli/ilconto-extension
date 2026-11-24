// SPDX-License-Identifier: AGPL-3.0-or-later
// BMO (www1.bmo.com): bank accounts and their transactions from the online
// banking app's API, and the eStatements older history is in, saved as
// files. Ported from the extension's content/bmo.js (ADR-1003); the same
// records, ids and sources.
//
// BMO's API wants a DPoP-bound access token (RFC 9449), which the app keeps
// in memory only, and a fresh proof per request signed with the app's own
// key, which it keeps non-extractable in IndexedDB. So the adapter reads the
// token from the app's own requests (capture_header) and has the page sign
// each proof (page_script): the key never leaves the page. Its reads are
// POSTs of BMO's request envelope, declared as writes.

const ORIGIN = "https://www1.bmo.com";
const BANK = "BMO";
const SOURCE = "bmo_banking";
const STATEMENTS = "bmo_estatement";
/** Windows of 180 days back from today, eight of them (about four years). */
const WINDOW_DAYS = 180;
const WINDOWS = 8;
/** How many times half a second the adapter waits for the app's first request. */
const WAIT_TRIES = 20;
/** A monthly statement dated D covers about D minus 35 days to D. */
const STATEMENT_DAYS = 35;

/**
 * In the page: what one request needs that only the page has. A DPoP proof
 * for `method` and `htu` (the path, as the app signs it) bound to
 * `accessToken`, signed with the app's key ('biometric-plugin', store
 * 'dpop-keys', the record of localStorage's dpopUserId); the XSRF cookie;
 * fresh request ids; the browser's user agent. `{error}` without a key.
 */
async function bmoSign(method, htu, accessToken) {
  const { btoa, crypto, document, indexedDB, localStorage, navigator } = globalThis;
  const b64u = (bytes) =>
    btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const utf8 = (text) => new TextEncoder().encode(text);
  const records = await new Promise((resolve, reject) => {
    const open = indexedDB.open("biometric-plugin");
    open.onerror = () => reject(new Error("BMO's key store can't be opened"));
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("dpop-keys")) {
        db.close();
        resolve([]);
        return;
      }
      const all = db.transaction("dpop-keys", "readonly").objectStore("dpop-keys").getAll();
      all.onsuccess = () => {
        db.close();
        resolve(all.result || []);
      };
      all.onerror = () => {
        db.close();
        reject(new Error("BMO's key can't be read"));
      };
    };
  });
  const userId = localStorage.getItem("dpopUserId");
  const key = records.find((r) => userId && r.userId === userId) || records[0];
  if (!key || !key.privateKey || !key.jwk) return { error: "no_key" };
  const header = { typ: "dpop+jwt", alg: key.jwk.alg || "PS256", jwk: key.jwk };
  const claims = {
    htu,
    htm: method,
    jti: crypto.randomUUID(),
    iat: Math.floor(Date.now() / 1000),
    ath: b64u(await crypto.subtle.digest("SHA-256", utf8(accessToken))),
  };
  const input = `${b64u(utf8(JSON.stringify(header)))}.${b64u(utf8(JSON.stringify(claims)))}`;
  const signature = await crypto.subtle.sign({ name: "RSA-PSS", saltLength: 32 }, key.privateKey, utf8(input));
  const xsrf = document.cookie.match(/(?:^|; )XSRF-TOKEN=([^;]*)/);
  const id = () => `REQ_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  return {
    dpop: `${input}.${b64u(signature)}`,
    xsrf: xsrf ? decodeURIComponent(xsrf[1]) : null,
    requestId: id(),
    rqUID: id(),
    userAgent: navigator.userAgent,
  };
}

/** A problem that ends the run, not just one account. */
class Ended extends Error {
  constructor(outcome, reason) {
    super(reason);
    this.outcome = outcome;
  }
}

const day = (date) => date.toISOString().slice(0, 10);
function addDays(text, days) {
  const date = new Date(`${text}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return day(date);
}

/**
 * One call of BMO's API: `rqName`'s envelope (BMO's request header and
 * `bodyRq`) POSTed to `path`, answered with its BodyRs; or a GET (`query`)
 * answered whole.
 */
async function api(ctx, session, path, rqName, bodyRq, get = null) {
  const method = get === null ? "POST" : "GET";
  const signed = await ctx.page.run(bmoSign, method, path, session.token);
  if (signed.error) throw new Ended("signed_out", "BMO's signing key isn't in this page: sign in to BMO again");
  const headers = {
    authorization: session.authorization,
    accept: "application/json",
    "content-type": "application/json",
    "x-request-id": signed.requestId,
    "x-original-request-time": new Date().toUTCString(),
    dpop: signed.dpop,
  };
  if (signed.xsrf) headers["x-xsrf-token"] = signed.xsrf;
  if (session.mfa) headers["x-bmo-mfa-device-token"] = session.mfa;
  const hdrRq = {
    ver: "1.0",
    channelType: "OLB",
    appName: "OLB",
    hostName: "BDBN-HostName",
    clientDate: new Date().toISOString().replace("Z", ""),
    rqUID: signed.rqUID,
    clientSessionID: "session-id",
    userAgent: signed.userAgent,
    clientIP: "127.0.0.1",
  };
  if (session.mfa) hdrRq.mfaDeviceToken = session.mfa;
  const response = await ctx.fetch(ORIGIN + path + (get === null ? "" : get), {
    method,
    headers,
    ...(get === null ? { body: { [rqName]: { HdrRq: hdrRq, BodyRq: bodyRq } } } : {}),
  });
  if (response.status === 401) throw new Ended("signed_out", "BMO's session has expired: reload the BMO page");
  if (!response.ok) throw new Error(`BMO ${path.split("/").pop()} answered ${response.status}`);
  const data = response.json();
  if (get !== null) return data;
  const rs = data[Object.keys(data).find((k) => k !== "UnknownRs")];
  if (rs && rs.HdrRs && rs.HdrRs.callStatus === "Success") return rs.BodyRs;
  const errors = data.UnknownRs && data.UnknownRs.BodyRs && data.UnknownRs.BodyRs.errorList;
  if (errors) throw new Error(`BMO: ${(errors[0] && errors[0].errorMessage) || "an unknown error"}`);
  throw new Ended("site_changed", `BMO's ${path.split("/").pop()} answered something else`);
}

const details = (ctx, session, index, from, to) =>
  api(ctx, session, "/api/cdb/current-account/accountdetails/getBankAccountDetails", "GetBankAccountDetailsRq", {
    accountIndex: String(index),
    limitNoTxns: "1500",
    filterFromDate: from,
    filterToDate: to,
  });

/** The kind of a BMO transaction code. */
function typeOf(code, credit) {
  const types = { DS: "BILL_PAYMENT", PR: "PURCHASE", MB: "WITHDRAWAL", IN: "INTEREST", SC: "FEE" };
  if (code === "CW") return credit ? "DEPOSIT" : "WITHDRAWAL";
  return types[code] || code || "";
}

/** The other party of an Interac e-Transfer, from BMO's description. */
function eTransferName(description) {
  const parts = description.split(/\s+/);
  if (parts.length < 5) return "";
  const names = [];
  for (let i = parts.includes("AD") ? 4 : 3; i < parts.length; i += 1) {
    if (parts[i].length > 10 && /^[A-Za-z0-9]+$/.test(parts[i])) break;
    names.push(parts[i]);
  }
  return names.join(" ");
}

function record(txn, account) {
  const amount = parseFloat(txn.txnAmount) || 0;
  const description = String(txn.descr || "").trim();
  const out = {
    canonical_id: `bmo_${txn.txnDate}_${txn.txnAmount}_${description.slice(0, 20)}`,
    date: String(txn.txnDate || "").slice(0, 10),
    account_id: account.account_id,
    activity_type: typeOf(txn.code, amount >= 0),
    sub_type: txn.code || "",
    amount: amount.toFixed(2),
    currency: account.currency,
    status: "posted",
    description,
    institution_name: BANK,
    source: SOURCE,
  };
  const name = description.includes("INTERAC ETRNSFR") ? eTransferName(description) : "";
  if (name) out.e_transfer_name = name;
  return out;
}

/**
 * The account's transactions, window by window back to `since` (all eight
 * without one): {txns, reached (since was reached), stopped (a later window
 * failed), failed (the first, today's, failed: no window older than the API
 * serves, so a real failure, with or without a last import)}.
 */
async function history(ctx, session, index, since, today) {
  const txns = [];
  const key = (t) => `${t.txnDate}|${String(t.descr || "").trim()}|${t.txnAmount}`;
  let to = today;
  for (let window = 0; window < WINDOWS; window += 1) {
    const from = addDays(to, -WINDOW_DAYS);
    let body;
    try {
      body = await details(ctx, session, index, from, to);
    } catch (error) {
      if (error instanceof Ended) throw error;
      if (window > 0) return { txns, stopped: `its history before ${to} didn't load (${error.message})` };
      return { txns, failed: error.message };
    }
    // Windows don't overlap, but a row a window already gave isn't taken
    // twice; repeats within one window (two equal purchases) are kept.
    const before = new Map();
    for (const t of txns) before.set(key(t), (before.get(key(t)) || 0) + 1);
    for (const t of body.bankAccountTransactions || []) {
      const n = before.get(key(t)) || 0;
      if (n > 0) before.set(key(t), n - 1);
      else txns.push(t);
    }
    if (since !== undefined && from <= since) return { txns, reached: true };
    to = addDays(from, -1);
  }
  return { txns };
}

/**
 * The eStatements between `since` and the first transaction the API gave,
 * saved as files, one at a time: {saved, failed (a download failed: the
 * files saved before it are still in saved)}.
 */
async function statements(ctx, session, account, index, since, before) {
  await api(ctx, session, "/api/cdb/document-services/estatements/initStatementOption", "InitStatementOptionRq", {});
  const access = await api(ctx, session, "/api/cdb/document-services/estatements/getEStatementsEncryptedData", "EStatementsEncryptedDataRq", {
    acctType: "BA",
    inquiryAccountIndex: index,
  });
  if (!access || !access.ecryptedData) throw new Error("BMO gave no access to its statements");
  const list = await api(ctx, session, "/api/cdb/document-services/WebContentManager/getEDocumentsJSONList", null, null,
    `?encrypted_data=${encodeURIComponent(access.ecryptedData)}`);
  const docs = (list.eDocuments || []).slice().sort((a, b) => a.date.localeCompare(b.date));
  const saved = [];
  for (const doc of docs) {
    if (since === undefined || doc.date >= since) {
      let file;
      try {
        file = await ctx.download(
          `${ORIGIN}/api/cdb/document-services/WebContentManager/DownloadEStatementInPDFBOSServlet` +
            `?dummyParams=${encodeURIComponent(doc.dummyParams)}&token=${encodeURIComponent(doc.token)}` +
            `&econfirmation=${encodeURIComponent(doc.econfirmation || "false")}`,
          { name: `bmo-statement-${doc.date}.pdf` },
        );
      } catch (error) {
        return { saved, failed: `its statement of ${doc.date} didn't load (${error.message})` };
      }
      saved.push({
        account_id: account.account_id,
        institution_name: BANK,
        source: STATEMENTS,
        file: file.id,
        period_start: addDays(doc.date, -STATEMENT_DAYS),
        period_end: doc.date,
      });
    }
    // One statement dated on or after the first transaction can still hold earlier ones.
    if (before !== null && doc.date >= before) break;
  }
  return { saved };
}

/** In the page: a moment for the app's own requests to go out. */
function bmoMoment() {
  return new Promise((resolve) => globalThis.setTimeout(resolve, 500));
}

/** The session header the app sent, waiting for its first request a little (the page loads again for it). */
async function captured(ctx) {
  for (let tries = 0; tries < WAIT_TRIES; tries += 1) {
    const value = await ctx.headers.captured("authorization");
    if (value !== null) return value;
    await ctx.page.run(bmoMoment);
  }
  return ctx.headers.captured("authorization");
}

defineAdapter(async (ctx) => {
  try {
    const authorization = await captured(ctx);
    if (authorization === null) {
      throw new Ended("signed_out", "BMO's page sent no session yet: wait for your accounts to load, then run again");
    }
    const session = {
      authorization,
      token: authorization.replace(/^dpop\s+/i, ""),
      mfa: await ctx.headers.captured("x-bmo-mfa-device-token"),
    };
    const today = day(new Date());
    const entitlements = await api(ctx, session, "/api/cdb/customer-access-entitlement/accounts/entitlements", "EntitlementsRq", {});
    const listed = entitlements.bankAccounts || [];
    const accounts = [];
    for (const [index, entitled] of listed.entries()) {
      const account = { account_id: String(entitled.accountNumber), institution_name: BANK, source: SOURCE, name: String(entitled.accountNumber), currency: "CAD" };
      try {
        const d = (await details(ctx, session, index, addDays(today, -1), today)).bankAccountDetails;
        account.name = `${d.bankPlan || "Bank Account"} (${d.accountNumber})`;
        account.currency = d.currency || "CAD";
      } catch (error) {
        if (error instanceof Ended) throw error;
        ctx.log(`account ${index + 1}'s details didn't load: its number names it`);
      }
      accounts.push(account);
    }
    await ctx.output.accounts(accounts);

    for (const [index, account] of accounts.entries()) {
      ctx.progress({ message: `Account ${index + 1} of ${accounts.length}`, done: index, total: accounts.length });
      const read = await history(ctx, session, index, ctx.since, today);
      // Without a last import a failed history ends there; with one, its
      // statements since then are still saved, and the failure reported.
      if (read.failed !== undefined && ctx.since === undefined) {
        ctx.accountFailed(account.account_id, read.failed);
        continue;
      }
      const reasons = [];
      if (read.failed !== undefined) reasons.push(read.failed);
      // Equal rows get equal ids: told apart by a count.
      const used = new Set();
      const records = read.txns.map((t) => {
        const r = record(t, account);
        let id = r.canonical_id;
        for (let n = 2; used.has(id); n += 1) id = `${r.canonical_id}_${n}`;
        used.add(id);
        return { ...r, canonical_id: id };
      }).filter((r) => ctx.since === undefined || r.date >= ctx.since);
      if (records.length > 0) await ctx.output.transactions(records);
      if (read.stopped !== undefined) reasons.push(read.stopped);
      if (!read.reached) {
        // Older history than the API serves (about three years) is in the eStatements.
        const first = read.txns.map((t) => String(t.txnDate || "").slice(0, 10)).filter(Boolean).sort()[0];
        try {
          const { saved, failed } = await statements(ctx, session, account, index, ctx.since, first === undefined ? null : first);
          // Files already saved are output even when a later one failed.
          if (saved.length > 0) await ctx.output.statements(saved);
          if (failed !== undefined) reasons.push(saved.length > 0 ? `${failed}; statements saved before it: ${saved.length}` : failed);
          else if (read.failed !== undefined && saved.length > 0) reasons.push("its statements were saved as files");
        } catch (error) {
          if (error instanceof Ended) throw error;
          reasons.push(`its statements didn't load (${error.message})`);
        }
      }
      if (reasons.length > 0) ctx.accountFailed(account.account_id, reasons.join("; "));
    }
    ctx.progress({ done: accounts.length, total: accounts.length });
  } catch (error) {
    if (!(error instanceof Ended)) throw error;
    ctx.status(error.outcome, { reason: error.message });
  }
});
