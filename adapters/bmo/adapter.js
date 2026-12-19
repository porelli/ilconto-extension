// SPDX-License-Identifier: AGPL-3.0-or-later
// BMO (www1.bmo.com): bank accounts and their transactions from the online
// banking app's API, and the eStatements older history is in, saved as
// files and read. Ported from the extension's content/bmo.js (ADR-1003); the
// same records, ids and sources.
//
// The eStatements are read as the content script read them with pdf.js, by
// code (no AI): `ctx.pdf.read` (the `pdf` capability) gives a statement's
// text lines, and statements.js (copied below) turns them into the
// account's rows and its opening and closing balances, each statement
// checked: one that doesn't add up, or doesn't read, gives none of its rows
// or balances and fails its account, saying why and by how much; the run
// goes on. Where the API and a statement both cover a period, **the API's
// rows win**: a statement gives only rows dated before the first transaction
// the API gave for the account (all of them when it gave none), as the
// windows already stop there; its ids (`bmo_stmt_<date>_<amount>_<20
// characters of the description>`, the content script's, `_2`, `_3` for
// repeats) are never the API's (`bmo_<date>_...`). A run without a PDF
// reader (no `ctx.pdf`, or a runner answering `pdf_unavailable`, as Il
// Conto's apps and harness do) saves the statements as files only, as
// before, and says so in its log.
//
// BMO's API wants a DPoP-bound access token (RFC 9449), which the app keeps
// in memory only, and a fresh proof per request signed with the app's own
// key, which it keeps non-extractable in IndexedDB. So the adapter reads the
// token from the app's own requests (capture_header) and has the page sign
// each proof (page_script): the key never leaves the page. Its reads are
// POSTs of BMO's request envelope, declared as writes; so are the two read
// POSTs BMO's own page sends while it is open (its summary, getMySummary,
// and its messages' count, getCount: the operator's notice of 2026-12-19
// listed both blocked), which the guard otherwise refuses, and without
// which BMO's app ends the session ("GBL/SESSION/001"). The adapter never
// sends those two itself.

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
/** What the log says once when the runtime reads no PDFs. */
const NO_READER = "this runner reads no PDFs: BMO's statements are saved as files only, unread";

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

// statements.js, copied (an adapter is one file): tests/adapter-bmo-statements.test.mjs
// keeps the copy and covers the module itself.
/* node:coverage disable */
// SPDX-License-Identifier: AGPL-3.0-or-later
// BMO's eStatement PDFs, read as code (no AI): what ctx.pdf.read(file,
// {layout: 'lines'}) answers, `{pages: [{page, lines: [string]}]}`, turned
// into one account's transactions and its opening and closing balances,
// checked before any of it is used. Ported from the content script's parser
// (content/bmo.js, "eStatement PDF parsing", ADR-1003): its account sections
// (headed by the account number, `0451 7720-118`, a "(cont)" header on the
// next page going on with the same one), its lines (`Mon D description
// amount balance`, a long description wrapping over the lines that follow
// until one ends in the two figures), the year from the statement's date
// (a December line on a January statement is the year before) and the sign
// from the running balance (the PDF's two amount columns, deducted and
// added, read as one). Pure: no ctx, no clock. adapter.js holds a copy of
// this file between its "statements.js" markers (an adapter is one file);
// `ILCONTO_BLESS=1 node --test tests/adapter-bmo-statements.test.mjs`
// writes it, and that test fails while the copy differs.
//
// The checks, where the content script only logged a line whose amount
// wasn't its balance's change and used the change: every line's amount is
// its running balance's change; the lines' deducted and added sums are the
// section's "Closing totals" (its first two figures); and its opening
// balance and lines come to its closing balance, the third figure when the
// totals line prints one. A section without its opening balance or closing
// totals, or with a line that doesn't read, is refused as well: the adapter
// fails the account, saying why and by how much, and uses none of it. The
// totals' order (deducted, then added, then the balance) follows the PDF's
// columns; it is modelled, not seen on a real statement.
/* exported BmoStatements */
const BmoStatements = (() => {
  const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
  const MONEY = "-?[\\d,]+\\.\\d{2}";
  const ACCOUNT = /(\d{4} \d{4}-\d{3})/;
  const AMOUNTS = new RegExp(MONEY, "g");
  const START = /^([A-Z][a-z]{2}) (\d{1,2}) (.*)$/;
  // Text from beside the table (a box in the margin on a line's baseline,
  // which a reader sorting a page's lines by height appends to it): words
  // without a figure of their own, after a line's figures.
  const BESIDE = String.raw`(?:\s+[A-Za-z](?:(?!\d\.\d{2}).)*)?`;
  const TAIL = new RegExp(`(${MONEY}) (${MONEY})${BESIDE}$`);
  // The opening balance is the first figure after its words, the closing totals the figures after theirs.
  const OPENING = new RegExp(`^Opening balance.*?(${MONEY})(?![\\d%])`, "i");
  const TOTALS = new RegExp(`^Closing totals((?: ${MONEY})+)`, "i");
  /** A wrapped line longer than this never ends: it doesn't read. */
  const RUNAWAY = 400;

  class StatementError extends Error {}

  const cents = (text) => Math.round(Number(text.replace(/,/g, "")) * 100);
  const money = (n) => (n / 100).toFixed(2);
  const digits = (text) => String(text).replace(/\D/g, "");

  /** The ISO date of `Mon D` on a statement of `year` and `month`, or null when there is no such day. */
  function dateOf(name, day, year, month) {
    const m = MONTHS[name];
    const y = m > month ? year - 1 : year;
    const date = new Date(Date.UTC(y, m - 1, day));
    return date.getUTCMonth() === m - 1 ? date.toISOString().slice(0, 10) : null;
  }

  /** The day before an ISO date. */
  function dayBefore(date) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }

  /** The statement's lines, every page's in order, trimmed, runs of spaces as one. */
  function linesOf(answer) {
    const pages = answer && Array.isArray(answer.pages) ? answer.pages : [];
    const lines = pages.flatMap((p) => (p && Array.isArray(p.lines) ? p.lines : []))
      .map((l) => String(l).replace(/\s+/g, " ").trim()).filter((l) => l !== "");
    if (lines.length === 0) throw new StatementError("it holds no text");
    return lines;
  }

  /** Every account section of the statement, by account number: {opening, balance, lines, totals, problem}. */
  function sectionsOf(lines, year, month) {
    const sections = new Map();
    let section = null;
    let pending = null;
    const fail = (problem) => {
      if (section.problem === null) section.problem = problem;
    };
    const unread = () => {
      if (pending !== null) fail(`its line of ${pending.date} doesn't read`);
      pending = null;
    };
    /** Ends the pending line when its text ends in an amount and a balance. */
    const finish = () => {
      const t = pending.text.match(TAIL);
      if (!t) return false;
      const amount = Math.abs(cents(t[1]));
      const balance = cents(t[2]);
      const description = pending.text.slice(0, t.index).trim();
      if (section.balance === null) {
        fail(`its line of ${pending.date} comes before its opening balance`);
      } else {
        const change = balance - section.balance;
        if (Math.abs(change) !== amount) {
          fail(`its line of ${pending.date} is ${money(amount)} but its balance moved ${money(Math.abs(change))} (a difference of ${money(Math.abs(Math.abs(change) - amount))})`);
        }
        section.lines.push({ date: pending.date, description, cents: change });
      }
      section.balance = balance;
      pending = null;
      return true;
    };

    for (const line of lines) {
      const a = line.match(ACCOUNT);
      if (a && line.replace(ACCOUNT, "").match(AMOUNTS) === null) {
        // A header: its account's section, a new one or the same going on
        // ("(cont)" on the next page), its running balance kept.
        unread();
        const key = digits(a[1]);
        if (!sections.has(key)) sections.set(key, { opening: null, balance: null, lines: [], totals: null, problem: null });
        section = sections.get(key);
        continue;
      }
      if (section === null) continue;
      if (pending !== null) {
        pending.text += ` ${line}`;
        if (!finish() && pending.text.length > RUNAWAY) unread();
        continue;
      }
      const m = line.match(START);
      if (!m || MONTHS[m[1]] === undefined) continue;
      const date = dateOf(m[1], Number(m[2]), year, month);
      if (date === null) {
        fail(`it has a line dated ${m[1]} ${m[2]}, a day there is none`);
        continue;
      }
      const rest = m[3];
      if (/^Opening balance/i.test(rest)) {
        const o = rest.match(OPENING);
        if (o === null) fail("its opening balance doesn't read");
        else {
          section.opening = { date, cents: cents(o[1]) };
          section.balance = section.opening.cents;
        }
        continue;
      }
      if (/^Closing totals/i.test(rest)) {
        const figures = ((rest.match(TOTALS) || [""])[0].match(AMOUNTS) || []).map(cents);
        if (figures.length < 2) fail("its closing totals don't read");
        else section.totals = { date, deducted: figures[0], added: figures[1], closing: figures.length > 2 ? figures[2] : null };
        continue;
      }
      pending = { date, text: rest };
      finish();
    }
    unread();
    return sections;
  }

  /** Throws unless the section adds up: its lines to its totals, its opening balance and lines to its closing one. */
  function check(section) {
    if (section.problem !== null) throw new StatementError(section.problem);
    if (section.opening === null) throw new StatementError("it has no opening balance");
    if (section.totals === null) throw new StatementError("it has no closing totals");
    const deducted = section.lines.reduce((sum, l) => sum + (l.cents < 0 ? -l.cents : 0), 0);
    const added = section.lines.reduce((sum, l) => sum + (l.cents > 0 ? l.cents : 0), 0);
    for (const [what, lines, total] of [["deduct", deducted, section.totals.deducted], ["add", added, section.totals.added]]) {
      if (lines !== total) {
        throw new StatementError(`its lines ${what} ${money(lines)}, its closing totals ${money(total)} (a difference of ${money(Math.abs(lines - total))})`);
      }
    }
    const closing = section.opening.cents + added - deducted;
    if (section.totals.closing !== null && closing !== section.totals.closing) {
      throw new StatementError(`its opening balance and lines come to ${money(closing)}, its closing balance is ${money(section.totals.closing)} (a difference of ${money(Math.abs(closing - section.totals.closing))})`);
    }
    return closing;
  }

  /**
   * `account`'s part of a statement dated `date` (ISO): `{opening, closing,
   * transactions}`, the balances `{date, cents}` (the opening one as of the
   * day before its line, the closing one of its totals' day) and the
   * transactions `{date, description, cents}` in the statement's order.
   * Throws a StatementError saying what is wrong, the difference when it
   * doesn't add up.
   */
  function read(answer, date, account) {
    const sections = sectionsOf(linesOf(answer), Number(date.slice(0, 4)), Number(date.slice(5, 7)));
    const section = sections.get(digits(account));
    if (section === undefined) throw new StatementError("it holds no section for the account");
    const closing = check(section);
    return {
      opening: { date: dayBefore(section.opening.date), cents: section.opening.cents },
      closing: { date: section.totals.date, cents: closing },
      transactions: section.lines,
    };
  }

  return { read, StatementError };
})();
/* node:coverage enable */
// End of statements.js.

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

const money = (cents) => (cents / 100).toFixed(2);

/**
 * The run's PDF reader, `read(file, layout)`: `ctx.pdf.read`'s answer, or
 * null when the run has none (a runtime without `ctx.pdf`, or a runner
 * answering `pdf_unavailable`, as Il Conto's apps and harness do), the
 * statements then saved as files only; `note` (if any) is logged once then.
 */
function pdfReader(ctx, note) {
  const tell = () => {
    if (note !== null) ctx.log(note);
  };
  const reader = {
    on: ctx.pdf !== undefined,
    async read(file, layout) {
      if (!reader.on) return null;
      try {
        return await ctx.pdf.read(file, { layout });
      } catch (error) {
        if (error?.code !== "pdf_unavailable") throw error;
        reader.on = false;
        tell();
        return null;
      }
    },
  };
  if (!reader.on) tell();
  return reader;
}

/**
 * The rows and balances of `account`'s saved statements, read with
 * `ctx.pdf` and checked (statements.js): a statement's rows only before
 * `before` (the first day the API gave a row for: its rows win; all of them
 * when it gave none) and since the last import, its balances since then,
 * one a day; and why a statement gave nothing. Ids as the content script's,
 * `_2`, `_3` for repeats.
 */
async function statementRows(ctx, reader, account, saved, before) {
  const records = [];
  const balances = new Map();
  const problems = [];
  const used = new Set();
  const since = (date) => ctx.since === undefined || date >= ctx.since;
  // On a full run, the earliest statement starts the account's history when
  // it reaches before the API's first row: its opening balance is marked so
  // (ADR-1052).
  const earliest = ctx.since === undefined ? saved.map((s) => s.period_end).sort()[0] : undefined;
  for (const statement of saved) {
    let read;
    try {
      const answer = await reader.read(statement.file, "lines");
      if (answer === null) continue;
      read = BmoStatements.read(answer, statement.period_end, account.account_id);
    } catch (error) {
      problems.push(error instanceof BmoStatements.StatementError
        ? `its statement of ${statement.period_end} wasn't used: ${error.message}`
        : `its statement of ${statement.period_end} didn't read (${error.message})`);
      continue;
    }
    for (const t of read.transactions) {
      if ((before !== null && t.date >= before) || !since(t.date)) continue;
      const amount = money(t.cents);
      const base = `bmo_stmt_${t.date}_${amount}_${t.description.slice(0, 20)}`;
      let id = base;
      for (let n = 2; used.has(id); n += 1) id = `${base}_${n}`;
      used.add(id);
      records.push({
        canonical_id: id,
        date: t.date,
        account_id: account.account_id,
        activity_type: t.cents >= 0 ? "DEPOSIT" : "WITHDRAWAL",
        amount,
        currency: account.currency,
        status: "posted",
        description: t.description,
        institution_name: BANK,
        source: STATEMENTS,
      });
    }
    const first = statement.period_end === earliest && (before === null || read.opening.date < before);
    for (const balance of [read.opening, read.closing]) {
      if (!since(balance.date) || balances.has(balance.date)) continue;
      balances.set(balance.date, {
        institution_name: BANK,
        account_id: account.account_id,
        source: STATEMENTS,
        date: balance.date,
        amount: money(balance.cents),
        currency: account.currency,
        ...(first && balance === read.opening ? { opening: true } : {}),
      });
    }
  }
  return { records, balances: [...balances.values()], problems };
}

/** In the page: a moment for the app's own requests to go out. */
function bmoMoment() {
  return new Promise((resolve) => globalThis.setTimeout(resolve, 500));
}

/**
 * The session header the app sent, waiting for its next request a little.
 * The run is in the person's own tab (extension.json: BMO's page loses its
 * session in a second tab, its token being in the page's memory only), which
 * isn't loaded again: the app's next call carries it, as its banner asks.
 */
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
      throw new Ended("signed_out", "BMO's page sent no session yet: open one of your accounts in BMO's tab, then run again");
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

    const reader = pdfReader(ctx, null);
    // Whether the log has said the run reads no PDFs.
    let told = false;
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
        const before = first === undefined ? null : first;
        let saved = [];
        // Where the reasons say the statements were saved, once it's known whether they were read.
        let noteAt = -1;
        try {
          const got = await statements(ctx, session, account, index, ctx.since, before);
          saved = got.saved;
          // Files already saved are output even when a later one failed.
          if (saved.length > 0) await ctx.output.statements(saved);
          if (got.failed !== undefined) reasons.push(saved.length > 0 ? `${got.failed}; statements saved before it: ${saved.length}` : got.failed);
          else if (read.failed !== undefined && saved.length > 0) noteAt = reasons.length;
        } catch (error) {
          if (error instanceof Ended) throw error;
          reasons.push(`its statements didn't load (${error.message})`);
        }
        if (saved.length > 0 && reader.on) {
          const rows = await statementRows(ctx, reader, account, saved, before);
          if (rows.records.length > 0) await ctx.output.transactions(rows.records);
          if (rows.balances.length > 0) await ctx.output.balances(rows.balances);
          reasons.push(...rows.problems);
        }
        if (noteAt >= 0) reasons.splice(noteAt, 0, reader.on ? "its statements were saved as files and read" : "its statements were saved as files");
        if (saved.length > 0 && !reader.on && !told) {
          told = true;
          ctx.log(NO_READER);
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
