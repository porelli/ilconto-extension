// SPDX-License-Identifier: AGPL-3.0-or-later
// BIL (Banque Internationale à Luxembourg): the accounts, balances and
// transactions BILnet's own web app reads from its API
// (api.bilnet.lu.bil.com/ms/...), 50 transactions a page, newest first.
// A full run (no last import) also saves the statements that reach further
// back than the API's transactions (2018 on): each account's statements of
// account older than its first transaction, and every card statement, each
// as a `statements` output of its account (a card's account named from its
// statements), for Il Conto's statement
// reading (ADR-0640, ADR-0645). Documents are listed with BILnet's
// documents search (a declared POST that reads) and saved with
// `ctx.download`; none is marked as read. With `ctx.pdf` the run reads
// them too (the `pdf` capability): the statements' rows become
// transactions and their closing balances balances, each statement
// checked (opening + rows = closing; a card's rows = its total; each
// account's first statement's opening balance a balance marked `opening`,
// where its history starts, ADR-1052) and left
// out, failing its account, when it doesn't add up or doesn't read; the
// API's rows win where both cover a day. A run without a PDF reader (no
// `ctx.pdf`, or a runner answering `pdf_unavailable`, as Il Conto's apps
// and harness do) saves the statements as files only, unread, and says so
// once in its log. A card statement's row printed in another currency
// than the card's also says what was paid before conversion
// (`foreign_amount`, `foreign_currency`, 1.5.0). Its portfolio reports (BIL802)
// are left out: they hold no securities, only the current accounts, so an
// investment account of them would count the same cash twice.
//
// The API takes the access token of the page's OpenID session, which BILnet
// keeps in sessionStorage (oidc-client's `oidc.user:<authority>:<client>`)
// and renews every few minutes through BIL's token endpoint (the declared
// refresh): it is read again before each request, and a request refused
// once is tried again with the token read anew. Its requests go without the
// page's cookies (`credentials: "omit"`): the API answers CORS only without
// them, and takes the bearer token alone. A token already expired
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
/** What the log says once when the run reads no PDFs. */
const NO_READER = "this runner reads no PDFs: BIL's statements are saved as files only, unread";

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

/** The `Authorization` header of the page's current token. */
async function bearer(ctx) {
  const current = await session(ctx);
  if (current === null) throw new SignedOut("the BILnet page holds no session");
  return `Bearer ${current.token}`;
}

/**
 * `path` of BILnet's API with the page's token, a GET or, with `body`, the
 * declared documents search (a POST that reads); answers its JSON.
 */
async function api(ctx, path, body) {
  for (let attempt = 0; ; attempt++) {
    const headers = { accept: "application/json", authorization: await bearer(ctx) };
    const response = await ctx.fetch(API + path, body === undefined
      ? { headers, credentials: "omit" }
      : { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body), credentials: "omit" });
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

const DMS = "/dms-services/dms-api/v1";
const SEARCH = `${DMS}/customers/documents/bilnet/search`;
const DOC_PAGES = 100; // x 50 documents
// BILnet's document types the statements come from.
const STATEMENT = "BIL504";
const CARD = new Set(["BIL877", "BIL877_HISTO"]);

/** Every document BILnet lists, archived ones included. */
async function documents(ctx) {
  const all = [];
  for (let page = 0; page < DOC_PAGES; page++) {
    ctx.progress({ message: `BILnet's documents, page ${page + 1}` });
    const data = await api(ctx, `${SEARCH}?page=${page}&size=50&sort=gduid.searchDate,desc`, { bilNetSearchCriteriaList: [], onlyUnread: false, includeArchived: true, content: "" });
    all.push(...(data.data?.documentInformation ?? []));
    if (page + 1 >= Number(data.page?.totalPages ?? 0)) break;
  }
  return all;
}

/**
 * A document's day: its issue date; else the one in its title
 * (`BIL504_20160229@...`), which for documents BILnet moved into its
 * archive is the day they were moved, not the statement's.
 */
function documentDay(d) {
  const ref = d.archivingReference ?? {};
  const issued = String(ref.issueDate ?? "");
  if (/^\d{4}-\d{2}-\d{2}/.test(issued)) return issued.slice(0, 10);
  const m = /_(\d{4})(\d{2})(\d{2})@/.exec(String(ref.title ?? ""));
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const created = String(ref.creationDate ?? "");
  return /^\d{4}-\d{2}-\d{2}/.test(created) ? created.slice(0, 10) : null;
}

/** An ISO 4217 code, or null. */
const iso = (code) => (/^[A-Z]{3}$/.test(String(code ?? "").trim().toUpperCase()) ? String(code).trim().toUpperCase() : null);

/** The day after `ymd`. */
function dayAfter(ymd) {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return day(date);
}

/**
 * The statements to save, by the account they go to: each listed account's
 * statements of account older than `firsts` (its first transaction the API
 * holds; all of them for an account the API holds none of), and its card
 * statements, under accounts of their own.
 */
function pick(docs, listed, firsts) {
  const byIban = new Map(listed.map((a) => [String(a.iban ?? "").replace(/\s+/g, ""), a]));
  const extra = new Map();
  const picked = [];
  for (const d of docs) {
    const ref = d.archivingReference ?? {};
    const type = ref.documentType?.value;
    const owner = byIban.get(String(ref.mainAssociationId ?? "").replace(/\s+/g, ""));
    const date = documentDay(d);
    if (!owner || !ref.gduid || date === null) continue;
    let acc;
    if (type === STATEMENT) {
      acc = owner.resourceId;
    } else if (CARD.has(type)) {
      const card = /(\d{4})\s*$/.exec(String(d.customerViewDetails?.refNumber ?? ""))?.[1] ?? "card";
      acc = `${owner.resourceId}-card-${card}`;
      if (!extra.has(acc)) extra.set(acc, { account_id: acc, institution_name: BANK, source: SOURCE, name: `${String(d.customerViewDetails?.refNumber ?? "Card").replace(/\s*\.{3}\s*\d{4}\s*$/, "").trim() || "Card"} ${card}`, currency: iso(d.customerViewDetails?.currencyIso) ?? owner.currency, kind: "credit_card" });
    } else {
      continue;
    }
    picked.push({ account_id: acc, type, date, gduid: ref.gduid });
  }
  // Of an account's statements of account, those before its first API
  // transaction and the first one on or after it (its rows before that
  // transaction fill the gap): the API's rows win where both cover a day.
  const straddles = new Map();
  for (const p of picked) {
    const first = p.type === STATEMENT ? firsts.get(p.account_id) : undefined;
    if (first !== undefined && p.date >= first && (!straddles.has(p.account_id) || p.date < straddles.get(p.account_id))) straddles.set(p.account_id, p.date);
  }
  for (let i = picked.length - 1; i >= 0; i--) {
    const p = picked[i];
    const first = p.type === STATEMENT ? firsts.get(p.account_id) : undefined;
    if (first !== undefined && p.date > straddles.get(p.account_id)) picked.splice(i, 1);
    else if (first !== undefined) p.before = first;
  }
  // Oldest first; each statement covers the days since the one before it.
  // An account's statements of one kind (a card's, before and after BILnet
  // moved them into its archive, are two types) follow each other.
  const series = (p) => `${p.account_id}|${p.type.replace(/_HISTO$/, "")}`;
  picked.sort((a, b) => (series(a) + a.date < series(b) + b.date ? -1 : 1));
  let before = null;
  for (const p of picked) {
    p.start = before && series(before) === series(p) ? dayAfter(before.date) : null;
    before = p;
  }
  return { picked, accounts: [...extra.values()] };
}

/** Saves the picked statements, per account; answers the accounts that failed and why. */
async function saveStatements(ctx, picked) {
  const failed = new Map();
  const saved = [];
  const read = [];
  for (const [done, p] of picked.entries()) {
    if (failed.has(p.account_id)) continue;
    ctx.progress({ message: `Statement ${done + 1} of ${picked.length}`, done, total: picked.length });
    const authorization = await bearer(ctx);
    try {
      const file = await ctx.download(`${API}${DMS}/resources/documents/${encodeURIComponent(p.gduid)}/versions/current/contents/content/stream`, {
        name: `bil-${p.type.toLowerCase()}-${p.date}.pdf`,
        headers: { accept: "application/pdf", authorization },
        credentials: "omit",
      });
      saved.push({ account_id: p.account_id, institution_name: BANK, source: SOURCE, file: file.id, ...(p.start ? { period_start: p.start } : {}), period_end: p.date });
      read.push({ ...p, file: file.id });
    } catch (error) {
      failed.set(p.account_id, `a statement couldn't be saved (${error.message}); the older ones before it were`);
    }
  }
  return { saved, failed, read };
}

// ---------- Reading the statements (ctx.pdf.read's "lines") ----------
// Pure functions of a statement's lines, checked against the statement
// itself; the run turns them into records.
const AMOUNT = String.raw`(\d{1,3}(?:\.\d{3})*,\d{2})`;
const OPENING = new RegExp(String.raw`^Ancien solde au (\d{2})\.(\d{2})\.(\d{4})\s+${AMOUNT}\s*([+-])(?:\s.*)?$`);
const CLOSING = new RegExp(String.raw`^Nouveau solde au (\d{2})\.(\d{2})\.(\d{4})\s+${AMOUNT}\s*([+-])(?:\s.*)?$`);
// Text on the same baseline right of the amount (a note in the margin) follows its sign
// when the reader sorts a row's cells by position: it is the row's detail.
const ROW = new RegExp(String.raw`^(\d{2})\.(\d{2})\s+(.*?)\s+\d{2}\.\d{2}\.\d{2}\s+${AMOUNT}\s*([+-])(?:\s+(.*))?$`);
const TABLE = /^Date Communication Valeur Montant$/;
// The account box and the page's header and footer: the box is printed in
// the margin beside the rows, so a reader that sorts a page's lines by
// height can put its lines, or its heading, among the rows. They are never
// a row's detail and never end the table.
const FURNITURE = [
  /^INFORMATIONS DE COMPTE$/,
  /^Votre (contrat|compte|contact)\s*:/,
  /^Titulaire\s*:/,
  /^Type\s*:/,
  /^Date\s*:\s*\d/,
  /^Banque Internationale à Luxembourg$/,
  /^société anonyme$/,
  /^\d+, route d'Esch\b/,
  /^R\.C\.S\. Luxembourg\b/,
  /^Page\s*:\s*\d+\s*\/\s*\d+/,
  /^Extrait de compte N°/,
  /^A vérifier immédiatement\b/,
  /^commerce s'entendent sauf bonne fin\.?$/,
];
const furniture = (line) => FURNITURE.some((re) => re.test(line));
/** A line without the account box's heading, which the reader can append to a row on its height. */
const unboxed = (line) => line.replace(/\s+INFORMATIONS DE COMPTE$/, "").trim();
// As on statements of account, text from beside the rows can follow a row's amount.
const CARD_ROW = new RegExp(String.raw`^(\d{2})/(\d{2})/(\d{4})\s+\d{2}/\d{2}/\d{4}\s+(.*?)\s+([+-])\s*${AMOUNT}(?:\s.*)?$`);
const CARD_FOREIGN = new RegExp(String.raw`^(\d{2})/(\d{2})/(\d{4})\s+\d{2}/\d{2}/\d{4}\s+(.*?)\s+${AMOUNT}\s+([A-Z]{3})(?:\s+[^+\-\d].*)?$`);
const CARD_RATE = /^\((\d+,\d+)\)(?:\s.*)?$/;
const CARD_AMOUNT = new RegExp(String.raw`^([+-])\s*${AMOUNT}(?:\s.*)?$`);
const CARD_TOTAL = new RegExp(String.raw`^Total des mouvements\s+([+-])\s*${AMOUNT}(?:\s.*)?$`);
// The total is debited from the current account, or, a month of more refunds than
// spending, credited to it.
const CARD_DEBIT = new RegExp(String.raw`^Le montant de ${AMOUNT} [A-Z]{3} sera (?:débité|crédité) en date du (\d{2})/(\d{2})/(\d{4})`);

/** Cents of a BIL amount ("1.234,56") with its sign. */
const signed = (amount, sign) => (sign === "-" ? -1 : 1) * Math.round(Number(amount.replace(/\./g, "").replace(",", ".")) * 100);

/** A row's detail lines worth keeping: the counterparty and message, not references. */
const kept = (details) => details.filter((d) => d && !/^Référence\b/.test(d) && !/^notre référence\b/i.test(d)).slice(0, 2);

/**
 * A statement of account: its opening and closing balances and its rows,
 * or null for a document without both balances (an "arrêté de compte",
 * whose charges the statements book).
 */
function accountStatement(lines) {
  let opening = null;
  let closing = null;
  const rows = [];
  let table = false;
  let row = null;
  for (const raw of lines) {
    const line = unboxed(String(raw));
    let m;
    if (furniture(line)) continue;
    if ((m = OPENING.exec(line))) {
      opening = { date: `${m[3]}-${m[2]}-${m[1]}`, cents: signed(m[4], m[5]) };
      table = true;
    } else if ((m = CLOSING.exec(line))) {
      closing = { date: `${m[3]}-${m[2]}-${m[1]}`, cents: signed(m[4], m[5]) };
      table = false;
      row = null;
    } else if (TABLE.test(line)) {
      table = true;
      row = null;
    } else if (table && (m = ROW.exec(line))) {
      // Beside its amount: a note (its detail), or a line of the account box (none).
      const beside = m[6] === undefined ? "" : m[6].trim();
      row = { day: m[1], month: m[2], label: m[3], cents: signed(m[4], m[5]), details: beside && !furniture(beside) ? [beside] : [] };
      rows.push(row);
    } else if (table && row) {
      row.details.push(line);
    }
  }
  if (opening === null || closing === null) return null;
  // A row's year: the closing's, or the year before for a December row of a
  // January statement.
  const year = Number(closing.date.slice(0, 4));
  const month = Number(closing.date.slice(5, 7));
  for (const r of rows) r.date = `${Number(r.month) > month ? year - 1 : year}-${r.month}-${r.day}`;
  const sum = rows.reduce((s, r) => s + r.cents, 0);
  return { opening, closing, rows, adds_up: opening.cents + sum === closing.cents };
}

/** A card statement: its rows, its total and the day it's debited, or null without a total. */
function cardStatement(lines) {
  const rows = [];
  let total = null;
  let debited = null;
  let row = null;
  for (const raw of lines) {
    const line = String(raw).trim();
    let m;
    if ((m = CARD_ROW.exec(line))) {
      row = { date: `${m[3]}-${m[2]}-${m[1]}`, label: m[4], cents: signed(m[6], m[5]), details: [] };
      rows.push(row);
    } else if ((m = CARD_FOREIGN.exec(line))) {
      // Another currency: the rate on the next line, the amount in EUR after it.
      row = { date: `${m[3]}-${m[2]}-${m[1]}`, label: m[4], foreign: `${m[5]} ${m[6]}`, paid: { amount: m[5], currency: m[6] }, cents: null, details: [] };
      rows.push(row);
    } else if (row && row.cents === null && (m = CARD_RATE.exec(line))) {
      row.rate = m[1];
    } else if (row && row.cents === null && (m = CARD_AMOUNT.exec(line))) {
      row.cents = signed(m[2], m[1]);
    } else if ((m = CARD_TOTAL.exec(line))) {
      total = signed(m[2], m[1]);
      row = null;
    } else if ((m = CARD_DEBIT.exec(line))) {
      debited = `${m[4]}-${m[3]}-${m[2]}`;
    }
  }
  if (total === null) return null;
  const complete = rows.every((r) => r.cents !== null);
  const sum = rows.reduce((s, r) => s + (r.cents ?? 0), 0);
  return { rows, total, debited, adds_up: complete && sum === total };
}

/**
 * What a card statement's row `r` says was paid before conversion, as the
 * record's `foreign_amount` (with the row's sign) and `foreign_currency`:
 * only for a row the statement prints in another currency than the card's
 * `currency`, else nothing.
 */
function foreignOf(r, currency) {
  if (!r.paid || r.paid.currency === currency) return {};
  const cents = signed(r.paid.amount, r.cents < 0 ? "-" : "+");
  return { foreign_amount: money(cents), foreign_currency: r.paid.currency };
}

/**
 * The records of one saved statement `p` read as `lines`: transactions
 * (an account's before `p.before`, the API's first day, when it has one)
 * and its closing balance; or why it can't be used.
 */
function statementRecords(p, lines, account) {
  const common = { account_id: p.account_id, institution_name: BANK, source: SOURCE, currency: account.currency, status: "posted", sub_type: null };
  if (p.type === STATEMENT) {
    const st = accountStatement(lines);
    if (st === null) return { skipped: true };
    if (!st.adds_up) return { problem: `the statement of ${st.closing.date} doesn't add up, so it was left out` };
    const transactions = st.rows
      .map((r, i) => ({ ...common, canonical_id: `bil_pdf_${p.gduid}_${i + 1}`, date: r.date, activity_type: r.label, amount: money(r.cents), description: [r.label, ...kept(r.details)].join(" · ") }))
      .filter((t) => !p.before || t.date < p.before);
    const balances = p.before && st.closing.date >= p.before ? [] : [{ institution_name: BANK, account_id: p.account_id, source: SOURCE, date: st.closing.date, amount: money(st.closing.cents), currency: account.currency }];
    // Where the account's history starts when this is its first statement
    // (ADR-1052): the balance at the end of the day before its period.
    const opening = { institution_name: BANK, account_id: p.account_id, source: SOURCE, date: st.opening.date, amount: money(st.opening.cents), currency: account.currency, opening: true };
    return { transactions, balances, opening: st.opening.cents, closing: st.closing.cents, opening_balance: opening };
  }
  const st = cardStatement(lines);
  if (st === null) return { skipped: true };
  if (!st.adds_up) return { problem: `the card statement of ${p.date} doesn't add up, so it was left out` };
  const transactions = st.rows.map((r, i) => ({ ...common, canonical_id: `bil_pdf_${p.gduid}_${i + 1}`, date: r.date, activity_type: "card", amount: money(r.cents), description: r.foreign ? `${r.label} · ${r.foreign}${r.rate ? ` at ${r.rate}` : ""}` : r.label, ...foreignOf(r, account.currency) }));
  // The statement's total is debited from the current account: the card's
  // side of that transfer.
  if (st.debited !== null && st.total !== 0) transactions.push({ ...common, canonical_id: `bil_pdf_${p.gduid}_payment`, date: st.debited, activity_type: "card_payment", amount: money(-st.total), description: st.total < 0 ? "Paid from the current account" : "Refunded to the current account" });
  return { transactions, balances: [] };
}

/**
 * Reads the saved statements with `read` (ctx.pdf.read); answers their
 * records and the accounts' problems, and `unread` when the runner reads
 * no PDFs (`pdf_unavailable`: no statement's fault, the rest left unread).
 */
async function readStatements(read, saved, accounts) {
  const byId = new Map(accounts.map((a) => [a.account_id, a]));
  const transactions = [];
  const balances = [];
  const problems = new Map();
  const closings = new Map();
  const problem = (acc, why) => problems.set(acc, [...(problems.get(acc) ?? []), why]);
  let unread = false;
  for (const p of saved) {
    let lines;
    try {
      lines = (await read(p.file, { layout: "lines" })).pages.flatMap((page) => page.lines);
    } catch (error) {
      if (error?.code === "pdf_unavailable") {
        unread = true;
        break;
      }
      problem(p.account_id, `the statement of ${p.date} couldn't be read (${error.message})`);
      continue;
    }
    const out = statementRecords(p, lines, byId.get(p.account_id));
    if (out.skipped) continue;
    if (out.problem) {
      problem(p.account_id, out.problem);
      continue;
    }
    if (out.opening !== undefined) {
      if (closings.has(p.account_id) && closings.get(p.account_id) !== out.opening) problem(p.account_id, `a statement is missing before the one of ${p.date}`);
      // The account's first statement read (they come oldest first): its opening balance starts its history.
      if (!closings.has(p.account_id)) balances.push(out.opening_balance);
      closings.set(p.account_id, out.closing);
    }
    transactions.push(...out.transactions);
    balances.push(...out.balances);
  }
  return { transactions, balances, problems, unread };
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

    const firsts = new Map();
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
      const dates = read.rows.map((r) => String(r.date ?? "").slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
      if (dates.length > 0) firsts.set(acc.account_id, dates[0]);
      ctx.log(`${acc.name}: ${records.length} transactions${from ? ` from ${from}` : ""}`);
      // History that doesn't add up fails the account (ADR-1003 decision 5).
      if (problems.length > 0) ctx.accountFailed(acc.account_id, problems.join("; "));
    }
    ctx.progress({ done: accounts.length, total: accounts.length });
    // The documents reach further back than the API: on a full run only.
    if (!from) {
      const { picked, accounts: more } = pick(await documents(ctx), listed, firsts);
      if (more.length > 0) await ctx.output.accounts(more);
      const { saved, failed, read } = await saveStatements(ctx, picked);
      if (saved.length > 0) await ctx.output.statements(saved);
      ctx.log(`${saved.length} statements saved`);
      // Their transactions, read in the run (a run without a PDF reader
      // only saves them).
      const got = ctx.pdf && read.length > 0 ? await readStatements((file, options) => ctx.pdf.read(file, options), read, [...accounts, ...more]) : null;
      if (got !== null) {
        if (got.transactions.length > 0) await ctx.output.transactions(got.transactions);
        if (got.balances.length > 0) await ctx.output.balances(got.balances);
        for (const [account, reasons] of got.problems) if (!failed.has(account)) failed.set(account, reasons.join("; "));
      }
      if (read.length > 0 && (got === null || got.unread)) ctx.log(NO_READER);
      else if (got !== null) ctx.log(`${got.transactions.length} transactions read from statements`);
      for (const [account, reason] of failed) ctx.accountFailed(account, reason);
    }
  } catch (error) {
    if (error instanceof SignedOut) ctx.status("signed_out", { reason: error.message });
    else throw error;
  }
});
